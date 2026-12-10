// Owner: Bhavaneeth. Browser + Node 20+ crypto (CONTRACT §5, §6, §7, §8).
import { ed25519 } from '@noble/curves/ed25519.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'

const te = new TextEncoder()
const td = new TextDecoder('utf-8', { fatal: true })

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CROCKFORD_MAP = new Map([...CROCKFORD].map((ch, idx) => [ch, idx]))

const INFO_AUTH = te.encode('auth')
const INFO_KEK = te.encode('kek')
const ROOT_PREFIX = te.encode('GHOST-ROOT-V1')
const SEAT_PREFIX = te.encode('seat')

function toU8(value, label = 'bytes') {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  throw new TypeError(`${label} must be a Uint8Array or ArrayBuffer`)
}

function asBytes(value, label = 'bytes') {
  if (typeof value === 'string') return b64uDecode(value)
  return toU8(value, label)
}

function concatU8(...parts) {
  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

function u16be(n) {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError(`uint16 out of range: ${n}`)
  return new Uint8Array([(n >>> 8) & 0xff, n & 0xff])
}

function u32be(n) {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError(`uint32 out of range: ${n}`)
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
}

function readU16BE(u8, offset) {
  return (u8[offset] << 8) | u8[offset + 1]
}

function readU32BE(u8, offset) {
  return ((u8[offset] << 24) | (u8[offset + 1] << 16) | (u8[offset + 2] << 8) | u8[offset + 3]) >>> 0
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

function getSubtle() {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('WebCrypto subtle API is unavailable')
  return subtle
}

export function b64uEncode(u8) {
  const bytes = toU8(u8)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function b64uDecode(str) {
  if (typeof str !== 'string') throw new TypeError('base64url input must be a string')
  if (str.length === 0) return new Uint8Array(0)
  if (/[^A-Za-z0-9_-]/.test(str) || str.length % 4 === 1) {
    throw new Error('Invalid unpadded base64url string')
  }
  const padLen = (4 - (str.length % 4)) % 4
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function hexEncode(u8) {
  const bytes = toU8(u8)
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

export function hexDecode(str) {
  if (typeof str !== 'string' || str.length % 2 !== 0 || /[^0-9a-fA-F]/.test(str)) {
    throw new Error('Invalid hex string')
  }
  const out = new Uint8Array(str.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(str.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function aadBytes(epoch, center, ver) {
  if (!Number.isInteger(ver) || ver < 0 || ver > 0xff) throw new RangeError(`uint8 version out of range: ${ver}`)
  return concatU8(u32be(epoch), u16be(center), new Uint8Array([ver]))
}

export async function hkdf(ikmU8, infoU8, len) {
  if (!Number.isInteger(len) || len <= 0) throw new RangeError(`HKDF length must be positive: ${len}`)
  const ikm = toU8(ikmU8, 'ikmU8')
  const info = typeof infoU8 === 'string' ? te.encode(infoU8) : toU8(infoU8, 'infoU8')
  const subtle = getSubtle()
  const baseKey = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const bits = await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info },
    baseKey,
    len * 8,
  )
  return new Uint8Array(bits)
}

export function pubFromSeed(seed32) {
  const seed = asBytes(seed32, 'seed32')
  if (seed.length !== 32) throw new Error(`Ed25519 seed must be 32 bytes, got ${seed.length}`)
  return ed25519.getPublicKey(seed)
}

export async function deriveAuthKey(F) {
  const fBytes = asBytes(F, 'F')
  if (fBytes.length !== 32) throw new Error(`Center secret F must be 32 bytes, got ${fBytes.length}`)
  const seed = await hkdf(fBytes, INFO_AUTH, 32)
  const pub = pubFromSeed(seed)
  return { seed, pub }
}

export async function signRequest({ seed, method, path, nonce, body }) {
  const seedBytes = asBytes(seed, 'seed')
  if (seedBytes.length !== 32) throw new Error(`Ed25519 seed must be 32 bytes, got ${seedBytes.length}`)
  if (typeof method !== 'string' || typeof path !== 'string' || typeof nonce !== 'string') {
    throw new TypeError('method, path, and nonce must be strings')
  }
  const cleanPath = path.split('?')[0]
  let bodyBytes
  if (body == null || body === '') {
    bodyBytes = new Uint8Array(0)
  } else if (typeof body === 'string') {
    bodyBytes = te.encode(body)
  } else if (body instanceof Uint8Array || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    bodyBytes = toU8(body, 'body')
  } else {
    bodyBytes = te.encode(JSON.stringify(body))
  }
  const bodyHashHex = hexEncode(sha256(bodyBytes))
  const msg = `GHOST-REQ-V1\n${method.toUpperCase()}\n${cleanPath}\n${nonce}\n${bodyHashHex}`
  const sig = ed25519.sign(te.encode(msg), seedBytes)
  return b64uEncode(sig)
}

export function parseToken(b64) {
  const raw = b64 instanceof Uint8Array ? b64 : b64uDecode(typeof b64 === 'string' ? b64.trim() : b64)
  if (raw.length !== 116) throw new Error(`Invalid token byte length: ${raw.length} (expected 116)`)
  const version = raw[0]
  if (version !== 0x01) throw new Error(`Unsupported token version: ${version}`)
  return {
    version,
    epoch: readU32BE(raw, 1),
    center: readU16BE(raw, 5),
    ver: raw[7],
    releaseTs: readU32BE(raw, 8),
    deadline: readU32BE(raw, 12),
    nonce: raw.slice(16, 24),
    seed2: raw.slice(24, 40),
    bundlePrefix: raw.slice(40, 52),
    sig: raw.slice(52, 116),
    raw: raw.slice(),
  }
}

export function verifyToken(parsed, signPubU8) {
  try {
    const tok = typeof parsed === 'string' || parsed instanceof Uint8Array ? parseToken(parsed) : parsed
    const pub = asBytes(signPubU8, 'signPubU8')
    if (!tok || !(tok.raw instanceof Uint8Array) || tok.raw.length !== 116 || tok.version !== 0x01) return false
    if (!(tok.sig instanceof Uint8Array) || tok.sig.length !== 64 || pub.length !== 32) return false
    return ed25519.verify(tok.sig, tok.raw.subarray(0, 52), pub)
  } catch {
    return false
  }
}

function luhnMod32CheckValue(vals8) {
  let factor = 2
  let sum = 0
  for (let i = vals8.length - 1; i >= 0; i--) {
    let addend = factor * vals8[i]
    addend = Math.floor(addend / 32) + (addend % 32)
    sum += addend
    factor = factor === 2 ? 1 : 2
  }
  return (32 - (sum % 32)) % 32
}

export function crockfordEncode(u8) {
  const bytes = toU8(u8)
  if (bytes.length === 0) return ''
  let out = ''
  let bitBuf = 0
  let bitLen = 0
  for (let i = 0; i < bytes.length; i++) {
    bitBuf = (bitBuf << 8) | bytes[i]
    bitLen += 8
    while (bitLen >= 5) {
      bitLen -= 5
      out += CROCKFORD[(bitBuf >>> bitLen) & 0x1f]
    }
  }
  if (bitLen > 0) {
    out += CROCKFORD[(bitBuf << (5 - bitLen)) & 0x1f]
  }
  return out
}

export function encodeVoiceCode(center, ver, seed2) {
  const seedBytes = asBytes(seed2, 'seed2')
  if (seedBytes.length !== 16) throw new Error(`seed2 must be 16 bytes, got ${seedBytes.length}`)
  if (!Number.isInteger(ver) || ver < 1 || ver > 2) throw new RangeError(`Paper version must be 1 or 2, got ${ver}`)
  const payload = concatU8(new Uint8Array([0x01]), u16be(center), new Uint8Array([ver]), seedBytes)
  const dataChars = crockfordEncode(payload)
  const blocks = []
  for (let b = 0; b < 4; b++) {
    const slice = dataChars.slice(b * 8, (b + 1) * 8)
    const vals = [...slice].map((ch) => CROCKFORD_MAP.get(ch))
    const chk = CROCKFORD[luhnMod32CheckValue(vals)]
    blocks.push(slice + chk)
  }
  return blocks.join('-')
}

export function decodeVoiceCode(str) {
  if (typeof str !== 'string') throw new TypeError('Voice code must be a string')
  const normalized = str.toUpperCase().replace(/[\s-]+/g, '').replace(/[IL]/g, '1').replace(/O/g, '0')
  if (normalized.length !== 36) {
    throw new Error(`Invalid voice code length: ${normalized.length} (expected 36)`)
  }
  const dataVals = []
  for (let b = 0; b < 4; b++) {
    const block = normalized.slice(b * 9, (b + 1) * 9)
    const vals8 = []
    for (let j = 0; j < 8; j++) {
      const v = CROCKFORD_MAP.get(block[j])
      if (v === undefined) throw new Error(`Invalid voice code character: ${block[j]}`)
      vals8.push(v)
      dataVals.push(v)
    }
    const expectedCheck = luhnMod32CheckValue(vals8)
    const actualCheck = CROCKFORD_MAP.get(block[8])
    if (actualCheck === undefined || actualCheck !== expectedCheck) {
      throw new Error(`Voice code check digit mismatch in group ${b + 1}`)
    }
  }

  const out = new Uint8Array(20)
  let bitBuf = 0
  let bitLen = 0
  let outIdx = 0
  for (let i = 0; i < dataVals.length; i++) {
    bitBuf = (bitBuf << 5) | dataVals[i]
    bitLen += 5
    if (bitLen >= 8) {
      bitLen -= 8
      out[outIdx++] = (bitBuf >>> bitLen) & 0xff
    }
  }
  if (out[0] !== 0x01) throw new Error(`Unsupported voice code version: ${out[0]}`)
  return {
    center: readU16BE(out, 1),
    ver: out[3],
    seed2: out.slice(4, 20),
  }
}

export async function openPaper({ F, seed2, epoch, center, ver, ctBlob, wrappedDek }) {
  const fBytes = asBytes(F, 'F')
  const seed2Bytes = asBytes(seed2, 'seed2')
  const ctBytes = asBytes(ctBlob, 'ctBlob')
  const wdekBytes = asBytes(wrappedDek, 'wrappedDek')
  if (fBytes.length !== 32) throw new Error(`Center secret F must be 32 bytes, got ${fBytes.length}`)
  if (seed2Bytes.length !== 16) throw new Error(`seed2 must be 16 bytes, got ${seed2Bytes.length}`)
  if (wdekBytes.length !== 60) throw new Error(`wrappedDek must be 60 bytes, got ${wdekBytes.length}`)
  if (ctBytes.length < 28) throw new Error(`ctBlob too short: ${ctBytes.length}`)

  const aad = aadBytes(epoch, center, ver)
  const kekBytes = await hkdf(concatU8(fBytes, seed2Bytes), INFO_KEK, 32)
  const subtle = getSubtle()

  const kekKey = await subtle.importKey('raw', kekBytes, { name: 'AES-GCM' }, false, ['decrypt'])
  const dekBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: wdekBytes.subarray(0, 12), additionalData: aad },
    kekKey,
    wdekBytes.subarray(12),
  )
  const dekBytes = new Uint8Array(dekBuf)
  if (dekBytes.length !== 32) throw new Error(`Unwrapped DEK length mismatch: ${dekBytes.length}`)

  const dekKey = await subtle.importKey('raw', dekBytes, { name: 'AES-GCM' }, false, ['decrypt'])
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: ctBytes.subarray(0, 12), additionalData: aad },
    dekKey,
    ctBytes.subarray(12),
  )
  return JSON.parse(td.decode(new Uint8Array(plainBuf)))
}

export async function verifyMerkle({ epoch, center, ver, compHashHex, ctBlob, index, proofHex, rootHex }) {
  try {
    if (!Array.isArray(proofHex) || proofHex.length !== 10) return false
    if (!Number.isInteger(index) || index < 0 || index >= 1024) return false
    const compHash = hexDecode(compHashHex)
    const root = hexDecode(rootHex)
    if (compHash.length !== 32 || root.length !== 32) return false
    const ctHash = sha256(asBytes(ctBlob, 'ctBlob'))

    const leafInput = concatU8(
      new Uint8Array([0x00]),
      u32be(epoch),
      u16be(center),
      new Uint8Array([ver]),
      compHash,
      ctHash,
    )
    let cur = sha256(leafInput)
    const nodeBuf = new Uint8Array(65)
    nodeBuf[0] = 0x01
    for (let i = 0; i < 10; i++) {
      const sib = hexDecode(proofHex[i])
      if (sib.length !== 32) return false
      if (((index >>> i) & 1) === 0) {
        nodeBuf.set(cur, 1)
        nodeBuf.set(sib, 33)
      } else {
        nodeBuf.set(sib, 1)
        nodeBuf.set(cur, 33)
      }
      cur = sha256(nodeBuf)
    }
    return equalBytes(cur, root)
  } catch {
    return false
  }
}

export function verifyRootSig({ rootHex, epoch, sigB64, signPubB64 }) {
  try {
    const root = hexDecode(rootHex)
    if (root.length !== 32) return false
    const sig = b64uDecode(sigB64)
    const pub = b64uDecode(signPubB64)
    if (sig.length !== 64 || pub.length !== 32) return false
    const msg = concatU8(ROOT_PREFIX, u32be(epoch), root)
    return ed25519.verify(sig, msg, pub)
  } catch {
    return false
  }
}

export async function fingerprint(u8) {
  const bytes = asBytes(u8, 'u8')
  const hex = hexEncode(sha256(bytes)).slice(0, 16).toUpperCase()
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`
}

export function seatCode(F, seat) {
  const fBytes = asBytes(F, 'F')
  if (fBytes.length !== 32) throw new Error(`Center secret F must be 32 bytes, got ${fBytes.length}`)
  const mac = hmac(sha256, fBytes, concatU8(SEAT_PREFIX, u16be(seat)))
  return crockfordEncode(mac.subarray(0, 4))
}
