#!/usr/bin/env node
/**
 * C1 acceptance in the REAL WebView2 shell (0.29.9 residual R2).
 *
 * C1 = "the mounted-but-empty polite live regions stay in the accessibility
 * tree". 0.2.18 replaced ':empty { display: none }' with a 1px clipped
 * placeholder for the four permanently mounted regions:
 *
 *   .kb-archived          auto-archive notice        (2 nodes: notice + plain)
 *   .kb-notice            card-removal notice        (1 node, also .kb-archived)
 *   .kb-edit-saved        edit-save notice           (1 node, in the detail modal)
 *   .kb-edit-error        inline edit error          (1 node, edit mode only)
 *
 * Chrome AX (0.2.18 CI) and a source pin prove the CSS; this script proves the
 * SHIPPING runtime in the actual WebView2 process:
 *
 *   1. connectOverCDP to the dev shell's compile-time webview-debug port and
 *      assert the endpoint is the shell, not an external Chrome:
 *      Browser.getVersion must contain "Edg/" AND the page must carry
 *      __DSH_SHELL_VERSION__ and __DSH_WEBVIEW_DEBUG_MARKER__ ==
 *      "dsh-desktop-webview-debug". A Chrome endpoint is a hard FAIL (never a
 *      pass); a missing marker is an explicit COVERAGE GAP (exit 2).
 *   2. Create a THROWAWAY workspace on the Windows filesystem and register it
 *      through DSH's public workspace/create Remote API; the board file must be
 *      exactly <fixture>\KANBAN.json before any card is seeded.
 *   3. Empty state: map each DOM region to its AX node via backendDOMNodeId and
 *      assert role=status, ignored=false, aria-live=polite, aria-atomic=true,
 *      no descendant StaticText. The expected node counts are asserted while a
 *      card edit form is open: .kb-archived 2, .kb-notice 1, .kb-edit-saved 1,
 *      .kb-edit-error 1.
 *   4. Announced state: trigger every region through the real UI and assert the
 *      SAME backendDOMNodeId gains a descendant StaticText with the region text:
 *        - auto-archive: seed 100 done cards, then complete one card in the GUI
 *          (the 101st done card archives exactly one);
 *        - removal: remove a card through the trash confirmation;
 *        - save: save a card edit;
 *        - error: make the fixture KANBAN.json read-only and save (the host's
 *          tmp+rename fails with EPERM; the inline error is announced).
 *   5. Negative control: inject an otherwise identical region with
 *      display:none and prove it does NOT appear as an ignored=false AX node
 *      (the 0.2.17 defect), then remove it.
 *   6. Raw AX JSON (partial trees + the matching full-tree nodes) is written to
 *      the report; the real workspace's KANBAN.json/archive.json and the DSH
 *      workspace registry are hashed before and after and must not change.
 *      The fixture workspace is unregistered and its directory deleted in
 *      finally; a cleanup failure fails the run (exit 1).
 *
 * This is the live-host counterpart of the deterministic Chrome checks in
 * scripts/check-a11y.mjs / scripts/archive-ui.spec.mjs. CDP Accessibility is NOT
 * a screen reader: Narrator/NVDA announcement timing remains a manual gap (the
 * report records it; it is not silently promoted to a pass).
 *
 * Usage:
 *   node scripts/verify-c1-ax.mjs --dsh-home <host path to runtime\dsh-home> \
 *     --fixture-root 'C:\Users\<user>\AppData\Local\Temp' \
 *     [--real-workspace 'D:\Dev\c-home'] [--cdp http://127.0.0.1:9333] \
 *     [--report /tmp/c1-ax-report.json]
 *   node scripts/verify-c1-ax.mjs --self-test
 *
 * Exit codes: 0 pass, 1 failure, 2 explicit coverage gap (CDP / shell identity /
 * AX premise unavailable). Exit 2 is never a pass.
 *
 * The shell page belongs to the user's running dev app: this script never calls
 * browser.close()/disconnect(), never restarts/kills any process, and restores
 * the workspace that was selected before the run.
 */
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

export const DEBUG_PORT = 9333
export const DEBUG_MARKER = 'dsh-desktop-webview-debug'
export const SHELL_VERSION_GLOBAL = '__DSH_SHELL_VERSION__'
export const DEBUG_MARKER_GLOBAL = '__DSH_WEBVIEW_DEBUG_MARKER__'
export const PLAYWRIGHT_CORE_PIN = '1.59.1'
export const FIXTURE_MARKER = '.kanban-c1-ax-fixture'
export const SEED_DONE_CARDS = 100
export const REGION_SELECTORS = {
  archived: '.kb-archived',
  archivedOnly: '.kb-archived:not(.kb-notice)',
  notice: '.kb-notice',
  editSaved: '.kb-edit-saved',
  editError: '.kb-edit-error',
}
export const EXPECTED_COUNTS = {
  '.kb-archived': 2,
  '.kb-notice': 1,
  '.kb-edit-saved': 1,
  '.kb-edit-error': 1,
}
export const COVERAGE_NOTES = [
  'CDP Accessibility exposes the AX tree, not what Narrator/NVDA actually announces; the real screen-reader pass stays manual.',
  'This script targets the Windows WebView2 dev shell; it never substitutes an external Chromium for the CDP identity gate.',
]

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// ---------------------------------------------------------------------------
// Pure evaluators (self-tested with positive AND negative controls).
// ---------------------------------------------------------------------------

/** Read one AX property value from a CDP Accessibility node. */
function axProperty(node, name) {
  return (node?.properties ?? []).find((property) => property.name === name)?.value?.value
}

/**
 * The shell identity gate. The same contract as dsh-desktop's
 * scripts/connect-dev-webview2.mjs (that repo is not a dependency of this one,
 * so the predicate is duplicated here deliberately): Edge/WebView2 reports
 * "Edg/", but so does external Edge, so the shell markers are required too.
 * @param {{browserVersion?: {product?: string, userAgent?: string}, markers?: {shellVersion?: string|null, debugMarker?: string|null}}} input
 */
export function evaluateShellIdentity({ browserVersion, markers } = {}) {
  const product = String(browserVersion?.product ?? '')
  const userAgent = String(browserVersion?.userAgent ?? '')
  const failures = []
  if (!/Edg\//i.test(product) && !/Edg\//i.test(userAgent)) {
    failures.push('Browser.getVersion is not WebView2/Edge (no "Edg/"): product=' + JSON.stringify(product))
  }
  const shellVersion = markers?.shellVersion
  if (typeof shellVersion !== 'string' || shellVersion.trim() === '') {
    failures.push('shell marker ' + SHELL_VERSION_GLOBAL + ' is missing — only the DSH shell injects it')
  }
  if (markers?.debugMarker !== DEBUG_MARKER) {
    failures.push('webview-debug marker mismatch: expected ' + JSON.stringify(DEBUG_MARKER) + ', got ' + JSON.stringify(markers?.debugMarker ?? null))
  }
  return { ok: failures.length === 0, failures, product, userAgent }
}

/** Exact DOM live-region counts expected while the edit form is open. */
export function evaluateRegionCounts(counts = {}, expected = EXPECTED_COUNTS) {
  const failures = []
  for (const [selector, want] of Object.entries(expected)) {
    const got = counts[selector]
    if (got !== want) failures.push(selector + ' count ' + String(got) + ' !== expected ' + String(want))
  }
  return { ok: failures.length === 0, failures }
}

/**
 * One region's structural AX contract, independent of whether it is empty.
 * @param {{backendNodeId?: number, root?: any}} node
 */
export function evaluateRegionNode(node = {}) {
  const failures = []
  if (node.backendNodeId === undefined || node.backendNodeId === null) failures.push('region has no backendDOMNodeId (DOM↔AX association lost)')
  const root = node.root
  if (root === undefined || root === null) return { ok: false, failures: [...failures, 'no AX node exists for the region (removed from the accessibility tree)'] }
  if (root.ignored !== false) failures.push('AX node is not exposed: ignored=' + String(root.ignored))
  if (root.role?.value !== 'status') failures.push('AX role ' + JSON.stringify(root.role?.value) + ' is not "status"')
  if (axProperty(root, 'live') !== 'polite') failures.push('aria-live is not polite in the AX tree (got ' + JSON.stringify(axProperty(root, 'live')) + ')')
  if (axProperty(root, 'atomic') !== true) failures.push('aria-atomic is not true in the AX tree (got ' + JSON.stringify(axProperty(root, 'atomic')) + ')')
  return { ok: failures.length === 0, failures }
}

/** An empty live region must have no non-empty StaticText descendant. */
export function evaluateEmptyRegion(node = {}) {
  const base = evaluateRegionNode(node)
  const texts = (node.staticTexts ?? []).map((text) => String(text?.name ?? '').trim()).filter((text) => text !== '')
  const failures = [...base.failures]
  if (texts.length > 0) failures.push('empty region already has StaticText content: ' + JSON.stringify(texts.slice(0, 3)))
  return { ok: failures.length === 0, failures, texts }
}

/** An announced region must expose the same text as a descendant StaticText. */
export function evaluateAnnouncedRegion(node = {}, expectedText = '') {
  const base = evaluateRegionNode(node)
  const normalized = String(expectedText ?? '').replace(/\s+/g, ' ').trim()
  const failures = [...base.failures]
  if (normalized === '') failures.push('the region text is empty; the announcement was not inserted')
  const texts = (node.staticTexts ?? []).map((text) => String(text?.name ?? '').replace(/\s+/g, ' ').trim()).filter((text) => text !== '')
  if (!texts.some((text) => normalized.includes(text))) {
    failures.push('no descendant StaticText matches the region text (staticTexts=' + JSON.stringify(texts.slice(0, 3)) + ')')
  }
  return { ok: failures.length === 0, failures, texts }
}

/**
 * The display:none negative control: the element must never surface as an
 * ignored=false AX node. It may be entirely absent (Chrome omits it from the
 * full tree) or present with ignored=true — both are the correct outcome.
 * @param {{partial?: any, fullMatches?: any[]}} input
 */
export function evaluateDisplayNoneNegative({ partial = [], fullMatches = [] } = {}) {
  const failures = []
  for (const node of partial) {
    if (node?.root !== undefined && node.root !== null && node.root.ignored === false) {
      failures.push('display:none region still has an ignored=false AX node')
    }
  }
  for (const node of fullMatches) {
    if (node?.ignored === false) failures.push('display:none region appears as ignored=false in the full AX tree')
  }
  return { ok: failures.length === 0, failures }
}

/** Recursively stable JSON (key order independent) for registry comparisons. */
export function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort()
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

/** WSL/Linux view of a Windows host path; native Windows keeps the path. */
export function toLocalPath(hostPath) {
  const value = String(hostPath ?? '')
  if (process.platform === 'win32') return value
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(value)
  if (match === null) return value
  return '/mnt/' + match[1].toLowerCase() + '/' + match[2].replace(/\\/g, '/')
}

/** Windows/DSH path with forward separators, for case-insensitive compares. */
function normalizeHostPath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** SHA-256 of a file, or null when it does not exist. */
function sha256File(path) {
  if (!existsSync(path)) return null
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

// ---------------------------------------------------------------------------
// Live-GUI helpers.
// ---------------------------------------------------------------------------

/** The board file path from the header sub line (locale-independent). */
function boardPathOf(header) {
  const match = /(?:看板文件|Board file):\s*(\S+)/.exec(String(header ?? ''))
  return match?.[1]
}

/** The workspace root that owns a board file (host separators kept). */
function cwdOf(boardFile) {
  return String(boardFile).replace(/[/\\][^/\\]+$/, '')
}

/** Open the board panel from the sidebar if it is not already on stage. */
async function openBoard(page) {
  const panel = page.locator('.kb-panel[data-testid="kanban-page"]').first()
  if (await panel.isVisible().catch(() => false)) return panel
  const entry = page.locator('button:has(.kb-panel-icon)').first()
  await entry.waitFor({ state: 'visible', timeout: 30000 })
  await entry.click()
  await panel.waitFor({ state: 'visible', timeout: 30000 })
  return panel
}

/** Click the header Refresh/刷新 button and let the board repaint. */
async function refreshBoard(page) {
  await page.locator('.kb-header button').filter({ hasText: /Refresh|刷新/ }).first().click()
  await page.waitForTimeout(800)
}

/** Select a workspace through the board's own picker. */
async function selectWorkspace(page, title) {
  await page.keyboard.press('Escape').catch(() => {})
  const picker = page.locator('.kb-workspace-picker').first()
  await picker.click()
  const item = page.locator('[role="menuitem"]').filter({ hasText: title }).first()
  await item.waitFor({ state: 'visible', timeout: 20000 })
  await item.click()
  await page.waitForTimeout(1000)
}

/** One Workspace Remote call from the authenticated page. */
async function callWorkspace(page, method, request) {
  const response = await page.evaluate(async ({ method, request }) => {
    const rpcId = crypto.randomUUID()
    const body = { type: 'client-request', rpcId, method, payload: { args: { request } } }
    const result = await fetch('/api/' + method, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const text = await result.text()
    let json
    try { json = JSON.parse(text) } catch { json = null }
    return { status: result.status, json, text: text.slice(0, 400) }
  }, { method, request })
  return response
}

/** POST one mutation to /kanban/api and enforce the fixture path. */
async function postKanban(page, cwd, body, fixtureCwd) {
  const response = await page.evaluate(async ({ cwd, body }) => {
    const result = await fetch('/kanban/api', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd, ...body }),
    })
    const text = await result.text()
    let json
    try { json = JSON.parse(text) } catch { json = { ok: false, error: text.slice(0, 300) } }
    return { status: result.status, json }
  }, { cwd, body })
  if (response.status !== 200 || response.json?.ok !== true) {
    throw new Error('POST /kanban/api ' + String(body.op) + ' failed: status=' + response.status + ' ' + JSON.stringify(response.json?.error ?? response.json).slice(0, 300))
  }
  const written = String(response.json.path ?? '')
  if (normalizeHostPath(written) !== normalizeHostPath(join(fixtureCwd, 'KANBAN.json'))) {
    throw new Error('refusing to continue: the board mutation wrote ' + JSON.stringify(written) + ', not the fixture board')
  }
  return response.json
}

/** Open one card's detail dialog from its board row. */
async function openCardDetail(page, cardId) {
  await page.locator('.kb-card[data-card-id="' + cardId + '"] .kb-card-hit').click()
  const dialog = page.locator('[role="dialog"].kb-detail-modal').first()
  await dialog.waitFor({ state: 'visible', timeout: 8000 })
  return dialog
}

/** Enter edit mode inside an open detail dialog. */
async function enterEdit(page, dialog) {
  await dialog.locator('.kb-detail-edit').click()
  await dialog.locator('.kb-edit-form').waitFor({ state: 'visible', timeout: 8000 })
  await page.waitForTimeout(250)
}

/** Close any open modal/edit confirmation before switching workspaces. */
async function closeDialogs(page) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const confirm = page.locator('.kb-edit-confirm')
    if (await confirm.isVisible().catch(() => false)) {
      await confirm.locator('button').last().click().catch(() => {})
      await page.waitForTimeout(200)
      continue
    }
    const modal = page.locator('[role="dialog"].kb-detail-modal, [role="dialog"].kb-archive-modal').first()
    if (await modal.isVisible().catch(() => false)) {
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(250)
      continue
    }
    return
  }
}

/** Version of the playwright-core package that actually resolves here. */
function resolvePlaywrightCoreVersion() {
  const require = createRequire(import.meta.url)
  let entry
  try { entry = require.resolve('playwright-core') } catch { return null }
  let directory = dirname(entry)
  for (let depth = 0; depth < 8; depth += 1) {
    const manifest = join(directory, 'package.json')
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, 'utf8'))
        if (parsed.name === 'playwright-core') return parsed.version ?? null
      } catch { /* keep walking */ }
    }
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return null
}

// ---------------------------------------------------------------------------
// CDP / AX probes.
// ---------------------------------------------------------------------------

/** Walk the AX child links (partial trees return every relative node). */
function axDescendants(nodes, root) {
  if (root === undefined || root === null) return []
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const out = []
  const walk = (node) => {
    for (const childId of node?.childIds ?? []) {
      const child = byId.get(childId)
      if (child === undefined) continue
      out.push(child)
      walk(child)
    }
  }
  walk(root)
  return out
}

/**
 * Map every element matching 'selector' to its AX node + descendant StaticText.
 * Runtime.evaluate objectIds are used (not DOM nodeIds) so a background
 * re-render between calls cannot invalidate the document root mid-snapshot.
 */
async function snapshotRegions(session, selector) {
  const group = 'c1ax-' + Math.random().toString(16).slice(2)
  const { result } = await session.send('Runtime.evaluate', {
    expression: 'Array.from(document.querySelectorAll(' + JSON.stringify(selector) + '))',
    objectGroup: group,
  })
  if (result.objectId === undefined) return []
  const { result: lengthResult } = await session.send('Runtime.callFunctionOn', {
    objectId: result.objectId,
    functionDeclaration: 'function(){return this.length}',
    returnByValue: true,
  })
  const count = Number(lengthResult.value ?? 0)
  const snapshots = []
  for (let index = 0; index < count; index += 1) {
    const { result: element } = await session.send('Runtime.callFunctionOn', {
      objectId: result.objectId,
      functionDeclaration: 'function(i){return this[i]}',
      arguments: [{ value: index }],
      objectGroup: group,
    })
    if (element.objectId === undefined) continue
    const { node } = await session.send('DOM.describeNode', { objectId: element.objectId })
    const tree = await session.send('Accessibility.getPartialAXTree', { objectId: element.objectId, fetchRelatives: true })
    const nodes = tree.nodes ?? []
    const root = nodes.find((candidate) => candidate.backendDOMNodeId === node.backendNodeId) ?? null
    const descendants = axDescendants(nodes, root)
    snapshots.push({
      selector,
      backendNodeId: node.backendNodeId,
      // The raw AX node keeps role/properties in the wire shape the evaluators
      // (and the protocol) use -- also the "raw AX JSON" evidence.
      root,
      staticTexts: descendants
        .filter((candidate) => candidate.role?.value === 'StaticText')
        .map((candidate) => ({ name: candidate.name?.value, ignored: candidate.ignored })),
      rawNodes: nodes,
    })
  }
  await session.send('Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => {})
  return snapshots
}

/** DOM counts for the four expected selectors. */
async function regionDomCounts(page) {
  return page.evaluate((selectors) => Object.fromEntries(selectors.map((selector) => [selector, document.querySelectorAll(selector).length])), Object.keys(EXPECTED_COUNTS))
}

/** Full-tree nodes for one backend id (the negative control needs these). */
async function fullTreeMatches(session, backendNodeId) {
  const { nodes } = await session.send('Accessibility.getFullAXTree')
  return (nodes ?? []).filter((node) => node.backendDOMNodeId === backendNodeId)
}

/**
 * Bounded polling for an announcement: wait for the element text, then for the
 * SAME backendDOMNodeId's partial tree to carry a matching StaticText.
 * @returns {Promise<{ok: boolean, text: string, snapshot: any, waitedMs: number}>}
 */
async function pollAnnouncement(session, page, selector, timeoutMs) {
  const started = Date.now()
  let text = ''
  let snapshot = null
  let lastFailures = ['no text appeared within ' + String(timeoutMs) + ' ms']
  while (Date.now() - started < timeoutMs) {
    text = String(await page.locator(selector).first().textContent().catch(() => '') ?? '').trim()
    if (text !== '') {
      const snapshots = await snapshotRegions(session, selector)
      if (snapshots.length === 1) {
        snapshot = snapshots[0]
        const evaluation = evaluateAnnouncedRegion(snapshot, text)
        if (evaluation.ok) return { ok: true, text, snapshot, waitedMs: Date.now() - started, failures: [] }
        lastFailures = evaluation.failures
      } else {
        lastFailures = ['expected exactly one ' + selector + ' node, found ' + String(snapshots.length)]
      }
    }
    await sleep(75)
  }
  return { ok: false, text, snapshot, waitedMs: Date.now() - started, failures: lastFailures }
}

// ---------------------------------------------------------------------------
// Real-workspace pre/post state.
// ---------------------------------------------------------------------------

/** Hash the real workspaces' KANBAN/archive files and the workspace registry. */
export function captureRealState(dshHomeHostPath) {
  const registryPath = join(toLocalPath(dshHomeHostPath), 'storages', 'workspace.json')
  if (!existsSync(registryPath)) throw new Error('workspace registry not found at ' + registryPath)
  const raw = readFileSync(registryPath)
  const registry = JSON.parse(raw.toString('utf8'))
  const workspaces = Object.entries(registry?.tables?.workspaces ?? {}).map(([id, value]) => ({
    id,
    path: String(value?.path ?? ''),
    title: String(value?.title ?? ''),
  }))
  const files = {}
  for (const workspace of workspaces) {
    const root = toLocalPath(workspace.path)
    for (const name of ['KANBAN.json', join('.agents', 'notes', 'archive.json')]) {
      const file = join(root, name)
      files[file] = sha256File(file)
    }
  }
  return {
    registryPath,
    registrySha256: createHash('sha256').update(raw).digest('hex'),
    registryCanonical: stableStringify(registry),
    workspaces,
    files,
  }
}

/** Compare the pre/post real state; returns failure strings. */
export function compareRealState(before, after) {
  const failures = []
  if (before.registryCanonical !== after.registryCanonical) failures.push('the DSH workspace registry changed structurally (fixture create/delete did not restore it)')
  for (const [file, hash] of Object.entries(before.files)) {
    if (!(file in after.files)) failures.push('a real workspace file disappeared: ' + file)
    else if (after.files[file] !== hash) failures.push('a real workspace file changed: ' + file)
  }
  for (const file of Object.keys(after.files)) {
    if (!(file in before.files)) failures.push('a new workspace file appeared: ' + file)
  }
  return failures
}

// ---------------------------------------------------------------------------
// Self-test: every evaluator is proven to fail on the defect it watches for.
// ---------------------------------------------------------------------------

const AX_STATUS = {
  properties: [
    { name: 'live', value: { value: 'polite' } },
    { name: 'atomic', value: { value: true } },
  ],
}

function selfTest() {
  const results = []
  const check = (name, fn) => {
    try { fn(); results.push({ name, ok: true }) } catch (error) { results.push({ name, ok: false, error: error instanceof Error ? error.message : String(error) }) }
  }
  const assert = (condition, message) => { if (!condition) throw new Error(message) }

  check('identity: Edg/ + dev markers pass', () => {
    const value = evaluateShellIdentity({ browserVersion: { product: 'Edg/151.0.4129.107' }, markers: { shellVersion: '0.29.9', debugMarker: DEBUG_MARKER } })
    assert(value.ok, value.failures.join('; '))
  })
  check('NEGATIVE identity: an external Chrome fails', () => {
    const value = evaluateShellIdentity({ browserVersion: { product: 'Chrome/151.0.0.0' }, markers: { shellVersion: '0.29.9', debugMarker: DEBUG_MARKER } })
    assert(!value.ok && value.failures.some((failure) => failure.includes('Edg/')), 'a Chrome endpoint passed the WebView2 gate')
  })
  check('NEGATIVE identity: a missing shell marker fails', () => {
    const value = evaluateShellIdentity({ browserVersion: { product: 'Edg/151.0.4129.107' }, markers: { shellVersion: '', debugMarker: DEBUG_MARKER } })
    assert(!value.ok && value.failures.some((failure) => failure.includes(SHELL_VERSION_GLOBAL)), 'a missing shell marker passed')
  })
  check('NEGATIVE identity: a non-debug shell fails', () => {
    const value = evaluateShellIdentity({ browserVersion: { product: 'Edg/151.0.4129.107' }, markers: { shellVersion: '0.29.9', debugMarker: 'other' } })
    assert(!value.ok && value.failures.some((failure) => failure.includes('marker mismatch')), 'a non-webview-debug shell passed')
  })

  check('counts: the expected four-region counts pass', () => {
    const value = evaluateRegionCounts({ '.kb-archived': 2, '.kb-notice': 1, '.kb-edit-saved': 1, '.kb-edit-error': 1 })
    assert(value.ok, value.failures.join('; '))
  })
  check('NEGATIVE counts: a missing region fails', () => {
    const value = evaluateRegionCounts({ '.kb-archived': 2, '.kb-notice': 1, '.kb-edit-saved': 0, '.kb-edit-error': 1 })
    assert(!value.ok && value.failures.some((failure) => failure.includes('.kb-edit-saved')), 'a missing region passed the count gate')
  })
  check('NEGATIVE counts: an extra region fails', () => {
    const value = evaluateRegionCounts({ '.kb-archived': 3, '.kb-notice': 1, '.kb-edit-saved': 1, '.kb-edit-error': 1 })
    assert(!value.ok, 'an extra region passed the count gate')
  })

  const emptyRegion = { backendNodeId: 13, root: { role: { value: 'status' }, ignored: false, ...AX_STATUS }, staticTexts: [] }
  check('region: an empty status node passes', () => {
    const value = evaluateEmptyRegion(emptyRegion)
    assert(value.ok, value.failures.join('; '))
  })
  check('NEGATIVE region: ignored=true fails', () => {
    const value = evaluateEmptyRegion({ ...emptyRegion, root: { ...emptyRegion.root, ignored: true } })
    assert(!value.ok && value.failures.some((failure) => failure.includes('ignored=true')), 'an ignored node passed')
  })
  check('NEGATIVE region: display:none removes the node (null root) and fails', () => {
    const value = evaluateEmptyRegion({ backendNodeId: 13, root: null, staticTexts: [] })
    assert(!value.ok && value.failures.some((failure) => failure.includes('no AX node')), 'a removed node passed')
  })
  check('NEGATIVE region: a wrong role fails', () => {
    const value = evaluateEmptyRegion({ ...emptyRegion, root: { ...emptyRegion.root, role: { value: 'button' } } })
    assert(!value.ok, 'a button passed as a status region')
  })
  check('NEGATIVE region: an empty region with text fails', () => {
    const value = evaluateEmptyRegion({ ...emptyRegion, staticTexts: [{ name: 'already here' }] })
    assert(!value.ok, 'a non-empty region passed the empty gate')
  })

  const announced = {
    backendNodeId: 13,
    root: { role: { value: 'status' }, ignored: false, ...AX_STATUS },
    staticTexts: [{ name: '已保存。', ignored: false }],
  }
  check('announcement: a matching StaticText descendant passes', () => {
    const value = evaluateAnnouncedRegion(announced, '已保存。')
    assert(value.ok, value.failures.join('; '))
  })
  check('NEGATIVE announcement: text without a StaticText descendant fails', () => {
    const value = evaluateAnnouncedRegion({ ...announced, staticTexts: [] }, '已保存。')
    assert(!value.ok && value.failures.some((failure) => failure.includes('StaticText')), 'a text update without a StaticText node passed')
  })
  check('NEGATIVE announcement: unrelated StaticText fails', () => {
    const value = evaluateAnnouncedRegion({ ...announced, staticTexts: [{ name: 'unrelated' }] }, '已保存。')
    assert(!value.ok, 'an unrelated StaticText passed')
  })

  check('display:none negative: absent / ignored=true passes', () => {
    assert(evaluateDisplayNoneNegative({ partial: [], fullMatches: [] }).ok, 'an absent node failed')
    assert(evaluateDisplayNoneNegative({ partial: [{ root: { ignored: true, role: { value: 'none' } } }], fullMatches: [{ ignored: true }] }).ok, 'an ignored node failed')
  })
  check('NEGATIVE display:none: an ignored=false node fails', () => {
    const value = evaluateDisplayNoneNegative({ partial: [{ root: { ignored: false } }], fullMatches: [{ ignored: false }] })
    assert(!value.ok, 'a display:none node surfaced as ignored=false')
  })

  check('registry compare: key order does not matter', () => {
    const a = { unit: { name: 'workspace', version: 2 }, tables: { workspaces: { a: { path: 'D:\\x', title: 'x' } } } }
    const b = { tables: { workspaces: { a: { title: 'x', path: 'D:\\x' } } }, unit: { version: 2, name: 'workspace' } }
    assert(stableStringify(a) === stableStringify(b), 'key order changed the canonical form')
  })
  check('NEGATIVE registry compare: a changed value fails', () => {
    const failures = compareRealState(
      { registryCanonical: '{"a":1}', files: { '/real/KANBAN.json': 'aaa' } },
      { registryCanonical: '{"a":2}', files: { '/real/KANBAN.json': 'aaa' } },
    )
    assert(failures.length > 0, 'a changed registry passed')
    const fileFailures = compareRealState(
      { registryCanonical: '{"a":1}', files: { '/real/KANBAN.json': 'aaa' } },
      { registryCanonical: '{"a":1}', files: { '/real/KANBAN.json': 'bbb' } },
    )
    assert(fileFailures.length > 0, 'a changed real KANBAN passed')
  })
  check('toLocalPath: C:\\drive paths map to /mnt/<drive> on Linux', () => {
    if (process.platform === 'win32') return
    assert(toLocalPath('C:\\Users\\x') === '/mnt/c/Users/x', toLocalPath('C:\\Users\\x'))
    assert(toLocalPath('/already/local') === '/already/local', 'a POSIX path was rewritten')
  })

  const failed = results.filter((entry) => !entry.ok)
  for (const entry of results) {
    if (!entry.ok) console.log('FAIL  ' + entry.name + ': ' + entry.error)
  }
  console.log((failed.length === 0 ? 'PASS' : 'FAILED') + ': verify-c1-ax self-test (' + (results.length - failed.length) + '/' + results.length + ')')
  return failed.length === 0 ? 0 : 1
}

// ---------------------------------------------------------------------------
// Live run.
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const opts = {
    cdp: 'http://127.0.0.1:' + String(DEBUG_PORT),
    dshHome: null,
    fixtureRoot: null,
    realWorkspace: null,
    report: join(tmpdir(), 'verify-c1-ax-report-' + String(Date.now()) + '.json'),
    readyTimeoutMs: 180000,
    selfTest: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--cdp') opts.cdp = argv[++index]
    else if (arg === '--dsh-home') opts.dshHome = argv[++index]
    else if (arg === '--fixture-root') opts.fixtureRoot = argv[++index]
    else if (arg === '--real-workspace') opts.realWorkspace = argv[++index]
    else if (arg === '--report') opts.report = argv[++index]
    else if (arg === '--ready-timeout-ms') opts.readyTimeoutMs = Number.parseInt(argv[++index], 10)
    else if (arg === '--self-test') opts.selfTest = true
    else if (arg === '--help' || arg === '-h') opts.help = true
    else throw new Error('unknown argument: ' + arg)
  }
  if (opts.selfTest || opts.help) return opts
  if (typeof opts.dshHome !== 'string' || opts.dshHome.trim() === '') throw new Error('--dsh-home is required (host path to the dev runtime dsh-home)')
  if (typeof opts.fixtureRoot !== 'string' || opts.fixtureRoot.trim() === '') throw new Error('--fixture-root is required (host path to a writable Windows temp directory)')
  if (!Number.isInteger(opts.readyTimeoutMs) || opts.readyTimeoutMs <= 0) throw new Error('--ready-timeout-ms must be a positive integer')
  return opts
}

/** Write whatever evidence exists; never let a report error mask the verdict. */
function writeReport(reportPath, report) {
  try {
    mkdirSync(dirname(reportPath), { recursive: true })
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
    const digest = createHash('sha256').update(readFileSync(reportPath)).digest('hex')
    console.log('report: ' + reportPath + ' sha256=' + digest)
  } catch (error) {
    console.error('FAIL: could not write the evidence report: ' + (error instanceof Error ? error.message : String(error)))
  }
}

/**
 * Run the live WebView2 acceptance. Returns 0/1/2 and never closes the shell.
 * @param {ReturnType<typeof parseArgs>} opts
 */
async function runLive(opts) {
  const report = {
    tool: 'verify-c1-ax',
    startedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform + '/' + process.arch,
    host: hostname(),
    cdp: opts.cdp,
    dshHome: opts.dshHome,
    fixtureRoot: opts.fixtureRoot,
    playwrightCoreVersion: null,
    shell: null,
    fixture: null,
    pre: null,
    post: null,
    phases: {},
    coverageGaps: [...COVERAGE_NOTES],
    failures: [],
    cleanup: null,
    verdict: 'FAIL',
  }
  const failures = report.failures
  const check = (phase, name, condition, detail) => {
    if (condition) {
      console.log('  ok  ' + name + (detail === undefined ? '' : ' (' + String(detail) + ')'))
    } else {
      failures.push({ phase, name, detail: detail === undefined ? null : String(detail) })
      console.log('  FAIL ' + name + (detail === undefined ? '' : ' (' + String(detail) + ')'))
    }
    return condition
  }

  let playwright
  try {
    playwright = await import('playwright-core')
    report.playwrightCoreVersion = resolvePlaywrightCoreVersion()
  } catch (error) {
    console.error('FAIL: playwright-core is not installed (' + (error instanceof Error ? error.message : String(error)) + '); run npm install (declared in devDependencies, pinned ' + PLAYWRIGHT_CORE_PIN + ').')
    report.failures.push({ phase: 'premise', name: 'playwright-core dependency', detail: String(error) })
    report.verdict = 'FAIL'
    writeReport(opts.report, report)
    return 1
  }
  if (report.playwrightCoreVersion !== PLAYWRIGHT_CORE_PIN) {
    console.log('note: playwright-core ' + String(report.playwrightCoreVersion) + ' resolved; package.json pins ' + PLAYWRIGHT_CORE_PIN + ' — recording the actual version.')
  }

  let browser
  try {
    browser = await playwright.chromium.connectOverCDP(opts.cdp, { timeout: 15000 })
  } catch (error) {
    console.log('COVERAGE GAP: cannot connect over CDP to ' + opts.cdp + ' (' + (error instanceof Error ? error.message : String(error)) + ')')
    console.log('COVERAGE GAP: no WebView2 AX evidence was produced; exit 2 is not a pass and Chromium is never a substitute.')
    report.failures.push({ phase: 'premise', name: 'WebView2 CDP endpoint', detail: String(error) })
    report.verdict = 'GAP'
    report.finishedAt = new Date().toISOString()
    writeReport(opts.report, report)
    return 2
  }

  const pages = browser.contexts().flatMap((context) => context.pages())
  const page = pages.find((candidate) => !candidate.url().startsWith('devtools://')) ?? pages[0] ?? null
  if (page === null) {
    report.failures.push({ phase: 'premise', name: 'page target', detail: 'the CDP endpoint exposes no page target' })
    report.verdict = 'GAP'
    writeReport(opts.report, report)
    return 2
  }
  page.setDefaultTimeout(20000)

  const browserVersion = await (async () => {
    const session = await browser.newBrowserCDPSession()
    try { return await session.send('Browser.getVersion') } finally { await session.detach().catch(() => {}) }
  })()
  const isEdge = String(browserVersion?.product ?? '').includes('Edg/') || String(browserVersion?.userAgent ?? '').includes('Edg/')
  if (!isEdge) {
    console.error('FAIL: this CDP endpoint is NOT WebView2/Edge (Browser.getVersion has no "Edg/"): product=' + JSON.stringify(browserVersion?.product))
    console.error('FAIL: an external Chrome must never pass the WebView2 identity gate; no AX evidence is accepted.')
    report.failures.push({ phase: 'premise', name: 'WebView2 identity (Edg/)', detail: String(browserVersion?.product) })
    report.verdict = 'FAIL'
    writeReport(opts.report, report)
    return 1
  }

  // Bounded wait for the shell page to expose its markers and the dsh web app.
  const markersDeadline = Date.now() + 15000
  let markers = { shellVersion: null, debugMarker: null }
  while (Date.now() < markersDeadline) {
    markers = await page.evaluate((names) => ({
      shellVersion: typeof window[names[0]] === 'string' ? window[names[0]] : null,
      debugMarker: typeof window[names[1]] === 'string' ? window[names[1]] : null,
    }), [SHELL_VERSION_GLOBAL, DEBUG_MARKER_GLOBAL]).catch(() => ({ shellVersion: null, debugMarker: null }))
    if (markers.shellVersion !== null && markers.debugMarker !== null) break
    await sleep(250)
  }
  const identity = evaluateShellIdentity({ browserVersion, markers })
  report.shell = { product: browserVersion?.product, userAgent: browserVersion?.userAgent, markers }
  if (!identity.ok) {
    console.log('COVERAGE GAP: the connected Edge/WebView2 is not the webview-debug dev shell: ' + identity.failures.join('; '))
    console.log('COVERAGE GAP: no WebView2 AX evidence was produced (exit 2).')
    report.failures.push({ phase: 'premise', name: 'dev shell identity', detail: identity.failures.join('; ') })
    report.verdict = 'GAP'
    report.finishedAt = new Date().toISOString()
    writeReport(opts.report, report)
    return 2
  }
  console.log('WebView2 identity: product=' + JSON.stringify(String(browserVersion?.product)) + ' markers=' + JSON.stringify(markers))

  // Wait for the dsh web app (not the launcher) inside the shell.
  const readyDeadline = Date.now() + opts.readyTimeoutMs
  let ready = false
  while (Date.now() < readyDeadline) {
    ready = await page.evaluate(() => typeof window.__DSH_BOOT__ !== 'undefined' && typeof document.querySelector('.kb-panel-icon, .kb-panel') !== 'undefined' && document.querySelector('.kb-panel-icon, .kb-panel') !== null).catch(() => false)
    if (ready) break
    await sleep(1000)
  }
  if (!ready) {
    console.log('COVERAGE GAP: the dev shell is connected but the dsh web app (kanban sidebar/panel) did not become ready within ' + String(opts.readyTimeoutMs) + ' ms.')
    console.log('COVERAGE GAP: no WebView2 AX evidence was produced (exit 2).')
    report.failures.push({ phase: 'premise', name: 'dsh web app readiness', detail: 'no __DSH_BOOT__ / kanban panel' })
    report.verdict = 'GAP'
    report.finishedAt = new Date().toISOString()
    writeReport(opts.report, report)
    return 2
  }
  report.pageUrl = page.url()

  // Pre-state of the real workspaces (before anything is created).
  try {
    report.pre = captureRealState(opts.dshHome)
  } catch (error) {
    report.failures.push({ phase: 'prestate', name: 'real workspace hash', detail: String(error) })
    report.verdict = 'FAIL'
    writeReport(opts.report, report)
    return 1
  }
  const realWorkspaces = report.pre.workspaces
  if (realWorkspaces.length === 0) {
    report.failures.push({ phase: 'prestate', name: 'real workspace present', detail: 'the registry has no workspace to hash/restore' })
    report.verdict = 'FAIL'
    writeReport(opts.report, report)
    return 1
  }
  const restoreWorkspace = opts.realWorkspace === null
    ? realWorkspaces[0]
    : realWorkspaces.find((workspace) => normalizeHostPath(workspace.path) === normalizeHostPath(opts.realWorkspace)) ?? null
  if (restoreWorkspace === null) {
    report.failures.push({ phase: 'prestate', name: 'real workspace selection', detail: JSON.stringify(opts.realWorkspace) + ' is not in the registry' })
    report.verdict = 'FAIL'
    writeReport(opts.report, report)
    return 1
  }
  report.pre.restoreWorkspace = restoreWorkspace

  const stamp = Date.now()
  const fixtureName = 'kanban-c1-ax-' + String(stamp)
  const fixtureHostDir = join(opts.fixtureRoot, fixtureName)
  const fixtureLocalDir = toLocalPath(fixtureHostDir)
  const fixtureBoardHost = fixtureHostDir + '\\KANBAN.json'
  const fixtureBoardLocal = join(fixtureLocalDir, 'KANBAN.json')
  const session = await page.context().newCDPSession(page)
  const state = { registered: null, modeBefore: null, injectedId: null, workspaceDeleted: false, directoryDeleted: false }

  const recordPhase = (name, value) => { report.phases[name] = value }

  try {
    // ---- Board + real workspace normalization ----
    await openBoard(page)
    const initialHeader = await page.locator('.kb-header-sub').first().innerText().catch(() => '')
    const initialBoard = boardPathOf(initialHeader)
    const initialPath = initialBoard === undefined ? null : cwdOf(initialBoard)
    const initialIsReal = initialPath !== null && realWorkspaces.some((workspace) => normalizeHostPath(workspace.path) === normalizeHostPath(initialPath))
    if (!initialIsReal) await selectWorkspace(page, restoreWorkspace.title)
    const baselineHeader = await page.locator('.kb-header-sub').first().innerText()
    const baselineBoard = boardPathOf(baselineHeader)
    check('setup', 'the board is on a real workspace before the fixture is created',
      baselineBoard !== undefined && realWorkspaces.some((workspace) => normalizeHostPath(workspace.path) === normalizeHostPath(cwdOf(baselineBoard))),
      baselineBoard)

    // ---- Fixture: local dir + public workspace/create ----
    mkdirSync(fixtureLocalDir, { recursive: true })
    check('fixture', 'the fixture directory is empty (no pre-existing board)', !existsSync(fixtureBoardLocal), fixtureLocalDir)
    writeFileSync(join(fixtureLocalDir, FIXTURE_MARKER), 'kanban C1 AX fixture\n')
    const created = await callWorkspace(page, 'workspace/create', { path: fixtureHostDir })
    if (created.status !== 200 || created.json?.result?.ok !== true) {
      throw new Error('workspace/create failed: status=' + String(created.status) + ' ' + created.text)
    }
    const workspace = created.json.result.value.workspace
    state.registered = workspace
    report.fixture = { hostPath: fixtureHostDir, localPath: fixtureLocalDir, workspaceId: workspace.workspaceId, title: workspace.title }
    check('fixture', 'vendor workspace/create registered the fixture', workspace.workspaceId.length > 0 && workspace.title.length > 0, workspace.title)
    await page.waitForTimeout(1200)
    await selectWorkspace(page, workspace.title)
    const header = await page.locator('.kb-header-sub').first().innerText()
    const boardFile = boardPathOf(header)
    if (boardFile === undefined) throw new Error('could not parse the board path from: ' + header)
    check('fixture', 'the board file is exactly <fixture>\\KANBAN.json', normalizeHostPath(boardFile) === normalizeHostPath(fixtureBoardHost), boardFile)
    if (normalizeHostPath(boardFile) !== normalizeHostPath(fixtureBoardHost)) throw new Error('SAFETY: the board did not resolve to the fixture; refusing to seed')
    const fixtureCwd = cwdOf(boardFile)
    for (const real of realWorkspaces) {
      if (normalizeHostPath(real.path) === normalizeHostPath(fixtureCwd)) throw new Error('SAFETY: the fixture resolved to a real workspace: ' + fixtureCwd)
    }
    report.fixture.boardFile = boardFile

    // ---- Empty regions (board page) ----
    const archivedEmptySnapshots = await snapshotRegions(session, REGION_SELECTORS.archivedOnly)
    const noticeEmptySnapshots = await snapshotRegions(session, REGION_SELECTORS.notice)
    const archivedAll = await snapshotRegions(session, REGION_SELECTORS.archived)
    const boardCounts = await regionDomCounts(page)
    recordPhase('emptyBoard', {
      domCounts: boardCounts,
      archivedOnly: archivedEmptySnapshots,
      notice: noticeEmptySnapshots,
      archivedAll: archivedAll,
    })
    check('empty', '.kb-archived has two mounted nodes before any text',
      boardCounts['.kb-archived'] === 2 && archivedAll.length === 2,
      JSON.stringify(boardCounts))
    check('empty', '.kb-notice has one mounted node', boardCounts['.kb-notice'] === 1 && noticeEmptySnapshots.length === 1)
    check('empty', 'the archive region and the notice region are distinct DOM nodes',
      archivedEmptySnapshots.length === 1 && noticeEmptySnapshots.length === 1 && archivedEmptySnapshots[0].backendNodeId !== noticeEmptySnapshots[0].backendNodeId)
    const emptyArchivedEval = evaluateEmptyRegion(archivedEmptySnapshots[0])
    check('empty', '.kb-archived is an ignored=false status live region while empty', emptyArchivedEval.ok, emptyArchivedEval.failures.join('; '))
    const emptyNoticeEval = evaluateEmptyRegion(noticeEmptySnapshots[0])
    check('empty', '.kb-notice is an ignored=false status live region while empty', emptyNoticeEval.ok, emptyNoticeEval.failures.join('; '))
    check('empty', 'the empty regions are in the full AX tree as ignored=false nodes',
      (await fullTreeMatches(session, archivedEmptySnapshots[0].backendNodeId)).some((node) => node.ignored === false)
      && (await fullTreeMatches(session, noticeEmptySnapshots[0].backendNodeId)).some((node) => node.ignored === false))

    // ---- Open a card detail + edit form: counts and empty edit regions ----
    const editAdded = await postKanban(page, fixtureCwd, {
      op: 'add', title: 'c1-edit-target', description: 'c1 fixture', tags: ['c1-ax', 'temp'],
    }, fixtureCwd)
    const editCardId = editAdded.cards?.find((card) => card.title === 'c1-edit-target')?.id
    check('edit', 'a fixture card was added through /kanban/api', typeof editCardId === 'string', editCardId)
    await refreshBoard(page)
    let dialog = await openCardDetail(page, editCardId)
    await enterEdit(page, dialog)
    const editCounts = await regionDomCounts(page)
    const editArchived = await snapshotRegions(session, REGION_SELECTORS.archivedOnly)
    const editNotice = await snapshotRegions(session, REGION_SELECTORS.notice)
    const editSaved = await snapshotRegions(session, REGION_SELECTORS.editSaved)
    const editError = await snapshotRegions(session, REGION_SELECTORS.editError)
    recordPhase('editEmpty', { domCounts: editCounts, archived: editArchived, notice: editNotice, editSaved, editError })
    const countEval = evaluateRegionCounts(editCounts)
    check('edit', 'the four expected live regions are mounted (archived 2 / notice 1 / saved 1 / error 1)', countEval.ok, countEval.failures.join('; '))
    check('edit', 'the archive region stayed the same DOM node across the edit open',
      editArchived.length === 1 && editArchived[0].backendNodeId === archivedEmptySnapshots[0].backendNodeId)
    for (const [label, snapshot] of [['.kb-edit-saved', editSaved[0]], ['.kb-edit-error', editError[0]]]) {
      const evaluation = evaluateEmptyRegion(snapshot)
      check('edit', label + ' is an ignored=false status live region while empty', evaluation.ok, evaluation.failures.join('; '))
    }

    // ---- Save: .kb-edit-saved announcement in the same node ----
    await dialog.locator('.kb-edit-title input').fill('c1-edit-saved')
    await dialog.locator('.kb-edit-save').click()
    const savedPoll = await pollAnnouncement(session, page, REGION_SELECTORS.editSaved, 5000)
    recordPhase('editSaved', savedPoll)
    check('save', 'a successful save announces through .kb-edit-saved', savedPoll.ok, savedPoll.failures.join('; '))
    check('save', 'the saved notice lands in the SAME backendDOMNodeId as the empty region',
      savedPoll.snapshot?.backendNodeId === editSaved[0]?.backendNodeId,
      String(savedPoll.snapshot?.backendNodeId) + ' vs ' + String(editSaved[0]?.backendNodeId))

    // ---- Error: read-only fixture board; .kb-edit-error in the same node ----
    await enterEdit(page, dialog)
    const errorEmptyBefore = await snapshotRegions(session, REGION_SELECTORS.editError)
    recordPhase('editErrorEmpty', errorEmptyBefore)
    await dialog.locator('.kb-edit-title input').fill('c1-edit-error')
    state.modeBefore = statSync(fixtureBoardLocal).mode & 0o777
    chmodSync(fixtureBoardLocal, 0o444)
    check('error', 'the fixture KANBAN.json was made read-only for the controlled failure', (statSync(fixtureBoardLocal).mode & 0o222) === 0, (state.modeBefore & 0o777).toString(8) + ' -> 444')
    await dialog.locator('.kb-edit-save').click()
    const errorPoll = await pollAnnouncement(session, page, REGION_SELECTORS.editError, 20000)
    recordPhase('editError', errorPoll)
    check('error', 'a failed save is announced through .kb-edit-error', errorPoll.ok, errorPoll.failures.join('; '))
    check('error', 'the error lands in the SAME backendDOMNodeId as the empty region',
      errorPoll.snapshot?.backendNodeId === errorEmptyBefore[0]?.backendNodeId,
      String(errorPoll.snapshot?.backendNodeId) + ' vs ' + String(errorEmptyBefore[0]?.backendNodeId))
    chmodSync(fixtureBoardLocal, state.modeBefore)
    check('error', 'the fixture KANBAN.json is writable again after the controlled failure', (statSync(fixtureBoardLocal).mode & 0o200) !== 0)
    state.modeBefore = null
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const discard = page.locator('.kb-edit-confirm')
    if (await discard.isVisible().catch(() => false)) {
      await discard.locator('button').last().click()
      await page.waitForTimeout(300)
    }

    // ---- Auto-archive: 100 done cards + a GUI completion (101st) ----
    const seeded = await page.evaluate(async ({ cwd, count }) => {
      const out = { ids: [], errors: [] }
      for (let index = 0; index < count; index += 1) {
        const title = 'c1-done-' + String(index)
        const result = await fetch('/kanban/api', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ cwd, op: 'add', title, status: 'done', tags: ['c1-ax', 'temp'] }),
        })
        const text = await result.text()
        let json
        try { json = JSON.parse(text) } catch { json = { ok: false } }
        if (result.status !== 200 || json.ok !== true) out.errors.push({ index, status: result.status })
        else out.ids.push(json.card?.id ?? null)
      }
      return out
    }, { cwd: fixtureCwd, count: SEED_DONE_CARDS })
    recordPhase('seedDone', { requested: SEED_DONE_CARDS, added: seeded.ids.length, errors: seeded.errors })
    check('archive', 'exactly 100 done cards were seeded through the fixture board', seeded.ids.length === SEED_DONE_CARDS && seeded.errors.length === 0)
    check('archive', 'the archive file does not exist at the cap (no premature archive)', !existsSync(join(fixtureLocalDir, '.agents', 'notes', 'archive.json')))
    const completion = await postKanban(page, fixtureCwd, { op: 'add', title: 'c1-completion-target', tags: ['c1-ax', 'temp'] }, fixtureCwd)
    const completionId = completion.cards?.find((card) => card.title === 'c1-completion-target')?.id
    await refreshBoard(page)
    const archivedBeforeCompletion = await snapshotRegions(session, REGION_SELECTORS.archivedOnly)
    check('archive', 'the archive region is still empty before the 101st done card',
      archivedBeforeCompletion.length === 1 && String(await page.locator(REGION_SELECTORS.archivedOnly).first().textContent() ?? '').trim() === '')
    check('archive', 'the archive region is still the SAME backendDOMNodeId as the empty capture',
      archivedBeforeCompletion[0]?.backendNodeId === archivedEmptySnapshots[0].backendNodeId)
    dialog = await openCardDetail(page, completionId)
    await enterEdit(page, dialog)
    await dialog.locator('.kb-edit-field-status select').selectOption('done')
    await dialog.locator('.kb-edit-save').click()
    const archivePoll = await pollAnnouncement(session, page, REGION_SELECTORS.archivedOnly, 10000)
    recordPhase('archiveNotice', archivePoll)
    check('archive', 'the auto-archive announces through .kb-archived', archivePoll.ok, archivePoll.failures.join('; '))
    check('archive', 'the archive notice lands in the SAME backendDOMNodeId as the empty region',
      archivePoll.snapshot?.backendNodeId === archivedEmptySnapshots[0].backendNodeId)
    const archiveFile = join(fixtureLocalDir, '.agents', 'notes', 'archive.json')
    let archivedCards = null
    try { archivedCards = JSON.parse(readFileSync(archiveFile, 'utf8')).archived } catch { archivedCards = null }
    check('archive', 'the 101st done card archived exactly one card to the fixture archive', Array.isArray(archivedCards) && archivedCards.length === 1, Array.isArray(archivedCards) ? String(archivedCards.length) : 'missing')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)

    // ---- Removal notice through the trash confirmation ----
    const removal = await postKanban(page, fixtureCwd, { op: 'add', title: 'c1-removal-target', tags: ['c1-ax', 'temp'] }, fixtureCwd)
    const removalId = removal.cards?.find((card) => card.title === 'c1-removal-target')?.id
    await refreshBoard(page)
    await page.locator('.kb-card[data-card-id="' + removalId + '"] .kb-trash-btn').click()
    const trashDialog = page.locator('[role="dialog"]').last()
    await trashDialog.waitFor({ state: 'visible', timeout: 8000 })
    const buttons = await trashDialog.locator('button').allTextContents()
    check('notice', 'the removal confirmation exposes a confirm action', buttons.some((text) => /删除|Delete/i.test(text)), JSON.stringify(buttons))
    await trashDialog.locator('button').last().click()
    const noticePoll = await pollAnnouncement(session, page, REGION_SELECTORS.notice, 6000)
    recordPhase('removalNotice', noticePoll)
    check('notice', 'a card removal announces through .kb-notice', noticePoll.ok, noticePoll.failures.join('; '))
    check('notice', 'the removal notice lands in the SAME backendDOMNodeId as the empty region',
      noticePoll.snapshot?.backendNodeId === noticeEmptySnapshots[0].backendNodeId)

    // ---- display:none negative control ----
    const injectedId = 'c1-ax-negative-' + String(Date.now())
    state.injectedId = injectedId
    await page.evaluate((id) => {
      const element = document.createElement('p')
      element.className = 'kb-archived'
      element.id = id
      element.setAttribute('role', 'status')
      element.setAttribute('aria-live', 'polite')
      element.setAttribute('aria-atomic', 'true')
      element.style.display = 'none'
      element.textContent = 'display-none negative control'
      document.querySelector('.kb-panel').appendChild(element)
    }, injectedId)
    await page.waitForTimeout(300)
    const negative = await snapshotRegions(session, '#' + injectedId)
    const negativeFull = negative.length === 0 ? [] : await fullTreeMatches(session, negative[0].backendNodeId)
    recordPhase('displayNoneNegative', { partial: negative, fullMatches: negativeFull })
    const negativeEval = evaluateDisplayNoneNegative({ partial: negative, fullMatches: negativeFull })
    check('negative', 'a display:none live region is not an ignored=false AX node', negativeEval.ok, negativeEval.failures.join('; '))
    await page.evaluate((id) => { document.getElementById(id)?.remove() }, injectedId)
    state.injectedId = null
    check('negative', 'the negative-control element was removed from the page', !(await page.evaluate((id) => document.getElementById(id) !== null, injectedId)))
  } catch (error) {
    failures.push({ phase: 'run', name: 'unexpected error', detail: error instanceof Error ? (error.stack ?? error.message) : String(error) })
    console.error('FAIL: ' + (error instanceof Error ? (error.stack ?? error.message) : String(error)))
  } finally {
    // ---- Cleanup: modes, injected nodes, real workspace, workspace, dir ----
    const cleanup = { modeRestored: false, injectedRemoved: false, realWorkspaceRestored: false, workspaceDeleted: false, directoryDeleted: false, failures: [] }
    try {
      if (state.modeBefore !== null) {
        chmodSync(fixtureBoardLocal, state.modeBefore)
        cleanup.modeRestored = true
      } else {
        cleanup.modeRestored = true
      }
    } catch (error) { cleanup.failures.push('restore the fixture file mode: ' + String(error)) }
    try {
      if (state.injectedId !== null) await page.evaluate((id) => { document.getElementById(id)?.remove() }, state.injectedId)
      cleanup.injectedRemoved = true
    } catch (error) { cleanup.failures.push('remove the negative-control element: ' + String(error)) }
    try {
      await closeDialogs(page)
      const picker = page.locator('.kb-workspace-picker').first()
      if (await picker.isVisible().catch(() => false)) {
        await selectWorkspace(page, restoreWorkspace.title)
        const restored = await page.locator('.kb-header-sub').first().innerText()
        const restoredBoard = boardPathOf(restored)
        cleanup.realWorkspaceRestored = restoredBoard !== undefined && normalizeHostPath(cwdOf(restoredBoard)) === normalizeHostPath(restoreWorkspace.path)
      }
      if (!cleanup.realWorkspaceRestored) cleanup.failures.push('could not restore the real workspace selection')
    } catch (error) { cleanup.failures.push('restore the real workspace: ' + String(error)) }
    try {
      if (state.registered !== null) {
        const deleted = await callWorkspace(page, 'workspace/delete', { workspaceId: state.registered.workspaceId })
        state.workspaceDeleted = deleted.status === 200 && deleted.json?.result?.ok === true && deleted.json?.result?.value?.deleted === true
      }
      cleanup.workspaceDeleted = state.registered === null || state.workspaceDeleted
      if (!cleanup.workspaceDeleted) cleanup.failures.push('workspace/delete did not confirm the fixture removal')
    } catch (error) { cleanup.failures.push('workspace/delete: ' + String(error)) }
    try {
      rmSync(fixtureLocalDir, { recursive: true, force: true })
      state.directoryDeleted = !existsSync(fixtureLocalDir)
      cleanup.directoryDeleted = state.directoryDeleted
      if (!cleanup.directoryDeleted) cleanup.failures.push('the fixture directory still exists')
    } catch (error) { cleanup.failures.push('remove the fixture directory: ' + String(error)) }
    // The registry may be written asynchronously; bounded wait for the delete.
    try {
      const deadline = Date.now() + 10000
      let after = null
      while (Date.now() < deadline) {
        after = captureRealState(opts.dshHome)
        const present = state.registered !== null && after.workspaces.some((workspace) => workspace.id === state.registered.workspaceId)
        if (!present) break
        await sleep(200)
      }
      report.post = after
      if (after !== null) {
        if (state.registered !== null && after.workspaces.some((workspace) => workspace.id === state.registered.workspaceId)) {
          cleanup.failures.push('the fixture workspace is still in the registry after cleanup')
        }
        const realStateFailures = compareRealState(report.pre, after)
        cleanup.failures.push(...realStateFailures)
        const presentAfter = state.registered !== null && after.workspaces.some((workspace) => workspace.id === state.registered.workspaceId)
        check('cleanup', 'the fixture workspace is unregistered', !presentAfter)
        check('cleanup', 'the real workspace registry is structurally unchanged', report.pre.registryCanonical === after.registryCanonical)
        check('cleanup', 'the real KANBAN.json / archive files are byte-identical',
          Object.entries(report.pre.files).every(([file, hash]) => after.files[file] === hash))
      }
    } catch (error) { cleanup.failures.push('post-state hash: ' + String(error)) }
    if (cleanup.failures.length > 0) failures.push({ phase: 'cleanup', name: 'cleanup failed', detail: cleanup.failures.join('; ') })
    report.cleanup = cleanup
    check('cleanup', 'the fixture directory was deleted', cleanup.directoryDeleted)
    check('cleanup', 'cleanup reported no failure', cleanup.failures.length === 0, cleanup.failures.join('; '))
    try { await session.detach().catch(() => {}) } catch {}
  }

  report.finishedAt = new Date().toISOString()
  report.verdict = failures.length === 0 ? 'PASS' : 'FAIL'
  console.log('')
  if (report.verdict === 'PASS') {
    console.log('PASS: verify-c1-ax — WebView2 CDP identity + four empty live regions ignored=false + DOM↔AX StaticText insertions + display:none negative + fixture cleanup')
  } else {
    console.log('FAIL: verify-c1-ax (' + String(failures.length) + ' failure(s))')
    for (const failure of failures) console.log('  - [' + failure.phase + '] ' + failure.name + (failure.detail ? ': ' + failure.detail : ''))
  }
  writeReport(opts.report, report)
  return report.verdict === 'PASS' ? 0 : 1
}

async function main(argv) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error))
    console.error('Usage: node scripts/verify-c1-ax.mjs --dsh-home <host path> --fixture-root <host path> [--real-workspace <host path>] [--cdp <url>] [--report <file>] [--self-test]')
    return 1
  }
  if (opts.help) {
    console.log('Usage: node scripts/verify-c1-ax.mjs --dsh-home <host path> --fixture-root <host path> [--real-workspace <host path>] [--cdp <url>] [--report <file>]')
    console.log('       node scripts/verify-c1-ax.mjs --self-test')
    return 0
  }
  if (opts.selfTest) return selfTest()
  return runLive(opts)
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const code = await main(process.argv.slice(2))
  process.exit(code)
}
