# モジュール分割の置き場所（COHERENCE / HOTSPOTS）

大きくなったファイルは「意味の単位」で切り出してある。**追記先を間違えると元に戻る**ので、
新しいコードは次の置き場所を先に探す（無ければ新しいファイルを作る）。
分割はどれも**公開契約を変えない**（HTTP の口・JSX の出力・CSS のカスケードは同一）。

## CSS

- 入口は `apps/web/src/styles.css` の `@import` manifest だけ（規則を書き戻さない）。
- 実体は `apps/web/src/styles/*.css`（`tokens` / `shell` / `chat` / `review` / `vibe-fx` …）。
- **読み込み順＝カスケード順**。順序は動かさない。新しい見た目は意味の合うファイルへ追記し、
  どれにも合わなければ新ファイル＋manifest に 1 行。
- `apps/web/src/styles/autopilot.css` は**入れ子 manifest**（3 行・規則を書かない）。規則は
  `autopilot-deck.css`（基底デッキ／`@media (max-width: 430px)` まで）と `autopilot-story.css`
  （`/* --- AP2-4 --- */` 以降の Story Flick・Live Sandbox・Style Gacha）。`styles.css` は
  `autopilot.css` を 1 行 import するだけで約 32 行のまま動かさない。
- 各ファイルは ratchet の上限（`scripts/coherence-baseline.json` の `maxLines` = 800 行）以下に保つ。
- テストは `apps/web/test/helpers/styles.js` の `readStyles()` で全ソースを展開して読む
  （`apps/web/test/stylesManifest.test.js` が manifest・参照先・行数・`:root` の単一性を機械検査）。
- 分割前後で**ビルド済み CSS バンドルがバイト一致**することを実測して確認した（2026-11-21）。

## チャットの表示パーツとフック（CSW3-2 〜 CSW3-5）

`features/ChatPane.jsx`（約 780 行・export は `ChatPane` の 1 つだけ）は **state の所有者と JSX の合流だけ**を持つ。
中身は次のファイルに切り出してある（移動のみ。`props` のキー集合と `className` は変えない）。

- `chat/ChatTimeline.jsx`: タイムライン本体 `ChatTimeline`・報告カードの帯 `ChatReportBanner`・
  吹き出しメニュー `ChatBubbleMenu`・`scrollToMessage`。
- `chat/ChatHeadBar.jsx`: ヘッダ `ChatHead` / 最小ヘッダ `ChatMinimalHead` / プロファイルチップ
  `ChatChips` / 新規会話シート `ChatNewChatSheet`。
- `chat/ChatChrome.jsx`: `useChatChrome` — 進行バー・仕様バナー・定型チップ帯の 3 ノードと、その材料
  （Architect ジョブの取得・起票・アーカイブ・MD プレビュー）。`specJobs` などの state はここが持つ。
- `chat/ChatComposer.jsx`: 入力欄 `ChatComposer` と添付レール `ChatAttachRail`。
- `chat/ChatAttachSheets.jsx` / `chat/ChatSheets.jsx` / `chat/ChatDrawer.jsx`: 添付の取り込みシート・
  スニペット／仕様シート・会話ドロワー（提示専用の葉）。
- `chat/ChatParts.jsx`: 本文 Markdown `MarkdownBody`・`ToolRows`・`PipelineReportCard`・
  `ChatSessionList`・`fitComposer`・`commitProgressToBlocks`。
- フック: `useChatSessions`（会話一覧・transcript・返信の既読）/ `useChatReports`（完了報告の突き合わせと
  既読・一覧バッジ）/ `useChatComposer`（本文・添付・送信・定型挿入）/ `useChatSession`（会話を開く経路 =
  新規・resume・`openRequest`）/ `useChatConnection`（ソケット 1 本・`ready` 復帰・イベント反映・
  検索スクロール・スニペット取得）。

**ソケットを購読するのは `useChatConnection` の 1 か所だけ**（2 本にすると同じメッセージが二重に出る）。
`useChatSession` / `useChatComposer` は state を持たず setter を受け取る形にしてある（`sid` / `blocks` /
`readonly` の所有者を 2 つに割らない）。**公開契約は `apps/web/test/paneContract.test.js` が固定**する。

## タスクの表示パーツとフック（CSW3-6 〜 CSW3-7）

- `features/TasksPane.jsx`（約 798 行・export は `TasksPane` の 1 つだけ）: state の所有者と JSX の合流。
- `tasks/TaskListView.jsx`: **一覧の見た目だけ**（状態バナー・進行バー・起動チップ・SPEC バー・統計ストリップ・
  ボード行・整理モードの操作帯・行・空状態・アーカイブ切替）。行の key（`task.id` / `b.id`）と
  空状態の文言は変えない。
- `tasks/TaskDetailSheet.jsx`: 詳細シート `TaskDetailSheet` と `STATUS_KEY`。
- `tasks/SpecPicker.jsx`: SPEC ピッカー `SpecPicker` / `ModePill`。`tasks/BoardPickerSheet.jsx`: ボード選択シート。
- フック: `useTasksData`（取得・反映・memo・Gateway／緊急停止。**ポーリング間隔は書かない** — 表
  `lib/syncSources.js` が持ち、ここは受け取った値を反映するだけ）/ `useSpecLaunchpad`（SPEC の選択・
  バッチ起票・履歴・仕様書プレビュー）。

## 未参照 export を増やさない（`dead-export` ルール）

`npm run check:coherence` の 16 番目のルール `dead-export` は、`apps/web/src` / `apps/bridge/src` が
`export` している名前を**読者が 1 人もいない**まま残すと hard fail にする（読み手は `apps/web/src` /
`apps/bridge/src` / 各 `test/` / `apps/dashboard` / `scripts` / `bin` を走査）。
**バレル（再エクスポート専用ファイル）は読者に数えない**ので、実装を移したら「呼び出し元」か
「同じファイル内の使用」を数え、どちらも無い `export` はその場で外す（`checkerPending` は CSW3-8 で
外して常時 hard に戻した）。

## レビューの表示パーツ

- `apps/web/src/features/review/Chip.jsx`: `.ak-chip` のチップ（一覧の行・「推奨」・読取専用が共有）。
  定義は 1 箇所だけに置く。
- `apps/web/src/features/review/ReviewForms.jsx`: 設問から描く `StandardForm` / sandbox iframe と
  貼り付け回答の `IframeForm` / 詳細シートへの `SheetLink`、挿絵の拡大用 `toZoom`（内部専用）。
- `apps/web/src/features/review/ReviewDetail.jsx`: 判断待ち以外の読み取り専用詳細 `ReadOnlyDetail`
  （回答履歴・before/after・再オープン）。
- `apps/web/src/features/review/AnnotationCreate.jsx`: 「＋ 注釈」シート `NewAnnotationSheet` と、
  開く前の先読み `prefetchAnnotationData`（キャッシュはこのモジュールが持つ）。
- 作業ログ（`WorkerFeed`）は共有コンポーネント `apps/web/src/components/WorkerFeed.jsx` に置く。
- 一覧（`ItemRow`）・タブ・選択状態・送信後の遷移（次の判断待ちを開く／
  全件完了バナー）は `apps/web/src/features/ReviewPane.jsx` に残す。

## Bridge の HTTP 層

- `apps/bridge/src/http/respond.js`: 応答の共通形（`sendJson` / `sendError` / `sendFailure`）・本文読み取り・
  `langOf`・`MIME`。
- `apps/bridge/src/http/rate-limit.js`: 書き込み / ペアリング / 読み取りの 3 系統（バケットを混ぜない）。
- `apps/bridge/src/http/login-page.js`: ログイン画面の HTML と日英文言。
- `apps/bridge/src/http/static-files.js`: `dist` → `dist.prev` フォールバックを含む静的配信。
- ルーティングとドメイン判断は `apps/bridge/src/server.js` に残す（ここは「読む／書く」だけ）。

## Bridge の A2B パイプライン最適化

- 入口は `apps/bridge/src/pipeline-optimizer.js` の**バレルだけ**（明示的な named re-export・実装を置かない）。
  公開している 23 export は分割前と同一なので、新しい呼び出し元はこのパスを import する。
- 実体は `apps/bridge/src/pipeline/` の 4 ファイル。依存は `paths` ← `soul` ← `profile` ← `skills` の DAG
  （`pipeline/` の内部は直接 import し、バレル経由にしない＝循環を作らない）。
  - `paths.js`: `REPO_ROOT` / `BUNDLED_SKILLS` / `DEFAULT_SKILLS_SRC` だけの葉。
  - `soul.js`: A2B マーカーと規範文・`mergeSoul` / `backupStamp` / `nextBackupPath` / `applySoulFile` /
    `inspectSoulFile` / `profileSoulState` / `optimizeHermesSoul`（† の 3 つは `pipeline/` 内部共有専用）。
  - `profile.js`: プロファイル名の正規化・探索と `SOUL.md` の同期（`ensurePilotProfile` / `optimizeProfileSouls`）。
  - `skills.js`: 同梱スキルのファイル配置と適用状況（`installSkill` / `optimizeAgentSkills` / `getOptimizeStatus`）。
- `optimizeAntigravitySkills`（現行名 `optimizeAgentSkills`）は `pipeline/skills.js` が定義元なので、
  `scripts/check-coherence.mjs` の `LEGACY_SYMBOLS` の allow にこのパスが入っている（消すと hard fail）。

## Bridge の旧レビュータグ（読み取り専用の互換）

- `apps/bridge/src/review/legacy-tags.js`: 移行前データの `[akapen]` を**読むだけ**受ける唯一の置き場所
  （`LEGACY_REVIEW_TAG` / `LEGACY_REVIEW_NAME` / `LEGACY_REVIEW_LIKE`）。書き込み側は常に `[review]`。
- リテラルを増やさない: SQL はテンプレート文字列、正規表現は `new RegExp` で組み立てる
  （マッチ挙動は変えない）。この 1 ファイルだけが `check-coherence` の旧名 allow に入っている。
- 旧ボードの履歴は `[akapen]` のまま残す（移行スクリプトは body を書き換えない仕様）。

## 分割後の地図

```text
apps/bridge/src/
  pipeline-optimizer.js      ← バレル（23 export を再エクスポート・60 行未満）
  pipeline/
    paths.js                 ← REPO_ROOT / BUNDLED_SKILLS / DEFAULT_SKILLS_SRC（葉）
    soul.js                  ← A2B_* / backupStamp / mergeSoul / nextBackupPath /
                               applySoulFile† / inspectSoulFile† / profileSoulState† / optimizeHermesSoul
    profile.js               ← DEFAULT_PILOT_PROFILE / PROFILE_SOUL_CREATE_IF_MISSING /
                               sanitizePilotProfile / pilotProfileSkillsDir / listProfileNames /
                               ensurePilotProfile / optimizeProfileSouls
    skills.js                ← SKILL_TARGET_CANDIDATES / installSkill / optimizeAntigravitySkills /
                               optimizeAgentSkills / getOptimizeStatus
  review/legacy-tags.js      ← LEGACY_REVIEW_TAG（[akapen] の唯一の定義）
  review/autopilot-contract.js ← Autopilot Fast-Lane 定数（STYLE_PRESETS / Auto-Resolve / Promote）

scripts/
  render-mocks.mjs           ← Fast-Lane 並列 CDP モック描画＆Pre-Flight Visual Gate CLI

skills/
  autopilot-fastlane/SKILL.md ← Autopilot Fast-Lane 汎用スキル（サンドボックス描画 / Promote 手順）

apps/web/src/components/
  WorkerFeed.jsx             ← WorkerFeed（ReviewPane / TaskDetailSheet が共有）

apps/web/src/features/
  ReviewPane.jsx             ← TABS / ItemRow / ReviewPane（674 行）
  review/Chip.jsx            ← Chip（ReviewPane / ReviewForms / ReviewDetail が共有）
  review/ReviewForms.jsx     ← toZoom / StandardForm / IframeForm / SheetLink
  review/ReviewDetail.jsx    ← ReadOnlyDetail
  review/AnnotationCreate.jsx← downscaleFile / prefetchAnnotationData / findTarget / NewAnnotationSheet
  autopilot/
    AutopilotDeck.jsx        ← デッキの状態・副作用・スワイプ物理を束ねる親（葉は下の 3 枚）
    DeckCardStage.jsx        ← 提示専用の葉: スタック 3 枚＋前面カード（状態なし）
    DeckRemixBar.jsx         ← 提示専用の葉: remix バー・注記フォーム・StyleGachaBar 差し込み
    DeckActionBar.jsx        ← 提示専用の葉: undo ピル＋アクションバー（✕ ⏸ 🖍 ♥）
    AutopilotCards.jsx       ← StarterStage / LiveStudioCard / CompletionCard / OptionMockPreview
    AutopilotView.jsx        ← Zero-Fork レンズ投影・AutopilotLensToggle・AutopilotSwipeLink
    MockCompareStage.jsx     ← 0.1秒フリック比較・長押し Peek・▶ 触ってみる iframe（sandbox 強制）
    StyleGachaBar.jsx        ← 5種スタイル・ガチャ（上限3回制御）
    LiveRadarCard.jsx        ← Panoptes 着想・純粋 React+SVG レーダー BI（subscribeSync のみ）
    BeforeAfterTimelapse.jsx ← 完了カード用ビフォー・アフター タイムラプス比較

apps/web/src/lib/autopilotDeck.js  ← 再エクスポート専用バレル（公開契約 27 名をここで固定。実装を置かない）
apps/web/src/lib/autopilot/
  deck-core.js                     ← 定数・データ・ジェスチャ判定（13 export）
  deck-flow.js                     ← デッキ構築・カード切替・回答/undo/remix 進行（9 export）
  studio.js                        ← 4 幕ステージ判定・成果物抽出・実況 i18n（10 export）
  sheetPrefetch.js                 ← Autopilot レビューシートの mount 単位プリフェッチ（`createSheetPrefetcher`）
apps/web/src/lib/liveRadar.js      ← LiveRadarCard 座標投影・トークン集計純関数
apps/web/src/styles/autopilot.css  ← Autopilot 入れ子 manifest（`autopilot-deck.css` / `autopilot-story.css` を import）
apps/web/src/styles/autopilot-deck.css  ← Autopilot 基底デッキ CSS（tokens.css トークンのみ使用）
apps/web/src/styles/autopilot-story.css ← Story Flick / Live Sandbox / Style Gacha 専用 CSS
apps/web/src/styles/autopilot-radar.css ← LiveRadarCard SVG ＆ タイムラプス専用 CSS
```

† は「分割前は private だったが、モジュール境界を越えるので export する」もの。`pipeline/` 内の
内部共有であることをコメントで明示する（公開契約には数えない）。

## 死んだコードの再測定（SEMM-10 / 2026-11-27 実測）

- `rg` 参照ゼロ export **0 件**（分割で生まれた 20 ファイル・133 export を全数。`lib/autopilot/*.js` ・`lib/autopilotDeck.js` ・`features/autopilot/*` ・`bridge/src/architect/*`）・未参照 `.ap-*` クラス **0 件**（autopilot 系 CSS 4 枚の 164 クラス全数）。削る対象は無い。
- 再測定で 1 件だけ出た `architect/task.js` の `findTerminalJobReviewTask`（同一ファイル内でしか使われず、バレルからも出していない）は `export` を落として内部関数にした。
- 注意: `ap-stamp-{left,right,up,down}` `ap-theme-{cyan,emerald,amber,violet}` `ap-radar-blip-{core,verify,explore}` の 11 個は**文字列で書かれていない**（`ap-stamp-${swipe.direction}` / `ap-theme-${theme}` / `ap-radar-blip-${b.ring}` のテンプレート結合）。リテラル検索だけで判定すると誤って「未参照」に見えるので、動的結合の接頭辞まで見る。

## 分割の見た目が動いていないことの確認（SEMM-10 / 2026-11-27 実測）

- 分割前 `0b90f66` と分割後 `c2083af` のデモビルドを同じ手順で 390×844（dpr2・ダーク／ライト）撮影し、`.ap-*` **21 要素の getBoundingClientRect が完全一致**。画素差は `✨ オートパイロット` ピル内の 308px（最大 Δ1/255・0.023%）だけで、他の領域は 0。
- CSS 側の根拠: `git show 20e19d9^:apps/web/src/styles/autopilot.css` 657 行 と `autopilot-deck.css` + `autopilot-story.css` の連結が `diff` 無出力（＝移動のみ）。以後の差分は `.ap-lens-btn::before` の透明 44px 当たり判定 4 行だけ。

## 分割の見た目が動いていないことの確認（CSW3-9 / 2026-11-28 実測）

- 390×844（dpr2）で **分割前 `4a7dc54` と CSW3 完了時点**のデモビルドを同じ手順にかけ、可視要素の
  `getBoundingClientRect` を DOM パス（`tag:index` の連なり）で突き合わせて **Tasks 122 / Chat 163 ノード・
  差分 0**。`documentElement.scrollWidth === clientWidth === 390`（横溢れ 0）。
- 実画面（ライブ ブリッジ・390×844・ja・Tasks タブ）は
  `~/.hermes/plugin-data/hermes-pilot/review/shots/csw3-9-tasks-1.png`。
- `npm run audit:responsive` は 7 viewport × 2 lang × 6 tab = **14 組合せ・違反 0**。
- 全ゲートで 1 件だけ落ちた: 844×390（横持ち）の `.ap-lens-btn` は `@media (max-height: 430px)` が
  当たり判定を 40px に絞っていたため tap 44px 未満で 2 件違反。透明な `::before` を 44px に戻して解消した
  （見た目は 1px も変わらない）。**当たり判定を縮めて監査を避けない** — 並びが重なるなら並びを直す。
