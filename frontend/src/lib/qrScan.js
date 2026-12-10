// Owner: Bhavaneeth. html5-qrcode wrapper (rear camera, needs HTTPS). Returns a stop function.
import { Html5Qrcode } from 'html5-qrcode'

export async function startScan(elementId, onText) {
  if (typeof elementId !== 'string' || !elementId) throw new TypeError('elementId must be a non-empty string')
  if (typeof onText !== 'function') throw new TypeError('onText callback must be a function')

  const scanner = new Html5Qrcode(elementId)
  let stopped = false

  const stop = async () => {
    if (stopped) return
    stopped = true
    try {
      if (scanner.isScanning) await scanner.stop()
    } finally {
      try {
        scanner.clear()
      } catch {
        // ignore clear failures if element is already unmounted
      }
    }
  }

  try {
    await scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 250, height: 250 } },
      (decodedText) => {
        if (!stopped) onText(decodedText)
      },
      () => {},
    )
  } catch (err) {
    stopped = true
    try {
      scanner.clear()
    } catch {
      // ignore cleanup error
    }
    throw err
  }

  return stop
}
