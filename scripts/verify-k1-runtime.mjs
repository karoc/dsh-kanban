#!/usr/bin/env node
/**
 * K1 cross-host stale-writer runtime verification (dsh-kanban 0.2.18 / ada1dc5).
 *
 * What this harness proves through the real `dsh web` HTTP path (not a Node-only
 * import of board-core):
 *
 * - Phase A: two isolated `dsh web --port 0 --no-open` instances, each under its
 *   own EMPTY DSH_HOME / DSH_AGENTS_HOME (the shipped web profile is bootstrapped
 *   fresh; the real profile is never copied or read), loading a test-only patched
 *   `lib/index.js` bundle. Token auth is real: no token => 401; the launch URL
 *   exchanges a 303 + cookie; an authenticated POST /kanban/api writes a fixture
 *   board that the other instance reads; a mutation error is HTTP 400.
 * - Phase B: the stale-writer takeover race. Writer A pauses synchronously in
 *   writeJsonAtomic after its temp file is complete (marker: ready file written),
 *   the driver backdates A's lock mtime by 121 s, foreign-host writer B takes
 *   over and commits, A resumes: the fence throws BoardLockStolenError and the
 *   route answers HTTP 400 with `taken over before this write committed`. B's
 *   card survives, A's stale title never lands, no `*.tmp`/`*.stale-*` leftovers
 *   remain, the lock is released, and A can retry successfully.
 * - `--all` negative controls (each must reproduce the failure it predicts):
 *     no-fence  : fence disabled => A overwrites B (lost update); proves the
 *                 green assertions can catch a regression.
 *     heartbeat : A pauses with an async loop and a 2 s heartbeat => the lock
 *                 mtime stays fresh, B cannot take over and times out; proves
 *                 the long heartbeat / synchronous pause is load-bearing.
 *     no-pause  : the pause hook never engages => the ready file never appears;
 *                 the green scenario would time out, proving the window is
 *                 deliberately constructed rather than accidental.
 *
 * The bundle under test is a TEST-ONLY copy of the built `lib/index.js`; it is
 * never shipped and `src/` is never modified. It adds: a marker file write at
 * module load, a lock hostname override, an env-controlled heartbeat interval,
 * and a synchronous pause hook before the fence.
 *
 * Requirements: node >= 20, a built `lib/index.js` (`npm run bundle` or
 * `--build`), a DSH installation (default /srv/deepseek-harness, override with
 * DSH_INSTALL) whose built CLI exposes `web --port 0 --no-open`, and git
 * history containing the audited 0.2.18 baseline commit. The script pins that
 * baseline on purpose: re-baseline it consciously when the plugin changes.
 *
 * Any skip, timeout, or missing hook exits nonzero. Tokens are never printed.
 * Fixture data lives only under a fresh mkdtemp; the real profile, sessions,
 * KANBAN files, and credentials are not read or written.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { fileURLToPath } from 'node:url'

const NL = String.fromCharCode(10)
const TAB = String.fromCharCode(9)
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DSH_INSTALL = process.env.DSH_INSTALL ?? '/srv/deepseek-harness'
const DSH_BIN = join(DSH_INSTALL, 'apps/cli/lib/bin.js')
const BASELINE_COMMIT = 'ada1dc5'
const BASELINE_VERSION = '0.2.18'
const MARKER = 'k1-runtime-test-bundle-v1'
const TAKEN_OVER = 'taken over before this write committed'
const STALE_WRITER_TITLE = 'A stale writer'
const NEWER_TITLE = 'B newer commit'
const RETRY_TITLE = 'A retried'
const HOST_A = 'k1-test-host-a'
const HOST_B = 'k1-test-host-b'
const LONG_HEARTBEAT_MS = '3600000'
const BACKDATE_MS = 121000
const REQUEST_TIMEOUT_MS = 45000
const READY_TIMEOUT_MS = 30000
const USAGE = [
  'Usage: node scripts/verify-k1-runtime.mjs [options]',
  '',
  '  --all               green scenario + the three negative controls',
  '  --mutant <name>     run one negative control (no-fence | heartbeat | no-pause)',
  '  --build             run `npm run bundle` before verifying',
  '  --json <path>       write the full check/scenario evidence as JSON',
  '  --keep              keep the temp artifacts even on success',
  '  --timeout <ms>      per-instance startup timeout (default 150000)',
  '  --help              print this help',
  '',
  'Exit codes: 0 pass, 1 verification failure, 2 precondition failure.',
].join(NL)

class PreconditionError extends Error {}
class VerificationError extends Error {}

const checks = []

function check(ok, label, detail) {
  if (ok === true) {
    checks.push({ label, ok: true, detail: detail === undefined ? null : detail })
    console.log('PASS ' + label + (detail === undefined ? '' : ' - ' + detail))
    return
  }
  checks.push({ label, ok: false, detail: detail === undefined ? null : detail })
  throw new VerificationError('FAIL ' + label + (detail === undefined ? '' : ' - ' + detail))
}

function note(label) {
  console.log('NOTE ' + label)
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function sha256File(path) {
  return sha256(readFileSync(path))
}

function delay(ms) {
  return new Promise(resolveDelay => setTimeout(resolveDelay, ms))
}

function redact(text) {
  return text.replace(new RegExp('token=[^& ]+', 'g'), 'token=<redacted>')
}

function parseArgs(argv) {
  const options = { mode: 'green', mutant: undefined, json: undefined, keep: false, build: false, timeoutMs: 150000, help: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--all') options.mode = 'all'
    else if (arg === '--green') options.mode = 'green'
    else if (arg === '--build') options.build = true
    else if (arg === '--keep') options.keep = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--json') options.json = argv[++index]
    else if (arg === '--timeout') options.timeoutMs = Number(argv[++index])
    else if (arg === '--mutant') { options.mode = 'mutant'; options.mutant = argv[++index] }
    else throw new PreconditionError('unknown argument: ' + arg)
  }
  return options
}

function git(args) {
  return spawnSync('git', args, { cwd: REPO, encoding: 'utf8' })
}

async function preflight(options) {
  if (options.build) {
    const build = spawnSync('npm', ['run', 'bundle'], { cwd: REPO, stdio: 'inherit' })
    if (build.status !== 0) throw new PreconditionError('npm run bundle failed with status ' + build.status)
  }
  if (!existsSync(join(REPO, 'lib/index.js'))) throw new PreconditionError('lib/index.js is missing; run npm run bundle (or pass --build)')
  if (!existsSync(DSH_BIN)) throw new PreconditionError('dsh runtime not found at ' + DSH_BIN + '; set DSH_INSTALL')
  const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version
  if (version !== BASELINE_VERSION) throw new PreconditionError('dsh-kanban version is ' + version + '; this harness pins the audited ' + BASELINE_VERSION + ' baseline')
  const baseline = git(['rev-parse', '--verify', BASELINE_COMMIT + '^{commit}'])
  if (baseline.status !== 0) throw new PreconditionError('git history has no ' + BASELINE_COMMIT + ' commit; fetch the full history')
  const diff = git(['diff', '--quiet', BASELINE_COMMIT, '--', 'src'])
  if (diff.status !== 0) throw new PreconditionError('src/ differs from the audited ' + BASELINE_COMMIT + ' baseline; re-baseline this harness consciously')
}

async function runtimeIdentity() {
  const packageJson = JSON.parse(readFileSync(join(DSH_INSTALL, 'apps/cli/package.json'), 'utf8'))
  return {
    dshInstall: DSH_INSTALL,
    dshBin: DSH_BIN,
    dshBinSha256: sha256File(DSH_BIN),
    dshVersion: packageJson.version,
    node: process.version,
    nodePath: process.execPath,
    head: git(['rev-parse', 'HEAD']).stdout.trim(),
  }
}

function baseEnv(root, name) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (key.startsWith('DSH_') || key.startsWith('KANBAN_K1_')) continue
    if (new RegExp('(KEY|SECRET|TOKEN|PASSWORD)', 'i').test(key)) continue
    if (new RegExp('^(HTTP_PROXY|HTTPS_PROXY|NO_PROXY|http_proxy|https_proxy|no_proxy)$').test(key)) continue
    env[key] = value
  }
  env.HOME = join(root, 'user-home-' + name)
  env.DSH_HOME = join(root, 'dsh-home-' + name)
  env.DSH_AGENTS_HOME = join(root, 'agents-' + name)
  env.DSH_TELEMETRY_DISABLED = '1'
  env.NODE_NO_WARNINGS = '1'
  return env
}

class Instance {
  constructor(options) {
    this.root = options.root
    this.name = options.name
    this.host = options.host
    this.bundle = options.bundle
    this.overlay = options.overlay
    this.extraEnv = options.extraEnv ?? {}
    this.timeoutMs = options.timeoutMs
    this.output = ''
    this.cookie = undefined
    this.marker = undefined
    this.child = undefined
    this.stopped = false
  }

  async start() {
    const env = { ...baseEnv(this.root, this.name), ...this.extraEnv }
    env.KANBAN_K1_MARKER_FILE = join(this.root, 'marker-' + this.name + '.json')
    env.KANBAN_K1_TEST_HOST = this.host
    env.KANBAN_K1_BUNDLE_SHA256 = this.bundle.sha256
    env.KANBAN_K1_VARIANT = this.bundle.variant
    if (env.KANBAN_K1_HEARTBEAT_MS === undefined) env.KANBAN_K1_HEARTBEAT_MS = LONG_HEARTBEAT_MS
    this.markerPath = env.KANBAN_K1_MARKER_FILE
    this.env = env
    await mkdir(env.HOME, { recursive: true })
    this.child = spawn(process.execPath, [DSH_BIN, 'web', '--patch', this.overlay, '--no-open', '--port', '0'], { cwd: env.HOME, env, stdio: ['ignore', 'pipe', 'pipe'] })
    this.url = await new Promise((resolveUrl, rejectUrl) => {
      let settled = false
      const fail = error => { if (settled) return; settled = true; clearTimeout(timer); rejectUrl(error) }
      const timer = setTimeout(() => fail(new PreconditionError('dsh web (' + this.name + ') did not print a ready URL within ' + this.timeoutMs + 'ms')), this.timeoutMs)
      timer.unref?.()
      const onData = chunk => {
        this.output += String(chunk)
        if (settled) return
        const match = new RegExp('dsh web: (http://[^ ]+)').exec(this.output)
        if (match === null) return
        settled = true
        clearTimeout(timer)
        resolveUrl(match[1])
      }
      this.child.stdout.on('data', onData)
      this.child.stderr.on('data', onData)
      this.child.once('error', error => fail(error))
      this.child.once('exit', code => fail(new PreconditionError('dsh web (' + this.name + ') exited ' + code + ' before readiness')))
    })
    const url = new URL(this.url)
    if (url.hostname !== '127.0.0.1') throw new PreconditionError('dsh web (' + this.name + ') bound ' + url.hostname + ', expected loopback')
    this.port = Number(url.port)
    this.hostHeader = url.host
    return this
  }

  describe() {
    return { name: this.name, host: this.host, pid: this.marker?.pid ?? null, port: this.port, url: redact(this.url), marker: this.marker ?? null }
  }

  logTail(count) {
    const lines = redact(this.output).split(NL)
    return lines.slice(-count).join(NL)
  }

  request(pathname, options = {}) {
    const method = options.method ?? 'GET'
    const body = options.body
    const headers = { host: this.hostHeader }
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(Buffer.byteLength(body))
    }
    if (options.cookie !== undefined) headers.cookie = options.cookie
    return new Promise((resolveRequest, rejectRequest) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: this.port, path: pathname, method, headers }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => resolveRequest({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
      })
      req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('request timeout (' + this.name + ' ' + method + ' ' + pathname + ')')))
      req.once('error', rejectRequest)
      req.end(body)
    })
  }

  async authenticate(fixture) {
    const anonymous = await this.request('/kanban/api?cwd=' + encodeURIComponent(fixture))
    check(anonymous.status === 401, this.name + ': unauthenticated /kanban/api is 401', 'status=' + anonymous.status)
    check(!anonymous.body.includes('"ok":true'), this.name + ': the unauthenticated response is not board data')
    const exchange = await fetch(this.url, { redirect: 'manual' })
    check(exchange.status === 303, this.name + ': the launch token exchanges with 303')
    const setCookie = exchange.headers.getSetCookie?.()[0] ?? exchange.headers.get('set-cookie')
    check(typeof setCookie === 'string' && setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict'), this.name + ': the auth cookie is HttpOnly and SameSite=Strict')
    this.cookie = setCookie.split(';', 1)[0]
    const authenticated = await this.request('/kanban/api?cwd=' + encodeURIComponent(fixture), { cookie: this.cookie })
    check(authenticated.status === 200, this.name + ': the authenticated GET /kanban/api is 200', 'status=' + authenticated.status)
    return authenticated
  }

  async checkEmptyProfile() {
    const profileDir = join(this.env.DSH_HOME, 'profiles', 'web')
    const pkg = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    check(Object.keys(pkg.dependencies ?? {}).length === 0, this.name + ': the test profile has no installed dependencies (fresh, not a copy of the real profile)')
    const bundles = pkg.dsh?.profile?.bundles ?? []
    check(bundles.length === 2 && bundles.includes('@deepseek-ai/dsh-base') && bundles.includes('@deepseek-ai/dsh-web-app'), this.name + ': the test profile is the shipped web template (base + web-app)')
  }

  async checkMarker(bundle) {
    let raw
    try {
      raw = await readFile(this.markerPath, 'utf8')
    } catch (error) {
      throw new VerificationError(this.name + ': test bundle marker is missing; the shipping lib/index.js was loaded instead')
    }
    const marker = JSON.parse(raw)
    check(marker.marker === MARKER, this.name + ': the test bundle marker is present')
    check(marker.host === this.host, this.name + ': the lock hostname override is ' + this.host, 'marker.host=' + marker.host)
    check(marker.bundleSha256 === bundle.sha256, this.name + ': the marker sha256 matches the patched bundle')
    check(marker.variant === bundle.variant, this.name + ': the marker variant is ' + bundle.variant)
    check(marker.node === process.version, this.name + ': the bundle runs on node ' + process.version)
    this.marker = marker
    return marker
  }

  getBoard(fixture) {
    return this.request('/kanban/api?cwd=' + encodeURIComponent(fixture), { cookie: this.cookie })
  }

  post(fixture, payload) {
    return this.request('/kanban/api', { method: 'POST', cookie: this.cookie, body: JSON.stringify({ cwd: fixture, ...payload }) })
  }

  async stop() {
    if (this.stopped) return
    this.stopped = true
    if (this.child === undefined || this.child.exitCode !== null) return
    const exited = new Promise(resolveExit => this.child.once('exit', () => resolveExit()))
    this.child.kill('SIGTERM')
    const timer = setTimeout(() => { if (this.child.exitCode === null) this.child.kill('SIGKILL') }, 8000)
    timer.unref?.()
    await exited
    clearTimeout(timer)
  }
}

function patchBundle(source, variant) {
  const anchor = 'import { setTimeout as setTimeout$1 } from ' + JSON.stringify('node:timers/promises') + ';'
  if (!source.includes(anchor)) throw new PreconditionError('lib/index.js has no timers import anchor; rebuild with npm run bundle')
  const helper = [
    '',
    'import { mkdirSync as __k1MkdirSync, existsSync as __k1ExistsSync } from ' + JSON.stringify('node:fs') + ';',
    'const K1_TEST_BUNDLE_MARKER = ' + JSON.stringify(MARKER) + ';',
    'const __k1PauseArray = new Int32Array(new SharedArrayBuffer(4));',
    'function k1TestHost() { return process.env.KANBAN_K1_TEST_HOST || hostname(); }',
    'if (process.env.KANBAN_K1_MARKER_FILE) {',
    '  try {',
    '    __k1MkdirSync(dirname(process.env.KANBAN_K1_MARKER_FILE), { recursive: true });',
    '    writeFileSync(process.env.KANBAN_K1_MARKER_FILE, JSON.stringify({ marker: K1_TEST_BUNDLE_MARKER, host: k1TestHost(), pid: process.pid, node: process.version, bundleSha256: process.env.KANBAN_K1_BUNDLE_SHA256 ?? null, variant: process.env.KANBAN_K1_VARIANT ?? null, loadedAt: Date.now() }) + String.fromCharCode(10), ' + JSON.stringify('utf8') + ');',
    '  } catch (error) { process.stderr.write(' + JSON.stringify('k1-test-bundle: marker write failed: ') + ' + String(error) + String.fromCharCode(10)); }',
    '}',
    'async function k1TestPause(path, tmp) {',
    '  const flag = process.env.KANBAN_K1_PAUSE_FLAG;',
    '  if (!flag || !__k1ExistsSync(flag)) return;',
    '  const ready = process.env.KANBAN_K1_PAUSE_READY;',
    '  const resume = process.env.KANBAN_K1_PAUSE_RESUME;',
    '  if (!ready || !resume) throw new Error(' + JSON.stringify('kanban: K1 pause flag is set but READY/RESUME are not configured') + ');',
    '  writeFileSync(ready, JSON.stringify({ marker: K1_TEST_BUNDLE_MARKER, host: k1TestHost(), pid: process.pid, target: path, tmp, mode: process.env.KANBAN_K1_PAUSE_MODE ?? ' + JSON.stringify('sync') + ', wroteTempAt: Date.now() }) + String.fromCharCode(10), ' + JSON.stringify('utf8') + ');',
    '  const deadline = Date.now() + 120000;',
    '  const asyncMode = process.env.KANBAN_K1_PAUSE_MODE === ' + JSON.stringify('async') + ';',
    '  while (!__k1ExistsSync(resume)) {',
    '    if (Date.now() > deadline) throw new Error(' + JSON.stringify('kanban: K1 test pause timed out waiting for resume') + ');',
    '    if (asyncMode) await new Promise((resolvePause) => setTimeout(resolvePause, 50));',
    '    else Atomics.wait(__k1PauseArray, 0, 0, 50);',
    '  }',
    '}',
    '',
  ].join(NL)
  let patched = source.replace(anchor, anchor + helper)
  patched = patched.replace('const BOARD_LOCK_HEARTBEAT_MS = 2e3;', 'const BOARD_LOCK_HEARTBEAT_MS = Number(process.env.KANBAN_K1_HEARTBEAT_MS ?? 2e3);')
  patched = patched.replace('host: hostname(),', 'host: k1TestHost(),')
  const fenceAnchor = TAB + TAB + 'fence?.();'
  patched = patched.replace(fenceAnchor, TAB + TAB + 'await k1TestPause(path, tmp);' + NL + fenceAnchor)
  if (variant === 'no-fence') {
    patched = patched.replace('function fenceBoardLock(cwd) {', 'function fenceBoardLock(cwd) {' + NL + TAB + 'if (process.env.KANBAN_K1_FENCE_DISABLE === ' + JSON.stringify('1') + ') return;')
  }
  for (const needle of ['host: k1TestHost(),', 'KANBAN_K1_HEARTBEAT_MS', 'await k1TestPause(path, tmp);']) {
    if (!patched.includes(needle)) throw new PreconditionError('bundle patch anchor missing: ' + needle)
  }
  if (variant === 'no-fence' && !patched.includes('KANBAN_K1_FENCE_DISABLE')) throw new PreconditionError('no-fence mutation patch is missing')
  return patched
}

async function ensureBundle(ctx, variant) {
  if (ctx.bundles.has(variant)) return ctx.bundles.get(variant)
  const source = await readFile(join(REPO, 'lib/index.js'), 'utf8')
  const patched = patchBundle(source, variant)
  const dir = join(ctx.root, 'bundles', variant)
  await mkdir(join(dir, 'lib'), { recursive: true })
  const entry = join(dir, 'lib/index.js')
  await writeFile(entry, patched)
  await symlink(join(REPO, 'node_modules'), join(dir, 'node_modules'))
  const bundle = { variant, entry, sha256: sha256(patched), url: 'file://' + entry }
  ctx.bundles.set(variant, bundle)
  return bundle
}

async function ensureOverlay(ctx, variant) {
  if (ctx.overlays.has(variant)) return ctx.overlays.get(variant)
  const bundle = await ensureBundle(ctx, variant)
  const path = join(ctx.root, 'overlay-' + variant + '.yml')
  await writeFile(path, JSON.stringify([{ insert: [{ id: 'dsh-kanban-k1-test', name: bundle.url }] }]) + NL)
  ctx.overlays.set(variant, path)
  return path
}

function startInstance(ctx, options) {
  const instance = new Instance({ root: ctx.root, timeoutMs: ctx.timeoutMs, ...options })
  ctx.instances.push(instance)
  return instance
}

async function sharedReader(ctx) {
  if (ctx.reader !== undefined) return ctx.reader
  const bundle = await ensureBundle(ctx, 'green')
  const overlay = await ensureOverlay(ctx, 'green')
  const authFixture = join(ctx.root, 'workspace-reader-auth')
  await mkdir(authFixture, { recursive: true })
  const reader = startInstance(ctx, { name: 'reader-b', host: HOST_B, bundle, overlay })
  await reader.start()
  await reader.authenticate(authFixture)
  await reader.checkMarker(bundle)
  ctx.reader = reader
  return reader
}

async function waitForFile(path, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(path)) return true
    await delay(25)
  }
  return false
}

async function readBoardJson(fixture) {
  let raw
  try {
    raw = await readFile(join(fixture, 'KANBAN.json'), 'utf8')
  } catch (error) {
    throw new VerificationError('fixture board is missing: ' + error.message)
  }
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new VerificationError('fixture board is not valid JSON: ' + error.message)
  }
}

function parseJsonBody(result, label) {
  try {
    return JSON.parse(result.body)
  } catch (error) {
    throw new VerificationError(label + ': response body is not JSON (status ' + result.status + '): ' + result.body.slice(0, 300))
  }
}

async function findLeftovers(dir) {
  const found = []
  const walk = async current => {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) { await walk(path); continue }
      if (entry.name.endsWith('.tmp') || entry.name.includes('.stale-')) found.push(path)
    }
  }
  await walk(dir)
  return found
}

async function phaseA(ctx) {
  const fixture = join(ctx.root, 'workspace-phase-a')
  await mkdir(fixture, { recursive: true })
  const bundle = await ensureBundle(ctx, 'green')
  const overlay = await ensureOverlay(ctx, 'green')
  const writer = startInstance(ctx, { name: 'phase-a-writer-a', host: HOST_A, bundle, overlay })
  const reader = await sharedReader(ctx)
  await writer.start()
  await writer.authenticate(fixture)
  await writer.checkMarker(bundle)
  await writer.checkEmptyProfile()
  await reader.checkEmptyProfile()
  check(writer.env.DSH_HOME !== reader.env.DSH_HOME, 'phase A: the two instances use distinct DSH_HOME directories')
  check(writer.env.DSH_AGENTS_HOME !== reader.env.DSH_AGENTS_HOME, 'phase A: the two instances use distinct DSH_AGENTS_HOME directories')
  check(writer.env.DSH_HOME.startsWith(ctx.root), 'phase A: the writer DSH_HOME is inside the temp root', writer.env.DSH_HOME)
  check(reader.env.DSH_HOME.startsWith(ctx.root), 'phase A: the reader DSH_HOME is inside the temp root', reader.env.DSH_HOME)
  const empty = await writer.getBoard(fixture)
  check(empty.status === 200, 'phase A: authenticated GET /kanban/api is 200', 'status=' + empty.status)
  check(parseJsonBody(empty, 'phase A GET').cards.length === 0, 'phase A: the fresh fixture board is empty')
  const added = await writer.post(fixture, { op: 'add', title: 'phase-a card' })
  check(added.status === 200, 'phase A: POST /kanban/api add is 200', 'status=' + added.status)
  const addedView = parseJsonBody(added, 'phase A add')
  check(addedView.cards.length === 1 && addedView.cards[0].title === 'phase-a card', 'phase A: the added card is in the response view')
  const seen = await reader.getBoard(fixture)
  check(seen.status === 200, 'phase A: the second instance GET is 200', 'status=' + seen.status)
  check(parseJsonBody(seen, 'phase A reader GET').cards.some(card => card.title === 'phase-a card'), 'phase A: the second dsh web instance sees the committed card')
  const invalid = await writer.post(fixture, { op: 'not-a-real-op' })
  check(invalid.status === 400, 'phase A: a mutation error is HTTP 400, not 500', 'status=' + invalid.status)
  check(invalid.body.includes('unknown op'), 'phase A: the 400 body carries the mutation message')
  check(invalid.status !== 500, 'phase A: the mutation error is not a 500')
  const boardSha256 = sha256(await readFile(join(fixture, 'KANBAN.json')))
  note('phase A fixture board sha256 ' + boardSha256)
  await writer.stop()
  return { fixture, boardSha256, instances: [writer.describe(), reader.describe()] }
}

const MUTANT_SPECS = {
  'no-fence': { name: 'mutant-no-fence', expect: 'lost-update', variant: 'no-fence', pauseEnabled: true, pauseMode: 'sync' },
  'heartbeat': { name: 'mutant-heartbeat', expect: 'lock-timeout', variant: 'green', pauseEnabled: true, pauseMode: 'async', heartbeatMs: '2000' },
  'no-pause': { name: 'mutant-no-pause', expect: 'no-pause', variant: 'green', pauseEnabled: false },
}

async function takeoverScenario(ctx, spec) {
  const fixture = join(ctx.root, 'workspace-' + spec.name)
  await mkdir(fixture, { recursive: true })
  const signals = join(ctx.root, 'signals-' + spec.name)
  await mkdir(signals, { recursive: true })
  const flag = join(signals, 'pause.flag')
  const ready = join(signals, 'pause.ready')
  const resume = join(signals, 'pause.resume')
  const bundle = await ensureBundle(ctx, spec.variant)
  const overlay = await ensureOverlay(ctx, spec.variant)
  const extraEnv = {}
  if (spec.pauseEnabled) {
    extraEnv.KANBAN_K1_PAUSE_FLAG = flag
    extraEnv.KANBAN_K1_PAUSE_READY = ready
    extraEnv.KANBAN_K1_PAUSE_RESUME = resume
    extraEnv.KANBAN_K1_PAUSE_MODE = spec.pauseMode
  }
  if (spec.heartbeatMs !== undefined) extraEnv.KANBAN_K1_HEARTBEAT_MS = spec.heartbeatMs
  if (spec.variant === 'no-fence') extraEnv.KANBAN_K1_FENCE_DISABLE = '1'
  const writer = startInstance(ctx, { name: spec.name + '-a', host: HOST_A, bundle, overlay, extraEnv })
  const reader = await sharedReader(ctx)
  await writer.start()
  await writer.authenticate(fixture)
  await writer.checkMarker(bundle)
  const lockPath = join(fixture, 'KANBAN.json.lock')
  const record = { scenario: spec.name, expect: spec.expect, variant: spec.variant, fixture, instances: [writer.describe(), reader.describe()] }
  if (spec.pauseEnabled) await writeFile(flag, 'pause' + NL)
  const pending = writer.post(fixture, { op: 'add', title: STALE_WRITER_TITLE })
  if (!spec.pauseEnabled) {
    const readySeen = await waitForFile(ready, 6000)
    const writerResult = await pending
    check(!readySeen, 'no-pause mutant: the pause hook never engages (ready file absent)')
    check(writerResult.status === 200, 'no-pause mutant: the writer commits normally (predicted: no deterministic window)', 'status=' + writerResult.status)
    const readerResult = await reader.post(fixture, { op: 'add', title: NEWER_TITLE })
    check(readerResult.status === 200, 'no-pause mutant: the second writer commits normally')
    const board = await readBoardJson(fixture)
    const titles = board.cards.map(card => card.title)
    check(titles.includes(STALE_WRITER_TITLE) && titles.includes(NEWER_TITLE), 'no-pause mutant: both writes land; the green 400 assertion would not hold')
    record.writerStatus = writerResult.status
    record.readerStatus = readerResult.status
    record.titles = titles
    record.pauseHookEngaged = readySeen
    await writer.stop()
    return record
  }
  const readySeen = await waitForFile(ready, READY_TIMEOUT_MS)
  if (!readySeen) throw new VerificationError(spec.name + ': the pause hook did not engage within ' + READY_TIMEOUT_MS + 'ms; the deterministic window was not constructed')
  const readyInfo = JSON.parse(await readFile(ready, 'utf8'))
  check(readyInfo.mode === spec.pauseMode, spec.name + ': the pause hook is in ' + spec.pauseMode + ' mode')
  check(readyInfo.host === HOST_A, spec.name + ': the paused writer is on the foreign test host')
  check(existsSync(lockPath), spec.name + ': the writer holds KANBAN.json.lock while paused')
  const lockInfo = JSON.parse(await readFile(lockPath, 'utf8'))
  check(lockInfo.host === HOST_A, spec.name + ': the lock records the foreign writer host', 'lock.host=' + lockInfo.host)
  check(lockInfo.pid === readyInfo.pid, spec.name + ': the lock pid matches the paused writer pid')
  const backdate = new Date(Date.now() - BACKDATE_MS)
  utimesSync(lockPath, backdate, backdate)
  const backdatedAgeMs = Math.round(Date.now() - statSync(lockPath).mtimeMs)
  check(backdatedAgeMs >= 120000, spec.name + ': the lock mtime is backdated past the 120 s cross-host stale limit', 'ageMs=' + backdatedAgeMs)
  record.backdatedAgeMs = backdatedAgeMs
  if (spec.expect === 'stolen') {
    await delay(2200)
    const observedAgeMs = Math.round(Date.now() - statSync(lockPath).mtimeMs)
    check(observedAgeMs > 120000, 'green: the backdated mtime is not refreshed while the writer is paused', 'observedAgeMs=' + observedAgeMs)
  }
  if (spec.expect === 'lock-timeout') {
    let freshAgeMs = undefined
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      freshAgeMs = Math.round(Date.now() - statSync(lockPath).mtimeMs)
      if (freshAgeMs < 5000) break
      await delay(100)
    }
    check(freshAgeMs !== undefined && freshAgeMs < 5000, 'heartbeat mutant: the 2 s heartbeat refreshes the lock mtime after the backdate', 'observedAgeMs=' + freshAgeMs)
    record.heartbeatFreshAgeMs = freshAgeMs
  }
  const readerStartedAt = Date.now()
  const readerResult = await reader.post(fixture, { op: 'add', title: NEWER_TITLE })
  record.readerStatus = readerResult.status
  record.readerDurationMs = Date.now() - readerStartedAt
  if (spec.expect === 'lock-timeout') {
    check(readerResult.status === 400, 'heartbeat mutant: the second writer cannot take over and is refused', 'status=' + readerResult.status)
    check(readerResult.body.includes('board is locked by'), 'heartbeat mutant: the refusal names the live lock holder')
    check(readerResult.body.includes(HOST_A), 'heartbeat mutant: the refusal names the foreign test host')
    check(record.readerDurationMs >= 9000, 'heartbeat mutant: the second writer waited out the 10 s lock deadline', 'durationMs=' + record.readerDurationMs)
    await writeFile(resume, 'resume' + NL)
    const writerResult = await pending
    check(writerResult.status === 200, 'heartbeat mutant: the paused writer commits after the reader gave up', 'status=' + writerResult.status)
    const board = await readBoardJson(fixture)
    const titles = board.cards.map(card => card.title)
    check(titles.includes(STALE_WRITER_TITLE), 'heartbeat mutant: the stale writer write lands because no takeover happened')
    check(!titles.includes(NEWER_TITLE), 'heartbeat mutant: the second writer never committed')
    check(!existsSync(lockPath), 'heartbeat mutant: the lock is released after the write')
    record.writerStatus = writerResult.status
    record.titles = titles
    record.leftovers = await findLeftovers(fixture)
    await writer.stop()
    return record
  }
  check(readerResult.status === 200, spec.name + ': the foreign-host writer takes over and commits', 'status=' + readerResult.status)
  check(!existsSync(lockPath), spec.name + ': the takeover writer released the lock after committing')
  await writeFile(resume, 'resume' + NL)
  const writerResult = await pending
  record.writerStatus = writerResult.status
  record.writerBody = parseJsonBody(writerResult, spec.name + ' writer result')
  const board = await readBoardJson(fixture)
  const titles = board.cards.map(card => card.title)
  record.titles = titles
  record.leftovers = await findLeftovers(fixture)
  record.lockReleased = !existsSync(lockPath)
  record.tempRemoved = !existsSync(readyInfo.tmp)
  if (spec.expect === 'lost-update') {
    check(writerResult.status === 200, 'no-fence mutant: the stale writer commits despite the takeover (predicted failure)', 'status=' + writerResult.status)
    check(titles.includes(STALE_WRITER_TITLE), 'no-fence mutant: the stale title overwrites the newer commit')
    check(!titles.includes(NEWER_TITLE), 'no-fence mutant: the newer commit is lost; the green assertions catch this regression')
    check(record.lockReleased === true, 'no-fence mutant: the lock is released')
    await writer.stop()
    return record
  }
  check(writerResult.status === 400, 'green: the stale writer gets HTTP 400', 'status=' + writerResult.status)
  check(writerResult.status !== 500, 'green: the stolen-write response is not a 500')
  check(record.writerBody.error.includes(TAKEN_OVER), 'green: the 400 body says the lock was taken over before the write committed')
  check(titles.includes(NEWER_TITLE), 'green: the newer commit survives')
  check(!titles.includes(STALE_WRITER_TITLE), 'green: the stale title never lands')
  check(record.leftovers.length === 0, 'green: no *.tmp or *.stale-* leftovers in the fixture', record.leftovers.join(', '))
  check(record.lockReleased === true, 'green: KANBAN.json.lock is released')
  check(record.tempRemoved === true, 'green: the aborted writer removed its temp file', readyInfo.tmp)
  const retried = await writer.post(fixture, { op: 'add', title: RETRY_TITLE })
  check(retried.status === 200, 'green: the aborted writer can retry after the 400', 'status=' + retried.status)
  const afterRetry = await readBoardJson(fixture)
  const afterTitles = afterRetry.cards.map(card => card.title)
  check(afterTitles.includes(NEWER_TITLE) && afterTitles.includes(RETRY_TITLE), 'green: the retry lands on top of the newer commit without losing it')
  record.retryStatus = retried.status
  record.afterRetryTitles = afterTitles
  record.boardSha256 = sha256(JSON.stringify(afterRetry))
  await writer.stop()
  return record
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(String(error))
    return 2
  }
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  const root = await mkdtemp(join(tmpdir(), 'dsh-k1-runtime-'))
  const ctx = { root, instances: [], bundles: new Map(), overlays: new Map(), reader: undefined, timeoutMs: options.timeoutMs }
  let exitCode = 0
  const results = { meta: null, phaseA: null, phaseB: null, mutants: null }
  try {
    await preflight(options)
    const runtime = await runtimeIdentity()
    const shippingSha256 = sha256File(join(REPO, 'lib/index.js'))
    console.log('K1 cross-host stale-writer runtime verification')
    console.log('  repo: ' + REPO)
    console.log('  baseline: dsh-kanban ' + BASELINE_VERSION + ' @ ' + BASELINE_COMMIT)
    console.log('  shipping lib/index.js sha256: ' + shippingSha256)
    console.log('  node: ' + runtime.node + ' (' + runtime.nodePath + ')')
    console.log('  dsh runtime: ' + runtime.dshVersion + ' (' + runtime.dshBinSha256.slice(0, 12) + '...)')
    results.meta = { root, baselineCommit: BASELINE_COMMIT, baselineVersion: BASELINE_VERSION, shippingLibSha256: shippingSha256, runtime, startedAt: new Date().toISOString() }
    if (options.mode === 'mutant') {
      const spec = MUTANT_SPECS[options.mutant]
      if (spec === undefined) throw new PreconditionError('unknown mutant ' + JSON.stringify(options.mutant) + '; expected one of ' + Object.keys(MUTANT_SPECS).join(', '))
      results.mutants = { [options.mutant]: await takeoverScenario(ctx, spec) }
    } else {
      results.phaseA = await phaseA(ctx)
      results.phaseB = await takeoverScenario(ctx, { name: 'green', expect: 'stolen', variant: 'green', pauseEnabled: true, pauseMode: 'sync' })
      if (options.mode === 'all') {
        const mutants = {}
        for (const key of ['no-fence', 'heartbeat', 'no-pause']) mutants[key] = await takeoverScenario(ctx, MUTANT_SPECS[key])
        results.mutants = mutants
      }
    }
    const passed = checks.filter(entry => entry.ok).length
    console.log('')
    console.log('RESULT: PASS (' + passed + '/' + checks.length + ' checks)')
  } catch (error) {
    exitCode = error instanceof PreconditionError ? 2 : 1
    console.error('')
    console.error('RESULT: FAIL (' + (error instanceof PreconditionError ? 'precondition' : 'verification') + ': ' + error.message + ')')
    for (const instance of ctx.instances) {
      if (instance.output === '') continue
      console.error('--- ' + instance.name + ' log tail (redacted) ---')
      for (const line of instance.logTail(40).split(NL)) console.error(line)
    }
  } finally {
    await Promise.all(ctx.instances.map(instance => instance.stop().catch(() => {})))
    const keep = options.keep === true || exitCode !== 0
    if (!keep) await rm(root, { recursive: true, force: true }).catch(() => {})
    const evidence = { generatedAt: new Date().toISOString(), exitCode, keptArtifacts: keep, root, checks, results }
    if (options.json !== undefined) {
      await writeFile(options.json, JSON.stringify(evidence, null, 2) + NL)
      console.log('evidence written to ' + options.json)
    }
    console.log(keep ? 'temp artifacts kept at ' + root : 'temp artifacts removed')
  }
  return exitCode
}

main().then(code => { process.exitCode = code }).catch(error => { console.error(error); process.exitCode = 1 })