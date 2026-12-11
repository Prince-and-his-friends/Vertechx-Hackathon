// Owner: Bhavaneeth. GET /api/challenge -> sign (CONTRACT §5.1) -> fetch with X-Ghost-* headers.
import { signRequest } from './webcrypto.js'

const BACKEND_URL_KEY = 'sealvault_backend_url'

export function getConfiguredBackendUrl() {
  try {
    if (typeof localStorage === 'undefined') return ''
    return String(localStorage.getItem(BACKEND_URL_KEY) || '').trim()
  } catch {
    return ''
  }
}

function makeSignedFetchError(message, code, status = 0) {
  const err = new Error(message)
  err.code = code
  err.status = status
  return err
}

export async function signedFetch(method, path, bodyObj = null, { id, seed } = {}) {
  if (!id || !seed) throw new Error('signedFetch requires { id, seed }')
  const upperMethod = String(method).toUpperCase()
  const backendUrl = getConfiguredBackendUrl()

  const chHeaders = new Headers()
  if (backendUrl) chHeaders.set('X-Ghost-Backend-Url', backendUrl)

  let chRes
  try {
    chRes = await fetch('/api/challenge', { headers: chHeaders, cache: 'no-store' })
  } catch (err) {
    throw makeSignedFetchError(err?.message || 'Unable to reach backend server.', 'NETWORK_ERROR', 0)
  }

  if (!chRes.ok) {
    let msg = `Challenge request failed (${chRes.status})`
    let code = chRes.status >= 502 && chRes.status <= 530 ? 'BACKEND_OFFLINE' : `HTTP_${chRes.status}`
    try {
      const data = await chRes.json()
      if (data?.detail?.error) code = data.detail.error
      if (data?.detail?.message) msg = data.detail.message
    } catch {
      // ignore non-JSON challenge error body
    }
    throw makeSignedFetchError(msg, code, chRes.status)
  }
  const { nonce } = await chRes.json()
  if (!nonce) throw new Error('Challenge response missing nonce')

  const headers = new Headers()
  if (backendUrl) headers.set('X-Ghost-Backend-Url', backendUrl)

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

  try {
    return await fetch(path, {
      method: upperMethod,
      headers,
      body: bodyToSend,
      cache: 'no-store',
    })
  } catch (err) {
    throw makeSignedFetchError(err?.message || 'Unable to reach backend server.', 'NETWORK_ERROR', 0)
  }
}
