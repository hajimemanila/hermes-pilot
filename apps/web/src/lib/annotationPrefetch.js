/**
 * Client-side TTL cache and in-flight deduplication for NewAnnotationSheet prefetching
 * (`/api/review/library?limit=36` and `/api/review/targets`).
 */

export const ANNOTATION_CACHE_TTL_MS = 60_000
export const ANNOTATION_LIBRARY_ENDPOINT = '/api/review/library?limit=36'
export const ANNOTATION_TARGETS_ENDPOINT = '/api/review/targets'

/**
 * Create a TTL-backed prefetcher for annotation library and target repositories.
 *
 * @param {{
 *   apiFn: (path: string, opts?: object) => Promise<any>,
 *   now?: () => number,
 *   ttlMs?: number,
 * }} options
 */
export function createAnnotationPrefetcher({
  apiFn,
  now = () => Date.now(),
  ttlMs = ANNOTATION_CACHE_TTL_MS,
}) {
  let cachedLibrary = null
  let cachedTargets = null
  let fetchedAt = null
  let inFlight = null
  let generation = 0

  function isFresh() {
    return (
      fetchedAt !== null &&
      cachedLibrary !== null &&
      cachedTargets !== null &&
      Number(now()) - fetchedAt < ttlMs
    )
  }

  function getSnapshot() {
    return {
      library: cachedLibrary,
      targets: cachedTargets,
      fetchedAt,
    }
  }

  function invalidate() {
    fetchedAt = null
    inFlight = null
    generation += 1
  }

  function prefetch() {
    if (inFlight) return inFlight
    if (isFresh()) {
      return Promise.resolve({
        library: cachedLibrary,
        targets: cachedTargets,
        libraryError: null,
        targetsError: null,
      })
    }

    const runGeneration = generation
    const safeCall = (endpoint) => {
      try {
        return Promise.resolve(apiFn(endpoint))
      } catch (err) {
        return Promise.reject(err)
      }
    }
    const run = Promise.allSettled([
      safeCall(ANNOTATION_LIBRARY_ENDPOINT),
      safeCall(ANNOTATION_TARGETS_ENDPOINT),
    ])
      .then(([libRes, tgtRes]) => {
        let libraryError = null
        let targetsError = null

        if (libRes.status === 'fulfilled') {
          const list = libRes.value?.items || []
          if (runGeneration === generation) cachedLibrary = list
        } else {
          libraryError = libRes.reason
        }

        if (tgtRes.status === 'fulfilled') {
          const list = tgtRes.value?.targets || []
          if (runGeneration === generation) cachedTargets = list
        } else {
          targetsError = tgtRes.reason
        }

        if (!libraryError && !targetsError && runGeneration === generation) {
          fetchedAt = Number(now())
        }

        return {
          library: cachedLibrary,
          targets: cachedTargets,
          libraryError,
          targetsError,
        }
      })
      .finally(() => {
        if (inFlight === run) inFlight = null
      })

    inFlight = run
    return run
  }

  return {
    prefetch,
    invalidate,
    getSnapshot,
    isFresh,
  }
}
