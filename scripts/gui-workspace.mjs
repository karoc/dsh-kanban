/**
 * GUI helpers for DSH's public Workspace Remote API.
 *
 * The archive acceptance test must run destructive fixture edits in an
 * isolated workspace. DSH already exposes `workspace/create` and
 * `workspace/delete` as public Remote methods; a page that passed the launch-
 * token handshake can call them with the same envelope the client uses
 * (`POST /api/workspace/<method>`). This keeps the test independent of the
 * native directory picker and requires NO DSH source change.
 */

/**
 * Convert a WSL mount path to the Windows path the GUI host understands.
 * `/mnt/c/Users/...` becomes `C:\\Users\\...`; other paths are returned
 * unchanged (a Linux dsh web host can use its own /tmp path directly).
 * @param {string} path
 * @returns {string}
 */
export function hostPathFor(path) {
  const match = /^\/mnt\/([a-zA-Z])\/(.*)$/.exec(path)
  if (match === null) return path
  return match[1].toUpperCase() + ':\\' + match[2].replace(/\//g, '\\')
}

/**
 * Call one generated Workspace Remote method from the authenticated page.
 * @param {import('playwright').Page} page
 * @param {string} method
 * @param {unknown} request
 * @returns {Promise<any>}
 */
async function callWorkspaceRemote(page, method, request) {
  const response = await page.evaluate(async ({ method, request }) => {
    const rpcId = crypto.randomUUID()
    const body = {
      type: 'client-request',
      rpcId,
      method,
      payload: { args: { request } },
    }
    const result = await fetch('/api/' + method, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const text = await result.text()
    let json
    try { json = JSON.parse(text) } catch { json = { result: { ok: false, error: { message: text.slice(0, 300) } } } }
    return { status: result.status, json }
  }, { method, request })
  const value = response.json?.result?.value
  if (response.status !== 200 || response.json?.result?.ok !== true) {
    const error = response.json?.result?.error
    throw new Error('workspace/' + method.split('/')[1] + ' failed: ' + JSON.stringify(error ?? response))
  }
  return value
}

/**
 * Register one host directory as a Workspace (idempotent by path).
 * @param {import('playwright').Page} page
 * @param {string} hostPath
 * @returns {Promise<{ workspaceId: string, path: string, title: string }>}
 */
export async function createWorkspace(page, hostPath) {
  const value = await callWorkspaceRemote(page, 'workspace/create', { path: hostPath })
  return value.workspace
}

/**
 * Delete one Workspace registration created by this test.
 * @param {import('playwright').Page} page
 * @param {string} workspaceId
 * @returns {Promise<void>}
 */
export async function deleteWorkspace(page, workspaceId) {
  await callWorkspaceRemote(page, 'workspace/delete', { workspaceId })
}

/**
 * Wait for a workspace picker item whose visible title matches `title`.
 * @param {import('playwright').Page} page
 * @param {string} title
 * @returns {Promise<void>}
 */
export async function pickWorkspace(page, title) {
  const picker = page.locator('.kb-workspace-picker').first()
  await picker.click()
  const item = page.locator('[role="menuitem"]').filter({ hasText: title }).first()
  await item.waitFor({ state: 'visible', timeout: 15000 })
  await item.click()
  await page.waitForTimeout(1000)
}

/**
 * Whether the board file reported by the host is exactly the KANBAN.json at
 * the root of `fixtureRoot`. Host paths use Windows separators when the GUI is
 * a Windows process, so separators are normalized and the comparison is
 * case-insensitive (Windows paths are); the exact file (not merely a path
 * inside the directory) is required so a sibling with a shared prefix cannot
 * pass (`…-self-abc-evil` vs `…-self-abc`).
 * @param {string} boardFile
 * @param {string} fixtureRoot
 * @returns {boolean}
 */
export function boardMatchesFixture(boardFile, fixtureRoot) {
  const normalize = (value) => String(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return normalize(boardFile) === normalize(fixtureRoot) + '/kanban.json'
}

/**
 * Refuse to run a destructive GUI fixture test against a board outside its
 * fixture workspace. The edit acceptance test seeds, edits and deletes cards
 * through the real GUI; if the workspace picker resolved the user's real
 * workspace instead, that test would write their KANBAN.json. This throws
 * instead of trusting the picker result.
 * @param {string} boardFile - the board path parsed from the page header.
 * @param {string} fixtureRoot - the fixture workspace root the test created.
 * @returns {void}
 */
export function assertFixtureBoard(boardFile, fixtureRoot) {
  if (!boardMatchesFixture(boardFile, fixtureRoot)) {
    throw new Error('refusing to edit a board outside the fixture workspace: board=' + String(boardFile) + ' fixture=' + String(fixtureRoot))
  }
}
