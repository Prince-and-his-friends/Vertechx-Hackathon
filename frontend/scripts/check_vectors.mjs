// Owner: Bhavaneeth. Runs src/lib/webcrypto.js against shared/test_vectors.json (Node 20+).
// Exits non-zero on any FAIL.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import {
  aadBytes,
  b64uDecode,
  b64uEncode,
  decodeVoiceCode,
  deriveAuthKey,
  fingerprint,
  hexDecode,
  hexEncode,
  hkdf,
  openPaper,
  parseToken,
  pubFromSeed,
  signRequest,
  verifyMerkle,
  verifyRootSig,
  verifyToken,
} from '../src/lib/webcrypto.js'

const here = dirname(fileURLToPath(import.meta.url))
const vectorsPath = resolve(here, '../../shared/test_vectors.json')
const { version, cases } = JSON.parse(await readFile(vectorsPath, 'utf8'))

if (!Array.isArray(cases) || cases.length === 0) {
  console.log(`NOT VERIFIED: shared/test_vectors.json (v${version}) has no cases yet`)
  process.exit(0)
}

const te = new TextEncoder()
const SHAMIR_PRIME = (1n << 521n) - 1n

function modPow(base, exp, mod) {
  let result = 1n
  let b = ((base % mod) + mod) % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return result
}

function bytesToBigInt(u8) {
  let acc = 0n
  for (const byte of u8) acc = (acc << 8n) | BigInt(byte)
  return acc
}

function bigIntTo32Bytes(n) {
  const out = new Uint8Array(32)
  let cur = n
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(cur & 0xffn)
    cur >>= 8n
  }
  if (cur !== 0n) throw new Error('Shamir secret overflow > 32 bytes')
  return out
}

function shamirCombine(sharesB64u) {
  if (!Array.isArray(sharesB64u) || sharesB64u.length < 3) throw new Error('Need at least 3 Shamir shares')
  const pts = sharesB64u.map((s) => {
    const raw = b64uDecode(s)
    if (raw.length !== 67) throw new Error(`Invalid share byte length: ${raw.length}`)
    const x = BigInt(raw[0])
    if (x < 1n || x > 5n) throw new Error(`Invalid share x: ${x}`)
    return { x, y: bytesToBigInt(raw.subarray(1)) }
  })
  const xs = new Set(pts.map((p) => p.x))
  if (xs.size !== pts.length) throw new Error('Duplicate share x coordinate')

  let secret = 0n
  for (let i = 0; i < pts.length; i++) {
    let num = 1n
    let den = 1n
    for (let j = 0; j < pts.length; j++) {
      if (i === j) continue
      num = (num * ((SHAMIR_PRIME - pts[j].x) % SHAMIR_PRIME)) % SHAMIR_PRIME
      const diff = (((pts[i].x - pts[j].x) % SHAMIR_PRIME) + SHAMIR_PRIME) % SHAMIR_PRIME
      den = (den * diff) % SHAMIR_PRIME
    }
    const lagrange = (num * modPow(den, SHAMIR_PRIME - 2n, SHAMIR_PRIME)) % SHAMIR_PRIME
    secret = (secret + pts[i].y * lagrange) % SHAMIR_PRIME
  }
  return bigIntTo32Bytes(secret)
}

function bytesFrom(obj, prefix) {
  if (obj[`${prefix}_b64u`] !== undefined) return b64uDecode(obj[`${prefix}_b64u`])
  if (obj[`${prefix}_b64`] !== undefined) return b64uDecode(obj[`${prefix}_b64`])
  if (obj[`${prefix}_hex`] !== undefined) return hexDecode(obj[`${prefix}_hex`])
  if (obj[`${prefix}_utf8`] !== undefined) return te.encode(obj[`${prefix}_utf8`])
  if (obj[prefix] instanceof Uint8Array) return obj[prefix]
  if (typeof obj[prefix] === 'string') return b64uDecode(obj[prefix])
  throw new Error(`Missing byte field: ${prefix}`)
}

function assertBytesMatch(actual, c, prefix = 'out') {
  if (c[`${prefix}_b64u`] !== undefined && b64uEncode(actual) !== c[`${prefix}_b64u`]) {
    throw new Error(`${prefix}_b64u mismatch: got ${b64uEncode(actual)} expected ${c[`${prefix}_b64u`]}`)
  }
  if (c[`${prefix}_b64`] !== undefined && b64uEncode(actual) !== c[`${prefix}_b64`]) {
    throw new Error(`${prefix}_b64 mismatch: got ${b64uEncode(actual)} expected ${c[`${prefix}_b64`]}`)
  }
  if (c[`${prefix}_hex`] !== undefined && hexEncode(actual) !== c[`${prefix}_hex`].toLowerCase()) {
    throw new Error(`${prefix}_hex mismatch: got ${hexEncode(actual)} expected ${c[`${prefix}_hex`]}`)
  }
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

async function runUnlockCase(c) {
  const epoch = c.epoch
  const center = c.center ?? c.c
  const ver = c.ver ?? c.version ?? c.v
  const F = bytesFrom(c, 'F')
  const signPub = bytesFrom(c, 'sign_pub')

  if (c.expect === 'fail') {
    // Negative unlock vectors copy positive metadata from case_v1 and mutate one field,
    // so run the real CenterPWA unlock order (CONTRACT §6) rather than checking copied metadata.
    const parsed = parseToken(c.token_b64u ?? c.token_b64 ?? c.token)
    if (!verifyToken(parsed, signPub)) throw new Error('verifyToken returned false')
    if (parsed.epoch !== epoch || parsed.center !== center || parsed.ver !== ver) {
      throw new Error('token header fields mismatch')
    }
    const ctBlob = bytesFrom(c, 'ct_blob')
    const ctSha = sha256(ctBlob)
    if (hexEncode(parsed.bundlePrefix) !== hexEncode(ctSha.subarray(0, 12))) {
      throw new Error('token bundle prefix mismatch against ct_blob')
    }
    await openPaper({
      F,
      seed2: parsed.seed2,
      epoch,
      center,
      ver,
      ctBlob,
      wrappedDek: bytesFrom(c, 'wrapped_dek'),
    })
    return
  }

  const S = bytesFrom(c, 'S')

  const aad = aadBytes(epoch, center, ver)
  assertBytesMatch(aad, c, 'aad')

  const seedInfo = new Uint8Array(11)
  seedInfo.set(te.encode('seed'), 0)
  seedInfo.set(aad, 4)
  const seed = await hkdf(S, seedInfo, 16)
  assertBytesMatch(seed, c, 'seed')

  let seed2 = seed
  if (c.timelock) {
    const T = bytesFrom(c, 'T')
    const ikm = new Uint8Array(seed.length + T.length)
    ikm.set(seed, 0)
    ikm.set(T, seed.length)
    seed2 = await hkdf(ikm, te.encode('seed2'), 16)
  }
  assertBytesMatch(seed2, c, 'seed2')

  const auth = await deriveAuthKey(F)
  assertBytesMatch(auth.seed, c, 'auth_seed')
  assertBytesMatch(auth.pub, c, 'auth_pub')
  if (c.auth_fpr !== undefined) {
    const authFpr = await fingerprint(auth.pub)
    if (authFpr !== c.auth_fpr) throw new Error(`auth_fpr mismatch: ${authFpr} != ${c.auth_fpr}`)
  }

  const signSeed = await hkdf(S, te.encode('sign'), 32)
  const derivedSignPub = pubFromSeed(signSeed)
  assertBytesMatch(signSeed, c, 'sign_seed')
  assertBytesMatch(derivedSignPub, c, 'sign_pub')
  if (c.sign_fpr !== undefined) {
    const signFpr = await fingerprint(derivedSignPub)
    if (signFpr !== c.sign_fpr) throw new Error(`sign_fpr mismatch: ${signFpr} != ${c.sign_fpr}`)
  }

  const parsed = parseToken(c.token_b64u ?? c.token_b64 ?? c.token)
  if (!verifyToken(parsed, derivedSignPub)) throw new Error('verifyToken returned false')
  if (parsed.epoch !== epoch || parsed.center !== center || parsed.ver !== ver) {
    throw new Error('token header fields mismatch')
  }
  if (c.release_ts !== undefined && parsed.releaseTs !== c.release_ts) throw new Error('release_ts mismatch')
  if (c.deadline !== undefined && parsed.deadline !== c.deadline) throw new Error('deadline mismatch')
  if (c.token_nonce_b64u !== undefined) assertBytesMatch(parsed.nonce, c, 'token_nonce')
  if (c.bundle_prefix_hex !== undefined) assertBytesMatch(parsed.bundlePrefix, c, 'bundle_prefix')

  const ctBlob = bytesFrom(c, 'ct_blob')
  const ctSha = sha256(ctBlob)
  assertBytesMatch(ctSha, c, 'ct_sha256')
  if (hexEncode(parsed.bundlePrefix) !== hexEncode(ctSha.subarray(0, 12))) {
    throw new Error('token bundle prefix mismatch against ct_blob')
  }

  const kekIkm = new Uint8Array(F.length + parsed.seed2.length)
  kekIkm.set(F, 0)
  kekIkm.set(parsed.seed2, F.length)
  const kek = await hkdf(kekIkm, te.encode('kek'), 32)
  assertBytesMatch(kek, c, 'kek')

  const paper = await openPaper({
    F,
    seed2: parsed.seed2,
    epoch,
    center,
    ver,
    ctBlob,
    wrappedDek: bytesFrom(c, 'wrapped_dek'),
  })
  const expectedPaper = c.paper ?? JSON.parse(c.plaintext_utf8 ?? c.plaintext_json)
  if (!deepEqual(paper, expectedPaper)) throw new Error('decrypted paper JSON mismatch')

  if (c.voice_code !== undefined) {
    const vc = decodeVoiceCode(c.voice_code)
    if (vc.center !== center || vc.ver !== ver || b64uEncode(vc.seed2) !== b64uEncode(parsed.seed2)) {
      throw new Error('voice_code decoded payload mismatch')
    }
  }

  if (c.signed_request) {
    const sr = c.signed_request
    const body = sr.body_b64u !== undefined ? b64uDecode(sr.body_b64u) : sr.body_utf8
    const sig = await signRequest({
      seed: auth.seed,
      method: sr.method,
      path: sr.path,
      nonce: sr.nonce,
      body,
    })
    if (sig !== sr.sig_b64u) throw new Error(`signed_request sig mismatch: ${sig} != ${sr.sig_b64u}`)
  }
}

async function runCase(c) {
  switch (c.kind) {
    case 'unlock':
      return runUnlockCase(c)
    case 'hkdf': {
      const out = await hkdf(bytesFrom(c, 'ikm'), bytesFrom(c, 'info'), c.length ?? c.len)
      assertBytesMatch(out, c, 'out')
      return
    }
    case 'aad': {
      const out = aadBytes(c.epoch, c.center ?? c.c, c.ver ?? c.version ?? c.v)
      assertBytesMatch(out, c, 'out')
      return
    }
    case 'auth_key': {
      const { seed, pub } = await deriveAuthKey(bytesFrom(c, 'F'))
      if (c.seed_b64u !== undefined || c.seed_b64 !== undefined) assertBytesMatch(seed, c, 'seed')
      if (c.pub_b64u !== undefined || c.pub_b64 !== undefined) assertBytesMatch(pub, c, 'pub')
      return
    }
    case 'signed_request':
    case 'sign_request': {
      const body = c.body_b64u !== undefined ? b64uDecode(c.body_b64u) : (c.body_utf8 ?? c.body)
      const sig = await signRequest({
        seed: bytesFrom(c, 'seed'),
        method: c.method,
        path: c.path,
        nonce: c.nonce,
        body,
      })
      const expectedSig = c.sig_b64u ?? c.sig_b64
      if (expectedSig !== undefined && sig !== expectedSig) {
        throw new Error(`sig mismatch: got ${sig} expected ${expectedSig}`)
      }
      if (c.pub_b64u !== undefined || c.pub_b64 !== undefined) {
        const pub = bytesFrom(c, 'pub')
        const bodyBytes = typeof body === 'string' ? te.encode(body) : (body ?? new Uint8Array(0))
        const msg = te.encode(`GHOST-REQ-V1\n${c.method.toUpperCase()}\n${c.path.split('?')[0]}\n${c.nonce}\n${hexEncode(sha256(bodyBytes))}`)
        if (!ed25519.verify(b64uDecode(expectedSig), msg, pub)) {
          throw new Error('Ed25519 verify failed for signed_request')
        }
      }
      return
    }
    case 'token':
    case 'verify_token': {
      const parsed = parseToken(c.token_b64u ?? c.token_b64 ?? c.token)
      const pub = bytesFrom(c, 'sign_pub')
      if (!verifyToken(parsed, pub)) throw new Error('verifyToken returned false')
      return
    }
    case 'voice':
    case 'voice_code': {
      const decoded = decodeVoiceCode(c.voice_code ?? c.code ?? c.voice)
      if ((c.center ?? c.c) !== undefined && decoded.center !== (c.center ?? c.c)) throw new Error('center mismatch')
      if ((c.ver ?? c.version ?? c.v) !== undefined && decoded.ver !== (c.ver ?? c.version ?? c.v)) throw new Error('ver mismatch')
      if (c.seed2_b64u !== undefined || c.seed2_b64 !== undefined || c.seed2_hex !== undefined) {
        assertBytesMatch(decoded.seed2, c, 'seed2')
      }
      return
    }
    case 'open_paper':
    case 'paper':
    case 'wrap': {
      const paper = await openPaper({
        F: bytesFrom(c, 'F'),
        seed2: bytesFrom(c, 'seed2'),
        epoch: c.epoch,
        center: c.center ?? c.c,
        ver: c.ver ?? c.version ?? c.v,
        ctBlob: bytesFrom(c, 'ct_blob'),
        wrappedDek: bytesFrom(c, 'wrapped_dek'),
      })
      const expected = c.paper ?? (c.plaintext_utf8 ? JSON.parse(c.plaintext_utf8) : (c.plaintext_json ? JSON.parse(c.plaintext_json) : undefined))
      if (expected !== undefined && !deepEqual(paper, expected)) {
        throw new Error('decrypted paper JSON mismatch')
      }
      return
    }
    case 'merkle':
    case 'verify_merkle': {
      const ok = await verifyMerkle({
        epoch: c.epoch,
        center: c.center ?? c.c,
        ver: c.ver ?? c.version ?? c.v,
        compHashHex: c.comp_hash_hex ?? c.comp_hash,
        ctBlob: bytesFrom(c, 'ct_blob'),
        index: c.index ?? c.leaf_index,
        proofHex: c.proof_hex ?? c.proof,
        rootHex: c.root_hex ?? c.root,
      })
      if (!ok) throw new Error('verifyMerkle returned false')
      if (c.root_fpr !== undefined) {
        const rootFpr = await fingerprint(hexDecode(c.root_hex ?? c.root))
        if (rootFpr !== c.root_fpr) throw new Error(`root_fpr mismatch: ${rootFpr} != ${c.root_fpr}`)
      }
      if ((c.root_sig_b64u ?? c.sig_b64u ?? c.sig_b64 ?? c.root_sig) !== undefined) {
        const sigOk = verifyRootSig({
          rootHex: c.root_hex ?? c.root,
          epoch: c.epoch,
          sigB64: c.root_sig_b64u ?? c.sig_b64u ?? c.sig_b64 ?? c.root_sig,
          signPubB64: c.sign_pub_b64u ?? c.sign_pub_b64 ?? c.sign_pub,
        })
        if (!sigOk) throw new Error('verifyRootSig returned false')
      }
      return
    }
    case 'root_sig':
    case 'verify_root_sig': {
      const ok = verifyRootSig({
        rootHex: c.root_hex ?? c.root,
        epoch: c.epoch,
        sigB64: c.root_sig_b64u ?? c.sig_b64u ?? c.sig_b64 ?? c.root_sig,
        signPubB64: c.sign_pub_b64u ?? c.sign_pub_b64 ?? c.sign_pub,
      })
      if (!ok) throw new Error('verifyRootSig returned false')
      return
    }
    case 'shamir': {
      const shares = c.subset_shares_b64u ?? c.shares_b64u
      const combined = shamirCombine(shares)
      assertBytesMatch(combined, c, 'secret')
      assertBytesMatch(combined, c, 'combined')
      return
    }
    case 'fingerprint': {
      const fpr = await fingerprint(bytesFrom(c, 'data'))
      if (fpr !== c.fingerprint) throw new Error(`fingerprint mismatch: got ${fpr} expected ${c.fingerprint}`)
      return
    }
    default:
      throw new Error(`Unknown vector kind: ${c.kind}`)
  }
}

let pass = 0
let fail = 0
for (const c of cases) {
  const expectFail = c.expect === 'fail'
  try {
    await runCase(c)
    if (expectFail) {
      console.log(`FAIL ${c.name} (${c.kind}): expected failure, but succeeded`)
      fail++
    } else {
      console.log(`PASS ${c.name} (${c.kind})`)
      pass++
    }
  } catch (err) {
    if (expectFail) {
      console.log(`PASS ${c.name} (${c.kind}): rejected as expected (${err.message})`)
      pass++
    } else {
      console.log(`FAIL ${c.name} (${c.kind}): ${err.message}`)
      fail++
    }
  }
}

console.log(`\nSUMMARY: PASS ${pass} / FAIL ${fail}`)
process.exit(fail ? 1 : 0)
