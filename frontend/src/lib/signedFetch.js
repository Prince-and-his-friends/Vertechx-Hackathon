// Owner: Bhavaneeth. GET /api/challenge -> sign (CONTRACT §5.1) -> fetch with X-Ghost-* headers.
import { signRequest } from './webcrypto.js'

export async function signedFetch(method, path, bodyObj = null, { id, seed } = {}) {
  if (!id || !seed) throw new Error('signedFetch requires { id, seed }')
  const upperMethod = String(method).toUpperCase()

  const chRes = await fetch('/api/challenge', { cache: 'no-store' })
  if (!chRes.ok) {
    let msg = `Challenge request failed (${chRes.status})`
    try {
      const data = await chRes.json()
      if (data?.detail?.message) msg = data.detail.message
    } catch {
      // ignore non-JSON challenge error body
    }
    throw new Error(msg)
  }
  const { nonce } = await chRes.json()
  if (!nonce) throw new Error('Challenge response missing nonce')

  const headers = new Headers()
  let bodyToSend
  let bodyToSign = null

  if (bodyObj !== null && bodyObj !== undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    if (typeof bodyObj === 'string' || bodyObj instanceof Uint8Array) {
      bodyToSend = bodyObj
      bodyToSign = bodyObj
    } else {
      bodyToSend = JSON.stringify(bodyObj)
      bodyToSign = bodyToSend
      headers.set('Content-Type', 'application/json')
    }
  }

  const sig = await signRequest({
    seed,
    method: upperMethod,
    path,
    nonce,
    body: bodyToSign,
  })

  headers.set('X-Ghost-Id', id)
  headers.set('X-Ghost-Nonce', nonce)
  headers.set('X-Ghost-Sig', sig)

  return fetch(path, {
    method: upperMethod,
    headers,
    body: bodyToSend,
    cache: 'no-store',
  })
}
