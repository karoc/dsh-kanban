/**
 * GUI acceptance for the archive view/editor (kanban 0.2.16 archive UI).
 *
 * WHAT THIS PROVES (the audit's B checklist):
 *   B1  an auto-archive announces itself in a polite live region ("Archived 1
 *       done card(s) to …") and the count reaches the archive view;
 *   B2  the archive entry is a visible, keyboard-reachable toolbar button; the
 *       dialog traps/restores focus (upstream Modal), the first load focuses the
 *       search field, Escape returns focus to the entry;
 *   B3  every archive row action name carries the card title; the immutable
 *       status is SHOWN with its reason instead of being silently hidden;
 *   B4  an archived card edits through the shared editor: save failure keeps the
 *       draft, success refreshes the list/detail, and the archive file changes
 *       only the target card (no restore, no delete, no re-archive);
 *   B5  a broken archive.json renders ONLY a role=alert fail-loud error (with
 *       the path), focuses it, and no half-parsed card list;
 *   plus: GET/POST /kanban/archive wire use, 25-card list with search + exact
 *   tag filter + 20-card pager, and the collapsed Agent Note aria-controls fix.
 *
 * SAFETY / SCOPE
 *   - The real workspace's archive is READ ONLY here: the script only opens the
 *     dialog and searches it. Edits/bad-JSON/auto-archive run exclusively in the
 *     temp workspace passed as DSH_ARCHIVE_TEST_CWD (must be under os.tmpdir(),
 *     must be empty or carry this script's marker, and must be REGISTERED in the
 *     GUI so the board's workspace picker can select it).
 *   - The script writes fixtures (KANBAN.json + .agents/notes/archive.json) into
 *     that temp directory, and never deletes the directory (inspect/remove it
 *     yourself afterwards).
 *   - Register the temp workspace first (workspace picker -> Add workspace ->
 *     browse to the directory, or open a session there), then:
 *       DSH_WEB_TOKEN=… DSH_ARCHIVE_TEST_CWD=/tmp/kanban-archive-ui-fixture \
 *         node scripts/verify-archive-ui.mjs
 *   - The read-only half expects the GUI's current workspace to hold MORE THAN
 *     20 archived cards (the audited workspace has 131), so open the board on
 *     that workspace and leave the temp workspace for the picker step below.
 *   - Requires the playwright package resolvable from this checkout plus a
 *     browser; on the lab machine /usr/bin/google-chrome is used automatically
 *     (override with PLAYWRIGHT_CHROMIUM_EXECUTABLE).
 *
 * PREFERRED ALTERNATIVE: for a self-contained run that needs no manually
 * registered workspace, use scripts/verify-archive-ui-self-contained.mjs. It
 * registers a fixture through DSH's public workspace/create Remote API and
 * deletes it afterwards; this older script keeps the manual /tmp mode for
 * cases where the workspace is already registered.
 *
 * IMPORTANT: the installed 3080 bundle at the time of writing is 0.2.15, which
 * has NO /kanban/archive route. This script therefore FAILS LOUD at preflight
 * on that build (exit 2) instead of passing. Run it only after a dev/installed
 * build of this branch. A pass here is the GUI acceptance evidence.
 */
import { chromium } from 'playwright'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { gotoApp } from './gui-auth.mjs'

const BASE = process.env.DSH_GUI_URL ?? 'http://127.0.0.1:3080'
const ORIGIN = new URL(BASE).origin
const ARCHIVE_API = ORIGIN + '/kanban/archive'
const TEST_CWD_RAW = process.env.DSH_ARCHIVE_TEST_CWD
const MARKER = '.kanban-archive-ui-fixture'

const results = []
function record(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log((ok ? '✔' : '✘') + ' ' + name + (detail ? ' — ' + detail : ''))
}

// This machine runs Playwright against the system Chrome (the bundled
// chromium download is not installed). Honour an explicit override too.
const CHROME = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  ?? (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined)
const browser = await chromium.launch(CHROME === undefined ? {} : { executablePath: CHROME })
let page
let realCwd
let exitCode = 0
let tempCwd
let tempArchivePath
let archiveBackup
let archiveMalformed = false

/** The board panel, opening it from the sidebar when it is not on stage. */
async function openBoard() {
  const panel = page.locator('.kb-panel[data-testid="kanban-page"]').first()
  if (await panel.isVisible().catch(() => false)) return panel
  const entry = page.locator('button:has(.kb-panel-icon)').first()
  await entry.waitFor({ state: 'visible', timeout: 15000 })
  await entry.click()
  await panel.waitFor({ state: 'visible', timeout: 15000 })
  return panel
}

/** The board file path from the header line (locale-independent). */
function boardPathOf(header) {
  const match = header.match(/(?:Board file|看板文件):\s*(\S+)/)
  return match?.[1]
}

function cwdOf(boardFile) {
  return boardFile.replace(/[/\\][^/\\]+$/, '')
}

function baseName(pathValue) {
  return pathValue.split(/[/\\]/).filter(Boolean).pop() ?? pathValue
}

/** GET the archive through the page's authenticated request context. */
async function getArchive(cwd) {
  const response = await page.request.get(ARCHIVE_API + '?cwd=' + encodeURIComponent(cwd))
  let json
  try { json = await response.json() } catch { json = undefined }
  return { status: response.status(), json }
}

/** Seed the temp workspace fixtures (refuses to overwrite foreign data). */
function prepareFixtures(cwd) {
  if (!isAbsolute(cwd) || !resolve(cwd).startsWith(resolve(tmpdir()) + sep)) {
    throw new Error('DSH_ARCHIVE_TEST_CWD must be an absolute path under ' + tmpdir() + ' (got ' + cwd + ')')
  }
  mkdirSync(cwd, { recursive: true })
  const boardPath = join(cwd, 'KANBAN.json')
  const archivePath = join(cwd, '.agents', 'notes', 'archive.json')
  const markerPath = join(cwd, MARKER)
  if (!existsSync(markerPath) && (existsSync(boardPath) || existsSync(archivePath))) {
    throw new Error('refusing to overwrite a workspace that is not this script\'s fixture (no ' + MARKER + ' in ' + cwd + ')')
  }
  const base = Date.UTC(2026, 0, 1)
  const minute = 60_000
  const archived = []
  for (let index = 0; index < 25; index += 1) {
    const stamp = base + index * minute
    archived.push({
      id: 'card-archive-' + String(index).padStart(2, '0'),
      title: 'Archive fixture ' + String(index).padStart(2, '0'),
      description: 'Archived description ' + index,
      summary: 'Archived what ' + index,
      rationale: index === 24 ? 'Archived why with needle-archive-xyz' : 'Archived why ' + index,
      rejected: 'Archived rejected ' + index,
      tags: index % 2 === 0 ? ['alpha', 'beta'] : ['beta', 'gamma'],
      status: 'done',
      createdAt: stamp,
      updatedAt: stamp,
    })
  }
  const cards = []
  for (let index = 0; index < 100; index += 1) {
    const stamp = base + index * minute
    cards.push({
      id: 'card-live-done-' + String(index).padStart(3, '0'),
      title: 'Live done fixture ' + String(index).padStart(3, '0'),
      description: 'Live done description ' + index,
      status: 'done',
      tags: ['bulk'],
      createdAt: stamp,
      updatedAt: stamp,
    })
  }
  cards.push({
    id: 'card-live-todo-a',
    title: 'Todo fixture to archive',
    description: 'Moving this card to Done exceeds the 100-done cap by one.',
    status: 'todo',
    tags: ['bulk'],
    createdAt: base + 200 * minute,
    updatedAt: base + 200 * minute,
  })
  cards.push({
    id: 'card-live-todo-b',
    title: 'Todo fixture stays',
    description: 'Never touched by this script.',
    status: 'todo',
    tags: ['bulk'],
    createdAt: base + 201 * minute,
    updatedAt: base + 201 * minute,
  })
  mkdirSync(dirname(archivePath), { recursive: true })
  writeFileSync(markerPath, JSON.stringify({ plugin: 'dsh-kanban', purpose: 'verify-archive-ui' }) + '\n')
  writeFileSync(join(cwd, 'KANBAN.json'), JSON.stringify({ version: 1, cards }, null, 2) + '\n')
  writeFileSync(archivePath, JSON.stringify({ version: 1, archived }, null, 2) + '\n')
  return { boardPath, archivePath, archived, cards }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

try {
  page = await browser.newPage()
  page.setDefaultTimeout(20000)
  page.on('pageerror', err => console.log('[pageerror]', err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') console.log('[console.error]', msg.text())
  })

  // The launch token handshake: a fresh browser has no cookie, and this DSH
  // build answers the unauthenticated index with its "Connect to this Host"
  // pairing page (not the older plain 401 text), which gotoApp does not
  // recognize. Navigate with the token URL directly when one is supplied; the
  // token is never logged.
  const TOKEN = process.env.DSH_WEB_TOKEN
  if (TOKEN !== undefined && TOKEN !== '') {
    await page.goto(ORIGIN + '/?token=' + encodeURIComponent(TOKEN), { waitUntil: 'domcontentloaded' })
  } else {
    await gotoApp(page, BASE)
  }
  await page.waitForTimeout(4000)
  await openBoard()

  const header = await page.locator('.kb-header-sub').first().innerText()
  realCwd = boardPathOf(header) === undefined ? undefined : cwdOf(boardPathOf(header))
  record('board workspace resolved from the header', realCwd !== undefined, header)
  if (realCwd === undefined) throw new Error('could not parse the board path from: ' + header)

  // --- Preflight: this build must serve the archive route. ------------------
  const preflight = await getArchive(realCwd)
  if (preflight.status !== 200 || preflight.json?.ok !== true || !Array.isArray(preflight.json?.archived)) {
    record('the installed bundle serves GET /kanban/archive', false, 'HTTP ' + preflight.status + ' — ' + JSON.stringify(preflight.json ?? null))
    exitCode = 2
    throw new Error('this GUI build has no working /kanban/archive route (the installed bundle predates the 0.2.16 archive UI); the archive UI checks were NOT run and this run is not a pass. Run again after a dev/installed build of this branch.')
  }
  record('the installed bundle serves GET /kanban/archive', true, 'count=' + preflight.json.count)

  // --- B2: the archive entry is keyboard reachable and clearly named. -------
  const trigger = page.locator('.kb-toolbar-archive').first()
  await trigger.waitFor({ state: 'visible', timeout: 10000 })
  const triggerName = await trigger.getAttribute('aria-label')
  record('the archive entry has an explicit accessible name', (triggerName ?? '').length > 0, String(triggerName))
  await trigger.focus()
  await page.keyboard.press('Enter')
  const dialog = page.locator('[role="dialog"].kb-archive-modal').first()
  await dialog.waitFor({ state: 'visible', timeout: 10000 })
  record('the archive entry opens the archive dialog by keyboard (Enter)', true)
  const dialogName = await dialog.getAttribute('aria-label')
  record('the archive dialog has a stable accessible name', (dialogName ?? '').length > 0, String(dialogName))

  // The first clean load focuses the search field (B2).
  await dialog.locator('.kb-archive-card').first().waitFor({ state: 'visible', timeout: 15000 })
  await page.waitForTimeout(300)
  const searchFocused = await page.evaluate(() => document.activeElement === document.querySelector('.kb-archive-search input'))
  record('the first archive load moves focus into the dialog (search field)', searchFocused)

  const liveRegions = await page.evaluate(() => document.querySelectorAll('[role="status"], [aria-live]').length)
  record('the board surface exposes live regions (task-27 C1)', liveRegions > 0, 'count=' + liveRegions)

  // --- Read-only checks against the REAL archive. ---------------------------
  const realArchive = await getArchive(realCwd)
  const realRows = await dialog.locator('.kb-archive-card').count()
  const realStatus = await dialog.locator('.kb-archive-status').innerText()
  record('the real archive renders at most one 20-card page per view', realRows <= 20 && realRows > 0, 'rows=' + realRows + ' total=' + realArchive.json.count)
  record('the archive count line reports the real archive', realStatus.length > 0 && realStatus.includes(String(realArchive.json.count)), realStatus)

  // Pagination on the real 131-card archive (read-only).
  const pager = dialog.locator('.kb-archive-pager')
  if (realArchive.json.count > 20 && await pager.count() > 0) {
    const firstPageFirst = await dialog.locator('.kb-archive-card').first().getAttribute('data-archive-card-id')
    const next = pager.locator('button', { hasText: /Next page|下一页/ }).first()
    const prev = pager.locator('button', { hasText: /Previous page|上一页/ }).first()
    record('the previous-page button starts disabled on page 1', await prev.isDisabled())
    await next.click()
    await page.waitForTimeout(300)
    const secondPageFirst = await dialog.locator('.kb-archive-card').first().getAttribute('data-archive-card-id')
    record('Next page renders a different 20-card window', secondPageFirst !== firstPageFirst, String(firstPageFirst) + ' -> ' + String(secondPageFirst))
    record('the previous-page button is enabled after paging', !(await prev.isDisabled()))
    await prev.click()
    await page.waitForTimeout(300)
    record('Previous page returns to the first window', (await dialog.locator('.kb-archive-card').first().getAttribute('data-archive-card-id')) === firstPageFirst)
  } else {
    record('the real archive is large enough to exercise paging', false, 'count=' + realArchive.json.count + ' (expected > 20 for this acceptance run)')
  }

  // Search on the real archive (read-only).
  const realFirstTitle = await dialog.locator('.kb-archive-card-title').first().innerText()
  await dialog.locator('.kb-archive-search input').fill(realFirstTitle)
  await page.waitForTimeout(300)
  const searchedRows = await dialog.locator('.kb-archive-card').count()
  const searchedText = await dialog.locator('.kb-archive-list').innerText()
  record('search narrows the archive to the matching card', searchedRows >= 1 && searchedText.includes(realFirstTitle), 'rows=' + searchedRows)
  await dialog.locator('.kb-archive-search input').fill('zzz-no-archive-card-matches-this')
  await page.waitForTimeout(300)
  record('an unmatched search shows the no-match live status', await dialog.locator('.kb-empty').count() >= 1 && (await dialog.locator('.kb-empty').first().innerText()).length > 0)
  await dialog.locator('.kb-archive-search input').fill('')

  // Exact tag filter on the real archive (read-only).
  const tagOptions = await dialog.locator('#kb-archive-tag-filter option').count()
  record('the archive offers an exact tag filter', tagOptions >= 2, 'options=' + tagOptions)
  if (tagOptions >= 2) {
    const tagValue = await dialog.locator('#kb-archive-tag-filter option').nth(1).getAttribute('value')
    await dialog.locator('#kb-archive-tag-filter').selectOption(tagValue)
    await page.waitForTimeout(300)
    record('selecting a tag keeps a live count line', (await dialog.locator('.kb-archive-status').innerText()).length > 0, 'tag=' + tagValue)
    await dialog.locator('#kb-archive-tag-filter').selectOption('')
  }

  // Escape closes and returns focus to the entry (B2).
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  record('Escape closes the archive dialog', !(await dialog.isVisible().catch(() => false)))
  const returnedToEntry = await page.evaluate(() => document.activeElement?.classList.contains('kb-toolbar-archive') === true)
  record('closing the archive returns focus to the archive entry', returnedToEntry)

  // C6 fix: the collapsed Agent Note disclosure has no dangling aria-controls.
  const specToggle = page.locator('.kb-spec-toggle').first()
  await specToggle.scrollIntoViewIfNeeded()
  const collapsedControls = await specToggle.getAttribute('aria-controls')
  record('the collapsed Agent Note disclosure has no dangling aria-controls', collapsedControls === null, String(collapsedControls))
  await specToggle.click()
  await page.waitForTimeout(300)
  const openControls = await specToggle.getAttribute('aria-controls')
  const panelExists = await page.locator('#' + (openControls ?? 'none')).count()
  record('the expanded disclosure points at a mounted panel', openControls === 'kb-spec-panel' && panelExists === 1, String(openControls))
  await specToggle.click()
  await page.waitForTimeout(200)

  // --- Edits: temp workspace only. ------------------------------------------
  if (TEST_CWD_RAW === undefined || TEST_CWD_RAW === '') {
    record('archive edit/bad-JSON/auto-archive coverage (temp workspace)', false, 'DSH_ARCHIVE_TEST_CWD was not set — the destructive half was not run. Register a temp workspace and pass its path; this run is NOT a GUI pass.')
    exitCode = 1
  } else {
    tempCwd = resolve(TEST_CWD_RAW)
    const fixtures = prepareFixtures(tempCwd)
    tempArchivePath = fixtures.archivePath
    archiveBackup = readFileSync(tempArchivePath, 'utf8')
    const boardBefore = sha256(fixtures.boardPath)
    record('temp workspace fixtures written (safe, marker-guarded)', true, tempCwd)

    // Select the temp workspace through the board's own picker.
    await page.locator('.kb-workspace-picker').click()
    const wsItem = page.locator('[role="menuitem"]').filter({ hasText: baseName(tempCwd) }).first()
    await wsItem.waitFor({ state: 'visible', timeout: 10000 })
    await wsItem.click()
    await page.waitForTimeout(1500)
    const tempHeader = await page.locator('.kb-header-sub').first().innerText()
    record('the board switches to the temp workspace', boardPathOf(tempHeader) === join(tempCwd, 'KANBAN.json'), tempHeader)

    await page.locator('.kb-toolbar-archive').focus()
    await page.keyboard.press('Enter')
    await dialog.waitFor({ state: 'visible', timeout: 10000 })
    await dialog.locator('.kb-archive-card').first().waitFor({ state: 'visible', timeout: 15000 })
    const tempStatus = await dialog.locator('.kb-archive-status').innerText()
    record('the temp archive renders page 1 of 25 matching cards', (await dialog.locator('.kb-archive-card').count()) === 20 && tempStatus.includes('25'), tempStatus)

    // B3: name, status lock, and the shared editor open in archive mode.
    const targetRow = dialog.locator('[data-archive-card-id="card-archive-24"]').first()
    await targetRow.waitFor({ state: 'visible', timeout: 5000 })
    const editButton = targetRow.locator('.kb-archive-card-edit')
    const editName = await editButton.getAttribute('aria-label')
    record('an archive row action is named with the card title', (editName ?? '').includes('Archive fixture 24'), String(editName))
    const rowActionNames = await dialog.locator('.kb-archive-card-edit').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? ''))
    record('archive row action names are unique', new Set(rowActionNames).size === rowActionNames.length, 'actions=' + rowActionNames.length)
    const viewName = await targetRow.locator('.kb-archive-card-hit').getAttribute('aria-label')
    record('the archive read region is named with the card title', (viewName ?? '').includes('Archive fixture 24'), String(viewName))
    const noteText = await dialog.locator('.kb-archive-note').innerText()
    record('the archive states its restore/delete boundary', /restore|恢复/i.test(noteText) && /delete|删除/i.test(noteText), noteText)

    await editButton.click()
    const editor = page.locator('[role="dialog"].kb-detail-modal').first()
    await editor.waitFor({ state: 'visible', timeout: 5000 })
    const form = editor.locator('.kb-edit-form')
    await form.waitFor({ state: 'visible', timeout: 5000 })
    record('the shared editor opens directly in edit mode', true)
    const archiveStatusSelects = await form.locator('.kb-edit-status').count()
    record('the archive editor has NO status control', archiveStatusSelects === 0, 'selects=' + archiveStatusSelects)
    const staticStatus = await form.locator('.kb-edit-static').innerText()
    const statusLocked = await form.locator('.kb-edit-hint').filter({ hasText: /Done|已完成/ }).last().innerText()
    record('the immutable status is shown with its reason', staticStatus.trim().length > 0 && /status|状态/i.test(statusLocked), staticStatus + ' | ' + statusLocked)
    const archiveFieldLabels = await form.locator('label.kb-edit-label').evaluateAll(nodes => nodes.map(node => node.htmlFor))
    record('the archive form labels six editable fields', archiveFieldLabels.length === 6, String(archiveFieldLabels.length))
    record('every archive label is bound to a control', archiveFieldLabels.every(id => id !== ''), JSON.stringify(archiveFieldLabels))
    const archiveStatusLabels = await form.locator('span.kb-edit-label').count()
    record('the immutable status is labeled without a form control', archiveStatusLabels === 1, 'status labels=' + archiveStatusLabels)
    const titleInput = form.locator('.kb-edit-title input')
    record('the archive editor opens on the archived card', (await titleInput.inputValue()) === 'Archive fixture 24', await titleInput.inputValue())

    // B4a: a failed save keeps the draft and announces the error.
    await titleInput.fill('Archive fixture 24 edited')
    await page.route('**/kanban/archive', async route => {
      if (route.request().method() === 'POST') { await route.abort('failed'); return }
      await route.continue()
    })
    await form.locator('.kb-edit-save').click()
    const saveError = form.locator('.kb-edit-error')
    await saveError.waitFor({ state: 'visible', timeout: 5000 })
    record('a failed archive save shows an error', true, (await saveError.innerText()).slice(0, 120))
    record('a failed archive save keeps the draft', (await titleInput.inputValue()) === 'Archive fixture 24 edited' && await form.isVisible())
    record('the archive save error is a polite live region', (await saveError.getAttribute('aria-live')) === 'polite')
    const errorFocused = await page.evaluate(() => document.activeElement?.classList.contains('kb-edit-error') === true)
    record('focus moves to the announced archive save error', errorFocused)
    await page.unroute('**/kanban/archive')

    // B4b: a successful save refreshes the detail and the list.
    await form.locator('.kb-edit-summary').fill('Archived what edited')
    await form.locator('.kb-edit-rationale').fill('Archived why edited')
    await form.locator('.kb-edit-tags input').fill('alpha, beta, archive-edited')
    await form.locator('.kb-edit-save').click()
    await form.waitFor({ state: 'detached', timeout: 10000 })
    const readText = await editor.innerText()
    record('the saved archive values render in the read view', readText.includes('Archive fixture 24 edited') && readText.includes('Archived what edited'))
    record('the archive saved notice is announced', (await editor.locator('.kb-edit-saved').innerText()).length > 0)
    await editor.locator('.kb-detail-close').click()
    await page.waitForTimeout(300)
    const rowAfter = dialog.locator('[data-archive-card-id="card-archive-24"]')
    record('the archive list refreshes after a save', (await rowAfter.innerText()).includes('Archive fixture 24 edited'))

    const afterArchive = await getArchive(tempCwd)
    const editedCard = afterArchive.json.archived.find(card => card.id === 'card-archive-24')
    record('the archive route returns the edited card', editedCard?.title === 'Archive fixture 24 edited' && editedCard?.summary === 'Archived what edited' && JSON.stringify(editedCard?.tags) === JSON.stringify(['alpha', 'beta', 'archive-edited']), JSON.stringify(editedCard?.tags))
    record('the archive count is unchanged (no delete/restore)', afterArchive.json.count === 25, 'count=' + afterArchive.json.count)
    record('saving an archived card never writes KANBAN.json', sha256(fixtures.boardPath) === boardBefore, 'sha256=' + boardBefore)
    const untouched = afterArchive.json.archived.filter(card => card.id !== 'card-archive-24')
    const expectedUntouched = fixtures.archived.filter(card => card.id !== 'card-archive-24')
    record('every other archived card is preserved field-for-field', JSON.stringify(untouched) === JSON.stringify(expectedUntouched))
    record('no archive card was re-archived or duplicated', afterArchive.json.archived.length === 25 && new Set(afterArchive.json.archived.map(card => card.id)).size === 25)

    // B5: a broken archive fails loud and renders no half list.
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    archiveMalformed = true
    writeFileSync(tempArchivePath, '{ this is not json }\n')
    await page.locator('.kb-toolbar-archive').focus()
    await page.keyboard.press('Enter')
    const alert = dialog.locator('.kb-archive-error[role="alert"]')
    await alert.waitFor({ state: 'visible', timeout: 10000 })
    const alertText = await alert.innerText()
    record('a broken archive renders a role=alert error', true, alertText.slice(0, 160))
    record('the broken-archive error carries the document path', alertText.includes(tempArchivePath), tempArchivePath)
    record('the broken archive renders no card list', (await dialog.locator('.kb-archive-card').count()) === 0)
    const alertFocused = await page.evaluate(() => document.activeElement?.classList.contains('kb-archive-error') === true)
    record('focus moves to the broken-archive alert', alertFocused)
    archiveMalformed = false
    writeFileSync(tempArchivePath, archiveBackup)
    await dialog.locator('button', { hasText: /Retry|重试/ }).first().click()
    await dialog.locator('.kb-archive-card').first().waitFor({ state: 'visible', timeout: 10000 })
    record('Retry recovers after the archive is repaired', (await dialog.locator('.kb-archive-card').count()) === 20)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)

    // B1: moving a card to Done over the 100-done cap auto-archives + announces.
    const todoCard = page.locator('.kb-card[data-card-id="card-live-todo-a"]').first()
    await todoCard.waitFor({ state: 'visible', timeout: 10000 })
    await todoCard.locator('button[aria-haspopup="menu"]').first().click()
    const doneItem = page.locator('[role="menuitem"]').filter({ hasText: /^(Done|已完成)$/ }).first()
    await doneItem.waitFor({ state: 'visible', timeout: 5000 })
    await doneItem.click()
    const archiveNotice = page.locator('.kb-archived[role="status"]').first()
    await page.waitForFunction(() => {
      const node = document.querySelector('.kb-archived[role="status"]')
      return node !== null && (node.textContent ?? '').trim() !== ''
    }, undefined, { timeout: 10000 }).catch(() => {})
    const noticeText = await archiveNotice.innerText().catch(() => '')
    record('an auto-archive announces itself in the archive live region', /archiv|归档/i.test(noticeText) && noticeText.includes(tempArchivePath), noticeText)
    const afterAuto = await getArchive(tempCwd)
    record('the auto-archive moved exactly one done card into the archive', afterAuto.json.count === 26 && afterAuto.json.archived.some(card => card.id === 'card-live-done-000'), 'count=' + afterAuto.json.count)
    record('the temp archive was exercised end-to-end (safe workspace)', true, tempCwd)
  }
} catch (error) {
  console.error('archive-ui verification failed:', error)
  results.push({ name: 'run', ok: false, detail: error.message })
} finally {
  // Always leave the temp fixture readable; restore a malformed archive if the
  // run aborted between the bad-JSON write and its repair.
  // Only the bad-JSON interlude is rolled back: a successful run's edits are
  // the evidence and must stay on disk for inspection.
  if (tempArchivePath !== undefined && archiveBackup !== undefined && archiveMalformed) {
    try { writeFileSync(tempArchivePath, archiveBackup) } catch { /* best effort */ }
  }
  await browser.close()
}

const failed = results.filter(result => !result.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed')
if (failed.length > 0 && exitCode === 0) exitCode = 1
if (exitCode === 0) console.log('archive UI acceptance: PASS (temp workspace ' + String(tempCwd) + ', real archive read-only)')
process.exit(exitCode)
