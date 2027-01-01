/**
 * 注釈エディタのレイアウト規約（注釈 1405）の自動検証。
 *
 * 赤入れ画面で「スクショが小さく視認性が悪い」問題への対策として、次の 3 つを
 * 構造として固定する（見た目が戻ったらテストで気づけるようにする）:
 *
 * - 指示スタンプは **1 行の横スクロール**（`overflow-x: auto` / 折り返さない）
 * - 幅 560px 以上では「画像｜操作列」の横並び（`.ak-anno.wide`）にして高さを画像へ渡す
 * - 検収 OK（✅ 完了）とアーカイブは **最下部の同じ行**に並ぶ（`─.ak-anno-actions`）
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { readStyles } from './helpers/styles.js'
import {
  RETICLE_STEP,
  RETICLE_STEP_LARGE,
  moveReticle,
  resolveCanvasKeyDown,
  resolvePointerUp,
} from '../src/lib/annotationStamps.js'
import {
  cancelCoalescedFrame,
  computeCanvasMetrics,
  readPointerPoint,
  scheduleCoalescedFrame,
  syncCanvasBuffer,
} from '../src/lib/annotationCanvas.js'
import {
  _resetModalStackForTest,
  getModalStackDepth,
  handleModalKeyDown,
  registerModal,
} from '../src/lib/useModalDialog.js'

const here = import.meta.dirname
const css = readStyles()
  .replace(/\/\*[\s\S]*?\*\//g, '')
const editor = fs.readFileSync(path.resolve(here, '../src/features/AnnotationEditor.jsx'), 'utf8')
const reviewPane = fs.readFileSync(path.resolve(here, '../src/features/ReviewPane.jsx'), 'utf8')
const autopilotDeck = fs.readFileSync(path.resolve(here, '../src/features/autopilot/AutopilotDeck.jsx'), 'utf8')

/** セレクタ 1 つの宣言ブロックを取り出す（行頭一致。`.a .b` を `.b` と誤認しない）。 */
function rule(selector) {
  const at = css.indexOf(`\n${selector} {`)
  assert.notEqual(at, -1, `${selector} の規則が無い`)
  const end = css.indexOf('}', at)
  return css.slice(at, end)
}

test('スタンプは 1 行の横スクロール（折り返さない）', () => {
  const scroll = rule('.ak-anno-stamps-scroll')
  assert.match(scroll, /overflow-x:\s*auto/, '横スクロールが無い')
  assert.doesNotMatch(scroll, /flex-wrap:\s*wrap/, '折り返すと 2 段になって画像の高さを奪う')
  // 旧 2 段組みのクラスは残さない
  assert.equal(css.includes('.ak-anno-stamps-title'), false, '旧スタンプ帯の見出しが残っている')
})

test('560px 以上は「画像｜操作列」の横並び（.ak-anno.wide）', () => {
  assert.match(rule('.ak-anno.wide .ak-anno-body'), /flex-direction:\s*row/, 'wide の横並びが無い')
  assert.match(rule('.ak-anno-body'), /flex-direction:\s*column/, '既定は縦積みであること')
  assert.match(rule('.ak-anno-side'), /flex-direction:\s*column/)
  // JS 側の閾値と CSS の wide クラスが対応していること
  assert.match(editor, /const WIDE_MIN = 560/)
  assert.match(editor, /className=\{`ak-anno\$\{wide \? ' wide' : ''\}`\}/)
})

test('✅ 完了 と 📂 アーカイブ は最下部の同じ行に並ぶ', () => {
  // 2 つは等幅で並べる。flex(1 1 0) では内容幅で数 px ずれたので、等分が保証される
  // grid の 1fr 1fr にした（注釈 1408）。
  const bar = rule('.ak-anno-actions')
  assert.match(bar, /display:\s*grid/)
  assert.match(bar, /grid-template-columns:\s*1fr\s+1fr/, '完了とアーカイブは等幅で並ぶ')
  assert.match(bar, /margin-top:\s*auto/, '判断バーは最下部に置く')
  assert.match(editor, /className="ak-anno-actions"/)
  assert.match(editor, /className="ak-anno-done"/)
  assert.match(editor, /<HoldButton/, 'アーカイブは誤タップ対策の長押し')
  // 旧 UI（全幅の検収ボタン + 片付けメニュー）は注釈画面から外す
  assert.equal(editor.includes('close-actions'), false, '旧 CloseActions が残っている')
  assert.equal(editor.includes('ak-approve-row'), false, '旧 検収 OK 行が残っている')
})

test('アーカイブは ✅ 完了 と同じ寸法・中央揃え・破壊的アクセントで描く', () => {
  // 注釈 1408: アーカイブだけ 15px/左寄せ・白枠（--danger-line の自己参照で
  // border-color が currentColor に落ちていた）で「ボタンに見えない」状態だった。
  const hold = rule('.ak-anno-actions .hold')
  assert.match(hold, /text-align:\s*center/)
  assert.match(hold, /font-size:\s*var\(--fs-md\)/, '✅ 完了 と同じ --fs-md（13px 相当 rem）')
  assert.match(rule('.ak-anno-actions .hold.danger'), /border-color:\s*var\(--danger-line\)/)
  // トークンが自己参照だと枠線が白文字色に落ちる（Dark 既定で再発しやすい）
  const root = css.slice(css.indexOf(':root {'), css.indexOf('color-scheme: dark'))
  const token = root.match(/--danger-line:[^;]+;/)
  assert.ok(token, '--danger-line が Dark に無い')
  assert.doesNotMatch(token[0], /--danger-line:\s*var\(--danger-line\)/, '自己参照になっている')
  // 押下中の進捗が見えること（長押し 800ms で確定するので押している実感が要る）
  assert.ok(css.includes('.ak-anno-actions .hold-fill'), '進捗の塗りが無い')
  assert.match(editor, /hint=\{t\('annot\.holdHint'\)\}/, '「長押し」のヒントが無い')
})

test('スタンプの全一覧はドロワー（Sheet）から開ける', () => {
  assert.match(editor, /stampSheet/, 'ドロワーの state が無い')
  assert.match(editor, /<Sheet title=\{t\('annot\.stampSheetTitle'\)\}/, 'Sheet が無い')
  assert.match(editor, /className="ak-anno-more"/, '「＋」ボタンが無い')
})

test('AnnotationEditor supports modal (portaled useModalDialog) and embedded (split-pane region) presentations (WCAG 2.2 SC 2.1.2 / 2.4.3 / 4.1.2)', () => {
  assert.match(editor, /import\s*\{\s*createPortal\s*\}\s*from\s*'react-dom'/, 'createPortal が import されていない')
  assert.match(editor, /import\s*\{\s*useModalDialog\s*\}\s*from\s*'\.\.\/lib\/useModalDialog\.js'/, 'useModalDialog が import されていない')
  assert.match(editor, /presentation\s*=\s*'modal'/, 'presentation の既定値が modal でない')
  assert.match(editor, /const isModal = presentation === 'modal'/, 'isModal 判定が無い')
  assert.match(editor, /const titleId = useId\(\)/, 'titleId が useId() で生成されていない')
  assert.match(editor, /role=\{isModal \? 'dialog' : 'region'\}/, 'role が modal/embedded で切り替わらない')
  assert.match(editor, /aria-modal=\{isModal \? 'true' : undefined\}/, 'aria-modal が embedded で外れない')
  assert.match(editor, /aria-labelledby=\{titleId\}/, 'aria-labelledby が無い')
  assert.match(editor, /tabIndex=\{isModal \? -1 : undefined\}/, 'tabIndex が modal のみに限定されていない')
  assert.match(editor, /<div id=\{titleId\} className="ak-anno-title">/, '.ak-anno-title に titleId が無い')
  assert.match(editor, /useModalDialog\(\{\s*open:\s*isModal,\s*onClose:\s*handleModalClose,\s*dialogRef:\s*rootRef,?\s*\}\)/, 'useModalDialog 連携が無い')
  assert.match(editor, /if \(pendingRef\.current\)\s*\{\s*clearPending\(true\)\s*return\s*\}/, 'Escape で保留中の始点を先に解除すること')
  assert.match(editor, /onCloseRef\.current\?\.\(\)/, 'Escape でエディタを閉じる処理が無い')
  assert.match(editor, /if \(isModal && typeof document !== 'undefined' && document\.body\)\s*\{\s*return createPortal\(content, document\.body\)/, 'modal 時に document.body へポータルされていない')
  assert.match(editor, /onKeyDown=\{isModal \? undefined : handleEmbeddedKeyDown\}/, 'embedded 時のルート限定 Escape ハンドラが無い')
  assert.equal(editor.includes("document.addEventListener('keydown'"), false, '独自の document keydown フォーカストラップが残っている')

  // ReviewPane passes explicit modal / embedded presentations; AutopilotDeck stays on default modal
  assert.match(reviewPane, /\{!split && isAnnoOpen \? \(\s*<AnnotationEditor[\s\S]*?presentation="modal"/, 'ReviewPane の !split が presentation="modal" を渡していない')
  assert.match(reviewPane, /<div className="split-detail">[\s\S]*?<AnnotationEditor[\s\S]*?presentation="embedded"/, 'ReviewPane の split-detail が presentation="embedded" を渡していない')
  assert.match(autopilotDeck, /<AnnotationEditor\b/, 'AutopilotDeck に AnnotationEditor が無い')
  assert.doesNotMatch(autopilotDeck, /<AnnotationEditor[\s\S]*?presentation="embedded"/, 'AutopilotDeck は modal の既定値を維持すること')
})

test('AnnotationEditor labels the note input and canvas with accessible names, description, fallback, and focus styles (SC 1.1.1 / 4.1.2)', () => {
  assert.match(editor, /<FormField label=\{t\('annot\.noteLabel'\)\}>/, 'FormField ラベルが無い')
  assert.match(editor, /className="ak-anno-note"[\s\S]*?aria-label=\{t\('annot\.noteLabel'\)\}/, '.ak-anno-note に aria-label が無い')
  assert.match(editor, /<canvas[\s\S]*?tabIndex=\{0\}/, 'canvas に tabIndex={0} が無い')
  assert.match(editor, /<canvas[\s\S]*?role="application"/, 'canvas に role="application" が無い')
  assert.match(editor, /<canvas[\s\S]*?aria-label=\{t\('annot\.canvasAria'/, 'canvas に aria-label が無い')
  assert.match(editor, /<canvas[\s\S]*?aria-describedby=\{canvasDescId\}/, 'canvas に aria-describedby が無い')
  assert.match(editor, /t\('annot\.canvasFallback'/, 'canvas のフォールバックテキストが無い')
  assert.match(editor, /id=\{canvasDescId\} className="sr-only"/, 'canvas の説明テキストが無い')
  assert.match(rule('.ak-anno-canvas:focus-visible'), /outline:/, 'canvas のフォーカスリングが無い')
  assert.match(rule('.ak-anno-reticle'), /transform:\s*translate\(-50%,\s*-50%\)/, '照準レティクルのスタイルが無い')
  assert.match(rule('.ak-anno-anchor'), /transform:\s*translate\(-50%,\s*-50%\)/, '始点アンカーのスタイルが無い')
})

test('two-click single-pointer placement completes rect and arrow marks without dragging (WCAG 2.2 SC 2.5.7)', () => {
  for (const tool of ['rect', 'arrow']) {
    // Click 1 sets a pending start point instead of discarding
    const click1 = resolvePointerUp({ tool, points: [[40, 50]], pendingPoint: null })
    assert.equal(click1.action, 'anchor')
    assert.equal(click1.stroke, null)
    assert.deepEqual(click1.pendingPoint, { tool, point: [40, 50] })

    // Click 2 finishes the mark and clears pendingPoint
    const click2 = resolvePointerUp({ tool, points: [[160, 140]], pendingPoint: click1.pendingPoint })
    assert.equal(click2.action, 'commit')
    assert.equal(click2.pendingPoint, null)
    assert.deepEqual(click2.stroke, { tool, points: [[40, 50], [160, 140]] })
  }

  // Existing drag behavior still commits directly and clears any pending anchor
  const dragged = resolvePointerUp({
    tool: 'rect',
    points: [[10, 10], [50, 50], [100, 90]],
    pendingPoint: { tool: 'rect', point: [5, 5] },
  })
  assert.equal(dragged.action, 'commit')
  assert.equal(dragged.pendingPoint, null)
  assert.deepEqual(dragged.stroke, { tool: 'rect', points: [[10, 10], [100, 90]] })

  // Single tap with pen still discards
  const penTap = resolvePointerUp({ tool: 'pen', points: [[20, 20]], pendingPoint: null })
  assert.equal(penTap.action, 'discard')
  assert.equal(penTap.stroke, null)
})

test('keyboard reticle moves with Arrow/Shift+Arrow, places rect and arrow with Enter/Space, and undoes with Backspace (WCAG 2.2 SC 2.1.1)', () => {
  const bounds = { w: 400, h: 300 }

  // Arrow keys move reticle by normal step and Shift+Arrow by large step, clamped to bounds
  assert.deepEqual(moveReticle([100, 100], 'ArrowRight', bounds), [100 + RETICLE_STEP, 100])
  assert.deepEqual(moveReticle([100, 100], 'ArrowDown', bounds, { shiftKey: true }), [100, 100 + RETICLE_STEP_LARGE])
  assert.deepEqual(moveReticle([4, 4], 'ArrowLeft', bounds), [0, 4])
  assert.deepEqual(moveReticle([395, 295], 'ArrowDown', bounds, { shiftKey: true }), [395, 300])

  // Enter places rect start point, Arrow moves, Space commits rect end point
  const startRect = resolveCanvasKeyDown({
    key: 'Enter',
    tool: 'rect',
    reticle: [60, 80],
    pendingPoint: null,
    bounds,
    strokeCount: 0,
  })
  assert.equal(startRect.handled, true)
  assert.equal(startRect.action, 'anchor')
  assert.deepEqual(startRect.pendingPoint, { tool: 'rect', point: [60, 80] })

  const moved = resolveCanvasKeyDown({
    key: 'ArrowRight',
    shiftKey: true,
    tool: 'rect',
    reticle: startRect.reticle,
    pendingPoint: startRect.pendingPoint,
    bounds,
    strokeCount: 0,
  })
  assert.deepEqual(moved.reticle, [60 + RETICLE_STEP_LARGE, 80])

  const endRect = resolveCanvasKeyDown({
    key: ' ',
    tool: 'rect',
    reticle: [moved.reticle[0], 150],
    pendingPoint: moved.pendingPoint,
    bounds,
    strokeCount: 0,
  })
  assert.equal(endRect.action, 'commit')
  assert.equal(endRect.pendingPoint, null)
  assert.deepEqual(endRect.stroke, { tool: 'rect', points: [[60, 80], [60 + RETICLE_STEP_LARGE, 150]] })

  // Arrow tool via Space + Enter
  const startArrow = resolveCanvasKeyDown({
    key: ' ',
    tool: 'arrow',
    reticle: [20, 30],
    pendingPoint: null,
    bounds,
    strokeCount: 1,
  })
  const endArrow = resolveCanvasKeyDown({
    key: 'Enter',
    tool: 'arrow',
    reticle: [120, 130],
    pendingPoint: startArrow.pendingPoint,
    bounds,
    strokeCount: 1,
  })
  assert.equal(endArrow.action, 'commit')
  assert.deepEqual(endArrow.stroke, { tool: 'arrow', points: [[20, 30], [120, 130]] })

  // Backspace clears pending anchor first, then calls undo when no anchor is pending
  const clearPendingRes = resolveCanvasKeyDown({
    key: 'Backspace',
    tool: 'rect',
    reticle: [50, 50],
    pendingPoint: { tool: 'rect', point: [20, 20] },
    bounds,
    strokeCount: 2,
  })
  assert.equal(clearPendingRes.action, 'clearAnchor')
  assert.equal(clearPendingRes.pendingPoint, null)

  const undoRes = resolveCanvasKeyDown({
    key: 'Backspace',
    tool: 'rect',
    reticle: [50, 50],
    pendingPoint: null,
    bounds,
    strokeCount: 2,
  })
  assert.equal(undoRes.action, 'undo')
})

/** Mock canvas that tracks writes to width, height, style.width, style.height, and getBoundingClientRect calls. */
function createTrackedCanvas(rect = { left: 20, top: 40 }) {
  const counts = {
    widthSet: 0,
    heightSet: 0,
    styleWidthSet: 0,
    styleHeightSet: 0,
    getRectCalls: 0,
  }
  let _width = 0
  let _height = 0
  let _styleWidth = ''
  let _styleHeight = ''

  const style = {
    get width() {
      return _styleWidth
    },
    set width(v) {
      counts.styleWidthSet += 1
      _styleWidth = v
    },
    get height() {
      return _styleHeight
    },
    set height(v) {
      counts.styleHeightSet += 1
      _styleHeight = v
    },
  }

  const canvas = {
    style,
    get width() {
      return _width
    },
    set width(v) {
      counts.widthSet += 1
      _width = v
    },
    get height() {
      return _height
    },
    set height(v) {
      counts.heightSet += 1
      _height = v
    },
    getBoundingClientRect() {
      counts.getRectCalls += 1
      return rect
    },
  }

  return { canvas, counts }
}

test('syncCanvasBuffer allocates once on initial layout and avoids reassigning canvas dimensions across repeated redraws', () => {
  const { canvas, counts } = createTrackedCanvas()
  const img = { naturalWidth: 800, naturalHeight: 600 }
  const parent = { clientWidth: 400, clientHeight: 400 }

  const metrics = computeCanvasMetrics(img, parent, 2)
  assert.deepEqual(metrics, { w: 400, h: 300, ratio: 0.5, dpr: 2 })

  // Initial sync writes CSS and pixel dimensions once
  const first = syncCanvasBuffer(canvas, metrics, 2)
  assert.equal(first.resized, true)
  assert.equal(canvas.style.width, '400px')
  assert.equal(canvas.style.height, '300px')
  assert.equal(canvas.width, 800)
  assert.equal(canvas.height, 600)
  assert.deepEqual(
    { w: counts.widthSet, h: counts.heightSet, sw: counts.styleWidthSet, sh: counts.styleHeightSet },
    { w: 1, h: 1, sw: 1, sh: 1 },
  )

  // Subsequent redraws during pointermove with unchanged metrics and DPR do not reassign dimensions
  for (let i = 0; i < 25; i += 1) {
    const res = syncCanvasBuffer(canvas, metrics, 2)
    assert.equal(res.resized, false)
  }
  assert.deepEqual(
    { w: counts.widthSet, h: counts.heightSet, sw: counts.styleWidthSet, sh: counts.styleHeightSet },
    { w: 1, h: 1, sw: 1, sh: 1 },
    'repeated redraws must not reassign canvas.width/height or style dimensions',
  )

  // Moving browser across displays (DPR 2 -> 3) reallocates backing pixel buffer without rewriting unchanged CSS size
  const dprChange = syncCanvasBuffer(canvas, metrics, 3)
  assert.equal(dprChange.resized, true)
  assert.equal(canvas.width, 1200)
  assert.equal(canvas.height, 900)
  assert.equal(counts.widthSet, 2)
  assert.equal(counts.heightSet, 2)
  assert.equal(counts.styleWidthSet, 1)
  assert.equal(counts.styleHeightSet, 1)

  // Container resize updates both CSS and backing pixel dimensions
  const resizedMetrics = computeCanvasMetrics(img, { clientWidth: 600, clientHeight: 400 }, 3)
  assert.deepEqual(resizedMetrics, { w: 533, h: 400, ratio: 400 / 600, dpr: 3 })
  const afterResize = syncCanvasBuffer(canvas, resizedMetrics, 3)
  assert.equal(afterResize.resized, true)
  assert.equal(canvas.style.width, '533px')
  assert.equal(canvas.style.height, '400px')
  assert.equal(canvas.width, 1599)
  assert.equal(canvas.height, 1200)
  assert.equal(counts.widthSet, 3)
  assert.equal(counts.heightSet, 3)
  assert.equal(counts.styleWidthSet, 2)
  assert.equal(counts.styleHeightSet, 2)
})

test('computeCanvasMetrics returns null when image or parent container is not ready', () => {
  assert.equal(computeCanvasMetrics(null, { clientWidth: 400, clientHeight: 300 }, 1), null)
  assert.equal(computeCanvasMetrics({ naturalWidth: 0, naturalHeight: 600 }, { clientWidth: 400, clientHeight: 300 }, 1), null)
  assert.equal(computeCanvasMetrics({ naturalWidth: 800, naturalHeight: 600 }, { clientWidth: 0, clientHeight: 300 }, 1), null)
  assert.equal(computeCanvasMetrics({ naturalWidth: 800, naturalHeight: 600 }, null, 1), null)
})

test('pointerdown caches getBoundingClientRect once across repeated pointermoves and falls back when cleared', () => {
  const { canvas, counts } = createTrackedCanvas({ left: 25, top: 60 })

  // Simulate pointerdown capturing rectRef.current once
  let cachedRect = canvas.getBoundingClientRect()
  const downPt = readPointerPoint({ clientX: 45, clientY: 90 }, canvas, cachedRect)
  assert.deepEqual(downPt, [20, 30])
  assert.equal(counts.getRectCalls, 1)

  // 20 pointermove events reuse cachedRect without calling getBoundingClientRect()
  const movePts = []
  for (let i = 1; i <= 20; i += 1) {
    movePts.push(readPointerPoint({ clientX: 45 + i * 3, clientY: 90 + i * 2 }, canvas, cachedRect))
  }
  assert.equal(counts.getRectCalls, 1, 'pointermove must reuse cached bounding rect')
  assert.deepEqual(movePts[0], [23, 32])
  assert.deepEqual(movePts[19], [80, 70])

  // Clearing rectRef (e.g. on resize or image load) falls back to canvas.getBoundingClientRect()
  cachedRect = null
  const fallbackPt = readPointerPoint({ clientX: 125, clientY: 160 }, canvas, cachedRect)
  assert.deepEqual(fallbackPt, [100, 100])
  assert.equal(counts.getRectCalls, 2)
})

test('pointermove redraws coalesce to one animation frame and cancel pending frames on pointer end and unmount', () => {
  const frames = []
  const cancelled = []
  let nextId = 1
  const requestFrame = (cb) => {
    const id = nextId++
    frames.push({ id, cb })
    return id
  }
  const cancelFrame = (id) => {
    cancelled.push(id)
  }

  const rafIdRef = { current: null }
  const { canvas, counts } = createTrackedCanvas({ left: 10, top: 20 })
  const metrics = computeCanvasMetrics({ naturalWidth: 800, naturalHeight: 600 }, { clientWidth: 400, clientHeight: 300 }, 2)
  let redrawCount = 0
  const redraw = () => {
    syncCanvasBuffer(canvas, metrics, 2)
    redrawCount += 1
  }

  // Initial pointerdown: caches rect, runs synchronous redraw
  let rectRef = canvas.getBoundingClientRect()
  const strokePoints = [readPointerPoint({ clientX: 20, clientY: 30 }, canvas, rectRef)]
  cancelCoalescedFrame(rafIdRef, cancelFrame)
  redraw()
  assert.equal(redrawCount, 1)
  assert.equal(counts.widthSet, 1)
  assert.equal(counts.heightSet, 1)
  assert.equal(counts.getRectCalls, 1)

  // Burst of 10 pointermove events within a single frame: all coordinates recorded, only 1 rAF scheduled
  for (let i = 1; i <= 10; i += 1) {
    strokePoints.push(readPointerPoint({ clientX: 20 + i * 5, clientY: 30 + i * 4 }, canvas, rectRef))
    scheduleCoalescedFrame(rafIdRef, redraw, requestFrame)
  }
  assert.equal(strokePoints.length, 11, 'all pointermove coordinates are preserved')
  assert.equal(frames.length, 1, 'multiple pointermove events coalesce to one rAF')
  assert.equal(redrawCount, 1, 'no synchronous redraw during pointermove')
  assert.equal(counts.getRectCalls, 1, 'getBoundingClientRect not called again during pointermove')

  // Fire the animation frame: exactly one redraw executes, no canvas reallocation
  frames[0].cb()
  assert.equal(redrawCount, 2)
  assert.equal(rafIdRef.current, null)
  assert.equal(counts.widthSet, 1)
  assert.equal(counts.heightSet, 1)

  // Schedule another pointermove, then end pointer before the frame fires -> pending frame is cancelled
  strokePoints.push(readPointerPoint({ clientX: 90, clientY: 90 }, canvas, rectRef))
  assert.equal(scheduleCoalescedFrame(rafIdRef, redraw, requestFrame), true)
  assert.equal(frames.length, 2)
  assert.equal(rafIdRef.current, 2)

  // Simulate pointerup / pointercancel cancelling pending rAF and doing synchronous commit redraw
  assert.equal(cancelCoalescedFrame(rafIdRef, cancelFrame), true)
  rectRef = null
  redraw()
  assert.deepEqual(cancelled, [2], 'pending animation frame is cancelled on pointer end')
  assert.equal(rafIdRef.current, null)
  assert.equal(redrawCount, 3)

  // Simulate another pending frame cancelled on unmount
  assert.equal(scheduleCoalescedFrame(rafIdRef, redraw, requestFrame), true)
  assert.equal(rafIdRef.current, 3)
  assert.equal(cancelCoalescedFrame(rafIdRef, cancelFrame), true)
  assert.deepEqual(cancelled, [2, 3], 'pending animation frame is cancelled on unmount')
  assert.equal(cancelCoalescedFrame(rafIdRef, cancelFrame), false, 'cancelling when idle is a no-op')
})

test('AnnotationEditor caches canvas metrics and rect and coalesces pointermove redraws via rAF', () => {
  assert.match(editor, /const metricsRef = useRef\(null\)/, 'metricsRef が無い')
  assert.match(editor, /const rectRef = useRef\(null\)/, 'rectRef が無い')
  assert.match(editor, /const rafIdRef = useRef\(null\)/, 'rafIdRef が無い')
  assert.match(editor, /syncCanvasBuffer\(canvas, metrics, dpr\)/, 'redraw でバッファ再確保ガードが無い')
  assert.match(editor, /rectRef\.current = canvasRef\.current\?\.getBoundingClientRect\?\.\(\) \?\? null/, 'onPointerDown で rectRef をキャッシュしていない')
  const moveFn = editor.match(/function onPointerMove\(ev\)\s*\{[^}]*\}/)?.[0] || ''
  assert.ok(moveFn, 'onPointerMove 関数が無い')
  assert.match(moveFn, /scheduleCoalescedFrame\(rafIdRef, redraw\)/, 'onPointerMove が rAF で間引かれていない')
  assert.doesNotMatch(moveFn, /\bredraw\(\)/, 'onPointerMove が同期 redraw() を直接呼んでいる')
  assert.match(editor, /function onPointerUp\(ev\)[\s\S]*?cancelCoalescedFrame\(rafIdRef\)/, 'onPointerUp で rAF をキャンセルしていない')
  assert.match(editor, /function onPointerCancel\(ev\)[\s\S]*?cancelCoalescedFrame\(rafIdRef\)/, 'onPointerCancel で rAF をキャンセルしていない')
  assert.match(editor, /function undo\(\)[\s\S]*?cancelCoalescedFrame\(rafIdRef\)/, 'undo で rAF をキャンセルしていない')
  assert.match(editor, /function applyStamp\(id\)[\s\S]*?cancelCoalescedFrame\(rafIdRef\)/, 'applyStamp で rAF をキャンセルしていない')
  assert.match(editor, /async function submit\(\)[\s\S]*?cancelCoalescedFrame\(rafIdRef\)[\s\S]*?redraw\(\)/, 'submit で rAF をキャンセルして同期再描画していない')
})

/** Lightweight DOM mock for modal / stacked Sheet / split-pane focus behavior tests. */
function createMockDom() {
  const doc = {
    body: null,
    activeElement: null,
    _byId: new Map(),
    _listeners: new Map(),
    getElementById(id) {
      return this._byId.get(id) ?? null
    },
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set())
      this._listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn)
    },
  }

  function makeEl(tag, opts = {}) {
    const attrs = new Map(Object.entries(opts.attrs ?? {}))
    const el = {
      tagName: tag.toUpperCase(),
      id: opts.id ?? '',
      disabled: Boolean(opts.disabled),
      tabIndex: opts.tabIndex ?? (tag === 'button' || tag === 'input' || tag === 'canvas' ? 0 : -1),
      inert: Boolean(opts.inert),
      isConnected: opts.isConnected ?? true,
      parentElement: null,
      children: [],
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null
      },
      setAttribute(name, value) {
        attrs.set(name, String(value))
      },
      removeAttribute(name) {
        attrs.delete(name)
      },
      hasAttribute(name) {
        if (name === 'disabled') return this.disabled
        if (name === 'inert') return this.inert || attrs.has('inert')
        return attrs.has(name)
      },
      appendChild(child) {
        child.parentElement = this
        this.children.push(child)
        return child
      },
      contains(target) {
        let cur = target
        while (cur) {
          if (cur === this) return true
          cur = cur.parentElement
        }
        return false
      },
      closest(selector) {
        let cur = this
        while (cur) {
          if (selector === '[inert]' && (cur.inert || cur.getAttribute('inert') !== null)) return cur
          if (selector === '[hidden]' && cur.hasAttribute('hidden')) return cur
          if (selector === 'details:not([open])' && cur.tagName === 'DETAILS' && !cur.hasAttribute('open')) return cur
          cur = cur.parentElement
        }
        return null
      },
      querySelectorAll() {
        const out = []
        const walk = (node) => {
          for (const child of node.children) {
            if (['BUTTON', 'INPUT', 'A', 'TEXTAREA', 'SELECT', 'CANVAS'].includes(child.tagName)) {
              out.push(child)
            }
            walk(child)
          }
        }
        walk(this)
        return out
      },
      focus() {
        if (this.closest('[inert]')) return
        doc.activeElement = this
      },
    }
    if (el.id) doc._byId.set(el.id, el)
    return el
  }

  doc.body = makeEl('body')
  doc.activeElement = doc.body
  return { doc, makeEl }
}

function makeKeyEvent(key, extra = {}) {
  let prevented = false
  let stopped = false
  return {
    key,
    shiftKey: Boolean(extra.shiftKey),
    get defaultPrevented() {
      return prevented || Boolean(extra.defaultPrevented)
    },
    preventDefault() {
      prevented = true
    },
    stopPropagation() {
      stopped = true
    },
    get _prevented() {
      return prevented
    },
    get _stopped() {
      return stopped
    },
  }
}

test('modal AnnotationEditor isolates #root with inert/aria-hidden, clears pendingPoint before closing on Escape, and coordinates stacked stamp Sheet', () => {
  const { doc, makeEl } = createMockDom()
  const root = makeEl('div', { id: 'root' })
  const openBtn = makeEl('button')
  root.appendChild(openBtn)
  doc.body.appendChild(root)
  openBtn.focus()

  // Portaled modal AnnotationEditor mounted directly on document.body
  const anno = makeEl('div', { tabIndex: -1, attrs: { role: 'dialog', 'aria-modal': 'true' } })
  const closeBtn = makeEl('button')
  const moreStampsBtn = makeEl('button')
  const submitBtn = makeEl('button')
  anno.appendChild(closeBtn)
  anno.appendChild(moreStampsBtn)
  anno.appendChild(submitBtn)
  doc.body.appendChild(anno)

  let pendingPoint = { tool: 'rect', point: [20, 20] }
  let editorClosed = false
  let sheetClosed = false

  const unregAnno = registerModal({
    id: 'anno-modal',
    getElement: () => anno,
    getOnClose: () => () => {
      if (pendingPoint) {
        pendingPoint = null
        return
      }
      editorClosed = true
    },
    triggerEl: openBtn,
    doc,
  })

  try {
    // Opening modal editor isolates #root and moves focus into editor
    assert.equal(getModalStackDepth(), 1)
    assert.equal(root.inert, true)
    assert.equal(root.getAttribute('aria-hidden'), 'true')
    assert.equal(doc.activeElement, closeBtn)

    // First Escape clears pending anchor without closing editor
    handleModalKeyDown(makeKeyEvent('Escape'), doc)
    assert.equal(pendingPoint, null)
    assert.equal(editorClosed, false)
    assert.equal(root.inert, true)

    // Opening child stamp Sheet marks underlying AnnotationEditor inert and routes Escape only to Sheet
    moreStampsBtn.focus()
    const sheet = makeEl('div', { tabIndex: -1, attrs: { role: 'dialog', 'aria-modal': 'true' } })
    const sheetCloseBtn = makeEl('button')
    sheet.appendChild(sheetCloseBtn)
    doc.body.appendChild(sheet)

    const unregSheet = registerModal({
      id: 'stamp-sheet',
      getElement: () => sheet,
      getOnClose: () => () => {
        sheetClosed = true
      },
      triggerEl: moreStampsBtn,
      doc,
    })

    assert.equal(getModalStackDepth(), 2)
    assert.equal(root.inert, true)
    assert.equal(anno.inert, true)
    assert.equal(anno.getAttribute('aria-hidden'), 'true')
    assert.equal(sheet.inert, false)
    assert.equal(doc.activeElement, sheetCloseBtn)

    handleModalKeyDown(makeKeyEvent('Escape'), doc)
    assert.equal(sheetClosed, true)
    assert.equal(editorClosed, false)

    // Closing Sheet un-inerts AnnotationEditor and restores focus to moreStampsBtn while keeping #root inert
    unregSheet()
    assert.equal(getModalStackDepth(), 1)
    assert.equal(anno.inert, false)
    assert.equal(anno.getAttribute('aria-hidden'), null)
    assert.equal(root.inert, true)
    assert.equal(doc.activeElement, moreStampsBtn)

    // Next Escape closes modal AnnotationEditor and un-inerts #root, restoring focus to openBtn
    handleModalKeyDown(makeKeyEvent('Escape'), doc)
    assert.equal(editorClosed, true)
    unregAnno()
    assert.equal(getModalStackDepth(), 0)
    assert.equal(root.inert, false)
    assert.equal(root.getAttribute('aria-hidden'), null)
    assert.equal(doc.activeElement, openBtn)
  } finally {
    _resetModalStackForTest(doc)
  }
})

test('embedded split-pane AnnotationEditor leaves #root non-inert, allows free Tab navigation, and cleans up #root inert on modal-to-embedded resize', () => {
  const { doc, makeEl } = createMockDom()
  const root = makeEl('div', { id: 'root' })
  const navBtn = makeEl('button')
  const masterItemBtn = makeEl('button')
  const detailRegion = makeEl('div', { attrs: { role: 'region', 'aria-labelledby': 'anno-title' } })
  const annoCloseBtn = makeEl('button')
  const annoCanvas = makeEl('canvas')
  detailRegion.appendChild(annoCloseBtn)
  detailRegion.appendChild(annoCanvas)
  root.appendChild(navBtn)
  root.appendChild(masterItemBtn)
  root.appendChild(detailRegion)
  doc.body.appendChild(root)

  // Start in modal mode (< 680px), then simulate viewport resize across 680px into embedded mode
  const modalAnno = makeEl('div', { tabIndex: -1, attrs: { role: 'dialog', 'aria-modal': 'true' } })
  const modalClose = makeEl('button')
  modalAnno.appendChild(modalClose)
  doc.body.appendChild(modalAnno)

  const unregModal = registerModal({
    id: 'anno-resize-modal',
    getElement: () => modalAnno,
    getOnClose: () => () => {},
    triggerEl: masterItemBtn,
    doc,
  })

  try {
    assert.equal(root.inert, true)
    assert.equal(root.getAttribute('aria-hidden'), 'true')

    // Transition to embedded mode unregisters modal and clears inert/aria-hidden on #root
    unregModal()
    assert.equal(getModalStackDepth(), 0)
    assert.equal(root.inert, false)
    assert.equal(root.getAttribute('aria-hidden'), null)

    // Embedded region has no aria-modal and no Tab trap
    assert.equal(detailRegion.getAttribute('role'), 'region')
    assert.equal(detailRegion.getAttribute('aria-modal'), null)
    annoCanvas.focus()
    const tabEv = makeKeyEvent('Tab')
    handleModalKeyDown(tabEv, doc)
    assert.equal(tabEv._prevented, false, 'Tab must not be trapped in embedded split-pane mode')

    const shiftTabEv = makeKeyEvent('Tab', { shiftKey: true })
    handleModalKeyDown(shiftTabEv, doc)
    assert.equal(shiftTabEv._prevented, false, 'Shift+Tab must not be trapped in embedded split-pane mode')

    // Sibling controls in .split-master and app nav remain focusable
    masterItemBtn.focus()
    assert.equal(doc.activeElement, masterItemBtn)
    navBtn.focus()
    assert.equal(doc.activeElement, navBtn)
  } finally {
    _resetModalStackForTest(doc)
  }
})
