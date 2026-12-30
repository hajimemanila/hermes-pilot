/**
 * Coordinates per-mount prefetching of Autopilot review sheets (`GET /api/review/:id/data`).
 *
 * Tracks cached and in-flight item IDs in `Set`s per mount instance so `sheetById`
 * updates and 15-second `reviewWaiting` polls never discard in-flight responses or
 * issue duplicate requests.
 */
export function createSheetPrefetcher() {
  const cached = new Set()
  const inFlight = new Set()
  let mounted = true

  return {
    mount() {
      mounted = true
    },
    unmount() {
      mounted = false
    },
    isMounted() {
      return mounted
    },
    hasCached(id) {
      return cached.has(String(id))
    },
    hasInFlight(id) {
      return inFlight.has(String(id))
    },
    /**
     * Prefetch sheets for any non-annotation waiting items not yet cached or in-flight.
     *
     * @param {Array<{ id?: string | number, review?: { mode?: string } }>} waiting
     * @param {(id: string | number) => Promise<unknown>} fetchSheet
     * @param {(id: string | number, data: unknown) => void} onCommit
     * @param {() => boolean} [isMounted]
     * @returns {Promise<void>[]}
     */
    prefetch(waiting, fetchSheet, onCommit, isMounted = () => mounted) {
      if (!Array.isArray(waiting)) return []
      const launched = []
      for (const item of waiting) {
        if (!item || item.id == null) continue
        if (item.review?.mode === 'annotation') continue
        const id = item.id
        const key = String(id)
        if (cached.has(key) || inFlight.has(key)) continue
        inFlight.add(key)

        let req
        try {
          req = Promise.resolve(fetchSheet(id))
        } catch (err) {
          req = Promise.reject(err)
        }

        const task = req
          .then(
            (res) => {
              if (!isMounted()) return
              cached.add(key)
              onCommit(id, res)
            },
            () => {
              if (!isMounted()) return
              cached.add(key)
              onCommit(id, null)
            },
          )
          .finally(() => {
            inFlight.delete(key)
          })
        launched.push(task)
      }
      return launched
    },
  }
}
