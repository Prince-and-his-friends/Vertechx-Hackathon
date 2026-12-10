// Owner: Bhavaneeth. Browser + Node 20+ crypto (CONTRACT §5, §6, §8). C0 stub: names per CONTRACT §7.
// NOTE: @noble/curves and @noble/hashes v2 are installed; import with the .js suffix, e.g.
//   import { ed25519 } from '@noble/curves/ed25519.js'
//   import { sha256 } from '@noble/hashes/sha2.js'

export function b64uEncode(u8) { throw new Error('not implemented (owner: Bhavaneeth)') }
export function b64uDecode(str) { throw new Error('not implemented (owner: Bhavaneeth)') }
export function hexEncode(u8) { throw new Error('not implemented (owner: Bhavaneeth)') }
export function hexDecode(str) { throw new Error('not implemented (owner: Bhavaneeth)') }
export async function hkdf(ikmU8, infoU8, len) { throw new Error('not implemented (owner: Bhavaneeth)') }
export async function deriveAuthKey(F) { throw new Error('not implemented (owner: Bhavaneeth)') }
export function pubFromSeed(seed32) { throw new Error('not implemented (owner: Bhavaneeth)') }
export async function signRequest({ seed, method, path, nonce, body }) { throw new Error('not implemented (owner: Bhavaneeth)') }
export function parseToken(b64) { throw new Error('not implemented (owner: Bhavaneeth)') }
export function verifyToken(parsed, signPubU8) { throw new Error('not implemented (owner: Bhavaneeth)') }
export function decodeVoiceCode(str) { throw new Error('not implemented (owner: Bhavaneeth)') }
export async function openPaper({ F, seed2, epoch, center, ver, ctBlob, wrappedDek }) { throw new Error('not implemented (owner: Bhavaneeth)') }
export async function verifyMerkle({ epoch, center, ver, compHashHex, ctBlob, index, proofHex, rootHex }) { throw new Error('not implemented (owner: Bhavaneeth)') }
export function verifyRootSig({ rootHex, epoch, sigB64, signPubB64 }) { throw new Error('not implemented (owner: Bhavaneeth)') }
export async function fingerprint(u8) { throw new Error('not implemented (owner: Bhavaneeth)') }
