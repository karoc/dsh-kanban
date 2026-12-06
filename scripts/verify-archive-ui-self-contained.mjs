/**
 * Self-contained GUI acceptance for the kanban archive view/editor.
 *
 * Unlike the older verify-archive-ui.mjs, this variant needs NO manually
 * registered workspace: it creates a fixture directory, registers it through
 * DSH's public workspace/create Remote API from the authenticated page, switches
 * the board to it via the normal workspace picker, runs both read-only and
 * destructive checks, then deletes the Workspace and the fixture directory.
 * DSH source is untouched; only public Remote methods are used.
 *
 * Run against a dev/installed 0.2.16+ build:
 *   DSH_GUI_URL=... DSH_ARCHIVE_TEST_CWD=/mnt/c/Users/.../Temp/kanban-fixture \
 *     DSH_ARCHIVE_TEST_HOST_CWD='C:\Users\...\Temp\kanban-fixture' \
 *     node scripts/verify-archive-ui-self-contained.mjs
 */
import { chromium } from 'playwright'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, basename } from 'node:path'
import { gotoApp } from './gui-auth.mjs'
import { createWorkspace, deleteWorkspace, hostPathFor, pickWorkspace } from './gui-workspace.mjs'

const BASE = process.env.DSH_GUI_URL
const CHROME = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined)
const fixture = process.env.DSH_ARCHIVE_TEST_CWD ?? mkdtempSync(join(tmpdir(), 'kanban-archive-self-'))
const hostFixture = process.env.DSH_ARCHIVE_TEST_HOST_CWD ?? hostPathFor(fixture)
const title = basename(fixture)
const archivePath = join(fixture, '.agents', 'notes', 'archive.json')
const marker = join(fixture, '.kanban-archive-ui-fixture')
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok }); console.log((ok ? '✔ ' : '✘ ') + name + (detail ? ' — ' + detail : '')) }
function makeCards(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: 'card-fixture-' + String(i).padStart(2, '0'),
    title: '归档验收卡 ' + i,
    description: 'fixture description ' + i,
    status: 'done',
    tags: ['archive-fixture', 'n' + (i % 3)],
    createdAt: 1700000000000 + i * 1000,
    updatedAt: 1700000100000 + i * 1000,
  }))
}
if (!existsSync(marker)) {
  mkdirSync(dirname(archivePath), { recursive: true })
  writeFileSync(join(fixture, 'KANBAN.json'), JSON.stringify({ version: 1, cards: [] }, null, 2) + '\n')
  writeFileSync(archivePath, JSON.stringify({ version: 1, archived: makeCards(25) }, null, 2) + '\n')
  writeFileSync(marker, 'kanban archive UI self-contained fixture\n')
} else if (!existsSync(archivePath)) {
  throw new Error('fixture marker exists but archive.json is missing: ' + fixture)
}

let browser
let page
let workspace
let created = false
try {
  browser = await chromium.launch(CHROME === undefined ? {} : { executablePath: CHROME })
  page = await browser.newPage()
  page.setDefaultTimeout(20000)
  await gotoApp(page, BASE)
  await page.waitForTimeout(4000)
  workspace = await createWorkspace(page, hostFixture)
  created = true
  record('fixture workspace registered through public workspace/create', true, workspace.workspaceId)
  await page.waitForTimeout(1200)
  const entry = page.locator('button:has(.kb-panel-icon)').first()
  if (!(await page.locator('.kb-panel[data-testid="kanban-page"]').first().isVisible().catch(() => false))) {
    await entry.click()
    await page.waitForTimeout(800)
  }
  await pickWorkspace(page, title)
  const header = await page.locator('.kb-header-sub').first().innerText()
  record('board switches to the fixture workspace', header.includes(title), header)
  const trigger = page.locator('.kb-toolbar-archive').first()
  await trigger.waitFor({ state: 'visible', timeout: 10000 })
  await trigger.click()
  const dialog = page.locator('.kb-archive-modal').first()
  await dialog.waitFor({ state: 'visible', timeout: 10000 })
  const summary = await dialog.locator('.kb-archive-summary').innerText()
  const rows = await dialog.locator('.kb-archive-card').count()
  const status = await dialog.locator('.kb-archive-status').innerText()
  record('25-card archive renders a 20-row page', summary.includes('25') && rows === 20 && status.includes('25'), 'rows=' + rows + ' status=' + status)
  await dialog.locator('.kb-archive-search input').fill('归档验收卡 24')
  await page.waitForTimeout(250)
  record('archive search narrows the list', (await dialog.locator('.kb-archive-card').count()) === 1)
  await dialog.locator('.kb-archive-search input').fill('')
  const tag = await dialog.locator('#kb-archive-tag-filter option').nth(1).getAttribute('value')
  await dialog.locator('#kb-archive-tag-filter').selectOption(tag)
  await page.waitForTimeout(250)
  record('archive tag filter keeps a live count', (await dialog.locator('.kb-archive-status').innerText()).length > 0, 'tag=' + tag)
  await dialog.locator('#kb-archive-tag-filter').selectOption('')
  const firstName = await dialog.locator('.kb-archive-card-title').first().innerText()
  await dialog.locator('.kb-archive-card-edit').first().click()
  const form = page.locator('.kb-edit-form').first()
  await form.waitFor({ state: 'visible', timeout: 5000 })
  const nextTitle = firstName + ' 已修'
  await form.locator('.kb-edit-title input').fill(nextTitle)
  await form.locator('.kb-edit-save').click()
  await form.waitFor({ state: 'detached', timeout: 10000 })
  const after = JSON.parse(readFileSync(archivePath, 'utf8'))
  record('archive edit persists through POST /kanban/archive', after.archived.some(c => c.title === nextTitle), 'count=' + after.archived.length)
  record('archive edit leaves the other 24 cards intact', after.archived.length === 25)
  await page.keyboard.press('Escape'); await page.waitForTimeout(300)
  await page.keyboard.press('Escape'); await page.waitForTimeout(300)
  writeFileSync(archivePath, '{ not-json')
  await trigger.click()
  const alert = page.locator('.kb-archive-error[role="alert"]')
  await alert.waitFor({ state: 'visible', timeout: 5000 })
  record('broken archive renders a fail-loud role=alert', (await alert.innerText()).length > 0)
} catch (error) {
  console.error('archive UI self-contained verification failed:', error.message)
  process.exitCode = 1
} finally {
  if (page !== undefined && created) {
    try { await deleteWorkspace(page, workspace.workspaceId) } catch (error) { console.error('workspace cleanup failed:', error.message); process.exitCode = 1 }
  }
  if (browser !== undefined) await browser.close()
  try { rmSync(fixture, { recursive: true, force: true }) } catch {}
}
const failed = results.filter(result => !result.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed')
if (failed.length > 0) process.exitCode = 1