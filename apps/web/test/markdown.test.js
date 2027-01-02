/**
 * 軽量・安全 Markdown レンダラの検証（SPEC V3-3 / §3.3 ③）。
 *
 * 見るポイント:
 *  - 全構文（見出し / 太字 / インラインコード / リスト / 引用 / リンク / コードブロック）が崩れない
 *  - 危険スキーム（javascript: / data: / vbscript:）は `<a>` にならない
 *  - コードブロック・インラインコードの中の Markdown 記号は二重変換されない
 *  - HTML 文字列を組み立てない（`<script>` がタグにならずテキストのまま）
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SAFE_SCHEMES,
  createIncrementalMarkdown,
  parseBlocks,
  parseInline,
  renderInline,
  renderMarkdown,
  splitStableMarkdownPrefix,
  sanitizeUrl,
} from '../src/lib/markdown.js'

/**
 * React 要素の木から、指定タグの props を集める。
 * @param {any} node React 要素
 * @param {string} tag タグ名
 * @param {Array<object>} [acc] 収集先
 * @returns {Array<object>} props の配列
 */
function findAll(node, tag, acc = []) {
  if (node == null || typeof node !== 'object') return acc
  if (Array.isArray(node)) {
    for (const n of node) findAll(n, tag, acc)
    return acc
  }
  if (node.type === tag) acc.push(node.props)
  findAll(node.props?.children, tag, acc)
  return acc
}

/**
 * 描画結果のテキストを連結する（タグは無視）。
 * @param {any} node React 要素
 * @returns {string} テキスト
 */
function textOf(node) {
  if (node == null || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node.props) return textOf(node.props.children)
  // findAll は props を返すので、props 形（children を直接持つ）も受ける
  return textOf(node.children)
}

test('sanitizeUrl は http/https/mailto だけ通す', () => {
  assert.deepEqual(SAFE_SCHEMES, ['http:', 'https:', 'mailto:'])
  assert.equal(sanitizeUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1')
  assert.equal(sanitizeUrl('http://example.com'), 'http://example.com')
  assert.equal(sanitizeUrl('HTTPS://Example.com/x'), 'HTTPS://Example.com/x')
  assert.equal(sanitizeUrl('mailto:me@example.com'), 'mailto:me@example.com')
})

test('sanitizeUrl は危険スキームと相対/プロトコル相対を拒否する', () => {
  for (const bad of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'java\nscript:alert(1)',
    'java\tscript:alert(1)',
    ' javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//evil.example.com/x',
    '/relative/path',
    '#anchor',
    '',
    null,
  ]) {
    assert.equal(sanitizeUrl(bad), null, `${JSON.stringify(bad)} は拒否されるべき`)
  }
})

test('parseInline は太字・インラインコード・リンクを順序どおりに解く', () => {
  const toks = parseInline('前 **太字** と `code` と [link](https://example.com) 後')
  assert.equal(toks[0].type, 'text')
  assert.equal(toks[0].value, '前 ')
  assert.equal(toks[1].type, 'strong')
  assert.deepEqual(toks[1].children, [{ type: 'text', value: '太字' }])
  assert.equal(toks[3].type, 'code')
  assert.equal(toks[3].value, 'code')
  assert.equal(toks[5].type, 'link')
  assert.equal(toks[5].href, 'https://example.com')
  assert.deepEqual(toks[5].children, [{ type: 'text', value: 'link' }])
})

test('インラインコード内の Markdown 記号は二重変換されない', () => {
  const toks = parseInline('`**not bold** [no](https://x)`')
  assert.equal(toks.length, 1)
  assert.equal(toks[0].type, 'code')
  assert.equal(toks[0].value, '**not bold** [no](https://x)')
})

test('太字の中のインラインコードは code として解ける', () => {
  const toks = parseInline('**run `npm test` now**')
  assert.equal(toks[0].type, 'strong')
  assert.equal(toks[0].children[0].type, 'text')
  assert.equal(toks[0].children[1].type, 'code')
  assert.equal(toks[0].children[1].value, 'npm test')
})

test('リンクはタイトル付きでも URL を取り出す', () => {
  const toks = parseInline('[d](https://example.com "タイトル")')
  assert.equal(toks[0].type, 'link')
  assert.equal(toks[0].href, 'https://example.com')
})

test('parseBlocks: 見出しは h1〜h3 に収まる', () => {
  const blocks = parseBlocks('# 一\n\n## 二\n\n### 三\n\n#### 四\n')
  assert.deepEqual(
    blocks.map((b) => [b.type, b.level]),
    [
      ['heading', 1],
      ['heading', 2],
      ['heading', 3],
      ['heading', 3],
    ],
  )
  assert.deepEqual(blocks[0].children, [{ type: 'text', value: '一' }])
})

test('parseBlocks: 段落は空行で切れ、行内改行は br になる', () => {
  const blocks = parseBlocks('1行目\n2行目\n\n別段落')
  assert.equal(blocks.length, 2)
  assert.deepEqual(
    blocks[0].children.map((c) => c.type),
    ['text', 'br', 'text'],
  )
  assert.equal(blocks[1].children[0].value, '別段落')
})

test('parseBlocks: 箇条書きと番号リストを分けて拾う', () => {
  const blocks = parseBlocks('- a\n- b\n\n1. one\n2. two')
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].type, 'list')
  assert.equal(blocks[0].ordered, false)
  assert.deepEqual(blocks[0].items.map((i) => i.children[0].value), ['a', 'b'])
  assert.equal(blocks[1].ordered, true)
  assert.deepEqual(blocks[1].items.map((i) => i.children[0].value), ['one', 'two'])
})

test('parseBlocks: 引用は複数行をまとめ、中の要素も解く', () => {
  const blocks = parseBlocks('> 引用1\n> 引用2')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'quote')
  assert.equal(blocks[0].blocks.length, 1)
  assert.equal(blocks[0].blocks[0].type, 'paragraph')
  assert.deepEqual(
    blocks[0].blocks[0].children.filter((c) => c.type === 'text').map((c) => c.value),
    ['引用1', '引用2'],
  )
})

test('parseBlocks: フェンスコードは言語と本文をそのまま保持する', () => {
  const raw = 'まえ\n```js\nconst a = "**x**"\n- not a list\n```\nあと'
  const blocks = parseBlocks(raw)
  assert.equal(blocks.length, 3)
  assert.equal(blocks[1].type, 'code')
  assert.equal(blocks[1].lang, 'js')
  assert.equal(blocks[1].value, 'const a = "**x**"\n- not a list')
})

test('parseBlocks: 閉じ忘れのフェンスも本文として返す（途中経過の描画）', () => {
  const blocks = parseBlocks('```sh\nnpm run verify')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'code')
  assert.equal(blocks[0].lang, 'sh')
  assert.equal(blocks[0].value, 'npm run verify')
})

test('renderMarkdown: 見出し・リスト・引用・コードブロックの DOM が出る', () => {
  const raw = [
    '# 見出し1',
    '',
    '**太字** と `code`',
    '',
    '- item',
    '',
    '> quote',
    '',
    '```js',
    'console.log(1)',
    '```',
  ].join('\n')
  const el = renderMarkdown(raw)
  assert.equal(el.props.className, 'md-body')
  assert.equal(findAll(el, 'h1').length, 1)
  assert.equal(findAll(el, 'ul').length, 1)
  assert.equal(findAll(el, 'blockquote').length, 1)
  assert.equal(findAll(el, 'strong').length, 1)
  assert.equal(findAll(el, 'code').some((p) => p.className === 'md-code'), true)
  assert.equal(findAll(el, 'div').filter((p) => p.className === 'code-block').length, 1)
})

test('renderMarkdown: 安全なリンクは target/rel 付きの <a> になる', () => {
  const el = renderMarkdown('[公式](https://example.com)')
  const anchors = findAll(el, 'a')
  assert.equal(anchors.length, 1)
  assert.equal(anchors[0].href, 'https://example.com')
  assert.equal(anchors[0].target, '_blank')
  assert.equal(anchors[0].rel, 'noopener noreferrer')
  assert.equal(anchors[0].className, 'md-link')
})

test('renderMarkdown: javascript: / data: は <a> にならず平文で残る', () => {
  for (const href of ['javascript:alert(1)', 'data:text/html,<script>x</script>', 'vbscript:msgbox(1)']) {
    const el = renderMarkdown(`[危険](${href})`)
    assert.equal(findAll(el, 'a').length, 0, `${href} が <a> になっている`)
    const text = textOf(el)
    assert.match(text, /危険/)
    // 何が書かれていたかを隠さない（生 URL を平文で見せる）
    assert.ok(text.includes(href), `${href} が平文に残っていない: ${text}`)
  }
})

test('renderMarkdown: コードブロック内の Markdown 記号は変換されない', () => {
  const el = renderMarkdown('```md\n# not heading\n**not bold**\n- not list\n```')
  assert.equal(findAll(el, 'h1').length, 0)
  assert.equal(findAll(el, 'strong').length, 0)
  assert.equal(findAll(el, 'ul').length, 0)
  const pre = findAll(el, 'pre')[0]
  assert.equal(textOf(pre), '# not heading\n**not bold**\n- not list')
})

test('renderMarkdown: HTML は文字列として組み立てられない（<script> がタグにならない）', () => {
  const el = renderMarkdown('<script>alert(1)</script><img src=x onerror=alert(1)>')
  assert.equal(findAll(el, 'script').length, 0)
  assert.equal(findAll(el, 'img').length, 0)
  assert.match(textOf(el), /<script>alert\(1\)<\/script>/)
})

test('renderMarkdown: コードのコピーボタンが渡した値を返す', () => {
  let copied = null
  const el = renderMarkdown('```py\nprint(1)\n```', { onCopyCode: (v) => (copied = v), copyLabel: 'Copy' })
  const buttons = findAll(el, 'button')
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0].className, 'code-copy')
  assert.equal(textOf(buttons[0]), 'Copy')
  let stopped = false
  buttons[0].onClick({ stopPropagation: () => (stopped = true) })
  assert.equal(stopped, true)
  assert.equal(copied, 'print(1)')
})

test('renderMarkdown: コピー処理が無ければボタンを出さない', () => {
  const el = renderMarkdown('```\nx\n```')
  assert.equal(findAll(el, 'button').length, 0)
})

test('renderInline はインラインコードを md-code にする', () => {
  const nodes = renderInline(parseInline('a `b` c'))
  assert.equal(nodes[1].props.className, 'md-code')
  assert.equal(textOf(nodes[1]), 'b')
})

test('parseBlocks: テーブルを 1 ブロックにまとめ、セルを分解する', () => {
  const blocks = parseBlocks('| 論点 | 決定 |\n| --- | :---: |\n| D29 | 1 行表示 |\n| D30 | 3 箇所 |\n')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'table')
  assert.equal(blocks[0].head.length, 2)
  assert.deepEqual(blocks[0].aligns, [null, 'center'])
  assert.equal(blocks[0].rows.length, 2)
  assert.equal(textOf({ type: 'span', props: { children: renderInline(blocks[0].rows[1][0]) } }), 'D30')
})

test('parseBlocks: 区切り行が無い `|` 行は段落のまま（表にしない）', () => {
  const blocks = parseBlocks('| a | b |\n| c | d |\n')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'paragraph')
})

test('parseBlocks: テーブルの列数はヘッダーに揃える（崩れない）', () => {
  const blocks = parseBlocks('| a | b |\n| --- | --- |\n| 1 |\n| 1 | 2 | 3 |\n')
  assert.equal(blocks[0].rows.length, 2)
  assert.equal(blocks[0].rows[0].length, 2)
  assert.equal(textOf({ type: 'span', props: { children: renderInline(blocks[0].rows[0][1]) } }), '')
})

test('renderMarkdown: テーブルは md-table-wrap 内の table で描画し、HTML は組まない', () => {
  const el = renderMarkdown('| a | b |\n| --- | --- |\n| <script>x</script> | **2** |\n')
  const wraps = findAll(el, 'div').filter((p) => p.className === 'md-table-wrap')
  assert.equal(wraps.length, 1)
  assert.equal(findAll(el, 'table').length, 1)
  assert.equal(findAll(el, 'th').length, 2)
  assert.equal(findAll(el, 'td').length, 2)
  assert.equal(findAll(el, 'script').length, 0)
  assert.match(textOf(el), /<script>x<\/script>/)
  assert.equal(findAll(el, 'strong').length, 1)
})

test('renderMarkdown: フェンスコード内の `|` はテーブルにしない', () => {
  const el = renderMarkdown('```\n| a | b |\n| --- | --- |\n```\n')
  assert.equal(findAll(el, 'table').length, 0)
  assert.match(textOf(el), /\| a \| b \|/)
})

/**
 * Serializes a React element tree into a deterministic comparable structure
 * (preserving type, key, non-function props, and children recursively).
 */
function serializeElement(node) {
  if (node == null || typeof node === 'boolean') return node
  if (typeof node === 'string' || typeof node === 'number') return node
  if (Array.isArray(node)) return node.map(serializeElement)
  const props = {}
  for (const [k, v] of Object.entries(node.props ?? {})) {
    if (k === 'children') props.children = serializeElement(v)
    else if (typeof v === 'function') props[k] = '[Function]'
    else props[k] = v
  }
  return { type: node.type, key: node.key ?? null, props }
}

test('splitStableMarkdownPrefix: only splits at completed top-level blank lines outside open fences', () => {
  assert.deepEqual(splitStableMarkdownPrefix('hello\n   '), { prefix: '', tail: 'hello\n   ' })
  assert.deepEqual(splitStableMarkdownPrefix('hello\n   \n'), { prefix: 'hello\n   \n', tail: '' })
  assert.deepEqual(splitStableMarkdownPrefix('```js\nconst a = 1\n\nconst b = 2\n'), {
    prefix: '',
    tail: '```js\nconst a = 1\n\nconst b = 2\n',
  })
  assert.deepEqual(splitStableMarkdownPrefix('```js\nconst a = 1\n\n```\n\nafter'), {
    prefix: '```js\nconst a = 1\n\n```\n\n',
    tail: 'after',
  })
})

test('createIncrementalMarkdown: produces exact same AST and React tree as full parseBlocks/renderMarkdown across all constructs', () => {
  const sample = [
    '# Heading 1',
    '',
    'Paragraph with **bold**, `code`, [safe](https://example.com), and [bad](javascript:alert(1)).',
    'Second line in paragraph.',
    '',
    '```js',
    'function demo() {',
    '',
    '  return "# not a heading"',
    '}',
    '```',
    '',
    '~~~py',
    'print("tilde fence")',
    '',
    'print("still inside")',
    '~~~',
    '',
    '| Col A | Col B | Col C |',
    '| :--- | :---: | ---: |',
    '| **v1** | `v2` | [link](https://example.com/a) |',
    '| x | y | z |',
    '',
    '> Quote line 1',
    '> Quote line 2 with **strong**',
    '',
    '- bullet 1',
    '- bullet 2',
    '',
    '1. first',
    '2. second',
    '',
    '```sh',
    'echo "unclosed fence stays active"',
  ].join('\n')

  const copyFn = () => {}
  const incParse = createIncrementalMarkdown()
  const incRender = createIncrementalMarkdown()

  // Stream in small irregular chunks to exercise mid-line, mid-fence, mid-table, and blank-line splits
  const step = 7
  for (let pos = step; pos <= sample.length + step; pos += step) {
    const partial = sample.slice(0, pos)
    assert.deepEqual(incParse.parse(partial), parseBlocks(partial), `AST mismatch at len=${partial.length}`)
    assert.deepEqual(
      serializeElement(incRender.render(partial, { onCopyCode: copyFn, copyLabel: 'Copy' })),
      serializeElement(renderMarkdown(partial, { onCopyCode: copyFn, copyLabel: 'Copy' })),
      `React element tree mismatch at len=${partial.length}`,
    )
  }
})

test('createIncrementalMarkdown: caches committed leading block elements and handles resets and option changes', () => {
  const inc = createIncrementalMarkdown()
  const onCopy1 = () => {}
  const onCopy2 = () => {}

  const el1 = inc.render('# Title\n\n```js\nconst x = 1\n```\n\nFirst para', { onCopyCode: onCopy1, copyLabel: 'Copy' })
  assert.equal(inc.stats().committedBlockCount, 2)
  const cachedHeading = el1.props.children[0]
  const cachedCode = el1.props.children[1]

  const el2 = inc.render('# Title\n\n```js\nconst x = 1\n```\n\nFirst para extended', {
    onCopyCode: onCopy1,
    copyLabel: 'Copy',
  })
  // Completed leading blocks must be reused by reference (no re-parse or re-render)
  assert.equal(el2.props.children[0], cachedHeading)
  assert.equal(el2.props.children[1], cachedCode)

  // Option change re-renders cached blocks with updated handler/label without losing equivalence
  const el3 = inc.render('# Title\n\n```js\nconst x = 1\n```\n\nFirst para extended', {
    onCopyCode: onCopy2,
    copyLabel: 'コピー',
  })
  assert.deepEqual(
    serializeElement(el3),
    serializeElement(renderMarkdown('# Title\n\n```js\nconst x = 1\n```\n\nFirst para extended', {
      onCopyCode: onCopy2,
      copyLabel: 'コピー',
    })),
  )

  // Non-monotonic text replacement resets cleanly
  const el4 = inc.render('## Replaced\n\nFresh body', { onCopyCode: onCopy2, copyLabel: 'コピー' })
  assert.deepEqual(
    serializeElement(el4),
    serializeElement(renderMarkdown('## Replaced\n\nFresh body', { onCopyCode: onCopy2, copyLabel: 'コピー' })),
  )
})

test('renderMarkdown: code block <pre> and .md-table-wrap expose tabIndex=0, role="region", and localized aria-label', () => {
  const sample = [
    '```js',
    'const x = 1',
    '```',
    '',
    '```',
    'plain block',
    '```',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| 1 | 2 |',
  ].join('\n')

  const enEl = renderMarkdown(sample, {
    codeLabel: 'Code block',
    codeLangLabel: '{lang} code block',
    tableLabel: 'Table',
  })
  const enPres = findAll(enEl, 'pre')
  assert.equal(enPres.length, 2)
  assert.equal(enPres[0].tabIndex, 0)
  assert.equal(enPres[0].role, 'region')
  assert.equal(enPres[0]['aria-label'], 'js code block')
  assert.equal(enPres[1].tabIndex, 0)
  assert.equal(enPres[1].role, 'region')
  assert.equal(enPres[1]['aria-label'], 'Code block')

  const enTables = findAll(enEl, 'div').filter((p) => p.className === 'md-table-wrap')
  assert.equal(enTables.length, 1)
  assert.equal(enTables[0].tabIndex, 0)
  assert.equal(enTables[0].role, 'region')
  assert.equal(enTables[0]['aria-label'], 'Table')

  const jaEl = renderMarkdown(sample, {
    codeLabel: 'コードブロック',
    codeLangLabel: '{lang} のコードブロック',
    tableLabel: '表',
  })
  const jaPres = findAll(jaEl, 'pre')
  assert.equal(jaPres[0]['aria-label'], 'js のコードブロック')
  assert.equal(jaPres[1]['aria-label'], 'コードブロック')
  const jaTables = findAll(jaEl, 'div').filter((p) => p.className === 'md-table-wrap')
  assert.equal(jaTables[0]['aria-label'], '表')
})

test('createIncrementalMarkdown: invalidates cached blocks when code/table region label options change', () => {
  const inc = createIncrementalMarkdown()
  const raw = '```py\nprint(1)\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\ntail'

  const enEl = inc.render(raw, {
    codeLabel: 'Code block',
    codeLangLabel: '{lang} code block',
    tableLabel: 'Table',
  })
  const cachedCode = enEl.props.children[0]
  const cachedTable = enEl.props.children[1]

  // Same label options preserve reference identity of committed blocks
  const enEl2 = inc.render(`${raw} more`, {
    codeLabel: 'Code block',
    codeLangLabel: '{lang} code block',
    tableLabel: 'Table',
  })
  assert.equal(enEl2.props.children[0], cachedCode)
  assert.equal(enEl2.props.children[1], cachedTable)

  // Changing region labels invalidates cache and matches full renderMarkdown
  const jaOpts = {
    codeLabel: 'コードブロック',
    codeLangLabel: '{lang} のコードブロック',
    tableLabel: '表',
  }
  const jaEl = inc.render(`${raw} more`, jaOpts)
  assert.notEqual(jaEl.props.children[0], cachedCode)
  assert.notEqual(jaEl.props.children[1], cachedTable)
  assert.deepEqual(
    serializeElement(jaEl),
    serializeElement(renderMarkdown(`${raw} more`, jaOpts)),
  )
  assert.equal(findAll(jaEl, 'pre')[0]['aria-label'], 'py のコードブロック')
  assert.equal(findAll(jaEl, 'div').filter((p) => p.className === 'md-table-wrap')[0]['aria-label'], '表')
})
