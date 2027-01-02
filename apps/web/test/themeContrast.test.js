/**
 * Dark / Light テーマと Dashboard のコントラスト比の自動検証
 * （SPEC §7.1 / WCAG 2.2 SC 1.4.3 & SC 1.4.11）。
 *
 * - 本文 `--text` は 7:1 以上、`--muted` と全セマンティック文字トークンは 4.5:1 以上
 *   （`--bg` / `--bg-elev` / `--surface` / `--surface-2` 相手）
 * - 対話コントロールの枠線トークン（`--line-strong` / `--danger-line` / `--good-line`）は
 *   アルファ合成後に 3:1 以上
 * - `--bubble-fg` on `--user-bubble`、`--on-accent` / `--on-warn` / `--on-good` は 4.5:1 以上
 * - `demo.css` / `vibe-tones.css` に暗色前提の直書き文字色が戻らないこと
 * - `apps/dashboard/style.css` の状態色（>= 4.5:1）と枠線（>= 3:1）が Dark / Light 双方で通ること
 * - 両テーマでトークン名が揃っていること（Light 側の定義漏れ防止）
 *
 * 視覚確認（スクショ）と違い、これは数値の機械検査。色を変えたら必ずここが落ちる。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { readStyles } from './helpers/styles.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const DEMO_CSS_PATH = path.join(ROOT, 'apps/web/src/demo/demo.css')
const DASHBOARD_CSS_PATH = path.join(ROOT, 'apps/dashboard/style.css')

/** コメントを落とす（`/* … *\/`）。 */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** セレクタ直後の `{ … }` を取り出す（入れ子は無い前提）。 */
function block(css, selector) {
  const at = css.indexOf(selector)
  assert.notEqual(at, -1, `${selector} が見つからない`)
  const open = css.indexOf('{', at)
  const close = css.indexOf('}', open)
  assert.ok(open !== -1 && close !== -1, `${selector} のブロックが閉じていない`)
  return css.slice(open + 1, close)
}

/** `--name: value;` を拾う。 */
function tokens(body) {
  const out = {}
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) out[m[1]] = m[2].trim()
  return out
}

/** `var(--host, <fallback>)` からフォールバック色を取り出す。 */
function unwrapVarFallback(value) {
  const m = value.trim().match(/^var\(\s*--[a-z0-9-]+\s*,\s*(.+)\)$/i)
  return m ? m[1].trim() : value.trim()
}

/** `#rrggbb` / `#rgb` / `rgb(...)` / `rgba(...)` を `[r, g, b, a]` に変換する。 */
function parseColor(raw) {
  const str = raw.trim()
  if (str.startsWith('#')) {
    const h = str.slice(1)
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
    assert.match(full, /^[0-9a-f]{6}$/i, `色として読めない: ${raw}`)
    return [
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
      1,
    ]
  }
  const m = str.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i,
  )
  assert.ok(m, `色として読めない: ${raw}`)
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1]
}

/** `linear-gradient(...)` から含まれる全色ストップを抽出する。 */
function extractGradientColors(raw) {
  const matches = raw.match(/#[0-9a-f]{3,6}|rgba?\([^)]+\)/gi)
  assert.ok(matches && matches.length > 0, `グラデーションの色が読めない: ${raw}`)
  return matches
}

/** 前景色（アルファ付き可）を不透明な背景色へアルファ合成する（sRGB）。 */
function compositeOver(fg, bg) {
  const a = fg[3]
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
    1,
  ]
}

/** 相対輝度（WCAG 2.x）。 */
function luminance(rgb) {
  const [r, g, b] = rgb.slice(0, 3).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** コントラスト比（アルファ付きの前面は背景に合成してから計算）。 */
function contrast(fgRaw, bgRaw) {
  const bg = Array.isArray(bgRaw) ? bgRaw : parseColor(bgRaw)
  const fgParsed = Array.isArray(fgRaw) ? fgRaw : parseColor(fgRaw)
  const fg = fgParsed[3] < 1 ? compositeOver(fgParsed, bg) : fgParsed
  const la = luminance(fg)
  const lb = luminance(bg)
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

const css = stripComments(readStyles())
const dark = tokens(block(css, ':root {'))
const light = tokens(block(css, "html[data-theme='light'] {"))
const serotoninDark = { ...dark, ...tokens(block(css, "html[data-vibe='serotonin'] {")) }
const serotoninLight = {
  ...light,
  ...tokens(block(css, "html[data-vibe='serotonin'][data-theme='light'] {")),
}

const SURFACES = ['--bg', '--bg-elev', '--surface', '--surface-2']
const SEMANTIC_TEXT_TOKENS = [
  '--accent',
  '--accent-2',
  '--warn',
  '--bad',
  '--good',
  '--rec-fg',
  '--danger-fg',
  '--good-fg',
]
const INTERACTIVE_BORDER_TOKENS = ['--line-strong', '--danger-line', '--good-line']

/** SPEC §7.1 の表にあるトークン（両テーマで必ず定義されていること）。 */
const SPEC_TOKENS = ['--bg', '--bg-elev', '--surface', '--text', '--muted', '--line', '--accent', '--warn', '--bad']

test('SPEC §7.1 の表のトークンが Dark / Light の両方で定義されている', () => {
  for (const name of SPEC_TOKENS) {
    assert.ok(dark[name], `Dark に ${name} が無い`)
    assert.ok(light[name], `Light に ${name} が無い`)
  }
  // 表の値そのもの（誰かが独断で変えたら落ちる）
  assert.equal(dark['--bg'], '#051319')
  assert.equal(dark['--bg-elev'], '#0a2029')
  assert.equal(dark['--surface'], '#0e2a35')
  assert.equal(dark['--text'], '#e8f4f6')
  assert.equal(dark['--muted'], '#84a5ad')
  assert.equal(dark['--accent'], '#2dd4bf')
  assert.equal(light['--bg'], '#f4f7f8')
  assert.equal(light['--bg-elev'], '#ffffff')
  assert.equal(light['--surface'], '#eef3f5')
  assert.equal(light['--text'], '#0f242a')
  assert.equal(light['--muted'], '#526d75')
  assert.equal(light['--accent'], '#0b6e66')
})

test('Light: --text は 7:1 以上、--muted は 4.5:1 以上', () => {
  const text = light['--text']
  const muted = light['--muted']
  for (const bgName of SURFACES) {
    const bg = light[bgName]
    const cText = contrast(text, bg)
    const cMuted = contrast(muted, bg)
    assert.ok(cText >= 7, `Light ${text} on ${bgName}(${bg}) = ${cText.toFixed(2)}:1 < 7:1`)
    assert.ok(cMuted >= 4.5, `Light ${muted} on ${bgName}(${bg}) = ${cMuted.toFixed(2)}:1 < 4.5:1`)
  }
})

test('Dark: --text は 7:1 以上、--muted は 4.5:1 以上（既定テーマの退行防止）', () => {
  for (const bgName of SURFACES) {
    const bg = dark[bgName]
    assert.ok(contrast(dark['--text'], bg) >= 7, `Dark --text on ${bgName} が 7:1 未満`)
    assert.ok(contrast(dark['--muted'], bg) >= 4.5, `Dark --muted on ${bgName} が 4.5:1 未満`)
  }
})

test('Dark / Light: 全セマンティック文字トークンが 4 サーフェス上で 4.5:1 以上（WCAG 2.2 SC 1.4.3）', () => {
  for (const [themeName, theme] of [
    ['Dark', dark],
    ['Light', light],
  ]) {
    for (const fgName of SEMANTIC_TEXT_TOKENS) {
      const fg = theme[fgName]
      assert.ok(fg, `${themeName} に ${fgName} が無い`)
      for (const bgName of SURFACES) {
        const bg = theme[bgName]
        const ratio = contrast(fg, bg)
        assert.ok(
          ratio >= 4.5,
          `${themeName} ${fgName}(${fg}) on ${bgName}(${bg}) = ${ratio.toFixed(2)}:1 < 4.5:1`,
        )
      }
    }
    // 淡色背景トークン上の対応する前景色も 4.5:1 以上
    for (const [fgName, tintName] of [
      ['--rec-fg', '--rec-bg'],
      ['--danger-fg', '--danger-bg'],
      ['--good-fg', '--good-bg'],
    ]) {
      for (const bgName of SURFACES) {
        const composedBg = compositeOver(parseColor(theme[tintName]), parseColor(theme[bgName]))
        const ratio = contrast(theme[fgName], composedBg)
        assert.ok(
          ratio >= 4.5,
          `${themeName} ${fgName} on ${tintName} over ${bgName} = ${ratio.toFixed(2)}:1 < 4.5:1`,
        )
      }
    }
  }
})

test('Dark / Light / Serotonin: --bubble-fg on --user-bubble、--on-*、および --accent-grad / --danger-grad 上の #ffffff が 4.5:1 以上', () => {
  for (const [themeName, theme] of [
    ['Dark', dark],
    ['Light', light],
  ]) {
    for (const stop of extractGradientColors(theme['--user-bubble'])) {
      const ratio = contrast(theme['--bubble-fg'], stop)
      assert.ok(
        ratio >= 4.5,
        `${themeName} --bubble-fg(${theme['--bubble-fg']}) on --user-bubble(${stop}) = ${ratio.toFixed(2)}:1 < 4.5:1`,
      )
    }
    for (const [fgName, bgName] of [
      ['--on-accent', '--accent'],
      ['--on-warn', '--warn'],
      ['--on-good', '--good'],
    ]) {
      const ratio = contrast(theme[fgName], theme[bgName])
      assert.ok(
        ratio >= 4.5,
        `${themeName} ${fgName}(${theme[fgName]}) on ${bgName}(${theme[bgName]}) = ${ratio.toFixed(2)}:1 < 4.5:1`,
      )
    }
  }
  for (const [themeName, theme] of [
    ['Dark', dark],
    ['Light', light],
    ['Serotonin Dark', serotoninDark],
    ['Serotonin Light', serotoninLight],
  ]) {
    for (const gradName of ['--accent-grad', '--danger-grad']) {
      assert.ok(theme[gradName], `${themeName} に ${gradName} が無い`)
      for (const stop of extractGradientColors(theme[gradName])) {
        const ratio = contrast('#ffffff', stop)
        assert.ok(
          ratio >= 4.5,
          `${themeName} #ffffff on ${gradName}(${stop}) = ${ratio.toFixed(2)}:1 < 4.5:1`,
        )
      }
    }
  }
})

test('Dark / Light: 対話枠線トークンがアルファ合成後に 3:1 以上（WCAG 2.2 SC 1.4.11）', () => {
  for (const [themeName, theme] of [
    ['Dark', dark],
    ['Light', light],
  ]) {
    for (const borderName of INTERACTIVE_BORDER_TOKENS) {
      const border = theme[borderName]
      assert.ok(border, `${themeName} に ${borderName} が無い`)
      for (const bgName of SURFACES) {
        const bg = theme[bgName]
        const ratio = contrast(border, bg)
        assert.ok(
          ratio >= 3,
          `${themeName} ${borderName}(${border}) on ${bgName}(${bg}) = ${ratio.toFixed(2)}:1 < 3:1`,
        )
      }
    }
  }
})

test('demo.css と vibe-tones.css は共有テーマトークンを使い、暗色前提の直書き文字色を持たない', () => {
  const demoCss = stripComments(fs.readFileSync(DEMO_CSS_PATH, 'utf8'))
  for (const sel of ['.demo-banner-step', '.demo-banner-go', '.demo-banner-restart']) {
    const body = block(demoCss, `${sel} {`)
    assert.match(body, /color:\s*var\(--(?:rec|danger)-fg\)/, `${sel} が共有文字トークンを使っていない`)
    assert.doesNotMatch(body, /color:\s*#[0-9a-f]{3,6}/i, `${sel} に直書きの文字色が残っている`)
  }
  const kpiBlock = block(css, '.receipt-sheet.is-dopamine .receipt-kpi-value {')
  assert.match(kpiBlock, /color:\s*var\(--[a-z0-9-]+\)/, '.receipt-kpi-value がテーマトークンを使っていない')
  assert.doesNotMatch(kpiBlock, /#ffd98a/i, '.receipt-kpi-value に #ffd98a が残っている')
})

test('Dashboard: --hp-warn / --hp-ok / --hp-bad は 4.5:1 以上、--hp-border は 3:1 以上（Dark / Light）', () => {
  const dashCss = stripComments(fs.readFileSync(DASHBOARD_CSS_PATH, 'utf8'))
  const dashDark = tokens(block(dashCss, '.hp-root {'))
  const dashLight = tokens(block(dashCss, "html[data-theme='light'] .hp-root,"))

  for (const [mode, t] of [
    ['Dashboard Dark', dashDark],
    ['Dashboard Light', dashLight],
  ]) {
    const bgs = [
      ['--hp-surface', unwrapVarFallback(t['--hp-surface'])],
      ['--hp-surface-2', unwrapVarFallback(t['--hp-surface-2'])],
    ]
    for (const fgName of ['--hp-warn', '--hp-ok', '--hp-bad', '--hp-primary']) {
      assert.match(t[fgName], /^var\(--color-/, `${mode} ${fgName} はホストトークン参照を使うこと`)
      const fg = unwrapVarFallback(t[fgName])
      for (const [bgName, bg] of bgs) {
        const ratio = contrast(fg, bg)
        assert.ok(ratio >= 4.5, `${mode} ${fgName}(${fg}) on ${bgName}(${bg}) = ${ratio.toFixed(2)}:1 < 4.5:1`)
      }
    }
    const border = unwrapVarFallback(t['--hp-border'])
    for (const [bgName, bg] of bgs) {
      const ratio = contrast(border, bg)
      assert.ok(ratio >= 3, `${mode} --hp-border(${border}) on ${bgName}(${bg}) = ${ratio.toFixed(2)}:1 < 3:1`)
    }
  }
})

test('Light ブロックは色トークンをすべて上書きしている（暗色フォールバック漏れ防止）', () => {
  // レイアウト・タイポグラフィ用（--nav-h / --safe-* / --fs-*）は色ではないので :root だけにある
  const NON_COLOR = new Set(['--nav-h', '--safe-b', '--safe-t', '--safe-l', '--safe-r'])
  const missing = Object.keys(dark).filter(
    (name) => !NON_COLOR.has(name) && !name.startsWith('--fs-') && !light[name],
  )
  assert.deepEqual(missing, [], `Light に無いトークン: ${missing.join(', ')}`)
})
