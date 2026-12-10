import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HttpCachingChain,
  HttpChainClient,
  fetchBeacon,
} from 'drand-client';
import tlockPkg from 'tlock-js';

const { timelockDecrypt, timelockEncrypt } = tlockPkg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHAIN_INFO_PATH = path.join(__dirname, 'chain_info.json');
const CHAIN_INFO = JSON.parse(fs.readFileSync(CHAIN_INFO_PATH, 'utf8'));

const QUICKNET_RELAYS = [
  `https://api.drand.sh/${CHAIN_INFO.hash}`,
  `https://drand.cloudflare.com/${CHAIN_INFO.hash}`,
];

const VERIFICATION_PARAMS = {
  chainHash: CHAIN_INFO.hash,
  publicKey: CHAIN_INFO.public_key,
};

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

function sha256HexFromHexSig(sigHex) {
  return createHash('sha256').update(Buffer.from(sigHex, 'hex')).digest('hex');
}

function makeOfflineChainClient(beaconProvider = null) {
  const options = {
    disableBeaconVerification: false,
    noCache: true,
    chainVerificationParams: VERIFICATION_PARAMS,
  };
  return {
    options,
    chain() {
      return {
        baseUrl: QUICKNET_RELAYS[0],
        async info() {
          return CHAIN_INFO;
        },
      };
    },
    async latest() {
      throw new Error('Offline client does not support latest()');
    },
    async get(roundNumber) {
      if (!beaconProvider) {
        throw new Error(`No local beacon available for round ${roundNumber}`);
      }
      return beaconProvider(roundNumber);
    },
  };
}

function normalizeSigHex(signature) {
  if (typeof signature !== 'string') {
    throw new Error('Beacon signature must be a hex string');
  }
  const clean = signature.trim().toLowerCase().replace(/^0x/, '');
  // BLS12-381 G1 compressed signature on quicknet is 48 bytes (96 hex chars).
  if (!/^[0-9a-f]{96}$/.test(clean)) {
    throw new Error('Invalid BLS12-381 G1 signature hex (expected 96 hex chars)');
  }
  return clean;
}

async function verifyUploadedBeacon(roundNumber, sigHex) {
  const roundInt = Number(roundNumber);
  if (!Number.isInteger(roundInt) || roundInt < 1) {
    throw new Error(`Invalid round number: ${roundNumber}`);
  }
  const normalizedSig = normalizeSigHex(sigHex);
  const beaconObj = {
    round: roundInt,
    signature: normalizedSig,
    randomness: sha256HexFromHexSig(normalizedSig),
  };
  const client = makeOfflineChainClient(async (r) => {
    if (r !== roundInt) {
      throw new Error(`Requested round ${r} != supplied round ${roundInt}`);
    }
    return beaconObj;
  });
  // fetchBeacon invokes drand-client verifyBeacon (BLS12-381 G1 RFC9380 pairing check).
  const verified = await withSilencedConsoleLog(() => fetchBeacon(client, roundInt));
  return verified;
}

async function fetchFromRelay(baseUrl, roundInt) {
  const chain = new HttpCachingChain(baseUrl, {
    disableBeaconVerification: false,
    noCache: true,
    chainVerificationParams: VERIFICATION_PARAMS,
  });
  const client = new HttpChainClient(chain, {
    disableBeaconVerification: false,
    noCache: true,
    chainVerificationParams: VERIFICATION_PARAMS,
  });
  const beacon = await Promise.race([
    fetchBeacon(client, roundInt),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Relay timeout')), 3500),
    ),
  ]);
  return {
    ok: true,
    relay_has_beacon: true,
    round: beacon.round,
    signature: beacon.signature,
    randomness: beacon.randomness,
  };
}

async function fetchLiveBeacon(roundNumber) {
  const roundInt = Number(roundNumber);
  if (!Number.isInteger(roundInt) || roundInt < 1) {
    throw new Error(`Invalid round number: ${roundNumber}`);
  }
  try {
    return await Promise.any(
      QUICKNET_RELAYS.map((baseUrl) => fetchFromRelay(baseUrl, roundInt)),
    );
  } catch (err) {
    const firstErr = Array.isArray(err?.errors) ? err.errors[0] : err;
    const msg = String(firstErr?.message || firstErr || 'Relay error');
    return {
      ok: false,
      relay_has_beacon: false,
      round: roundInt,
      error: msg,
    };
  }
}

async function withSilencedConsoleLog(fn) {
  const origLog = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = origLog;
  }
}

async function cmdInfo(args) {
  if (args.includes('--live')) {
    const res = await fetch(`${QUICKNET_RELAYS[0]}/info`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      throw new Error(`Live /info returned HTTP ${res.status}`);
    }
    const live = await res.json();
    if (
      live.hash !== CHAIN_INFO.hash ||
      live.public_key !== CHAIN_INFO.public_key ||
      live.period !== CHAIN_INFO.period ||
      live.genesis_time !== CHAIN_INFO.genesis_time ||
      live.schemeID !== CHAIN_INFO.schemeID
    ) {
      throw new Error('Live drand /info mismatch against pinned chain_info.json');
    }
    process.stdout.write(JSON.stringify({ ok: true, pinned: true, chain_info: live }) + '\n');
    return;
  }
  process.stdout.write(JSON.stringify({ ok: true, chain_info: CHAIN_INFO }) + '\n');
}

async function cmdEncrypt(args) {
  const [roundRaw, secretHex] = args;
  const roundNum = Number(roundRaw);
  if (!Number.isInteger(roundNum) || roundNum < 1) {
    throw new Error(`Invalid round number: ${roundRaw}`);
  }
  if (typeof secretHex !== 'string' || !/^[0-9a-fA-F]+$/.test(secretHex) || secretHex.length % 2 !== 0) {
    throw new Error('Secret must be a valid non-empty even-length hex string');
  }
  const client = makeOfflineChainClient();
  const payload = Buffer.from(secretHex, 'hex');
  const ct = await withSilencedConsoleLog(() => timelockEncrypt(roundNum, payload, client));
  process.stdout.write(ct.trimEnd() + '\n');
}

async function cmdVerifyBeacon() {
  const raw = readStdin();
  const body = JSON.parse(raw);
  try {
    const verified = await verifyUploadedBeacon(body.round, body.signature);
    process.stdout.write(
      JSON.stringify({
        ok: true,
        round: verified.round,
        signature: verified.signature,
        randomness: verified.randomness,
      }) + '\n',
    );
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: 'BAD_BEACON',
        message: String(err?.message || err),
      }) + '\n',
    );
    process.exitCode = 2;
  }
}

async function cmdFetchBeacon(args) {
  const [roundRaw] = args;
  const res = await fetchLiveBeacon(roundRaw);
  process.stdout.write(JSON.stringify(res) + '\n');
}

async function cmdDecrypt() {
  const raw = readStdin();
  const body = JSON.parse(raw);
  const ct = body.ct;
  const roundNum = Number(body.round);
  if (typeof ct !== 'string' || !ct.includes('BEGIN AGE ENCRYPTED FILE')) {
    throw new Error('Invalid tlock ciphertext payload');
  }
  if (!Number.isInteger(roundNum) || roundNum < 1) {
    throw new Error(`Invalid round number: ${body.round}`);
  }

  let verifiedBeacon;
  if (body.signature) {
    verifiedBeacon = await verifyUploadedBeacon(roundNum, body.signature);
  } else {
    const fetched = await fetchLiveBeacon(roundNum);
    if (!fetched.ok) {
      throw new Error(`Beacon not available for round ${roundNum}: ${fetched.error}`);
    }
    verifiedBeacon = {
      round: fetched.round,
      signature: fetched.signature,
      randomness: fetched.randomness,
    };
  }

  const localClient = makeOfflineChainClient(async (r) => {
    if (r !== roundNum) {
      throw new Error(`Ciphertext round ${r} != beacon round ${roundNum}`);
    }
    return verifiedBeacon;
  });

  const plainBuf = await withSilencedConsoleLog(() => timelockDecrypt(ct, localClient));
  process.stdout.write(Buffer.from(plainBuf).toString('hex') + '\n');
}

async function main() {
  const [, , cmd, ...args] = process.argv;
  switch (cmd) {
    case 'info':
      await cmdInfo(args);
      break;
    case 'encrypt':
      await cmdEncrypt(args);
      break;
    case 'verify-beacon':
      await cmdVerifyBeacon();
      break;
    case 'fetch-beacon':
      await cmdFetchBeacon(args);
      break;
    case 'decrypt':
      await cmdDecrypt();
      break;
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}

main().catch((err) => {
  process.stderr.write(String(err?.message || err) + '\n');
  process.exit(1);
});
