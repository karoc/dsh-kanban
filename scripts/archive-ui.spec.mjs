/**
 * Unit tests for the archive dialog: the pure view model
 * (src/client/archive-view.ts), the archive wire payload helpers
 * (src/client/card-edit.ts), and static pins for the archive/a11y wiring a
 * browser-free test can assert.
 *
 * The fixture mirrors the real store: the audited workspace's archive holds
 * 131 cards appended in archival order (oldest first). The dialog must page that
 * store 20 at a time, search every field, filter by exact tag, and never send a
 * status on an edit — those are the behaviors pinned here.
 *
 * SAFETY: every fixture in this file is in-memory. No test reads or writes the
 * real .agents/notes/archive.json.
 *
 * Run: node --test scripts/archive-ui.spec.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ARCHIVE_PAGE_SIZE,
  archivePageCount,
  buildArchiveView,
  clampArchivePage,
  filterArchivedCards,
  sortArchivedCards,
} from '../src/client/archive-view.ts'
import {
  buildArchiveCardUpdate,
  draftFromCard,
  isArchiveDraftDirty,
} from '../src/client/card-edit.ts'
import { en, zh } from '../src/client/locales.ts'

const BASE = Date.UTC(2026, 0, 1)
const MINUTE = 60_000

/**
 * The audited archive shape: 131 cards, appended oldest first, so insertion
 * order is the reverse of what a reader wants (the freshly finished cards are
 * at the end).
 */
function makeArchive() {
  const cards = []
  for (let index = 0; index < 131; index += 1) {
    const stamp = BASE + index * MINUTE
    const padded = String(index).padStart(3, '0')
    cards.push({
      id: 'archive-' + padded,
      title: 'Archived fixture ' + padded,
      description: 'Archived description body ' + padded,
      summary: 'Archived what ' + padded,
      rationale: 'Archived why ' + padded,
      rejected: 'Archived rejected ' + padded,
      tags: [['web', 'api', 'docs', 'release'][index % 4]],
      status: 'done',
      createdAt: stamp,
      updatedAt: stamp,
    })
  }
  return cards
}

function renderedIds(view) {
  return view.items.map(card => card.id)
}

function boardPageSource() {
  // Normalize line endings before any static assertion: CI checks out the repo
  // with CRLF on Windows, and an assertion that embeds '\n' + indentation must
  // not depend on the checkout's EOL style.
  return readFileSync(new URL('../src/client/BoardPage.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
}

function clientEntrySource() {
  return readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
}

function stylesSource() {
  return readFileSync(new URL('../src/client/styles.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
}

/** The source slice of one named function, for assertions scoped to it. */
function functionSlice(source, name) {
  const start = source.indexOf('const ' + name)
  assert.ok(start >= 0, name + ' must exist in the source')
  const next = source.indexOf('\n  const ', start + 1)
  return next < 0 ? source.slice(start) : source.slice(start, next)
}

test('the archive pages 20 cards at a time', () => {
  assert.equal(ARCHIVE_PAGE_SIZE, 20)
  const archive = makeArchive()
  const page = buildArchiveView(archive, { query: '', tag: undefined }, 1)
  assert.equal(page.pageSize, 20)
  assert.equal(page.total, 131)
  assert.equal(page.pageCount, 7)
  assert.equal(page.items.length, 20)
})

test('archive cards are ordered by updatedAt, then createdAt, then id', () => {
  const card = (id, createdAt, updatedAt) => ({
    id, title: id, tags: [], status: 'done', createdAt, updatedAt,
  })
  const sorted = sortArchivedCards([
    card('c', 5, 9),
    card('a', 5, 9),
    card('b', 6, 9),
    card('d', 7, 10),
  ])
  assert.deepEqual(sorted.map(entry => entry.id), ['d', 'b', 'a', 'c'])
  const unsorted = makeArchive()
  const before = unsorted.map(entry => entry.id)
  sortArchivedCards(unsorted)
  assert.deepEqual(unsorted.map(entry => entry.id), before, 'the input must not be mutated')
})

test('the most recently finished archive cards render on page 1', () => {
  const first = buildArchiveView(makeArchive(), { query: '', tag: undefined }, 1)
  assert.deepEqual(first.items.slice(0, 3).map(card => card.id), ['archive-130', 'archive-129', 'archive-128'])
  assert.equal(first.items.at(-1).id, 'archive-111')
  const last = buildArchiveView(makeArchive(), { query: '', tag: undefined }, 7)
  assert.equal(last.items.length, 11)
  assert.deepEqual(last.items.map(card => card.id), Array.from({ length: 11 }, (_, index) => 'archive-' + String(10 - index).padStart(3, '0')))
})

test('pages cover the archive exactly once: no gaps, no repeats', () => {
  const archive = makeArchive()
  const seen = []
  for (let page = 1; page <= 7; page += 1) {
    seen.push(...renderedIds(buildArchiveView(archive, { query: '', tag: undefined }, page)))
  }
  assert.equal(seen.length, 131)
  assert.equal(new Set(seen).size, 131)
  assert.deepEqual(new Set(seen), new Set(archive.map(card => card.id)))
})

test('a requested page is clamped into the real page range', () => {
  const archive = makeArchive()
  assert.equal(buildArchiveView(archive, { query: '', tag: undefined }, 0).page, 1)
  assert.equal(buildArchiveView(archive, { query: '', tag: undefined }, -3).page, 1)
  assert.equal(buildArchiveView(archive, { query: '', tag: undefined }, Number.NaN).page, 1)
  assert.equal(buildArchiveView(archive, { query: '', tag: undefined }, 99).page, 7)
  assert.equal(clampArchivePage(3, 2), 2)
  assert.equal(archivePageCount(0), 1, 'an empty archive still reports one page')
})

test('a filter that shrinks the archive clamps the old page instead of rendering nothing', () => {
  const archive = makeArchive()
  const filtered = buildArchiveView(archive, { query: 'Archived fixture 130', tag: undefined }, 5)
  assert.equal(filtered.total, 1)
  assert.equal(filtered.page, 1)
  assert.equal(filtered.pageCount, 1)
  assert.deepEqual(filtered.items.map(card => card.id), ['archive-130'])
})

test('search matches every archived field and ANDs whitespace-separated terms', () => {
  const archive = makeArchive()
  const queries = [
    'Archived fixture 042',
    'description body 042',
    'Archived what 042',
    'Archived why 042',
    'Archived rejected 042',
    'archive-042',
  ]
  for (const query of queries) {
    const view = buildArchiveView(archive, { query, tag: undefined }, 1)
    assert.deepEqual(view.items.map(card => card.id), ['archive-042'], '"' + query + '" must match archive-042 via a different field')
  }
  const both = buildArchiveView(archive, { query: 'archived 042', tag: undefined }, 1)
  assert.deepEqual(both.items.map(card => card.id), ['archive-042'])
  const impossible = buildArchiveView(archive, { query: 'archived 042 archived 043', tag: undefined }, 1)
  assert.deepEqual(impossible.items, [])
  assert.equal(impossible.total, 0)
})

test('the tag filter is exact and the tag index counts the unfiltered archive', () => {
  const archive = makeArchive()
  const api = buildArchiveView(archive, { query: '', tag: 'api' }, 1)
  assert.equal(api.total, 33)
  assert.ok(filterArchivedCards(archive, { query: '', tag: 'api' }).every(card => card.tags.includes('api')))
  const partial = buildArchiveView(archive, { query: '', tag: 'ap' }, 1)
  assert.equal(partial.total, 0, 'a tag filter is not a substring filter')
  assert.deepEqual(api.tags.map(entry => [entry.tag, entry.count]), [['api', 33], ['docs', 33], ['web', 33], ['release', 32]])
  assert.deepEqual(api.tags, buildArchiveView(archive, { query: '', tag: undefined }, 1).tags, 'the tag index does not shrink with the filter')
  assert.equal(api.narrowed, true)
})

test('an empty archive renders an empty page without inventing cards', () => {
  const empty = buildArchiveView([], { query: '', tag: undefined }, 1)
  assert.deepEqual(empty.items, [])
  assert.equal(empty.total, 0)
  assert.equal(empty.page, 1)
  assert.equal(empty.pageCount, 1)
  assert.deepEqual(empty.tags, [])
  assert.equal(empty.narrowed, false)
})

test('every archived card is reachable in at most two operations', () => {
  const archive = makeArchive()
  const firstPage = new Set(renderedIds(buildArchiveView(archive, { query: '', tag: undefined }, 1)))
  let hidden = 0
  for (const card of archive) {
    if (firstPage.has(card.id)) continue
    hidden += 1
    // Operation 1: type the card's own unique title into the search box.
    const searched = buildArchiveView(archive, { query: card.title, tag: undefined }, 1)
    assert.deepEqual(searched.items.map(entry => entry.id), [card.id], 'searching "' + card.title + '" must render that card and nothing else')
    // Operation 2 (alternative): the fixed page window.
    const pageIndex = Math.floor((archive.length - 1 - Number(card.id.slice(-3))) / ARCHIVE_PAGE_SIZE) + 1
    const paged = buildArchiveView(archive, { query: '', tag: undefined }, pageIndex)
    assert.ok(paged.items.some(entry => entry.id === card.id), card.id + ' must be on page ' + pageIndex)
  }
  assert.ok(hidden > 0, 'the fixture must hide cards, otherwise the reachability test proves nothing')
})

test('buildArchiveCardUpdate never sends status and trims like the board editor', () => {
  const update = buildArchiveCardUpdate({
    title: '  New title  ',
    description: '  ',
    summary: '  did it  ',
    rationale: ' why ',
    rejected: '',
    status: 'done',
    tags: ' x, x , y ',
  })
  assert.deepEqual(update, {
    title: 'New title',
    description: '',
    summary: 'did it',
    rationale: 'why',
    rejected: '',
    tags: ['x', 'y'],
  })
  assert.equal(Object.hasOwn(update, 'status'), false, 'the archive route rejects a status key, so it must never be sent')
  assert.equal(Object.hasOwn(update, 'createdAt'), false)
  assert.equal(Object.hasOwn(update, 'updatedAt'), false)
})

test('archive dirtiness ignores status-only differences but detects prose and tag edits', () => {
  const card = {
    title: 'Title',
    description: 'desc',
    summary: '',
    rationale: 'why',
    rejected: '',
    status: 'done',
    tags: ['a', 'b'],
  }
  assert.equal(isArchiveDraftDirty(draftFromCard(card), card), false)
  // The archive editor has no status control, so a status that differs in the
  // draft (e.g. a stale snapshot) is not a saveable change and must not trigger
  // the discard confirmation.
  assert.equal(isArchiveDraftDirty(draftFromCard({ ...card, status: 'todo' }), card), false)
  assert.equal(isArchiveDraftDirty({ ...draftFromCard(card), title: 'Other' }, card), true)
  assert.equal(isArchiveDraftDirty({ ...draftFromCard(card), rejected: 'gave up' }, card), true)
  assert.equal(isArchiveDraftDirty({ ...draftFromCard(card), tags: 'a' }, card), true)
})

test('the archive entry is a visible, uniquely named toolbar control', () => {
  const page = boardPageSource()
  assert.ok(page.includes('className="kb-toolbar-archive"'))
  assert.ok(page.includes('aria-label={t(\'archiveOpenAria\')}'))
  assert.ok(page.includes("t('archiveOpen')"))
  assert.ok(page.includes('ref={archiveButtonRef}'))
  assert.ok(en.archiveOpenAria.length > 0 && zh.archiveOpenAria.length > 0)
  assert.ok(en.archiveOpen.length > 0 && zh.archiveOpen.length > 0)
})

test('the archive loads through the dedicated host route', () => {
  const page = boardPageSource()
  assert.ok(page.includes('api.getArchive(cwd)'))
  assert.ok(page.includes("api.updateArchive({ cwd, op: 'update', id, ...update })"))
  const api = clientEntrySource()
  assert.ok(api.includes("const archiveEndpoint = '/kanban/archive'"))
  assert.ok(api.includes('getArchive'))
  assert.ok(api.includes('updateArchive'))
  assert.ok(api.includes('Array.isArray(body.archived)'))
  assert.ok(api.includes("typeof body.count !== 'number'"))
})

test('a failed archive load clears the view and announces the error loudly', () => {
  const page = boardPageSource()
  const load = functionSlice(page, 'loadArchive')
  assert.ok(load.includes('setArchiveView(undefined)'), 'a broken archive must not render a half-parsed list')
  assert.ok(load.includes('setArchiveError(cause instanceof Error ? cause.message : String(cause))'))
  assert.match(page, /className="kb-error kb-archive-error"\s+role="alert"/)
  assert.ok(page.includes('ref={errorRef}'))
  assert.ok(page.includes("errorRef.current?.focus()"), 'the fail-loud alert must receive focus')
  assert.ok(page.includes("t('archiveLoadFailed'"))
})

test('the archive lists with loading/empty/page live regions and a 20-card pager', () => {
  const page = boardPageSource()
  assert.match(page, /className="kb-archive-status" role="status" aria-live="polite" aria-atomic="true"/)
  assert.ok(page.includes("t('archiveLoading')") && page.includes('role="status"'))
  assert.ok(page.includes("t('archiveEmpty')") && page.includes("t('archiveNoMatches')"))
  assert.ok(page.includes('buildArchiveView(view.archived'))
  assert.ok(page.includes('result.pageCount > 1'), 'the pager only renders when a second page exists')
  assert.ok(page.includes("t('archivePrevPage')") && page.includes("t('archiveNextPage')"))
})

test('the empty archive announces through exactly one live region', () => {
  const page = boardPageSource()
  // The loaded-result branch: loading and the fail-loud alert are separate
  // states, so only this branch is on screen when an empty archive renders.
  const start = page.indexOf('{!loading && error === undefined && view !== undefined && result !== undefined && (')
  const end = page.indexOf('{detailCard !== undefined && detail !== undefined && (')
  assert.ok(start >= 0 && end > start, 'the archive result branch must stay identifiable')
  const content = page.slice(start, end)
  // Paging, an empty archive, and an empty filter all share ONE mounted polite
  // live region. Two simultaneous announcements ("showing 0" + "no archived
  // cards") are exactly the 0.2.16 double-announcement this pins.
  assert.equal((content.match(/role="status"/g) ?? []).length, 1, 'the loaded archive must render exactly one live region')
  assert.equal((content.match(/aria-live=/g) ?? []).length, 1, 'the loaded archive must announce through exactly one live region')
  assert.ok(
    content.includes('view.count === 0') && content.includes("t('archiveEmpty')"),
    'the single live region must carry the empty text',
  )
  // The visible empty/no-match hints keep their distinct copy but are NOT live
  // regions (the announcement is the one region above).
  assert.ok(content.includes('className="kb-empty kb-archive-empty"'))
  assert.ok(content.includes('className="kb-empty kb-archive-nomatch"'))
  assert.ok(!/className="kb-empty kb-archive-empty"[^>]*role=/.test(content))
  assert.ok(!/className="kb-empty kb-archive-nomatch"[^>]*role=/.test(content))
})

test('archive actions carry the card title in their accessible names', () => {
  const page = boardPageSource()
  assert.ok(page.includes("t('archiveEditCard', { title: card.title })"))
  assert.ok(page.includes("t('archiveViewForCard', { title: card.title })"))
  assert.ok(page.includes('aria-haspopup="dialog"'))
  assert.ok(en.archiveEditCard.includes('{title}') && zh.archiveEditCard.includes('{title}'))
  assert.ok(en.archiveViewForCard.includes('{title}') && zh.archiveViewForCard.includes('{title}'))
})

test('an archived card opens the shared editor in archive mode', () => {
  const page = boardPageSource()
  assert.ok(page.includes('mode="archive"'))
  assert.ok(page.includes('initialEditing={detail.editing}'))
  assert.ok(page.includes("archiveMode ? isArchiveDraftDirty(draft, card) : isDraftDirty(draft, card)"))
  assert.ok(page.includes('buildArchiveCardUpdate(draft)'))
  // The archive save slice never restores, removes, deletes, or re-archives.
  const save = functionSlice(page, 'saveArchiveEdit')
  assert.ok(save.includes("op: 'update'"))
  assert.ok(!save.includes('restore') && !save.includes('remove') && !save.includes('archiveExcessDone'))
})

test('archive status is shown as immutable history, not a hidden control', () => {
  const page = boardPageSource()
  assert.ok(page.includes("t('archiveStatusLocked')"))
  assert.ok(page.includes('className="kb-edit-static"'))
  assert.ok(en.archiveStatusLocked.length > 10 && zh.archiveStatusLocked.length > 5)
  assert.ok(en.archiveIntro.includes('restore') && en.archiveIntro.includes('delete'))
})

test('a workspace switch invalidates an in-flight archive load and save', () => {
  const page = boardPageSource()
  const save = functionSlice(page, 'saveArchiveEdit')
  const guard = "if (cwdRef.current !== cwd) return { ok: false, error: '', cancelled: true }"
  assert.equal(save.split(guard).length - 1, 2, 'both the success and error paths must reject a response from a previous workspace')
  const load = functionSlice(page, 'loadArchive')
  assert.ok(load.includes('seq !== archiveSeq.current'))
  assert.ok(load.includes('cwdRef.current !== cwd'))
  assert.ok(page.includes('archiveSeq.current += 1'))
  assert.ok(page.includes('setArchiveOpen(false)'))
})

test('the auto-archive notice is a permanently mounted polite live region', () => {
  const page = boardPageSource()
  assert.match(page, /className="kb-archived" role="status" aria-live="polite" aria-atomic="true"/)
  assert.ok(page.includes('archivedNotice === undefined'))
  assert.ok(stylesSource().includes('.kb-archived:empty'))
})

test('mounted polite live regions stay in the accessibility tree while empty', () => {
  const styles = stylesSource()
  const rule = /\.kb-archived:empty,[\s\S]*?\.kb-edit-error:empty\s*\{([^}]*)\}/.exec(styles)
  assert.ok(rule, 'all four mounted polite live regions must share one :empty rule')
  assert.ok(!/display:\s*none/.test(rule[1]), 'an empty live region must stay in the AX tree (display:none removes it)')
  assert.ok(!/visibility:\s*hidden/.test(rule[1]), 'visibility:hidden can also remove it from the AX tree')
  assert.ok(rule[1].includes('position: absolute'), 'the empty region must be taken out of flow')
  assert.ok(rule[1].includes('width: 1px') && rule[1].includes('height: 1px'), 'the empty region must be clipped to 1px')
  assert.ok(rule[1].includes('overflow: hidden'), 'the empty region must clip its content')
  assert.ok(rule[1].includes('clip-path: inset(50%)'), 'the empty region must be visually hidden')
  assert.ok(rule[1].includes('white-space: nowrap'), 'the 1px placeholder must not wrap')
})

test('the collapsed Agent Note disclosure does not reference a missing panel', () => {
  const page = boardPageSource()
  assert.ok(page.includes("aria-controls={open ? 'kb-spec-panel' : undefined}"))
  assert.ok(!page.includes('aria-controls="kb-spec-panel"'), 'a collapsed disclosure must not point at a non-existent id')
  assert.ok(page.includes('<div className="kb-spec-body" id="kb-spec-panel">'))
})

test('the archive dialog styles bound the list and clamp card descriptions', () => {
  const styles = stylesSource()
  assert.ok(styles.includes('.kb-archive-modal'))
  assert.ok(styles.includes('.kb-archive-body'))
  const desc = /(?:^|\n)\.kb-archive-card-desc\s*\{([^}]*)\}/.exec(styles)
  assert.ok(desc, '.kb-archive-card-desc must have a style rule')
  assert.match(desc[1], /-webkit-line-clamp:\s*2\b/)
  assert.match(desc[1], /overflow:\s*hidden/)
})

test('the English and Chinese copy expose the same archive keys', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const key of ['archiveOpen', 'archiveTitle', 'archiveIntro', 'archiveLoading', 'archiveLoadFailed', 'archiveRetry', 'archiveEmpty', 'archiveNoMatches', 'archiveSummary', 'archiveSearchPlaceholder', 'archiveFilterTag', 'archiveFilterAllTags', 'archiveClearFilters', 'archiveShowing', 'archivePageOf', 'archivePrevPage', 'archiveNextPage', 'archiveEditCard', 'archiveViewForCard', 'archiveStatusLocked', 'archiveEditTitle', 'archiveEditIntro']) {
    assert.ok(Object.hasOwn(en, key), 'en is missing ' + key)
    assert.ok(Object.hasOwn(zh, key), 'zh is missing ' + key)
  }
})
