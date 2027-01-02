/**
 * 標準ダッシュボード用 `Hermes Pilot` タブの自動検証（T10 受入条件）。
 *
 * 3 層を確かめる:
 *  1. **契約** — `apps/dashboard/manifest.json` の必須キーと、指す先のファイルが実在すること
 *  2. **配置** — 一時 HOME で `node bin/hermes-pilot.mjs init` を 2 回走らせ、
 *     `~/.hermes/plugins/hermes-pilot/` に manifest / entry / api が揃い、壊れないこと。
 *     `--force` だけが既存ファイルを上書きすること
 *  3. **中身** — `index.js` が SDK 前提（IIFE + `window.__HERMES_PLUGIN_SDK__`）で、
 *     生の `fetch(` を使わず、トークン文字列を持たないこと。バックエンドの JSON に
 *     64 文字トークンが出ないことを python3 で実測する
 *
 * `~/.hermes/plugins` の本物は触らない（すべて一時 HOME の中）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DASHBOARD_FILES, DASHBOARD_PLUGIN } from '../../../bin/hermes-pilot.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'bin', 'hermes-pilot.mjs')
const DASH = path.join(ROOT, 'apps', 'dashboard')

/** `~/.hermes/plugins/hermes-pilot/` に出来るはずのファイル（相対）。 */
const EXPECTED = [
  'plugin.yaml',
  '__init__.py',
  'dashboard/manifest.json',
  'dashboard/plugin_api.py',
  'dashboard/pilot_dashboard.py',
  'dashboard/dist/index.js',
  'dashboard/dist/style.css',
]

const read = (rel) => fs.readFileSync(path.join(DASH, rel), 'utf8')

/** 一時 HOME を作る。 */
function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-dashboard-'))
}

/** CLI を一時 HOME で実行する（開発用の上書きは落とす）。 */
function runCli(args, home) {
  const env = { ...process.env, HOME: home, HERMES_HOME: path.join(home, '.hermes') }
  delete env.HM_DATA
  delete env.HP_DATA_DIR
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env, timeout: 120_000 })
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

/** python3 に小さな検証スクリプトを渡し、最後の行の JSON を返す。 */
function runPython(script) {
  const r = spawnSync(
    'python3',
    ['-c', script],
    { encoding: 'utf8', cwd: ROOT, timeout: 60_000 },
  )
  assert.equal(r.status, 0, `python3 failed: ${r.stderr ?? ''}`)
  const lines = String(r.stdout ?? '').trim().split('\n')
  return JSON.parse(lines[lines.length - 1])
}

// ---------------------------------------------------------------- 1. contract

test('manifest: label / icon / tab / entry / css / api が揃い、指す先が実在する', () => {
  const manifest = JSON.parse(read('manifest.json'))
  assert.equal(manifest.name, DASHBOARD_PLUGIN)
  assert.equal(manifest.label, 'Hermes Pilot')
  assert.equal(manifest.icon, 'QrCode')
  // 版はリリースごとに上がるので、正本（package.json）と一致することを見る
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(manifest.version, pkg.version, 'manifest.version は package.json と一致すること')
  assert.ok(manifest.description && manifest.description.length > 20, 'description は説明文であること')
  assert.deepEqual(manifest.tab, { path: '/hermes-pilot', position: 'after:git-ops' })
  assert.equal(manifest.entry, 'dist/index.js')
  assert.equal(manifest.css, 'dist/style.css')
  assert.equal(manifest.api, 'plugin_api.py')

  // リポジトリでは dist/ を切らず、`init` が dist/ 形へ写す。写し元の対応を確かめる。
  const sourceFor = Object.fromEntries(DASHBOARD_FILES.map((f) => [f.to, f.from]))
  for (const key of ['entry', 'css', 'api']) {
    const target = `dashboard/${manifest[key]}`
    const source = sourceFor[target]
    assert.ok(source, `${key} の写し元が DASHBOARD_FILES にあること: ${target}`)
    assert.ok(fs.existsSync(path.join(ROOT, source)), `写し元が実在すること: ${source}`)
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'plugin.yaml')), 'plugin.yaml がルートにあること')
})

test('plugin.yaml: name / description / requires_hermes を持つ', () => {
  const yaml = fs.readFileSync(path.join(ROOT, 'plugin.yaml'), 'utf8')
  assert.match(yaml, /^name: hermes-pilot$/m)
  assert.match(yaml, /^version: \d+\.\d+\.\d+$/m)
  assert.match(yaml, /^description: .{20,}$/m)
  assert.match(yaml, /^requires_hermes: ">=1\.0\.0"$/m)
})

test('plugin_init.py: 有効化できる no-op プラグイン（`register(ctx)`）である', () => {
  const py = read('plugin_init.py')
  assert.match(py, /^def register\(ctx\)/m)
  const importLines = py.split('\n').filter((line) => /^\s*(import|from)\s/.test(line))
  assert.ok(
    importLines.every((line) => line.includes('__future__')),
    `エージェント側の面を作らない（import は __future__ だけ）: ${importLines.join(' / ')}`,
  )
  // インストール後はパッケージ初期化ファイルになる（`hermes plugins enable` の解決先）
  const mapping = Object.fromEntries(DASHBOARD_FILES.map((f) => [f.to, f.from]))
  assert.equal(mapping['__init__.py'], 'apps/dashboard/plugin_init.py')
})

// ------------------------------------------------------------------- 2. files

test('index.js: IIFE が SDK の React と authenticated fetch だけを使う', () => {
  const js = read('index.js')
  assert.match(js, /\(function \(\) \{/)
  assert.match(js, /window\.__HERMES_PLUGIN_SDK__/)
  assert.match(js, /window\.__HERMES_PLUGINS__\.register\("hermes-pilot", App\)/)
  assert.match(js, /SDK\.authedFetch/)
  // トークンを自分で読まない・生 fetch を叩かない（auth はホスト SDK の責務）
  assert.doesNotMatch(js, /[^.\w]fetch\(/, '生の fetch( は使わない')
  assert.doesNotMatch(js, /__HERMES_SESSION_TOKEN__/)
  assert.doesNotMatch(js, /[0-9a-f]{64}/i, 'index.js に 64 文字 hex を置かない')
  // 出力先はこのプラグインの名前空間だけ
  assert.match(js, /var API = "\/api\/plugins\/hermes-pilot"/)
  assert.doesNotMatch(js, /\/api\/plugins\/(?!hermes-pilot)/)
})

test('index.js: QR は 1:1（287px）で <img> 表示する', () => {
  const js = read('index.js')
  assert.match(js, /var QR_SIZE = 287/)
  assert.match(js, /src: data\.qrPng/)
})

test('style.css: クラスは hp- 接頭辞で、色は --color-* トークンから取る', () => {
  const css = read('style.css')
  const classes = new Set((css.match(/\.hp-[a-z0-9-]+/g) ?? []).map((c) => c.slice(1)))
  assert.ok(classes.size >= 20, `hp- クラスが十分にあること（実測 ${classes.size}）`)
  assert.ok(css.includes('--color-card'), 'ホストの --color-* トークンを使うこと')
  assert.ok(css.includes('image-rendering: pixelated'), 'QR をぼかさないこと')
})

test('pilot_dashboard.py: 返す JSON にトークン（64 文字 hex）が混ざらない', () => {
  const script = `
import importlib.util, json, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("pd_probe", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_probe"] = m; spec.loader.exec_module(m)

token = "0123456789abcdef" * 4  # 64 文字・ダミー
tmp = Path(tempfile.mkdtemp())
(tmp / "Projects").mkdir()
(tmp / "token").write_text(token)
(tmp / "config.json").write_text(json.dumps({"lang": "en", "scanDirs": ["~/Projects"], "servicePort": 4097, "tlsPort": 8444, "tailscaleDns": "box.tailnet.ts.net"}))
paths = {"home": tmp, "hermesHome": tmp / ".hermes", "dataDir": tmp,
         "configPath": tmp / "config.json", "tokenPath": tmp / "token",
         "dashboardMetaPath": tmp / "dashboard.json"}

def fake_get(base, path, tok):
    if path == "/api/me":
        return {"ok": True, "version": "0.1.0", "token": tok}
    if path == "/api/capabilities":
        return {"os": "darwin", "serviceManager": "launchd", "hasTailscale": True,
                "hasHermesCli": True, "pilotServiceUnit": "ai.hermes.pilot"}
    if path == "/api/auth/pairing":
        return {"ok": True, "qrPng": "data:image/png;base64,AAAA",
                "targets": [{"label": "LAN", "url": "http://10.0.0.2:4097/#t=deadbeef"}],
                "expiresAt": 1760000000000, "port": 4097, "tlsPort": 8444, "token": tok}
    raise AssertionError(path)

status = m.build_status(paths, get=fake_get,
                        service=lambda: {"manager": "launchd", "unit": "ai.hermes.pilot", "state": "running"},
                        ip_lookup=lambda: "10.0.0.2")
pairing = m.build_pairing(paths, get=fake_get)
config = m.read_config(paths["configPath"])
blob = json.dumps([status, pairing, config])
bad = m.validate_config({"scanDirs": ["~/nope"], "tlsPort": "0", "servicePort": "70000", "tailscaleDns": "no host"},
                        home=tmp)
good = m.validate_config({"lang": "ja", "scanDirs": ["~/Projects"], "tlsPort": "", "servicePort": 4097,
                          "tailscaleDns": "box.tailnet.ts.net"}, home=tmp)
home_dir = m.validate_config({"scanDirs": ["~"], "servicePort": 4097}, home=tmp)
svc = m.service_status(platform="linux", run=lambda argv: (0, "active"))
print(json.dumps({
  "tokenInPayload": token in blob,
  "statusKeys": sorted(status.keys()),
  "pairingKeys": sorted(pairing.keys()),
  "bridge": status["bridge"],
  "lanUrl": status["lanUrl"],
  "tailscaleUrl": status["tailscaleUrl"],
  "qrIsPng": pairing["qrPng"].startswith("data:image/png;base64,"),
  "expiresAt": pairing["expiresAt"],
  "badErrors": bad["errors"],
  "goodValue": good["value"],
  "homeError": home_dir["errors"].get("scanDirs"),
  "svc": svc,
}))
`
  const out = runPython(script)
  assert.equal(out.tokenInPayload, false, 'トークンが JSON に含まれてはいけない')
  assert.deepEqual(out.statusKeys, [
    'bridge',
    'capabilities',
    'dataDir',
    'lanUrl',
    'ok',
    'port',
    'service',
    'tailscaleUrl',
  ])
  assert.deepEqual(out.pairingKeys, ['expiresAt', 'ok', 'port', 'qrPng', 'tailscale', 'targets', 'tlsPort'])
  assert.deepEqual(out.bridge, { reachable: true, version: '0.1.0' })
  assert.equal(out.lanUrl, 'http://10.0.0.2:4097/')
  assert.equal(out.tailscaleUrl, 'https://box.tailnet.ts.net:8444/')
  assert.equal(out.qrIsPng, true)
  assert.equal(out.expiresAt, 1760000000000)
  assert.equal(out.badErrors.scanDirs, 'not_a_directory')
  assert.equal(out.badErrors.tlsPort, 'out_of_range')
  assert.equal(out.badErrors.servicePort, 'out_of_range')
  assert.equal(out.badErrors.tailscaleDns, 'invalid_hostname')
  assert.deepEqual(out.goodValue, {
    lang: 'ja',
    scanDirs: ['~/Projects'],
    tlsPort: null,
    servicePort: 4097,
    tailscaleDns: 'box.tailnet.ts.net',
  })
  assert.equal(out.homeError, 'home_directory', 'ホーム直下そのものはスキャン対象にしない')
  assert.deepEqual(out.svc, { manager: 'systemd', unit: 'hermes-pilot.service', state: 'running' })
})

test('pilot_dashboard.py: config の書き込みは tmp→rename のアトミック・0600', () => {
  const script = `
import importlib.util, json, os, sys, tempfile
from pathlib import Path
spec = importlib.util.spec_from_file_location("pd_probe2", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_probe2"] = m; spec.loader.exec_module(m)
tmp = Path(tempfile.mkdtemp())
target = tmp / "config.json"
m.write_config_atomic(target, {"lang": "en", "scanDirs": ["~/Projects"], "tlsPort": 8444,
                               "tailscaleDns": "box.tailnet.ts.net", "servicePort": 4097})
leftovers = [p.name for p in tmp.iterdir() if p.name != "config.json"]
print(json.dumps({
  "mode": oct(os.stat(target).st_mode & 0o777),
  "body": json.loads(target.read_text()),
  "leftovers": leftovers,
}))
`
  const out = runPython(script)
  assert.equal(out.mode, '0o600')
  assert.equal(out.body.servicePort, 4097)
  assert.equal(out.body.tlsPort, 8444)
  assert.deepEqual(out.leftovers, [], '一時ファイルを残さない')
})

test('python ファイル: python3 -m py_compile が exit 0', () => {
  const r = spawnSync(
    'python3',
    ['-m', 'py_compile', 'apps/dashboard/plugin_api.py', 'apps/dashboard/pilot_dashboard.py', 'apps/dashboard/plugin_init.py'],
    { encoding: 'utf8', cwd: ROOT, timeout: 60_000 },
  )
  assert.equal(r.status, 0, r.stderr ?? '')
})

test('plugin_api.py: router を公開し、5 本のルートを /api/plugins/hermes-pilot 配下に置く', () => {
  const py = read('plugin_api.py')
  assert.match(py, /^router = APIRouter\(\)$/m)
  for (const route of ['@router.get("/status")', '@router.get("/pairing")', '@router.get("/config")', '@router.put("/config")', '@router.post("/service/{action}")']) {
    assert.ok(py.includes(route), `${route} が必要`)
  }
  // prefix はホストが付ける（このファイルに焼き込まない）
  assert.doesNotMatch(py, /APIRouter\(prefix=/)
  assert.doesNotMatch(py, /[0-9a-f]{64}/i)
})

// -------------------------------------------------------------- 3. install

test('init: 一時 HOME に dashboard 一式を配置し、2 回目でも壊れない', () => {
  const home = tempHome()
  const first = runCli(['init'], home)
  assert.equal(first.status, 0, first.out)
  const root = path.join(home, '.hermes', 'plugins', DASHBOARD_PLUGIN)
  for (const rel of EXPECTED) {
    assert.ok(fs.existsSync(path.join(root, rel)), `init 後にあること: ${rel}`)
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'dashboard', 'manifest.json'), 'utf8'))
  assert.equal(manifest.label, 'Hermes Pilot')
  assert.equal(manifest.entry, 'dist/index.js')
  assert.ok(fs.statSync(path.join(root, 'dashboard', 'dist', 'index.js')).size > 1000)

  // 手を入れたファイルは 2 回目の init で消えない（冪等・上書きしない）
  const stylePath = path.join(root, 'dashboard', 'dist', 'style.css')
  fs.writeFileSync(stylePath, '/* local tweak */\n')
  const second = runCli(['init'], home)
  assert.equal(second.status, 0, second.out)
  assert.equal(fs.readFileSync(stylePath, 'utf8'), '/* local tweak */\n')

  // --force だけが上書きする
  const forced = runCli(['init', '--force'], home)
  assert.equal(forced.status, 0, forced.out)
  assert.match(fs.readFileSync(stylePath, 'utf8'), /\.hp-root/)
})

test('init: dashboard.json に CLI の絶対パスを記録する（サービス操作の手掛かり）', () => {
  const home = tempHome()
  const r = runCli(['init'], home)
  assert.equal(r.status, 0, r.out)
  const metaPath = path.join(home, '.hermes', 'plugin-data', 'hermes-pilot', 'dashboard.json')
  assert.ok(fs.existsSync(metaPath), 'dashboard.json があること')
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
  assert.equal(meta.plugin, 'hermes-pilot')
  assert.equal(meta.cli, path.join(ROOT, 'bin', 'hermes-pilot.mjs'))
  assert.ok(fs.existsSync(meta.cli))
  assert.equal(fs.statSync(metaPath).mode & 0o777, 0o600)
})

// ------------------------------------------- 4. P4: repos / snippets / logs

test('plugin_api.py: /repos・/snippets・/logs のルートを持つ（scanDirs 同期・秘匿）', () => {
  const py = read('plugin_api.py')
  for (const route of [
    '@router.get("/repos")',
    '@router.post("/repos")',
    '@router.get("/snippets")',
    '@router.put("/snippets")',
    '@router.get("/logs")',
  ]) {
    assert.ok(py.includes(route), `${route} が必要`)
  }
  assert.match(py, /alias="file"/, '`file` クエリは alias で受ける')
  assert.match(py, /pattern="\^\(gateway\|errors\|pilot\|audit\)\$"/, 'ログ名はホワイトリスト')
  assert.match(py, /logic\.sync_scan_dirs\(/, 'PUT /config が scanDirs を同期する')
  assert.doesNotMatch(py, /[0-9a-f]{64}/i, '64 文字 hex を置かない')
})

test('index.js / style.css: Repositories・Snippets・Logs のカードを持つ', () => {
  const js = read('index.js')
  for (const section of ['RepositoriesSection', 'SnippetsSection', 'LogsSection']) {
    assert.ok(js.includes(`function ${section}`), `${section} があること`)
    assert.ok(js.includes(`h(${section},`), `${section} が App に載っていること`)
  }
  assert.match(js, /var LOG_FILES = \["gateway", "errors", "pilot", "audit"\]/)
  assert.match(js, /request\("\/repos"\)/)
  assert.match(js, /\/snippets\?kind=" \+ kind \+ "&lang=" \+ lang/)
  assert.match(js, /\/logs\?file=" \+ name \+ "&lines=" \+ lines/)
  assert.doesNotMatch(js, /[.\w]fetch\(/, '生の fetch( は使わない')

  const css = read('style.css')
  for (const cls of ['.hp-repo', '.hp-tab', '.hp-toggle', '.hp-log', '.hp-snippet']) {
    assert.ok(css.includes(cls), `${cls} のスタイルがあること`)
  }
})

test('pilot_dashboard.py: scanDirs を repos.json へ同期し、repos/*/snippets/logs を返す（トークン非混入）', () => {
  const script = `
import importlib.util, json, os, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("pd_probe4", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_probe4"] = m; spec.loader.exec_module(m)

tmp = Path(tempfile.mkdtemp())
(tmp / "Projects" / "alpha" / ".git").mkdir(parents=True)
(tmp / "Projects" / "beta" / ".git").mkdir(parents=True)
if not (tmp / "projects").exists():
    (tmp / "projects").symlink_to(tmp / "Projects")
(tmp / "work").mkdir()
(tmp / "logs").mkdir()
token = "0123456789abcdef" * 4
(tmp / "token").write_text(token)
(tmp / "config.json").write_text(json.dumps({"lang": "en", "scanDirs": ["~/Projects"], "servicePort": 4097}))
paths = {"home": tmp, "hermesHome": tmp / ".hermes", "dataDir": tmp,
         "configPath": tmp / "config.json", "tokenPath": tmp / "token",
         "dashboardMetaPath": tmp / "dashboard.json", "reposPath": tmp / "repos.json",
         "snippetsPath": tmp / "snippets.json", "termSnippetsPath": tmp / "term-snippets.json",
         "auditPath": tmp / "audit.jsonl", "logDir": tmp / "logs"}

def down(*a, **k):
    raise m.BridgeUnavailable("bridge down")

calls = []
def bridge(base, path, tok, **kw):
    calls.append({"path": path, "method": kw.get("method", "GET"), "body": kw.get("body")})
    method = kw.get("method", "GET")
    if path == "/api/repos" and method == "POST":
        return {"ok": True, "scanDirs": (kw.get("body") or {}).get("scanDirs")}
    if path == "/api/repos" and method == "GET":
        return {"repos": [{"id": "alpha", "label": "alpha", "path": str(tmp / "Projects" / "alpha"),
                           "source": "scan", "pinned": False, "boards": []}],
                "scanDirs": ["~/Projects"]}
    if path.startswith("/api/snippets"):
        return {"snippets": [], "allSnippets": [{"id": "review", "label": "Bug Review", "text": "x",
                                                 "hot": True, "hidden": False, "custom": False}],
                "overrides": {"review": {"hidden": True}},
                "custom": [{"id": "c-1", "label": "L", "text": "T", "hot": False, "custom": True}],
                "customMax": 16, "hotLimit": 8}
    if path == "/api/repos/scan":
        return {"ok": True, "repos": [], "scanDirs": []}
    raise AssertionError(path)

cfg_before = m.build_config(paths)
dedupe_check = m._dedupe_scan_dirs(["~/Projects", "~/projects"], tmp)
dedupe_check_rev = m._dedupe_scan_dirs(["~/projects", "~/Projects"], tmp)
default_repos_scan = m.default_repos_config(tmp)["scanDirs"]
sync_file = m.sync_scan_dirs(paths, ["~/Projects", "~/work"], request=down)
repos_path_body = json.loads((tmp / "repos.json").read_text())
repos_file = m.build_repos(paths, request=down)
pin = m.repos_action(paths, {"action": "pin", "id": "alpha"}, request=down)
hidden = m.repos_action(paths, {"action": "hide", "id": "beta"}, request=down)
unhide = m.repos_action(paths, {"action": "unhide", "id": "beta"}, request=down)
add_bad = m.repos_action(paths, {"action": "add", "path": str(tmp / "logs")}, request=down)
bad_action = m.repos_action(paths, {"action": "nope"}, request=down)

sync_bridge = m.sync_scan_dirs(paths, ["~/Projects"], request=bridge)
repos_bridge = m.build_repos(paths, request=bridge)
snippets = m.build_snippets(paths, "chat", "ja", request=bridge)
term_saved = m.save_snippets(paths, "term", "en",
                             {"custom": [{"label": "端末", "text": "ls -la", "run": False}],
                              "overrides": {"uptime": {"hot": True}}}, request=down)
chat_reset = m.save_snippets(paths, "chat", "en", {"reset": True}, request=down)

(tmp / "logs" / "gateway.log").write_text("boot\\nGET /api/me?t=%s\\npair http://127.0.0.1:4097/?token=E8Z3CP4H\\n" % token)
logs = m.build_logs(paths, "gateway", 50)
audit = m.build_logs(paths, "audit", 5)

try:
    m.build_logs(paths, "../../etc/passwd", 5)
    traversal = False
except ValueError:
    traversal = True

blob = json.dumps([sync_file, repos_file, pin, hidden, unhide, snippets, term_saved, chat_reset,
                   logs, audit, m.build_config(paths)])
print(json.dumps({
  "configSourceBefore": cfg_before["scanDirsSource"],
  "configSourceAfter": m.build_config(paths)["scanDirsSource"],
  "dedupeCheck": dedupe_check,
  "dedupeCheckRev": dedupe_check_rev,
  "defaultReposScan": default_repos_scan,
  "syncFile": sync_file,
  "reposPathBody": repos_path_body,
  "reposFileSource": repos_file["source"],
  "reposFileIds": [r["id"] for r in repos_file["repos"]],
  "reposFileHidden": repos_file["config"]["hidden"],
  "pinPinned": [r["pinned"] for r in pin["repos"]],
  "afterHide": [r["id"] for r in hidden["repos"]],
  "afterUnhide": [r["id"] for r in unhide["repos"]],
  "addBadCode": add_bad.get("code"),
  "badActionCode": bad_action.get("code"),
  "syncBridgeSource": sync_bridge["source"],
  "bridgeCalls": calls,
  "reposBridgeSource": repos_bridge["source"],
  "snippets": {"source": snippets["source"], "all": len(snippets["allSnippets"]),
               "overrides": snippets["overrides"], "custom": len(snippets["custom"])},
  "termStore": json.loads((tmp / "term-snippets.json").read_text()),
  "chatStore": json.loads((tmp / "snippets.json").read_text()),
  "logs": {"shown": logs["shown"], "lines": logs["lines"], "missing": logs["missing"]},
  "auditMissing": audit["missing"],
  "traversalRejected": traversal,
  "tokenInBlob": token in blob,
  "mode": oct(os.stat(tmp / "repos.json").st_mode & 0o777),
  "leftovers": [p.name for p in tmp.iterdir() if p.name.startswith(".")],
}))
`
  const out = runPython(script)

  // G3: repos.json が scanDirs の正になる
  assert.equal(out.configSourceBefore, 'config.json', 'repos.json が無いうちは config.json')
  assert.equal(out.configSourceAfter, 'repos.json')
  assert.deepEqual(out.dedupeCheck, ['~/Projects'])
  assert.deepEqual(out.dedupeCheckRev, ['~/Projects'])
  assert.deepEqual(out.defaultReposScan, ['~/Projects'])
  assert.equal(out.syncFile.source, 'file', 'ブリッジ停止時はファイルへ直接書く')
  assert.deepEqual(out.syncFile.scanDirs, ['~/Projects', '~/work'])
  assert.deepEqual(out.reposPathBody.scanDirs, ['~/Projects', '~/work'])
  assert.equal(out.mode, '0o600')
  assert.deepEqual(out.leftovers, [])

  // リポジトリ操作（ブリッジ停止時はファイル）
  assert.equal(out.reposFileSource, 'file')
  assert.deepEqual(out.reposFileIds, ['alpha', 'beta'])
  assert.deepEqual(out.pinPinned, [true, false])
  assert.deepEqual(out.afterHide, ['alpha'])
  assert.deepEqual(out.afterUnhide, ['alpha', 'beta'])
  assert.equal(out.addBadCode, 'not_git_repo')
  assert.equal(out.badActionCode, 'invalid_action')
  assert.deepEqual(out.reposFileHidden, out.reposPathBody.hidden)

  // ブリッジ経由の同期は source:"bridge" で、POST が飛ぶ
  assert.equal(out.syncBridgeSource, 'bridge')
  assert.ok(
    out.bridgeCalls.some((c) => c.path === '/api/repos' && c.method === 'POST'),
    'ブリッジ /api/repos へ POST すること',
  )
  assert.equal(out.reposBridgeSource, 'bridge')

  // スニペット
  assert.equal(out.snippets.source, 'bridge')
  assert.equal(out.snippets.all, 1)
  assert.deepEqual(out.snippets.overrides, { review: { hidden: true } })
  assert.equal(out.termStore.version, 2)
  assert.deepEqual(out.termStore.overrides, { uptime: { hot: true } })
  assert.equal(out.termStore.custom[0].text, 'ls -la')
  assert.equal(out.termStore.custom[0].run, false)
  assert.match(out.termStore.custom[0].id, /^c-/)
  assert.deepEqual(out.chatStore, { version: 2, overrides: {}, custom: [] })

  // ログ: トークンは必ず伏せる
  assert.equal(out.logs.shown, 3)
  assert.ok(out.logs.lines.some((l) => l.includes('<redacted>')), 'トークンを伏せること')
  assert.ok(
    out.logs.lines.some((l) => l.includes('token=<redacted>')),
    'ペアリングコードもクエリごと伏せること',
  )
  assert.ok(!out.logs.lines.some((l) => l.includes('E8Z3CP4H')), 'ペアリングコードを残さない')
  const rawLog = JSON.stringify(out.logs)
  assert.ok(!rawLog.includes('E8Z3CP4H'), '生のコードが混ざらない')
  assert.equal(out.auditMissing, true, '無いログは missing:true')
  assert.equal(out.traversalRejected, true)
  assert.equal(out.tokenInBlob, false, 'どのレスポンスにも 64 文字トークンが入らない')
})

test('index.js / style.css: ヘッダの EN/日本語 切替・セクションジャンプ・監査 8 件アコーディオン', () => {
  const js = read('index.js')

  // 言語: localStorage の明示選択 → config.json の ja → ブラウザ言語（SPEC V3 §3.5 / D5）
  assert.match(js, /var LANG_KEY = "hp\.dashboard\.lang"/)
  assert.match(js, /window\.localStorage\.setItem\(LANG_KEY, value\)/)
  assert.match(js, /function pickLang\(stored, configLang, browserLang\)/)
  assert.ok(js.includes('h(LangSwitch, { t: t, lang: lang, onChange: changeLang })'), 'ヘッダに切替があること')
  assert.ok(js.includes('onLangChange: changeLang'), '設定フォームの選択も即時反映すること')
  // 即時反映＋永続化は lang 単体の PUT（他フィールドはサーバ側のマージで残る）
  assert.match(js, /body: JSON\.stringify\(\{ lang: next \}\)/)
  assert.match(js, /lang: props\.langChoice \|\| "auto",/)
  assert.match(js, /langChoice: langChoice/)
  assert.ok(js.includes('{ value: "auto", label: t.langAuto }'), '設定フォームは auto / en / ja の 3 択')
  // スニペットの既定言語はヘッダの切替に追従する
  assert.match(js, /setLang\(props\.lang === "ja" \? "ja" : "en"\)/)

  // セクションショートカット: 7 枚のカード id とナビ項目が 1:1 で並ぶ
  for (const id of ['pairing', 'repos', 'settings', 'snippets', 'logs', 'service', 'links']) {
    const target = `hp-sec-${id}`
    const refs = js.match(new RegExp(`id: "${target}"`, 'g')) ?? []
    assert.ok(refs.length >= 2, `${target}: カード id とナビ項目の両方が要る（実測 ${refs.length}）`)
  }
  assert.match(js, /el\.scrollIntoView\(\{ behavior: "smooth", block: "start" \}\)/)
  assert.match(js, /prefers-reduced-motion: reduce/, 'アニメを抑制する設定では即ジャンプ')

  // 監査ログ: 最新 8 件 → 9 件目以降をアコーディオン
  assert.match(js, /var AUDIT_VISIBLE = 8/)
  assert.match(js, /auditEntries\.slice\(0, AUDIT_VISIBLE\)/)
  assert.match(js, /var auditShown = expanded \? auditEntries : auditHead/)
  assert.match(js, /t\.auditShowMore\.replace\("\{n\}", String\(auditRest\.length\)\)/)

  const css = read('style.css')
  for (const cls of ['.hp-lang', '.hp-lang-active', '.hp-nav', '.hp-nav-chip', '.hp-audit', '.hp-audit-row', '.hp-field-select']) {
    assert.ok(css.includes(cls), `${cls} のスタイルがあること`)
  }
})

test('index.js: 日本語表記「端末」→「ターミナル」に統一（SPEC V7 §3.5 / D37）', () => {
  const js = read('index.js')
  // ターミナル機能を指す日本語は「ターミナル」（英語は従来どおり Terminal）
  assert.ok(js.includes('tabTerm: "ターミナル"'), '日本語タブが「端末」のまま')
  assert.ok(
    js.includes('snippetsLead: "チャットとターミナルの定型文。Hot にすると PWA のクイックバーに出ます。"'),
    'スニペットの説明文が旧表記',
  )
  assert.ok(js.includes('tabTerm: "Terminal"'), '英語表記が壊れた')
  assert.equal(js.includes('tabTerm: "端末"'), false)
  assert.equal(js.includes('チャットと端末の定型文'), false)
})

test('pilot_dashboard.py: audit は新しい順の構造化 entries を返し、内部で redact する', () => {
  const token = '0123456789abcdef'.repeat(4)
  const script = `
import importlib.util, json, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("pd_probe5", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_probe5"] = m; spec.loader.exec_module(m)

tmp = Path(tempfile.mkdtemp())
(tmp / "logs").mkdir()
token = "0123456789abcdef" * 4
(tmp / "token").write_text(token)
rows = [
    {"at": "2026-11-14T01:00:00.000Z", "kind": "auth.pairing", "target": "lan"},
    {"at": "2026-11-14T02:00:00.000Z", "kind": "repos.save", "ok": False, "path": "~/Projects/x"},
    {"at": "2026-11-14T03:00:00.000Z", "kind": "kanban.comment", "board": "mobile", "chars": 12,
     "url": "http://127.0.0.1:4097/?t=" + token},
]
raw = "\\n".join(json.dumps(r) for r in rows)
raw += "\\n" + '{"at": "2026-11-14T04:00:00.000Z", "kind": "half'
(tmp / "audit.jsonl").write_text(raw + "\\n")
paths = {"home": tmp, "hermesHome": tmp / ".hermes", "dataDir": tmp,
         "configPath": tmp / "config.json", "tokenPath": tmp / "token",
         "dashboardMetaPath": tmp / "dashboard.json",
         "auditPath": tmp / "audit.jsonl", "logDir": tmp / "logs"}

out = m.build_logs(paths, name="audit", lines=10)
plain = m.build_logs(paths, name="gateway", lines=10)
auto = m.validate_config({"lang": "auto", "scanDirs": ["~/Projects"], "servicePort": 4097},
                         home=tmp, is_dir=lambda p: True)
print(json.dumps({
  "entries": out["entries"],
  "shown": out["shown"],
  "blob": json.dumps(out),
  "plainHasEntries": "entries" in plain,
  "autoLang": auto["value"].get("lang"),
}))
`
  const out = runPython(script)
  assert.equal(out.shown, 4)
  assert.equal(out.entries.length, 4, '壊れた行も 1 行として残す')
  assert.equal(out.entries[0].at, '', '解析できない行は at 空で detail に生文字列')
  assert.match(out.entries[0].detail, /half/)
  assert.equal(out.entries[1].at, '2026-11-14T03:00:00.000Z', '新しい順（末尾が先頭）')
  assert.equal(out.entries[1].kind, 'kanban.comment')
  assert.match(out.entries[1].detail, /board=mobile/)
  assert.match(out.entries[1].detail, /<redacted>/, '構造化フィールドでもトークンを伏せる')
  assert.equal(out.entries[2].ok, false)
  assert.equal(out.entries[3].kind, 'auth.pairing')
  assert.ok(!out.blob.includes(token), '64 文字トークンは entries にも残さない')
  assert.equal(out.plainHasEntries, false, 'audit 以外は lines だけを返す')
  assert.equal(out.autoLang, 'auto', 'config.json の lang は en|ja|auto（auto = ブラウザ追従）')
})


// ---------------------------------- 5. V5-3: pipeline & architect panel

test('plugin_api.py: /pipeline の GET/POST を公開する（SPEC V5 §3.2 / D25）', () => {
  const py = read('plugin_api.py')
  assert.ok(py.includes('@router.get("/pipeline")'), 'GET /pipeline が必要')
  assert.ok(py.includes('@router.post("/pipeline")'), 'POST /pipeline が必要')
  assert.ok(py.includes('logic.build_pipeline'), 'ロジックは pilot_dashboard.py 側に置く')
  assert.ok(py.includes('logic.pipeline_action'))
})

test('index.js: パイプラインカードを登録する（ナビ・本体の両方）', () => {
  const js = read('index.js')
  assert.match(js, /id: "hp-sec-pipeline", key: "pipelineTitle"/)
  assert.match(js, /h\(PipelineSection, \{ t: t \}\)/)
  assert.match(js, /request\("\/pipeline"/)
  assert.doesNotMatch(js, /[0-9a-f]{64}/i, 'index.js に 64 文字 hex を置かない')
})

test('pilot_dashboard.py: build_pipeline が runner/適用状態/未起票を返し、トークンを漏らさない', () => {
  const script = `
import importlib.util, json, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("pd_pipe", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_pipe"] = m; spec.loader.exec_module(m)

token = "0123456789abcdef" * 4
tmp = Path(tempfile.mkdtemp())
(tmp / "Projects").mkdir()
(tmp / "token").write_text(token)
(tmp / "config.json").write_text(json.dumps({"lang": "en", "scanDirs": ["~/Projects"], "servicePort": 4097}))
paths = {"home": tmp, "hermesHome": tmp / ".hermes", "dataDir": tmp,
         "configPath": tmp / "config.json", "tokenPath": tmp / "token",
         "dashboardMetaPath": tmp / "dashboard.json"}

seen = []
def fake(base, path, tok, *, method="GET", body=None, timeout=4.0):
    seen.append((path, method, body))
    if path == "/api/architect/config":
        if method == "PUT":
            return {"ok": True, "runner": body.get("runner")}
        return {"ok": True, "runner": "hermes"}
    if path == "/api/pipeline/status":
        return {"ok": True, "soul": {"applied": True, "backups": 1},
                "hermes": {"present": ["quick-review", "annotation", "spec-architect"], "missing": []},
                "antigravity": [{"id": "gemini-plugins", "available": True, "present": ["spec-architect"], "missing": []}]}
    if path.startswith("/api/architect/jobs"):
        return {"ok": True, "jobs": [{"id": "arch-1", "status": "spec_ready", "runner": "hermes",
                                      "autoStart": True, "spec": "docs/SPEC-V5.md", "createdAt": 1}],
                "pending": [{"path": "docs/SPEC-V5.md", "title": "V5", "pendingCount": 3}],
                "specReady": [{"spec": "docs/SPEC-V5.md", "title": "V5", "batchCount": 6, "launched": False}]}
    if path == "/api/pipeline/optimize":
        return {"ok": True, "soul": {"mode": "replaced", "changed": True}}
    raise AssertionError(path)

data = m.build_pipeline(paths, board="hermes-pilot", request=fake)
set_runner = m.pipeline_action(paths, {"action": "setRunner", "runner": "hermes"}, request=fake)
old_runner = m.pipeline_action(paths, {"action": "setRunner", "runner": "antigravity"}, request=fake)
bad_runner = m.pipeline_action(paths, {"action": "setRunner", "runner": "gpt"}, request=fake)
bad_action = m.pipeline_action(paths, {"action": "nope"}, request=fake)
opt = m.pipeline_action(paths, {"action": "optimize"}, request=fake)

def down(base, path, tok, *, method="GET", body=None, timeout=4.0):
    raise m.BridgeUnavailable("bridge down")

offline = m.build_pipeline(paths, request=down)
print(json.dumps({
  "runner": data["runner"], "agyKey": "hasAgyCli" in data,
  "soul": data["pipeline"]["soul"]["applied"],
  "skills": len(data["pipeline"]["hermes"]["present"]),
  "jobs": len(data["jobs"]), "pending": data["pending"][0]["pendingCount"],
  "ready": data["specReady"][0]["batchCount"],
  "boardQuery": [p for p, meth, b in seen if p.startswith("/api/architect/jobs")],
  "tokenLeak": token in json.dumps(data),
  "setRunner": set_runner.get("ok"), "setRunnerMethod": [m2 for p, m2, b in seen if p == "/api/architect/config"],
  "oldRunner": old_runner.get("code"), "badRunner": bad_runner.get("code"), "badAction": bad_action.get("code"),
  "optimizeOk": opt.get("ok"), "optimizeAction": opt.get("action"),
  "offline": [offline["source"], offline["ok"], offline["runner"]],
}))`
  const out = runPython(script)
  assert.equal(out.runner, 'hermes', 'ランナーは Hermes Native 固定')
  assert.equal(out.agyKey, false, 'hasAgyCli は /pipeline の payload から消えている')
  assert.equal(out.soul, true, 'SOUL.md の適用状態をそのまま返す')
  assert.equal(out.skills, 3)
  assert.equal(out.jobs, 1)
  assert.equal(out.pending, 3)
  assert.equal(out.ready, 6)
  assert.ok(out.boardQuery[0].includes('board=hermes-pilot'), 'ボードを渡すと jobs の絞り込みに入る')
  assert.equal(out.tokenLeak, false, '64 文字トークンは返さない')
  assert.equal(out.setRunner, true)
  assert.ok(out.setRunnerMethod.includes('PUT'), 'ランナー変更は PUT で送る')
  assert.equal(out.oldRunner, 'invalid_runner', 'hermes 以外のランナーは受け付けない')
  assert.equal(out.badRunner, 'invalid_runner')
  assert.equal(out.badAction, 'invalid_action')
  assert.equal(out.optimizeOk, true)
  assert.equal(out.optimizeAction, 'optimize')
  assert.deepEqual(out.offline, ['offline', true, 'hermes'], 'ブリッジ停止でもカードは描ける（既定 hermes）')
})

test('pilot_dashboard.py: write_config_atomic が pilotProfile を保持し、build_pipeline / setProfile がプロファイルを扱う', () => {
  const script = `
import importlib.util, json, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("pd_prof", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_prof"] = m; spec.loader.exec_module(m)

tmp = Path(tempfile.mkdtemp())
cfg_path = tmp / "config.json"
cfg_path.write_text(json.dumps({"lang": "ja", "scanDirs": ["~/Projects"], "servicePort": 4097, "pilotProfile": "custom-p"}))
m.write_config_atomic(cfg_path, {"lang": "en", "scanDirs": ["~/Projects"], "servicePort": 4098})
after_cfg = json.loads(cfg_path.read_text())

(tmp / "token").write_text("tok")
paths = {"home": tmp, "hermesHome": tmp / ".hermes", "dataDir": tmp, "configPath": cfg_path, "tokenPath": tmp / "token"}
calls = []
def fake(base, path, tok, *, method="GET", body=None, timeout=4.0):
    calls.append((path, method, body))
    if path == "/api/architect/config":
        return {"ok": True, "runner": "hermes"}
    if path == "/api/pipeline/status":
        return {
            "ok": True,
            "pilotProfile": "custom-p",
            "availableProfiles": ["mobile", "custom-p", "default"],
            "profileSkills": {"profile": "custom-p", "present": ["quick-review"], "missing": []},
            "hermes": {"present": ["quick-review"], "missing": []},
            "soul": {"applied": True},
        }
    if path.startswith("/api/architect/jobs"):
        return {"ok": True, "jobs": [], "pending": [], "specReady": []}
    if path == "/api/pipeline/profile":
        return {"ok": True, "pilotProfile": (body or {}).get("profile")}
    raise AssertionError(path)

pip = m.build_pipeline(paths, request=fake)
set_prof = m.pipeline_action(paths, {"action": "setProfile", "profile": "alt-prof"}, request=fake)
print(json.dumps({
    "preservedProfile": after_cfg.get("pilotProfile"),
    "langUpdated": after_cfg.get("lang"),
    "fwdProfile": (pip.get("pipeline") or {}).get("pilotProfile"),
    "fwdAvail": (pip.get("pipeline") or {}).get("availableProfiles"),
    "fwdSkills": ((pip.get("pipeline") or {}).get("profileSkills") or {}).get("profile"),
    "setProfOk": set_prof.get("ok"),
    "setProfValue": set_prof.get("pilotProfile"),
    "profCall": [c for c in calls if c[0] == "/api/pipeline/profile"],
}))`
  const out = runPython(script)
  assert.equal(out.preservedProfile, 'custom-p')
  assert.equal(out.langUpdated, 'en')
  assert.equal(out.fwdProfile, 'custom-p')
  assert.deepEqual(out.fwdAvail, ['mobile', 'custom-p', 'default'])
  assert.equal(out.fwdSkills, 'custom-p')
  assert.equal(out.setProfOk, true)
  assert.equal(out.setProfValue, 'alt-prof')
  assert.equal(out.profCall.length, 1)
  assert.equal(out.profCall[0][1], 'POST')
})

test('pilot_dashboard.py: build_pipeline skips /api/architect/config and runs the two bridge calls concurrently', () => {
  const script = `
import importlib.util, json, sys, tempfile, threading
from pathlib import Path

spec = importlib.util.spec_from_file_location("pd_par", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_par"] = m; spec.loader.exec_module(m)

tmp = Path(tempfile.mkdtemp())
(tmp / "token").write_text("0123456789abcdef" * 4)
(tmp / "config.json").write_text(json.dumps({"lang": "en", "scanDirs": ["~/Projects"], "servicePort": 4097}))
paths = {"home": tmp, "hermesHome": tmp / ".hermes", "dataDir": tmp, "configPath": tmp / "config.json", "tokenPath": tmp / "token"}

lock = threading.Lock()
def make_tracker():
    barrier = threading.Barrier(2, timeout=2.0)
    state = {"in_flight": 0, "max_in_flight": 0, "passed": 0, "broken": False}
    def enter():
        with lock:
            state["in_flight"] += 1
            if state["in_flight"] > state["max_in_flight"]:
                state["max_in_flight"] = state["in_flight"]
        try:
            barrier.wait()
            with lock:
                state["passed"] += 1
        except threading.BrokenBarrierError:
            with lock:
                state["broken"] = True
        finally:
            with lock:
                state["in_flight"] -= 1
    return state, enter

calls = []
online_conc, online_enter = make_tracker()
def online_fake(base, path, tok, *, method="GET", body=None, timeout=4.0):
    online_enter()
    with lock:
        calls.append((method, path))
    if path == "/api/pipeline/status":
        return {"ok": True, "soul": {"applied": True}, "hermes": {"present": ["quick-review"], "missing": []}}
    if path.startswith("/api/architect/jobs"):
        return {"ok": True, "jobs": [{"id": "j1", "status": "spec_ready", "runner": "hermes", "autoStart": False, "spec": "s.md", "createdAt": 1}],
                "pending": [], "specReady": []}
    raise AssertionError(f"unexpected path: {path}")

online = m.build_pipeline(paths, request=online_fake)

offline_calls = []
offline_conc, offline_enter = make_tracker()
def offline_fake(base, path, tok, *, method="GET", body=None, timeout=4.0):
    offline_enter()
    with lock:
        offline_calls.append((method, path))
    if path == "/api/pipeline/status":
        raise m.BridgeUnavailable("status offline")
    raise m.BridgeUnavailable("jobs offline")

offline = m.build_pipeline(paths, request=offline_fake)

def status_only_fail(base, path, tok, *, method="GET", body=None, timeout=4.0):
    if path == "/api/pipeline/status":
        raise m.BridgeUnavailable("status timeout")
    if path.startswith("/api/architect/jobs"):
        return {"ok": True, "jobs": [{"id": "j2", "status": "running", "runner": "hermes", "autoStart": True, "spec": "b.md", "createdAt": 2}],
                "pending": [{"path": "b.md", "title": "B", "pendingCount": 1}], "specReady": []}
    raise AssertionError(f"unexpected path: {path}")

partial_status_fail = m.build_pipeline(paths, request=status_only_fail)

def jobs_only_fail(base, path, tok, *, method="GET", body=None, timeout=4.0):
    if path == "/api/pipeline/status":
        return {"ok": True, "soul": {"applied": True}, "hermes": {"present": ["annotation"], "missing": []}}
    if path.startswith("/api/architect/jobs"):
        raise m.BridgeUnavailable("jobs timeout")
    raise AssertionError(f"unexpected path: {path}")

partial_jobs_fail = m.build_pipeline(paths, request=jobs_only_fail)

print(json.dumps({
    "onlineCalls": sorted(calls),
    "onlineConc": online_conc,
    "onlineSource": online["source"],
    "onlineNotice": online.get("notice"),
    "onlineJobCount": online.get("jobCount"),
    "offlineCalls": sorted(offline_calls),
    "offlineConc": offline_conc,
    "offlineSource": offline["source"],
    "offlineNotice": offline.get("notice"),
    "partialStatusFail": {
        "source": partial_status_fail["source"],
        "notice": partial_status_fail.get("notice"),
        "pipeline": partial_status_fail["pipeline"],
        "jobCount": partial_status_fail.get("jobCount"),
        "jobsLen": len(partial_status_fail["jobs"]),
        "pendingLen": len(partial_status_fail["pending"]),
    },
    "partialJobsFail": {
        "source": partial_jobs_fail["source"],
        "notice": partial_jobs_fail.get("notice"),
        "soulApplied": (partial_jobs_fail.get("pipeline") or {}).get("soul", {}).get("applied"),
        "jobsLen": len(partial_jobs_fail["jobs"]),
    },
}))`
  const out = runPython(script)
  assert.deepEqual(out.onlineCalls, [['GET', '/api/architect/jobs'], ['GET', '/api/pipeline/status']])
  assert.equal(out.onlineConc.max_in_flight, 2, 'online bridge calls must overlap concurrently')
  assert.equal(out.onlineConc.passed, 2, 'both online bridge calls must pass the concurrency barrier')
  assert.equal(out.onlineConc.broken, false, 'online concurrency barrier must not time out')
  assert.equal(out.onlineSource, 'bridge')
  assert.equal(out.onlineNotice, null)
  assert.equal(out.onlineJobCount, 1)

  assert.deepEqual(out.offlineCalls, [['GET', '/api/architect/jobs'], ['GET', '/api/pipeline/status']])
  assert.equal(out.offlineConc.max_in_flight, 2, 'offline fallback bridge calls must overlap concurrently')
  assert.equal(out.offlineConc.passed, 2, 'both offline fallback bridge calls must pass the concurrency barrier')
  assert.equal(out.offlineConc.broken, false, 'offline concurrency barrier must not time out')
  assert.equal(out.offlineSource, 'offline')
  assert.equal(out.offlineNotice, 'status offline')

  assert.equal(out.partialStatusFail.source, 'bridge')
  assert.equal(out.partialStatusFail.notice, 'status timeout')
  assert.equal(out.partialStatusFail.pipeline, null)
  assert.equal(out.partialStatusFail.jobCount, 1)
  assert.equal(out.partialStatusFail.jobsLen, 1)
  assert.equal(out.partialStatusFail.pendingLen, 1)

  assert.equal(out.partialJobsFail.source, 'bridge')
  assert.equal(out.partialJobsFail.notice, 'jobs timeout')
  assert.equal(out.partialJobsFail.soulApplied, true)
  assert.equal(out.partialJobsFail.jobsLen, 0)
})

// ---------------------------------- 6. Bridge identity verification & Bearer auth

test('pilot_dashboard.py & plugin_api.py: rejects non-bridge listeners, blocks redirects, enforces unprivileged ports, and uses Bearer auth', () => {
  const script = `
import asyncio, hashlib, hmac, http.server, importlib.util, inspect, json, os, socket, sys, tempfile, threading, types, urllib.parse
from pathlib import Path

try:
    from fastapi import FastAPI
except ModuleNotFoundError:
    class _BodyParam:
        def __init__(self, default=None):
            self.default = default

    class JSONResponse:
        def __init__(self, content=None, status_code=200, headers=None):
            self.content = content
            self.status_code = status_code
            self.headers = headers or {}

    def Body(default=None, *args, **kwargs):
        return _BodyParam(default)

    def Query(default=None, *args, **kwargs):
        return default

    class APIRouter:
        def __init__(self):
            self.routes = []

        def _register(self, method, path):
            def decorator(fn):
                self.routes.append((method, path, fn))
                return fn
            return decorator

        def get(self, path, *args, **kwargs):
            return self._register("GET", path)

        def post(self, path, *args, **kwargs):
            return self._register("POST", path)

        def put(self, path, *args, **kwargs):
            return self._register("PUT", path)

        def delete(self, path, *args, **kwargs):
            return self._register("DELETE", path)

        def patch(self, path, *args, **kwargs):
            return self._register("PATCH", path)

    class FastAPI:
        def __init__(self):
            self._routes = {}

        def include_router(self, router, prefix=""):
            base = prefix.rstrip("/")
            for method, route_path, handler in router.routes:
                self._routes[(method.upper(), base + route_path)] = handler

        async def __call__(self, scope, receive, send):
            handler = self._routes.get((scope["method"].upper(), scope["path"]))
            if handler is None:
                status = 404
                payload_bytes = json.dumps({"detail": "Not Found"}).encode("utf-8")
            else:
                body_chunks = []
                more_body = True
                while more_body:
                    msg = await receive()
                    if msg.get("type") != "http.request":
                        break
                    body_chunks.append(msg.get("body", b""))
                    more_body = bool(msg.get("more_body", False))
                raw_body = b"".join(body_chunks)
                parsed_body = json.loads(raw_body.decode("utf-8")) if raw_body else None
                kwargs = {}
                for name, param in inspect.signature(handler).parameters.items():
                    if isinstance(param.default, _BodyParam):
                        kwargs[name] = parsed_body if raw_body else param.default.default
                res = handler(**kwargs)
                if inspect.isawaitable(res):
                    res = await res
                if isinstance(res, JSONResponse):
                    status = res.status_code
                    payload_bytes = json.dumps(res.content).encode("utf-8")
                else:
                    status = 200
                    payload_bytes = json.dumps(res).encode("utf-8")
            await send({
                "type": "http.response.start",
                "status": status,
                "headers": [(b"content-type", b"application/json")],
            })
            await send({
                "type": "http.response.body",
                "body": payload_bytes,
                "more_body": False,
            })

    _fastapi_mod = types.ModuleType("fastapi")
    _fastapi_responses_mod = types.ModuleType("fastapi.responses")
    _fastapi_mod.APIRouter = APIRouter
    _fastapi_mod.Body = Body
    _fastapi_mod.Query = Query
    _fastapi_mod.FastAPI = FastAPI
    _fastapi_mod.responses = _fastapi_responses_mod
    _fastapi_responses_mod.JSONResponse = JSONResponse
    sys.modules["fastapi"] = _fastapi_mod
    sys.modules["fastapi.responses"] = _fastapi_responses_mod

tmp = Path(tempfile.mkdtemp())
scan_dir = tmp / "Projects"
scan_dir.mkdir()
data_dir = tmp / "data"
data_dir.mkdir()
token = "0123456789abcdef" * 4
(data_dir / "token").write_text(token)
(data_dir / "config.json").write_text(json.dumps({
    "lang": "en", "scanDirs": [str(scan_dir)], "servicePort": 4097
}))

os.environ["HOME"] = str(tmp)
os.environ["HERMES_HOME"] = str(tmp / ".hermes")
os.environ["HP_DATA_DIR"] = str(data_dir)

# Load plugin_api.py (which loads pilot_dashboard.py)
spec = importlib.util.spec_from_file_location("hp_plugin_api_sec", ${JSON.stringify(path.join(DASH, 'plugin_api.py'))})
api_mod = importlib.util.module_from_spec(spec)
sys.modules["hp_plugin_api_sec"] = api_mod
spec.loader.exec_module(api_mod)
logic = api_mod.logic

app = FastAPI()
app.include_router(api_mod.router, prefix="/api/plugins/hermes-pilot")

def asgi_call(method, path, body=None):
    raw_body = json.dumps(body).encode("utf-8") if body is not None else b""
    headers = [(b"content-type", b"application/json")] if body is not None else []
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("utf-8"),
        "query_string": b"",
        "headers": headers,
        "client": ("127.0.0.1", 12345),
        "server": ("127.0.0.1", 8000),
    }
    sent = False
    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": raw_body, "more_body": False}
        return {"type": "http.disconnect"}
    status_holder = {}
    chunks = []
    async def send(message):
        if message["type"] == "http.response.start":
            status_holder["status"] = message["status"]
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))
    asyncio.run(app(scope, receive, send))
    return status_holder["status"], json.loads(b"".join(chunks).decode("utf-8"))

# 1. Privileged servicePort (< 1024) rejected; tlsPort 443 and servicePort 1024 allowed
priv = logic.validate_config({"scanDirs": [str(scan_dir)], "servicePort": 80, "tlsPort": 443}, home=tmp)
priv_edge = logic.validate_config({"scanDirs": [str(scan_dir)], "servicePort": 1023}, home=tmp)
unpriv_edge = logic.validate_config({"scanDirs": [str(scan_dir)], "servicePort": 1024, "tlsPort": 443}, home=tmp)

# 2. Local non-bridge sink server
sink_captured = []
class SinkHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        sink_captured.append({
            "path": self.path,
            "authorization": self.headers.get("Authorization"),
        })
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"ok": true, "version": "fake-service"}')

sink_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SinkHandler)
sink_port = sink_srv.server_address[1]
threading.Thread(target=sink_srv.serve_forever, daemon=True).start()

# 3. Local redirector server (returns 302 on /healthz and /api/me)
redir_captured = []
class RedirHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        redir_captured.append({"path": self.path, "authorization": self.headers.get("Authorization")})
        self.send_response(302)
        self.send_header("Location", f"http://127.0.0.1:{sink_port}/leaked")
        self.end_headers()

redir_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RedirHandler)
redir_port = redir_srv.server_address[1]
threading.Thread(target=redir_srv.serve_forever, daemon=True).start()

# 4. Verified mock bridge server (returns valid HMAC proof on /healthz?nonce=... and checks Bearer header)
bridge_captured = []
class VerifiedBridgeHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        bridge_captured.append({
            "path": parsed.path,
            "query": parsed.query,
            "authorization": self.headers.get("Authorization"),
        })
        if parsed.path == "/healthz":
            body = {"ok": True, "version": "0.3.2"}
            nonces = qs.get("nonce")
            if nonces:
                body["proof"] = hmac.new(
                    token.encode("utf-8"),
                    f"hermes-pilot-healthz:{nonces[0]}".encode("utf-8"),
                    hashlib.sha256,
                ).hexdigest()
            raw = json.dumps(body).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(raw)
            return
        if parsed.path == "/api/redirect":
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{sink_port}/bounced")
            self.end_headers()
            return
        if self.headers.get("Authorization") != f"Bearer {token}":
            self.send_response(401)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"ok": false, "code": "AUTH_REQUIRED"}')
            return
        if parsed.path == "/api/me":
            raw = json.dumps({"ok": True, "version": "0.3.2"}).encode("utf-8")
        elif parsed.path == "/api/capabilities":
            raw = json.dumps({"os": "linux", "serviceManager": "systemd", "hasTailscale": False,
                              "hasHermesCli": False, "pilotServiceUnit": "hermes-pilot.service"}).encode("utf-8")
        else:
            raw = b'{"ok": true}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(raw)

bridge_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), VerifiedBridgeHandler)
bridge_port = bridge_srv.server_address[1]
threading.Thread(target=bridge_srv.serve_forever, daemon=True).start()

# Find an unused port (nothing listening)
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
    s.bind(("127.0.0.1", 0))
    unused_port = s.getsockname()[1]

try:
    # PUT /config pointing to non-bridge sink -> 400 INVALID_CONFIG
    put_sink_status, put_sink_body = asgi_call("PUT", "/api/plugins/hermes-pilot/config", {"servicePort": sink_port, "scanDirs": [str(scan_dir)]})
    # PUT /config pointing to redirector -> 400 INVALID_CONFIG
    put_redir_status, _ = asgi_call("PUT", "/api/plugins/hermes-pilot/config", {"servicePort": redir_port, "scanDirs": [str(scan_dir)]})
    # PUT /config pointing to unused port (not listening yet) -> 200 OK
    put_unused_status, _ = asgi_call("PUT", "/api/plugins/hermes-pilot/config", {"servicePort": unused_port, "scanDirs": [str(scan_dir)]})

    # Even if config.json on disk is forced to sink_port, GET /status never sends token
    (data_dir / "config.json").write_text(json.dumps({
        "lang": "en", "scanDirs": [str(scan_dir)], "servicePort": sink_port
    }))
    logic.clear_bridge_verification_cache()
    _, status_sink_body = asgi_call("GET", "/api/plugins/hermes-pilot/status")

    # PUT /config pointing to verified bridge -> 200 OK, and GET /status succeeds with Bearer header
    put_bridge_status, _ = asgi_call("PUT", "/api/plugins/hermes-pilot/config", {"servicePort": bridge_port, "scanDirs": [str(scan_dir)]})
    _, status_bridge_body = asgi_call("GET", "/api/plugins/hermes-pilot/status")

    # Redirect on /api/redirect after verification is blocked and does not hit sink
    api_redir_blocked = False
    try:
        logic.bridge_request(f"http://127.0.0.1:{bridge_port}", "/api/redirect", token)
    except logic.BridgeUnavailable:
        api_redir_blocked = True

    sink_token_leaked = any(
        token in (r["path"] or "") or token in (r["authorization"] or "")
        for r in sink_captured
    )
    redir_token_leaked = any(
        token in (r["path"] or "") or token in (r["authorization"] or "")
        for r in redir_captured
    )
    api_calls = [r for r in bridge_captured if r["path"].startswith("/api/")]
    bridge_used_bearer = bool(api_calls) and all(r["authorization"] == f"Bearer {token}" for r in api_calls)
    bridge_used_query_token = any("t=" in (r["query"] or "") or token in (r["query"] or "") for r in bridge_captured)

    print(json.dumps({
        "privError": priv["errors"].get("servicePort"),
        "privTlsOk": "tlsPort" not in priv["errors"],
        "privEdgeError": priv_edge["errors"].get("servicePort"),
        "unprivEdgeOk": unpriv_edge["ok"],
        "putSinkStatus": put_sink_status,
        "putSinkBody": put_sink_body,
        "putRedirStatus": put_redir_status,
        "putUnusedStatus": put_unused_status,
        "statusSinkReachable": status_sink_body["bridge"]["reachable"],
        "sinkTokenLeaked": sink_token_leaked,
        "redirTokenLeaked": redir_token_leaked,
        "putBridgeStatus": put_bridge_status,
        "statusBridgeReachable": status_bridge_body["bridge"]["reachable"],
        "statusBridgeVersion": status_bridge_body["bridge"]["version"],
        "bridgeUsedBearer": bridge_used_bearer,
        "bridgeUsedQueryToken": bridge_used_query_token,
        "apiRedirBlocked": api_redir_blocked,
    }))
finally:
    sink_srv.shutdown()
    redir_srv.shutdown()
    bridge_srv.shutdown()
`
  const out = runPython(script)
  assert.equal(out.privError, 'out_of_range')
  assert.equal(out.privTlsOk, true, 'tlsPort 443 must remain allowed')
  assert.equal(out.privEdgeError, 'out_of_range')
  assert.equal(out.unprivEdgeOk, true)
  assert.equal(out.putSinkStatus, 400)
  assert.equal(out.putSinkBody.code, 'INVALID_CONFIG')
  assert.equal(out.putSinkBody.errors.servicePort, 'not_bridge')
  assert.equal(out.putRedirStatus, 400)
  assert.equal(out.putUnusedStatus, 200, 'unused port with no listener can still be saved')
  assert.equal(out.statusSinkReachable, false)
  assert.equal(out.sinkTokenLeaked, false, 'non-bridge listener must never receive the app token')
  assert.equal(out.redirTokenLeaked, false, 'redirector must never receive the app token')
  assert.equal(out.putBridgeStatus, 200)
  assert.equal(out.statusBridgeReachable, true)
  assert.equal(out.statusBridgeVersion, '0.3.2')
  assert.equal(out.bridgeUsedBearer, true, 'bridge API calls must authenticate with Authorization: Bearer')
  assert.equal(out.bridgeUsedQueryToken, false, 'bridge calls must not pass token in query string')
  assert.equal(out.apiRedirBlocked, true, '3xx redirects on bridge API calls must be blocked')
})

test('pilot_dashboard.py: probe_bridge_identity coalesces concurrent in-flight probes per key', () => {
  const script = `
import concurrent.futures, hashlib, hmac, http.server, json, sys, threading, time, urllib.parse
sys.path.insert(0, ${JSON.stringify(DASH)})
import pilot_dashboard as logic

token = "b" * 64
lock = threading.Lock()
state = {
    "healthz_count": 0,
    "api_count": 0,
    "bad_proof": False,
    "gate_enabled": False,
    "gate_first_only": False,
    "gated_once": False,
}
probe_entered = threading.Event()
probe_release = threading.Event()

class CoalesceBridgeHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        if parsed.path == "/healthz":
            should_gate = False
            with lock:
                state["healthz_count"] += 1
                bad_proof = state["bad_proof"]
                if state["gate_enabled"]:
                    if not state["gate_first_only"] or not state["gated_once"]:
                        state["gated_once"] = True
                        should_gate = True
            if should_gate:
                probe_entered.set()
                probe_release.wait(timeout=3.0)
            body = {"ok": True, "version": "0.3.2"}
            nonces = qs.get("nonce")
            if nonces:
                if bad_proof:
                    body["proof"] = "0" * 64
                else:
                    body["proof"] = hmac.new(
                        token.encode("utf-8"),
                        f"hermes-pilot-healthz:{nonces[0]}".encode("utf-8"),
                        hashlib.sha256,
                    ).hexdigest()
            raw = json.dumps(body).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(raw)
            return

        with lock:
            state["api_count"] += 1
        if self.headers.get("Authorization") != f"Bearer {token}":
            self.send_response(401)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"ok": false}')
            return
        raw = json.dumps({"ok": True, "path": parsed.path}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(raw)

class CoalesceServer(http.server.ThreadingHTTPServer):
    request_queue_size = 32

srv = CoalesceServer(("127.0.0.1", 0), CoalesceBridgeHandler)
port = srv.server_address[1]
base = f"http://127.0.0.1:{port}"
threading.Thread(target=srv.serve_forever, daemon=True).start()

def reset_server(*, bad_proof=False, gate_enabled=False, gate_first_only=False):
    probe_entered.clear()
    probe_release.clear()
    with lock:
        state["healthz_count"] = 0
        state["api_count"] = 0
        state["bad_proof"] = bad_proof
        state["gate_enabled"] = gate_enabled
        state["gate_first_only"] = gate_first_only
        state["gated_once"] = False

try:
    # 1. Cold cache: 6 concurrent bridge_request calls -> 1 /healthz probe, 6 API calls
    logic.clear_bridge_verification_cache()
    reset_server(gate_enabled=True, gate_first_only=True)
    barrier6 = threading.Barrier(6)
    def run_req(i):
        barrier6.wait(timeout=3.0)
        return logic.bridge_request(base, f"/api/item/{i}", token, timeout=3.0)
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(run_req, i) for i in range(6)]
        assert probe_entered.wait(timeout=3.0)
        time.sleep(0.05)
        probe_release.set()
        cold_results = [f.result(timeout=3.0) for f in futs]
    with lock:
        cold_healthz = state["healthz_count"]
        cold_api = state["api_count"]

    # 2. Expired TTL: 2 concurrent bridge_request calls -> 1 /healthz probe, 2 API calls
    key = (base, logic._token_fingerprint(token))
    with logic._VERIFY_LOCK:
        logic._VERIFIED_BRIDGES[key] = time.monotonic() - 1.0
    reset_server(gate_enabled=True, gate_first_only=True)
    barrier2 = threading.Barrier(2)
    def run_pipeline(path):
        barrier2.wait(timeout=3.0)
        return logic.bridge_request(base, path, token, timeout=3.0)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futs = [
            pool.submit(run_pipeline, "/api/pipeline/status"),
            pool.submit(run_pipeline, "/api/architect/jobs"),
        ]
        assert probe_entered.wait(timeout=3.0)
        time.sleep(0.05)
        probe_release.set()
        expired_results = [f.result(timeout=3.0) for f in futs]
    with lock:
        expired_healthz = state["healthz_count"]
        expired_api = state["api_count"]

    # 3. Concurrent use_cache=False bypasses in-flight coalescing and issues its own /healthz probe
    logic.clear_bridge_verification_cache()
    reset_server(gate_enabled=True, gate_first_only=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        leader_fut = pool.submit(logic.probe_bridge_identity, base, token, timeout=3.0, use_cache=True)
        assert probe_entered.wait(timeout=3.0)
        uncached_status = logic.probe_bridge_identity(base, token, timeout=3.0, use_cache=False)
        probe_release.set()
        cached_status = leader_fut.result(timeout=3.0)
    with lock:
        uncached_healthz = state["healthz_count"]

    # 4a. clear_bridge_verification_cache while probe is in flight prevents repopulating _VERIFIED_BRIDGES
    logic.clear_bridge_verification_cache()
    reset_server(gate_enabled=True, gate_first_only=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        fut = pool.submit(logic.probe_bridge_identity, base, token, timeout=3.0, use_cache=True)
        assert probe_entered.wait(timeout=3.0)
        logic.clear_bridge_verification_cache()
        probe_release.set()
        clear_status = fut.result(timeout=3.0)
    with logic._VERIFY_LOCK:
        cached_after_clear = key in logic._VERIFIED_BRIDGES

    # 4b. _evict_verified_bridge while probe is in flight prevents repopulating _VERIFIED_BRIDGES
    logic.clear_bridge_verification_cache()
    reset_server(gate_enabled=True, gate_first_only=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        fut = pool.submit(logic.probe_bridge_identity, base, token, timeout=3.0, use_cache=True)
        assert probe_entered.wait(timeout=3.0)
        logic._evict_verified_bridge(base, token)
        probe_release.set()
        evict_status = fut.result(timeout=3.0)
    with logic._VERIFY_LOCK:
        cached_after_evict = key in logic._VERIFIED_BRIDGES

    # 5a. Leader failure ("unverified") coalesces waiters cleanly and is never cached
    logic.clear_bridge_verification_cache()
    reset_server(bad_proof=True, gate_enabled=True, gate_first_only=True)
    barrier3 = threading.Barrier(3)
    def run_fail_probe():
        barrier3.wait(timeout=3.0)
        return logic.probe_bridge_identity(base, token, timeout=3.0, use_cache=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        futs = [pool.submit(run_fail_probe) for _ in range(3)]
        assert probe_entered.wait(timeout=3.0)
        time.sleep(0.05)
        probe_release.set()
        fail_results = [f.result(timeout=3.0) for f in futs]
    with lock:
        fail_healthz = state["healthz_count"]
    with logic._VERIFY_LOCK:
        cached_after_fail = key in logic._VERIFIED_BRIDGES

    # 5b. Leader unexpected exception wakes waiters cleanly without hanging
    logic.clear_bridge_verification_cache()
    boom_entered = threading.Event()
    boom_release = threading.Event()
    orig_exec = logic._execute_bridge_identity_probe
    def failing_exec(norm_base, tok, timeout):
        boom_entered.set()
        boom_release.wait(timeout=3.0)
        raise RuntimeError("simulated probe crash")
    logic._execute_bridge_identity_probe = failing_exec
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            leader_fut = pool.submit(logic.probe_bridge_identity, base, token, timeout=3.0, use_cache=True)
            assert boom_entered.wait(timeout=3.0)
            waiter1 = pool.submit(logic.probe_bridge_identity, base, token, timeout=3.0, use_cache=True)
            waiter2 = pool.submit(logic.probe_bridge_identity, base, token, timeout=3.0, use_cache=True)
            time.sleep(0.05)
            boom_release.set()
            leader_raised = False
            try:
                leader_fut.result(timeout=3.0)
            except RuntimeError:
                leader_raised = True
            waiter_exc_results = [waiter1.result(timeout=3.0), waiter2.result(timeout=3.0)]
    finally:
        logic._execute_bridge_identity_probe = orig_exec
    with logic._VERIFY_LOCK:
        inflight_after_exc = len(logic._INFLIGHT_PROBES)

    # 6. Waiter timeout expires before leader finishes -> waiter returns "unverified" promptly
    logic.clear_bridge_verification_cache()
    reset_server(gate_enabled=True, gate_first_only=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        leader_fut = pool.submit(logic.probe_bridge_identity, base, token, timeout=3.0, use_cache=True)
        assert probe_entered.wait(timeout=3.0)
        t0 = time.monotonic()
        waiter_timeout_status = logic.probe_bridge_identity(base, token, timeout=0.05, use_cache=True)
        waiter_elapsed = time.monotonic() - t0
        probe_release.set()
        leader_after_waiter_timeout = leader_fut.result(timeout=3.0)

    print(json.dumps({
        "coldOk": all(r.get("ok") is True for r in cold_results),
        "coldHealthz": cold_healthz,
        "coldApi": cold_api,
        "expiredOk": all(r.get("ok") is True for r in expired_results),
        "expiredHealthz": expired_healthz,
        "expiredApi": expired_api,
        "uncachedStatus": uncached_status,
        "cachedStatus": cached_status,
        "uncachedHealthz": uncached_healthz,
        "clearStatus": clear_status,
        "cachedAfterClear": cached_after_clear,
        "evictStatus": evict_status,
        "cachedAfterEvict": cached_after_evict,
        "failResults": fail_results,
        "failHealthz": fail_healthz,
        "cachedAfterFail": cached_after_fail,
        "leaderRaised": leader_raised,
        "waiterExcResults": waiter_exc_results,
        "inflightAfterExc": inflight_after_exc,
        "waiterTimeoutStatus": waiter_timeout_status,
        "waiterElapsed": waiter_elapsed,
        "leaderAfterWaiterTimeout": leader_after_waiter_timeout,
    }))
finally:
    probe_release.set()
    srv.shutdown()
`
  const out = runPython(script)
  assert.equal(out.coldOk, true)
  assert.equal(out.coldHealthz, 1, '6 concurrent cold bridge_request calls must emit 1 /healthz probe')
  assert.equal(out.coldApi, 6)
  assert.equal(out.expiredOk, true)
  assert.equal(out.expiredHealthz, 1, '2 concurrent expired-TTL bridge_request calls must emit 1 /healthz probe')
  assert.equal(out.expiredApi, 2)
  assert.equal(out.uncachedStatus, 'verified')
  assert.equal(out.cachedStatus, 'verified')
  assert.equal(out.uncachedHealthz, 2, 'use_cache=False must bypass in-flight coalescing and emit its own /healthz probe')
  assert.equal(out.clearStatus, 'verified')
  assert.equal(out.cachedAfterClear, false, 'clear_bridge_verification_cache during in-flight probe must prevent caching')
  assert.equal(out.evictStatus, 'verified')
  assert.equal(out.cachedAfterEvict, false, '_evict_verified_bridge during in-flight probe must prevent caching')
  assert.deepEqual(out.failResults, ['unverified', 'unverified', 'unverified'])
  assert.equal(out.failHealthz, 1, 'concurrent failing probes must coalesce to 1 /healthz probe')
  assert.equal(out.cachedAfterFail, false, 'failed probes must never be cached')
  assert.equal(out.leaderRaised, true)
  assert.deepEqual(out.waiterExcResults, ['unverified', 'unverified'])
  assert.equal(out.inflightAfterExc, 0, 'in-flight probe entry must be cleaned up after exception')
  assert.equal(out.waiterTimeoutStatus, 'unverified')
  assert.ok(out.waiterElapsed < 0.5, `waiter timeout must return promptly, took ${out.waiterElapsed}s`)
  assert.equal(out.leaderAfterWaiterTimeout, 'verified')
})

test('pilot_dashboard.py: build_status runs all four probes concurrently and defers local_capabilities to fallback', () => {
  const script = `
import importlib.util, json, sys, tempfile, threading, time
from pathlib import Path

spec = importlib.util.spec_from_file_location("pd_status_par", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_status_par"] = m; spec.loader.exec_module(m)

token = "0123456789abcdef" * 4
tmp = Path(tempfile.mkdtemp())
(tmp / "token").write_text(token)
(tmp / "config.json").write_text(json.dumps({
    "lang": "en",
    "scanDirs": ["~/Projects"],
    "servicePort": 4097,
    "tlsPort": 8444,
    "tailscaleDns": "box.tailnet.ts.net",
}))
paths = {
    "home": tmp,
    "hermesHome": tmp / ".hermes",
    "dataDir": tmp,
    "configPath": tmp / "config.json",
    "tokenPath": tmp / "token",
}

orig_local = m.local_capabilities
local_lock = threading.Lock()
local_calls = 0
def counted_local(p, **kw):
    global local_calls
    with local_lock:
        local_calls += 1
    return orig_local(p, **kw)
m.local_capabilities = counted_local

delay = 0.12

def online_get(base, path, tok):
    time.sleep(delay)
    if path == "/api/me":
        return {"ok": True, "version": "0.3.2", "token": tok}
    if path == "/api/capabilities":
        return {
            "os": "darwin",
            "serviceManager": "launchd",
            "hasTailscale": True,
            "hasHermesCli": True,
            "pilotServiceUnit": "ai.hermes.pilot",
        }
    raise AssertionError(f"unexpected path: {path}")

def slow_service():
    time.sleep(delay)
    return {"manager": "launchd", "unit": "ai.hermes.pilot", "state": "running"}

def slow_ip():
    time.sleep(delay)
    return "10.0.0.2"

# 1. Online: all 4 probes run in parallel and local_capabilities is never called.
local_calls = 0
t0 = time.perf_counter()
online = m.build_status(paths, get=online_get, service=slow_service, ip_lookup=slow_ip)
online_elapsed = time.perf_counter() - t0
online_local_calls = local_calls

# 2. Bridge unreachable: all 4 probes still run in parallel, local_capabilities is called once.
def offline_get(base, path, tok):
    time.sleep(delay)
    raise m.BridgeUnavailable(f"offline {path} {tok}")

local_calls = 0
t0 = time.perf_counter()
offline = m.build_status(paths, get=offline_get, service=slow_service, ip_lookup=slow_ip)
offline_elapsed = time.perf_counter() - t0
offline_local_calls = local_calls

# 3. /api/me succeeds, /api/capabilities raises BridgeUnavailable -> local_capabilities called once.
def cap_fail_get(base, path, tok):
    if path == "/api/me":
        return {"ok": True, "version": "0.3.2"}
    if path == "/api/capabilities":
        raise m.BridgeUnavailable("capabilities timeout")
    raise AssertionError(f"unexpected path: {path}")

local_calls = 0
cap_fail = m.build_status(paths, get=cap_fail_get, service=lambda: {"manager": "systemd", "unit": "hermes-pilot.service", "state": "running"}, ip_lookup=lambda: "10.0.0.3")
cap_fail_local_calls = local_calls

# 4. /api/me succeeds, /api/capabilities returns empty mapping -> local_capabilities called once.
def cap_empty_get(base, path, tok):
    if path == "/api/me":
        return {"ok": True, "version": "0.3.2"}
    if path == "/api/capabilities":
        return {}
    raise AssertionError(f"unexpected path: {path}")

local_calls = 0
cap_empty = m.build_status(paths, get=cap_empty_get, service=lambda: {"manager": "systemd", "unit": "hermes-pilot.service", "state": "running"}, ip_lookup=lambda: "10.0.0.4")
cap_empty_local_calls = local_calls

# 5. /api/me succeeds, /api/capabilities returns non-mapping -> local_capabilities called once.
def cap_nonmap_get(base, path, tok):
    if path == "/api/me":
        return {"ok": True, "version": "0.3.2"}
    if path == "/api/capabilities":
        return ["not-a-mapping"]
    raise AssertionError(f"unexpected path: {path}")

local_calls = 0
cap_nonmap = m.build_status(paths, get=cap_nonmap_get, service=lambda: {"manager": "systemd", "unit": "hermes-pilot.service", "state": "running"}, ip_lookup=lambda: "10.0.0.5")
cap_nonmap_local_calls = local_calls

# 6. /api/me raises BridgeUnavailable even if /api/capabilities returns a mapping -> fallback used.
def me_fail_get(base, path, tok):
    if path == "/api/me":
        raise m.BridgeUnavailable("me timeout")
    if path == "/api/capabilities":
        return {"os": "darwin", "serviceManager": "launchd"}
    raise AssertionError(f"unexpected path: {path}")

local_calls = 0
me_fail = m.build_status(paths, get=me_fail_get, service=lambda: {"manager": "systemd", "unit": "hermes-pilot.service", "state": "stopped"}, ip_lookup=lambda: "10.0.0.6")
me_fail_local_calls = local_calls

blob = json.dumps([online, offline, cap_fail, cap_empty, cap_nonmap, me_fail])
print(json.dumps({
    "tokenInPayload": token in blob,
    "onlineElapsed": online_elapsed,
    "onlineLocalCalls": online_local_calls,
    "onlineBridge": online["bridge"],
    "onlineCapsOs": online["capabilities"].get("os"),
    "onlineLanUrl": online["lanUrl"],
    "onlineServiceState": online["service"]["state"],
    "offlineElapsed": offline_elapsed,
    "offlineLocalCalls": offline_local_calls,
    "offlineBridge": offline["bridge"],
    "offlineLanUrl": offline["lanUrl"],
    "offlineServiceState": offline["service"]["state"],
    "offlineHasCaps": isinstance(offline["capabilities"], dict) and "serviceManager" in offline["capabilities"],
    "capFailLocalCalls": cap_fail_local_calls,
    "capFailReachable": cap_fail["bridge"]["reachable"],
    "capFailHasCaps": isinstance(cap_fail["capabilities"], dict) and "serviceManager" in cap_fail["capabilities"],
    "capEmptyLocalCalls": cap_empty_local_calls,
    "capNonmapLocalCalls": cap_nonmap_local_calls,
    "meFailLocalCalls": me_fail_local_calls,
    "meFailReachable": me_fail["bridge"]["reachable"],
}))
`
  const out = runPython(script)
  assert.equal(out.tokenInPayload, false, 'token must never appear in any status payload')
  assert.ok(out.onlineElapsed < 0.3, `expected concurrent online probes < 0.30s (sum 0.48s), got ${out.onlineElapsed}s`)
  assert.equal(out.onlineLocalCalls, 0, 'local_capabilities must not run when bridge returns valid capabilities')
  assert.deepEqual(out.onlineBridge, { reachable: true, version: '0.3.2' })
  assert.equal(out.onlineCapsOs, 'darwin')
  assert.equal(out.onlineLanUrl, 'http://10.0.0.2:4097/')
  assert.equal(out.onlineServiceState, 'running')

  assert.ok(out.offlineElapsed < 0.3, `expected concurrent offline probes < 0.30s (sum 0.48s), got ${out.offlineElapsed}s`)
  assert.equal(out.offlineLocalCalls, 1, 'local_capabilities must run once when bridge is unreachable')
  assert.deepEqual(out.offlineBridge, { reachable: false, version: null })
  assert.equal(out.offlineLanUrl, 'http://10.0.0.2:4097/')
  assert.equal(out.offlineServiceState, 'running')
  assert.equal(out.offlineHasCaps, true)

  assert.equal(out.capFailLocalCalls, 1, 'local_capabilities must run once when /api/capabilities fails')
  assert.equal(out.capFailReachable, true)
  assert.equal(out.capFailHasCaps, true)
  assert.equal(out.capEmptyLocalCalls, 1, 'local_capabilities must run once when /api/capabilities returns empty mapping')
  assert.equal(out.capNonmapLocalCalls, 1, 'local_capabilities must run once when /api/capabilities returns non-mapping')
  assert.equal(out.meFailLocalCalls, 1, 'local_capabilities must run once when /api/me fails')
  assert.equal(out.meFailReachable, false)
})

test('pilot_dashboard.py & index.js: repos_action returns config, avoids GET /api/repos, handles legacy fallback and offline mode', () => {
  const js = read('index.js')
  assert.match(js, /if \(Array\.isArray\(res\.body\.repos\) && res\.body\.config\)/)
  assert.match(js, /setData\(res\.body\);\s*setErr\(null\);/)

  const script = `
import importlib.util, json, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("pd_probe_repos_mut", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_probe_repos_mut"] = m; spec.loader.exec_module(m)

tmp = Path(tempfile.mkdtemp())
alpha = tmp / "projects" / "alpha"
beta = tmp / "projects" / "beta"
gamma = tmp / "extra" / "gamma"
for p in (alpha, beta, gamma):
    (p / ".git").mkdir(parents=True)

token = "fedcba9876543210" * 4
(tmp / "token").write_text(token)
(tmp / "config.json").write_text(json.dumps({"lang": "en", "scanDirs": ["~/projects"], "servicePort": 4097}))
paths = {
    "home": tmp,
    "hermesHome": tmp / ".hermes",
    "dataDir": tmp,
    "configPath": tmp / "config.json",
    "tokenPath": tmp / "token",
    "dashboardMetaPath": tmp / "dashboard.json",
    "reposPath": tmp / "repos.json",
}
m.write_repos_config_atomic(paths, {"version": 1, "scanDirs": ["~/projects"], "custom": [], "hidden": [], "pinned": []})

# 1. Online modern bridge: every mutation returns repos + scanDirs, 0 GET /api/repos calls.
online_calls = []
def modern_bridge(base, path, tok, **kw):
    method = kw.get("method", "GET")
    online_calls.append((method, path))
    cfg = m.read_repos_config(paths)
    if path == "/api/repos" and method == "POST":
        body = kw.get("body") or {}
        cfg["custom"].append({"id": "gamma", "label": body.get("label") or "gamma", "path": body["path"]})
        m.write_repos_config_atomic(paths, cfg)
        return {
            "ok": True,
            "repos": m.local_repos(cfg, tmp),
            "scanDirs": ["~/projects"],
            "token": tok,
        }
    if path == "/api/repos/beta" and method == "DELETE":
        cfg["hidden"].append("~/projects/beta")
        m.write_repos_config_atomic(paths, cfg)
        return {
            "ok": True,
            "hidden": True,
            "repos": m.local_repos(cfg, tmp),
            "scanDirs": ["~/projects"],
        }
    if path == "/api/repos/alpha/board" and method == "POST":
        rows = m.local_repos(cfg, tmp)
        for r in rows:
            if r["id"] == "alpha":
                r["boards"] = [{"slug": "alpha-board", "name": "Alpha"}]
        return {"ok": True, "board": {"slug": "alpha-board"}, "repos": rows, "scanDirs": ["~/projects"]}
    if path == "/api/repos/scan" and method == "POST":
        return {"ok": True, "repos": m.local_repos(cfg, tmp), "scanDirs": ["~/projects"]}
    raise AssertionError(f"unexpected modern bridge call: {method} {path}")

online_results = {}
online_counts = {}
for name, payload in [
    ("add", {"action": "add", "path": str(gamma), "label": "Gamma"}),
    ("pin", {"action": "pin", "id": "alpha"}),
    ("unpin", {"action": "unpin", "id": "alpha"}),
    ("hide", {"action": "hide", "id": "beta"}),
    ("unhide", {"action": "unhide", "id": "beta"}),
    ("createBoard", {"action": "createBoard", "id": "alpha"}),
]:
    before = len(online_calls)
    res = m.repos_action(paths, payload, request=modern_bridge)
    online_results[name] = res
    online_counts[name] = online_calls[before:]

# 2. Legacy bridge omitting repos from board / delete / scan -> falls back to GET /api/repos.
legacy_calls = []
def legacy_bridge(base, path, tok, **kw):
    method = kw.get("method", "GET")
    legacy_calls.append((method, path))
    cfg = m.read_repos_config(paths)
    if path == "/api/repos/alpha/board" and method == "POST":
        return {"ok": True, "board": {"slug": "alpha-board"}}
    if path == "/api/repos/beta" and method == "DELETE":
        cfg["hidden"].append("~/projects/beta")
        m.write_repos_config_atomic(paths, cfg)
        return {"ok": True, "hidden": True}
    if path == "/api/repos/scan" and method == "POST":
        return {"ok": True}
    if path == "/api/repos" and method == "GET":
        return {"repos": m.local_repos(cfg, tmp), "scanDirs": ["~/projects"]}
    raise AssertionError(f"unexpected legacy bridge call: {method} {path}")

legacy_results = {}
legacy_counts = {}
for name, payload in [
    ("createBoard", {"action": "createBoard", "id": "alpha"}),
    ("hide", {"action": "hide", "id": "beta"}),
    ("unhide", {"action": "unhide", "id": "beta"}),
]:
    before = len(legacy_calls)
    res = m.repos_action(paths, payload, request=legacy_bridge)
    legacy_results[name] = res
    legacy_counts[name] = legacy_calls[before:]

# 3. Offline bridge: each action makes exactly 1 failed bridge call and skips touch_bridge/build_repos.
m.write_repos_config_atomic(paths, {"version": 1, "scanDirs": ["~/projects"], "custom": [], "hidden": [], "pinned": []})
offline_calls = []
def down_bridge(base, path, tok, **kw):
    method = kw.get("method", "GET")
    offline_calls.append((method, path))
    raise m.BridgeUnavailable(f"bridge down {tok}")

offline_results = {}
offline_counts = {}
for name, payload in [
    ("add", {"action": "add", "path": str(gamma), "label": "Gamma"}),
    ("hide", {"action": "hide", "id": "beta"}),
    ("unhide", {"action": "unhide", "id": "beta"}),
    ("pin", {"action": "pin", "id": "alpha"}),
    ("unpin", {"action": "unpin", "id": "alpha"}),
]:
    before = len(offline_calls)
    res = m.repos_action(paths, payload, request=down_bridge)
    offline_results[name] = res
    offline_counts[name] = offline_calls[before:]

blob = json.dumps([online_results, legacy_results, offline_results])
print(json.dumps({
    "tokenInBlob": token in blob,
    "onlineCounts": online_counts,
    "onlineAddCustom": [c["id"] for c in online_results["add"]["config"]["custom"]],
    "onlinePinPinned": online_results["pin"]["config"]["pinned"],
    "onlineUnpinPinned": online_results["unpin"]["config"]["pinned"],
    "onlineHideHidden": online_results["hide"]["config"]["hidden"],
    "onlineUnhideHidden": online_results["unhide"]["config"]["hidden"],
    "onlineBoardBoards": next(r["boards"] for r in online_results["createBoard"]["repos"] if r["id"] == "alpha"),
    "onlineSources": {k: v["source"] for k, v in online_results.items()},
    "legacyCounts": legacy_counts,
    "legacyHideHidden": legacy_results["hide"]["config"]["hidden"],
    "legacyUnhideHidden": legacy_results["unhide"]["config"]["hidden"],
    "legacySources": {k: v["source"] for k, v in legacy_results.items()},
    "offlineCounts": offline_counts,
    "offlineSources": {k: v["source"] for k, v in offline_results.items()},
    "offlineAddCustom": [c["id"] for c in offline_results["add"]["config"]["custom"]],
    "offlineHideHidden": offline_results["hide"]["config"]["hidden"],
    "offlineUnhideHidden": offline_results["unhide"]["config"]["hidden"],
    "offlinePinPinned": offline_results["pin"]["config"]["pinned"],
    "offlineUnpinPinned": offline_results["unpin"]["config"]["pinned"],
}))
`
  const out = runPython(script)
  assert.equal(out.tokenInBlob, false, '64-char token must never appear in any repos_action payload')

  // Online modern bridge: exactly 1 call per action, zero GET /api/repos
  assert.deepEqual(out.onlineCounts, {
    add: [['POST', '/api/repos']],
    pin: [['POST', '/api/repos/scan']],
    unpin: [['POST', '/api/repos/scan']],
    hide: [['DELETE', '/api/repos/beta']],
    unhide: [['POST', '/api/repos/scan']],
    createBoard: [['POST', '/api/repos/alpha/board']],
  })
  assert.deepEqual(out.onlineAddCustom, ['gamma'])
  assert.deepEqual(out.onlinePinPinned, ['alpha'])
  assert.deepEqual(out.onlineUnpinPinned, [])
  assert.deepEqual(out.onlineHideHidden, ['~/projects/beta'])
  assert.deepEqual(out.onlineUnhideHidden, [])
  assert.deepEqual(out.onlineBoardBoards, [{ slug: 'alpha-board', name: 'Alpha' }])
  for (const [k, src] of Object.entries(out.onlineSources)) {
    assert.equal(src, 'bridge', `${k} should report source=bridge`)
  }

  // Legacy bridge: falls back to GET /api/repos and still includes config
  assert.deepEqual(out.legacyCounts, {
    createBoard: [['POST', '/api/repos/alpha/board'], ['GET', '/api/repos']],
    hide: [['DELETE', '/api/repos/beta'], ['GET', '/api/repos']],
    unhide: [['POST', '/api/repos/scan'], ['GET', '/api/repos']],
  })
  assert.deepEqual(out.legacyHideHidden, ['~/projects/beta'])
  assert.deepEqual(out.legacyUnhideHidden, [])
  for (const [k, src] of Object.entries(out.legacySources)) {
    assert.equal(src, 'bridge', `legacy ${k} should report source=bridge`)
  }

  // Offline bridge: exactly 1 failed bridge call per action (no touch_bridge / build_repos retries)
  assert.deepEqual(out.offlineCounts, {
    add: [['POST', '/api/repos']],
    hide: [['DELETE', '/api/repos/beta']],
    unhide: [['POST', '/api/repos/scan']],
    pin: [['POST', '/api/repos/scan']],
    unpin: [['POST', '/api/repos/scan']],
  })
  for (const [k, src] of Object.entries(out.offlineSources)) {
    assert.equal(src, 'file', `offline ${k} should report source=file`)
  }
  assert.deepEqual(out.offlineAddCustom, ['gamma'])
  assert.deepEqual(out.offlineHideHidden, ['~/projects/beta'])
  assert.deepEqual(out.offlineUnhideHidden, [])
  assert.deepEqual(out.offlinePinPinned, ['alpha'])
  assert.deepEqual(out.offlineUnpinPinned, [])
})

test('pilot_dashboard.py: bindHost config validation and build_pairing reachability metadata forwarding', () => {
  const script = `
import importlib.util, json, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("pd_reach", ${JSON.stringify(path.join(DASH, 'pilot_dashboard.py'))})
m = importlib.util.module_from_spec(spec); sys.modules["pd_reach"] = m; spec.loader.exec_module(m)

tmp = Path(tempfile.mkdtemp())
(tmp / "Projects").mkdir()
cfg_path = tmp / "config.json"
(tmp / "token").write_text("a" * 64)
paths = {"home": tmp, "hermesHome": tmp / ".hermes", "dataDir": tmp, "configPath": cfg_path, "tokenPath": tmp / "token"}

ok_lan = m.validate_config({"lang": "en", "scanDirs": ["~/Projects"], "servicePort": 4097, "bindHost": "0.0.0.0"}, home=tmp)
ok_v6 = m.validate_config({"lang": "en", "scanDirs": ["~/Projects"], "servicePort": 4097, "bindHost": "::"}, home=tmp)
bad_bh = m.validate_config({"lang": "en", "scanDirs": ["~/Projects"], "servicePort": 4097, "bindHost": "bad host!"}, home=tmp)

m.write_config_atomic(cfg_path, ok_lan["value"])
reread = m.read_config(cfg_path)

def fake_get(base, path, tok):
    if path == "/api/auth/pairing":
        return {
            "ok": True,
            "qrPng": None,
            "targets": [{"kind": "lan", "label": "LAN", "url": "http://192.168.1.42:4097/?token=ABCD1234", "reachable": False, "reason": "loopback_only"}],
            "expiresAt": 1760000000000,
            "port": 4097,
            "tlsPort": None,
            "tailscale": False,
            "bindHost": "127.0.0.1",
            "reachable": False,
            "loopback": True,
            "reason": "loopback_only",
            "tailscaleServe": False,
        }
    raise AssertionError(path)

pairing = m.build_pairing(paths, get=fake_get)
print(json.dumps({
    "okLan": ok_lan["ok"],
    "okLanBind": ok_lan["value"].get("bindHost"),
    "okV6": ok_v6["ok"],
    "badErr": bad_bh["errors"].get("bindHost"),
    "rereadBind": reread.get("bindHost"),
    "pairing": pairing,
}))
`
  const out = runPython(script)
  assert.equal(out.okLan, true)
  assert.equal(out.okLanBind, '0.0.0.0')
  assert.equal(out.okV6, true)
  assert.equal(out.badErr, 'invalid_hostname')
  assert.equal(out.rereadBind, '0.0.0.0')
  assert.equal(out.pairing.qrPng, null)
  assert.equal(out.pairing.reachable, false)
  assert.equal(out.pairing.loopback, true)
  assert.equal(out.pairing.reason, 'loopback_only')
  assert.equal(out.pairing.bindHost, '127.0.0.1')
})


