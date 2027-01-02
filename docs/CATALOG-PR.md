# カタログ SHA bump PR の手順（`v0.2.0` ピン → `0.2.4` → `0.2.5` → `0.3.1` → `0.3.2`）

カタログ掲載は済んでいる（`plugin-catalog/hermes-pilot.yaml`、pin `5c82ba62` = v0.2.0）。
差分の公開は **SHA bump PR**（規則 4: 旧→新の upstream 差分が再レビュー対象）で行う。
エントリの payload は `docs/catalog/hermes-pilot.yaml` に置いてある。

## 現在の状態（2026-12-13 `v0.3.2` ピン更新 / レビュー対応）

- **v0.3.1 は teknium1 の CHANGES_REQUESTED**（2 点）:
  1. project preview がブリッジのオリジンで Cookie 付き配信 → repo スクリプトが `/api/*` と terminal を叩ける
  2. `apps/bridge/src/hermes.js` が `HERMES_HOME/.env` を読んでいた（プラグインが Hermes の env を読むのは不可）
- **v0.3.2 で修正**: preview は `Content-Security-Policy: sandbox allow-scripts allow-forms; frame-ancestors 'self'`
  （`allow-same-origin` なし＝不透明オリジン。fetch は CORS で落ち、cookie は空、WS は `Origin: null` で拒否）。
  トークンは env → plugin 所有 `hermes-token`（`hermes-pilot token set`・0600）→ SPA HTML の順。`.env` は読まない。
- pin: `79c2dcd` / tag `v0.3.2` / upstream 差分レビューは `8038e97..79c2dcd`

### 前回（`v0.3.1`）の記録


- 当時の本家 `main` `8038e97` / annotated tag `v0.3.1`（`1c2117a`）を push 済み（当時の upstream pin は `8db9cc9` = v0.2.5。現行ターゲットは上の `v0.3.2` / `79c2dcd`）
- PR: https://github.com/NousResearch/hermes-agent/pull/167253 （`catalog/hermes-pilot-0.3.1` / 1 file +4 −4 / OPEN）
- payload の `sha` は `8038e97c2733bb801810a43a76a6bf5d7b7c51d8`（`version: "0.3.1"`）へ更新済み
- `requires_hermes` を `>=0.23.0` → **`>=1.0.0`** へ引き上げ。理由: この版が実測で対応するのは
  Hermes 1.0.0 の chat RPC 契約（`params.profile` / `submission_id`）と `/api/status` の形。
  0.23〜0.2x は未検証なので要求を下げない（下げるならその版で E2E を取ってから）
- 差分範囲（レビュー対象）: `8db9cc9..8038e97` = **55 コミット / 256 ファイル / +20,495 −4,931**
  - 0.3.0 の Autopilot 一式（v0.2.5 ピン時点では未公開）＋ 1.0.0 互換の修正 2 件
- 検証: `npm run verify` → 1443 tests / 0 fail、`audit:responsive` 0 violation、`check:cold-install` ok
  （`8038e97` で実測）。`hermes plugins validate .` → security scan safe、`catalog_entry_fields.py` → `BAD: ""`
- GitHub Release: https://github.com/hajimemanila/hermes-pilot/releases/tag/v0.3.2 （tag `v0.3.2` → `79c2dcd`、単一 HTML `hermes-pilot-demo-0.3.2.html` 添付）
- npm は `hermes-pilot@0.3.2` が latest（2026-12-10 publish / 公開物 128 ファイルはローカル `npm pack` と一覧差 0）
- GitHub Release: https://github.com/hajimemanila/hermes-pilot/releases/tag/v0.3.1 （tag `v0.3.1` → `8038e97`、単一 HTML `hermes-pilot-demo-0.3.1.html` を添付）
- デモ `demo/index.html` は再ビルドしていない（gh-pages 公開は別手順）

### 前回（`0.2.5`）の履歴

- `main` `8db9cc9` / tag `v0.2.5`（`b390bba`） / PR https://github.com/NousResearch/hermes-agent/pull/159092
- 初回レビュー（`teknium1`, CHANGES_REQUESTED 2026-11-24）の3点:
  1. repo checker を無断実行する → `apps/bridge/src/coherence/allowlist.js`（repo パス + checker の SHA-256 で
     承認、既定 OFF）＋ `minimalCheckerEnv()`（`PATH`/`HOME`/`LANG` のみ）で解消
  2. Pilot プロファイルを手作業 mkdir で作る → `hermes profile create <name> --clone --no-alias` 経由に変更
  3. disclosure に `SOUL.md` マーカーブロック書き込みとプロファイル作成を明記 → `description` に反映済み
- 0.2.4 の pin `69fef2b` はレビュー指摘により未マージ


## 0. 前提（外部送信なので明示指示があるときだけ）

`git push` / PR 作成は外部送信。次の順で、すべて成功してから PR を出します。

```bash
cd ~/Projects/hermes-pilot
npm run verify                      # 1,860 pass / check:cold-install を含む
hermes plugins validate .           # security scan が safe
git log --oneline origin/main..HEAD # 未 push のコミットを確認
git push origin main
git tag v0.3.2 && git push origin v0.3.2
```

## 1. エントリを新しい SHA で埋める

```bash
SHA=$(git rev-parse HEAD)           # 40 桁。タグ・ブランチは loader が拒否する
sed -i '' "s/^sha: .*/sha: \"$SHA\"/" docs/catalog/hermes-pilot.yaml
```

## 2. 本物の loader で検証（PR 前に必ず）

```bash
REPO_ROOT=$PWD                       # hermes-pilot のチェックアウト先で実行
PY=$(ls ~/.hermes/installs/*/environments/*/venv/bin/python3 | head -1)
cd ~/.hermes/hermes-agent
PYTHONPATH=$PWD $PY - "$REPO_ROOT/docs/catalog/hermes-pilot.yaml" <<'PY'
import shutil, sys, tempfile
from pathlib import Path
from hermes_cli.plugin_catalog import load_catalog
src = Path(sys.argv[1])
tmp = Path(tempfile.mkdtemp()); shutil.copy(src, tmp/src.name)
for e in load_catalog(tmp):
    print(e.name, e.version, e.tier, e.category, e.platforms, len(e.description))
PY
$PY -I scripts/ci/catalog_entry_fields.py \
  "$REPO_ROOT/docs/catalog/hermes-pilot.yaml"   # "BAD": "" であること
```

## 3. PR 本文に書くこと（レビュアーが最初に見る）

- 差分範囲: `5c82ba62..<新SHA>`（PR 作成時に `git rev-list --count` と `git diff --stat` で実測して書く。
  2026-11-23 の実測は 108 コミット / 328 ファイル +46,907 −17,325）
- **新しく増えた権限**を先に列挙する（v0.2.0 の disclosure との diff）
  - gateway 操作（drain / restart / stop / start）を 127.0.0.1:9119 経由で叩ける
  - 緊急停止が `~/.hermes/ESTOP` を CLI 経由で作る
  - 仕様アーカイブが**登録リポジトリ内の `SPEC*.md` に 1 行書き込む**
  - `client-errors.log` を plugin-data 配下に書く
- 検証の実測値: `npm run verify` の内訳（テスト件数・cold install・audit）、
  `hermes plugins validate .` の `security scan — safe`
- 既知の制約（`known_issues`）と、英語 UI の確認方法（設定 → Language → English で
  chrome に CJK が出ないこと。i18n 辞書は ja/en 各 1,511 キー一致）

## 4. 出したあと

- レビュアーの指摘は `docs/SPEC-CATALOG-ADMISSION.md` と同じ形（D 番号 → 受入条件 → コミット）で回す
- pin を動かしたくなったら **必ず新しい PR**（同じ PR で sha を差し替えない）
