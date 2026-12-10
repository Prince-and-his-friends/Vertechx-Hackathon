import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import CenterPWA, {
  formatTimerHMS,
  measureReleaseInput,
  stripSmsPrefix,
  validateCenterCardPayload,
  verifyPackageSet,
} from '../pages/CenterPWA.jsx'
import {
  checkPin,
  getCenterCard,
  getPackage,
  getPins,
  getReceipts,
  getTimer,
  resetSession,
  saveCenterCard,
  savePackage,
  savePins,
  saveReceipts,
  saveTimer,
  setPinHash,
} from './offlineStore.js'
import { b64uEncode, hexEncode, pubFromSeed } from './webcrypto.js'

const store = new Map()
if (typeof globalThis.sessionStorage === 'undefined') {
  globalThis.sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  }
}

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

function installMemoryIndexedDb() {
  const dbs = new Map()
  const makeReq = () => ({ result: undefined, error: null, onsuccess: null, onerror: null, oncomplete: null, onupgradeneeded: null })

  globalThis.indexedDB = {
    open(dbName) {
      const req = makeReq()
      queueMicrotask(() => {
        let stores = dbs.get(dbName)
        const isNew = !stores
        if (!stores) {
          stores = new Map()
          dbs.set(dbName, stores)
        }
        const dbObj = {
          onclose: null,
          createObjectStore(storeName) {
            if (!stores.has(storeName)) stores.set(storeName, new Map())
          },
          transaction(storeName) {
            const map = stores.get(storeName) || new Map()
            stores.set(storeName, map)
            const tx = { oncomplete: null, onerror: null, onabort: null }
            tx.objectStore = () => ({
              transaction: tx,
              get(k) {
                const r = makeReq()
                r.result = map.get(k)
                queueMicrotask(() => {
                  if (typeof r.onsuccess === 'function') r.onsuccess.call(r)
                })
                return r
              },
              put(v, k) {
                map.set(k, structuredClone(v))
                queueMicrotask(() => {
                  if (typeof tx.oncomplete === 'function') tx.oncomplete.call(tx)
                })
              },
              delete(k) {
                map.delete(k)
                queueMicrotask(() => {
                  if (typeof tx.oncomplete === 'function') tx.oncomplete.call(tx)
                })
              },
            })
            return tx
          },
        }
        req.result = dbObj
        if (isNew && typeof req.onupgradeneeded === 'function') {
          req.onupgradeneeded.call(req)
        }
        if (typeof req.onsuccess === 'function') {
          req.onsuccess.call(req)
        }
      })
      return req
    },
  }
}

describe('CenterPWA rendering and helpers', () => {
  test('renders valid and invalid center routes cleanly', () => {
    const html401 = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/center/401']}>
        <Routes>
          <Route path="/center/:id" element={<CenterPWA />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(html401).toContain('Center PWA · Center 401')
    expect(html401).toContain('CENTER 401')
    expect(html401).toContain('Center 401 (Offline)')

    const htmlBad = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/center/999']}>
        <Routes>
          <Route path="/center/:id" element={<CenterPWA />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(htmlBad).toContain('BAD_CENTER')
  })

  test('validates center card JSON, center id, and 32-byte F', () => {
    const f = b64uEncode(new Uint8Array(32).fill(0x21))
    expect(validateCenterCardPayload(JSON.stringify({ t: 'center', e: 2, c: 401, f }), 401).ok).toBe(true)
    expect(validateCenterCardPayload(JSON.stringify({ t: 'center', e: 2, c: 7, f }), 401).code).toBe('CENTER_MISMATCH')
    expect(validateCenterCardPayload(JSON.stringify({ t: 'trustee', e: 2, c: 401, f }), 401).code).toBe('BAD_CARD')
    expect(validateCenterCardPayload(JSON.stringify({ t: 'center', e: 2, c: 401, f: 'abc' }), 401).code).toBe('BAD_CARD')
    expect(validateCenterCardPayload('not-json', 401).code).toBe('BAD_CARD')
  })

  test('measures release token, GP1 SMS, and voice byte budgets accurately', () => {
    const tok155 = b64uEncode(new Uint8Array(116).fill(0xab))
    expect(tok155.length).toBe(155)
    expect(measureReleaseInput('token', tok155)).toMatchObject({ bytes: 116, chars: 155, limit: 200 })
    expect(stripSmsPrefix(`GP1 ${tok155}`)).toBe(tok155)
    expect(measureReleaseInput('token', `GP1 ${tok155}`)).toMatchObject({ bytes: 116, chars: 155, limit: 200 })
    expect(measureReleaseInput('voice', '040S20AMG-57YJG5EBC-551PEWX3S-CTZSTM4H3')).toMatchObject({
      bytes: 20,
      chars: 36,
      limit: 200,
    })
    expect(formatTimerHMS(10800)).toBe('03:00:00')
  })

  test('verifies v1 and v2 Merkle proofs and root signature offline', async () => {
    const epoch = 5
    const center = 401
    const idx1 = 400
    const idx2 = 900
    const ct1 = new TextEncoder().encode('ct-v1-401')
    const ct2 = new TextEncoder().encode('ct-v2-401')
    const comp1 = sha256(new TextEncoder().encode('comp1'))
    const comp2 = sha256(new TextEncoder().encode('comp2'))
    const pad = sha256(concatU8(new Uint8Array([0x02]), new TextEncoder().encode('EMPTY')))

    const leaves = Array.from({ length: 1024 }, (_, idx) => {
      if (idx === idx1) return sha256(concatU8(new Uint8Array([0x00]), u32be(epoch), u16be(center), new Uint8Array([1]), comp1, sha256(ct1)))
      if (idx === idx2) return sha256(concatU8(new Uint8Array([0x00]), u32be(epoch), u16be(center), new Uint8Array([2]), comp2, sha256(ct2)))
      return idx >= 1000 ? pad : sha256(u32be(idx))
    })

    const levels = [leaves]
    let cur = leaves
    while (cur.length > 1) {
      const next = []
      for (let i = 0; i < cur.length; i += 2) {
        next.push(sha256(concatU8(new Uint8Array([0x01]), cur[i], cur[i + 1])))
      }
      levels.push(next)
      cur = next
    }
    const root = cur[0]
    const rootHex = hexEncode(root)
    const proofFor = (idx) => {
      const p = []
      let pos = idx
      for (let h = 0; h < 10; h++) {
        p.push(hexEncode(levels[h][pos ^ 1]))
        pos >>= 1
      }
      return p
    }

    const signSeed = new Uint8Array(32).fill(0x5c)
    const signPub = pubFromSeed(signSeed)
    const rootSig = ed25519.sign(concatU8(new TextEncoder().encode('GHOST-ROOT-V1'), u32be(epoch), root), signSeed)

    const pins = {
      epoch,
      root: rootHex,
      root_sig: b64uEncode(rootSig),
      sign_pub: b64uEncode(signPub),
    }
    const pkgBundle = {
      epoch,
      center,
      packages: [
        { version: 1, ct_blob: b64uEncode(ct1), comp_hash: hexEncode(comp1), leaf_index: idx1, proof: proofFor(idx1) },
        { version: 2, ct_blob: b64uEncode(ct2), comp_hash: hexEncode(comp2), leaf_index: idx2, proof: proofFor(idx2) },
      ],
    }

    const okRes = await verifyPackageSet(pkgBundle, pins, center)
    expect(okRes.ok).toBe(true)
    expect(okRes.versionsOk).toEqual({ 1: true, 2: true })

    // Tampered ciphertext on v2 must fail offline verification
    const badPkg = {
      ...pkgBundle,
      packages: [pkgBundle.packages[0], { ...pkgBundle.packages[1], ct_blob: b64uEncode(new Uint8Array([9, 9, 9])) }],
    }
    const badRes = await verifyPackageSet(badPkg, pins, center)
    expect(badRes.ok).toBe(false)
    expect(badRes.versionsOk).toEqual({ 1: true, 2: false })
  })

  test('offlineStore hashes PINs, blocks plaintext questions, and preserves package on resetSession', async () => {
    installMemoryIndexedDb()

    await setPinHash('4242')
    expect(await checkPin('4242')).toBe(true)
    expect(await checkPin('9999')).toBe(false)

    await expect(savePackage({ packages: [{ version: 1, questions: [{ pos: 1 }] }] })).rejects.toThrow(/plaintext/i)

    await saveCenterCard({ t: 'center', e: 1, c: 401, f: 'abc' })
    await savePins({ epoch: 1, root: '00'.repeat(32) })
    await savePackage({ epoch: 1, center: 401, packages: [{ version: 1, ct_blob: 'AA', wrapped_dek: 'BB' }] })
    await saveTimer({ epoch: 1, center: 401, unlockWallMs: 1000 })
    await saveReceipts([{ nonce: 'n1', unlock_ts: 1, code_type: 'qr', reopens: [], synced: false }])

    await resetSession()
    expect(await getTimer()).toBeNull()
    expect(await getReceipts()).toEqual([])
    expect((await getCenterCard()).c).toBe(401)
    expect((await getPins()).epoch).toBe(1)
    expect((await getPackage()).packages.length).toBe(1)
  })
})
