/**
 * GUI acceptance for the card detail editor (kanban 0.2.17 edit mode).
 *
 * Covers, against the live GUI: open detail -> Edit -> edit
 * title/description/what/why/rejected/status/tags -> a failed save keeps the
 * draft and announces the error -> an empty title shows the inline hint and is
 * rejected by the backend -> a successful save keeps the detail dialog open and
 * refreshes the board -> a status change moves the card between columns WITHOUT
 * closing the detail (focus returns to Edit) -> a full page reload shows the
 * persisted values.
 *
 * FIXTURE ISOLATION (0.2.17): this script NEVER writes the workspace the GUI
 * happened to have open. It creates a throwaway fixture directory, registers it
 * through DSH's public workspace/create Remote API, switches the board to it via
 * the normal workspace picker, and then refuses to seed anything unless the
 * board file the host reports is exactly that fixture's KANBAN.json
 * (`assertFixtureBoard`). The Workspace registration and the directory are
 * removed in `finally`, even on failure. A real workspace has no
 * `.kanban-edit-ui-fixture` marker, so the DSH_EDIT_TEST_CWD override refuses a
 * non-fixture directory before a browser is launched.
 *
 * SAFETY: within the fixture this script only creates, edits, and deletes its
 * OWN temporary card (unique title/nonce per run, id captured from the add
 * response). It never deletes another card.
 *
 * Run against a dev/installed 0.2.17+ build:
 *   DSH_GUI_URL=http://127.0.0.1:3080 node scripts/verify-edit-ui.mjs
 */
import { chromium } from 'playwright'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { gotoApp } from './gui-auth.mjs'
import {
  assertFixtureBoard,
  createWorkspace,
  deleteWorkspace,
  hostPathFor,
  pickWorkspace,
} from './gui-workspace.mjs'

const BASE = process.env.DSH_GUI_URL ?? 'http://127.0.0.1:3080'
const API = new URL(BASE).origin + '/kanban/api'
const RUN = String(Date.now())
const ORIGINAL_TITLE = '编辑验收临时卡 ' + RUN
const EDITED_TITLE = '编辑验收已改 ' + RUN

// Throwaway workspace: mkdtemp by default. A Windows-hosted GUI cannot see a
// WSL /tmp path, so a prepared fixture (directory containing the marker, plus
// DSH_EDIT_TEST_HOST_CWD) is accepted — but never an arbitrary directory: a
// real workspace cannot hold the marker, and the script refuses before launch.
const fixture = process.env.DSH_EDIT_TEST_CWD ?? mkdtempSync(join(tmpdir(), 'kanban-edit-self-'))
const fixtureOwned = process.env.DSH_EDIT_TEST_CWD === undefined
const hostFixture = process.env.DSH_EDIT_TEST_HOST_CWD ?? hostPathFor(fixture)
const fixtureTitle = basename(fixture)
const marker = join(fixture, '.kanban-edit-ui-fixture')
if (!fixtureOwned) {
  if (!existsSync(marker)) {
    console.error('refusing to run: DSH_EDIT_TEST_CWD must name a throwaway directory containing .kanban-edit-ui-fixture — ' + fixture)
    process.exit(1)
  }
} else {
  mkdirSync(fixture, { recursive: true })
  writeFileSync(marker, 'kanban edit UI fixture\n')
}

const results = []
function record(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log((ok ? '✔' : '✘') + ' ' + name + (detail ? ' — ' + detail : ''))
}

let page
async function post(cwd, body) {
  const result = await page.evaluate(async ({ cwd, body }) => {
    const response = await fetch('/kanban/api', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd, ...body }),
    })
    const text = await response.text()
    let json
    try { json = JSON.parse(text) } catch { json = { ok: false, error: text.slice(0, 200) } }
    return { status: response.status, json }
  }, { cwd, body })
  if (result.json.ok !== true) throw new Error(JSON.stringify(result))
  return result.json
}

async function get(cwd) {
  const result = await page.evaluate(async (cwd) => {
    const response = await fetch('/kanban/api?cwd=' + encodeURIComponent(cwd), { credentials: 'same-origin' })
    const text = await response.text()
    let json
    try { json = JSON.parse(text) } catch { json = { ok: false, error: text.slice(0, 200) } }
    return { status: response.status, json }
  }, cwd)
  if (result.json.ok !== true) throw new Error(JSON.stringify(result))
  return result.json
}

/** The board file path from the header sub line (locale-independent). */
function boardPathOf(header) {
  const match = header.match(/(?:Board file|看板文件):\s*(\S+)/)
  return match?.[1]
}

/** The workspace root that owns a board file. */
function cwdOf(boardFile) {
  return boardFile.replace(/[/\\][^/\\]+$/, '')
}

/** Open the board panel from the sidebar if it is not already on stage. */
async function openBoard(page) {
  const panel = page.locator('.kb-panel[data-testid="kanban-page"]').first()
  if (await panel.isVisible().catch(() => false)) return panel
  const entry = page.locator('button:has(.kb-panel-icon)').first()
  await entry.waitFor({ state: 'visible', timeout: 15000 })
  await entry.click()
  await panel.waitFor({ state: 'visible', timeout: 15000 })
  return panel
}

/** Click the header's Refresh/刷新 button and wait for the board to repaint. */
async function refreshBoard(page) {
  const refresh = page.locator('.kb-header button').filter({ hasText: /Refresh|刷新/ }).first()
  await refresh.click()
  await page.waitForTimeout(1000)
}

const CHROME = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined)
let browser
let workspace
let created = false
let cwd
let boardFile
let cardId
try {
  browser = await chromium.launch(CHROME === undefined ? {} : { executablePath: CHROME })
  page = await browser.newPage()
  page.setDefaultTimeout(20000)
  page.on('pageerror', err => console.log('[pageerror]', err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') console.log('[console.error]', msg.text())
  })

  await gotoApp(page, BASE)
  await page.waitForTimeout(4000)
  await openBoard(page)

  // Register the throwaway workspace through DSH's public Remote API. The board
  // page's own workspace list is refreshed by opening the picker below.
  workspace = await createWorkspace(page, hostFixture)
  created = true
  record('fixture workspace registered through public workspace/create', true, workspace.workspaceId)
  await page.waitForTimeout(1200)
  await pickWorkspace(page, fixtureTitle)

  const header = await page.locator('.kb-header-sub').first().innerText()
  boardFile = boardPathOf(header)
  record('board workspace resolved from the header', boardFile !== undefined, header)
  if (boardFile === undefined) throw new Error('could not parse the board path from: ' + header)
  // SAFETY GATE: no card write may happen until the host confirms the board is
  // the fixture. A mis-resolved picker must abort, not edit the real workspace.
  assertFixtureBoard(boardFile, hostFixture)
  record('the board file is the fixture KANBAN.json (real workspace untouched)', true, boardFile)
  cwd = cwdOf(boardFile)

  // Seed exactly one temporary card, and capture its id from the response.
  const added = await post(cwd, {
    op: 'add',
    title: ORIGINAL_TITLE,
    description: 'before-edit',
    summary: 'what-before',
    rationale: 'why-before',
    rejected: 'rejected-before',
    tags: ['edit-ui-test', 'temp'],
  })
  cardId = added.cards.find(card => card.title === ORIGINAL_TITLE)?.id
  if (cardId === undefined) throw new Error('temporary card id missing from the add response')
  await refreshBoard(page)

  const card = page.locator('.kb-card[data-card-id="' + cardId + '"]')
  await card.waitFor({ state: 'visible', timeout: 10000 })
  record('temporary card renders on the board', true, cardId)

  await card.locator('.kb-card-hit').click()
  const dialog = page.locator('[role="dialog"].kb-detail-modal').first()
  await dialog.waitFor({ state: 'visible', timeout: 5000 })
  record('detail dialog opens', true)
  record('detail dialog has an Edit button', await dialog.locator('.kb-detail-edit').count() === 1)

  // Esc with NO changes closes the dialog directly (no confirmation).
  await dialog.locator('.kb-detail-edit').click()
  await dialog.locator('.kb-edit-form').waitFor({ state: 'visible', timeout: 5000 })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  record('Escape closes an unchanged edit without a prompt', !(await dialog.isVisible().catch(() => false)) && await page.locator('.kb-edit-confirm').count() === 0)

  // Reopen for the real edit flow.
  await card.locator('.kb-card-hit').click()
  await dialog.waitFor({ state: 'visible', timeout: 5000 })
  await dialog.locator('.kb-detail-edit').click()
  const form = dialog.locator('.kb-edit-form')
  await form.waitFor({ state: 'visible', timeout: 5000 })
  record('edit form opens in place', true)

  const titleInput = form.locator('.kb-edit-title input')
  const saveButton = form.locator('.kb-edit-save')
  const cancelButton = form.locator('.kb-edit-cancel')
  const errorRegion = form.locator('.kb-edit-error')
  await page.waitForTimeout(200)
  const autofocus = await page.evaluate(() => document.activeElement?.hasAttribute('data-modal-autofocus') === true)
  record('the first field carries data-modal-autofocus and receives focus', autofocus)

  const labels = await form.locator('.kb-edit-label').evaluateAll(nodes => nodes.map(node => ({
    text: (node.textContent ?? '').trim(),
    target: node.htmlFor,
    bound: node.htmlFor !== '' && document.getElementById(node.htmlFor) !== null,
  })))
  record('all seven fields have labels bound to their control', labels.length === 7 && labels.every(label => label.bound), JSON.stringify(labels))

  const fieldCount = await form.locator('.kb-edit-title input, .kb-edit-description, .kb-edit-summary, .kb-edit-rationale, .kb-edit-rejected, .kb-edit-field-status select, .kb-edit-tags input').count()
  record('edit form exposes all seven fields', fieldCount === 7, 'count=' + fieldCount)

  // --- Escape with unsaved changes: confirmation, draft preserved. ---
  await titleInput.fill(EDITED_TITLE)
  await page.keyboard.press('Escape')
  const discardConfirm = form.locator('.kb-edit-confirm')
  await discardConfirm.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
  record('Escape with unsaved changes asks before discarding', await discardConfirm.isVisible().catch(() => false) && await dialog.isVisible())
  record('the discard prompt keeps the draft', (await titleInput.inputValue()) === EDITED_TITLE)
  await discardConfirm.locator('button').first().click()
  await page.waitForTimeout(300)
  record('Keep editing returns to the form', await form.isVisible() && !(await discardConfirm.isVisible().catch(() => false)))

  // --- Polling pause: keep the draft, wait past one 15 s interval. ---
  const headerBefore = await page.locator('.kb-header-sub').first().innerText()
  await page.waitForTimeout(16000)
  const headerAfter = await page.locator('.kb-header-sub').first().innerText()
  record('the draft survives a full 15s poll interval', (await titleInput.inputValue()) === EDITED_TITLE)
  record('the auto-refresh clock does not advance while editing (poll paused)', headerAfter === headerBefore, headerBefore + ' | ' + headerAfter)

  // --- Save failure: abort the update POST; the draft must stay. ---
  let failUpdate = true
  await page.route('**/kanban/api', async route => {
    const request = route.request()
    if (request.method() === 'POST') {
      let op
      try { op = JSON.parse(request.postData() ?? '{}').op } catch { op = undefined }
      if (op === 'update' && failUpdate) {
        await route.abort('failed')
        return
      }
    }
    await route.continue()
  })
  await saveButton.click()
  await errorRegion.waitFor({ state: 'visible', timeout: 5000 })
  record('a failed save shows an error', true, await errorRegion.innerText())
  record('a failed save keeps the draft and leaves the form open', (await titleInput.inputValue()) === EDITED_TITLE && await form.isVisible())
  const live = await errorRegion.getAttribute('aria-live')
  record('the save error region is aria-live=polite', live === 'polite', String(live))
  const errorFocused = await page.evaluate(() => document.activeElement?.classList.contains('kb-edit-error') === true)
  record('focus moves to the announced error instead of falling to body', errorFocused)
  failUpdate = false
  await page.unroute('**/kanban/api')

  // --- Empty title: inline hint + backend rejection, Save stays enabled. ---
  await titleInput.fill('   ')
  const titleHint = form.locator('.kb-edit-title-hint')
  await titleHint.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
  record('an empty title shows the inline hint', await titleHint.isVisible().catch(() => false))
  record('an empty title marks the field aria-invalid', (await titleInput.getAttribute('aria-invalid')) === 'true')
  record('the title field describes itself through aria-describedby', (await titleInput.getAttribute('aria-describedby')) !== null)
  record('Save stays enabled for an empty title (the backend owns that rule)', !(await saveButton.isDisabled()))
  await saveButton.click()
  await errorRegion.waitFor({ state: 'visible', timeout: 5000 })
  const rejectedText = await errorRegion.innerText()
  record('the backend rejects the empty title and the draft stays', (await titleInput.inputValue()).trim() === '' && await form.isVisible(), rejectedText)

  // --- Successful save: disable controls while the POST is in flight. ---
  await titleInput.fill(EDITED_TITLE)
  await form.locator('.kb-edit-description').fill('after-edit')
  await form.locator('.kb-edit-summary').fill('what-after')
  await form.locator('.kb-edit-rationale').fill('why-after')
  await form.locator('.kb-edit-rejected').fill('rejected-after')
  await form.locator('.kb-edit-tags input').fill('  alpha , beta,alpha ')
  await page.route('**/kanban/api', async route => {
    const request = route.request()
    if (request.method() === 'POST') {
      let op
      try { op = JSON.parse(request.postData() ?? '{}').op } catch { op = undefined }
      if (op === 'update') {
        await new Promise(resolve => setTimeout(resolve, 700))
        await route.continue()
        return
      }
    }
    await route.continue()
  })
  await saveButton.click()
  await page.waitForTimeout(150)
  record('Save/Cancel and the fields are disabled while saving', await saveButton.isDisabled() && await cancelButton.isDisabled() && await titleInput.isDisabled())
  record('the form is aria-busy while saving', (await form.getAttribute('aria-busy')) === 'true')
  await form.waitFor({ state: 'detached', timeout: 10000 })
  await page.unroute('**/kanban/api')
  record('the detail dialog stays open after a successful save', await dialog.isVisible())
  const readText = await dialog.innerText()
  record('the read view shows the saved values', readText.includes(EDITED_TITLE) && readText.includes('after-edit') && readText.includes('alpha'))

  const saved = await get(cwd)
  const savedCard = saved.cards.find(candidate => candidate.id === cardId)
  record('the API persisted every edited field', savedCard !== undefined
    && savedCard.title === EDITED_TITLE
    && savedCard.description === 'after-edit'
    && savedCard.summary === 'what-after'
    && savedCard.rationale === 'why-after'
    && savedCard.rejected === 'rejected-after'
    && savedCard.status === 'todo', JSON.stringify(savedCard))
  record('tags were trimmed and deduped before the write', savedCard !== undefined && JSON.stringify(savedCard.tags) === JSON.stringify(['alpha', 'beta']), savedCard === undefined ? 'missing card' : JSON.stringify(savedCard.tags))

  await dialog.locator('.kb-detail-close').click()
  await page.waitForTimeout(300)
  record('the detail dialog closes after saving', !(await dialog.isVisible().catch(() => false)))

  // --- Reload: the same workspace must show the persisted values. ---
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(4000)
  await openBoard(page)
  let reloadHeader = await page.locator('.kb-header-sub').first().innerText()
  if (boardPathOf(reloadHeader) !== boardFile) {
    const picker = page.locator('.kb-workspace-picker').first()
    await picker.click()
    const item = page.locator('[role="menuitem"]').filter({ hasText: fixtureTitle }).first()
    await item.waitFor({ state: 'visible', timeout: 5000 })
    await item.click()
    await page.waitForTimeout(1500)
    reloadHeader = await page.locator('.kb-header-sub').first().innerText()
  }
  record('reload returns to the same board workspace', boardPathOf(reloadHeader) === boardFile, reloadHeader)
  const reloadedCard = page.locator('.kb-card[data-card-id="' + cardId + '"]')
  await reloadedCard.waitFor({ state: 'visible', timeout: 10000 })
  const reloadedText = await reloadedCard.innerText()
  record('reload shows the edited title and description', reloadedText.includes(EDITED_TITLE) && reloadedText.includes('after-edit'))
  record('reload shows the deduped tags', reloadedText.includes('alpha') && reloadedText.includes('beta') && !reloadedText.includes('temp'))
  record('reload places the card in the todo column', await page.locator('.kb-column[data-status="todo"] .kb-card[data-card-id="' + cardId + '"]').count() === 1)

  // --- C2/C3/C4: pill pressed state and card-specific accessible names. ---
  const filterPressed = await page.locator('.kb-toolbar-filters button').first().getAttribute('aria-pressed')
  record('status filter pills expose aria-pressed', filterPressed === 'true', String(filterPressed))
  const trash = reloadedCard.locator('.kb-trash-btn')
  const trashLabel = await trash.getAttribute('aria-label')
  record('delete button name contains the card title', (trashLabel ?? '').includes(EDITED_TITLE), String(trashLabel))
  record('delete button exposes aria-haspopup=dialog', (await trash.getAttribute('aria-haspopup')) === 'dialog')
  const statusButton = reloadedCard.locator('button[aria-haspopup="menu"]').first()
  const statusName = await statusButton.getAttribute('aria-label')
  record('status button name contains the card title', (statusName ?? '').includes(EDITED_TITLE), String(statusName))

  // --- D1 (0.2.17): a status change moves the card between column subtrees,
  // but the page-owned detail dialog must stay mounted with focus returning to
  // Edit. A Card-owned dialog unmounted here and silently closed. ---
  await reloadedCard.locator('.kb-card-hit').click()
  await dialog.waitFor({ state: 'visible', timeout: 5000 })
  await dialog.locator('.kb-detail-edit').click()
  await form.waitFor({ state: 'visible', timeout: 5000 })
  await form.locator('.kb-edit-field-status select').selectOption('in_progress')
  await saveButton.click()
  await form.waitFor({ state: 'detached', timeout: 10000 })
  await page.waitForTimeout(200)
  record('a status change keeps the open detail mounted', await dialog.isVisible())
  const editAfterMove = await page.evaluate(() => document.activeElement?.classList.contains('kb-detail-edit') === true)
  record('focus returns to Edit after a status-change save', editAfterMove, await page.evaluate(() => document.activeElement?.className ?? ''))
  record('the card moved to the in_progress column (detail still open)', await page.locator('.kb-column[data-status="in_progress"] .kb-card[data-card-id="' + cardId + '"]').count() === 1)
  const moved = await get(cwd)
  record('the status change persisted', moved.cards.find(candidate => candidate.id === cardId)?.status === 'in_progress')
  await dialog.locator('.kb-detail-close').click()
  await page.waitForTimeout(300)
  record('the status-change detail closes on request', !(await dialog.isVisible().catch(() => false)))

  // --- C9: delete through the UI, then announce + restore focus. ---
  await trash.click()
  const confirmDialog = page.locator('[role="dialog"]').last()
  await confirmDialog.waitFor({ state: 'visible', timeout: 5000 })
  await confirmDialog.locator('button', { hasText: /^Delete$|^删除$/ }).last().click()
  await reloadedCard.waitFor({ state: 'detached', timeout: 10000 })
  await page.waitForTimeout(500)
  const removalNotice = await page.locator('.kb-notice[role="status"]').first().innerText().catch(() => '')
  record('a live region announces the removal', removalNotice.includes(EDITED_TITLE), removalNotice)
  const focusInComposer = await page.evaluate(() => document.activeElement === document.querySelector('.kb-composer input'))
  record('focus moves to the composer after a delete', focusInComposer)
} catch (error) {
  console.error('edit-ui verification failed:', error)
  results.push({ name: 'run', ok: false, detail: error.message })
} finally {
  // Clean up ONLY this run's fixture: its temporary card (if one survived),
  // the Workspace registration, and the throwaway directory.
  if (cwd !== undefined && cardId !== undefined) {
    try {
      const before = await get(cwd)
      if (before.cards.some(candidate => candidate.id === cardId)) await post(cwd, { op: 'remove', id: cardId })
      const board = await get(cwd)
      record('the temporary card is removed (only this run\'s id)', board.cards.every(candidate => candidate.id !== cardId))
    } catch (error) {
      record('temporary card cleanup', false, error.message)
    }
  }
  if (page !== undefined && created) {
    try {
      await deleteWorkspace(page, workspace.workspaceId)
      record('fixture workspace unregistered through public workspace/delete', true, workspace.workspaceId)
    } catch (error) {
      record('fixture workspace cleanup', false, error.message)
    }
  }
  if (browser !== undefined) await browser.close()
  try {
    rmSync(fixture, { recursive: true, force: true })
  } catch (error) {
    record('fixture directory cleanup', false, error.message)
  }
}

const failed = results.filter(result => !result.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed')
process.exit(failed.length === 0 ? 0 : 1)
