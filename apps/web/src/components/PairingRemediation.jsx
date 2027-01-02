import React from 'react'

/**
 * Actionable remediation guidance shown in the pairing sheet when the bridge
 * has no verified remote pairing target (loopback-only bind or inactive
 * `tailscale serve`).
 */
export function PairingRemediation({ pairing, t, onCopy }) {
  const port = Number(pairing?.port) || 4097
  const reason = pairing?.reason || null
  const isLoopback = Boolean(pairing?.loopback) || reason === 'loopback_only'
  const isTailscaleUnverified = reason === 'tailscale_serve_inactive'
  const isMismatch = reason === 'bind_host_mismatch'

  const lanStartCmd = 'hermes-pilot start --lan'
  const lanServiceCmd = 'hermes-pilot service install --lan'
  const tsServeCmd = `tailscale serve --bg http://127.0.0.1:${port}`

  if (!isLoopback && !isTailscaleUnverified && !isMismatch) {
    return <div className="empty">{t('settings.pairingEmpty')}</div>
  }

  return (
    <div className="empty" role="status" style={{ textAlign: 'left', lineHeight: 1.6 }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('settings.pairingUnreachableTitle')}</div>
      {isTailscaleUnverified ? (
        <div className="row-sub" style={{ marginBottom: 8 }}>
          {t('settings.pairingTailscaleHint', { port, dns: pairing?.dnsName || '' })}
        </div>
      ) : null}
      {isLoopback ? (
        <div className="row-sub" style={{ marginBottom: 8 }}>
          {t('settings.pairingLoopbackHint', { host: pairing?.bindHost || '127.0.0.1' })}
        </div>
      ) : null}
      {isMismatch ? (
        <div className="row-sub" style={{ marginBottom: 8 }}>
          {t('settings.pairingMismatchHint', { host: pairing?.bindHost || '', lanIp: pairing?.lanIp || '' })}
        </div>
      ) : null}

      {isTailscaleUnverified ? (
        <div style={{ marginTop: 8 }}>
          <div className="row-sub">{t('settings.pairingRemediationTailscale')}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
            <code className="mono" style={{ flex: 1, overflowWrap: 'anywhere' }}>{tsServeCmd}</code>
            {onCopy ? (
              <button type="button" className="link" onClick={() => onCopy(tsServeCmd)}>
                {t('settings.pairingCopy')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {isLoopback || isMismatch ? (
        <div style={{ marginTop: 8 }}>
          <div className="row-sub">{t('settings.pairingRemediationLan')}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
            <code className="mono" style={{ flex: 1, overflowWrap: 'anywhere' }}>{lanStartCmd}</code>
            {onCopy ? (
              <button type="button" className="link" onClick={() => onCopy(lanStartCmd)}>
                {t('settings.pairingCopy')}
              </button>
            ) : null}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
            <code className="mono" style={{ flex: 1, overflowWrap: 'anywhere' }}>{lanServiceCmd}</code>
            {onCopy ? (
              <button type="button" className="link" onClick={() => onCopy(lanServiceCmd)}>
                {t('settings.pairingCopy')}
              </button>
            ) : null}
          </div>
          {!isTailscaleUnverified ? (
            <div style={{ marginTop: 8 }}>
              <div className="row-sub">{t('settings.pairingRemediationTailscale')}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                <code className="mono" style={{ flex: 1, overflowWrap: 'anywhere' }}>{tsServeCmd}</code>
                {onCopy ? (
                  <button type="button" className="link" onClick={() => onCopy(tsServeCmd)}>
                    {t('settings.pairingCopy')}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
