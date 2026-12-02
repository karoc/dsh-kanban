/**
 * Unit tests for the card detail editor's pure helpers (src/client/card-edit.ts)
 * plus static pins for the page wiring and a11y contract a browser-free test can
 * assert.
 *
 * Run: node --test scripts/card-edit.spec.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  buildCardUpdate,
  cardCloseIntent,
  draftFromCard,
  formatTags,
  isBlankTitle,
  isDraftDirty,
  parseTags,
} from '../src/client/card-edit.ts'

/** An all-empty draft with the required status. */
function blankDraft(overrides = {}) {
  return {
    title: 'Card title',
    description: '',
    summary: '',
    rationale: '',
    rejected: '',
    status: 'todo',
    tags: '',
    ...overrides,
  }
}

function boardPageSource() {
  // Normalize line endings before any static assertion: CI checks out the repo
  // with CRLF on Windows, and an assertion that embeds '\n' + indentation must
  // not depend on the checkout's EOL style.
  return readFileSync(new URL('../src/client/BoardPage.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
}

test('draftFromCard maps missing optional fields to empty strings and joins tags', () => {
  const draft = draftFromCard({
    title: 'Title',
    status: 'in_progress',
    tags: ['web', 'a11y'],
  })
  assert.deepEqual(draft, {
    title: 'Title',
    description: '',
    summary: '',
    rationale: '',
    rejected: '',
    status: 'in_progress',
    tags: 'web, a11y',
  })
  assert.equal(formatTags([]), '')
  assert.equal(formatTags(['one']), 'one')
})

test('parseTags trims, drops empties, and dedupes tags before save', () => {
  assert.deepEqual(parseTags('  alpha , beta,alpha, ,  gamma  '), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(parseTags(''), [])
  assert.deepEqual(parseTags(' , , '), [])
})

test('parseTags accepts full-width commas and preserves first-seen order', () => {
  assert.deepEqual(parseTags('b，a,b'), ['b', 'a'])
})

test('buildCardUpdate trims text and sends empty strings to clear fields', () => {
  const update = buildCardUpdate(blankDraft({
    title: '  New title  ',
    description: '  ',
    summary: '  did it  ',
    rationale: ' why ',
    rejected: '',
    status: 'done',
    tags: ' x, x , y ',
  }))
  assert.equal(update.title, 'New title')
  assert.equal(update.description, '')
  assert.equal(update.summary, 'did it')
  assert.equal(update.rationale, 'why')
  assert.equal(update.rejected, '')
  assert.equal(update.status, 'done')
  assert.deepEqual(update.tags, ['x', 'y'])
  // Empty strings, not omitted keys: undefined would mean "leave the field
  // alone" on the backend, so clearing a field requires sending ''.
  assert.equal(Object.hasOwn(update, 'rejected'), true)
})

test('an empty title is flagged by the inline hint but left for the backend to reject', () => {
  assert.equal(isBlankTitle({ title: '' }), true)
  assert.equal(isBlankTitle({ title: '   ' }), true)
  assert.equal(isBlankTitle({ title: ' x ' }), false)
  // The UI deliberately still builds a payload: updateCard(…) is the single
  // authority that rejects an empty title, so a host rule change cannot drift.
  assert.equal(buildCardUpdate(blankDraft({ title: '   ' })).title, '')
})

test('isDraftDirty ignores formatting-only whitespace but detects real edits', () => {
  const card = {
    title: 'Title',
    description: 'desc',
    summary: '',
    rationale: 'why',
    rejected: '',
    status: 'todo',
    tags: ['a', 'b'],
  }
  const clean = draftFromCard(card)
  assert.equal(isDraftDirty(clean, card), false)
  assert.equal(isDraftDirty(blankDraft({ title: 'Title', description: 'desc', rationale: 'why', tags: 'a, b' }), card), false, 'identical values are not a change')
  assert.equal(isDraftDirty(blankDraft({ title: 'Title', description: 'desc', rationale: 'why', tags: ' a , b ' }), card), false, 'tag normalization is not a change')
  assert.equal(isDraftDirty(blankDraft({ title: 'Other', description: 'desc', rationale: 'why', tags: 'a, b' }), card), true)
  assert.equal(isDraftDirty(blankDraft({ title: 'Title', description: 'desc', rationale: 'why', status: 'done', tags: 'a, b' }), card), true)
  assert.equal(isDraftDirty(blankDraft({ title: 'Title', description: 'desc', rationale: 'why', tags: 'a' }), card), true)
})

test('background polling is paused while a card edit is open', () => {
  const page = boardPageSource()
  // The interval refuses to start a poll, and a poll already in flight drops
  // its result when the edit opened in the meantime.
  assert.ok(page.includes('if (editingRef.current) return'))
  assert.ok(page.includes('void refresh({ silent: true })'))
  assert.ok(page.includes('if (silent && editingRef.current) return'))
  // CardDetail tells the page when the edit opens and closes.
  assert.ok(page.includes('onEditingChange(true)'))
  assert.ok(page.includes('return () => onEditingChange(false)'))
})

test('the live detail is owned by the page so a status change keeps it mounted', () => {
  const page = boardPageSource()
  // Page state, not Card state: a status change moves the card to another
  // column section, which unmounts that Card (and a Card-owned dialog with it).
  assert.ok(
    page.includes("const [detail, setDetail] = useState<{ id: string; editing: boolean } | undefined>(undefined)"),
    'the open live detail must be page state',
  )
  assert.ok(
    page.includes('const liveDetailCard = detail === undefined'),
    'the page must derive the open live detail from page state',
  )
  assert.ok(
    page.includes('cards.find(card => card.id === detail.id)'),
    'the page must resolve the open detail by id from the current board',
  )
  assert.ok(page.includes('setDetail({ id: card.id, editing: false })'))
  assert.ok(page.includes('onOpenDetail={openDetail}'))
  // Card renders no detail of its own...
  const cardStart = page.indexOf('const Card = memo(function Card(')
  const cardEnd = page.indexOf('/** Shared detail-dialog props', cardStart)
  assert.ok(cardStart >= 0 && cardEnd > cardStart, 'the Card component must sit before the shared detail props')
  assert.ok(
    !page.slice(cardStart, cardEnd).includes('<CardDetail'),
    'Card must not own a detail dialog: a column move would unmount it',
  )
  // ...and exactly two dialogs exist: the page-owned live detail and the
  // archive detail. A third means a Card brought its own back.
  assert.equal(page.split('<CardDetail').length - 1, 2, 'only the page-owned live detail and the archive detail may render')
  assert.ok(page.includes('card={liveDetailCard}'))
  assert.ok(page.includes('initialEditing={detail.editing}'))
  // A workspace switch must drop the old board's detail instead of showing a
  // card from a board it no longer belongs to.
  assert.ok(page.includes('setDetail(undefined)'))
})

test('a stale workspace save response never paints the new board', () => {
  const page = boardPageSource()
  const start = page.indexOf('const saveCardEdit')
  // The live-save slice ends where the archive loader begins: the archive save
  // has its own (identical) pair of workspace guards, counted separately by
  // scripts/archive-ui.spec.mjs.
  const end = page.indexOf('const loadArchive')
  assert.ok(start >= 0 && end > start, 'saveCardEdit must exist between applyMutation and loadArchive')
  const saveSource = page.slice(start, end)
  assert.ok(saveSource.includes("const board = await api.mutate({ cwd, op: 'update', id, ...update })"))
  const guard = "if (cwdRef.current !== cwd) return { ok: false, error: '', cancelled: true }"
  assert.equal(saveSource.split(guard).length - 1, 2, 'both the success and error paths must reject a response from a previous workspace')
})

test('the editor form is labeled and save errors are announced politely', () => {
  const page = boardPageSource()
  for (const field of ['title', 'description', 'summary', 'rationale', 'rejected', 'status', 'tags']) {
    assert.ok(page.includes("htmlFor={formId + '-" + field + "'}"), 'missing label for ' + field)
    assert.ok(page.includes("aria-describedby={formId + '-" + field + "-"), 'missing aria-describedby for ' + field)
  }
  assert.ok(page.includes('data-modal-autofocus=""'))
  assert.ok(page.includes('aria-invalid={titleBlank || undefined}'))
  // Newline/indent independent on purpose: the same pair may be formatted on
  // one line in one region and across two lines in another.
  assert.match(page, /role="status"\s+aria-live="polite"/)
  assert.ok(page.includes('aria-busy={saving || undefined}'))
})

test('Escape with unsaved changes asks before discarding', () => {
  const page = boardPageSource()
  assert.ok(page.includes('onKeyDownCapture={(event) => {'))
  assert.ok(page.includes("if (event.key !== 'Escape') return"))
  assert.ok(page.includes('cardCloseIntent({ editing, dirty, saving: savingRef.current })'))
  assert.ok(page.includes("if (intent === 'confirm') {"))
  assert.ok(page.includes('setConfirmDiscard(true)'))
  assert.ok(page.includes("editDiscardPrompt"))
  assert.ok(page.includes('onClose={requestClose}'))
  // No changes: requestClose delegates straight to the Modal close path.
  assert.ok(page.includes('onClose()'))
})

test('close intent: saving blocks, dirty draft confirms, unchanged closes', () => {
  assert.equal(cardCloseIntent({ editing: true, dirty: true, saving: true }), 'blocked')
  assert.equal(cardCloseIntent({ editing: true, dirty: true, saving: false }), 'confirm')
  assert.equal(cardCloseIntent({ editing: true, dirty: false, saving: false }), 'close')
  assert.equal(cardCloseIntent({ editing: false, dirty: false, saving: false }), 'close')
})

test('focus never falls to body after save/cancel/workspace switch/delete', () => {
  const page = boardPageSource()
  // Save/cancel -> Edit button; workspace switch -> workspace picker; delete ->
  // composer. All are stable controls, not the removed card/dialog subtree.
  assert.ok(page.includes('requestAnimationFrame(() => { editButtonRef.current?.focus() })'))
  assert.ok(page.includes('requestAnimationFrame(() => { workspaceButtonRef.current?.focus() })'))
  assert.ok(page.includes('requestAnimationFrame(() => { composerInputRef.current?.focus() })'))
  assert.ok(page.includes('requestAnimationFrame(() => { titleRef.current?.focus() })'))
  assert.ok(page.includes('errorRef.current?.focus()'))
})

test('board surfaces expose live regions and pressed state', () => {
  const page = boardPageSource()
  assert.ok(page.includes('className="kb-loading" role="status" aria-live="polite"'))
  assert.ok(page.includes('className="kb-error" role="alert"'))
  assert.ok(page.includes('className="kb-archived" role="status" aria-live="polite"'))
  assert.ok(page.includes('className="kb-empty" role="status" aria-live="polite"'))
  assert.ok(page.includes('aria-pressed={statusFilter === filter}'))
  assert.ok(page.includes('aria-pressed={activeTag === tag}'))
  assert.ok(page.includes('cardRemoved'))
  assert.ok(page.includes('className="kb-edit-saved" role="status" aria-live="polite"'))
})

test('card actions carry the card title in their accessible names', () => {
  const page = boardPageSource()
  assert.ok(page.includes("aria-label={t('statusForCard', { title: card.title, status: statusLabel(card.status, t) })}"))
  assert.ok(page.includes("aria-label={t('removeCard', { title: card.title })}"))
  assert.ok(page.includes('aria-haspopup="dialog"'))
  // The confirm dialog's X is Close, not the footer Cancel.
  assert.ok(page.includes("closeLabel={t('close')}"))
})

test('Agent Note spec inputs are labeled without source text in the name', () => {
  const page = boardPageSource()
  // The panel only exists while expanded: declaring the relationship only then
  // is what keeps a collapsed disclosure from pointing at a missing id.
  assert.ok(page.includes("aria-controls={open ? 'kb-spec-panel' : undefined}"))
  assert.ok(!page.includes('aria-controls="kb-spec-panel"'))
  assert.ok(page.includes('<div className="kb-spec-body" id="kb-spec-panel">'))
  for (const field of ['classes', 'format', 'definition']) {
    assert.ok(page.includes('id="kb-spec-' + field + '"'))
    assert.ok(page.includes('htmlFor="kb-spec-' + field + '"'))
    assert.ok(page.includes('aria-describedby="kb-spec-' + field + '-source"'))
  }
})
