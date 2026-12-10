// Owner: Bhavaneeth. Runs src/lib/webcrypto.js against shared/test_vectors.json (Node 20+).
// Exits non-zero on any FAIL. C0 skeleton: reports "no cases" until Zaahid's generator has run.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const vectorsPath = resolve(here, '../../shared/test_vectors.json')
const { version, cases } = JSON.parse(await readFile(vectorsPath, 'utf8'))

if (!Array.isArray(cases) || cases.length === 0) {
  console.log(`NOT VERIFIED: shared/test_vectors.json (v${version}) has no cases yet`)
  process.exit(0)
}

// TODO (Bhavaneeth, C1): dispatch on case.kind and compare every value byte for byte.
let fail = 0
for (const c of cases) {
  console.log(`FAIL ${c.name} (${c.kind}): checker not implemented`)
  fail++
}
console.log(`\nSUMMARY: PASS 0 / FAIL ${fail}`)
process.exit(fail ? 1 : 0)
