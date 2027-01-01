#!/usr/bin/env node
/**
 * 端末セッションを失効させる（トークンはそのまま）。
 *
 *   node scripts/revoke.mjs            … 全端末のセッションを消去
 *   node scripts/revoke.mjs --list     … 発行済みセッションの一覧
 *
 * ブリッジは起動時に `sessions.json` をメモリへ読み込み、再起動までキャッシュを保持する
 * （実行中のリクエストでディスクへ書き戻すこともある）。失効を反映するには、
 * `hermes-pilot service restart` またはブリッジの手動停止・再起動が必要。
 *
 * トークン自体を変えたい場合は `rm ~/.hermes/plugin-data/hermes-pilot/token` してから
 * `hermes-pilot service restart`（手動起動の場合は停止・再起動）
 * （トークンが変わると過去のセッションは自動的に全失効する）。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const hermesHome = process.env.HERMES_HOME ?? path.join(os.homedir(), '.hermes')
const dataDir = process.env.HM_DATA ?? process.env.HP_DATA_DIR ?? path.join(hermesHome, 'plugin-data', 'hermes-pilot')
const file = path.join(dataDir, 'sessions.json')

let store = { version: 1, tokenFingerprint: '', sessions: {} }
try {
  store = JSON.parse(fs.readFileSync(file, 'utf8'))
} catch {
  console.log('[revoke] セッションはまだありません')
  process.exit(0)
}

const entries = Object.entries(store.sessions ?? {})
if (process.argv.includes('--list')) {
  if (!entries.length) console.log('[revoke] 有効な端末セッション: 0')
  for (const [k, v] of entries) {
    console.log(`  ${k.slice(0, 10)}…  created=${new Date(v.created).toISOString()}  lastSeen=${new Date(v.lastSeen ?? v.created).toISOString()}`)
  }
  process.exit(0)
}

store.sessions = {}
fs.writeFileSync(file, JSON.stringify(store, null, 2), { mode: 0o600 })
console.log(`[revoke] ${entries.length} 台の端末セッションを消去しました。反映するには \`hermes-pilot service restart\`（手動起動の場合はブリッジを停止・再起動）を実行してください`)
