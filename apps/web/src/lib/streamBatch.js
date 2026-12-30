/**
 * Frame-batched streaming delta ingestion helper (pure JS, zero JSX).
 *
 * Buffers high-frequency `message.delta` and `thinking.delta` WebSocket chunks
 * and flushes them at most once per animation frame (`requestAnimationFrame`).
 * Calling `flush()` synchronously drains buffered chunks in deterministic order
 * before lifecycle boundaries (`message.start`, `message.complete`, session
 * switch, unmount).
 */

let clientBlockSeq = 0

/**
 * Generates a unique, monotonic client-side block identifier so live streaming
 * assistant bubbles keep a stable React key across deltas and completion.
 * @returns {string}
 */
export function nextClientBlockId() {
  clientBlockSeq += 1
  return `live-${clientBlockSeq}`
}

/**
 * Creates a frame-batched delta buffer.
 * @param {object} opts
 * @param {(chunk: string) => void} opts.onFlushMessage Called with concatenated message.delta text
 * @param {(chunk: string) => void} opts.onFlushThinking Called with concatenated thinking.delta text
 * @param {(cb: () => void) => any} [opts.requestFrame] Custom frame scheduler (defaults to requestAnimationFrame)
 * @param {(id: any) => void} [opts.cancelFrame] Custom frame canceller (defaults to cancelAnimationFrame)
 */
export function createDeltaBatcher({
  onFlushMessage,
  onFlushThinking,
  requestFrame,
  cancelFrame,
}) {
  let pendingMessage = ''
  let pendingThinking = ''
  let frameId = null

  const schedule = (cb) => {
    if (typeof requestFrame === 'function') return requestFrame(cb)
    if (typeof globalThis.requestAnimationFrame === 'function') {
      return globalThis.requestAnimationFrame(cb)
    }
    return setTimeout(cb, 16)
  }

  const cancel = (id) => {
    if (typeof cancelFrame === 'function') {
      cancelFrame(id)
      return
    }
    if (typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(id)
      return
    }
    clearTimeout(id)
  }

  const flush = () => {
    if (frameId != null) {
      cancel(frameId)
      frameId = null
    }
    const thinkingChunk = pendingThinking
    const messageChunk = pendingMessage
    pendingThinking = ''
    pendingMessage = ''
    if (thinkingChunk) onFlushThinking?.(thinkingChunk)
    if (messageChunk) onFlushMessage?.(messageChunk)
  }

  const ensureScheduled = () => {
    if (frameId != null) return
    frameId = schedule(() => {
      frameId = null
      flush()
    })
  }

  const pushMessageDelta = (chunk) => {
    if (!chunk) return
    pendingMessage += chunk
    ensureScheduled()
  }

  const pushThinkingDelta = (chunk) => {
    if (!chunk) return
    pendingThinking += chunk
    ensureScheduled()
  }

  const hasPending = () => Boolean(pendingMessage || pendingThinking || frameId != null)

  return {
    pushMessageDelta,
    pushThinkingDelta,
    flush,
    hasPending,
  }
}
