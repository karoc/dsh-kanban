/**
 * GUI acceptance for the dsh-kanban plugin against the live Web GUI
 * (http://127.0.0.1:3080). Uses playwright's chromium (already installed).
 *
 * Checks:
 *  1. The sidebar's global-panels section shows the 「看板」 row (the shell's
 *     button with our glyph inside it).
 *  2. Clicking it renders the board panel in the centre column, opaque, with the
 *     sidebar row marked as the selected panel.
 *  3. The three columns (todo / in_progress / done) render.
 *  4. Adding a card through the composer works and persists.
 *  5. Moving a card to done (via the status Menu) works.
 *  6. Deleting a card works.
 *
 * Run: node scripts/accept-gui.mjs
 */
import { chromium } from 'playwright'
import { gotoApp } from './gui-auth.mjs'

const BASE = process.env.DSH_GUI_URL ?? 'http://127.0.0.1:3080'

const results = []
function record(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✔' : '✘'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', err => console.log('  [pageerror]', err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') console.log('  [console.error]', msg.text())
  })

  await gotoApp(page, BASE)
  // Let the web client boot its plugin tree.
  await page.waitForTimeout(4000)

  // 1) The global-panel entry in the sidebar: the shell owns the row button,
  // our glyph (and its count badge) sits inside it. Locale-independent selector.
  const kanbanButton = page.locator('button:has(.kb-panel-icon)').first()
  try {
    await kanbanButton.waitFor({ state: 'visible', timeout: 15000 })
    record('sidebar global-panel 「看板」 entry visible', true)
  } catch {
    record('sidebar global-panel 「看板」 entry visible', false, 'button:has(.kb-panel-icon) not found')
  }

  // 1b) It is a panel-row button carrying our icon, and it is not the selected
  // panel yet (the Conversation is on stage at boot).
  if (await kanbanButton.isVisible().catch(() => false)) {
    const hasIcon = await kanbanButton.locator('svg').count()
    const current = await kanbanButton.getAttribute('aria-current')
    record('panel entry carries the board glyph and is not selected', hasIcon >= 1 && current === null, `icon=${hasIcon} aria-current=${String(current)}`)
  }

  // 2) Click to open the board panel: the centre column becomes the board.
  await kanbanButton.click().catch(() => {})
  await page.waitForTimeout(1500)
  const panel = page.locator('.kb-panel[data-testid="kanban-page"]').first()
  let pageOpened = false
  try {
    await panel.waitFor({ state: 'visible', timeout: 10000 })
    pageOpened = true
    record('board panel renders in the centre column', true)
  } catch {
    record('board panel renders in the centre column', false, '.kb-panel[data-testid="kanban-page"] not visible')
  }

  if (pageOpened) {
    // 2b) The panel is OPAQUE (styles loaded) and fills the column.
    const bg = await panel.evaluate(el => getComputedStyle(el).backgroundColor).catch(() => '')
    const opaque = bg !== '' && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent'
    record('board panel has an opaque background', opaque, bg)
    const selected = await page.locator('button[aria-current="page"]:has(.kb-panel-icon)').count().catch(() => 0)
    record('the sidebar marks the board row as the selected panel', selected === 1, `aria-current=page rows: ${selected}`)

    // 3) Columns render.
    const cols = page.locator('.kb-column')
    const colCount = await cols.count().catch(() => 0)
    record('three board columns render', colCount === 3, `${colCount} columns`)
    const titles = []
    for (let i = 0; i < colCount; i++) {
      titles.push((await cols.nth(i).locator('.kb-column-title').textContent().catch(() => '')) ?? '')
    }
    const joined = titles.join(' | ')
    // Accept both locales (the GUI language is a user setting).
    const zhOk = joined.includes('待办') && joined.includes('已完成')
    const enOk = joined.includes('To do') && joined.includes('Done')
    record('column titles', zhOk || enOk, joined)

    // 4) Add a card via the composer (primitives Input + primary Button).
    await page.locator('.kb-composer input').first().fill('GUI 验收新增')
    await page.locator('.kb-composer button').first().click()
    await page.waitForTimeout(1000)
    const added = await page.locator('.kb-card', { hasText: 'GUI 验收新增' }).count().catch(() => 0)
    record('add card via composer', added >= 1, `${added} card(s)`)

    // 5) Move it to done via the status Menu (button → menu item "Done"/"已完成").
    const addedCard = page.locator('.kb-card', { hasText: 'GUI 验收新增' }).first()
    let moved = false
    try {
      await addedCard.locator('button').first().click()
      await page.waitForTimeout(600)
      const item = page.locator('[role=menuitem]').filter({ hasText: /Done|已完成/ }).first()
      await item.waitFor({ state: 'visible', timeout: 5000 })
      await item.click()
      await page.waitForTimeout(1000)
      const inDone = await page.locator('.kb-column[data-status="done"] .kb-card', { hasText: 'GUI 验收新增' }).count().catch(() => 0)
      moved = inDone >= 1
    } catch { /* fall through */ }
    record('move card to done via menu', moved)

    // 6) Delete the card: the ghost trash button opens the confirm
    // modal; the primary "Delete/删除" button in the portaled dialog completes
    // the removal.
    const doneCard = page.locator('.kb-column[data-status="done"] .kb-card', { hasText: 'GUI 验收新增' }).first()
    let deleted = false
    try {
      // The accessible name now carries the card title (a11y), so select by
      // class instead of an exact label.
      await doneCard.locator('.kb-trash-btn').click()
      await page.locator('.kb-panel [role="dialog"]').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(500)
      const confirm = page.locator('button', { hasText: /^Delete$|^删除$/ }).last()
      await confirm.waitFor({ state: 'visible', timeout: 5000 })
      await confirm.click()
      await page.waitForTimeout(1000)
      const afterDelete = await page.locator('.kb-card', { hasText: 'GUI 验收新增' }).count().catch(() => 0)
      deleted = afterDelete === 0
    } catch { /* fall through */ }
    record('delete card', deleted)

    // Close the overlay.
    await page.locator('button.kb-header .kb-header-spacer').first().count().catch(() => 0)
    await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(300)
  }
} catch (error) {
  console.error('acceptance run failed:', error)
  results.push({ name: 'run', ok: false, detail: error.message })
} finally {
  await browser.close()
}

const failed = results.filter(r => !r.ok)
console.log(`\n${failed.length === 0 ? '✅ ACCEPTED' : `❌ FAILED (${failed.length}/${results.length})`}`)
process.exit(failed.length === 0 ? 0 : 1)
