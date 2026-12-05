/**
 * Unit tests for the KANBAN.json domain (board-core.ts): CRUD, validation,
 * atomic writes, and file-shape guards. Runs on the built lib with node:test.
 * Run: node --test scripts/board-core.spec.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  addCard,
  archivePath,
  boardPath,
  withBoardLock,
  isBoardCard,
  isBoardData,
  readArchive,
  readBoard,
  removeCard,
  renameWithRetry,
  renderCardLine,
  updateArchivedCard,
  updateCard,
} from '../src/board-core.ts'

/** Mutation helpers: tests assert on the fresh view, not the mutation envelope. */
const add = async (ws, input) => (await addCard(ws, input)).view
const update = async (ws, id, input) => (await updateCard(ws, id, input)).view
const remove = async (ws, id) => (await removeCard(ws, id)).view

/** Create a fresh temp workspace per test. */
async function freshWorkspace() {
  return await mkdtemp(join(tmpdir(), 'kanban-test-'))
}

/**
 * One archived card fixture with every field set. Timestamps are explicit
 * numbers so a test can assert that untouched cards stay field-for-field equal
 * (there is no string-timestamp normalization in play).
 */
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

/** Seed THIS TEMP workspace's archive file (never the real workspace archive). */
async function seedArchive(ws, cards) {
  await mkdir(join(ws, '.agents', 'notes'), { recursive: true })
  await writeFile(archivePath(ws), JSON.stringify({ version: 1, archived: cards }, null, 2) + '\n', 'utf8')
}

/** Parse the archive document straight from disk. */
async function readArchiveFile(ws) {
  return JSON.parse(await readFile(archivePath(ws), 'utf8'))
}

test('boardPath requires an absolute workspace', () => {
  assert.throws(() => boardPath('relative/path'), /absolute/)
  const p = boardPath('/abs')
  // Path separators differ per platform (POSIX '/' vs Windows '\'): assert the
  // contract (absolute + board filename) instead of a hardcoded separator.
  assert.ok(isAbsolute(p), `boardPath must return an absolute path, got ${p}`)
  assert.ok(p.endsWith(`${sep}KANBAN.json`), `boardPath must end with ${sep}KANBAN.json, got ${p}`)
})

test('readBoard returns an empty board when the file is missing', async () => {
  const ws = await freshWorkspace()
  const board = await readBoard(ws)
  assert.deepEqual(board, { version: 1, cards: [] })
  await rm(ws, { recursive: true, force: true })
})

test('readBoard fails loud on a structurally broken file', async () => {
  const ws = await freshWorkspace()
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(ws, 'KANBAN.json'), JSON.stringify({ version: 1, cards: 'nope' }), 'utf8')
  await assert.rejects(() => readBoard(ws), /does not match the KANBAN\.json shape/)
  await rm(ws, { recursive: true, force: true })
})

test('readBoard fails loud on invalid JSON', async () => {
  const ws = await freshWorkspace()
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(ws, 'KANBAN.json'), '{ not json', 'utf8')
  await assert.rejects(() => readBoard(ws), /not valid JSON/)
  await rm(ws, { recursive: true, force: true })
})

test('readBoard normalizes ISO string timestamps instead of rejecting the whole board', async () => {
  const ws = await freshWorkspace()
  const { writeFile } = await import('node:fs/promises')
  const iso = '2026-11-17T02:00:12.737Z'
  await writeFile(join(ws, 'KANBAN.json'), JSON.stringify({
    version: 1,
    cards: [
      { id: 'card-good', title: '正常卡', status: 'todo', tags: [], createdAt: 1795000000000, updatedAt: 1795000000000 },
      { id: 'card-iso', title: 'ISO 时间戳卡', status: 'todo', tags: [], createdAt: iso, updatedAt: iso },
    ],
  }), 'utf8')
  const board = await readBoard(ws)
  assert.equal(board.cards.length, 2)
  const card = board.cards.find(c => c.id === 'card-iso')
  assert.equal(typeof card.createdAt, 'number')
  assert.equal(typeof card.updatedAt, 'number')
  assert.equal(card.createdAt, Date.parse(iso))
  await rm(ws, { recursive: true, force: true })
})

test('readBoard accepts a string on only one timestamp field', async () => {
  const ws = await freshWorkspace()
  const { writeFile } = await import('node:fs/promises')
  const iso = '2026-11-17T02:00:12.737Z'
  await writeFile(join(ws, 'KANBAN.json'), JSON.stringify({
    version: 1,
    cards: [{ id: 'card-1', title: '单字段', status: 'todo', tags: [], createdAt: 1795000000000, updatedAt: iso }],
  }), 'utf8')
  const board = await readBoard(ws)
  assert.equal(board.cards[0].createdAt, 1795000000000)
  assert.equal(board.cards[0].updatedAt, Date.parse(iso))
  await rm(ws, { recursive: true, force: true })
})

test('readBoard still rejects a card with an invalid status (normalization is timestamps-only)', async () => {
  const ws = await freshWorkspace()
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(ws, 'KANBAN.json'), JSON.stringify({
    version: 1,
    cards: [{ id: 'card-bad', title: '坏状态', status: 'bogus', tags: [], createdAt: '2026-11-17T02:00:12.737Z', updatedAt: 1795000000000 }],
  }), 'utf8')
  await assert.rejects(() => readBoard(ws), /does not match the KANBAN\.json shape/)
  await rm(ws, { recursive: true, force: true })
})

test('readBoard still rejects an unparseable timestamp string', async () => {
  const ws = await freshWorkspace()
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(ws, 'KANBAN.json'), JSON.stringify({
    version: 1,
    cards: [{ id: 'card-bad', title: '坏时间', status: 'todo', tags: [], createdAt: 'not-a-date', updatedAt: 1795000000000 }],
  }), 'utf8')
  await assert.rejects(() => readBoard(ws), /does not match the KANBAN\.json shape/)
  await rm(ws, { recursive: true, force: true })
})

test('archiveExcessDone normalizes string timestamps already in archive.json', async () => {
  const ws = await freshWorkspace()
  const { MAX_DONE_CARDS, archivePath } = await import('../src/board-core.ts')
  const { mkdir, writeFile } = await import('node:fs/promises')
  const iso = '2026-11-17T02:00:12.737Z'
  await mkdir(join(ws, '.agents', 'notes'), { recursive: true })
  await writeFile(archivePath(ws), JSON.stringify({ version: 1, archived: [
    { id: 'card-old-iso', title: '旧 ISO 卡', status: 'done', tags: [], createdAt: iso, updatedAt: iso },
  ] }), 'utf8')
  for (let i = 0; i < MAX_DONE_CARDS + 1; i++) await add(ws, { title: `done-${i}`, status: 'done' })
  const raw = JSON.parse(await readFile(archivePath(ws), 'utf8'))
  const old = raw.archived.find(c => c.id === 'card-old-iso')
  assert.equal(typeof old.createdAt, 'number')
  assert.equal(old.createdAt, Date.parse(iso))
  await rm(ws, { recursive: true, force: true })
})

test('addCard writes the card and persists to disk with version 1', async () => {
  const ws = await freshWorkspace()
  const view = await add(ws, { title: '实现看板', description: '跨会话', tags: ['dsh'] })
  assert.equal(view.cards.length, 1)
  const card = view.cards[0]
  assert.equal(card.title, '实现看板')
  assert.equal(card.description, '跨会话')
  assert.equal(card.status, 'todo')
  assert.deepEqual(card.tags, ['dsh'])
  assert.ok(card.id.startsWith('card-'))
  assert.equal(view.counts.todo, 1)
  // Persisted document on disk.
  const raw = JSON.parse(await readFile(boardPath(ws), 'utf8'))
  assert.equal(raw.version, 1)
  assert.equal(raw.cards.length, 1)
  assert.equal(raw.cards[0].id, card.id)
  await rm(ws, { recursive: true, force: true })
})

test('addCard rejects empty or whitespace-only titles', async () => {
  const ws = await freshWorkspace()
  await assert.rejects(() => addCard(ws, { title: '   ' }), /non-empty/)
  await assert.rejects(() => addCard(ws, { title: '' }), /non-empty/)
  await rm(ws, { recursive: true, force: true })
})

test('addCard rejects unknown statuses', async () => {
  const ws = await freshWorkspace()
  await assert.rejects(() => addCard(ws, { title: 'x', status: 'archived' }), /invalid status/)
  await rm(ws, { recursive: true, force: true })
})

test('addCard normalizes tags (trim, drop empties, dedupe)', async () => {
  const ws = await freshWorkspace()
  const view = await add(ws, { title: 'x', tags: [' dsh ', '', 'dsh', 'urgent'] })
  assert.deepEqual(view.cards[0].tags, ['dsh', 'urgent'])
  await rm(ws, { recursive: true, force: true })
})

test('updateCard moves status and bumps updatedAt', async () => {
  const ws = await freshWorkspace()
  const added = await add(ws, { title: '任务' })
  const id = added.cards[0].id
  const before = added.cards[0].updatedAt
  const view = await update(ws, id, { status: 'in_progress' })
  assert.equal(view.cards[0].status, 'in_progress')
  assert.ok(view.cards[0].updatedAt >= before)
  assert.equal(view.counts.inProgress, 1)
  await rm(ws, { recursive: true, force: true })
})

test('updateCard rejects unknown ids', async () => {
  const ws = await freshWorkspace()
  await assert.rejects(() => updateCard(ws, 'card-missing', { status: 'done' }), /no card/)
  await rm(ws, { recursive: true, force: true })
})

test('updateCard clears description with empty string', async () => {
  const ws = await freshWorkspace()
  const added = await add(ws, { title: 'x', description: 'note' })
  const id = added.cards[0].id
  const view = await update(ws, id, { description: '' })
  assert.equal(view.cards[0].description, undefined)
  await rm(ws, { recursive: true, force: true })
})

test('updateCard requires at least one field', async () => {
  const ws = await freshWorkspace()
  const added = await add(ws, { title: 'x' })
  await assert.rejects(() => updateCard(ws, added.cards[0].id, {}), /at least one field/)
  await rm(ws, { recursive: true, force: true })
})

test('removeCard deletes the card and returns the fresh view', async () => {
  const ws = await freshWorkspace()
  const a = await add(ws, { title: 'a' })
  const b = await add(ws, { title: 'b' })
  const view = await remove(ws, a.cards[0].id)
  assert.equal(view.cards.length, 1)
  assert.equal(view.cards[0].title, 'b')
  await assert.rejects(() => removeCard(ws, a.cards[0].id), /no card/)
  await rm(ws, { recursive: true, force: true })
})

test('addCard stores the what/why/rejected fields', async () => {
  const ws = await freshWorkspace()
  const view = await add(ws, {
    title: '决策笔记',
    summary: '做了看板插件',
    rationale: '跨会话不丢',
    rejected: '放弃了 markdown 方案',
  })
  assert.equal(view.cards[0].summary, '做了看板插件')
  assert.equal(view.cards[0].rationale, '跨会话不丢')
  assert.equal(view.cards[0].rejected, '放弃了 markdown 方案')
  await rm(ws, { recursive: true, force: true })
})

test('updateCard sets and clears the what/why/rejected fields', async () => {
  const ws = await freshWorkspace()
  const added = await add(ws, { title: 'x' })
  const id = added.cards[0].id
  const set = await update(ws, id, { summary: 's', rationale: 'r', rejected: 'x' })
  assert.equal(set.cards[0].summary, 's')
  assert.equal(set.cards[0].rationale, 'r')
  assert.equal(set.cards[0].rejected, 'x')
  const cleared = await update(ws, id, { summary: '', rationale: '' })
  assert.equal(cleared.cards[0].summary, undefined)
  assert.equal(cleared.cards[0].rationale, undefined)
  assert.equal(cleared.cards[0].rejected, 'x')
  await rm(ws, { recursive: true, force: true })
})

test('shape guards accept and reject the what/why/rejected fields', () => {
  const valid = {
    version: 1,
    cards: [{
      id: 'card-1', title: 't', status: 'todo', tags: [],
      summary: 's', rationale: 'r', rejected: 'x', createdAt: 1, updatedAt: 2,
    }],
  }
  assert.equal(isBoardData(valid), true)
  assert.equal(isBoardCard({ ...valid.cards[0], summary: 42 }), false)
  assert.equal(isBoardCard({ ...valid.cards[0], rationale: 42 }), false)
  assert.equal(isBoardCard({ ...valid.cards[0], rejected: 42 }), false)
})

test('shape guards accept valid values and reject invalid ones', () => {
  const valid = {
    version: 1,
    cards: [{
      id: 'card-1', title: 't', status: 'todo', tags: [], createdAt: 1, updatedAt: 2,
    }],
  }
  assert.equal(isBoardData(valid), true)
  assert.equal(isBoardData({ version: 2, cards: [] }), false)
  assert.equal(isBoardData({ version: 1, cards: 'x' }), false)
  assert.equal(isBoardCard(valid.cards[0]), true)
  assert.equal(isBoardCard({ ...valid.cards[0], status: 'archived' }), false)
  assert.equal(isBoardCard({ ...valid.cards[0], tags: [1] }), false)
})

test('addCard records the source session id', async () => {
  const ws = await freshWorkspace()
  const view = await add(ws, { title: 's', sourceSessionId: 'session-abc' })
  assert.equal(view.cards[0].sourceSessionId, 'session-abc')
  await rm(ws, { recursive: true, force: true })
})

test('done cards beyond MAX_DONE_CARDS are archived to .agents/notes/archive.json', async () => {
  const ws = await freshWorkspace()
  const { MAX_DONE_CARDS, archivePath } = await import('../src/board-core.ts')
  // Create more than the cap of done cards (each add marks done).
  const total = MAX_DONE_CARDS + 5
  let last
  for (let i = 0; i < total; i++) {
    last = await add(ws, { title: `done-${i}`, status: 'done' })
  }
  // Live board keeps at most MAX_DONE_CARDS done cards.
  const doneLive = last.cards.filter(c => c.status === 'done').length
  assert.equal(doneLive, MAX_DONE_CARDS)
  // Archived file holds the 5 oldest done cards (each mutation archives the
  // oldest excess, so the final archived set is the 5 earliest done cards).
  const raw = JSON.parse(await readFile(archivePath(ws), 'utf8'))
  assert.equal(raw.archived.length, 5)
  assert.equal(raw.archived[0].title, 'done-0')
  assert.equal(raw.archived[4].title, 'done-4')
  await rm(ws, { recursive: true, force: true })
})

test('renameWithRetry succeeds when the target is briefly held open (Windows EPERM race)', async () => {
  const ws = await freshWorkspace()
  const target = join(ws, 'KANBAN.json')
  const { writeFile, open, rename } = await import('node:fs/promises')
  // Commit the target so the temp rename has something to replace.
  await writeFile(target, '{"version":1,"cards":[]}\n', 'utf8')
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, '{"version":1,"cards":[{"id":"card-1"}]}\n', 'utf8')
  // Hold a read handle on the target (the board page's poll does the same);
  // release it shortly after the first rename attempt would collide.
  const handle = await open(target, 'r')
  setTimeout(() => void handle.close(), 60)
  // On Windows the first rename-over-open-file attempt fails with EPERM and
  // the retry loop lands after the handle closes; on POSIX it succeeds at once.
  await renameWithRetry(tmp, target, 10)
  const raw = JSON.parse(await readFile(target, 'utf8'))
  assert.equal(raw.cards.length, 1)
  assert.equal(raw.cards[0].id, 'card-1')
  await rm(ws, { recursive: true, force: true })
})

test('concurrent addCard calls keep every card (board lock prevents lost updates)', async () => {
  const ws = await freshWorkspace()
  const titles = Array.from({ length: 8 }, (_, index) => `并发-${index}`)
  await Promise.all(titles.map(title => addCard(ws, { title })))
  const board = await readBoard(ws)
  assert.equal(board.cards.length, titles.length)
  assert.deepEqual([...board.cards].map(card => card.title).sort(), [...titles].sort())
  await rm(ws, { recursive: true, force: true })
})

test('a failed mutation releases the board lock', async () => {
  const ws = await freshWorkspace()
  await assert.rejects(() => updateCard(ws, 'card-missing', { status: 'done' }), /no card/)
  const added = await addCard(ws, { title: 'after failure' })
  assert.equal(added.view.cards.length, 1)
  await rm(ws, { recursive: true, force: true })
})

test('renderCardLine carries the exact card id and missing-field flags', () => {
  const line = renderCardLine({
    id: 'card-abc', title: '标题', status: 'todo', tags: ['dsh'], createdAt: 1, updatedAt: 1,
  })
  assert.match(line, /card-abc/)
  assert.match(line, /#dsh/)
  assert.match(line, /缺:为什么/)
})

test('a crashed writer lock is taken over when its process is gone', async () => {
  const ws = await freshWorkspace()
  await writeFile(join(ws, 'KANBAN.json'), JSON.stringify({ version: 1, cards: [] }))
  await writeFile(join(ws, 'KANBAN.json.lock'), JSON.stringify({
    token: 'dead-token', pid: 999999, host: hostname(), acquiredAt: Date.now(),
  }))
  const mutation = await addCard(ws, { title: 'after crash' })
  assert.equal(mutation.view.cards.length, 1)
  await assert.rejects(() => stat(join(ws, 'KANBAN.json.lock')), /ENOENT/)
  await rm(ws, { recursive: true, force: true })
})

test('release never deletes a lock it does not own', async () => {
  const ws = await freshWorkspace()
  await writeFile(join(ws, 'KANBAN.json'), JSON.stringify({ version: 1, cards: [] }))
  const lock = join(ws, 'KANBAN.json.lock')
  await withBoardLock(ws, async () => {
    // Another writer replaced our lock while we held it.
    await writeFile(lock, JSON.stringify({ token: 'foreign', pid: process.pid, host: hostname(), acquiredAt: Date.now() }))
  })
  const info = JSON.parse(await readFile(lock, 'utf8'))
  assert.equal(info.token, 'foreign')
  await rm(lock)
  await rm(ws, { recursive: true, force: true })
})

/**
 * M13 seam: a test-only copy of board-core.ts that (a) pauses updateCard and
 * updateArchivedCard after their read and before their commit, (b) claims a
 * foreign host for its lock, and (c) never refreshes that lock's mtime. The
 * pauses make the two-writer races deterministic; the copy is generated from
 * the shipping source, so the fence it exercises is the real one (generation
 * fails loudly if a marker moves).
 */
async function pausedBoardCoreOnHostA(dir) {
  // Normalize CRLF: Windows checkouts of the source use `\r\n` and the
  // markers below are LF literals.
  const source = (await readFile(join(import.meta.dirname, '..', 'src', 'board-core.ts'), 'utf8')).replace(/\r\n/g, '\n')
  let copy = source.replace(
    '    const board = await readBoard(cwd)\n    const card = board.cards.find(candidate => candidate.id === id)',
    '    const board = await readBoard(cwd)\n    await globalThis.__kanbanFencePause?.()\n    const card = board.cards.find(candidate => candidate.id === id)',
  )
  if (copy === source) throw new Error('M13 seam: updateCard read→commit marker not found in src/board-core.ts')
  const withArchiveSeam = copy.replace(
    '    const archive = await readArchiveDocument(cwd)\n    const card = archive.archived.find(candidate => candidate.id === id)',
    '    const archive = await readArchiveDocument(cwd)\n    await globalThis.__kanbanArchiveFencePause?.()\n    const card = archive.archived.find(candidate => candidate.id === id)',
  )
  if (withArchiveSeam === copy) throw new Error('M13 seam: updateArchivedCard read→commit marker not found in src/board-core.ts')
  const withHost = withArchiveSeam.replace('host: hostname(), acquiredAt: Date.now()', "host: 'test-host-a', acquiredAt: Date.now()")
  if (withHost === withArchiveSeam) throw new Error('M13 seam: lock identity marker not found in src/board-core.ts')
  copy = withHost.replace('const BOARD_LOCK_HEARTBEAT_MS = 2_000', 'const BOARD_LOCK_HEARTBEAT_MS = 3_600_000')
  if (copy === withHost) throw new Error('M13 seam: heartbeat marker not found in src/board-core.ts')
  const path = join(dir, 'board-core.ts')
  await writeFile(path, copy, 'utf8')
  return { mod: await import(pathToFileURL(path).href), path }
}

test('a cross-host lock takeover makes the stale writer abort without a lost update', async () => {
  const ws = await freshWorkspace()
  const moduleDir = await mkdtemp(join(tmpdir(), 'kanban-fence-module-'))
  const pausedCore = await pausedBoardCoreOnHostA(moduleDir)
  const seeded = await addCard(ws, { title: '原卡' })
  const lock = join(ws, 'KANBAN.json.lock')
  let signalPaused
  const paused = new Promise(resolve => { signalPaused = resolve })
  let releasePause
  const gate = new Promise(resolve => { releasePause = resolve })
  globalThis.__kanbanFencePause = async () => {
    signalPaused()
    await gate
  }
  // Writer A (test copy, a foreign host): reads the board, then pauses before commit.
  const staleWrite = pausedCore.mod.updateCard(ws, seeded.card.id, { title: 'A 的过期写入' })
  try {
    await paused
    // Simulate A's cross-host lease expiring while it is suspended: its
    // heartbeat is disabled in the copy, so backdate the lock past 120 s.
    const stale = new Date(Date.now() - 121_000)
    await utimes(lock, stale, stale)
    // Writer B (the shipping module, same host as the test) legitimately takes over.
    await addCard(ws, { title: 'B 的新写入' })
    releasePause()
    const outcome = await staleWrite.then(
      value => ({ value, error: undefined }),
      error => ({ value: undefined, error }),
    )
    const board = await readBoard(ws)
    assert.ok(
      board.cards.some(card => card.title === 'B 的新写入'),
      'a newer commit must survive: the stale writer must abort instead of overwriting (lost update)',
    )
    assert.equal(outcome.error?.name, 'BoardLockStolenError', 'the stale writer must abort with BoardLockStolenError')
    assert.match(String(outcome.error?.message), /taken over before this write committed/)
    assert.equal(board.cards.find(card => card.id === seeded.card.id)?.title, '原卡', 'the stale writer must not apply its update after losing the lock')
    assert.deepEqual((await readdir(ws)).filter(name => name.endsWith('.tmp')), [], 'an aborted commit must clean up its temp file')
    await assert.rejects(() => stat(lock), /ENOENT/)
  } finally {
    releasePause()
    await staleWrite.catch(() => {})
    delete globalThis.__kanbanFencePause
    await rm(ws, { recursive: true, force: true })
    await rm(moduleDir, { recursive: true, force: true })
  }
})

/**
 * The same deterministic two-writer race as M13, on the archive commit path:
 * `updateArchivedCard` pauses after reading the archive and before its rename.
 * Writer A (test copy, a foreign host) loses its lease to writer B (the
 * shipping module); A must abort at the fence instead of renaming its stale
 * archive snapshot over B's archive edit.
 */
test('a cross-host lock takeover makes the stale archive writer abort without a lost archive update', async () => {
  const ws = await freshWorkspace()
  const moduleDir = await mkdtemp(join(tmpdir(), 'kanban-fence-archive-module-'))
  const pausedCore = await pausedBoardCoreOnHostA(moduleDir)
  await seedArchive(ws, [
    archivedCard('card-a', { summary: 'A 的旧 summary' }),
    archivedCard('card-b', { summary: 'B 的旧 summary' }),
  ])
  const lock = join(ws, 'KANBAN.json.lock')
  let signalPaused
  const paused = new Promise(resolve => { signalPaused = resolve })
  let releasePause
  const gate = new Promise(resolve => { releasePause = resolve })
  globalThis.__kanbanArchiveFencePause = async () => {
    signalPaused()
    await gate
  }
  // Writer A (test copy, a foreign host): reads the archive, then pauses before commit.
  const staleWrite = pausedCore.mod.updateArchivedCard(ws, 'card-a', { summary: 'A 的过期写入' })
  try {
    await paused
    // Simulate A's cross-host lease expiring while it is suspended: its
    // heartbeat is disabled in the copy, so backdate the lock past 120 s.
    const stale = new Date(Date.now() - 121_000)
    await utimes(lock, stale, stale)
    // Writer B (the shipping module, same host as the test) edits the SAME
    // archive document and legitimately takes over the lock.
    await updateArchivedCard(ws, 'card-b', { summary: 'B 的新写入' })
    releasePause()
    const outcome = await staleWrite.then(
      value => ({ value, error: undefined }),
      error => ({ value: undefined, error }),
    )
    const raw = await readArchiveFile(ws)
    assert.equal(
      raw.archived.find(card => card.id === 'card-b')?.summary,
      'B 的新写入',
      'a newer archive edit must survive: the stale archive writer must abort instead of overwriting (lost update)',
    )
    assert.equal(outcome.error?.name, 'BoardLockStolenError', 'the stale archive writer must abort with BoardLockStolenError')
    assert.match(String(outcome.error?.message), /taken over before this write committed/)
    assert.equal(
      raw.archived.find(card => card.id === 'card-a')?.summary,
      'A 的旧 summary',
      'the stale archive writer must not apply its edit after losing the lock',
    )
    assert.deepEqual(
      (await readdir(join(ws, '.agents', 'notes'))).filter(name => name.endsWith('.tmp')),
      [],
      'an aborted archive commit must clean up its temp file',
    )
    await assert.rejects(() => stat(lock), /ENOENT/)
  } finally {
    releasePause()
    await staleWrite.catch(() => {})
    delete globalThis.__kanbanArchiveFencePause
    await rm(ws, { recursive: true, force: true })
    await rm(moduleDir, { recursive: true, force: true })
  }
})

test('an unrecognized archive document is never overwritten', async () => {
  const ws = await freshWorkspace()
  const cards = Array.from({ length: 101 }, (_, index) => ({
    id: `card-${index}`, title: `done-${index}`, status: 'done', tags: [], createdAt: index, updatedAt: index,
  }))
  await writeFile(join(ws, 'KANBAN.json'), JSON.stringify({ version: 1, cards }))
  await mkdir(join(ws, '.agents', 'notes'), { recursive: true })
  const precious = { version: 1, cards: [{ title: 'PRECIOUS' }] }
  await writeFile(archivePath(ws), JSON.stringify(precious))
  await assert.rejects(() => addCard(ws, { title: 'new' }), /not a recognized/)
  assert.deepEqual(JSON.parse(await readFile(archivePath(ws), 'utf8')), precious)
  await rm(ws, { recursive: true, force: true })
})

// ── Archive (0.2.16): read + edit, never lose or move a card ─────────────────

test('readArchive returns an empty archive view when the file is missing', async () => {
  const ws = await freshWorkspace()
  const view = await readArchive(ws)
  assert.equal(view.path, archivePath(ws))
  assert.deepEqual(view.archived, [])
  assert.equal(view.count, 0)
  // A read must not create .agents/notes: routes never create directories.
  await assert.rejects(() => stat(join(ws, '.agents')), /ENOENT/)
  await rm(ws, { recursive: true, force: true })
})

test('readArchive fails loud on invalid JSON and leaves the archive untouched', async () => {
  const ws = await freshWorkspace()
  await mkdir(join(ws, '.agents', 'notes'), { recursive: true })
  const broken = '{ "version": 1, "archived": ['
  await writeFile(archivePath(ws), broken, 'utf8')
  await assert.rejects(() => readArchive(ws), /not valid JSON/)
  assert.equal(await readFile(archivePath(ws), 'utf8'), broken)
  await rm(ws, { recursive: true, force: true })
})

test('readArchive fails loud on an unrecognized archive shape and never repairs it', async () => {
  const ws = await freshWorkspace()
  await mkdir(join(ws, '.agents', 'notes'), { recursive: true })
  const wrongShapes = [
    JSON.stringify({ version: 1, cards: [] }),
    JSON.stringify({ version: 2, archived: [] }),
    JSON.stringify({ version: 1, archived: [{ id: 'card-x' }] }),
  ]
  for (const raw of wrongShapes) {
    await writeFile(archivePath(ws), raw, 'utf8')
    await assert.rejects(() => readArchive(ws), /not a recognized/)
    assert.equal(await readFile(archivePath(ws), 'utf8'), raw)
  }
  await rm(ws, { recursive: true, force: true })
})

test('updateArchivedCard changes only the target card and preserves every other card', async () => {
  const ws = await freshWorkspace()
  const cards = [
    archivedCard('card-a'),
    archivedCard('card-b', { title: '原卡 B', summary: '旧 summary', rationale: '旧 why' }),
    archivedCard('card-c', { createdAt: 42, updatedAt: 43, tags: ['one', 'two'] }),
  ]
  await seedArchive(ws, cards)
  const before = JSON.parse(JSON.stringify(cards))
  const mutation = await updateArchivedCard(ws, 'card-b', {
    title: '新卡 B',
    summary: '新 summary',
    tags: [' edited ', 'edited', ''],
  })
  assert.equal(mutation.card.id, 'card-b')
  assert.equal(mutation.card.status, 'done')
  assert.equal(mutation.card.createdAt, before[1].createdAt)
  assert.equal(mutation.card.title, '新卡 B')
  assert.equal(mutation.card.description, before[1].description)
  assert.equal(mutation.card.rationale, before[1].rationale)
  assert.equal(mutation.card.rejected, before[1].rejected)
  assert.deepEqual(mutation.card.tags, ['edited'])
  assert.ok(mutation.card.updatedAt >= before[1].updatedAt)
  assert.equal(mutation.view.count, 3)

  const raw = await readArchiveFile(ws)
  assert.equal(raw.version, 1)
  assert.equal(raw.archived.length, 3)
  // Every non-target card is field-for-field identical.
  assert.deepEqual(raw.archived[0], before[0])
  assert.deepEqual(raw.archived[2], before[2])
  // The target keeps its identity and untouched fields.
  assert.equal(raw.archived[1].id, before[1].id)
  assert.equal(raw.archived[1].status, before[1].status)
  assert.equal(raw.archived[1].createdAt, before[1].createdAt)
  assert.equal(raw.archived[1].description, before[1].description)
  assert.equal(raw.archived[1].rejected, before[1].rejected)
  assert.equal(raw.archived[1].title, '新卡 B')
  assert.equal(raw.archived[1].summary, '新 summary')
  await rm(ws, { recursive: true, force: true })
})

test('updateArchivedCard clears optional text fields with an empty string', async () => {
  const ws = await freshWorkspace()
  await seedArchive(ws, [archivedCard('card-a')])
  const mutation = await updateArchivedCard(ws, 'card-a', { summary: '', rejected: '  ' })
  assert.equal(mutation.card.summary, undefined)
  assert.equal(mutation.card.rejected, undefined)
  assert.equal(mutation.card.rationale, 'why-card-a')
  await rm(ws, { recursive: true, force: true })
})

test('updateArchivedCard waits for the live board lock before writing', async () => {
  const ws = await freshWorkspace()
  await seedArchive(ws, [archivedCard('card-locked')])
  let finished = false
  let pending
  await withBoardLock(ws, async () => {
    pending = updateArchivedCard(ws, 'card-locked', { title: '锁后标题' }).then(result => {
      finished = true
      return result
    })
    // Give the competing writer every chance to (wrongly) write side-by-side.
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal(finished, false, 'archive edits must wait on KANBAN.json.lock')
  })
  const mutation = await pending
  assert.equal(finished, true)
  assert.equal(mutation.card.title, '锁后标题')
  await assert.rejects(() => stat(join(ws, 'KANBAN.json.lock')), /ENOENT/)
  await rm(ws, { recursive: true, force: true })
})

test('concurrent archived-card edits keep every change (same board lock, no lost updates)', async () => {
  const ws = await freshWorkspace()
  const cards = Array.from({ length: 6 }, (_, index) => archivedCard('card-' + index))
  await seedArchive(ws, cards)
  await Promise.all(cards.map((card, index) => updateArchivedCard(ws, card.id, { summary: '并发-' + index })))
  const raw = await readArchiveFile(ws)
  assert.equal(raw.archived.length, cards.length)
  for (let index = 0; index < cards.length; index++) {
    assert.equal(raw.archived.find(card => card.id === 'card-' + index).summary, '并发-' + index)
  }
  await rm(ws, { recursive: true, force: true })
})

test('updateArchivedCard rejects an empty title and leaves the archive untouched', async () => {
  const ws = await freshWorkspace()
  await seedArchive(ws, [archivedCard('card-a')])
  const before = await readFile(archivePath(ws), 'utf8')
  await assert.rejects(() => updateArchivedCard(ws, 'card-a', { title: '   ' }), /non-empty/)
  assert.equal(await readFile(archivePath(ws), 'utf8'), before)
  await rm(ws, { recursive: true, force: true })
})

test('updateArchivedCard rejects status, id and createdAt changes', async () => {
  const ws = await freshWorkspace()
  await seedArchive(ws, [archivedCard('card-a')])
  const before = await readFile(archivePath(ws), 'utf8')
  const forbidden = [['status', 'todo'], ['id', 'card-other'], ['createdAt', 1], ['updatedAt', 1]]
  for (const [field, value] of forbidden) {
    await assert.rejects(
      () => updateArchivedCard(ws, 'card-a', { [field]: value }),
      new RegExp('cannot change ' + field),
      field + ' must be refused',
    )
  }
  assert.equal(await readFile(archivePath(ws), 'utf8'), before)
  await rm(ws, { recursive: true, force: true })
})

test('updateArchivedCard rejects unknown ids, empty patches and unknown fields', async () => {
  const ws = await freshWorkspace()
  await seedArchive(ws, [archivedCard('card-a')])
  await assert.rejects(() => updateArchivedCard(ws, 'card-missing', { title: 'x' }), /no archived card/)
  // A rejected edit must release the lock for the next writer.
  await assert.rejects(() => stat(join(ws, 'KANBAN.json.lock')), /ENOENT/)
  await assert.rejects(() => updateArchivedCard(ws, 'card-a', {}), /at least one field/)
  await assert.rejects(() => updateArchivedCard(ws, 'card-a', { sourceSessionId: 's' }), /does not accept field/)
  await rm(ws, { recursive: true, force: true })
})

test('updateArchivedCard refuses a broken archive instead of overwriting it', async () => {
  const ws = await freshWorkspace()
  await mkdir(join(ws, '.agents', 'notes'), { recursive: true })
  const broken = JSON.stringify({ version: 1, archived: 'nope' })
  await writeFile(archivePath(ws), broken, 'utf8')
  await assert.rejects(() => updateArchivedCard(ws, 'card-a', { title: 'x' }), /not a recognized/)
  assert.equal(await readFile(archivePath(ws), 'utf8'), broken)
  await rm(ws, { recursive: true, force: true })
})

test('updateArchivedCard never deletes cards, never re-archives and never writes KANBAN.json', async () => {
  const ws = await freshWorkspace()
  await seedArchive(ws, [archivedCard('card-a'), archivedCard('card-b'), archivedCard('card-c')])
  const mutation = await updateArchivedCard(ws, 'card-a', { description: 'edited' })
  assert.equal(mutation.view.count, 3)
  const raw = await readArchiveFile(ws)
  assert.deepEqual(raw.archived.map(card => card.id), ['card-a', 'card-b', 'card-c'])
  // Editing the archive must not create or touch the live board.
  await assert.rejects(() => stat(boardPath(ws)), /ENOENT/)
  // No temp file was left behind next to the archive.
  const names = await readdir(join(ws, '.agents', 'notes'))
  assert.deepEqual(names.filter(name => name.endsWith('.tmp')), [])
  await rm(ws, { recursive: true, force: true })
})
