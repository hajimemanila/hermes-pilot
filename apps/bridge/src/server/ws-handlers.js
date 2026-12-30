/**
 * WebSocket ハンドラ（チャット中継 / 実 PTY 端末）。`server.js` から分割（挙動は変えない）。
 * アップグレードの可否判定と `wss` の生成は `server.js` 側に残す。
 */
import { WebSocket } from 'ws'
import { createPtyGate, ptyUnavailableLine, reclaimDarwinSpawnLeak, reserveDarwinSpawnSlots } from './ptyGate.js'

const TERM_COLS_DEFAULT = 80
const TERM_COLS_MIN = 20
const TERM_COLS_MAX = 500
const TERM_ROWS_DEFAULT = 24
const TERM_ROWS_MIN = 5
const TERM_ROWS_MAX = 200

function clampTermDimension(value, fallback, min, max) {
  if (typeof value !== 'number' && typeof value !== 'string') return fallback
  if (typeof value === 'string' && value.trim() === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/** 端末リサイズ値を有限整数へ丸めて安全な上下限に収める。 */
function normalizeTermSize(cols, rows) {
  return {
    cols: clampTermDimension(cols, TERM_COLS_DEFAULT, TERM_COLS_MIN, TERM_COLS_MAX),
    rows: clampTermDimension(rows, TERM_ROWS_DEFAULT, TERM_ROWS_MIN, TERM_ROWS_MAX),
  }
}

/** 端末側 WebSocket の半開き（VPN/回線切替）を検知して切断する keepalive。 */
export function attachClientKeepalive(ws, { intervalMs = 25_000, timeoutMs = 60_000 } = {}) {
  let lastSeen = Date.now()
  const touch = () => {
    lastSeen = Date.now()
  }
  ws.on('pong', touch)
  ws.on('message', touch)
  const timer = setInterval(() => {
    if (ws.readyState !== undefined && ws.readyState !== WebSocket.OPEN) return
    if (Date.now() - lastSeen > timeoutMs) {
      clearInterval(timer)
      try {
        if (typeof ws.terminate === 'function') ws.terminate()
        else ws.close?.()
      } catch {
        /* noop */
      }
      return
    }
    try {
      ws.ping?.()
    } catch {
      /* noop */
    }
  }, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

export function createWsHandlers(ctx = {}) {
  const { cfg, hermes, auth, pty, listProfiles, checkFrame, rejectionFrame } = ctx
  // PTY の枯渇を自己増殖させないための前段（`server/ptyGate.js`）。テストは差し替える。
  const ptyGate = ctx.ptyGate ?? createPtyGate()
  // テスト時に上流 WS（CONNECTING 中の close → error 等）を決定的に再現できるよう差し替え可能にする。
  const WsCtor = ctx.WebSocket ?? WebSocket

/**
 * チャット WS を Hermes の /api/ws へ中継する（プロトコルは素通し）。
 * 端末からは JSON-RPC がそのまま見えるので、探針テストと同じ経路になる。
 * @param {WebSocket} client 端末側
 */
async function proxyChat(client) {
  let upstream = null
  let clientClosed = false
  let ka = null
  const started = Date.now()
  const stopClientKa = attachClientKeepalive(client)

  /** 上流 WS を安全に閉じる（CONNECTING 中の .close() が次 tick で emit('error') を起こしても落ちない状態でのみ呼ぶ）。 */
  function closeUpstream() {
    if (ka) {
      clearInterval(ka)
      ka = null
    }
    if (!upstream) return
    try {
      const connecting = WsCtor.CONNECTING ?? 0
      const openState = WsCtor.OPEN ?? 1
      if (upstream.readyState === connecting) {
        if (typeof upstream.terminate === 'function') upstream.terminate()
        else upstream.close?.()
      } else if (upstream.readyState === openState) {
        upstream.close?.()
      }
    } catch {
      /* noop */
    }
  }

  const closeBoth = (code = 1000, reason = '') => {
    stopClientKa()
    try {
      if (client.readyState === WebSocket.OPEN) client.close(code, reason)
    } catch {
      /* noop */
    }
    closeUpstream()
  }

  client.on('error', () => {
    clientClosed = true
    stopClientKa()
    closeUpstream()
  })
  // この接続で送ってよいプロファイル名（serve 済み）。取れなければ default のみ。
  // **listener より先に await しない**: 待つ間に届いた端末フレームは listener が無いと捨てられる
  // （実測: 最初の session.list が消えて 20 秒タイムアウトした）。解決までは hold に溜める。
  let allowed = []
  let allowedReady = false
  const hold = []
  /** @type {string[]} */
  const queue = []
  listProfiles()
    .then((list) => {
      allowed = (list ?? []).map((p) => p.name).filter(Boolean)
    })
    .catch(() => {})
    .finally(() => {
      allowedReady = true
      for (const t of hold.splice(0)) forward(t)
    })

  /** 1 フレームを検証して上流へ流す（プロファイル検証はここだけ）。 */
  function forward(text) {
    const checked = checkFrame(text, allowed)
    if (!checked.ok) {
      // 上流には流さない。端末には JSON-RPC エラーとして返す（SPEC-PROFILE-CHAT 決定 D1）
      if (client.readyState === WebSocket.OPEN) client.send(rejectionFrame(checked.id, checked.message))
      auth.audit({ kind: 'chat.profile', method: checked.method, profile: checked.profile, blocked: true })
      return
    }
    if (checked.profile) auth.audit({ kind: 'chat.profile', method: checked.method, profile: checked.profile })
    const out = checked.text
    if (upstream?.readyState === WebSocket.OPEN) upstream.send(out)
    else queue.push(out)
  }

  client.on('message', (raw) => {
    const text = raw.toString()
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch {
      /* noop */
    }
    if (parsed?.method === 'bridge.ping' && parsed.id != null) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { ok: true } }))
      }
      return
    }
    if (!allowedReady) {
      hold.push(text)
      return
    }
    forward(text)
  })
  client.on('close', () => {
    clientClosed = true
    stopClientKa()
    closeUpstream()
  })

  let upstreamUrl
  try {
    // 端末が繋ぐたびにトークンを取り直す（gateway 再起動後の 403 を自己回復）
    upstreamUrl = await hermes.wsUrl('/api/ws', { fresh: true })
  } catch (err) {
    stopClientKa()
    if (!clientClosed && client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'bridge.error', payload: { message: String(err?.message ?? err) } } }))
      client.close(1011)
    }
    return
  }
  // wsUrl 待機中に端末側が既に閉じていたら、上流 WS を生成しない（CONNECTING 中切断クラッシュの根本抑止）
  if (clientClosed) {
    stopClientKa()
    return
  }
  try {
    upstream = new WsCtor(upstreamUrl, { headers: { Origin: cfg.hermesBase } })
  } catch (err) {
    stopClientKa()
    if (!clientClosed && client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'bridge.error', payload: { message: String(err?.message ?? err) } } }))
      client.close(1011)
    }
    return
  }
  // `ws` は CONNECTING 中に `.close()` / `.terminate()` されると次 tick で `'error'` を emit する。
  // 必ず同期で最初に `'error'` リスナーを張り、Unhandled error によるプロセス墜落を防ぐ。
  upstream.on('error', () => closeBoth(1011, 'upstream error'))

  if (clientClosed) {
    stopClientKa()
    closeUpstream()
    return
  }
  // 上流は無音で切ることがある（実測: code=1005 が散発）。25秒ごとに ping して
  // 「応答が来ないまま画面が止まる」を防ぐ。pong が90秒来なければ張り直す。
  let lastPong = Date.now()

  upstream.on('open', () => {
    for (const q of queue.splice(0)) upstream.send(q)
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'bridge.ready', payload: {} } }))
    }
    console.log(`[chat] upstream open (${Date.now() - started}ms)`)
    lastPong = Date.now()
    ka = setInterval(() => {
      if (upstream?.readyState !== WebSocket.OPEN) return
      if (Date.now() - lastPong > 90_000) {
        console.log('[chat] upstream silent 90s → close')
        try {
          upstream.terminate()
        } catch {}
        return
      }
      try {
        upstream.ping()
      } catch {}
    }, 25_000)
  })
  upstream.on('pong', () => {
    lastPong = Date.now()
  })
  upstream.on('message', (raw) => {
    if (client.readyState === WebSocket.OPEN) client.send(raw.toString())
  })
  upstream.on('close', (code) => {
    if (ka) {
      clearInterval(ka)
      ka = null
    }
    console.log(`[chat] upstream closed code=${code} after ${Date.now() - started}ms`)
    closeBoth(code === 1000 ? 1000 : 1011, `upstream ${code}`)
  })
}

/**
 * 端末（実 PTY）。Hermes 側に汎用シェルの口が無いためブリッジが PTY を持つ。
 *
 * `ptyGate` は spawn の前段。PTY を使い切っている（`/dev/ptmx` が ENXIO）ときは
 * **spawn を呼ばない**: node-pty の失敗経路は master fd を解放しないので、
 * 呼ぶたびに 1 本漏れて枯渇が悪化する（`server/ptyGate.js` の注記）。
 * @param {WebSocket} ws 端末
 */
function openTerm(ws) {
  if (!pty) {
    ws.send(JSON.stringify({ t: 'out', d: '\r\n[bridge] node-pty failed to load\r\n' }))
    ws.close(1011)
    return
  }
  const gate = ptyGate.attempt()
  if (!gate.ok) {
    // 失敗しても master を漏らさない経路（spawn を呼ばない）で理由だけ返す
    auth.audit({ kind: 'term.error', message: `blocked:${gate.reason} ${gate.code ?? ''}`.trim() })
    ws.send(JSON.stringify({ t: 'out', d: `\r\n[bridge] ${ptyUnavailableLine(gate)}\r\n` }))
    ws.close(1011)
    return
  }
  const shell = process.env.SHELL || '/bin/zsh'
  const slots = reserveDarwinSpawnSlots()
  /** @type {any} */
  let proc
  try {
    proc = pty.spawn(shell, ['-l'], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: process.env.HOME,
      env: { ...process.env, TERM: 'xterm-256color' },
    })
  } catch (err) {
    // ここで例外を投げるとプロセスごと落ちる（実測: spawn-helper の実行権限欠落）
    ptyGate.failed(err)
    auth.audit({ kind: 'term.error', message: String(err?.message ?? err) })
    ws.send(JSON.stringify({ t: 'out', d: `\r\n[bridge] ${ptyUnavailableLine({ reason: 'spawn', message: String(err?.message ?? err) })}\r\n` }))
    ws.close(1011)
    return
  }
  reclaimDarwinSpawnLeak(slots, proc?._fd)
  ptyGate.ok()
  auth.audit({ kind: 'term.open', pid: proc.pid, shell })
  const stopClientKa = attachClientKeepalive(ws)
  let ptyExited = false
  let wsClosed = false
  proc.onData((d) => {
    if (!wsClosed && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'out', d }))
  })
  proc.onExit(({ exitCode }) => {
    ptyExited = true
    stopClientKa()
    auth.audit({ kind: 'term.exit', pid: proc.pid, exitCode })
    try {
      ws.close(1000, 'exit')
    } catch {
      /* noop */
    }
  })
  ws.on('message', (raw) => {
    if (ptyExited || wsClosed) return
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      try {
        proc.write(raw.toString())
      } catch {
        /* noop */
      }
      return
    }
    if (msg?.t === 'ping') {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'pong' }))
      return
    }
    if (msg?.t === 'in') {
      try {
        proc.write(String(msg.d ?? ''))
      } catch {
        /* noop */
      }
    } else if (msg?.t === 'resize') {
      const { cols, rows } = normalizeTermSize(msg.c, msg.r)
      try {
        proc.resize(cols, rows)
      } catch {
        /* noop */
      }
    }
  })
  ws.on('close', () => {
    wsClosed = true
    stopClientKa()
    auth.audit({ kind: 'term.close', pid: proc.pid })
    try {
      /*
       * `destroy()` を優先する。node-pty の `kill()` だけでは **master fd が解放されない**
       * （`Terminal._close()` は readable を落とすだけで fd を閉じず、`_socket.destroy()` まで
       * 待つ = GC 任せ）。溜まると `kern.tty.ptmx_max`（実測 511）に達し、以後どのセッションも
       * PTY を作れなくなる（実測: 312 本で枯渇）。destroy は fd を即返し、SIGHUP も送る。
       *
       * 残る漏れ: node-pty 1.1.0 の darwin 経路は spawn ごとに **もう 1 本** ptmx fd を漏らす
       * （`pty_posix_spawn` が低 fd 確保用に開いた `low_fds[0]` を閉じない。実測: 5 spawn で
       * ptmx fd 10 本 → destroy 後 5 本）。上限到達は避けられないので、そこは
       * `ptyGate` が「spawn しない・理由を返す」で受け止め、bridge 再起動で解放する。
       */
      if (typeof proc.destroy === 'function') proc.destroy()
      else proc.kill()
    } catch {
      /* noop */
    }
  })
}

  return { proxyChat, openTerm }
}
