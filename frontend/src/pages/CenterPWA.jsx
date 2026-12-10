// Owner: Bhavaneeth. Offline-capable Center PWA (/center/:id): onboarding, sync, unlock, RAM-only render, timer & receipts.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { sha256 } from '@noble/hashes/sha2.js'
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  CloudDownload,
  KeyRound,
  Lock,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldX,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { ByteMeter } from '../components/ByteMeter.jsx'
import { Countdown } from '../components/Countdown.jsx'
import { ErrorBanner } from '../components/ErrorBanner.jsx'
import { GlassCard } from '../components/GlassCard.jsx'
import { HashText } from '../components/HashText.jsx'
import { Modal } from '../components/Modal.jsx'
import { NavShell } from '../components/NavShell.jsx'
import { StatusBadge } from '../components/StatusBadge.jsx'
import { fetchToken, postReceipts, sync } from '../lib/centerApi.js'
import {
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
  checkPin,
} from '../lib/offlineStore.js'
import { startScan } from '../lib/qrScan.js'
import {
  b64uDecode,
  decodeVoiceCode,
  fingerprint,
  hexDecode,
  hexEncode,
  openPaper,
  parseToken,
  seatCode,
  verifyMerkle,
  verifyRootSig,
  verifyToken,
} from '../lib/webcrypto.js'

const EXAM_DURATION_S = 180 * 60
const OPTION_LETTERS = ['A', 'B', 'C', 'D']

export function formatTimerHMS(seconds) {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  return [h, m, rem].map((v) => String(v).padStart(2, '0')).join(':')
}

export function stripSmsPrefix(text) {
  const trimmed = String(text || '').trim()
  return /^GP1\s+/i.test(trimmed) ? trimmed.replace(/^GP1\s+/i, '').trim() : trimmed
}

export function measureReleaseInput(mode, value) {
  const trimmed = String(value || '').trim()
  if (!trimmed) {
    return mode === 'voice'
      ? { bytes: 0, limit: 200, chars: 0, label: 'Voice code (target 20 B / 36 chars)' }
      : { bytes: 0, limit: 200, chars: 0, label: 'Release token (target 116 B / 155 chars)' }
  }
  if (mode === 'voice') {
    const compact = trimmed.toUpperCase().replace(/[\s-]+/g, '')
    const bytes = Math.floor((compact.length * 5) / 8)
    return {
      bytes: compact.length === 36 ? 20 : bytes,
      limit: 200,
      chars: compact.length,
      label: 'Voice code (20 B / 36 chars)',
    }
  }
  const core = stripSmsPrefix(trimmed)
  let bytes = new TextEncoder().encode(core).length
  try {
    bytes = b64uDecode(core).length
  } catch {
    // Keep UTF-8 estimate while user is mid-paste
  }
  return {
    bytes,
    limit: 200,
    chars: core.length,
    label: 'Offline release token (116 B raw / 155 chars)',
  }
}

export function validateCenterCardPayload(rawText, expectedCenterId) {
  let parsed
  try {
    parsed = JSON.parse(String(rawText || '').trim())
  } catch {
    return { ok: false, code: 'BAD_CARD', message: 'Center card payload is not valid JSON.' }
  }
  if (parsed?.t !== 'center' || !parsed?.f || parsed?.c == null) {
    return { ok: false, code: 'BAD_CARD', message: 'Not a center card QR payload (expected t:"center", c, f).' }
  }
  if (Number(parsed.c) !== Number(expectedCenterId)) {
    return {
      ok: false,
      code: 'CENTER_MISMATCH',
      message: `Center mismatch: scanned card is for Center ${parsed.c}, not Center ${expectedCenterId}.`,
    }
  }
  try {
    if (b64uDecode(parsed.f).length !== 32) throw new Error('bad length')
  } catch {
    return { ok: false, code: 'BAD_CARD', message: 'Center secret F must be 32 Base64URL bytes.' }
  }
  return { ok: true, card: parsed }
}

export async function verifyPackageSet(pkgBundle, pins, centerId) {
  if (!pkgBundle?.packages?.length || !pins?.root || !pins?.root_sig || !pins?.sign_pub) {
    return { ok: false, rootSigOk: false, rootFpr: '', versionsOk: {}, reason: 'No package synced yet' }
  }
  const rootSigOk = verifyRootSig({
    rootHex: pins.root,
    epoch: Number(pins.epoch),
    sigB64: pins.root_sig,
    signPubB64: pins.sign_pub,
  })
  let rootFpr = ''
  try {
    rootFpr = await fingerprint(hexDecode(pins.root))
  } catch {
    rootFpr = ''
  }
  const versionsOk = {}
  for (const pkg of pkgBundle.packages) {
    const expectedIdx = (Number(pkg.version) - 1) * 500 + (centerId - 1)
    const idxOk = Number(pkg.leaf_index) === expectedIdx
    const merkleOk = idxOk && await verifyMerkle({
      epoch: Number(pins.epoch),
      center: centerId,
      ver: Number(pkg.version),
      compHashHex: pkg.comp_hash,
      ctBlob: pkg.ct_blob,
      index: Number(pkg.leaf_index),
      proofHex: pkg.proof,
      rootHex: pins.root,
    })
    versionsOk[Number(pkg.version)] = Boolean(merkleOk)
  }
  const bothOk = rootSigOk && Boolean(versionsOk[1]) && Boolean(versionsOk[2])
  return {
    ok: bothOk,
    rootSigOk,
    rootFpr,
    versionsOk,
    reason: bothOk ? '' : 'Signature or Merkle proof check failed',
  }
}

export default function CenterPWA() {
  const { id } = useParams()
  const centerId = Number(id)
  const validCenterId = Number.isInteger(centerId) && centerId >= 1 && centerId <= 500

  const [online, setOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true))
  const [loadingVault, setLoadingVault] = useState(true)
  const [card, setCard] = useState(null)
  const [pins, setPins] = useState(null)
  const [pkgBundle, setPkgBundle] = useState(null)
  const [pkgCheck, setPkgCheck] = useState({ ok: false, rootSigOk: false, rootFpr: '', versionsOk: {}, reason: '' })
  const [timerState, setTimerState] = useState(null)
  const [receipts, setReceipts] = useState([])
  const [locked, setLocked] = useState(false)

  // Onboarding / restore
  const [cardJsonInput, setCardJsonInput] = useState('')
  const [pinInput, setPinInput] = useState('')
  const [pinConfirmInput, setPinConfirmInput] = useState('')
  const [scanTarget, setScanTarget] = useState('') // 'card' | 'token' | ''
  const [restoreOpen, setRestoreOpen] = useState(false)

  // Unlock inputs
  const [unlockTab, setUnlockTab] = useState('token') // 'token' | 'voice'
  const [tokenInput, setTokenInput] = useState('')
  const [voiceInput, setVoiceInput] = useState('')
  const [unlockError, setUnlockError] = useState(null)
  const [serverCountdown, setServerCountdown] = useState(null)

  // RAM-only decrypted exam paper (never written to IndexedDB / localStorage / Cache)
  const [paper, setPaper] = useState(null)
  const [seatCount, setSeatCount] = useState(1)
  const [activeSeat, setActiveSeat] = useState(1)
  const [questionRange, setQuestionRange] = useState([1, 30])

  // Lock screen & Reset modals
  const [unlockPinInput, setUnlockPinInput] = useState('')
  const [resetModalOpen, setResetModalOpen] = useState(false)
  const [resetPinInput, setResetPinInput] = useState('')

  // Status / busy
  const [busy, setBusy] = useState('')
  const [bannerError, setBannerError] = useState(null)
  const [notice, setNotice] = useState('')

  // Timer tracking refs
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [perfStartMs] = useState(() => (typeof performance !== 'undefined' ? performance.now() : 0))
  const timerRef = useRef(null)
  const stopScanRef = useRef(null)

  useEffect(() => {
    timerRef.current = timerState
  }, [timerState])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onOnline = () => setOnline(true)
    const onOffline = () => setOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  const stopActiveScan = useCallback(async () => {
    if (stopScanRef.current) {
      const fn = stopScanRef.current
      stopScanRef.current = null
      try {
        await fn()
      } catch {
        // ignore stop failure
      }
    }
    setScanTarget('')
  }, [])

  useEffect(() => () => { stopActiveScan() }, [stopActiveScan])

  // Load vault state on route change
  useEffect(() => {
    let cancelled = false
    setPaper(null)
    setUnlockError(null)
    setBannerError(null)
    setNotice('')
    setServerCountdown(null)

    if (!validCenterId || typeof indexedDB === 'undefined') {
      setLoadingVault(false)
      return undefined
    }

    ;(async () => {
      try {
        const [savedCard, savedPins, savedPkg, savedTimer, savedReceipts] = await Promise.all([
          getCenterCard(),
          getPins(),
          getPackage(),
          getTimer(),
          getReceipts(),
        ])
        if (cancelled) return

        const matchingCard = savedCard && Number(savedCard.c) === centerId ? savedCard : null
        const cardEpoch = matchingCard ? Number(matchingCard.e) : null
        const matchingPkg =
          matchingCard && savedPkg && Number(savedPkg.center) === centerId && Number(savedPkg.epoch) === cardEpoch
            ? savedPkg
            : null
        const matchingPins =
          matchingPkg && savedPins && Number(savedPins.epoch) === cardEpoch ? savedPins : null

        setCard(matchingCard)
        setPins(matchingPins)
        setPkgBundle(matchingPkg)
        setReceipts(Array.isArray(savedReceipts) ? savedReceipts : [])

        if (matchingCard && matchingPkg && matchingPins) {
          const check = await verifyPackageSet(matchingPkg, matchingPins, centerId)
          if (!cancelled) setPkgCheck(check)
        } else {
          setPkgCheck({ ok: false, rootSigOk: false, rootFpr: '', versionsOk: {}, reason: '' })
        }

        if (
          matchingCard &&
          savedTimer &&
          Number(savedTimer.center) === centerId &&
          Number(savedTimer.epoch) === cardEpoch &&
          !savedTimer.cleared
        ) {
          const reopenTs = Math.floor(Date.now() / 1000)
          const lastCkpt = Math.floor((savedTimer.lastWallMs || savedTimer.unlockWallMs) / 1000)
          const reopenEntry = { ts: reopenTs, last_checkpoint: lastCkpt }
          const clockWarnings = Array.isArray(savedTimer.clockWarnings) ? [...savedTimer.clockWarnings] : []
          if (Date.now() + 2000 < (savedTimer.lastWallMs || 0)) {
            clockWarnings.push({ ts: reopenTs, deltaMs: Date.now() - savedTimer.lastWallMs })
          }
          const updatedTimer = {
            ...savedTimer,
            baseMonotonicMs: savedTimer.monotonicAccumMs || 0,
            lastWallMs: Math.max(Date.now(), savedTimer.lastWallMs || 0),
            reopens: [...(savedTimer.reopens || []), reopenEntry],
            clockWarnings,
          }
          await saveTimer(updatedTimer)
          if (Array.isArray(savedReceipts) && savedReceipts.length > 0) {
            const nextReceipts = [...savedReceipts]
            const last = { ...nextReceipts[nextReceipts.length - 1] }
            last.reopens = [...(last.reopens || []), reopenEntry]
            last.synced = false
            nextReceipts[nextReceipts.length - 1] = last
            await saveReceipts(nextReceipts)
            if (!cancelled) setReceipts(nextReceipts)
          }
          if (!cancelled) {
            setTimerState(updatedTimer)
            setSeatCount(updatedTimer.seatCount || 1)
            setLocked(true)
          }
        } else {
          setTimerState(null)
          setLocked(false)
        }
      } catch (err) {
        if (!cancelled) setBannerError({ code: 'VAULT_ERROR', message: err.message })
      } finally {
        if (!cancelled) setLoadingVault(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [centerId, validCenterId])

  // Exam timer tick (1s display) and checkpoint every 10s
  useEffect(() => {
    if (!timerState || timerState.cleared) return undefined
    const tickId = setInterval(() => setNowMs(Date.now()), 1000)
    const ckptId = setInterval(() => {
      const cur = timerRef.current
      if (!cur || cur.cleared) return
      const now = Date.now()
      const monotonicNow = typeof performance !== 'undefined' ? performance.now() : 0
      const deltaMonotonic = Math.max(0, monotonicNow - perfStartMs)
      const clockWarnings = Array.isArray(cur.clockWarnings) ? [...cur.clockWarnings] : []
      if (now + 2000 < (cur.lastWallMs || 0)) {
        clockWarnings.push({ ts: Math.floor(now / 1000), deltaMs: now - cur.lastWallMs })
      }
      const next = {
        ...cur,
        monotonicAccumMs: Math.max(cur.monotonicAccumMs || 0, (cur.baseMonotonicMs || 0) + deltaMonotonic),
        lastWallMs: Math.max(now, cur.lastWallMs || 0),
        clockWarnings,
      }
      setTimerState(next)
      saveTimer(next).catch(() => {})
    }, 10000)
    return () => {
      clearInterval(tickId)
      clearInterval(ckptId)
    }
  }, [timerState?.unlockWallMs, timerState?.cleared, perfStartMs])

  const elapsedSec = useMemo(() => {
    if (!timerState) return 0
    const wallElapsed = Math.max(0, nowMs - timerState.unlockWallMs)
    const perfDelta = typeof performance !== 'undefined' ? Math.max(0, performance.now() - perfStartMs) : 0
    const monotonicTotal = Math.max(timerState.monotonicAccumMs || 0, (timerState.baseMonotonicMs || 0) + perfDelta)
    return Math.floor(Math.max(wallElapsed, monotonicTotal) / 1000)
  }, [timerState, nowMs, perfStartMs])

  const remainingSec = Math.max(0, EXAM_DURATION_S - elapsedSec)

  const currentSeatCode = useMemo(() => {
    if (!card?.f || !paper) return ''
    try {
      return seatCode(card.f, activeSeat)
    } catch {
      return ''
    }
  }, [card?.f, paper, activeSeat])

  const payloadMeter = useMemo(
    () => measureReleaseInput(unlockTab, unlockTab === 'voice' ? voiceInput : tokenInput),
    [unlockTab, voiceInput, tokenInput],
  )

  const startScanner = async (target, onDecoded) => {
    setBannerError(null)
    await stopActiveScan()
    setScanTarget(target)
    try {
      // Wait one animation frame for the scan box element to mount
      await new Promise((r) => setTimeout(r, 40))
      const stopFn = await startScan(`center-qr-reader-${target}`, async (text) => {
        await stopActiveScan()
        await onDecoded(text)
      })
      stopScanRef.current = stopFn
    } catch (err) {
      setScanTarget('')
      setBannerError({
        code: 'CAMERA_UNAVAILABLE',
        message: `Camera scanner could not start (${err?.message || 'HTTPS or camera permission required'}). You can paste the JSON or token directly.`,
      })
    }
  }

  const handleOnboard = async (rawCardOverride) => {
    setBannerError(null)
    setNotice('')
    const validation = validateCenterCardPayload(rawCardOverride ?? cardJsonInput, centerId)
    if (!validation.ok) {
      setBannerError({ code: validation.code, message: validation.message })
      return
    }
    const parsed = validation.card
    if (!pinInput || pinInput.length < 4) {
      setBannerError({ code: 'BAD_PIN', message: 'Enter a center PIN of at least 4 characters.' })
      return
    }
    if (pinInput !== pinConfirmInput) {
      setBannerError({ code: 'BAD_PIN', message: 'PIN entries do not match.' })
      return
    }

    setBusy('onboard')
    try {
      const epochChanged = card && Number(parsed.e) !== Number(card.e)
      await setPinHash(pinInput)
      await saveCenterCard(parsed)
      if (restoreOpen || epochChanged) {
        await Promise.all([resetSession(), savePins(null), savePackage(null)])
        setTimerState(null)
        setReceipts([])
        setPaper(null)
        setPins(null)
        setPkgBundle(null)
        setPkgCheck({ ok: false, rootSigOk: false, rootFpr: '', versionsOk: {}, reason: '' })
        setRestoreOpen(false)
      }
      setCard(parsed)
      setPinInput('')
      setPinConfirmInput('')
      setCardJsonInput('')
      setNotice(`Center ${centerId} onboarded for epoch ${parsed.e}. Sync package & pins while online.`)
    } catch (err) {
      setBannerError({ code: 'ONBOARD_FAILED', message: err.message })
    } finally {
      setBusy('')
    }
  }

  const handleSync = async () => {
    setBannerError(null)
    setNotice('')
    setBusy('sync')
    try {
      const data = await sync(centerId)
      const bundle = { epoch: data.epoch, center: data.center, mode: data.mode, packages: data.packages }
      await Promise.all([savePins(data.pins), savePackage(bundle)])
      setPins(data.pins)
      setPkgBundle(bundle)
      const check = await verifyPackageSet(bundle, data.pins, centerId)
      setPkgCheck(check)
      setNotice(
        check.ok
          ? `Synced epoch ${data.epoch} (${data.mode}) and verified v1 & v2 offline Merkle proofs.`
          : 'Synced package, but offline verification failed!',
      )
    } catch (err) {
      setBannerError(err)
    } finally {
      setBusy('')
    }
  }

  const recordUnlockAndRender = async ({ openedPaper, version, codeType, nonceHex }) => {
    const unlockMs = Date.now()
    const unlockSec = Math.floor(unlockMs / 1000)
    const activeTimer =
      timerState && !timerState.cleared && Number(timerState.epoch) === Number(pins.epoch)
        ? timerState
        : null
    const nextTimer = activeTimer
      ? { ...activeTimer, version, seatCount }
      : {
          epoch: pins.epoch,
          center: centerId,
          version,
          unlockWallMs: unlockMs,
          unlockEpochSec: unlockSec,
          baseMonotonicMs: 0,
          monotonicAccumMs: 0,
          lastWallMs: unlockMs,
          reopens: [],
          clockWarnings: [],
          seatCount,
          cleared: false,
        }
    const alreadyLogged = receipts.some((r) => r.nonce === nonceHex)
    const nextReceipts = alreadyLogged
      ? receipts
      : [
          ...receipts,
          {
            nonce: nonceHex,
            unlock_ts: unlockSec,
            code_type: codeType,
            reopens: [],
            synced: false,
          },
        ]
    await Promise.all([saveTimer(nextTimer), saveReceipts(nextReceipts)])
    setTimerState(nextTimer)
    setReceipts(nextReceipts)
    setLocked(false)
    setPaper(openedPaper)
    setQuestionRange([1, Math.min(30, openedPaper.questions?.length || 90)])

    // Best-effort online receipt sync without blocking offline unlock
    if (online) {
      try {
        const clean = nextReceipts.map(({ nonce, unlock_ts, code_type, reopens }) => ({
          nonce,
          unlock_ts,
          code_type,
          reopens,
        }))
        await postReceipts(centerId, clean)
        const syncedList = nextReceipts.map((r) => ({ ...r, synced: true }))
        await saveReceipts(syncedList)
        setReceipts(syncedList)
      } catch {
        // Remains queued in IndexedDB until online
      }
    }
  }

  // Best-effort background receipt sync whenever device returns online
  useEffect(() => {
    if (!online || locked || !card || !validCenterId) return undefined
    if (!receipts.some((r) => !r.synced)) return undefined
    let cancelled = false
    ;(async () => {
      try {
        const clean = receipts.map(({ nonce, unlock_ts, code_type, reopens }) => ({
          nonce,
          unlock_ts,
          code_type,
          reopens: reopens || [],
        }))
        await postReceipts(centerId, clean)
        const syncedList = receipts.map((r) => ({ ...r, synced: true }))
        await saveReceipts(syncedList)
        if (!cancelled) setReceipts(syncedList)
      } catch {
        // Retry on next manual sync or online event
      }
    })()
    return () => {
      cancelled = true
    }
  }, [online, locked, card, validCenterId, centerId, receipts])

  const unlockWithToken = async (rawToken, sourceType = 'sms') => {
    setUnlockError(null)
    setServerCountdown(null)
    setNotice('')
    if (!card || !pins || !pkgBundle) {
      setUnlockError({ kind: 'INVALID_CODE', message: 'Onboard center card and sync package before unlocking.' })
      return
    }
    const stripped = stripSmsPrefix(rawToken)
    const codeType = sourceType === 'qr' ? 'qr' : sourceType === 'online' ? 'online' : 'sms'

    // CONTRACT §6 strict check order:
    // 1. Length 116 & version 0x01
    let parsed
    try {
      parsed = parseToken(stripped)
    } catch (err) {
      setUnlockError({ kind: 'INVALID_CODE', message: `Invalid code (${err.message}).` })
      return
    }
    // 2. Epoch equals pinned epoch
    if (parsed.epoch !== Number(pins.epoch)) {
      setUnlockError({
        kind: 'INVALID_CODE',
        message: `Invalid code: token epoch ${parsed.epoch} does not match pinned epoch ${pins.epoch}.`,
      })
      return
    }
    // 3. Center equals own id
    if (parsed.center !== centerId) {
      setUnlockError({
        kind: 'INVALID_CODE',
        message: `Invalid code: token is for Center ${parsed.center}, not Center ${centerId}.`,
      })
      return
    }
    // 4. Version is 1 or 2
    if (parsed.ver !== 1 && parsed.ver !== 2) {
      setUnlockError({ kind: 'INVALID_CODE', message: `Invalid code: unsupported version ${parsed.ver}.` })
      return
    }
    // 5. Bundle prefix equals SHA256(ct_blob)[0:12]
    const pkg = pkgBundle.packages?.find((p) => Number(p.version) === parsed.ver)
    if (!pkg) {
      setUnlockError({ kind: 'INVALID_CODE', message: `Invalid code: no synced package for v${parsed.ver}.` })
      return
    }
    try {
      const ctHashPrefix = sha256(b64uDecode(pkg.ct_blob)).subarray(0, 12)
      if (hexEncode(parsed.bundlePrefix) !== hexEncode(ctHashPrefix)) {
        setUnlockError({
          kind: 'INVALID_CODE',
          message: 'Invalid code: token bundle hash prefix does not match synced package.',
        })
        return
      }
    } catch {
      setUnlockError({ kind: 'INVALID_CODE', message: 'Invalid code: could not verify synced package hash.' })
      return
    }
    // 6. Signature verifies against pinned sign_pub
    if (!verifyToken(parsed, pins.sign_pub)) {
      setUnlockError({ kind: 'INVALID_CODE', message: 'Invalid code: Ed25519 signature check failed.' })
      return
    }

    // 7. Unwrap DEK & decrypt paper in RAM
    setBusy('unlock')
    try {
      const opened = await openPaper({
        F: card.f,
        seed2: parsed.seed2,
        epoch: Number(pins.epoch),
        center: centerId,
        ver: parsed.ver,
        ctBlob: pkg.ct_blob,
        wrappedDek: pkg.wrapped_dek,
      })
      await recordUnlockAndRender({
        openedPaper: opened,
        version: parsed.ver,
        codeType,
        nonceHex: hexEncode(parsed.nonce),
      })
      setTokenInput('')
    } catch {
      setUnlockError({
        kind: 'UNWRAP_FAILED',
        message: "Code doesn't open this center's paper",
      })
    } finally {
      setBusy('')
    }
  }

  const unlockWithVoice = async () => {
    setUnlockError(null)
    setServerCountdown(null)
    setNotice('')
    if (!card || !pins || !pkgBundle) {
      setUnlockError({ kind: 'INVALID_CODE', message: 'Onboard center card and sync package before unlocking.' })
      return
    }
    let decoded
    try {
      decoded = decodeVoiceCode(voiceInput)
    } catch (err) {
      setUnlockError({ kind: 'INVALID_CODE', message: `Invalid code (${err.message}).` })
      return
    }
    if (decoded.center !== centerId || (decoded.ver !== 1 && decoded.ver !== 2)) {
      setUnlockError({
        kind: 'INVALID_CODE',
        message: `Invalid code: voice payload is for Center ${decoded.center} v${decoded.ver}, expected Center ${centerId}.`,
      })
      return
    }
    const pkg = pkgBundle.packages?.find((p) => Number(p.version) === decoded.ver)
    if (!pkg) {
      setUnlockError({ kind: 'INVALID_CODE', message: `Invalid code: no synced package for v${decoded.ver}.` })
      return
    }

    setBusy('unlock')
    try {
      const opened = await openPaper({
        F: card.f,
        seed2: decoded.seed2,
        epoch: Number(pins.epoch),
        center: centerId,
        ver: decoded.ver,
        ctBlob: pkg.ct_blob,
        wrappedDek: pkg.wrapped_dek,
      })
      const randNonce = new Uint8Array(8)
      globalThis.crypto.getRandomValues(randNonce)
      await recordUnlockAndRender({
        openedPaper: opened,
        version: decoded.ver,
        codeType: 'voice',
        nonceHex: hexEncode(randNonce),
      })
      setVoiceInput('')
    } catch {
      setUnlockError({
        kind: 'UNWRAP_FAILED',
        message: "Code doesn't open this center's paper",
      })
    } finally {
      setBusy('')
    }
  }

  const handleFetchFromServer = async () => {
    setUnlockError(null)
    setServerCountdown(null)
    setNotice('')
    if (!pins?.epoch) {
      setUnlockError({ kind: 'INVALID_CODE', message: 'Sync package & pins before requesting release from server.' })
      return
    }
    setBusy('fetch-release')
    try {
      const res = await fetchToken(pins.epoch, centerId)
      setTokenInput(res.token)
      await unlockWithToken(res.token, 'online')
    } catch (err) {
      if (err.code === 'RELEASE_NOT_BEFORE_T0' || err.code === 'NOT_RELEASED') {
        setServerCountdown({
          code: err.code,
          t0: err.extra?.t0 ?? pins.t0,
          serverTime: err.extra?.server_time ?? Math.floor(Date.now() / 1000),
          message: err.message,
        })
      } else {
        setUnlockError({ kind: 'INVALID_CODE', message: err.message || 'Server release request failed.' })
      }
    } finally {
      setBusy('')
    }
  }

  const handleSyncReceipts = async () => {
    setBannerError(null)
    setBusy('receipts')
    try {
      const clean = receipts.map(({ nonce, unlock_ts, code_type, reopens }) => ({
        nonce,
        unlock_ts,
        code_type,
        reopens: reopens || [],
      }))
      const res = await postReceipts(centerId, clean)
      const synced = receipts.map((r) => ({ ...r, synced: true }))
      await saveReceipts(synced)
      setReceipts(synced)
      setNotice(`Synced ${res.stored} receipt(s) with HQ.`)
    } catch (err) {
      setBannerError(err)
    } finally {
      setBusy('')
    }
  }

  const handleUnlockPinScreen = async (e) => {
    e.preventDefault()
    setBannerError(null)
    const ok = await checkPin(unlockPinInput)
    if (!ok) {
      setBannerError({ code: 'BAD_PIN', message: 'Incorrect center PIN.' })
      return
    }
    setUnlockPinInput('')
    setLocked(false)
  }

  const handleResetSession = async () => {
    setBannerError(null)
    const ok = await checkPin(resetPinInput)
    if (!ok) {
      setBannerError({ code: 'BAD_PIN', message: 'Incorrect center PIN; session reset cancelled.' })
      return
    }
    await resetSession()
    setTimerState(null)
    setReceipts([])
    setPaper(null)
    setLocked(false)
    setResetPinInput('')
    setResetModalOpen(false)
    setNotice('Exam session timer and receipts cleared. Encrypted package and pins were kept.')
  }

  const unsyncedCount = receipts.filter((r) => !r.synced).length
  const totalQuestions = paper?.questions?.length || 0
  const visibleQuestions = useMemo(() => {
    if (!paper?.questions) return []
    const [lo, hi] = questionRange
    return paper.questions.filter((q) => q.pos >= lo && q.pos <= hi)
  }, [paper, questionRange])

  const rightMeta = (
    <div className="row-wrap">
      <StatusBadge
        label={online ? 'ONLINE' : 'AIRPLANE / OFFLINE'}
        tone={online ? 'green' : 'amber'}
        pulse={online}
      />
      <StatusBadge label={`CENTER ${validCenterId ? centerId : '?'}`} tone="cyan" />
    </div>
  )

  return (
    <NavShell rightMeta={rightMeta}>
      <div className="trustee-container stack-lg" style={{ maxWidth: paper ? 860 : 620 }}>
        <header className="stack-sm">
          <div className="row-between">
            <div>
              <h1 style={{ fontSize: 22 }}>Center PWA · Center {validCenterId ? centerId : id}</h1>
              <p className="card-subtitle">
                Offline-capable exam unlock, RAM-only paper rendering, and cryptographic verification.
              </p>
            </div>
            {card && (
              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setRestoreOpen((v) => !v)}
                >
                  <RefreshCw size={14} /> Restore from backup
                </button>
                {timerState && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-amber"
                      onClick={() => setLocked(true)}
                    >
                      <Lock size={14} /> Lock
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => setResetModalOpen(true)}
                    >
                      <RotateCcw size={14} /> Reset session
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="row-wrap">
            {[1, 7, 123, 401].map((cid) => (
              <Link
                key={cid}
                to={`/center/${cid}`}
                className={`btn btn-sm ${cid === centerId ? 'btn-primary' : 'btn-ghost'}`}
              >
                Center {cid}{cid === 401 ? ' (Offline)' : cid === 1 ? ' (Online)' : ''}
              </Link>
            ))}
          </div>

          <div className="row-wrap">
            {card && <StatusBadge label={`Epoch ${card.e}`} tone="violet" />}
            {pkgBundle && (
              <StatusBadge
                label={pkgCheck.ok ? 'Package verified offline' : 'Package unverified'}
                tone={pkgCheck.ok ? 'green' : 'red'}
              />
            )}
            {timerState && (
              <span className={`badge ${remainingSec > 0 ? 'badge-cyan' : 'badge-red'} font-mono`}>
                <Clock size={12} /> Elapsed {formatTimerHMS(elapsedSec)} · Left {formatTimerHMS(remainingSec)}
                {timerState.reopens?.length > 0 ? ` · ${timerState.reopens.length} reopen(s)` : ''}
              </span>
            )}
          </div>
        </header>

        {!validCenterId && (
          <ErrorBanner error={{ code: 'BAD_CENTER', message: `Invalid center route "${id}". Expected 1–500.` }} />
        )}

        <ErrorBanner error={bannerError} onDismiss={() => setBannerError(null)} />

        {notice && (
          <div className="banner banner-success" role="status">
            <div className="row-wrap">
              <CheckCircle2 size={18} />
              <span>{notice}</span>
            </div>
          </div>
        )}

        {timerState?.clockWarnings?.length > 0 && (
          <div className="banner banner-warn" role="alert">
            <div className="row-wrap">
              <AlertTriangle size={18} />
              <span>
                Backward wall-clock jump logged ({timerState.clockWarnings.length} event
                {timerState.clockWarnings.length > 1 ? 's' : ''}); monotonic timer enforced.
              </span>
            </div>
          </div>
        )}

        {/* Reopen / PIN Lock Screen */}
        {locked && (
          <GlassCard
            title="Center PIN Lock"
            subtitle="Reopen logged to exam timer & receipt. Enter center PIN to resume."
            icon={Lock}
            tone="danger"
          >
            <form className="stack-md" onSubmit={handleUnlockPinScreen}>
              <div>
                <label className="field-label" htmlFor="center-pin-unlock">
                  Center PIN
                </label>
                <input
                  id="center-pin-unlock"
                  type="password"
                  inputMode="numeric"
                  className="input"
                  value={unlockPinInput}
                  onChange={(e) => setUnlockPinInput(e.target.value)}
                  placeholder="Enter center PIN"
                  autoFocus
                />
              </div>
              <button type="submit" className="btn btn-primary btn-lg btn-block">
                <KeyRound size={16} /> Verify PIN & Resume Session
              </button>
            </form>
          </GlassCard>
        )}

        {/* 1. Onboarding or Restore */}
        {!loadingVault && validCenterId && (!card || restoreOpen) && !locked && (
          <GlassCard
            title={restoreOpen ? 'Restore Center From Backup Card' : '1. Center Onboarding'}
            subtitle={`Scan or paste the sealed center card for Center ${centerId} and set a local center PIN.`}
            icon={KeyRound}
          >
            <div className="stack-md">
              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => startScanner('card', (text) => {
                    setCardJsonInput(text)
                    const check = validateCenterCardPayload(text, centerId)
                    if (!check.ok) {
                      setBannerError({ code: check.code, message: check.message })
                      return
                    }
                    if (pinInput.length >= 4 && pinInput === pinConfirmInput) {
                      handleOnboard(text)
                    } else {
                      setNotice(`Card QR scanned for Center ${check.card.c} (epoch ${check.card.e}). Set and confirm your center PIN below, then tap Save.`)
                    }
                  })}
                >
                  <Camera size={16} /> Scan Center Card QR
                </button>
                {scanTarget === 'card' && (
                  <button type="button" className="btn btn-ghost" onClick={stopActiveScan}>
                    Stop camera
                  </button>
                )}
              </div>

              {scanTarget === 'card' && (
                <div id="center-qr-reader-card" className="qr-scanner-box" />
              )}

              <div>
                <label className="field-label" htmlFor="center-card-json">
                  Center Card JSON (paste fallback)
                </label>
                <textarea
                  id="center-card-json"
                  className="textarea"
                  style={{ minHeight: 84 }}
                  value={cardJsonInput}
                  onChange={(e) => setCardJsonInput(e.target.value)}
                  placeholder={`{"t":"center","e":1,"c":${centerId},"f":"..."}`}
                />
              </div>

              <div className="grid-hud grid-hud-2">
                <div>
                  <label className="field-label" htmlFor="center-pin-set">
                    Set Center PIN (min 4 chars)
                  </label>
                  <input
                    id="center-pin-set"
                    type="password"
                    inputMode="numeric"
                    className="input"
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder="Enter PIN"
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="center-pin-confirm">
                    Confirm Center PIN
                  </label>
                  <input
                    id="center-pin-confirm"
                    type="password"
                    inputMode="numeric"
                    className="input"
                    value={pinConfirmInput}
                    onChange={(e) => setPinConfirmInput(e.target.value)}
                    placeholder="Re-enter PIN"
                  />
                </div>
              </div>

              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-success btn-lg"
                  disabled={busy === 'onboard'}
                  onClick={() => handleOnboard()}
                >
                  <ShieldCheck size={16} /> {restoreOpen ? 'Restore Card & Reset Session' : 'Save Center Key & PIN'}
                </button>
                {restoreOpen && (
                  <button type="button" className="btn btn-ghost" onClick={() => setRestoreOpen(false)}>
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </GlassCard>
        )}

        {/* 2. Sync & Fingerprints */}
        {!loadingVault && validCenterId && card && !locked && (
          <GlassCard
            title="2. Encrypted Package & Fingerprints"
            subtitle="Sync v1 + v2 ciphertext packages and pinned public keys while online."
            icon={ShieldCheck}
            tone={pkgBundle ? (pkgCheck.ok ? 'success' : 'danger') : 'default'}
            actions={(
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy === 'sync' || !online}
                onClick={handleSync}
              >
                <CloudDownload size={14} /> {busy === 'sync' ? 'Syncing…' : pkgBundle ? 'Resync' : 'Sync Package'}
              </button>
            )}
          >
            {!pins ? (
              <div className="banner banner-info">
                <span>
                  {online
                    ? 'Tap "Sync Package" to download v1 & v2 encrypted packages and anchor pins.'
                    : 'Connect online once to sync encrypted packages before switching to airplane mode.'}
                </span>
              </div>
            ) : (
              <div className="stack-md">
                <div className="banner banner-info">
                  <span>Compare with the public Gist before the exam</span>
                </div>

                <div className="grid-hud grid-hud-2">
                  <div className="kpi-box">
                    <div className="kpi-label">Merkle Root Fingerprint</div>
                    <div className="kpi-value font-mono" style={{ fontSize: 19, letterSpacing: '0.06em' }}>
                      {pkgCheck.rootFpr || '—'}
                    </div>
                    <div className="kpi-sub">
                      <HashText value={pins.root} label="Root" />
                    </div>
                  </div>
                  <div className="kpi-box">
                    <div className="kpi-label">Signing Key Fingerprint</div>
                    <div className="kpi-value font-mono" style={{ fontSize: 19, letterSpacing: '0.06em' }}>
                      {pins.sign_fpr || '—'}
                    </div>
                    <div className="kpi-sub">
                      <HashText value={pins.sign_pub} label="SignPub" />
                    </div>
                  </div>
                </div>

                <div className="row-wrap">
                  {pkgCheck.ok ? (
                    <span className="badge badge-green">
                      <ShieldCheck size={13} /> Package verified offline (v1 &amp; v2)
                    </span>
                  ) : (
                    <span className="badge badge-red">
                      <ShieldX size={13} /> Offline verification failed ({pkgCheck.reason})
                    </span>
                  )}
                  <span className="badge">Root Sig: {pkgCheck.rootSigOk ? 'OK' : 'FAIL'}</span>
                  <span className="badge">v1 Merkle: {pkgCheck.versionsOk?.[1] ? 'OK' : 'FAIL'}</span>
                  <span className="badge">v2 Merkle: {pkgCheck.versionsOk?.[2] ? 'OK' : 'FAIL'}</span>
                  <span className={pins.timelock ? 'badge badge-green' : 'badge'}>
                    {pins.timelock ? `drand Time-Lock: R0 #${pins.r0}` : 'Policy Gate (TIMELOCK off)'}
                  </span>
                </div>
              </div>
            )}
          </GlassCard>
        )}

        {/* 3. Unlock (Airplane-Mode Ready) */}
        {!loadingVault && validCenterId && card && pkgBundle && !locked && !paper && (
          <GlassCard
            title="3. Unlock Exam Paper"
            subtitle={online ? 'Unlock offline (QR / token / voice) or fetch release from server.' : 'Airplane mode active — unlock locally with QR, pasted token, or voice code.'}
            icon={online ? Wifi : WifiOff}
          >
            <div className="stack-md">
              <div className="row-between">
                <div className="row-wrap">
                  <button
                    type="button"
                    className={`btn btn-sm ${unlockTab === 'token' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setUnlockTab('token')}
                  >
                    QR / Token / SMS
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${unlockTab === 'voice' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setUnlockTab('voice')}
                  >
                    <Radio size={14} /> Voice Code (36 chars)
                  </button>
                </div>

                <button
                  type="button"
                  className="btn btn-sm btn-violet"
                  disabled={!online || busy === 'fetch-release'}
                  onClick={handleFetchFromServer}
                >
                  <CloudDownload size={14} /> {busy === 'fetch-release' ? 'Fetching…' : 'Get release from server'}
                </button>
              </div>

              <ByteMeter
                bytes={payloadMeter.bytes}
                limit={payloadMeter.limit}
                chars={payloadMeter.chars}
                label={payloadMeter.label}
              />

              {serverCountdown && (
                <div className="banner banner-warn">
                  <div className="stack-sm">
                    <strong>{serverCountdown.code}</strong>
                    <span>{serverCountdown.message}</span>
                    {pins?.timelock && pins?.r0 && (
                      <span className="font-mono" style={{ fontSize: 12 }}>
                        drand quicknet unlock round: R0 #{pins.r0}
                      </span>
                    )}
                    <Countdown t0={serverCountdown.t0} serverTime={serverCountdown.serverTime} label="Release T0" />
                  </div>
                </div>
              )}

              {unlockError && (
                <div className="banner banner-error" role="alert">
                  <div className="stack-sm" style={{ gap: 2 }}>
                    <span className="font-mono" style={{ fontSize: 11, fontWeight: 700 }}>
                      {unlockError.kind === 'UNWRAP_FAILED' ? 'UNWRAP_FAILED' : 'INVALID_CODE'}
                    </span>
                    <strong>
                      {unlockError.kind === 'UNWRAP_FAILED'
                        ? "Code doesn't open this center's paper"
                        : unlockError.message}
                    </strong>
                  </div>
                </div>
              )}

              {unlockTab === 'token' ? (
                <div className="stack-md">
                  <div className="row-wrap">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => startScanner('token', (text) => {
                        setTokenInput(text)
                        unlockWithToken(text, 'qr')
                      })}
                    >
                      <Camera size={16} /> Scan Release QR
                    </button>
                    {scanTarget === 'token' && (
                      <button type="button" className="btn btn-ghost" onClick={stopActiveScan}>
                        Stop camera
                      </button>
                    )}
                  </div>

                  {scanTarget === 'token' && (
                    <div id="center-qr-reader-token" className="qr-scanner-box" />
                  )}

                  <div>
                    <label className="field-label" htmlFor="release-token-input">
                      Paste 155-char Base64URL Token or GP1 SMS
                    </label>
                    <textarea
                      id="release-token-input"
                      className="textarea"
                      style={{ minHeight: 84 }}
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="Paste 155-character token or 'GP1 ...'"
                    />
                  </div>

                  <button
                    type="button"
                    className="btn btn-success btn-lg btn-block"
                    disabled={busy === 'unlock' || !tokenInput.trim()}
                    onClick={() => unlockWithToken(tokenInput, 'sms')}
                  >
                    <KeyRound size={16} /> Decrypt &amp; Open Paper (RAM Only)
                  </button>
                </div>
              ) : (
                <div className="stack-md">
                  <div>
                    <label className="field-label" htmlFor="voice-code-input">
                      Voice Code (4 groups of 9 Crockford chars; I/L→1, O→0)
                    </label>
                    <input
                      id="voice-code-input"
                      type="text"
                      className="input font-mono"
                      value={voiceInput}
                      onChange={(e) => setVoiceInput(e.target.value)}
                      placeholder="XXXXXXXXC-XXXXXXXXC-XXXXXXXXC-XXXXXXXXC"
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-success btn-lg btn-block"
                    disabled={busy === 'unlock' || !voiceInput.trim()}
                    onClick={unlockWithVoice}
                  >
                    <Radio size={16} /> Verify Check Digits &amp; Open Paper
                  </button>
                </div>
              )}
            </div>
          </GlassCard>
        )}

        {/* 4. RAM-Only Paper View + Seat Codes + Receipts */}
        {!loadingVault && paper && !locked && (
          <div className="stack-lg">
            <GlassCard
              title={`Exam Paper · Center ${paper.center} · Version v${paper.version}`}
              subtitle="Decrypted in RAM only — never saved to IndexedDB, localStorage, or cache."
              icon={ShieldCheck}
              tone="success"
              actions={(
                <div className="row-wrap">
                  <span className="badge badge-green">RAM ONLY</span>
                  <span className="badge badge-cyan font-mono">
                    {totalQuestions} Questions
                  </span>
                </div>
              )}
            >
              <div className="stack-md">
                <div className="grid-hud grid-hud-3">
                  <div className="kpi-box">
                    <label className="kpi-label" htmlFor="seat-count-input">
                      Center Seat Count
                    </label>
                    <input
                      id="seat-count-input"
                      type="number"
                      min={1}
                      max={999}
                      className="input font-mono"
                      style={{ marginTop: 6 }}
                      value={seatCount}
                      onChange={(e) => {
                        const n = Math.max(1, Math.min(999, Number(e.target.value) || 1))
                        setSeatCount(n)
                        if (activeSeat > n) setActiveSeat(n)
                        if (timerState) {
                          const next = { ...timerState, seatCount: n }
                          setTimerState(next)
                          saveTimer(next).catch(() => {})
                        }
                      }}
                    />
                  </div>
                  <div className="kpi-box">
                    <label className="kpi-label" htmlFor="active-seat-input">
                      Active Seat # (1–{seatCount})
                    </label>
                    <input
                      id="active-seat-input"
                      type="number"
                      min={1}
                      max={seatCount}
                      className="input font-mono"
                      style={{ marginTop: 6 }}
                      value={activeSeat}
                      onChange={(e) => setActiveSeat(Math.max(1, Math.min(seatCount, Number(e.target.value) || 1)))}
                    />
                  </div>
                  <div className="kpi-box">
                    <div className="kpi-label">Seat Verification Code</div>
                    <div className="kpi-value font-mono" style={{ fontSize: 22, color: 'var(--cyan)' }}>
                      {currentSeatCode}
                    </div>
                    <div className="kpi-sub">Center {centerId} · Seat {activeSeat}</div>
                  </div>
                </div>

                <div className="row-between">
                  <div className="row-wrap">
                    {[[1, 30], [31, 60], [61, 90], [1, totalQuestions]].map(([lo, hi]) => (
                      <button
                        key={`${lo}-${hi}`}
                        type="button"
                        className={`btn btn-sm ${questionRange[0] === lo && questionRange[1] === hi ? 'btn-primary' : 'btn-ghost'}`}
                        onClick={() => setQuestionRange([lo, hi])}
                      >
                        {lo === 1 && hi === totalQuestions ? `All (${totalQuestions})` : `Q${lo}–${hi}`}
                      </button>
                    ))}
                  </div>
                  <span className="font-mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    Receipt log: {receipts.length} ({unsyncedCount} unsynced)
                  </span>
                </div>
              </div>
            </GlassCard>

            <div className="stack-md">
              {visibleQuestions.map((q) => (
                <GlassCard key={q.pos} className="stack-sm">
                  <div className="row-between">
                    <div className="row-wrap">
                      <span className="badge badge-cyan font-mono">Q{q.pos}</span>
                      <span className="badge">{q.topic}</span>
                    </div>
                    <span className="font-mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      Center {centerId} · Seat {activeSeat} ({currentSeatCode}) · ID #{q.q_id}
                    </span>
                  </div>
                  <p style={{ fontSize: 15, fontWeight: 500, color: 'var(--text-primary)', marginTop: 6 }}>
                    {q.text}
                  </p>
                  <div className="grid-hud grid-hud-2" style={{ gap: 8, marginTop: 6 }}>
                    {q.options.map((opt, idx) => (
                      <div
                        key={idx}
                        className="code-block"
                        style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-sans)', fontSize: 13 }}
                      >
                        <strong className="font-mono" style={{ color: 'var(--cyan)', marginRight: 8 }}>
                          {OPTION_LETTERS[idx]}.
                        </strong>
                        {opt}
                      </div>
                    ))}
                  </div>
                </GlassCard>
              ))}
            </div>
          </div>
        )}

        {/* Receipts status card when receipts exist */}
        {!loadingVault && receipts.length > 0 && !locked && (
          <GlassCard
            title="Unlock & Reopen Receipts"
            subtitle="Logged locally in IndexedDB and synced to HQ when online."
            icon={Upload}
            actions={(
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={!online || busy === 'receipts' || unsyncedCount === 0}
                onClick={handleSyncReceipts}
              >
                <Upload size={14} /> {unsyncedCount > 0 ? `Sync ${unsyncedCount} Receipt(s)` : 'All Synced'}
              </button>
            )}
          >
            <div className="stack-sm">
              {receipts.map((r, idx) => (
                <div key={`${r.nonce}-${idx}`} className="merkle-step">
                  <span className="font-mono" style={{ fontSize: 12 }}>
                    {r.code_type.toUpperCase()} · {new Date(r.unlock_ts * 1000).toLocaleTimeString()} ·{' '}
                    {(r.reopens || []).length} reopen(s)
                  </span>
                  <StatusBadge label={r.synced ? 'SYNCED' : 'PENDING'} tone={r.synced ? 'green' : 'amber'} />
                </div>
              ))}
            </div>
          </GlassCard>
        )}

        <Modal
          open={resetModalOpen}
          title="Reset Exam Session"
          onClose={() => {
            setResetModalOpen(false)
            setResetPinInput('')
          }}
          footer={(
            <>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setResetModalOpen(false)
                  setResetPinInput('')
                }}
              >
                Cancel
              </button>
              <button type="button" className="btn btn-danger" onClick={handleResetSession}>
                Confirm Reset
              </button>
            </>
          )}
        >
          <div className="stack-md">
            <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              This clears the local exam timer, receipts, and in-RAM paper. Your synced encrypted package and pins remain stored.
            </p>
            <div>
              <label className="field-label" htmlFor="reset-pin-input">
                Enter Center PIN to confirm
              </label>
              <input
                id="reset-pin-input"
                type="password"
                inputMode="numeric"
                className="input"
                value={resetPinInput}
                onChange={(e) => setResetPinInput(e.target.value)}
                placeholder="Center PIN"
              />
            </div>
          </div>
        </Modal>
      </div>
    </NavShell>
  )
}
