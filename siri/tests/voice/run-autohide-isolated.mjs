/**
 * Run the repository's official tests/e2e/autohide.mjs unchanged in behavior, but
 * with voice-dev's own .tmp folders and a dedicated Chromium user-data-dir.
 *
 * tests/e2e/autohide.mjs is outside voice-dev's write scope, and its fixed
 * `.tmp/e2e-autohide*` paths + default Chromium profile collide with concurrent
 * runs and with the production Siri single-instance lock. This launcher applies
 * only those isolation substitutions in memory, materializes the generated test
 * beside this file (so ESM imports resolve from siri/node_modules), runs it, and
 * removes the generated copy. It fails loudly if the upstream lines change.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const OFFICIAL = path.join(HERE, '..', 'e2e', 'autohide.mjs')
const GENERATED = path.join(HERE, '.autohide-isolated.generated.mjs')
const tag = String(process.env.SIRI_AUTOHIDE_TAG || 'voice-dev').replace(/[^a-zA-Z0-9_-]/g, '_')
let source = fs.readFileSync(OFFICIAL, 'utf8')
function replaceOnce(from, to) {
  const count = source.split(from).length - 1
  assert.equal(count, 1, `expected exactly one occurrence in tests/e2e/autohide.mjs for isolation patch: ${from.slice(0, 80)}`)
  source = source.replace(from, to)
}
replaceOnce(
  "const out = path.join(ROOT, '.tmp', 'e2e-autohide')\nconst stateDir = path.join(ROOT, '.tmp', 'e2e-autohide-state')",
  `const RUN_TAG = ${JSON.stringify(tag)}\nconst out = path.join(ROOT, '.tmp', \`e2e-autohide-\${RUN_TAG}\`)\nconst stateDir = path.join(ROOT, '.tmp', \`e2e-autohide-state-\${RUN_TAG}\`)\nconst userDataDir = path.join(ROOT, '.tmp', \`e2e-autohide-userdata-\${RUN_TAG}\`)`,
)
replaceOnce(
  "fs.rmSync(stateDir, { recursive: true, force: true })\nfs.mkdirSync(out, { recursive: true })",
  "fs.rmSync(stateDir, { recursive: true, force: true })\nfs.rmSync(userDataDir, { recursive: true, force: true })\nfs.mkdirSync(out, { recursive: true })",
)
replaceOnce(
  "'--mute-audio', '--no-launch-animation',",
  "'--mute-audio', '--no-launch-animation', `--user-data-dir=${userDataDir}`, ",
)
fs.writeFileSync(GENERATED, source)
try {
  const result = spawnSync(process.execPath, [GENERATED], { cwd: ROOT, env: process.env, stdio: 'inherit', windowsHide: true })
  process.exitCode = result.status == null ? 1 : result.status
} finally {
  fs.rmSync(GENERATED, { force: true })
}
