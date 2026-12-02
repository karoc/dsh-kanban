/**
 * Route-level tests for the host half's /kanban/* data channel — specifically
 * the trust fence, which had to survive an upstream removal.
 *
 * DSH ≤ 0.1.x exposed `Connection.requestRejection` and routes registered on
 * `webServer` bypassed the page authentication, so the plugin called it first.
 * DSH 0.2.x REMOVED that method: `webServer` now defaults every route to
 * `auth: 'required'` (an unauthenticated request is answered 401 before a
 * handler runs) and passes the admitted Peer as the handler's third argument.
 * The unguarded call threw, and the server's last-resort guard answered **400
 * with an empty body** — in a real browser that was "Unexpected end of JSON
 * input" on every board read, i.e. an empty board page on dsh 0.2.2-rc.3.
 *
 * These tests run against the BUILT bundle (`npm run bundle`) because that is
 * what the host loads. Run: node --test scripts/routes.spec.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { Context, Service } = await import('@deepseek-ai/cordis')
const { default: SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt')
const { ToolRuntime } = await import('@deepseek-ai/dsh-tools')
const kanban = await import('../lib/index.js')

/** A Response stand-in with the surface the route handlers use. */
function fakeResponse() {
  let finish
  const ended = new Promise(resolve => { finish = resolve })
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    writableEnded: false,
    writeHead(code, headers) {
      this.statusCode = code
      Object.assign(this.headers, headers ?? {})
      return this
    },
    setHeader(key, value) { this.headers[key.toLowerCase()] = value },
    end(chunk) {
      if (chunk !== undefined) this.body += String(chunk)
      this.writableEnded = true
      finish(this)
    },
    once() {},
    on() {},
    off() {},
  }
  return { res, ended }
}

/**
 * A request stand-in. GET handlers only read method/url/headers; POST handlers
 * stream the body through on('data')/on('end'), so a body is emitted on the
 * next tick — after readBody has attached its listeners.
 */
function fakeRequest(url, headers = {}, options = {}) {
  const listeners = new Map()
  let started = false
  /** Emit the body once the reader has attached BOTH data and end listeners. */
  const start = () => {
    if (started || options.body === undefined || req.destroyed) return
    started = true
    queueMicrotask(() => {
      if (req.destroyed) return
      const chunk = Buffer.isBuffer(options.body) ? options.body : Buffer.from(options.body)
      for (const listener of listeners.get('data') ?? []) listener(chunk)
      for (const listener of listeners.get('end') ?? []) listener()
    })
  }
  const req = {
    method: options.method ?? 'GET',
    url,
    headers,
    destroyed: false,
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      if (event === 'end') start()
      return req
    },
    once(event, listener) { return req.on(event, listener) },
    off() { return req },
    destroy() { req.destroyed = true },
  }
  return req
}

/**
 * Boot the plugin on a bare context and capture the routes it registers.
 * @param host - `'old'` = Connection exposes requestRejection (≤0.1.x),
 *   `'new'` = the 0.2.x shape where that method is gone.
 */
async function boot(host, workspace) {
  const routes = new Map()
  class FakeWebServer extends Service {
    constructor(ctx) { super(ctx, 'webServer') }
    register(route) { routes.set(route.path, route); return () => routes.delete(route.path) }
  }
  class FakeCommands extends Service {
    constructor(ctx) { super(ctx, 'commands') }
    register() { return () => {} }
  }
  class OldConnection extends Service {
    constructor(ctx) { super(ctx, 'connection') }
    requestRejection(req) { return req.headers['x-test-untrusted'] !== undefined ? 403 : undefined }
  }
  class NewConnection extends Service {
    constructor(ctx) { super(ctx, 'connection') }
    // DSH 0.2.x: no requestRejection — the webServer owns the decision.
  }
  const ctx = new Context()
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, {})
  await ctx.plugin(FakeWebServer)
  await ctx.plugin(FakeCommands)
  await ctx.plugin(host === 'old' ? OldConnection : NewConnection)
  await ctx.plugin(kanban)
  // Registration is effect-driven; a fixed 200ms sleep flakes under the
  // full-suite CPU load (the archive route can appear later than /kanban/api).
  // Poll for the complete route set up to a bounded deadline instead.
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (routes.has('/kanban/api') && routes.has('/kanban/archive')
      && routes.has('/kanban/counts') && routes.has('/kanban/spec')) break
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  if (!routes.has('/kanban/api') || !routes.has('/kanban/archive')
    || !routes.has('/kanban/counts') || !routes.has('/kanban/spec')) {
    throw new Error(`kanban routes did not register within 5s: ${[...routes.keys()].join(', ')}`)
  }
  return { ctx, routes }
}

const apiQuery = (workspace) => `/kanban/api?cwd=${encodeURIComponent(workspace)}`
const archiveQuery = (workspace) => `/kanban/archive?cwd=${encodeURIComponent(workspace)}`

/** Dispatch one request through a captured route and wait for its response. */
async function dispatch(route, req, options = {}) {
  // `peer: undefined` is meaningful (a host that admitted nobody), so the
  // default must not overwrite an explicitly passed undefined.
  const peer = 'peer' in options ? options.peer : { sessionId: 'peer-test' }
  const { res, ended } = fakeResponse()
  await route.handler(req, res, peer)
  await Promise.race([ended, new Promise(resolve => setTimeout(resolve, 3000))])
  return res
}

/** A JSON POST request to /kanban/archive. */
function archivePost(workspace, body, headers = {}) {
  return fakeRequest('/kanban/archive', { 'content-type': 'application/json', ...headers }, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** One archived card fixture (numeric timestamps: no normalization involved). */
const archivedCard = (id, overrides = {}) => ({
  id,
  title: `归档卡 ${id}`,
  description: `desc-${id}`,
  summary: `summary-${id}`,
  rationale: `why-${id}`,
  rejected: `rejected-${id}`,
  status: 'done',
  tags: ['archived'],
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_500,
  ...overrides,
})

/** Seed THIS TEMP workspace's archive (never the real .agents/notes/archive.json). */
async function seedArchive(workspace, cards) {
  await mkdir(join(workspace, '.agents', 'notes'), { recursive: true })
  await writeFile(join(workspace, '.agents', 'notes', 'archive.json'), JSON.stringify({ version: 1, archived: cards }, null, 2) + '\n', 'utf8')
}

/** The archive file path inside a temp workspace. */
const archiveFile = (workspace) => join(workspace, '.agents', 'notes', 'archive.json')

test('kanban routes answer on a DSH 0.2.x host that removed Connection.requestRejection', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-routes-new-'))
  try {
    await writeFile(join(workspace, 'KANBAN.json'), JSON.stringify({
      version: 1,
      cards: [{
        id: 'card-live', title: 'live route card', status: 'done', tags: ['route'],
        createdAt: 1, updatedAt: 2, summary: 's', rationale: 'r', rejected: 'x',
      }],
    }), 'utf8')
    const { routes } = await boot('new', workspace)
    const route = routes.get('/kanban/api')
    assert.ok(route, '/kanban/api must be registered')
    assert.equal(route.kind, 'prefix')

    const { res, ended } = fakeResponse()
    // The peer is what the 0.2.x host admits before dispatching the handler.
    await route.handler(fakeRequest(apiQuery(workspace)), res, { sessionId: 'peer-1' })
    await Promise.race([ended, new Promise(resolve => setTimeout(resolve, 3000))])

    assert.equal(res.statusCode, 200, `expected 200 from the route, got ${res.statusCode} (body: ${res.body})`)
    const payload = JSON.parse(res.body)
    assert.equal(payload.ok, true)
    assert.equal(payload.cards.length, 1)
    assert.equal(payload.cards[0].id, 'card-live')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('an unauthenticated request with no Peer and no fence fails closed', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-routes-closed-'))
  try {
    await writeFile(join(workspace, 'KANBAN.json'), JSON.stringify({ version: 1, cards: [] }), 'utf8')
    const { routes } = await boot('new', workspace)
    const { res, ended } = fakeResponse()
    // No third argument: exactly what a host that failed to authenticate would pass.
    await routes.get('/kanban/api').handler(fakeRequest(apiQuery(workspace)), res)
    await Promise.race([ended, new Promise(resolve => setTimeout(resolve, 3000))])
    assert.equal(res.statusCode, 401)
    assert.equal(res.body.includes('authenticated session'), true)
    assert.equal(res.body.includes('"cards"'), false, 'an unauthenticated request must not read the board')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a DSH 0.1.x host keeps the Connection trust fence (403 for an untrusted request)', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-routes-old-'))
  try {
    await writeFile(join(workspace, 'KANBAN.json'), JSON.stringify({ version: 1, cards: [] }), 'utf8')
    const { routes } = await boot('old', workspace)

    const untrusted = fakeResponse()
    await routes.get('/kanban/counts').handler(fakeRequest(`/kanban/counts?cwd=${encodeURIComponent(workspace)}`, { 'x-test-untrusted': '1' }), untrusted.res)
    await Promise.race([untrusted.ended, new Promise(resolve => setTimeout(resolve, 3000))])
    assert.equal(untrusted.res.statusCode, 403)
    assert.equal(untrusted.res.body.includes('"open"'), false)

    const trusted = fakeResponse()
    await routes.get('/kanban/counts').handler(fakeRequest(`/kanban/counts?cwd=${encodeURIComponent(workspace)}`), trusted.res)
    await Promise.race([trusted.ended, new Promise(resolve => setTimeout(resolve, 3000))])
    assert.equal(trusted.res.statusCode, 200)
    assert.equal(JSON.parse(trusted.res.body).ok, true)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

// ── Archive route (0.2.16): read + edit under the same fence ────────────────

test('GET /kanban/archive returns every archived card, or an empty view when the file is missing', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-archive-get-'))
  try {
    const { routes } = await boot('new', workspace)
    const route = routes.get('/kanban/archive')
    assert.ok(route, '/kanban/archive must be registered')
    assert.equal(route.kind, 'prefix')

    const empty = await dispatch(route, fakeRequest(archiveQuery(workspace)))
    assert.equal(empty.statusCode, 200, empty.body)
    const emptyPayload = JSON.parse(empty.body)
    assert.equal(emptyPayload.ok, true)
    assert.deepEqual(emptyPayload.archived, [])
    assert.equal(emptyPayload.count, 0)

    await seedArchive(workspace, [archivedCard('card-old-a'), archivedCard('card-old-b')])
    const full = await dispatch(route, fakeRequest(archiveQuery(workspace)))
    assert.equal(full.statusCode, 200, full.body)
    const payload = JSON.parse(full.body)
    assert.equal(payload.ok, true)
    assert.equal(payload.count, 2)
    assert.deepEqual(payload.archived.map(card => card.id), ['card-old-a', 'card-old-b'])
    assert.equal(payload.archived[0].summary, 'summary-card-old-a')
    assert.equal(payload.path, archiveFile(workspace))
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('POST /kanban/archive updates one archived card and leaves the rest intact', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-archive-post-'))
  try {
    const cards = [archivedCard('card-a'), archivedCard('card-b'), archivedCard('card-c')]
    await seedArchive(workspace, cards)
    const { routes } = await boot('new', workspace)
    const res = await dispatch(routes.get('/kanban/archive'), archivePost(workspace, {
      cwd: workspace,
      op: 'update',
      id: 'card-b',
      title: '修好的标题',
      summary: '修好的 summary',
      tags: [' fixed ', 'fixed'],
    }))
    assert.equal(res.statusCode, 200, res.body)
    const payload = JSON.parse(res.body)
    assert.equal(payload.ok, true)
    assert.equal(payload.count, 3)
    const updated = payload.archived.find(card => card.id === 'card-b')
    assert.equal(updated.title, '修好的标题')
    assert.equal(updated.summary, '修好的 summary')
    assert.equal(updated.status, 'done')
    assert.equal(updated.createdAt, cards[1].createdAt)
    assert.deepEqual(updated.tags, ['fixed'])

    const disk = JSON.parse(await readFile(archiveFile(workspace), 'utf8'))
    assert.equal(disk.archived.length, 3)
    // The other two cards are untouched, field for field.
    assert.deepEqual(disk.archived[0], cards[0])
    assert.deepEqual(disk.archived[2], cards[2])
    assert.equal(disk.archived[1].title, '修好的标题')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('archive routes fail closed without a Peer and keep the DSH 0.1.x fence', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-archive-auth-'))
  try {
    await seedArchive(workspace, [archivedCard('card-a')])
    const newHost = await boot('new', workspace)
    const noPeer = await dispatch(newHost.routes.get('/kanban/archive'), fakeRequest(archiveQuery(workspace)), { peer: undefined })
    assert.equal(noPeer.statusCode, 401)
    assert.equal(noPeer.body.includes('authenticated session'), true)
    assert.equal(noPeer.body.includes('"archived"'), false, 'an unauthenticated request must not read the archive')

    const before = await readFile(archiveFile(workspace), 'utf8')
    const noPeerPost = await dispatch(newHost.routes.get('/kanban/archive'), archivePost(workspace, {
      cwd: workspace, op: 'update', id: 'card-a', title: 'unauthenticated',
    }), { peer: undefined })
    assert.equal(noPeerPost.statusCode, 401)
    assert.equal(await readFile(archiveFile(workspace), 'utf8'), before, 'an unauthenticated POST must not mutate the archive')

    const oldHost = await boot('old', workspace)
    const untrusted = await dispatch(oldHost.routes.get('/kanban/archive'), fakeRequest(archiveQuery(workspace), { 'x-test-untrusted': '1' }))
    assert.equal(untrusted.statusCode, 403)
    assert.equal(untrusted.body.includes('"archived"'), false)
    const untrustedPost = await dispatch(oldHost.routes.get('/kanban/archive'), archivePost(workspace, {
      cwd: workspace, op: 'update', id: 'card-a', title: 'untrusted',
    }, { 'x-test-untrusted': '1' }))
    assert.equal(untrustedPost.statusCode, 403)
    assert.equal(await readFile(archiveFile(workspace), 'utf8'), before, 'an untrusted POST must not mutate the archive')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('POST /kanban/archive requires application/json (415)', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-archive-ctype-'))
  try {
    await seedArchive(workspace, [archivedCard('card-a')])
    const before = await readFile(archiveFile(workspace), 'utf8')
    const { routes } = await boot('new', workspace)
    const res = await dispatch(routes.get('/kanban/archive'), fakeRequest('/kanban/archive', { 'content-type': 'text/plain' }, {
      method: 'POST',
      body: JSON.stringify({ cwd: workspace, op: 'update', id: 'card-a', title: 'form post' }),
    }))
    assert.equal(res.statusCode, 415)
    assert.match(res.body, /content-type must be application\/json/)
    assert.equal(await readFile(archiveFile(workspace), 'utf8'), before, 'a rejected content type must not mutate the archive')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('GET /kanban/archive rejects a missing, relative or nonexistent cwd', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-archive-cwd-'))
  try {
    const { routes } = await boot('new', workspace)
    const route = routes.get('/kanban/archive')

    const missing = await dispatch(route, fakeRequest('/kanban/archive'))
    assert.equal(missing.statusCode, 400)
    assert.match(missing.body, /requires a cwd/)

    const relative = await dispatch(route, fakeRequest('/kanban/archive?cwd=relative%2Fpath'))
    assert.equal(relative.statusCode, 400)
    assert.match(relative.body, /absolute path/)

    const absent = await dispatch(route, fakeRequest('/kanban/archive?cwd=' + encodeURIComponent('/tmp/kanban-no-such-workspace-' + process.pid)))
    assert.equal(absent.statusCode, 400)
    assert.match(absent.body, /workspace does not exist/)

    const postMissing = await dispatch(route, archivePost(workspace, { op: 'update', id: 'card-a', title: 'x' }))
    assert.equal(postMissing.statusCode, 400)
    assert.match(postMissing.body, /requires a cwd/)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('archive route answers 405 for methods other than GET/POST', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-archive-method-'))
  try {
    await seedArchive(workspace, [archivedCard('card-a')])
    const { routes } = await boot('new', workspace)
    const res = await dispatch(routes.get('/kanban/archive'), fakeRequest(archiveQuery(workspace), {}, { method: 'PUT' }))
    assert.equal(res.statusCode, 405)
    assert.match(res.body, /not allowed/)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('POST /kanban/archive rejects invalid JSON, unknown ops and immutable fields with 400', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-archive-bad-'))
  try {
    const cards = [archivedCard('card-a')]
    await seedArchive(workspace, cards)
    const before = await readFile(archiveFile(workspace), 'utf8')
    const { routes } = await boot('new', workspace)
    const route = routes.get('/kanban/archive')
    const cases = [
      [fakeRequest('/kanban/archive', { 'content-type': 'application/json' }, { method: 'POST', body: '{ not json' }), /invalid JSON body/],
      [archivePost(workspace, { cwd: workspace, op: 'archive', id: 'card-a' }), /unknown archive op/],
      [archivePost(workspace, { cwd: workspace, op: 'update', id: 'card-a', status: 'todo' }), /cannot change status/],
      [archivePost(workspace, { cwd: workspace, op: 'update', id: 'card-a', createdAt: 1 }), /cannot change createdAt/],
      [archivePost(workspace, { cwd: workspace, op: 'update', id: 'card-a', updatedAt: 1 }), /cannot change updatedAt/],
      [archivePost(workspace, { cwd: workspace, op: 'update', id: 'card-a', tags: 'nope' }), /tags must be an array/],
      [archivePost(workspace, { cwd: workspace, op: 'update', id: 'card-missing', title: 'x' }), /no archived card/],
      [archivePost(workspace, { cwd: workspace, op: 'update', id: 'card-a', title: '   ' }), /non-empty/],
    ]
    for (const [req, expected] of cases) {
      const res = await dispatch(route, req)
      assert.equal(res.statusCode, 400, String(expected) + ': ' + res.body)
      assert.match(res.body, expected)
    }
    assert.equal(await readFile(archiveFile(workspace), 'utf8'), before, 'every rejected edit must leave the archive untouched')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('POST /kanban/archive rejects a body over the 256 KiB limit with 413', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kanban-archive-large-'))
  try {
    await seedArchive(workspace, [archivedCard('card-a')])
    const before = await readFile(archiveFile(workspace), 'utf8')
    const { routes } = await boot('new', workspace)
    const huge = JSON.stringify({ cwd: workspace, op: 'update', id: 'card-a', summary: 'x'.repeat(300 * 1024) })
    const res = await dispatch(routes.get('/kanban/archive'), fakeRequest('/kanban/archive', { 'content-type': 'application/json' }, {
      method: 'POST',
      body: huge,
    }))
    assert.equal(res.statusCode, 413, res.body)
    assert.match(res.body, /too large/)
    assert.equal(await readFile(archiveFile(workspace), 'utf8'), before)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
