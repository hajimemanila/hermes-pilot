/**
 * Canvas dimension caching, buffer sync, pointer rect lookup, and rAF coalescing
 * helpers for AnnotationEditor.
 *
 * Pure JS helpers (no React dependency) so they can be unit-tested directly
 * under `node --test` while keeping AnnotationEditor free of layout thrashing
 * and per-pointermove backing-buffer reallocation.
 */

/**
 * Compute the `contain`-fitted CSS box and devicePixelRatio for the canvas.
 *
 * @param {{ naturalWidth?: number, naturalHeight?: number } | null} img
 * @param {{ clientWidth?: number, clientHeight?: number } | null} parent
 * @param {number} [dpr=1]
 * @returns {{ w: number, h: number, ratio: number, dpr: number } | null}
 */
export function computeCanvasMetrics(img, parent, dpr = 1) {
  if (!img || !parent || !img.naturalWidth || !img.naturalHeight) return null
  const availW = parent.clientWidth || 0
  const availH = parent.clientHeight || 0
  if (availW <= 0 || availH <= 0) return null
  const ratio = Math.min(availW / img.naturalWidth, availH / img.naturalHeight)
  return {
    w: Math.round(img.naturalWidth * ratio),
    h: Math.round(img.naturalHeight * ratio),
    ratio,
    dpr: dpr || 1,
  }
}

/**
 * Sync canvas CSS dimensions and backing pixel buffer only when they change.
 * Avoids unconditional `canvas.width` / `canvas.height` writes that reallocate
 * the backing bitmap and reset the 2D context on every redraw.
 *
 * @param {{ width: number, height: number, style: { width: string, height: string } }} canvas
 * @param {{ w: number, h: number }} metrics
 * @param {number} [dpr=1]
 * @returns {{ resized: boolean, pixelW: number, pixelH: number, dpr: number }}
 */
export function syncCanvasBuffer(canvas, metrics, dpr = 1) {
  const safeDpr = dpr || 1
  const cssW = `${metrics.w}px`
  const cssH = `${metrics.h}px`
  const pixelW = Math.round(metrics.w * safeDpr)
  const pixelH = Math.round(metrics.h * safeDpr)
  let resized = false

  if (canvas.style.width !== cssW) {
    canvas.style.width = cssW
    resized = true
  }
  if (canvas.style.height !== cssH) {
    canvas.style.height = cssH
    resized = true
  }
  if (canvas.width !== pixelW) {
    canvas.width = pixelW
    resized = true
  }
  if (canvas.height !== pixelH) {
    canvas.height = pixelH
    resized = true
  }

  return { resized, pixelW, pixelH, dpr: safeDpr }
}

/**
 * Convert a pointer event into canvas-relative CSS px coordinates using the
 * cached bounding rect when available, falling back to `getBoundingClientRect()`.
 *
 * @param {{ clientX: number, clientY: number }} ev
 * @param {{ getBoundingClientRect: () => { left: number, top: number } }} canvas
 * @param {{ left: number, top: number } | null | undefined} cachedRect
 * @returns {[number, number]}
 */
export function readPointerPoint(ev, canvas, cachedRect) {
  const rect = cachedRect || canvas.getBoundingClientRect()
  return [ev.clientX - rect.left, ev.clientY - rect.top]
}

/**
 * Schedule a single coalesced animation frame tracked in `rafIdRef`.
 * Subsequent calls before the frame fires are ignored so rapid `pointermove`
 * events coalesce into one redraw per display frame.
 *
 * @param {{ current: number | null }} rafIdRef
 * @param {() => void} callback
 * @param {(cb: FrameRequestCallback) => number} [requestFrame]
 * @returns {boolean} true if a new frame was scheduled, false if already pending
 */
export function scheduleCoalescedFrame(rafIdRef, callback, requestFrame = requestAnimationFrame) {
  if (rafIdRef.current !== null) return false
  rafIdRef.current = requestFrame(() => {
    rafIdRef.current = null
    callback()
  })
  return true
}

/**
 * Cancel any pending animation frame tracked in `rafIdRef`.
 *
 * @param {{ current: number | null }} rafIdRef
 * @param {(id: number) => void} [cancelFrame]
 * @returns {boolean} true if a pending frame was cancelled
 */
export function cancelCoalescedFrame(rafIdRef, cancelFrame = cancelAnimationFrame) {
  if (rafIdRef.current === null) return false
  const id = rafIdRef.current
  rafIdRef.current = null
  cancelFrame(id)
  return true
}
