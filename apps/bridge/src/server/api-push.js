/**
 * Bridge HTTP API handlers for `/api/push/*`.
 *
 * Authentication (HttpOnly session cookie + `X-Client: mobile` on writes) is
 * enforced upstream in `server.js` before `handlePush` is called.
 */

export function createPushApi(ctx) {
  const {
    cfg,
    auth,
    pushService,
    sendJson,
    sendError,
    readJson,
    langOf,
    writeAllowed,
  } = ctx

  async function handlePush(req, res, url, seg) {
    const [, , b] = seg

    if (b === 'config' && req.method === 'GET') {
      return sendJson(res, 200, pushService.getConfig())
    }

    if (b === 'subscribe' && req.method === 'POST') {
      if (!writeAllowed(cfg.rate.maxWrites, cfg.rate.windowMs)) return sendError(res, 429, 'RATE_LIMITED')
      const body = await readJson(req, 16 * 1024)
      const sub = body?.subscription ?? body
      const result = pushService.subscribe(sub, {
        lang: body?.lang ?? langOf(req, url),
        label: body?.label ?? '',
        preferences: body?.preferences,
      })
      auth.audit({ kind: 'push.subscribe', ok: true, id: result.id })
      return sendJson(res, 200, result)
    }

    if (b === 'unsubscribe' && req.method === 'POST') {
      if (!writeAllowed(cfg.rate.maxWrites, cfg.rate.windowMs)) return sendError(res, 429, 'RATE_LIMITED')
      const body = await readJson(req, 8 * 1024)
      const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : ''
      const result = pushService.unsubscribe(endpoint)
      auth.audit({ kind: 'push.unsubscribe', ok: true, removed: result.removed })
      return sendJson(res, 200, result)
    }

    if (b === 'preferences' && req.method === 'PUT') {
      if (!writeAllowed(cfg.rate.maxWrites, cfg.rate.windowMs)) return sendError(res, 429, 'RATE_LIMITED')
      const body = await readJson(req, 8 * 1024)
      const result = pushService.updatePreferences(body)
      auth.audit({ kind: 'push.preferences', ok: true, enabled: result.preferences.enabled })
      return sendJson(res, 200, result)
    }

    if (b === 'test' && req.method === 'POST') {
      if (!writeAllowed(cfg.rate.maxWrites, cfg.rate.windowMs)) return sendError(res, 429, 'RATE_LIMITED')
      const body = await readJson(req, 8 * 1024)
      const result = await pushService.sendTest({
        endpoint: typeof body?.endpoint === 'string' ? body.endpoint : null,
        lang: body?.lang ?? langOf(req, url),
      })
      auth.audit({ kind: 'push.test', ok: true, sent: result.sent, failed: result.failed, pruned: result.pruned })
      return sendJson(res, 200, result)
    }

    return sendError(res, 404, 'UNKNOWN_ENDPOINT')
  }

  return { handlePush }
}
