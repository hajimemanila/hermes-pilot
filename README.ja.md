# Hermes Pilot（日本語）

自律走行する [Hermes Agent](https://hermes-agent.nousresearch.com/docs) を、スマホやタブレットから**操縦**するための
PWA プラグインです。エージェントが判断を仰ぐ場面を「1 タップのレビューシート」と「スクショへの赤入れ」に変え、
**1 行の思いつきを、起票済みで自走するカンバンバッチまで運ぶ（A2B パイプライン）**うえで、
カンバン・チャット・ターミナル・使用量を 1 つのインストール可能な PWA にまとめます。

**最新版: [v0.3.2](https://github.com/hajimemanila/hermes-pilot/releases/tag/v0.3.2)** — Hermes Agent 1.0.0 対応
（チャットのセッションスコープ・ダッシュボード API の変更）、設定画面のモデル表示の修正、デモの再ビルド。
詳細はリリースページへ。

English README: [`README.md`](README.md)

**[▶ インタラクティブデモを試す](https://hajimemanila.github.io/hermes-pilot/)** — インストール不要・Hermes 不要。**Autopilot モード**（ビジュアル・スワイプデッキ、Panoptes 着想の Live Radar、Before ↔ After タイムラプス、Dopamine 演出）と A2B フロー（Spec Seed → Quick Review → Spec Launchpad → Architect 進行 → Mission Receipt）をモックで一通り触れます。単一ファイルは [`demo/index.html`](demo/index.html) にも同梱（Google Sites に埋め込み可）。

**[📖 マニュアル＆ショーケース Wiki](docs/wiki/ja/Home.md)** — 全 60 カットの日本語マニュアル（導入・設定 / A2B タスク＆レビュー / Chat・Memos・Terminal）と、`FocusFlow` を題材にした一気通貫ショーケース。各シーンはスマホ縦（`390×844`）とタブレット 2 ペイン（`1180×820`）を並べて見比べられます。

```text
[スマホ / タブレット PWA] → https://<tailscale-host>/（または http://<lan-ip>:4097）
                              │
                        [ブリッジ :4097] ──► http://127.0.0.1:9119（既存の Hermes ダッシュボードは変更しない）
                              ├── カンバン SQLite（読み取り専用）
                              ├── Hermes WebSocket（チャット JSON-RPC 中継）
                              └── ~/.hermes/plugin-data/hermes-pilot/（トークン・シート・画像・フィード）
```

## できること

- **Quick Review（レビュー）**: エージェントが「3±1 問＋推奨案」のシートを作り、カンバンタスクを blocked で
  起票します。スマホから 1 タップで回答すると、コメントとして返り、ワーカーが再開します。スキル: `skills/quick-review/`
- **Annotation（赤入れ）**: エージェントが添付したスクショに指で赤を入れ（矩形・矢印・メモ）、座標付きの修正リストとして返します。
  スキル: `skills/annotation/`
- **Spec Architect（仕様化）**: 1 行の種から設計ヒアリングを行い、ワーカーが追加質問なしに完走できる
  `docs/SPEC-*.md` を作ります。スキル: `skills/spec-architect/`
- **タスク / 承認待ち**: ボード切替、詳細、イベント履歴、タスクごとの git 差分、承認・コメント・中断。**Spec Seed** と同列に **🧠 ブレスト**・**🛠 リファクタリング** を装備
- **チャット**: ストリーミング、思考ログ、ツールログ、添付、定型スニペット、セッション横断検索、バブルメニュー（コピー・メモ保存・要約・継続指示）、履歴ドロワーの「継続可 / 閲覧専用」識別＆稼働中表示
- **メモ（ひらめき＆レポート受信箱）**: Keep 風のカードグリッドで 1 行メモ・チェックリスト・タグ・検索・定期／完了レポートの受信箱を管理し、ブレストや Spec Seed へそのまま接続
- **ターミナル**: 実 PTY。OS に応じたコマンドスニペット付き
- **全タブ状態保持**: タスク・レビュー・チャット・メモ・ターミナル・設定のすべてのタブを裏で保持し、タブ往復時の再読み込みタイムラグや入力ロスを防止
- **英語・日本語**（既定フォールバックは `en`、`ja` 同梱）、**Dark / Light / System** テーマ、そして 2 段階の
  2 ペイン: **680px から狭幅マスター・ディテール**（左 280px。iPad mini 縦などの 744/768px 用）と
  **820px から広幅 2 ペイン**（タスク・レビューとも左 380px、1180px 以上は 450px。詳細は全幅で本文だけ 1040px 上限）。
  680px 未満は詳細が全画面シートで開きます
- **外部プラグイン不要** — リポジトリはプロジェクトフォルダの 1 階層スキャンで見つけ、システム状態は
  Hermes 標準 API だけで組み立てます

## Autopilot モード

トップバーのレンズトグル（`✨ Autopilot ⇄ 🎛 Cockpit`）から、既存のカンバンや作業状態を変えずにライト層向け 4 幕スタジオへ切り替えられます。

- **4 幕スタジオ** — `Starter & Recipes`（レシピカードまたは 1 行ランチャー＋プロジェクト切替）→ `Visual Swipe Deck` → `Live Studio` → `Deliverable & Timelapse`。
- **ビジュアル・スワイプデッキ** — ストーリー風フリック比較（`A/B/C`）、長押し Peek 比較、サンドボックス `▶ 触ってみる` ライブ iframe、最大 3 回の**スタイル・ガチャ**、横専用スワイプ（閾値到達ハプティック＋Dopamine 端スパーク）、独立スクロール本文を統合。
- **Panoptes 着想 Live Radar & X-Ray** — 8 ステーション軌道＋Context-Eye `LiveRadarCard`（Context % ⇄ Cache/Cost 切替）、X-Ray インライン展開（モックスクショ／ファイル差分バー／コマンド意図）、`⚡ 割り込み指示（Live Nudge）` 予約＆`YOU` ピン、マルチワーカー並列パルス（最大 3 並列 wave）、開始時からの経過タイマー、実行単位トークン累積、タップ振り返り 4 段階ドロワーを搭載。
- **成果物＆タイムラプス** — Before ↔ After ワイプ＆自動クロスフェード比較、同一オリジンプレビュー、起動コマンド 1 タップコピー、**Mission Receipt**。

## A2B パイプライン（種 → 自走するバッチ）

1 行の意図が、ワーカーが最後まで走れる仕様書になります。質問をチャットに積みません。

```text
📝 Spec Seed ──► Quick Review ──► 📄 SPEC-<SLUG>.md ──► 🚀 Spec Launchpad ──► ⚡ ライブ監視 ──► 🏆 Mission Receipt
 1 行（音声可）   3(±1) 問        バッチごとの実行モード     冪等な一括起票          ArchitectJobBar        1200×630 PNG
                 1 タップ回答     受入条件を明記            （カンバン）             LiveSheet/WorkerFeed   X 換算 280 文字以内
```

**2 つの正規ルート（どちらも外部 AI CLI を起動しません）:**

- **A. SPEC 配置 → 1 タップ自律実装（基本ルート）** — `docs/SPEC-*.md`（必要なら先に
  `review/sheets/*.json`）を自分でリポジトリへ置きます。自分のターミナル、公式 Antigravity Remote PWA、
  任意のエディタのどれでも構いません。Hermes Pilot はファイル監視（`Spec Launchpad` / `reviewWatcher`）
  だけで受け取り、1 タップの起票から自律実装が始まります。
- **B. `Hermes Native` による仕様策定（スマホ完結）** — `Spec Seed` → Quick Review → `docs/SPEC-*.md` →
  Launchpad。Hermes 自身の `hermes kanban create` で回すため、外部プロセスはゼロです（下の 1〜4）。

1. **📝 Spec Seed** — タスクタブで 1 行を入力（音声ディクテーション可）し、**実行モード**を選びます。
   - **`Zero-Stop`**（既定）— 全バッチが承認待ちで止まらず最後まで自走します。
   - **`Visual-Gate`** — チェックポイントで止まり、次のバッチへ進む前に描画結果（スクショ／赤入れ）を
     目で確認できます。
   - **ランナー** — `Hermes Native` 固定です。Architect は Hermes 自身の中で回り、外部 AI CLI を
     サブプロセスとして起動することはありません（上の「2 つの正規ルート」を参照）。
2. **Quick Review ヒアリング** — Architect が推奨案つきの 3(±1) 問をシートに載せます。
   「⚡ 推奨を一括承認」で 1 タップですべて回答できます。
3. **📄 仕様書** — 2 ラウンド目で `docs/SPEC-<SLUG>.md` を書きます。決定表・バッチごとの `Execution Mode`・
   変更ファイル・受入コマンドまで含むので、ワーカーが「どう実装するか」を聞き返しません。
4. **🚀 Spec Launchpad** — タスクタブが仕様書の `### Batch <ID>` をアコーディオン＋Markdown プレビューで
   一覧し、1 タップでカンバンに起票します。同じ `[ID]` の未完了タスクがあるバッチは飛ばすので、
   二度押し・再読み込みでも重複しません。
5. **⚡ ライブ監視** — `ArchitectJobBar` がジョブのフェーズ（`spawning → round1_sheet → round2_spec →
   spec_ready → launched`）を出し、進まなくなると停滞警告を出し、失敗・停滞したジョブは 1 タップで
   再試行できます。
   `LiveSheet` と `WorkerFeed` が実行中ワーカーのログを流します。
6. **🏆 Mission Receipt** — バッチ完走後、完走サマリが **1200×630 の PNG レシート**と、
   **JA/EN とも X 換算 280 文字以内**のシェア文（KPI の数値は 1 つも落とさず、見出しとフッターから削る）
   を出力します。

```bash
# 1) 種を起票（202 と jobId を即返し、Architect は背後で走る）
curl -s -X POST -H "Authorization: Bearer $(cat ~/.hermes/plugin-data/hermes-pilot/token)" \
     -H "x-client: mobile" -H "content-type: application/json" \
     -d '{"board":"<board>","seedText":"レシートのダークモード書き出しを足す","autoStart":false}' \
     "http://127.0.0.1:4097/api/architect/seed"

# 2) ジョブの状態・完成 SPEC・未起票 SPEC
curl -s -H "Authorization: Bearer $(cat ~/.hermes/plugin-data/hermes-pilot/token)" \
     -H "x-client: mobile" \
     "http://127.0.0.1:4097/api/architect/jobs?board=<board>"

# 3) バッチを一括起票（冪等。同じ板の未完了はスキップ）
curl -s -X POST -H "Authorization: Bearer $(cat ~/.hermes/plugin-data/hermes-pilot/token)" \
     -H "x-client: mobile" -H "content-type: application/json" \
     -d '{"board":"<board>","specRelPath":"docs/SPEC-DARK-RECEIPT.md","batchIds":["B1","B2"]}' \
     "http://127.0.0.1:4097/api/specs/launch"

# 4) 完走後 — 完走サマリとレシートの材料（読み取り専用の集計）
curl -s -H "Authorization: Bearer $(cat ~/.hermes/plugin-data/hermes-pilot/token)" \
     -H "x-client: mobile" \
     "http://127.0.0.1:4097/api/telemetry/receipt?board=<board>&hours=24"
```

## 抽象ロールとネイティブ委譲

バッチを振り分けるのは**モデル名ではなくロール**です。パイプライン全体を 4 つの抽象ロールで覆い、
リポジトリと同梱 3 スキルが使う語彙はこの 4 つだけです。

- `role:planner` — 設計・仕様策定・影響分析・難所の原因究明。
- `role:builder` — 実装・テスト修復・ビルド・定型のカンバン作業（既定）。
- `role:visual-reviewer` — スクショ／赤入れ画像の読解と `390×844` / `820×1180` の視覚検収。
- `role:decision-framer` — クイックレビューの設問設計とトレードオフ整理。

バッチに `- **Recommended Role**: \`role:planner\`` と書けば、ブリッジがそれを抽出して起票タスク本文の
`[Hermes Pilot Execution Contract]` にロール指針を注入します。書かない SPEC は従来どおりに動きます。

委譲は**ネイティブ**（Hermes 自身の `delegate_task`）だけで、外部 AI CLI の子プロセス（`gemini -p` /
`agy -p` など）は起動しません（`npm run check:oauth` がランタイム側の起動を検出すると失敗します）。
しかも**止まりません**: 委譲先がエラー・レート制限・タイムアウト・未設定のいずれでも、親はプロファイルが
宣言したフォールバック順で自分のモデルのまま続行し、バッチは最後まで完走します。委譲の失敗でタスクが
止まったままになることはありません。

**モデル名を書かない場所。** リポジトリと同梱 3 スキルは抽象ロールしか語りません。「どのロールをどの
モデルに割り当て、失敗時にどこへ落とすか」の対応表は運用者のもので、Hermes プロファイル側（毎ターン読む
短い契約は `~/.hermes/SOUL.md`、具体的な割当表はプロファイル自身の `SOUL.md` とメモリ）に置きます。この
分離が、誰の環境にも入るプラグインでいるための条件です。`POST /api/pipeline/optimize` はマーカーブロックを Pilot 用プロファイル
`~/.hermes/profiles/<pilot>/SOUL.md`（既定 `mobile`、未作成なら生成）へ冪等に書き込みます。ルートの
`~/.hermes/SOUL.md` と他のプロファイルは**マーカーが既にある SOUL だけ**を同期し（`pilotProfile = default` の場合のみルートへ追記）、
Pilot 未使用の環境には触りません（実行前に `.bak-<stamp>` を退避）。`GET /api/pipeline/status` はファイルの中身を返さずにプロファイルごとの適用状況
だけを返します。

## 意思決定コックピット（v2）

「エージェントが判断を待っている」から「また走り出した」までを最短にする 5 つ。スマホからも標準
ダッシュボードからも触れます。

- **Spec Launchpad** — タスクタブがボードのリポジトリの `docs/SPEC-*.md` を読み、`### Batch P1: …` の
  バッチを一覧して 1 タップでカンバンに起票します。同じ `[ID]` の未完了タスクがあるバッチは飛ばすので、
  二度押しや再読み込みで重複しません。

  ```bash
  curl -s -H "Authorization: Bearer $(cat ~/.hermes/plugin-data/hermes-pilot/token)" \
       -H "x-client: mobile" "http://127.0.0.1:4097/api/specs?board=<board>"
  curl -s -X POST -H "Authorization: Bearer $(cat ~/.hermes/plugin-data/hermes-pilot/token)" \
       -H "x-client: mobile" -H "content-type: application/json" \
       -d '{"board":"<board>","specRelPath":"docs/SPEC-PILOT-V2.md","batchIds":["P5"]}' \
       "http://127.0.0.1:4097/api/specs/launch"
  ```

- **1 タップ一括承認（Fast-Track）** — 設問に推奨案があるシートでは
  「⚡ 推奨案（Q1:A · Q2:B）で一括承認して再開」が出ます。1 タップで推奨をまとめて送信し、ワーカーを
  unblock して次の判断待ちへ移ります（`POST /api/review/:id/answer`）。
- **Before ↔ After 比較** — 前ラウンド（`*.before.png` または 1 つ前の連番スクショ）がある注釈レビューでは
  比較トグルが出て、自分が入れた赤と最新スクショを切り替えて見られます。「✅ 検収 OK」で 1 タップ完了
  （`POST /api/review/:id/approve`）。
- **標準ダッシュボード連携** — Hermes ダッシュボード（`:9119`）の「Hermes Pilot」タブで、リポジトリ
  （追加・ピン・非表示・ボード作成）、チャット＆端末スニペット、ブリッジ／GW／監査ログを、PWA と同じ
  ファイルに対して操作できます（`scanDirs` の設定箇所は 1 か所だけ）。

  ```bash
  node bin/hermes-pilot.mjs init --force      # 更新後にダッシュボードのプラグインファイルを入れ替える
  ```

- **スニペット編集** — 組み込みも Hot（バー表示）/ 非表示を切替でき、自分用の追加・編集・並べ替え・削除が
  チャットと端末の両方で、英語・日本語のまま行えます（「既定に戻す」つき）。

  ```bash
  curl -s -H "Authorization: Bearer $(cat ~/.hermes/plugin-data/hermes-pilot/token)" -H "x-client: mobile" "http://127.0.0.1:4097/api/snippets?lang=ja"      # チャット
  curl -s -H "Authorization: Bearer $(cat ~/.hermes/plugin-data/hermes-pilot/token)" -H "x-client: mobile" "http://127.0.0.1:4097/api/snippets/term?lang=ja" # 端末
  ```

## 快適さと 1 タップ設定

- **Vibe モード** — 設定の `⚡ ドーパミン ⇄ 🧘 セロトニン` は「見た目と手触りの強さ」だけを変え、機能は変えません
  （Dopamine 時は 3D ベベルの HUD ルック、チャットバブルグロー、上部バナー＆ドット明滅、EN/JA 擬音付き
  `sakuga-vfx` 風バネ＆Canvas 作画エフェクト、`Working…` オーロラ＆チャット・Tasks 稼働カード・Autopilot カードの光スイープ、
  Vibe / Dark-Light / Autopilot-Cockpit 切替時の円形展開トランジション、Autopilot スワイプ閾値ハプティックが有効になり、
  Serotonin 時は静謐なフラット表示へ戻ります）。ハプティクスと効果音は独立トグルで、**Vibe を切り替えても維持**されます（音量を
  下げたつもりが振動まで止まる事故を起こさないため）。
- **スニペット帯トグル** — チャット入力欄の上、注釈ツールバー、端末キーのチップ帯はそれぞれ折りたためます。
  選択は帯ごとに記憶され、390px の画面で入力欄とキーボードが場所を取り合いません。
- **1 タップ環境最適化** — *設定 → この Hermes を最適化*（`POST /api/pipeline/optimize`）が
  Pilot 用プロファイル `~/.hermes/profiles/<pilot>/SOUL.md`（既定 `mobile`。未作成なら `config.yaml` と `SOUL.md` を生成）へ
  A2B の規律節（英語。散文の言語はプロファイル設定に従う）を**冪等に**適用します（ルートの `~/.hermes/SOUL.md` と
  他プロファイルは `pilotProfile = default` の場合を除きマーカー既存時のみ同期、実行前に `.bak-<stamp>` を退避）。
  続けて同梱 3 スキルを `~/.hermes/skills/` **と** Pilot プロファイルの `profiles/<pilot>/skills/` へ配置します
  （PWA の既定プロファイルは `mobile` のため、2 か所目がないと Pilot セッションから `quick-review` / `annotation` /
  `spec-architect` を読み込めません。既存の実ディレクトリは上書きせず、`pilotProfile = default` のときは二重配置しません）。
  `GET /api/pipeline/status` はプロファイルごとの適用済み状況だけを返し、`SOUL.md` の中身は返しません。
- **旧 cron の自動片付け** — `migrate`（と `init`）は旧 `mobile-akapen-watch` / `mobile-review-watch` の
  cron を削除します。完了フィードはブリッジ内蔵の監視が書くようになり、2 者が書くと報告が二重になるためです。
  他の cron とストアのトップレベル構造は変更しません。

## 触って試せるデモ（バックエンド不要）

`npm run build:demo` で `apps/web/dist-demo` に**ブリッジもゲートウェイも DB も要らない**静的サイトを
生成します。GitHub Pages などの静的ホスティングに置けば、誰でもパイプラインを体験できます。

```bash
npm run build:demo             # VITE_DEMO_MODE=1 / base ./ / outDir apps/web/dist-demo
npx serve apps/web/dist-demo   # もしくは python3 -m http.server -d apps/web/dist-demo 4321
```

- **スマホ**では普通の PWA として全画面で開きます（筐体なし）。
- **PC ブラウザ（900px 以上）**ではデバイス筐体つきで表示し、`Phone 390×844` / `Tablet 820×1180`
  （2 ペイン）/ `Full window` を即時切替。`Dopamine ⇄ Serotonin`・音・`Dark ⇄ Light`・`EN ⇄ JA`・
  「ツアーを最初から」も同じバーから切り替わります。筐体の中身は本物の `<iframe>` なので、
  メディアクエリ・`position: fixed` のシート・トースト・下部ナビが実機と同じように振る舞います。
- **4 ステップのガイド**（上部バー。各ステップにジャンプボタン）: ① 仕様の判断シートを
  「⚡ 推奨を一括承認」→ ② 生成された仕様書のバッチを一括起票して自走を眺める →
  ③ 赤入れスタンプ or Before ↔ After の視覚検収 → ④ 実行サマリと**完了レシート**
  （1200×630 PNG / シェア文）を開く。

データはすべてメモリ上（`apps/web/src/demo/mockApi.js`）で、視覚検収に使う画像も inline SVG の
data URL として組み立てるため、デモは外部ネットワークに一切依存しません。

**本番は汚しません**: `main.jsx` が `import.meta.env.VITE_DEMO_MODE` を見るので、通常の
`npm run build` ではデモ分岐ごと（動的 import を含めて）消えます。`apps/web/dist` にモックのコード・
ツアー用 CSS・スクショは入りません（共有辞書の `demo.*` 文言だけは辞書に残ります）。
`apps/web/dist-demo` は git 管理外で、`npm pack` にも含まれません。

### Google Sites（単一ファイル埋め込み）

`npm run build:demo` は **`apps/web/dist-demo/google-sites-embed.html`** も生成します。JS・CSS・SVG 画像を
すべてインライン化し、`localStorage` をメモリ実装に差し替え、PWA 用の `<link>` を外した 1 ファイルです。
生成直後の `verifyEmbedHtml()` 自己チェックで外部参照が 1 つでも残っていれば**ビルドが exit 1 で失敗**する
ため、壊れたファイルがサイトに出ることはありません。

1. `npm run build:demo`
2. Google Sites → *挿入* → **埋め込み** → **コードを埋め込む** → `google-sites-embed.html` の中身を丸ごと貼り付け
3. PC ブラウザで開くと、埋め込み文書が自分をフレームだと認識する（`window.__HM_DEMO_FRAME__`）ため、
   **`Phone 390×844` / `Tablet 820×1180` / `Full window`** のデバイスシミュレータと上部バーがそのまま出ます。
   「ツアーを最初から」は `srcdoc` の reload ではなく内側 iframe の再生成なので、Google Sites 上でも動きます
4. GitHub Pages なら `apps/web/dist-demo` をそのまま公開（相対 `base`）。埋め込みファイルは任意です。

## 必要なもの

- Node.js **22.19 以上**
- Hermes Agent **1.0.0 以上**が動いていること。ブリッジはローカルのダッシュボード（`http://127.0.0.1:9119`）を中継します。
  別の URL で動いている場合は `HERMES_BASE` で切り替えてください。0.3.x の実測対象は 1.0.0 です
  （チャットのセッションスコープと `/api/status` の形が 1.0.0 のものです）
- ブリッジは `HERMES_DASHBOARD_SESSION_TOKEN` でダッシュボードに認証します。起動ごとに作り直される構成なら、
  `hermes-pilot token set` に標準入力で渡してください（0600 のファイルに保存し、次の 401 で読み直します）。
  プラグインは Hermes の `.env` を読みません
- 任意: [Tailscale](https://tailscale.com/)（外出先から HTTPS で使う場合）。同じ LAN なら
  `http://<lan-ip>:4097` で Tailscale 無しでも動きます

## インストール

ルートは 3 つ。**A が最短**（clone 不要・コマンド 1 本）。**B / C** は Hermes のプラグインとして
入れるので、ダッシュボードのタブと同梱スキルまで一緒に設定されます。

**A. npm から（公開パッケージ）**

```bash
npx hermes-pilot@0.3.2 init      # データ・トークン・同梱スキル・ペアリング QR（冪等）
npx hermes-pilot@0.3.2 start     # ブリッジ起動（http://127.0.0.1:4097）
```

ログインをまたいで常駐させるなら、一度だけ入れて `service` を使います。

```bash
npm i -g hermes-pilot@0.3.2
hermes-pilot service install     # macOS は launchd、Linux は systemd --user
```

npm のパッケージ: <https://www.npmjs.com/package/hermes-pilot>（版は固定を推奨。`@latest` は最新）。
`postinstall` が npm の tarball 展開で落ちる `spawn-helper` の実行ビットを戻すので、端末タブもそのまま動きます。

**B. Hermes のプラグインカタログから**

```bash
hermes plugins install hermes-pilot      # カタログ登録名。レビュー済みの pin がそのまま使われる
cd ~/.hermes/plugins/hermes-pilot
npm ci
node bin/hermes-pilot.mjs init
```

GitHub から直接入れることもできますが、`--ref` は**40 桁の commit SHA** を渡してください
（`--ref v0.3.2` のようなタグ指定やブランチ指定は CLI が拒否します）。owner/repo 指定は未レビューの
community source としてスキャンされるため、`--force` の確認が 1 回入ります。

```bash
hermes plugins install hajimemanila/hermes-pilot --ref <40-char-sha>   # タグやブランチではなく 40 桁 SHA
```

**C. このリポジトリを clone して**

```bash
git clone https://github.com/hajimemanila/hermes-pilot.git
cd hermes-pilot
npm ci
node bin/hermes-pilot.mjs init
```

**B / C** では `npm ci` は省略できません。ブリッジは `ws` と**ネイティブアドオン**の `node-pty` を使い、
`postinstall` が `spawn-helper` の実行ビットを戻しています（無いと端末タブが `posix_spawnp failed` で落ちます）。
以下の `node bin/hermes-pilot.mjs …` はカレントディレクトリがそのリポジトリ／プラグインである前提です。
**A** の場合は同じコマンドを `hermes-pilot …` で打てます。

`init` は何度実行しても安全で、次の 5 つを行います。

1. `~/.hermes/plugin-data/hermes-pilot/`（と `review/{sheets,shots,library}`）を作成
2. **256-bit hex のアプリトークン**を `token` に `0600` で生成（既にあれば作り直さない）
3. 旧 `~/Projects/akapen` / `~/.hermes/plugin-data/akapen` / `~/.hermes/mobile-pwa` がある場合、TTY 上では
   確認プロンプトを出し（`--yes` 指定時は自動実行、非 TTY で `--yes` 無しの場合は移行をスキップして
   `hermes-pilot migrate` を案内）、同意後に移行（**コピー**のみ・`mtime` 保持。`kanban.db` を
   読み書きで開いたり `[akapen]` タグを書き換えたりはせず、ブリッジ側が後方互換でそのまま読む）
4. 同梱スキル `quick-review` / `annotation` / `spec-architect` を `~/.hermes/skills/` と Pilot プロファイルの `profiles/<pilot>/skills/` へ配置（PWA の既定プロファイルは `mobile`。冪等で既存の実ディレクトリは上書きせず、プロファイル自体はスキル配置ではなく step 4b の `ensurePilotProfile` が作成する）
5. 到達可能なアドレス（Tailscale の MagicDNS 名、無ければ LAN IP）を検出して、
   **ペアリング URL とターミナル QR** を表示

そのあとブリッジを起動します。

```bash
node bin/hermes-pilot.mjs start                        # http://127.0.0.1:4097
node bin/hermes-pilot.mjs start --port 4097 --host 127.0.0.1
```

## 端末のペアリング（長いトークンを打たない）

- **ターミナルから**: `node bin/hermes-pilot.mjs qr` が候補と QR を表示。Tailscale `serve` が 443 以外で HTTPS を
  出している場合は `--tls-port 8444` を付けます
- **アプリから**: 設定 →「端末を追加」→「ペアリング QR を表示」（`GET /api/auth/pairing`）。
  2 台目のスマホ／タブレットで読み取ります

QR を読むと、**8 文字のワンタイム・ペアリングコード**（有効期限 10 分・1 回限り。永続的な 256-bit
アプリトークンではありません）を含む `https://<host>/?token=<code>`（または `#token=`）が開きます。アプリは
そのコードを `POST /api/auth/login` で **HttpOnly のセッション Cookie** に交換し、直後に
`history.replaceState` でアドレスバーから消します（履歴・ブックマーク・スクショに残さない）。

> QR に載るのは 10 分有効・1 回限りのワンタイム・ペアリングコードであり、永続的なアプリトークンでは
> ありません。ただし未使用のまま期限内に読み取られると端末がペアリングされてこの Hermes を操作できるため、
> スクショの共有はパスワードと同じ扱いにしてください。永続アプリトークンのローテーションは
> `rm ~/.hermes/plugin-data/hermes-pilot/token` してブリッジを再起動（全端末がログアウトされます）。

## 常駐化

```bash
node bin/hermes-pilot.mjs service install     # macOS は launchd、Linux は systemd --user
node bin/hermes-pilot.mjs service status
node bin/hermes-pilot.mjs service restart
node bin/hermes-pilot.mjs service uninstall
```

- macOS: `~/Library/LaunchAgents/ai.hermes.pilot.plist`（ラベル `ai.hermes.pilot`）、
  ログは `~/.hermes/logs/pilot.out.log` / `pilot.err.log`
- Linux: `~/.config/systemd/user/hermes-pilot.service`
  （`systemctl --user enable --now hermes-pilot.service`）

### `hermes-mobile-pwa` からの移行（HEADS-UP）

サービスラベルは `ai.hermes.hermes-mobile` → `ai.hermes.pilot`、パッケージ名は
`hermes-mobile-pwa` → `hermes-pilot` に変わりました。**旧ラベルは止めずに併設**して、無停止で切り替えます。

```bash
node bin/hermes-pilot.mjs init                     # データをコピー（旧ファイルはそのまま残る）
node bin/hermes-pilot.mjs service install          # 新しいラベルを登録して起動
node bin/hermes-pilot.mjs service status           # 起動確認

# 新しい方で問題ないと確認できてから、旧ラベルを引退させる:
launchctl bootout gui/$(id -u)/ai.hermes.hermes-mobile
```

どちらもポート 4097 を使います。旧がまだ 4097 を掴んでいる場合は、新を別ポートで先に起動して確認し
（`node bin/hermes-pilot.mjs start --port 4098`）、あとで入れ替えてください。旧 `~/.hermes/mobile-pwa/` は
コピーされるだけで削除されません。不要になったら手動で消してください。

## セキュリティ

待ち受けているのはブリッジだけであり、Hermes に手が届くのもブリッジだけです。

| 面 | ルール |
|---|---|
| 待受 | 既定は `127.0.0.1:4097`。Tailscale `serve` などの TLS プロキシを前段に置かない限り外には出ません |
| 端末の資格情報 | `~/.hermes/plugin-data/hermes-pilot/token`（`0600`）の 256-bit hex アプリトークン。1 回だけ **`HttpOnly` / `SameSite=Strict` のセッション Cookie** に交換し、トークンは `history.replaceState` でアドレスバーから消します |
| QR ペアリング | QR に載るのは**ワンタイムのペアリングコード**（10 分・1 回限り）で、アプリトークンそのものではありません。それでもスクショの共有はパスワード扱いで。ローテーションは `rm …/token` ＋ 再起動で全端末がログアウトします |
| Hermes のセッショントークン | ブリッジの外に出ません。PWA が持つのはアプリトークン／Cookie だけです |
| 書き込み | 変更系は **`X-Client: mobile`** ヘッダ（無いと 401）とセッション Cookie の両方が必要で、クロスサイトのフォーム送信では動きません |
| キルスイッチ | 1.5 秒長押し＋確認語。API 側でも `confirm` を検査します。UI から生の `launchctl` は叩きません |
| レート制限 | 読み取り 240 回/分（エンドポイント別バケット）、書き込み 60 回/分、ログイン 12 回/分 |
| 監査 | すべての書き込みを `~/.hermes/plugin-data/hermes-pilot/audit.jsonl` へ追記（設定タブから閲覧可） |
| 読み取り専用 | カンバン SQLite・使用量・レシートは読み取り専用で開き、ブリッジが勝手に板を移行することはありません |
| 公開パス | 認証不要なのはアプリの殻（`/`, `/assets/*`, `/manifest.webmanifest`, `/sw.js`, `/icon-*`, `/auth`, `/healthz`）と `POST /api/auth/login` だけ。Android の WebAPK 生成が資格情報なしで殻を取りに来るためで、ログイン API はトークンやペアリングコードをセッション Cookie に交換します。それ以外の `/api/*` とすべての `/ws/*` は認証の内側です |
| デモ | `apps/web/dist-demo`（と Google Sites 埋め込み）は**モックデータのみ**。トークンもブリッジもネットワークも使いません |

## データと環境変数

永続データはすべて `~/.hermes/plugin-data/hermes-pilot/` の下にあります。

```text
config.json    { lang, scanDirs, servicePort, tlsPort? }
token          アプリトークン（0600）
audit.jsonl    監査ログ（書き込みごと）
repos.json     scanDirs / pinned / hidden / custom
snippets.json  ユーザー定義のチャットスニペット
review/        sheets/, shots/, library/, feed.jsonl, chat-reports.jsonl, task-chats.json
```

| 変数 | 意味 |
|---|---|
| `HP_DATA_DIR` | プラグインのデータ先（既定 `~/.hermes/plugin-data/hermes-pilot`） |
| `HM_DATA` | データ先の完全上書き（開発・検証用） |
| `HM_PORT` / `HM_HOST` | ブリッジの待受（既定 `4097` / `127.0.0.1`） |
| `HERMES_BASE` | 上流 Hermes ダッシュボードの URL（既定 `http://127.0.0.1:9119`） |
| `HERMES_DASHBOARD_SESSION_TOKEN` | ダッシュボード用セッショントークン（`hermes-token` より優先、既定なし） |
| `HERMES_HOME` | Hermes ホーム（既定 `~/.hermes`。`profiles/<name>` を指した場合はルートに補正） |
| `HP_PILOT_PROFILE` | Pilot / A2B パイプラインのプロファイル（既定 `mobile`、`config.json` の `pilotProfile` が優先） |
| `HP_REVIEW_ASSIGNEE` | レビュー回答後の担当プロファイル（`HP_PILOT_PROFILE` のフォールバックも兼ねる。既定 `mobile`） |
| `HP_REPOS_JSON` | `repos.json` のパス（既定 `$HP_DATA_DIR/repos.json`） |
| `HM_STATE_DB` | セッション横断検索で読む `state.db` のパス（既定 `$HERMES_HOME/state.db`） |
| `REVIEW_BOARD` | レビュー対象の既定カンバンボード slug（既定 `mobile`） |
| `HERMES_PLUGINS_DIR` | `init` がプラグインを配置するベースディレクトリ（既定 `$HERMES_HOME/plugins`） |

## 構成の決定

| 項目 | 決定 |
|---|---|
| 公開 | `https://<host>:8444`（Tailscale `serve`）。ブリッジ自体は `127.0.0.1:4097` のみ |
| 認証 | アプリトークン Cookie（`HttpOnly` / `SameSite=Strict`）＋書き込み時 `X-Client: mobile` |
| カンバン | ボードごとの SQLite を読み取り専用で直接読む（HTTP API が無いため） |
| キルスイッチ | Hermes の `/api/gateway/*`。UI から生の `launchctl` は叩かない |
| レビュー | `~/.hermes/plugin-data/hermes-pilot/review/`（シート・画像・ライブラリ・フィード） |
| 完了通知 | ブリッジ内蔵 `review-watcher.js` が `feed.jsonl` / `chat-reports.jsonl` を追記（cron 不要） |

## コヒーレンス診断

大きなリポジトリは、単体テストでは捕まらない形でズレていく。1 つのファイルに変更が集中する、契約が Web 側だけ
直ってモックに届かない、完了した SPEC が Launchpad を埋めてしまう。Hermes Pilot は**読み取り専用**の
コヒーレンス診断を回し、そのズレを 1 タップの提案に変える。**勝手に起票はしない。**

- **Layer 1（設定ゼロ）.** どの Git リポジトリ・どの言語でも動く。`git-hotspot`（14 日で 5 回以上変更された
  ファイル）・縮小のみのラチェット付き `file-bloat`・`spec-sprawl`（未アーカイブ SPEC の過多）・
  直近変更ファイルの `debt-spike`（`TODO` / `FIXME` の集中）
- **Layer 2（任意）.** 対象リポジトリの直下に `.hermes-coherence.json`（最大 64KB）を置くと、`maxLines` /
  `ignoreGlobs` / `hotspotDays` / `hotspotTouches` / `baselineFile` / `forbiddenPatterns` と任意の `checker`
  （リポジトリ内の `.mjs` / `.js`・10 秒タイムアウト・`--json` 契約）を効かせられる。キーの一覧と実例は
  [docs/OPERATIONS.md](docs/OPERATIONS.md)
- **どこに出るか.** パイプライン完走時のレポートに `coherence_alert` と推奨アクションが 1 行増える。Tasks タブ
  上部には折りたたみ可能な提案バナーが出る（閾値: ハード失敗が 1 件以上 / ホットスポット 1 件以上 /
  ソフト兆候 3 件以上）。1 タップで推奨スイープを選択済みのシートが開き、閉じた記録は件数に紐づくので、
  さらにズレが進めば出し直される
- **ラチェット.** 既存の巨大ファイルは `scripts/coherence-baseline.json` に固定する。基準は**下げるだけ**
  （`--update-baseline`）で、黙って上げない。新しい UI は新しいファイルに置く
- **SPEC アーカイブ.** 完了した SPEC の先頭 40 行以内に `- **Status**: archived` を足す（`docs/archive/` へ
  移動しても同じ）。Launchpad は既定で隠し、`Show archived (N)` で戻せる

バナーが出ない・消えない・アーカイブした SPEC が見えない、といった挙動は
[docs/PITFALLS.md](docs/PITFALLS.md) の P8 を見る。

## 開発

```bash
npm install                 # postinstall が node-pty の権限を直す
npm run dev                 # Vite :4098（/api・/ws は 4097 へプロキシ）
npm test                    # 単体・結合テスト（1,800 件以上）
npm run verify              # test + check:dashboard + check:sheet-template + check:pwa（34 項目）+ check:oauth + 本番ビルド + audit:responsive + check:term-enter + check:coherence + check:cold-install + test:coverage + audit:deps
npm run check:coherence     # Layer 2 契約パリティ: api / events / storage / docs / dead-export / sync-owner / board-tick-owner
npm run build:demo          # バックエンド不要の静的デモ → apps/web/dist-demo（+ google-sites-embed.html）
npm run deploy              # 検証付きで dist を原子的に切替（無停止）
npm run migrate:pilot       # init と同じ移行を単体で実行
node bin/hermes-pilot.mjs --help
```

`npm run verify` はすべての変更が通す関門です（このツリーでの実測）:

| 手順 | 何を保証するか |
|---|---|
| `npm test` | **1,800 件以上**の単体・結合テストが 0 fail（node:test、フレームワーク無し・CI で `MIN_TESTS` 下限を検証） |
| `check:dashboard` | Hermes ダッシュボードのプラグインファイルが一致していること（`sync-dashboard.mjs --check`） |
| `check:sheet-template` | レビューシートテンプレートのトークンとライブリージョン実装が `sheet-a11y.js` と一致していること（`sync-sheet-template.mjs --check`） |
| `check:pwa` | `apps/web/public` に対する **34/34** 項目（マニフェスト・アイコン・マスカブル・Service Worker・viewport） |
| `check:oauth` | **0 違反**: 端末の資格情報や OAuth トークンがブラウザ側バンドルから読めないこと |
| `build` | Vite 本番ビルドが通り、`demo/` のコードが混入していないこと |
| `audit:responsive` | `390×844` / `844×390` / `820×1180` などのレイアウト監査（タップ 44px 以上・新規の見切れなし） |
| `check:term-enter` | ターミナルの Enter キー・PTY 入力・`screenReaderMode`（`.xterm-accessibility`）・`Ctrl+Shift+M` によるキーボードフォーカス脱出の回帰チェックが通ること |
| `check:coherence` | Layer 2 の **16 ルール**（`api-parity` / `event-contract` / `storage-contract` / `docs-scripts-parity` / `dead-export` / `sync-owner` / `board-tick-owner` 等）で hard fail 0 |
| `check:cold-install` | クリーンインストール／CLI スモーク検査が通ること |
| `test:coverage` | 認証・ペアリング 6 モジュールの V8 LCOV 分岐カバレッジ下限検査（`scripts/check-auth-coverage.mjs`） |
| `audit:deps` | 依存パッケージの high 以上脆弱性検査（`npm audit --audit-level=high`） |

**CI と依存更新:** GitHub Actions（`.github/workflows/ci.yml`）は `main` への `push`、`main` 向けの `pull_request`、および手動実行の `workflow_dispatch` をトリガーに 3 つのジョブを定義しています: `test-ubuntu`（`ubuntu-latest` で `npm test` とテスト件数サマリー下限を検証）、`test-macos`（`macos-latest` で同テストを検証。`main` への `push` と `workflow_dispatch` 時のみ実行し、`pull_request` ではスキップ）、`audit-and-build`（`ubuntu-latest` で `npm run audit:deps` と `npm run build` を実行）。Dependabot（`.github/dependabot.yml`）は週次で npm 依存パッケージの minor / patch 更新（および React / xterm / Vite のメジャー更新）をグループ化して PR を作成します。

構成:

```text
bin/hermes-pilot.mjs     CLI: init / start / qr / service / token / migrate
apps/bridge/src/         ブリッジ（server.js, auth.js, review.js, qr.js, capabilities.js, ...）
apps/bridge/test/        ブリッジの単体テスト（qr.test.js は qrencode の参照行列と比較）
apps/web/src/            React PWA（i18n/, features/, lib/pairing.js, lib/theme.js）
apps/web/src/demo/       デモ専用（mockApi.js, DemoStage.jsx, demo.css）— dist には入りません
apps/web/dist/           ブリッジが配信する本番ビルド
apps/web/dist-demo/      静的デモビルド（`npm run build:demo`・git 管理外）
skills/                  同梱スキル quick-review / annotation / spec-architect（init が配置）+ autopilot-fastlane
docs/                    SPEC-PUBLIC-PLUGIN.md（仕様）, OPERATIONS.md, PLAN.md, EVIDENCE.md
```

QR 生成は依存ゼロ（`apps/bridge/src/qr.js`）です。byte モード・誤り訂正レベル M・型番 1〜10 に対応し、
UI 向けに SVG、ターミナル向けに ANSI 半角ブロックを出します。生成したモジュール行列は
`apps/bridge/test/qr.test.js` で `qrencode` の参照行列と一致することを検証しています。

## ライセンス

MIT
