import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPairCodes } from '../src/pair-codes.js'
import { createAuth } from '../src/auth.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hm-pair-'))

test('pair-codes: 8 文字のコードを発行し、1 回だけ使える', () => {
  const cfg = { dataDir: tmp() }
  const codes = createPairCodes(cfg)
  const { code, expiresAt } = codes.mint()
  assert.equal(code.length, 8)
  assert.match(code, /^[A-Z2-9]{8}$/)
  assert.ok(expiresAt > Date.now())
  assert.equal(codes.consume(code), true, '1 回目は通る')
  assert.equal(codes.consume(code), false, '2 回目は通らない（使い捨て）')
})

test('pair-codes: 小文字・前後の空白を許し、期限切れは通さない', () => {
  let now = 1_000_000
  const cfg = { dataDir: tmp() }
  const codes = createPairCodes(cfg, { ttlMs: 1000, now: () => now })
  const a = codes.mint()
  assert.equal(codes.consume(` ${a.code.toLowerCase()} `), true)

  const b = codes.mint()
  now += 1001
  assert.equal(codes.consume(b.code), false, 'TTL を過ぎたら失効')
})

test('pair-codes: 平文コードをディスクに残さない（ハッシュのみ・0600）', () => {
  const cfg = { dataDir: tmp() }
  const codes = createPairCodes(cfg)
  const { code } = codes.mint()
  const file = path.join(cfg.dataDir, 'pair-codes.json')
  const raw = fs.readFileSync(file, 'utf8')
  assert.equal(raw.includes(code), false, '平文コードが保存されている')
  const mode = fs.statSync(file).mode & 0o777
  assert.equal(mode, 0o600)
})

test('pair-codes: 同時保持は上限で頭切りし、古いものから消える', () => {
  let now = 5_000_000
  const cfg = { dataDir: tmp() }
  const codes = createPairCodes(cfg, { max: 3, now: () => now })
  const minted = []
  for (let i = 0; i < 5; i += 1) {
    minted.push(codes.mint().code)
    now += 10
  }
  assert.ok(codes.pending() <= 3)
  assert.equal(codes.consume(minted[0]), false, '古いコードは落ちている')
  assert.equal(codes.consume(minted[4]), true, '最新は生きている')
})

test('auth: ワンタイムコードをセッション Cookie に交換できる（本トークンも従来どおり）', () => {
  const dir = tmp()
  const cfg = {
    dataDir: dir,
    tokenPath: path.join(dir, 'token'),
    auditPath: path.join(dir, 'audit.jsonl'),
    cookieName: 'hm_session',
    sessionTtlMs: 60_000,
  }
  fs.writeFileSync(cfg.tokenPath, 'a'.repeat(64))
  const pairCodes = createPairCodes(cfg)
  const auth = createAuth(cfg, { pairCodes })

  const { code } = pairCodes.mint()
  const cookie = auth.exchange(code)
  assert.ok(cookie, 'コードでログインできる')
  assert.equal(auth.exchange(code), null, '同じコードは 2 回使えない')

  assert.ok(auth.exchange('a'.repeat(64)), '本トークンは従来どおり通る')
  assert.equal(auth.exchange('BOGUSCODE'), null, '無効なコードは弾く')
})

test('pair-codes: 未入力・長さ不正・記号混入のコードを弾く', () => {
  const cfg = { dataDir: tmp() }
  const codes = createPairCodes(cfg)
  codes.mint()

  assert.equal(codes.consume(undefined), false, 'undefined は弾く')
  assert.equal(codes.consume(null), false, 'null は弾く')
  assert.equal(codes.consume('ABCDE'), false, '6 文字未満は弾く')
  assert.equal(codes.consume('A'.repeat(17)), false, '16 文字超は弾く')
  assert.equal(codes.consume('ABCD-1234'), false, '英数字以外の記号を含むコードは弾く')
})

test('pair-codes: codes が非オブジェクトの JSON は空マップとして扱う', () => {
  const dir = tmp()
  const file = path.join(dir, 'pair-codes.json')
  const codes = createPairCodes({ dataDir: dir })

  fs.writeFileSync(file, JSON.stringify({ version: 1, codes: 'not-an-object' }))
  assert.equal(codes.pending(), 0)

  fs.writeFileSync(file, JSON.stringify({ version: 1, codes: null }))
  assert.equal(codes.pending(), 0)

  const { code } = codes.mint()
  assert.equal(codes.consume(code), true)
})

test('pair-codes: created 欠落エントリの退避ソートと期限切れの掃除を行う', () => {
  const now = 2_000_000
  const dir = tmp()
  const file = path.join(dir, 'pair-codes.json')
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      codes: {
        expired: { created: now - 5000, expires: now - 1 },
        legacyA: { expires: now + 60_000 },
        legacyB: { expires: now + 60_000 },
        newest: { created: now - 10, expires: now + 60_000 },
      },
    }),
  )

  const codes = createPairCodes({ dataDir: dir }, { max: 2, now: () => now })
  const { code } = codes.mint()
  assert.equal(codes.pending(), 2)

  const stored = JSON.parse(fs.readFileSync(file, 'utf8')).codes
  assert.equal(stored.expired, undefined, '期限切れエントリは prune で削除される')
  assert.equal(stored.legacyA, undefined, 'created 欠落の古いエントリから退避される')
  assert.equal(stored.legacyB, undefined, 'created 欠落の古いエントリから退避される')
  assert.ok(stored.newest, 'created が新しいエントリは残る')
  assert.equal(codes.consume(code), true)
})

test('pair-codes: 保存先が作成できない場合も例外で落ちずにコードを発行する', () => {
  const dir = tmp()
  const blockerFile = path.join(dir, 'not-a-directory')
  fs.writeFileSync(blockerFile, 'blocker')

  const codes = createPairCodes({ dataDir: blockerFile })
  const { code, expiresAt } = codes.mint()
  assert.equal(code.length, 8)
  assert.ok(expiresAt > Date.now())
})
