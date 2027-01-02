import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyFileMention,
  applySlashCommand,
  buildSlashCommands,
  detectComposerTrigger,
  filterSlashCommands,
  rankFileSuggestions,
  scoreFilePath,
} from '../src/lib/composerAutocomplete.js'

test('detectComposerTrigger: 先頭または空白直後の @ トークンを検出する', () => {
  assert.deepEqual(detectComposerTrigger('@', 1), { kind: 'file', start: 0, end: 1, query: '' })
  assert.deepEqual(detectComposerTrigger('@comp', 5), { kind: 'file', start: 0, end: 5, query: 'comp' })
  assert.deepEqual(detectComposerTrigger('Check @src/app', 14), { kind: 'file', start: 6, end: 14, query: 'src/app' })
  assert.deepEqual(detectComposerTrigger('Line1\n@readme', 13), { kind: 'file', start: 6, end: 13, query: 'readme' })

  // 単語の途中（メールアドレス等）や空白の後ろ・カーソル移動後は検出しない
  assert.equal(detectComposerTrigger('user@example.com', 16), null)
  assert.equal(detectComposerTrigger('Check @src/app ', 15), null)
  assert.equal(detectComposerTrigger('Check @src/app', 3), null)
  // 範囲選択中は出さない
  assert.equal(detectComposerTrigger('@comp', 1, 5), null)
})

test('detectComposerTrigger: 先頭の / トークンだけをコマンドとして検出する', () => {
  assert.deepEqual(detectComposerTrigger('/', 1), { kind: 'command', start: 0, end: 1, query: '' })
  assert.deepEqual(detectComposerTrigger('/rev', 4), { kind: 'command', start: 0, end: 4, query: 'rev' })
  // 途中の / や空白後は対象外
  assert.equal(detectComposerTrigger('check /rev', 10), null)
  assert.equal(detectComposerTrigger('/rev extra', 10), null)
})

test('rankFileSuggestions: ファイル名一致を優先してあいまい検索順に並べる', () => {
  const files = [
    'README.md',
    'apps/web/src/features/chat/useChatComposer.js',
    'apps/web/src/features/chat/ChatComposer.jsx',
    'apps/web/src/lib/composerKey.js',
  ]
  assert.ok(scoreFilePath('apps/web/src/features/chat/ChatComposer.jsx', 'chatcomp') > 0)
  assert.equal(scoreFilePath('README.md', 'xyz'), -1)

  const ranked = rankFileSuggestions(files, 'chatcomp')
  assert.equal(ranked.length, 2)
  assert.equal(ranked[0].path, 'apps/web/src/features/chat/ChatComposer.jsx')
  assert.equal(ranked[0].name, 'ChatComposer.jsx')
  assert.equal(ranked[0].dir, 'apps/web/src/features/chat')
})

test('buildSlashCommands / filterSlashCommands: スニペットとコア操作を統合して絞り込む', () => {
  const snippets = [
    { id: 'spec-seed', label: '📝 Spec Seed', text: 'Seed prompt', action: 'seed', hot: true },
    { id: 'quick-review', label: '📋 Quick Review', text: 'Review prompt', hot: true },
    { id: 'c-1', label: 'My Check', text: 'Run checks', custom: true },
  ]
  const cmds = buildSlashCommands({ snippets, streaming: true, t: (k) => k })
  assert.ok(cmds.some((c) => c.command === '/spec-seed' && c.action === 'seed'))
  assert.ok(cmds.some((c) => c.command === '/quick-review' && c.kind === 'snippet'))
  assert.ok(cmds.some((c) => c.command === '/my-check' && c.kind === 'snippet'))
  assert.ok(cmds.some((c) => c.command === '/stop' && c.action === 'stop'))
  assert.ok(cmds.some((c) => c.command === '/new' && c.action === 'new'))

  const filtered = filterSlashCommands(cmds, 'rev')
  assert.equal(filtered[0].command, '/quick-review')

  const notStreaming = buildSlashCommands({ snippets, streaming: false, t: (k) => k })
  assert.equal(notStreaming.some((c) => c.command === '/stop'), false)
})

test('applyFileMention: アクティブな @ トークンをクリーンな相対パスへ置換する', () => {
  const trigger = detectComposerTrigger('Inspect @comp please', 13)
  assert.deepEqual(trigger, { kind: 'file', start: 8, end: 13, query: 'comp' })

  const out1 = applyFileMention('Inspect @comp please', trigger, 'apps/web/src/features/chat/ChatComposer.jsx')
  assert.equal(out1.nextText, 'Inspect apps/web/src/features/chat/ChatComposer.jsx please')
  assert.equal(out1.selectionStart, 'Inspect apps/web/src/features/chat/ChatComposer.jsx'.length)

  const triggerEnd = detectComposerTrigger('Edit @comp', 10)
  const out2 = applyFileMention('Edit @comp', triggerEnd, 'apps/web/src/App.jsx')
  assert.equal(out2.nextText, 'Edit apps/web/src/App.jsx ')
  assert.equal(out2.selectionStart, out2.nextText.length)
})

test('applySlashCommand: スニペット挿入（{{...}} 選択）とアクション実行を処理する', () => {
  const trigger = detectComposerTrigger('/cause', 6)
  const snippetCmd = {
    kind: 'snippet',
    text: 'Diagnose this.\nError: {{paste here}}',
  }
  const inserted = applySlashCommand('/cause', trigger, snippetCmd)
  assert.equal(inserted.action, null)
  assert.equal(inserted.nextText, 'Diagnose this.\nError: {{paste here}}')
  assert.equal(inserted.nextText.slice(inserted.selectionStart, inserted.selectionEnd), '{{paste here}}')

  const actionCmd = { kind: 'action', action: 'new' }
  const act = applySlashCommand('/new', detectComposerTrigger('/new', 4), actionCmd)
  assert.equal(act.action, 'new')
  assert.equal(act.nextText, '')
})
