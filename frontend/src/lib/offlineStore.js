// Owner: Bhavaneeth. IndexedDB (idb-keyval): center vault + trustee card. Never store plaintext.
import { createStore, del, get, set, update } from 'idb-keyval'
import { b64uDecode, b64uEncode } from './webcrypto.js'

const KEY = 'value'
const PIN_ITERATIONS = 100000

const stores = {}
function storeFor(name) {
  if (!stores[name]) {
    stores[name] = createStore(`ghost-${name}`, 'kv')
  }
  return stores[name]
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

async function derivePinBits(pin, saltBytes, iterations) {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('WebCrypto subtle API is unavailable')
  const keyMaterial = await subtle.importKey(
    'raw',
    new TextEncoder().encode(String(pin)),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    keyMaterial,
    256,
  )
  return new Uint8Array(bits)
}

export async function saveCenterCard(card) {
  return set(KEY, card, storeFor('center-card'))
}

export async function getCenterCard() {
  return (await get(KEY, storeFor('center-card'))) ?? null
}

export async function savePackage(pkg) {
  const packages = Array.isArray(pkg) ? pkg : pkg?.packages
  if (Array.isArray(packages)) {
    for (const item of packages) {
      if (item && typeof item === 'object' && 'questions' in item) {
        throw new Error('Refusing to persist plaintext questions in IndexedDB')
      }
    }
  } else if (pkg && typeof pkg === 'object' && 'questions' in pkg) {
    throw new Error('Refusing to persist plaintext questions in IndexedDB')
  }
  return set(KEY, pkg, storeFor('package'))
}

export async function getPackage() {
  return (await get(KEY, storeFor('package'))) ?? null
}

export async function savePins(pins) {
  return set(KEY, pins, storeFor('pins'))
}

export async function getPins() {
  return (await get(KEY, storeFor('pins'))) ?? null
}

export async function saveTimer(t) {
  return set(KEY, t, storeFor('timer'))
}

export async function getTimer() {
  return (await get(KEY, storeFor('timer'))) ?? null
}

export async function addReceipt(r) {
  return update(KEY, (existing) => [...(Array.isArray(existing) ? existing : []), r], storeFor('receipts'))
}

export async function getReceipts() {
  return (await get(KEY, storeFor('receipts'))) ?? []
}

export async function saveReceipts(list) {
  return set(KEY, Array.isArray(list) ? list : [], storeFor('receipts'))
}

export async function clearReceipts() {
  return del(KEY, storeFor('receipts'))
}

export async function setPinHash(pin) {
  if (typeof pin !== 'string' || pin.length === 0) throw new Error('PIN must be a non-empty string')
  const salt = new Uint8Array(16)
  globalThis.crypto.getRandomValues(salt)
  const derived = await derivePinBits(pin, salt, PIN_ITERATIONS)
  return set(
    KEY,
    {
      alg: 'PBKDF2-SHA256',
      iterations: PIN_ITERATIONS,
      salt: b64uEncode(salt),
      hash: b64uEncode(derived),
    },
    storeFor('pin-hash'),
  )
}

export async function checkPin(pin) {
  if (typeof pin !== 'string' || pin.length === 0) return false
  const record = await get(KEY, storeFor('pin-hash'))
  if (!record || !record.salt || !record.hash) return false
  try {
    const salt = b64uDecode(record.salt)
    const expected = b64uDecode(record.hash)
    const actual = await derivePinBits(pin, salt, record.iterations || PIN_ITERATIONS)
    return equalBytes(actual, expected)
  } catch {
    return false
  }
}

export async function resetSession() {
  await Promise.all([
    del(KEY, storeFor('timer')),
    del(KEY, storeFor('receipts')),
  ])
}

export async function saveTrusteeCard(card) {
  return set(KEY, card, storeFor('trustee-card'))
}

export async function getTrusteeCard() {
  return (await get(KEY, storeFor('trustee-card'))) ?? null
}

export async function clearTrusteeCard() {
  return del(KEY, storeFor('trustee-card'))
}
