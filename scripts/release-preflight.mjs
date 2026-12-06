#!/usr/bin/env node
/**
 * Fail-fast release checkout invariant for dsh-kanban.
 *
 * The 0.2.17 release attempt failed after the full test suite because the
 * working tree was still on the feature branch while the tag pointed at the
 * squash merge commit. release-check correctly rejected it, but only at the
 * END of publish:release. This script runs FIRST and states the exact
 * HEAD/tag/branch before any test/build time is spent.
 *
 * It does not switch branches and does not build: a release must be published
 * from the exact tag commit, ideally in a clean worktree:
 *   git worktree add /tmp/dsh-kanban-0.2.17 v0.2.17
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = String(pkg.version ?? '')
const tag = `v${version}`

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}
function fail(message) {
  console.error(`release-preflight: ❌ ${message}`)
  process.exit(1)
}

const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
const head = git(['rev-parse', 'HEAD'])
let tagCommit = ''
try { tagCommit = git(['rev-parse', '--verify', `refs/tags/${tag}^{commit}`]) } catch {
  fail(`tag ${tag} does not exist locally (fetch tags first, then check out ${tag})`)
}
const trackedDirty = git(['status', '--porcelain', '--untracked-files=no'])
const staged = git(['diff', '--cached', '--quiet']) // exits nonzero via throw if staged changes
void staged

console.log(`release-preflight: branch=${branch}`)
console.log(`release-preflight: HEAD=${head}`)
console.log(`release-preflight: ${tag}=${tagCommit}`)

if (trackedDirty !== '') fail(`tracked files are modified/staged; publish from a clean checkout of ${tag} (\`git worktree add\`)`)
if (head !== tagCommit) fail(`HEAD is not ${tag}: check out the tag commit (currently ${branch} ${head.slice(0, 12)}); do not publish from a feature branch`)

console.log(`release-preflight: ✅ HEAD is exactly ${tag} (${head.slice(0, 12)}) and the tracked tree is clean`)