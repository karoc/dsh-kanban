#!/usr/bin/env node
/**
 * Accessibility gate (development-time, not shipped to users).
 *
 * The 0.2.16 a11y audit (task-27) found the board had ZERO aria-live/status/
 * alert regions and N identical action names. Those defects are invisible to
 * tsc and to the pure view tests, but they are exactly the kind of regression a
 * refactor reintroduces silently. This gate pins the contract in the SOURCE:
 *
 *   - the auto-archive notice is a permanently mounted polite live region
 *     (mounting it only when the text exists is not announced reliably);
 *   - the archive dialog is announced: loading/empty/page role=status, a broken
 *     archive role=alert that receives focus and renders no card list;
 *   - archive row actions are named with the card title (no N identical names);
 *   - the immutable status is shown with its reason, never silently hidden;
 *   - the collapsed Agent Note disclosure does not point aria-controls at an id
 *     that does not exist;
 *   - the board's filter pills expose aria-pressed and its destructive actions
 *     are named with the card title and open a dialog;
 *   - the upstream Modal/Menu are NOT reimplemented: the page never renders its
 *     own role=dialog/aria-modal and never installs a document keydown handler.
 *
 * Run: node scripts/check-a11y.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const failures = []
const fail = message => failures.push(message)
const read = path => readFileSync(resolve(root, path), 'utf8').replace(/\r\n/g, '\n')

const page = read('src/client/BoardPage.tsx')
const entry = read('src/client/index.ts')
const styles = read('src/client/styles.ts')
const locales = read('src/client/locales.ts')

/** The source slice of one function, for assertions scoped to it. */
function functionSlice(source, name) {
  const start = source.indexOf('const ' + name)
  if (start < 0) return undefined
  const next = source.indexOf('\n  const ', start + 1)
  return next < 0 ? source.slice(start) : source.slice(start, next)
}

// 1) Auto-archive notice: permanently mounted polite live region.
if (!/className="kb-archived" role="status" aria-live="polite" aria-atomic="true"/.test(page)) {
  fail('the auto-archive notice must be a permanently mounted polite live region (className="kb-archived" role="status" aria-live="polite" aria-atomic="true")')
}
if (!page.includes('archivedNotice === undefined')) {
  fail('the auto-archive notice must be mounted unconditionally, with its text cleared when there is no notice')
}
// 1b) Mounted-but-empty polite live regions must stay in the accessibility
// tree: visually hidden (clipped), never display:none / visibility:hidden.
const emptyLiveRule = /\.kb-archived:empty,[\s\S]*?\.kb-edit-error:empty\s*\{([^}]*)\}/.exec(styles)
if (emptyLiveRule === null) {
  fail('the mounted-but-empty polite live regions must share one visually-hidden rule (.kb-archived:empty, .kb-notice:empty, .kb-edit-saved:empty, .kb-edit-error:empty)')
} else {
  const declarations = emptyLiveRule[1]
  if (/display:\s*none/.test(declarations)) {
    fail('an empty live region must not use display: none — it removes the node from the accessibility tree (clip it instead)')
  }
  if (/visibility:\s*hidden/.test(declarations)) {
    fail('an empty live region must not use visibility: hidden — it can drop out of the accessibility tree (clip it instead)')
  }
  for (const declaration of ['position: absolute', 'width: 1px', 'height: 1px', 'overflow: hidden', 'clip-path: inset(50%)']) {
    if (!declarations.includes(declaration)) {
      fail('the empty live-region rule must visually hide with ' + declaration)
    }
  }
}
if (/\.kb-(?:archived|notice|edit-saved|edit-error):empty[^{]*\{[^}]*display:\s*none/.test(styles)) {
  fail('an empty live region must not use display: none — it removes the node from the accessibility tree (clip it instead)')
}

// 2) Archive entry: visible, keyboard reachable, clearly named.
if (!page.includes('className="kb-toolbar-archive"') || !page.includes("aria-label={t('archiveOpenAria')}")) {
  fail('the archive entry must be a toolbar Button with className="kb-toolbar-archive" and a clear aria-label (t(\'archiveOpenAria\'))')
}

// 3) Broken archive: fail loud, focus the alert, render no list.
if (!/className="kb-error kb-archive-error"\s+role="alert"/.test(page)) {
  fail('a broken archive must render className="kb-error kb-archive-error" role="alert" (an assertive announcement, not a polite status)')
}
if (!page.includes("t('archiveLoadFailed'")) {
  fail("the archive error must include the host's fail-loud message and document path (t('archiveLoadFailed'))")
}
if (!page.includes('errorRef.current?.focus()')) {
  fail('focus must move to the archive alert so a keyboard user is not dropped on <body>')
}
const archiveLoad = functionSlice(page, 'loadArchive')
if (archiveLoad === undefined || !archiveLoad.includes('setArchiveView(undefined)')) {
  fail('an unreadable archive must clear the view (setArchiveView(undefined)) instead of rendering a half-parsed list')
}

// 4) Archive announcements + page window.
if (!/className="kb-archive-status" role="status" aria-live="polite" aria-atomic="true"/.test(page)) {
  fail('the archive page window must be announced through a mounted role=status live region (.kb-archive-status)')
}
for (const key of ['archiveLoading', 'archiveEmpty', 'archiveNoMatches', 'archivePrevPage', 'archiveNextPage', 'archivePageOf']) {
  if (!new RegExp("t\\('" + key + "'").test(page)) fail('the archive dialog must use ' + key)
}

// 5) Unique archive action names.
if (!page.includes("t('archiveEditCard', { title: card.title })") || !page.includes("t('archiveViewForCard', { title: card.title })")) {
  fail('every archive row action must carry the card title in its accessible name (archiveEditCard / archiveViewForCard)')
}

// 6) Immutable status is explained, not hidden.
if (!page.includes("t('archiveStatusLocked')") || !page.includes('className="kb-edit-static"')) {
  fail("the archive editor must show the immutable status with its reason (t('archiveStatusLocked') + .kb-edit-static), not merely omit the control")
}
if (!page.includes('initialEditing={detail.editing}') || !page.includes('mode="archive"')) {
  fail('archive rows must open the shared editor through mode="archive" / initialEditing')
}

// 7) Archive edits never restore, delete, or re-archive.
const archiveSave = functionSlice(page, 'saveArchiveEdit')
if (archiveSave === undefined) {
  fail('saveArchiveEdit must exist')
} else {
  if (!archiveSave.includes("op: 'update'")) fail("the archive editor must save through POST /kanban/archive { op: 'update' }")
  for (const verb of ['restore', 'remove', 'delete', 'archiveExcessDone']) {
    if (archiveSave.includes(verb)) fail('the archive editor must never ' + verb + ' (archive history is repaired in place)')
  }
}

// 8) The collapsed spec disclosure must not reference a missing id.
if (!page.includes("aria-controls={open ? 'kb-spec-panel' : undefined}")) {
  fail("the Agent Note disclosure must set aria-controls only while the panel exists (aria-controls={open ? 'kb-spec-panel' : undefined})")
}
if (page.includes('aria-controls="kb-spec-panel"')) {
  fail('the Agent Note disclosure still references kb-spec-panel unconditionally; when collapsed that id does not exist')
}
if (!page.includes('<div className="kb-spec-body" id="kb-spec-panel">')) {
  fail('the expanded Agent Note panel must carry id="kb-spec-panel"')
}

// 9) Board-wide live regions and pressed state (task-27 C1/C2).
for (const needle of [
  'className="kb-loading" role="status" aria-live="polite"',
  'className="kb-empty" role="status" aria-live="polite"',
  'className="kb-error" role="alert"',
  'className="kb-edit-saved" role="status" aria-live="polite"',
  'aria-pressed={statusFilter === filter}',
  'aria-pressed={activeTag === tag}',
]) {
  if (!page.includes(needle)) fail('the board a11y contract lost: ' + needle)
}
if (!/role="status"\s+aria-live="polite"/.test(page)) {
  fail('the edit error region must stay a polite live region (role=status + aria-live)')
}

// 10) Destructive/contextual actions are uniquely named (task-27 C3/C4/C7).
for (const needle of [
  "aria-label={t('statusForCard', { title: card.title, status: statusLabel(card.status, t) })}",
  "aria-label={t('removeCard', { title: card.title })}",
  'aria-haspopup="dialog"',
  "closeLabel={t('close')}",
]) {
  if (!page.includes(needle)) fail('a card action lost its card-specific accessible name: ' + needle)
}
if (page.includes("closeLabel={t('deleteCancel')}")) {
  fail("the delete dialog's X must be named Close, not Cancel (two controls named Cancel are indistinguishable)")
}

// 11) Form labels stay bound (task-27 A2).
for (const field of ['title', 'description', 'summary', 'rationale', 'rejected', 'tags']) {
  if (!page.includes("htmlFor={formId + '-" + field + "'}")) fail('the editor lost the label for ' + field)
}
if (!page.includes('data-modal-autofocus=""')) fail('the editor first field must keep data-modal-autofocus')
if (!page.includes('aria-invalid={titleBlank || undefined}')) fail('the empty-title state must keep aria-invalid')

// 12) Upstream Modal/Menu are reused, never reimplemented (task-27 section 7).
if (!entry.length || !page.includes("from '@deepseek-ai/dsh-client-ui-primitives'")) {
  fail('the page must import the upstream ui-primitives (Modal/Menu/Button)')
}
if (/function (Modal|Menu)\s*\(/.test(page)) fail('do not reimplement the upstream Modal/Menu in BoardPage.tsx')
if (page.includes('aria-modal=')) fail('the plugin must not render its own aria-modal dialog; use the upstream Modal')
if (page.includes("document.addEventListener('keydown'")) fail('the plugin must not install a document keydown handler; Modal/Menu own Escape/Tab')

// 13) Copy exists in both locales (the gate is source-level, so a missing key
// would otherwise only show up as a raw key in the GUI).
for (const key of ['archiveOpenAria', 'archiveStatusLocked', 'archiveLoadFailed', 'archiveEditCard', 'archiveViewForCard']) {
  const occurrences = locales.split('  ' + key + ':').length - 1
  if (occurrences !== 2) fail('locale key ' + key + ' must be defined once in en and once in zh (found ' + occurrences + ')')
}

if (failures.length > 0) {
  for (const failure of failures) console.error('✘ ' + failure)
  process.exit(1)
}
console.log('✅ a11y gate passed: live regions, unique names, archive fail-loud alert, and upstream Modal/Menu reuse are pinned')
