// Owner: Bhavaneeth. Center-only calls via signedFetch (id 'center:c').
import { getCenterCard } from './offlineStore.js'
import { signedFetch } from './signedFetch.js'
import { b64uDecode, deriveAuthKey } from './webcrypto.js'

export class CenterApiError extends Error {
  constructor(code, message, status, extra = {}) {
    super(message)
    this.name = 'CenterApiError'
    this.code = code
    this.status = status
    this.extra = extra
  }
}

async function resolveCenterAuth(c, opts = {}) {
  const centerId = Number(c)
  if (!Number.isInteger(centerId) || centerId < 1) {
    throw new RangeError(`Invalid center id: ${c}`)
  }
  const id = `center:${centerId}`
  if (opts.seed) return { id, seed: opts.seed }
  if (opts.F) {
    const { seed } = await deriveAuthKey(opts.F)
    return { id, seed }
  }
  const card = await getCenterCard()
  if (!card?.f) {
    throw new CenterApiError('NO_CENTER_CARD', 'No onboarded center card found in offline storage', 0)
  }
  if (card.c != null && Number(card.c) !== centerId) {
    throw new CenterApiError(
      'CENTER_MISMATCH',
      `Stored center card belongs to center ${card.c}, not ${centerId}`,
      0,
      { expected: centerId, actual: card.c },
    )
  }
  const { seed } = await deriveAuthKey(b64uDecode(card.f))
  return { id, seed }
}

async function parseJsonOrThrow(res) {
  const text = await res.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }
  if (!res.ok) {
    const detail = data?.detail && typeof data.detail === 'object' ? data.detail : {}
    const code = detail.error || `HTTP_${res.status}`
    const message = detail.message || res.statusText || `Request failed (${res.status})`
    throw new CenterApiError(code, message, res.status, detail)
  }
  return data
}

export async function sync(c, opts) {
  const auth = await resolveCenterAuth(c, opts)
  const res = await signedFetch('GET', `/api/centers/${Number(c)}/sync`, null, auth)
  return parseJsonOrThrow(res)
}

export async function fetchToken(epoch, c, opts) {
  const auth = await resolveCenterAuth(c, opts)
  const res = await signedFetch('GET', `/api/release/${Number(epoch)}/${Number(c)}`, null, auth)
  return parseJsonOrThrow(res)
}

export async function postReceipts(c, list, opts) {
  const auth = await resolveCenterAuth(c, opts)
  const res = await signedFetch('POST', '/api/receipts', { receipts: list }, auth)
  return parseJsonOrThrow(res)
}
