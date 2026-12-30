/**
 * Shared bounded-concurrency async pool for bulk bridge mutations.
 *
 * Keeps external CLI subprocess counts and SQLite write-lock contention bounded
 * while starting work in input order, preserving output index order, and
 * isolating per-item errors (Promise.allSettled-style results).
 */

export const DEFAULT_CONCURRENCY = 4

/**
 * Map `items` through `worker` with at most `concurrency` in-flight calls.
 *
 * - Starts work strictly in input order (`0, 1, ...`).
 * - Preserves output array indices matching input indices.
 * - Isolates per-item errors so one failure never aborts sibling items.
 *
 * @template T, R
 * @param {Iterable<T>} items Input items
 * @param {(item: T, index: number) => Promise<R>|R} worker Async mapper
 * @param {{concurrency?: number}} [options] Pool options
 * @returns {Promise<Array<{status: 'fulfilled', value: R} | {status: 'rejected', reason: unknown}>>} Settled results in input order
 */
export async function mapWithConcurrency(items, worker, { concurrency = DEFAULT_CONCURRENCY } = {}) {
  const list = Array.isArray(items) ? items : Array.from(items ?? [])
  if (list.length === 0) return []

  const raw = Number(concurrency)
  const cap = Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : DEFAULT_CONCURRENCY
  const limit = Math.min(list.length, cap)

  const results = new Array(list.length)
  let nextIndex = 0

  async function runWorker() {
    while (true) {
      const index = nextIndex
      if (index >= list.length) return
      nextIndex += 1
      try {
        const value = await worker(list[index], index)
        results[index] = { status: 'fulfilled', value }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()))
  return results
}
