/**
 * Pairing reachability verification helpers.
 *
 * Ensures we only emit a scannable pairing QR code when at least one remote
 * target (Tailscale HTTPS via `tailscale serve`, or LAN via non-loopback bind)
 * is verified as reachable.
 */

const LOOPBACK_EXACT = new Set(['', 'localhost', '::1', '::ffff:127.0.0.1'])
const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', '*'])

/**
 * Normalize a host string (trim, lowercase, strip IPv6 brackets).
 * @param {unknown} host
 * @returns {string}
 */
function normalizeHost(host) {
  const s = String(host ?? '').trim().toLowerCase()
  return s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s
}

/**
 * True when `host` is a loopback address (unreachable from other devices).
 * @param {unknown} host
 * @returns {boolean}
 */
export function isLoopbackHost(host) {
  const h = normalizeHost(host)
  if (LOOPBACK_EXACT.has(h)) return true
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true
  if (/^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true
  return false
}

/**
 * True when a bridge bound to `bindHost` accepts connections on `lanIp`.
 * @param {unknown} bindHost Active listen host (e.g. `127.0.0.1`, `0.0.0.0`, `::`, or LAN IP)
 * @param {string|null|undefined} lanIp Detected LAN IPv4 address
 * @returns {boolean}
 */
export function isLanReachableHost(bindHost, lanIp) {
  if (!lanIp) return false
  const h = normalizeHost(bindHost)
  if (WILDCARD_HOSTS.has(h)) return true
  if (isLoopbackHost(h)) return false
  const lan = normalizeHost(lanIp)
  return h === lan || h === `::ffff:${lan}`
}

/**
 * Split a `Web` key from `tailscale serve status --json` (`host:port`) into `{ host, port }`.
 * @param {string} key
 * @returns {{host: string, port: number}|null}
 */
function parseServeHostPort(key) {
  const raw = String(key ?? '').trim()
  if (!raw) return null
  const idx = raw.lastIndexOf(':')
  if (idx <= 0) return { host: raw.replace(/\.$/, '').toLowerCase(), port: 443 }
  const host = raw.slice(0, idx).replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  const port = Number(raw.slice(idx + 1))
  if (!host || !Number.isFinite(port) || port <= 0) return null
  return { host, port }
}

/**
 * Parse a `Handlers["/"].Proxy` target string into `{ host, port }`.
 * @param {unknown} proxy
 * @returns {{host: string, port: number}|null}
 */
function parseProxyTarget(proxy) {
  if (typeof proxy !== 'string' || !proxy.trim()) return null
  const trimmed = proxy.trim()
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  try {
    const u = new URL(withScheme)
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
    if (!Number.isFinite(port) || port <= 0) return null
    return { host: normalizeHost(u.hostname), port }
  } catch {
    return null
  }
}

/**
 * True when a `tailscale serve` proxy target can reach a bridge bound to `bindHost`.
 * @param {string} proxyHost
 * @param {string} bindHost
 * @returns {boolean}
 */
function proxyReachesBindHost(proxyHost, bindHost) {
  const bh = normalizeHost(bindHost)
  if (WILDCARD_HOSTS.has(bh)) return true
  if (isLoopbackHost(bh)) return isLoopbackHost(proxyHost)
  return proxyHost === bh || proxyHost === `::ffff:${bh}`
}

/**
 * Parse `tailscale serve status --json` and check whether an active HTTPS route
 * forwards `/` to the local bridge port.
 *
 * @param {string|object|null|undefined} raw Output of `tailscale serve status --json`
 * @param {object} [opts]
 * @param {number} [opts.port] Local bridge port (default 4097)
 * @param {string|null} [opts.dnsName] Expected Tailscale MagicDNS name (optional)
 * @param {number|null} [opts.tlsPort] Expected HTTPS port (optional)
 * @param {string} [opts.bindHost] Active bridge bind host (default `127.0.0.1`)
 * @returns {{active: boolean, matchedHost: string|null, matchedPort: number|null}}
 */
export function parseTailscaleServeStatus(raw, { port = 4097, dnsName = null, tlsPort = null, bindHost = '127.0.0.1' } = {}) {
  let json = raw
  if (typeof raw === 'string') {
    if (!raw.trim()) return { active: false, matchedHost: null, matchedPort: null }
    try {
      json = JSON.parse(raw)
    } catch {
      return { active: false, matchedHost: null, matchedPort: null }
    }
  }
  if (!json || typeof json !== 'object' || !json.Web || typeof json.Web !== 'object') {
    return { active: false, matchedHost: null, matchedPort: null }
  }

  const wantPort = Number(port)
  const wantDns = typeof dnsName === 'string' && dnsName.trim() ? dnsName.trim().replace(/\.$/, '').toLowerCase() : null
  const wantTls = tlsPort && Number(tlsPort) > 0 ? Number(tlsPort) : null
  const tcp = json.TCP && typeof json.TCP === 'object' ? json.TCP : null
  const matches = []

  for (const [hostPort, webCfg] of Object.entries(json.Web)) {
    const parsed = parseServeHostPort(hostPort)
    if (!parsed) continue
    if (wantDns && parsed.host !== wantDns) continue
    if (wantTls && parsed.port !== wantTls) continue
    // If TCP metadata is present for this port, require HTTPS (ignore plain HTTP serve entries).
    const tcpEntry = tcp?.[String(parsed.port)]
    if (tcpEntry && tcpEntry.HTTPS === false) continue
    if (tcpEntry && tcpEntry.HTTP === true && !tcpEntry.HTTPS) continue

    const handlers = webCfg?.Handlers
    if (!handlers || typeof handlers !== 'object') continue
    const rootHandler = handlers['/'] ?? handlers['']
    if (!rootHandler || typeof rootHandler !== 'object') continue
    const target = parseProxyTarget(rootHandler.Proxy)
    if (!target || target.port !== wantPort) continue
    if (!proxyReachesBindHost(target.host, bindHost)) continue
    matches.push(parsed)
  }

  if (!matches.length) return { active: false, matchedHost: null, matchedPort: null }
  // Prefer 443 when no explicit tlsPort was requested.
  matches.sort((a, b) => (a.port === 443 ? -1 : b.port === 443 ? 1 : a.port - b.port))
  return { active: true, matchedHost: matches[0].host, matchedPort: matches[0].port }
}

/**
 * Evaluate per-target reachability and select the best verified remote target.
 *
 * @param {object} opts
 * @param {Array<{kind: string, url: string, label: string}>} opts.targets
 * @param {number} opts.port
 * @param {string|null} opts.dnsName
 * @param {string|null} opts.lanIp
 * @param {number|null} opts.tlsPort
 * @param {string} opts.bindHost
 * @param {string|object|null} opts.tailscaleServeJson
 * @returns {{
 *   targets: Array<{kind: string, url: string, label: string, reachable: boolean, reason: string|null}>,
 *   best: {kind: string, url: string, label: string, reachable: boolean, reason: string|null}|null,
 *   reachable: boolean,
 *   reason: string|null,
 *   bindHost: string,
 *   loopback: boolean,
 *   tailscaleServe: boolean,
 * }}
 */
export function evaluatePairingReachability({
  targets = [],
  port = 4097,
  dnsName = null,
  lanIp = null,
  tlsPort = null,
  bindHost = '127.0.0.1',
  tailscaleServeJson = null,
} = {}) {
  const effectiveHost = normalizeHost(bindHost) || '127.0.0.1'
  const loopback = isLoopbackHost(effectiveHost)
  const serve = parseTailscaleServeStatus(tailscaleServeJson, {
    port,
    dnsName,
    tlsPort,
    bindHost: effectiveHost,
  })
  const lanOk = isLanReachableHost(effectiveHost, lanIp)

  const annotated = targets.map((t) => {
    if (t.kind === 'tailscale') {
      return {
        ...t,
        reachable: serve.active,
        reason: serve.active ? null : 'tailscale_serve_inactive',
      }
    }
    if (t.kind === 'lan') {
      return {
        ...t,
        reachable: lanOk,
        reason: lanOk ? null : loopback ? 'loopback_only' : 'bind_host_mismatch',
      }
    }
    return { ...t, reachable: true, reason: 'local_only' }
  })

  const best = annotated.find((t) => (t.kind === 'tailscale' || t.kind === 'lan') && t.reachable) ?? null
  let reason = null
  if (!best) {
    if (dnsName && !serve.active) reason = 'tailscale_serve_inactive'
    else if (loopback) reason = 'loopback_only'
    else if (lanIp) reason = 'bind_host_mismatch'
    else reason = 'no_remote_interface'
  }

  return {
    targets: annotated,
    best,
    reachable: Boolean(best),
    reason,
    bindHost: effectiveHost,
    loopback,
    tailscaleServe: serve.active,
  }
}
