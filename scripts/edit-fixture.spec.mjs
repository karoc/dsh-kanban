/**
 * Guards for the edit-acceptance fixture isolation (0.2.17).
 *
 * `verify-edit-ui.mjs` seeds, edits and deletes cards through the live GUI. It
 * must do that in a throwaway workspace registered through the public
 * workspace/create API — never in the workspace the GUI happened to have open
 * (that would write the user's real KANBAN.json). Both properties are
 * machine-checked here, and scripts/test-negative-controls.mjs proves this
 * spec turns red when the fixture guard or its wiring is removed.
 *
 * Run: node --test scripts/edit-fixture.spec.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertFixtureBoard, boardMatchesFixture } from './gui-workspace.mjs'

function verifierSource() {
  return readFileSync(new URL('./verify-edit-ui.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
}

test('the edit verifier accepts only the fixture KANBAN.json', () => {
  assert.equal(boardMatchesFixture('/tmp/kanban-edit-self-abc/KANBAN.json', '/tmp/kanban-edit-self-abc'), true)
  assert.equal(
    boardMatchesFixture(
      'C:\\Users\\me\\AppData\\Local\\Temp\\kanban-edit-self-abc\\KANBAN.json',
      'C:\\Users\\me\\AppData\\Local\\Temp\\kanban-edit-self-abc',
    ),
    true,
  )
  assert.equal(boardMatchesFixture('/tmp/kanban-edit-self-abc/KANBAN.json', '/tmp/kanban-edit-self-abc/'), true)
  // A real workspace, a different file, and a shared-prefix sibling never pass.
  assert.equal(boardMatchesFixture('/home/karoc/dsh-kanban/KANBAN.json', '/tmp/kanban-edit-self-abc'), false)
  assert.equal(boardMatchesFixture('/tmp/kanban-edit-self-abc-evil/KANBAN.json', '/tmp/kanban-edit-self-abc'), false)
  assert.equal(boardMatchesFixture('/tmp/kanban-edit-self-abc/other.json', '/tmp/kanban-edit-self-abc'), false)
  assert.equal(boardMatchesFixture(undefined, '/tmp/kanban-edit-self-abc'), false)
})

test('the edit verifier refuses a board outside its fixture workspace', () => {
  assert.throws(
    () => assertFixtureBoard('/home/karoc/dsh-kanban/KANBAN.json', '/tmp/kanban-edit-self-abc'),
    /refusing to edit a board outside the fixture workspace/,
  )
  assert.doesNotThrow(() => assertFixtureBoard('/tmp/kanban-edit-self-abc/KANBAN.json', '/tmp/kanban-edit-self-abc'))
})

test('the edit verifier runs in a workspace it created, not the real one', () => {
  const source = verifierSource()
  for (const needle of [
    "import {",
    "assertFixtureBoard",
    "createWorkspace",
    "deleteWorkspace",
    "hostPathFor",
    "pickWorkspace",
    "} from './gui-workspace.mjs'",
    'await createWorkspace(page, hostFixture)',
    'await deleteWorkspace(page, workspace.workspaceId)',
    'await pickWorkspace(page, fixtureTitle)',
    'assertFixtureBoard(boardFile, hostFixture)',
    "mkdtempSync(join(tmpdir(), 'kanban-edit-self-'))",
    'DSH_EDIT_TEST_CWD',
    'rmSync(fixture',
  ]) {
    assert.ok(source.includes(needle), 'verify-edit-ui.mjs lost its fixture isolation: ' + needle)
  }
  // The guard must run before the first write through the board API (and before
  // the temporary card is seeded); a guard after the write protects nothing.
  const guardAt = source.indexOf('assertFixtureBoard(boardFile, hostFixture)')
  const cwdAt = source.indexOf('cwd = cwdOf(boardFile)')
  const firstWriteAt = source.indexOf("op: 'add'")
  assert.ok(guardAt >= 0 && cwdAt > guardAt, 'the fixture guard must run before the first card write')
  assert.ok(firstWriteAt > guardAt, 'the fixture guard must run before the first card write')
})
