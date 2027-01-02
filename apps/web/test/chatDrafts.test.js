/**
 * Unit tests for `apps/web/src/lib/chatDrafts.js`:
 * - Key derivation (`draftKeyFor`)
 * - Pure parsing, pruning, cap enforcement, and corrupt JSON handling
 * - Safe `Storage` read / write / clear with error tolerance
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { HM_STORAGE } from '../src/contracts/storage.js'
import {
  CHAT_DRAFTS_KEY,
  CHAT_DRAFTS_LIMIT,
  NEW_CHAT_DRAFT_KEY,
  clearChatDraft,
  draftKeyFor,
  getChatDraft,
  pruneChatDrafts,
  readChatDrafts,
  serializeChatDrafts,
  setChatDraft,
} from '../src/lib/chatDrafts.js'

function createMockStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null
    },
    setItem(k, v) {
      store.set(k, String(v))
    },
    removeItem(k) {
      store.delete(k)
    },
    _store: store,
  }
}

test('CHAT_DRAFTS_KEY matches HM_STORAGE.CHAT_DRAFTS and draftKeyFor falls back to __new__', () => {
  assert.equal(CHAT_DRAFTS_KEY, HM_STORAGE.CHAT_DRAFTS)
  assert.equal(NEW_CHAT_DRAFT_KEY, '__new__')
  assert.ok(CHAT_DRAFTS_LIMIT >= 20)

  assert.equal(draftKeyFor('stored-1', 'sid-1'), 'stored-1')
  assert.equal(draftKeyFor(null, 'sid-1'), 'sid-1')
  assert.equal(draftKeyFor('  ', '  sid-2  '), 'sid-2')
  assert.equal(draftKeyFor(null, null), '__new__')
  assert.equal(draftKeyFor('', ''), '__new__')
})

test('readChatDrafts handles valid JSON, objects, empty strings, arrays, and corrupt JSON', () => {
  assert.deepEqual(readChatDrafts(null), {})
  assert.deepEqual(readChatDrafts(undefined), {})
  assert.deepEqual(readChatDrafts(''), {})
  assert.deepEqual(readChatDrafts('{not-valid-json'), {})
  assert.deepEqual(readChatDrafts('[]'), {})
  assert.deepEqual(readChatDrafts('"hello"'), {})

  const valid = readChatDrafts(
    JSON.stringify({
      'sess-1': { text: '  keep exact spacing  ', at: 1000.9 },
      'sess-empty': { text: '   ', at: 2000 },
      'sess-bad-at': { text: 'hello', at: -5 },
      'sess-bad-text': { text: 123, at: 3000 },
      '': { text: 'no key', at: 4000 },
    }),
  )
  assert.deepEqual(valid, {
    'sess-1': { text: '  keep exact spacing  ', at: 1000 },
  })

  // Accepts plain objects directly
  assert.deepEqual(readChatDrafts({ a: { text: 'hi', at: 500 } }), {
    a: { text: 'hi', at: 500 },
  })
})

test('pruneChatDrafts caps stored entries and retains the most recently updated ones', () => {
  const map = {}
  for (let i = 1; i <= 60; i += 1) {
    map[`sess-${i}`] = { text: `draft ${i}`, at: i * 100 }
  }
  const pruned = pruneChatDrafts(map)
  const keys = Object.keys(pruned)
  assert.equal(keys.length, CHAT_DRAFTS_LIMIT)
  assert.equal('sess-1' in pruned, false, 'oldest draft should be evicted')
  assert.equal(`sess-${60 - CHAT_DRAFTS_LIMIT}` in pruned, false)
  assert.equal(pruned['sess-60'].text, 'draft 60')

  const small = pruneChatDrafts(map, 3)
  assert.deepEqual(Object.keys(small), ['sess-58', 'sess-59', 'sess-60'])

  const serialized = serializeChatDrafts(small)
  assert.deepEqual(readChatDrafts(serialized), small)
})

test('getChatDraft, setChatDraft, and clearChatDraft persist per session and drop empty drafts', () => {
  const storage = createMockStorage()

  assert.equal(getChatDraft(storage, 'sess-1'), '')
  assert.equal(setChatDraft(storage, 'sess-1', 'first draft\nline 2', 1000), true)
  assert.equal(setChatDraft(storage, '__new__', 'new chat draft', 2000), true)

  assert.equal(getChatDraft(storage, 'sess-1'), 'first draft\nline 2')
  assert.equal(getChatDraft(storage, '__new__'), 'new chat draft')
  assert.equal(getChatDraft(storage, 'sess-other'), '')

  // Clearing with whitespace-only drops the entry
  assert.equal(setChatDraft(storage, 'sess-1', '   ', 3000), true)
  assert.equal(getChatDraft(storage, 'sess-1'), '')
  assert.equal(getChatDraft(storage, '__new__'), 'new chat draft')

  // Clearing the last remaining draft removes the storage key completely
  assert.equal(clearChatDraft(storage, '__new__'), true)
  assert.equal(storage.getItem(CHAT_DRAFTS_KEY), null)
})

test('storage helpers ignore corrupt values and never throw on quota or security errors', () => {
  const corruptStorage = createMockStorage({ [CHAT_DRAFTS_KEY]: '{broken' })
  assert.equal(getChatDraft(corruptStorage, 'sess-1'), '')
  assert.equal(setChatDraft(corruptStorage, 'sess-1', 'recovered', 5000), true)
  assert.equal(getChatDraft(corruptStorage, 'sess-1'), 'recovered')

  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError')
    },
    setItem() {
      throw new Error('QuotaExceededError')
    },
    removeItem() {
      throw new Error('SecurityError')
    },
  }
  assert.equal(getChatDraft(throwingStorage, 'sess-1'), '')
  assert.equal(setChatDraft(throwingStorage, 'sess-1', 'hello', 6000), false)
  assert.equal(clearChatDraft(throwingStorage, 'sess-1'), false)
  assert.equal(getChatDraft(null, 'sess-1'), '')
  assert.equal(setChatDraft(null, 'sess-1', 'hello', 6000), false)
})
