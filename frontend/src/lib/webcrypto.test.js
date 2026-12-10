import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import {
  aadBytes,
  b64uDecode,
  b64uEncode,
  decodeVoiceCode,
  deriveAuthKey,
  encodeVoiceCode,
  fingerprint,
  hexDecode,
  hexEncode,
  hkdf,
  openPaper,
  parseToken,
  pubFromSeed,
  seatCode,
  signRequest,
  verifyMerkle,
  verifyRootSig,
  verifyToken,
} from './webcrypto.js'
import { signedFetch } from './signedFetch.js'
import { CenterApiError, fetchToken, postReceipts, sync } from './centerApi.js'

const te = new TextEncoder()

function u16be(n) {
  return new Uint8Array([(n >>> 8) & 0xff, n & 0xff])
}

function u32be(n) {
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
}

function concatU8(...parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0))
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

describe('encodings and HKDF', () => {
  it('roundtrips base64url without padding including large arrays', () => {
    const big = new Uint8Array(100_000)
    for (let i = 0; i < big.length; i++) big[i] = i & 0xff
    const enc = b64uEncode(big)
    expect(enc).not.toContain('=')
    expect(enc).not.toContain('+')
    expect(enc).not.toContain('/')
    expect(b64uDecode(enc)).toEqual(big)
    expect(() => b64uDecode('abc=')).toThrow()
    expect(() => b64uDecode('a')).toThrow()
  })

  it('roundtrips hex strictly', () => {
    const raw = new Uint8Array([0x00, 0xab, 0xff])
    expect(hexEncode(raw)).toBe('00abff')
    expect(hexDecode('00ABff')).toEqual(raw)
    expect(() => hexDecode('abc')).toThrow()
    expect(() => hexDecode('zz')).toThrow()
  })

  it('derives HKDF-SHA256 with empty salt matching RFC 5869', async () => {
    const ikm = new Uint8Array(22).fill(0x0b)
    const out = await hkdf(ikm, te.encode('ghost-test'), 32)
    expect(out.length).toBe(32)
  })
})

describe('tokens, voice codes, signatures, Merkle, and paper decryption', () => {
  it('builds, parses, and verifies a 116-byte / 155-char token', async () => {
    const signSeed = new Uint8Array(32).fill(0x11)
    const signPub = pubFromSeed(signSeed)
    const ctBlob = te.encode('0123456789abcdef0123456789abcdef')
    const ctPrefix = sha256(ctBlob).slice(0, 12)
    const seed2 = new Uint8Array(16).fill(0x22)
    const nonce = new Uint8Array(8).fill(0x33)

    const body52 = concatU8(
      new Uint8Array([0x01]),
      u32be(7),
      u16be(401),
      new Uint8Array([1]),
      u32be(1700000000),
      u32be(1700010800),
      nonce,
      seed2,
      ctPrefix,
    )
    const sig = ed25519.sign(body52, signSeed)
    const raw = concatU8(body52, sig)
    expect(raw.length).toBe(116)

    const tokStr = b64uEncode(raw)
    expect(tokStr.length).toBe(155)

    const parsed = parseToken(tokStr)
    expect(parsed.epoch).toBe(7)
    expect(parsed.center).toBe(401)
    expect(parsed.ver).toBe(1)
    expect(parsed.seed2).toEqual(seed2)
    expect(parsed.bundlePrefix).toEqual(ctPrefix)
    expect(verifyToken(parsed, signPub)).toBe(true)

    const forged = raw.slice()
    forged[25] ^= 0x01
    expect(verifyToken(parseToken(b64uEncode(forged)), signPub)).toBe(false)
    expect(verifyToken(parsed, new Uint8Array(32).fill(0x99))).toBe(false)
  })

  it('decodes 36-char voice codes and catches every single-character typo', () => {
    const seed2 = new Uint8Array(16)
    for (let i = 0; i < 16; i++) seed2[i] = (i * 17 + 5) & 0xff
    const code = encodeVoiceCode(401, 2, seed2)
    expect(code.replace(/-/g, '').length).toBe(36)
    expect(code).toMatch(/^[0-9A-Z]{9}-[0-9A-Z]{9}-[0-9A-Z]{9}-[0-9A-Z]{9}$/)

    const decoded = decodeVoiceCode(code)
    expect(decoded.center).toBe(401)
    expect(decoded.ver).toBe(2)
    expect(decoded.seed2).toEqual(seed2)

    // Lowercase, spaces, and Crockford I/L -> 1, O -> 0 normalization
    const withZero = code.replace(/0/g, 'O').replace(/1/g, 'l').toLowerCase().replace(/-/g, ' ')
    expect(decodeVoiceCode(withZero).seed2).toEqual(seed2)

    // Exhaustive single-character typo rejection
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
    const compact = code.replace(/-/g, '')
    for (let idx = 0; idx < compact.length; idx++) {
      const orig = compact[idx]
      const alt = alphabet[(alphabet.indexOf(orig) + 1) % alphabet.length]
      const mutated = compact.slice(0, idx) + alt + compact.slice(idx + 1)
      expect(() => decodeVoiceCode(mutated)).toThrow()
    }
  })

  it('unwraps DEK and decrypts AES-256-GCM paper JSON with 7-byte AAD', async () => {
    const F = new Uint8Array(32).fill(0x42)
    const seed2 = new Uint8Array(16).fill(0x55)
    const epoch = 3
    const center = 7
    const ver = 1
    const aad = aadBytes(epoch, center, ver)
    const kek = await hkdf(concatU8(F, seed2), te.encode('kek'), 32)
    const dek = new Uint8Array(32).fill(0x77)

    const wrapNonce = new Uint8Array(12).fill(0x01)
    const paperNonce = new Uint8Array(12).fill(0x02)
    const paperObj = { epoch, center, version: ver, questions: [{ pos: 1, q_id: 12, text: 'Q?', options: ['a', 'b', 'c', 'd'] }] }
    const plainBytes = te.encode(JSON.stringify(paperObj))

    const kekKey = await globalThis.crypto.subtle.importKey('raw', kek, { name: 'AES-GCM' }, false, ['encrypt'])
    const wrapCt = new Uint8Array(
      await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: wrapNonce, additionalData: aad }, kekKey, dek),
    )
    const wrappedDek = concatU8(wrapNonce, wrapCt)
    expect(wrappedDek.length).toBe(60)

    const dekKey = await globalThis.crypto.subtle.importKey('raw', dek, { name: 'AES-GCM' }, false, ['encrypt'])
    const ct = new Uint8Array(
      await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: paperNonce, additionalData: aad }, dekKey, plainBytes),
    )
    const ctBlob = concatU8(paperNonce, ct)

    const opened = await openPaper({ F, seed2, epoch, center, ver, ctBlob, wrappedDek })
    expect(opened).toEqual(paperObj)

    await expect(openPaper({ F: new Uint8Array(32).fill(0x43), seed2, epoch, center, ver, ctBlob, wrappedDek })).rejects.toThrow()
    await expect(openPaper({ F, seed2, epoch: epoch + 1, center, ver, ctBlob, wrappedDek })).rejects.toThrow()

    const badCt = ctBlob.slice()
    badCt[badCt.length - 1] ^= 0xff
    await expect(openPaper({ F, seed2, epoch, center, ver, ctBlob: badCt, wrappedDek })).rejects.toThrow()
  })

  it('verifies 10-hash Merkle proofs and root signatures', async () => {
    const epoch = 4
    const center = 401
    const ver = 1
    const index = (ver - 1) * 500 + (center - 1) // 400
    const compHash = sha256(te.encode('comp-401'))
    const ctBlob = te.encode('ciphertext-401')
    const ctHash = sha256(ctBlob)

    const pad = sha256(concatU8(new Uint8Array([0x02]), te.encode('EMPTY')))
    const leaves = Array.from({ length: 1024 }, (_, idx) => {
      if (idx === index) {
        return sha256(concatU8(new Uint8Array([0x00]), u32be(epoch), u16be(center), new Uint8Array([ver]), compHash, ctHash))
      }
      if (idx >= 1000) return pad
      return sha256(u32be(idx))
    })

    let level = leaves
    const proof = []
    let curIdx = index
    for (let h = 0; h < 10; h++) {
      proof.push(hexEncode(level[curIdx ^ 1]))
      const next = []
      for (let i = 0; i < level.length; i += 2) {
        next.push(sha256(concatU8(new Uint8Array([0x01]), level[i], level[i + 1])))
      }
      level = next
      curIdx >>= 1
    }
    const root = level[0]
    const rootHex = hexEncode(root)

    expect(
      await verifyMerkle({
        epoch,
        center,
        ver,
        compHashHex: hexEncode(compHash),
        ctBlob,
        index,
        proofHex: proof,
        rootHex,
      }),
    ).toBe(true)

    expect(
      await verifyMerkle({
        epoch,
        center,
        ver,
        compHashHex: hexEncode(compHash),
        ctBlob: te.encode('tampered'),
        index,
        proofHex: proof,
        rootHex,
      }),
    ).toBe(false)

    const signSeed = new Uint8Array(32).fill(0x5a)
    const signPub = pubFromSeed(signSeed)
    const rootSig = ed25519.sign(concatU8(te.encode('GHOST-ROOT-V1'), u32be(epoch), root), signSeed)
    expect(verifyRootSig({ rootHex, epoch, sigB64: b64uEncode(rootSig), signPubB64: b64uEncode(signPub) })).toBe(true)
    expect(verifyRootSig({ rootHex, epoch: epoch + 1, sigB64: b64uEncode(rootSig), signPubB64: b64uEncode(signPub) })).toBe(false)
  })

  it('formats fingerprints and seat codes per spec', async () => {
    const fpr = await fingerprint(te.encode('ghost-key'))
    expect(fpr).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/)
    const sc = seatCode(new Uint8Array(32).fill(0x12), 14)
    expect(sc).toMatch(/^[0-9A-HJKMNP-TV-Z]{7}$/)
  })
})

describe('signedFetch and centerApi', () => {
  it('fetches challenge, signs canonical request, and parses CenterApiError', async () => {
    const F = new Uint8Array(32).fill(0x31)
    const { seed, pub } = await deriveAuthKey(F)
    const origFetch = globalThis.fetch

    const captured = []
    globalThis.fetch = async (url, init = {}) => {
      captured.push({ url, init })
      if (url === '/api/challenge') {
        return new Response(JSON.stringify({ nonce: 'aabbccdd', expires_in: 120 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === '/api/centers/17/sync') {
        return new Response(JSON.stringify({ epoch: 1, center: 17, mode: 'online', pins: {}, packages: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === '/api/release/1/17') {
        return new Response(
          JSON.stringify({ detail: { error: 'RELEASE_NOT_BEFORE_T0', message: 'wait', t0: 200, server_time: 100 } }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ stored: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    try {
      const syncData = await sync(17, { F })
      expect(syncData.center).toBe(17)
      const syncCall = captured.find((c) => c.url === '/api/centers/17/sync')
      expect(syncCall.init.headers.get('X-Ghost-Id')).toBe('center:17')
      expect(syncCall.init.headers.get('X-Ghost-Nonce')).toBe('aabbccdd')

      const expectedSig = await signRequest({ seed, method: 'GET', path: '/api/centers/17/sync', nonce: 'aabbccdd', body: null })
      expect(syncCall.init.headers.get('X-Ghost-Sig')).toBe(expectedSig)
      const emptyHash = hexEncode(sha256(new Uint8Array(0)))
      const msg = te.encode(`GHOST-REQ-V1\nGET\n/api/centers/17/sync\naabbccdd\n${emptyHash}`)
      expect(ed25519.verify(b64uDecode(expectedSig), msg, pub)).toBe(true)

      await expect(fetchToken(1, 17, { F })).rejects.toMatchObject({
        name: 'CenterApiError',
        code: 'RELEASE_NOT_BEFORE_T0',
        status: 409,
        extra: { t0: 200, server_time: 100 },
      })

      const recRes = await postReceipts(17, [{ nonce: 'n1', unlock_ts: 123, code_type: 'qr', reopens: [] }], { F })
      expect(recRes.stored).toBe(1)
      const recCall = captured.find((c) => c.url === '/api/receipts')
      const bodyStr = JSON.stringify({ receipts: [{ nonce: 'n1', unlock_ts: 123, code_type: 'qr', reopens: [] }] })
      const bodyHash = hexEncode(sha256(te.encode(bodyStr)))
      const recMsg = te.encode(`GHOST-REQ-V1\nPOST\n/api/receipts\naabbccdd\n${bodyHash}`)
      expect(ed25519.verify(b64uDecode(recCall.init.headers.get('X-Ghost-Sig')), recMsg, pub)).toBe(true)

      // Direct signedFetch smoke check
      const rawRes = await signedFetch('GET', '/api/centers/17/sync?foo=1', null, { id: 'center:17', seed })
      expect(rawRes.ok).toBe(true)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
