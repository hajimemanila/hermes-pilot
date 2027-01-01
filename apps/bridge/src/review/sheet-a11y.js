/**
 * Shared accessible color tokens and persistent live-region helpers for review sheets.
 *
 * Consumed by:
 * - apps/bridge/src/review/sheet-html.js (renderSheetHtmlFromData, reviewViewHtml, injectReviewBridge)
 * - skills/quick-review/assets/sheet-template.html (synchronized via scripts/sync-sheet-template.mjs)
 *
 * All emitted CSS and JS snippets are pure ASCII (SPEC-i18n-gen) and inline-only so review
 * sheets remain self-contained under file:// and REVIEW_SHEET_CSP (default-src 'none').
 */

export const SHEET_A11Y_TOKENS = Object.freeze({
  template: Object.freeze({
    light: Object.freeze({
      paper: '#ffffff',
      dim: '#f6f8fa',
      ink: '#212529',
      muted: '#59636e',
      line: '#dee2e6',
      accent: '#2563eb',
      redText: '#b91c1c',
      redBg: '#b91c1c',
      redBtnInk: '#ffffff',
      checkedBg: '#fff7f7',
      statusOk: '#0b5f45',
      statusErr: '#8a1f17',
    }),
    dark: Object.freeze({
      paper: '#0a2029',
      dim: '#0e2a35',
      ink: '#e8f4f6',
      muted: '#9ec0c8',
      line: 'rgba(120,190,205,.2)',
      accent: '#60a5fa',
      redText: '#f87171',
      redBg: '#b91c1c',
      redBtnInk: '#ffffff',
      checkedBg: '#2a1820',
      statusOk: '#6ee7b7',
      statusErr: '#fca5a5',
    }),
  }),
  dataSheet: Object.freeze({
    light: Object.freeze({
      bg: '#f6f6f4',
      ink: '#1c1c1e',
      card: '#ffffff',
      border: '#dedcd4',
      optBorder: '#e6e4dc',
      muted: '#5c5c66',
      pillBg: '#e8e8e4',
      noteInk: '#3a3a40',
      recBorder: '#1f9d63',
      recBg: '#f2fbf6',
      recBadgeInk: '#0b5f45',
      recBadgeBg: '#d6f5e6',
    }),
    dark: Object.freeze({
      bg: '#131315',
      ink: '#f2f2f4',
      card: '#1c1c1f',
      border: '#2e2e33',
      optBorder: '#2e2e33',
      muted: '#a0a0aa',
      pillBg: '#242428',
      noteInk: '#d8d8de',
      recBorder: '#2f9d6b',
      recBg: '#152b21',
      recBadgeInk: '#0b5f45',
      recBadgeBg: '#d6f5e6',
    }),
  }),
  bridge: Object.freeze({
    light: Object.freeze({
      viewBg: '#f6f4ef',
      viewInk: '#1b1a17',
      markerBand: 'rgba(250,204,21,.62)',
      markerBandOnWhite: '#fdf0b5',
      statusOkBg: '#e7f8f1',
      statusOkInk: '#0b5f45',
      statusErrBg: '#fdecea',
      statusErrInk: '#8a1f17',
    }),
    dark: Object.freeze({
      viewBg: '#131315',
      viewInk: '#f2f2f4',
      markerBand: '#3d3210',
      statusOkBg: '#103229',
      statusOkInk: '#6ee7b7',
      statusErrBg: '#3b1616',
      statusErrInk: '#fca5a5',
    }),
  }),
})

const T_L = SHEET_A11Y_TOKENS.template.light
const T_D = SHEET_A11Y_TOKENS.template.dark
const D_L = SHEET_A11Y_TOKENS.dataSheet.light
const D_D = SHEET_A11Y_TOKENS.dataSheet.dark
const B_L = SHEET_A11Y_TOKENS.bridge.light
const B_D = SHEET_A11Y_TOKENS.bridge.dark

/**
 * Every foreground/background text pair across light and dark modes that must meet
 * WCAG 2.2 SC 1.4.3 (>= 4.5:1 for normal text).
 */
export const SHEET_A11Y_CONTRAST_PAIRS = Object.freeze([
  // Template (light)
  { name: 'template light ink on paper', fg: T_L.ink, bg: T_L.paper, minRatio: 4.5 },
  { name: 'template light ink on dim', fg: T_L.ink, bg: T_L.dim, minRatio: 4.5 },
  { name: 'template light ink on checkedBg', fg: T_L.ink, bg: T_L.checkedBg, minRatio: 4.5 },
  { name: 'template light muted on paper', fg: T_L.muted, bg: T_L.paper, minRatio: 4.5 },
  { name: 'template light muted on dim', fg: T_L.muted, bg: T_L.dim, minRatio: 4.5 },
  { name: 'template light muted on checkedBg', fg: T_L.muted, bg: T_L.checkedBg, minRatio: 4.5 },
  { name: 'template light redText on paper', fg: T_L.redText, bg: T_L.paper, minRatio: 4.5 },
  { name: 'template light redText on checkedBg', fg: T_L.redText, bg: T_L.checkedBg, minRatio: 4.5 },
  { name: 'template light redBtnInk on redBg', fg: T_L.redBtnInk, bg: T_L.redBg, minRatio: 4.5 },
  { name: 'template light statusOk on paper', fg: T_L.statusOk, bg: T_L.paper, minRatio: 4.5 },
  { name: 'template light statusErr on paper', fg: T_L.statusErr, bg: T_L.paper, minRatio: 4.5 },
  // Template (dark)
  { name: 'template dark ink on paper', fg: T_D.ink, bg: T_D.paper, minRatio: 4.5 },
  { name: 'template dark ink on dim', fg: T_D.ink, bg: T_D.dim, minRatio: 4.5 },
  { name: 'template dark ink on checkedBg', fg: T_D.ink, bg: T_D.checkedBg, minRatio: 4.5 },
  { name: 'template dark muted on paper', fg: T_D.muted, bg: T_D.paper, minRatio: 4.5 },
  { name: 'template dark muted on dim', fg: T_D.muted, bg: T_D.dim, minRatio: 4.5 },
  { name: 'template dark muted on checkedBg', fg: T_D.muted, bg: T_D.checkedBg, minRatio: 4.5 },
  { name: 'template dark redText on paper', fg: T_D.redText, bg: T_D.paper, minRatio: 4.5 },
  { name: 'template dark redText on checkedBg', fg: T_D.redText, bg: T_D.checkedBg, minRatio: 4.5 },
  { name: 'template dark redBtnInk on redBg', fg: T_D.redBtnInk, bg: T_D.redBg, minRatio: 4.5 },
  { name: 'template dark statusOk on paper', fg: T_D.statusOk, bg: T_D.paper, minRatio: 4.5 },
  { name: 'template dark statusErr on paper', fg: T_D.statusErr, bg: T_D.paper, minRatio: 4.5 },
  // Data sheet (light)
  { name: 'dataSheet light ink on bg', fg: D_L.ink, bg: D_L.bg, minRatio: 4.5 },
  { name: 'dataSheet light ink on card', fg: D_L.ink, bg: D_L.card, minRatio: 4.5 },
  { name: 'dataSheet light ink on recBg', fg: D_L.ink, bg: D_L.recBg, minRatio: 4.5 },
  { name: 'dataSheet light muted on bg (empty)', fg: D_L.muted, bg: D_L.bg, minRatio: 4.5 },
  { name: 'dataSheet light muted on card (odetail)', fg: D_L.muted, bg: D_L.card, minRatio: 4.5 },
  { name: 'dataSheet light muted on pillBg (meta)', fg: D_L.muted, bg: D_L.pillBg, minRatio: 4.5 },
  { name: 'dataSheet light noteInk on card', fg: D_L.noteInk, bg: D_L.card, minRatio: 4.5 },
  { name: 'dataSheet light recBadgeInk on recBadgeBg', fg: D_L.recBadgeInk, bg: D_L.recBadgeBg, minRatio: 4.5 },
  // Data sheet (dark)
  { name: 'dataSheet dark ink on bg', fg: D_D.ink, bg: D_D.bg, minRatio: 4.5 },
  { name: 'dataSheet dark ink on card', fg: D_D.ink, bg: D_D.card, minRatio: 4.5 },
  { name: 'dataSheet dark ink on recBg', fg: D_D.ink, bg: D_D.recBg, minRatio: 4.5 },
  { name: 'dataSheet dark muted on bg (empty)', fg: D_D.muted, bg: D_D.bg, minRatio: 4.5 },
  { name: 'dataSheet dark muted on card (odetail)', fg: D_D.muted, bg: D_D.card, minRatio: 4.5 },
  { name: 'dataSheet dark muted on pillBg (meta)', fg: D_D.muted, bg: D_D.pillBg, minRatio: 4.5 },
  { name: 'dataSheet dark noteInk on card', fg: D_D.noteInk, bg: D_D.card, minRatio: 4.5 },
  { name: 'dataSheet dark recBadgeInk on recBadgeBg', fg: D_D.recBadgeInk, bg: D_D.recBadgeBg, minRatio: 4.5 },
  // Bridge markers & status banners (light & dark)
  { name: 'bridge light dataSheet ink on markerBand', fg: D_L.ink, bg: B_L.markerBandOnWhite, minRatio: 4.5 },
  { name: 'bridge light template ink on markerBand', fg: T_L.ink, bg: B_L.markerBandOnWhite, minRatio: 4.5 },
  { name: 'bridge dark dataSheet ink on markerBand', fg: D_D.ink, bg: B_D.markerBand, minRatio: 4.5 },
  { name: 'bridge dark template ink on markerBand', fg: T_D.ink, bg: B_D.markerBand, minRatio: 4.5 },
  { name: 'bridge light statusOkInk on statusOkBg', fg: B_L.statusOkInk, bg: B_L.statusOkBg, minRatio: 4.5 },
  { name: 'bridge light statusErrInk on statusErrBg', fg: B_L.statusErrInk, bg: B_L.statusErrBg, minRatio: 4.5 },
  { name: 'bridge dark statusOkInk on statusOkBg', fg: B_D.statusOkInk, bg: B_D.statusOkBg, minRatio: 4.5 },
  { name: 'bridge dark statusErrInk on statusErrBg', fg: B_D.statusErrInk, bg: B_D.statusErrBg, minRatio: 4.5 },
])

/**
 * Canonical CSS custom-property token block for skills/quick-review/assets/sheet-template.html.
 * Synchronized into the template by scripts/sync-sheet-template.mjs.
 */
export function buildTemplateTokenCss() {
  return [
    `  :root{color-scheme:light dark;--ink:${T_L.ink};--muted:${T_L.muted};--line:${T_L.line};--paper:${T_L.paper};--dim:${T_L.dim};--accent:${T_L.accent};--red:${T_L.redText};--red-text:${T_L.redText};--red-bg:${T_L.redBg};--red-btn-ink:${T_L.redBtnInk};--checked-bg:${T_L.checkedBg};--status-ok:${T_L.statusOk};--status-err:${T_L.statusErr}}`,
    '  @media (prefers-color-scheme: dark){',
    `    :root{--ink:${T_D.ink};--muted:${T_D.muted};--line:${T_D.line};--paper:${T_D.paper};--dim:${T_D.dim};--accent:${T_D.accent};--red:${T_D.redText};--red-text:${T_D.redText};--red-bg:${T_D.redBg};--red-btn-ink:${T_D.redBtnInk};--checked-bg:${T_D.checkedBg};--status-ok:${T_D.statusOk};--status-err:${T_D.statusErr}}`,
    '  }',
  ].join('\n')
}

/**
 * Inline stylesheet body for renderSheetHtmlFromData().
 */
export function buildDataSheetStyleCss() {
  return [
    '  :root{color-scheme:light dark}',
    '  *{box-sizing:border-box}',
    '  body{margin:0;padding:16px 14px 40px;font:15px/1.7 -apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;',
    `    background:${D_L.bg};color:${D_L.ink}}`,
    '  main{max-width:720px;margin:0 auto}',
    '  h1{font-size:19px;line-height:1.45;margin:0 0 6px}',
    `  .meta{display:flex;flex-wrap:wrap;gap:8px;font-size:12px;color:${D_L.muted};margin:0 0 14px}`,
    `  .meta span{padding:2px 8px;border-radius:999px;background:${D_L.pillBg}}`,
    `  .note{font-size:13px;line-height:1.6;color:${D_L.noteInk};background:${D_L.card};border:1px solid ${D_L.border};`,
    '    border-radius:12px;padding:10px 12px;margin:0 0 18px}',
    `  .topic{font-size:14px;line-height:1.7;white-space:pre-wrap;background:${D_L.card};border:1px solid ${D_L.border};`,
    '    border-radius:12px;padding:12px;margin:0 0 18px}',
    `  .q{background:${D_L.card};border:1px solid ${D_L.border};border-radius:14px;padding:14px;margin:0 0 14px}`,
    '  .q h2{font-size:15px;line-height:1.6;margin:0 0 10px}',
    '  .opts{list-style:none;margin:0;padding:0}',
    `  .opt{display:flex;flex-wrap:wrap;gap:6px 10px;padding:9px 10px;border-radius:10px;border:1px solid ${D_L.optBorder}}`,
    '  .opt + .opt{margin-top:8px}',
    `  .opt.rec{border-color:${D_L.recBorder};background:${D_L.recBg}}`,
    '  .oid{min-width:1.4em;font-weight:700}',
    '  .olabel{font-weight:600}',
    `  .odetail{flex-basis:100%;font-size:13px;color:${D_L.muted}}`,
    `  .rec-badge{margin-left:8px;font-size:11px;font-weight:700;color:${D_L.recBadgeInk};background:${D_L.recBadgeBg};`,
    '    border-radius:999px;padding:1px 7px;vertical-align:1px}',
    `  .empty{font-size:14px;color:${D_L.muted}}`,
    '  @media (prefers-color-scheme:dark){',
    `    body{background:${D_D.bg};color:${D_D.ink}}`,
    `    .meta{color:${D_D.muted}} .meta span{background:${D_D.pillBg}}`,
    `    .q,.note,.topic{background:${D_D.card};border-color:${D_D.border}}`,
    `    .opt{border-color:${D_D.optBorder}} .opt.rec{border-color:${D_D.recBorder};background:${D_D.recBg}}`,
    `    .odetail,.empty{color:${D_D.muted}} .note{color:${D_D.noteInk}}`,
    '  }',
  ].join('\n')
}

/**
 * Inline stylesheet body for reviewViewHtml().
 * Keeps #akViewStatus and #akViewAlert mounted in the accessibility tree without display:none.
 */
export function buildViewStyleCss() {
  return [
    ':root{color-scheme:light dark}',
    `html,body{margin:0;height:100%;background:${B_L.viewBg};color:${B_L.viewInk};font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif}`,
    `#akViewSheet{display:block;width:100%;height:100%;border:0;background:${B_L.viewBg}}`,
    '#akViewStatus,#akViewAlert{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:9;padding:10px 12px;border-radius:12px;font-size:13px;line-height:1.6;box-shadow:0 6px 20px rgba(0,0,0,.16);opacity:0;pointer-events:none;transform:translateY(4px);transition:opacity .15s ease,transform .15s ease}',
    '#akViewStatus.show,#akViewAlert.show{opacity:1;pointer-events:auto;transform:translateY(0)}',
    `#akViewStatus.ok,#akViewAlert.ok{background:${B_L.statusOkBg};color:${B_L.statusOkInk}}`,
    `#akViewStatus.ng,#akViewAlert.ng{background:${B_L.statusErrBg};color:${B_L.statusErrInk}}`,
    '@media (prefers-color-scheme:dark){',
    `  html,body,#akViewSheet{background:${B_D.viewBg};color:${B_D.viewInk}}`,
    `  #akViewStatus.ok,#akViewAlert.ok{background:${B_D.statusOkBg};color:${B_D.statusOkInk}}`,
    `  #akViewStatus.ng,#akViewAlert.ng{background:${B_D.statusErrBg};color:${B_D.statusErrInk}}`,
    '}',
  ].join('\n')
}

/**
 * Inline stylesheet body for #akBridgeStyle in injectReviewBridge().
 * Matches h2, legend, and h3 (with h3 immediately before `{` for backward test compatibility),
 * adds dark-mode heading marker contrast, and styles persistent #akBridgeStatus / #akBridgeAlert.
 */
export function buildBridgeStyleCss() {
  return [
    '#akForm .q h2, #akForm .q legend, #akForm .q h3{',
    '  display:inline-block;',
    '  max-width:100%;',
    '  margin:0 0 10px -3px;',
    '  padding:1px 6px 2px;',
    '  font-size:16px;',
    '  font-weight:700;',
    '  line-height:1.6;',
    '  border-radius:3px;',
    `  background:linear-gradient(180deg,rgba(250,204,21,0) 44%,${B_L.markerBand} 44%,${B_L.markerBand} 96%,rgba(250,204,21,0) 96%);`,
    '}',
    '#akBridgeStatus,#akBridgeAlert{margin:0;padding:0;max-height:0;overflow:hidden;opacity:0;pointer-events:none;border-radius:10px;font:inherit;font-size:13px;line-height:1.6}',
    '#akBridgeStatus.show,#akBridgeAlert.show{margin:12px 0;padding:10px 12px;max-height:240px;opacity:1;pointer-events:auto}',
    `#akBridgeStatus.ok,#akBridgeAlert.ok{background:${B_L.statusOkBg};color:${B_L.statusOkInk}}`,
    `#akBridgeStatus.err,#akBridgeAlert.err{background:${B_L.statusErrBg};color:${B_L.statusErrInk}}`,
    '@media (prefers-color-scheme:dark){',
    '  #akForm .q h2, #akForm .q legend, #akForm .q h3{',
    `    background:linear-gradient(180deg,rgba(61,50,16,0) 44%,${B_D.markerBand} 44%,${B_D.markerBand} 96%,rgba(61,50,16,0) 96%);`,
    '  }',
    `  #akBridgeStatus.ok,#akBridgeAlert.ok{background:${B_D.statusOkBg};color:${B_D.statusOkInk}}`,
    `  #akBridgeStatus.err,#akBridgeAlert.err{background:${B_D.statusErrBg};color:${B_D.statusErrInk}}`,
    '}',
  ].join('\n')
}

/**
 * Pure-ASCII inline helper for persistent WCAG 2.2 SC 4.1.3 live-region announcements.
 * Routes status/success updates to the polite role="status" node and errors to the
 * assertive role="alert" node, clearing before writing on the next animation frame.
 */
export const LIVE_REGION_HELPER_JS = [
  '  function akAnnounce(statusEl, alertEl, kind, msg, opts) {',
  "    var isErr = kind === 'err' || kind === 'ng' || kind === false;",
  '    var target = (isErr && alertEl) ? alertEl : statusEl;',
  '    var other = (target === statusEl) ? alertEl : statusEl;',
  "    var base = (opts && opts.baseClass) || '';",
  "    var okCls = (opts && opts.okClass) || 'ok';",
  "    var errCls = (opts && opts.errClass) || 'err';",
  "    var showCls = (opts && opts.showClass) || 'show';",
  "    var cls = function (extra) { return (base ? base + ' ' : '') + extra; };",
  '    if (other) {',
  "      other.textContent = '';",
  '      other.className = base;',
  '    }',
  '    if (!target) return;',
  "    var text = msg ? String(msg) : '';",
  '    if (!text) {',
  "      target.textContent = '';",
  '      target.className = base;',
  '      return;',
  '    }',
  "    target.textContent = '';",
  "    target.className = cls(showCls + ' ' + (isErr ? errCls : okCls));",
  '    var write = function () { target.textContent = text; };',
  "    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(write);",
  '    else write();',
  '  }',
].join('\n')
