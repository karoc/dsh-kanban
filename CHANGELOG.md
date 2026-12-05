# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Tests

- **C1 live-region acceptance in the real WebView2 shell.**
  `scripts/verify-c1-ax.mjs` (pinned `playwright-core` devDependency) connects
  over CDP to a dev shell built with `webview-debug`, asserts the endpoint is
  the shell (Edg/ + the shell markers, never an external Chrome), and maps the
  four mounted-but-empty polite live regions to their AX nodes by
  `backendDOMNodeId`: `ignored=false`, `role=status`, `aria-live=polite`,
  `aria-atomic=true`, no StaticText while empty. It then triggers every
  announcement through the real UI (auto-archive past 100 done cards, card
  removal, save, forced read-only save failure) and requires the SAME
  `backendDOMNodeId` to gain a descendant StaticText. A `display:none` negative
  control must stay out of the non-ignored AX set. The fixture workspace is
  created through the public `workspace/create` API on a host-visible temp
  path, and the real `KANBAN.json`/archive plus the DSH workspace registry are
  hashed before/after; cleanup failure, a missing CDP endpoint or a missing
  shell marker exits non-zero (2 = explicit coverage gap, never a pass).

## [0.2.18] - 2026-12-05

### Fixed

- **A writer that lost a cross-host lock aborts instead of overwriting a newer
  commit — a best-effort fence, not an atomic CAS.**
  Cross-host takeover can only judge staleness by mtime (120 s without a
  heartbeat), so a writer suspended during its read-modify-write (VM pause,
  `SIGSTOP`, event-loop stall, forward clock jump) could wake up after a
  second writer legitimately took the lock and rename its stale snapshot over
  the newer document — a lost update. Every board and archive commit now
  re-reads the lock token immediately before its rename (after the temp file
  is complete) and the stale writer aborts with a retryable
  `BoardLockStolenError`, leaving no temp file behind. The re-read→rename gap
  is **not** closed: `KANBAN.json.lock` is an advisory file lock, so a takeover
  that lands between the recheck and the rename still wins. The documented
  guarantee is therefore “no known lost-update window after the recheck”, not
  “never overwritten”. Same-host pid liveness and the 10 s bounded wait are
  unchanged. `board-core.spec` proves both two-writer races deterministically
  with a test-only paused copy (M13: board commit and archive edit), and
  `scripts/test-negative-controls.mjs` removes the shared fence and the
  archive-edit fence separately to prove those assertions turn red.
  `docs/guarantees.md` records G39 and G41.
- **Mounted polite live regions stay in the accessibility tree while empty.**
  The auto-archive notice, removal notice, save notice and inline edit-error
  region used `:empty { display: none }`, which removes the node from the
  accessibility tree; the first text insertion was then a hidden→visible
  subtree insert, which some screen readers skip. They are now clipped to a
  1px visually-hidden placeholder instead (never `display:none`), so the first
  announcement lands in an existing region. `check-a11y` and `archive-ui.spec`
  pin the CSS contract; the negative-control harness restores `display:none`
  to prove the gate turns red. `docs/guarantees.md` records G40.
## [0.2.17] - 2026-12-03

### Fixed

- **An empty archive is announced once, not twice.** The archive dialog now
  routes paging, the empty archive, and an empty filter result through ONE
  mounted polite live region; the visible empty/no-match hints keep their
  distinct copy but are no longer separate live regions. A screen reader no
  longer hears "showing 0" and "no archived cards" as two announcements for
  the same moment. `archive-ui.spec` pins the uniqueness and
  `scripts/test-negative-controls.mjs` restores the second region to prove the
  assertion turns red.
- **A status change no longer closes the open card detail.** The live-board
  detail dialog is now owned by the board page (state `{ id, editing }`,
  resolved by id from the current cards) and rendered once outside the column
  subtrees. Editing a card's status moves the card to another column but keeps
  the dialog — and any in-place edit state — mounted; after the save, focus
  returns to Edit. The 15s poll pause, failed-save draft retention, and
  aria-live announcements are unchanged. `card-edit.spec` pins the page
  ownership, and the negative-control harness reverts it to prove the pin goes
  red.

### Changed

- **The GUI edit acceptance runs in a throwaway fixture workspace.**
  `scripts/verify-edit-ui.mjs` registers a temp workspace through DSH's public
  `workspace/create` API, switches the board to it through the normal picker,
  and refuses to seed anything unless the board file the host reports is that
  fixture's `KANBAN.json` (`assertFixtureBoard`). It deletes the Workspace and
  the directory in `finally`, even on failure, and never touches the real
  `KANBAN.json`; a missing `.kanban-edit-ui-fixture` marker makes the
  `DSH_EDIT_TEST_CWD` override refuse before a browser launches. The shared GUI
  helper now detects the DSH 0.2.x anonymous login document (HTTP 401 at `/`)
  and performs the launch-token handshake, which the old
  "authentication required" text check missed.
- **The negative-control harness grows to 15 scenarios**: the page-owned detail
  (reverted → static status pin red), the duplicate empty-archive announcement
  (restored → uniqueness pin red), the silent-poll pause (removed → poll pin
  red), and the edit verifier's fixture guard (removed → isolation pin red).
  `scripts/edit-fixture.spec.mjs` adds three pins for the fixture guard, and
  `docs/guarantees.md` records G36–G38.

## [0.2.16] - 2026-12-02

### Added

- **Cards can be edited in place from the detail dialog.** Edit/Save/Cancel
  updates title, description, what/why/rejected, status and tags through the
  existing `POST /kanban/api {op:'update'}` route. Tags are trimmed and
  deduped client-side; an empty title is flagged inline and rejected by the
  host; save failures keep the draft and announce the error; save/cancel
  restore focus to Edit. The 15s poll is paused while editing so a refresh
  cannot replace the draft, and a workspace switch drops the old dialog and
  any in-flight save response.
- **The Web board now has an archive repair surface.** An Archive button
  opens a 20-card page of `.agents/notes/archive.json`, ordered by
  `updatedAt`, with search and exact tag filtering; archived cards can be
  edited in place through `POST /kanban/archive`. Status/id/createdAt are
  immutable, a broken archive shows a fail-loud `role=alert` instead of a
  partial list, and no UI path restores, deletes, or re-archives a card.
- **Archived cards can be read and edited without touching the live board.**
  `.agents/notes/archive.json` now has `readArchive()` / `updateArchivedCard()`
  in `src/board-core.ts` plus two host routes: `GET /kanban/archive?cwd=`
  returns `{ ok, path, archived, count }` (an empty view when the file is
  missing), and `POST /kanban/archive` with `{ cwd, op: 'update', id, ... }`
  edits **one** archived card's title, description, summary, rationale,
  rejected and tags. `status`, `id` and `createdAt` are immutable and
  `updatedAt` is bumped; every other archived card keeps its content (the
  same timestamp-string normalization the live board already applies is the
  only representation change). The edit takes the SAME `KANBAN.json.lock` as
  the live board, commits
  with a temp-file + rename, never calls `archiveExcessDone`, and never deletes
  or moves a card. A missing archive reads as empty; invalid JSON or an
  unrecognized shape fails loud and is never overwritten. The routes reuse the
  existing trust fence, `application/json` requirement, existing-absolute-`cwd`
  check and 256 KiB body limit (401/403/405/413/415 are pinned in
  `scripts/routes.spec.mjs`). The model-facing tool schemas are unchanged; this
  is the host/Web repair surface only.

### Changed

- **The board page is now keyboard/screen-reader aware.** Loading, errors,
  no-match, archive, removal and save results use `role=status`/`role=alert`
  live regions; status and tag pills expose `aria-pressed`; card action names
  include the card title; the delete-confirm close button is "Close", not a
  second "Cancel"; status/spec controls are labeled without mixing source
  text into the name. The upstream `Modal`/`Menu` focus trap, Escape and
  return-focus behavior is reused, not reimplemented; the Agent Note
  disclosure only sets `aria-controls` while its panel is mounted.

## [0.2.15] - 2026-11-29

### Fixed

- **One card with string timestamps no longer rejects the whole board.** A hand-edited or
  migrated `KANBAN.json` whose `createdAt`/`updatedAt` are ISO strings used to fail the shape
  guard for the entire document (read, mutation, and archive paths alike). `readBoard` and
  `readBoardSync` now normalize parseable timestamp strings to epoch milliseconds before the
  strict shape check, and the archive reader does the same for `archive.json`. Writes remain
  numeric; every other malformed field still fails closed.

## [0.2.14] - 2026-11-17

This is the first version published since **0.2.10**: the 0.2.11–0.2.13 entries
below ship in this release too.

### Changed

- **The Web board page is usable at 108 cards.** The 2026-11-01 audit measured
  the real board at 151 screens with no search, a done column that buried the
  recent work, and one card whose description alone measured ~755 px. Now:
  - the **done column is ordered by `updatedAt`** (then `createdAt`, then id):
    recent completions are first instead of being buried under cards created
    last (the ten most recently finished cards had the ten oldest creation
    dates; one sat at #99 of 100 rows);
  - a **search box** matches every rendered field (title, description,
    what/why/rejected, tags, id), ANDing whitespace-separated terms;
  - **status pills** narrow the board to one full-width column and a card's
    **tag pills** filter by that tag (they were decorative — 630 of them);
  - the **done column pages 20 cards at a time** with a "Load more" step, while
    the column badge keeps counting every match; any filter lifts the window so
    a search hit is never hidden behind the button;
  - the card **description is clamped to two lines** with an ellipsis (full text
    stays in the detail dialog).
- The ordering/search/filter/paging rules moved into `src/client/board-view.ts`
  (pure, no React/DSH imports) so `scripts/board-view.spec.mjs` can assert them
  against a 108-card fixture: it is now part of `npm test` and the CI unit
  matrix on Linux and Windows. Two negative controls (ordering reverted to
  `createdAt`, clamp removed) prove those gates can fail, `docs/guarantees.md`
  gained G22–G25, and both READMEs document the new controls.

### Fixed

- **The Web board page works on DSH 0.2.x again.** Every `/kanban/*` request
  answered **400 with an empty body** on dsh 0.2.2-rc.3, so the page showed
  "Unexpected end of JSON input" with zero cards and the sidebar badge never
  updated. Upstream removed `Connection.requestRejection` — the trust fence this
  plugin called on every handler under the 0.1.x model — and moved the decision
  into `webServer` itself (routes default to `auth: 'required'`, and the admitted
  Peer arrives as the handler's third argument). The fence now detects the host
  generation: ≤0.1.x keeps `Connection.requestRejection`, 0.2.x relies on the
  host's own admission and **fails closed (401) when neither a fence nor a Peer
  is present**. `scripts/routes.spec.mjs` pins all three shapes (0.2.x 200,
  fail-closed 401, 0.1.x 403) and a negative control restores the unguarded call
  to prove the test goes red with `connection.requestRejection is not a function`.

## [0.2.13] - 2026-11-01

### Changed

- `board_list detail: true` truncates each body field at 1,200 characters instead
  of 400: real done summaries average ~700 chars and often put the commit/PR
  coordinates past the old cut, so the "read the hand-off without asking" promise
  lost its evidence.
- The session-start snapshot now caps at **25** open cards with a `+N more` line
  (100 synthetic open cards used to inject ~6.6k tokens on every request).
- `note_add` accepts any class from the workspace's effective spec (the tool
  schema no longer pins the six defaults; runtime validation still rejects
  classes the workspace disables).
- `board_remove` states that removal is permanent (not archived) and that
  finished work belongs in `done`; README's data-safety paragraph now lists the
  transient `KANBAN.json.lock` / `*.tmp` files and the removal semantics.
- `verify-tools` now asserts that `board_list` renders exact ids and defaults to
  open cards (only `board_add` was covered before).

### Fixed

- **`verify-spec` no longer fails for eight hours a day, and can now fail at
  all.** It derived the expected note file name from `toISOString()` (UTC) while
  `note-files.ts` documents the date as the author's **local** calendar day, so
  between 00:00 and 08:00 at UTC+8 it looked for yesterday's file and threw
  `ENOENT` — `npm test`, and therefore `npm publish`, was red every night. Both
  of its spec findings were also printed without setting an exit code, so a
  plugin that ignored the workspace's note spec would have passed. They now fail
  the process, and `node scripts/verify-spec.mjs --self-test` (wired into
  `npm test`) seeds a template that omits `## Problem` and requires the
  assertions to go red.

## [0.2.12] - 2026-11-01

### Fixed

- **The id contract is real again.** `board_list` / `board_add` / `board_update` /
  `board_remove`, the `/kanban` command and the session-start snapshot now render
  each card's **exact id**. 0.2.11 rendered title + tags only, so the documented
  "board_list, then update by id" flow was unimplementable: real sessions had
  **10.2% failed `board_update` calls** with fabricated ids and 153 shell reads of
  `KANBAN.json` as a workaround. `board_list` now defaults to open cards
  (todo + in_progress), takes `status` / `tag` / `includeDone` / `order` / `limit`,
  and `detail: true` adds the card bodies (truncated per field); counters and the
  archive count/path always describe the whole board. `board_add` no longer tells
  the model to read the board first (it needs no prior state).
- **`/kanban done` surfaces completeness debt**: closing a card that lacks
  summary/rationale/rejected now prints exactly which fields are missing instead
  of silently producing the incomplete done card the discipline forbids.
- **`/kanban/*` routes are fenced by the host trust check.** Every handler calls
  Connection's `requestRejection` (untrusted → 401/403) before any filesystem
  work, POST bodies must be `application/json` (415), the `cwd` must be an
  absolute *existing* directory (a route can no longer create arbitrary trees),
  and the registrations run under `ctx.effect`. Previously `/` required auth but
  `/kanban/*` was open to any local page/process (DNS-rebinding read included)
  and accepted an arbitrary `cwd` for read **and write**.
- **The write lock has ownership now.** Lock files carry a random token, pid and
  host; release only removes the file this acquisition created, a same-host lock
  is taken over only after its recorded pid is gone (a suspended/GC-paused live
  holder is never stolen), takeover renames the candidate aside and verifies the
  token before deleting it, and the wait/failure path is bounded (a persistent
  stat failure can no longer spin forever). Crash recovery is immediate instead
  of "first retry fails for 10 s". Same-ms temp-file names got a UUID suffix
  (concurrent writes could collide on one tmp path).
- **Notes cannot be silently clobbered.** `note_add` refuses an existing path
  unless `supersede: true` is passed for the same decision; non-ASCII topics keep
  readable letters + an 8-char hash suffix and use the local calendar day (21/108
  real notes had been filed a day early); `note_list` reads the workspace's
  effective classes (custom classes were invisible) and filters by class.
- **The archive is validated before it is rewritten.** An unrecognized
  `.agents/notes/archive.json` shape fails loud with its path instead of being
  dropped; cards are de-duplicated by id so an archive-first crash cannot append
  the same card twice.
- **Jump-to-source-session** uses `uiWorkspace.openSession` — `ISessions.open`
  never existed, so the button threw and left the user on the current chat.
- Stale `dsh.client.inject` edges removed (7 packages the bundle never requires);
  `check-client-wiring` now gates built-require ↔ inject parity, and the shipped
  tarball includes `lib/client.js.map`.

### Changed

- `verify:all` requires every recorded step to pass, a clean tree, and
  start == end HEAD; `--check-fresh` no longer blesses a failed or dirty run.
  `prepublishOnly` runs the full test suite before the release gate + build, and
  CONTRIBUTING lists `npm test` in the publish checklist.
- Corrections to 0.2.11's notes: its write-render cost was measured at ~6–7k
  tokens (not ~2.3k) on the 108-card board; its cross-session lock claim is now
  actually covered (only in-process concurrency and a failed-release case were
  tested before).

### Tests

- `board-core.spec`: 26 cases incl. 8 concurrent adds, dead-writer lock takeover,
  foreign-lock release, unrecognized-archive refusal, and id-bearing render lines.
- `note-files.spec`: ASCII/non-ASCII/punctuation topic names never collide.
- `verify-tools`: render carries the persisted id, note overwrite refusal, and a
  route-fence case (untrusted 403 before any filesystem work).
- `docs/guarantees.md`: G14–G21 pin the new lock/archive/render/note guarantees.

## [0.2.11] - 2026-11-01

### Changed

- **Write operations return only the touched card.** `board_add` / `board_update` /
  `board_remove` used to render the whole board on every write; on a mature
  108-card board that cost ≈2.3k tokens per operation. Their output is now the
  changed card (or the removed id) plus board counters. `board_list` remains the
  full read path and gained `status` / `tag` / `limit` filters — its counters
  still describe the whole board, never the filtered subset.
- **Concurrent writers can no longer lose updates.** Every mutation now runs
  under the advisory `KANBAN.json.lock` (created with `O_EXCL`): the
  read → mutate → atomic-rename window is serialized across sessions and agents,
  with a 5 s bounded wait that fails loudly instead of overwriting, and a 15 s
  stale-lock takeover for crashed writers. The existing atomic tmp+rename write
  is unchanged.
- **Shared-board ownership rules in the guidance and skill.** Claim a card by
  moving it to `in_progress` before starting; check `sourceSessionId` before
  touching a card another session is working on; split rather than race. Done
  summaries should cite verifiable coordinates (commit/PR id, command output,
  artifact path) when they exist.

### Tests

- `board-core.spec.mjs`: 8 concurrent `board_add` calls all persist (lock beats
  lost-update), and a failed mutation releases the lock.
- `verify-tools.mjs` / `verify-spec.mjs` / `verify-context.mjs`: still execute the
  board tools end-to-end through the shared tool-exec compatibility layer.

## [0.2.10] - 2026-09-25

### Changed

- **The dsh floor is now declared as a peer dependency, not only documented.**
  `package.json` declares an optional peer on
  `@deepseek-ai/dsh-client-ui-slots: ">=0.1.7-rc.1"`. The gate that reads it ships from **DSH 0.1.7-rc.1** on — it compares every
  `@deepseek-ai/dsh*` peer against the running runtime and refuses a plugin the
  runtime fails, printing the `dsh plugin allow-version` remedy. Runtimes older than that gate
  evaluate **no** peers and refuse nothing: on 0.1.2–0.1.6 the client half cannot
  render (the `*Regular` icon names it imports arrived in 0.1.7-alpha.1), so
  **0.2.8 remains the release for 0.1.2–0.1.6** — the 0.1.7 alphas already have
  those icons and work. Verified live: the board (host half) is loaded on
  dsh 0.1.7-rc.2, which evaluated this range at startup. It is marked
  `peerDependenciesMeta.optional` because the host supplies that package at
  runtime — npm therefore installs nothing extra. The prerelease rule the range encodes (measured with the semver DSH actually
  resolves: 7.8.5, the copy `@deepseek-ai/dsh-app-boot` links to): `>=0.1.7` and
  `^0.1.7` do **not** match a `0.1.7-rc.N` runtime, hence the explicit `-rc.1`
  floor. semver 7.7.4 answers `true` for the caret form — spelling the
  prerelease out is what keeps the range unambiguous.

### Tests

- **`npm run verify:all` — every gate this repo owns, one command, bound to
  the commit.** It runs the three new scripts' syntax, the type check + board
  specs, the eight pre-existing gates (card discipline, tokens, client wiring,
  tools, spec, context, skill sync, skill runtime), the guarantee gate, the
  negative controls and the release gate, writing `{ts, commit, node, steps[]}`
  to the gitignored `lib/verify-report.json`. `npm run verify:fresh` FAILS when
  HEAD no longer matches the recorded commit — a green claim is only as good as
  the commit it was measured on.
- **Negative controls, now part of `npm test`** (`npm run test:controls`).
  `scripts/test-negative-controls.mjs` clones the committed tree per scenario,
  injects ONE defect and asserts the responsible gate fails with the documented
  message: dirty tree, removed CHANGELOG entry, deleted release tag, removed
  build artifact, and a guarantee row whose pinning test title is gone — plus a
  positive control (an unmutated clone must pass). 5/5 mutations caught.
- **Guarantee gate, now part of `npm test`.** `docs/guarantees.md` lists the
  promises this plugin must not break — done cards are **archived, never
  deleted**; a structurally broken or invalid `KANBAN.json` **fails loud**
  instead of being silently repaired; unknown ids/statuses are rejected; the
  workspace path must be absolute — and names the test title that pins each one;
  `scripts/check-guarantees.mjs` fails the suite when a title disappears
  (13 rows today). Verified by negative control: a row pointing at a
  non-existent title makes the gate FAIL.
- **Type-checked against DSH 0.1.7-rc.2** (2026-09-25): `tsc --noEmit` is green
  for both halves with the rc.2 type surface, and a seam-by-seam diff of
  rc.1→rc.2 shows every slot, client service and imported symbol the board uses
  is unchanged or purely additive. The board was **not** restarted onto rc.2 for a browser GUI pass at the time of
  writing; since then the host half has been running on dsh 0.1.7-rc.2 (the
  string "no GUI pass" refers to the browser half only).

## [0.2.9] - 2026-09-23

Verified against **DSH 0.1.7-alpha.1** (the runtime this machine now runs; the previous check was 0.1.6-alpha.2). One visual-language adaptation; no behavior change.

### Fixed

- **DSH 0.1.7 renamed every icon this plugin used (visual-language unification, upstream commit 4937343a5e).** The size-suffixed names — `IconChevronDownOutline14`, `IconChevronLeftOutline14`, `IconQueueOutline14`, `IconChecklistOutline14`, `IconCloseOutline16`, `IconGoalOutline16`, `IconListPenOutline16`, `IconPlusOutline16`, `IconRefreshOutline16`, `IconThinkOutline16`, `IconTrashOutline16`, `IconWarningOutline16`, `IconInspectOutline12` (13 names across `BoardPage.tsx` + `KanbanSurface.tsx`) — no longer exist in `dsh-client-ui-primitives`; each resolved to `undefined`, so the board entry crashed on render (`React error #130`, `slot entry crashed in 'sidebar.panellist'`) and the panel never appeared. All imports now use the `*Regular` (1 px) stroke variants — the weight the built-in settings pages use — and every rendered size is unchanged (the new artworks keep the old defaults: chevrons/queue/checklist 14 px, close/goal/list-pen/plus/refresh/think/trash/warning 16 px, inspect 12 px).

### Notes

- Re-checked the two upstream facts `src/client/workspace-pick.ts` encodes against 0.1.7: `retainedBy.mainView` is still the shell's current-session predicate and `recentWorkspaceId` is still absent from `WorkspaceSnapshot` — no change needed. `pnpm check:tokens` against the 0.1.7 theme stylesheet stays green.
- **Support floor**: the client half now requires **DSH ≥ 0.1.7** (the `*Regular` icon variants exist from 0.1.7 on); 0.2.8 remains the release for 0.1.2–0.1.6, whose dual-era session reads ship unchanged in this version and still degrade gracefully if an older shell runs the host half.
- Verified live on DSH 0.1.7-alpha.1 (2026-09-23, isolated DSH_HOME + Playwright): `accept-gui.mjs` ✅ ACCEPTED (9/9 — sidebar entry, opaque panel, three columns, add / move / delete card), browser console clean (the previous `slot entry crashed in 'sidebar.panellist'` #130 is gone).
- **README figure**: the board figure predates the icon refresh (the three-column content is the same; the icons are now 1 px stroke). Refresh in a later pass against a live dsh web: `DSH_GUI_URL='http://127.0.0.1:3080/?token=…' node scripts/capture-board-page.mjs`.

## [0.2.8] - 2026-09-21

Verified against **DSH 0.1.6-alpha.2** (the runtime this machine now runs; the previous check was 0.1.3-alpha.1). The audit of that gap produced three behavior fixes, two new delivery/verification mechanisms, and one UX migration.

### Changed

- **The board is now a DSH global panel** (`sidebar.panellist` glyph + keyed `main` occupant, the seam DSH 0.1.6 introduced for exactly this kind of page — the built-in Plugins page uses it). The sidebar shows 「思磨力看板」 in the global-panels section with the open-item count badge on the glyph, and selecting it renders the three-column board in the centre column; the header's exit button is now 「返回会话」/“Back to conversation” (`ctx.layout.selectPanel(null)`) instead of an overlay close. Gone with the overlay: the fixed full-screen container, its `z-index`, and the module-level open/close observable (`src/client/board-state.ts`).
- **The kanban-use skill is served by the shell's skill registry** (`ctx.skills.register`, host half) instead of only being copied into `~/.agents/skills`. The skill version now IS the plugin version: no stale copy can shadow it (runtime entries outrank user-level ones), and a packed skill whose frontmatter DSH cannot parse can no longer go stale on disk. The copy installer stays as the fallback for shells without the skill service.
- **Prompt-snapshot text is literal by construction.** The runtime-context snapshot is interpolated by the shell, and an unresolvable `{{name}}` throws — so a card titled `修复 {{TOKEN}} 渲染` broke the snapshot for EVERY request while it was open. Card titles are now escaped (`literalPromptText`) and the static guidance section declares `interpolate: false`.

### Fixed

- **Board default workspace / sidebar badge lost the current session on DSH 0.1.6-alpha.2**: upstream removed `current` (and `currentAddress`) from the client `SessionListState`, and both consumers read it — silently degrading to the most-recent-workspace fallback. The current session is now derived the way the shell itself derives it (`retainedBy.mainView > 0`, the predicate ui-workspace's tree, ui-session's main binding and Settings use), with the pre-0.1.6 `current` field still honored so 0.1.2–0.1.5 keep working (`currentSessionId`, 5 new unit tests).
- **Three design tokens resolved to nothing, and two were used with the wrong semantics** (all pre-existing, found by the new token gate): `--dsw-alias-bg-module` and `--dsw-alias-bg-input` have never existed in DSH — the affected surfaces (spec warning, archived notice, detail text blocks, text inputs) were transparent; error and spec-warning text used `--dsw-alias-interactive-bg-hover-danger` (a 5%-alpha hover FILL) as a TEXT color, i.e. unreadable in the light theme. Now: warn panels use the shell's warn vocabulary (`state-warn-tertiary` fill + `state-warn-label` text), errors use `state-error-primary`, inputs use `bg-layer-1`, panels use `bg-module-platform`, and the badge uses `label-primary-foreground`.
- **`--dsw-font-mono` was never a DSH token** either: the mono surfaces now use the real stack (`--dsw-font-markdown-code-font-family` → `--ds-font-family-code`).

### Added

- **`scripts/check-tokens.mjs`** — design-token drift gate: every `var(--dsw-alias-*)` in `src/` must be defined by the installed DSH theme stylesheet, with a `--self-test` negative control proving the detector fails on an unknown token (a clean checkout without DSH prints an explicit SKIP line instead of a silent pass). Wired into `pnpm test`.
- **`scripts/check-client-wiring.mjs`** — pins the panel wiring statically (one `PANEL_ID` shared by the `main` key and the panellist `id`, no return of `shell.overlay`, both slot names present in the built bundle, `.kb-panel` styled and rendered), because `tsc` cannot prove two registrations agree on one id.
- **`scripts/verify-skill-runtime.mjs`** — loads the BUILT bundle against a real `@deepseek-ai/dsh-skill` registry: the shipped SKILL.md parses with the plugin's minimal frontmatter reader, the registration wins over a same-named user-level candidate, and the fallback declines cleanly when no skill service exists. Wired into `pnpm test`.

### Changed (Agent Note spec sync)

- **The Agent Note "non-trivial" rule moved upstream and is now re-stated**: DSH replaced the root `AGENTS.md` sentence ("Non-trivial changes MUST include an Agent Note…") with a scope rule in `.agents/notes/README.md` → *When to write one* (AGENTS.md keeps a one-line pointer): a note is for **lasting decision rationale that code, tests, and existing documentation do not explain**; mechanical or local edits — **including local UI presentation and interaction changes** — are exempt; updating the note that already owns the decision satisfies the rule (no duplicates); an existing note is never edited into a *different* decision (supersede + cross-link). `src/note-spec.ts` (`NOTE_SPEC_VERSION` 1 → 2), the `note_add` / system-prompt guidance, the Web "Agent Note spec" source hints, and `scripts/check-note-spec.mjs` (new anchor: the notes README plus the AGENTS.md pointer) all follow. The spec gate now also proves it can fail: deleting an anchor from the definition reddens it. `skills/kanban-use/SKILL.md` carries the same scope test (`skill-version` 2 → 3, so the copy fallback resyncs on older shells; the runtime path serves the new body with the plugin version).

### Notes

- Live-GUI scripts (`accept-gui.mjs`, `verify-ux.mjs`, `verify-completeness-ui.mjs`, `verify-badge-workspace.mjs`, `verify-injection-real-3080.mjs`) match the new surface (`button:has(.kb-panel-icon)`, `.kb-panel[data-testid="kanban-page"]`, `.kb-panel-badge`).
- **Three live-GUI script defects fixed while verifying** (all in the "pass the launch URL as `DSH_GUI_URL`" path the README documents): `verify-ux.mjs` built its API base by appending `/kanban/api` to the FULL URL, so a token-carrying `DSH_GUI_URL` produced an invalid request and an empty body (`Unexpected end of JSON input`) — it now uses `new URL(BASE).origin`; `verify-badge-workspace.mjs` hardcoded the two workspaces' live open-card counts (they go stale every time a board changes) — it now reads them from each `KANBAN.json` and fails loudly when the two counts are equal (the switch would not be observable); `verify-injection-real-3080.mjs` hardcoded an expected card title AND posted its probe into the first existing session row (usually the user's own conversation) — it now derives the expected titles from the board on disk and sends the probe from a newly created session.
- **The README figure is referenced by absolute URL** (`raw.githubusercontent.com/.../main/docs/screenshots/board-page.png`): `docs/` is not in the npm `files` list, so the relative path rendered as a broken image on the package page. (Including the 285 kB PNG in the tarball was rejected — it would quadruple the 68 kB package for one figure.)
- `scripts/capture-board-page.mjs` refreshes the README figure from the live GUI. It captures the board PANEL element, never the window: the sidebar shows the user's session list and this README is public.
- Upgrading needs nothing from the user beyond a browser refresh: the client half is re-served from `lib/client.js` (the profile links this checkout).

### Verification (live, DSH 0.1.6-alpha.2, 2026-09-21)

- `pnpm accept`: sidebar global-panel row visible → board renders in the centre column (opaque) → row marked `aria-current=page` → three columns → add / move / delete card. ✅
- `verify-ux.mjs`: 13/13 (two-line clamp, detail dialog full content, focus trap, scroll position survives a silent refresh, poll actually advanced). ✅
- `verify-completeness-ui.mjs`: title-only card shows the missing-field hint on the panel. ✅
- `verify-badge-workspace.mjs`: badge follows the switched workspace (5 → 2 → 5), i.e. the `currentSessionId` fix works against the live session state. ✅
- `verify-injection-real-3080.mjs` (real model, no tools allowed): the model reproduced **2/2** open card titles from the session-start snapshot. ✅

## [0.2.7] - 2026-09-20

### Fixed

- **kanban-use 技能曾对 DSH 完全不可见（静默丢弃）**：`skills/kanban-use/SKILL.md` 的 `description` frontmatter 值含 ASCII `": "`（冒号+空格）却未加引号，YAML 在 compact mapping 里把它读成嵌套 mapping。DSH 的 skill provider 对这类文件只写一条服务端 warn 就丢弃，于是该技能既不在模型可用的技能目录里、用户界面上也没有任何提示。现改为双引号 YAML 标量（内部引号转义为 `\"`），文本逐字保留。

### Changed

- **`skill-version` 由 1 升到 2**。上面的 frontmatter 修复属于技能**内容变更**，而 `src/skill-sync.ts` 只在包内指纹**更新**时才覆盖已安装的本地副本。不升指纹的话，任何已经装过 v1 技能的机器都会保留那份坏副本（"同版本但内容不同"被策略判为用户编辑而刻意保留），修复只能到达全新安装——即"修了但等于没修"。

## [0.2.6] - 2026-09-08

### Added

- **`recentWorkspaceId` derivation with unit tests**: new `src/client/workspace-pick.ts` (pure function) plus `scripts/workspace-pick.spec.mjs` (8 cases, part of `pnpm test`) derive the most-recently-active workspace from the workspaces + sessions feeds, mirroring DSH's official ui-workspace `recentWorkspace` semantics — the workspace whose attached sessions have the latest `updatedAt`, falling back to the workspace's own `createdAt` when it has no session.

### Fixed

- **Board default workspace / sidebar badge no longer silently pin to the first workspace**: DSH removed the `recentWorkspaceId` field from the `WorkspaceSnapshot`, and the client still read it — with no current-session cwd available, the board page's default workspace and the badge's fallback degraded to the first registered workspace. Both consumers now use the new derivation (the current session's cwd remains the primary source).
- **Live-GUI verification scripts adapt to DSH 0.1.3-alpha.1**: the composer input changed from `<textarea>` to a contenteditable div; the seven live-GUI scripts now match `textarea, [contenteditable="true"]` so the same scripts run against both 0.1.2 and 0.1.3. `verify-injection-real-3080.mjs` additionally reads `DSH_GUI_URL` (token handshake like the other scripts) and opens a session in the target workspace before sending the probe; the badge / injection scripts' fixture card titles were refreshed to the machine's live boards.

## [0.2.5] - 2026-09-06

### Changed

- **Brand standardized to Smoothly Kanban (思磨力看板)**: the plugin's user-visible name is now **Smoothly Kanban** in English and **思磨力看板** in Chinese (brand: Smoothly / 思磨力), replacing the former "DSH Smoothly Kanban (DSH SK)" everywhere — board page title, sidebar entry (`「思磨力看板」` / "Smoothly Kanban"), bilingual README headings and intro, package description, and the system-prompt guidance's reference to the Web page. The technical identifiers are unchanged: npm package `dsh-kanban`, plugin runtime id `dsh-kanban`, bundle/route prefixes (`/kanban/api`), tool names, and `KANBAN.json` — the rebrand is user-facing only.

### Fixed

- **post-publish-check polls `dist-tags.latest` instead of snapshotting it**:
  npm writes the version document first and flips the `latest` dist-tag a
  moment later (registry eventual consistency), so the old one-shot read right
  after upload could catch the previous tag and trip a false alarm — the
  real 0.2.4 incident printed `latest is 0.2.3, expected 0.2.4` and exited 1
  while the publish was perfectly fine. The tag is now polled with the same
  cadence as version visibility (up to 14 × 3s), reporting only when it still
  has not caught up; a deliberate `--tag` publish is called out as the expected
  exception. Normal publishes take zero extra time (first probe matches).

## [0.2.4] - 2026-09-01

### Added

- **Brand name**: DSH Smoothly Kanban (DSH SK) — used in the README, board page title, and changelog.

## [0.2.3] - 2026-08-31

### Fixed

- **DSH 0.1.2-alpha.2 compatibility** (adapting to upstream breaking changes):
  `@deepseek-ai/dsh-client-runtime` and `@deepseek-ai/dsh-client-web-react`
  were removed from DSH — the client-half context type now comes from
  `@deepseek-ai/cordis` (`Context`), the `ctx.slots` type augmentation is
  pulled from `@deepseek-ai/dsh-client-ui-renderer/client`, and the
  `dsh.client.inject` manifest plus the tsdown `CLIENT_EXTERNALS` list drop the
  dead packages. The card-detail `Modal` no longer passes `closeLabel` with
  `headless` (the primitives' discriminated union rejects that combination;
  the headless render path never used it). Runtime platform-module surface is
  unchanged — react / react/jsx-runtime / `dsh-client-ui-primitives`
  client-side, `dsh-tools` host-side. Verified 9/9 GUI acceptance +
  4/4 completeness checks on the live alpha.2 GUI.

### Changed

- **GUI verification scripts authenticate through the new browser-auth gate**:
  since DSH 0.1.2-alpha.2 the Web GUI's index answers `401` without a
  browser-session cookie, which broke every Playwright script's plain
  `page.goto`. A shared `scripts/gui-auth.mjs` now performs the `/?token=`
  handshake automatically (token from `DSH_WEB_TOKEN`, or embedded in
  `DSH_GUI_URL`), and all nine live-GUI scripts use it — instances where auth
  is disabled keep working untouched. `accept-gui`'s delete step also finishes
  the confirmation dialog (the trash button opens one since 0.2.0; the script
  never confirmed it, so that assertion always failed).

## [0.2.2] - 2026-08-29

### Fixed

- **Windows: board writes survive the poll-vs-write rename race**
  ([PR #1](https://github.com/karoc/dsh-kanban/pull/1) by
  [@zenggaofeng001](https://github.com/zenggaofeng001)): the Web board page
  polls `KANBAN.json` every 15s; on Windows a rename-over that lands while the
  target is momentarily held open by a read handle fails with `EPERM`
  (`MoveFileExW(REPLACE_EXISTING)`) and used to surface as a hard write failure
  on `board_add` / `board_update` / archival. Both write paths (KANBAN.json and
  the archive) now commit through `renameWithRetry` — retries only on `EPERM`
  with bounded backoff (5 attempts, ~250 ms) before giving up; POSIX behavior
  unchanged. Verified on Linux and a real Windows host.

## [0.2.1] - 2026-08-24

### Changed

- **kanban-use skill installs itself**: the skill and its installer now ship
  inside the npm tarball (`skills/kanban-use/SKILL.md`,
  `scripts/install-skill.mjs`), and the host half self-heals
  `~/.agents/skills/kanban-use/SKILL.md` on every `dsh web` start — missing →
  copies the shipped file; identical → no-op; differs → keeps the local copy
  (user may have edited it) with a one-line hint. `dsh plugin add/update
  dsh-kanban` + the required restart is all it takes now; the manual
  `install:skill` commands remain for repo checkouts / forced syncs. The
  self-heal runs as a module top-level side effect (a call inside `apply()`
  alone was tree-shaken out of the bundle by rolldown — the documented §5
  trap, this time on the node half).
- **Skill upgrades now sync automatically (version fingerprint)**: the raw
  "content differs → keep local" rule confused a plugin upgrade (stale
  package content from the previous install) with a deliberate user edit, so
  skill updates never propagated. The skill's frontmatter now carries a
  numeric `skill-version` (bumped on content changes): same or higher version
  with different content = a user edit (kept, warned); older/absent version =
  stale package content (synced over). Users who customize the skill keep
  their edits safe by bumping the fingerprint themselves.
- **Delivery-manifest integrity at the gates**: `release-check` now verifies
  every `package.json` `files` entry exists in the tree (7b), and
  `check-card-discipline` asserts the skill and its installer are registered
  in `files` — an asset outside the manifest never ships to npm users, so
  this class of gap (e.g. the skill missing from the tarball pre-0.2.1) is
  now caught at development/release time instead of by users.

## [0.2.0] - 2026-08-23

### Changed

- **Silent auto-refresh (no more scroll loss)**: the board page's 15s poll now
  diffs by a content signature — when nothing changed it never touches the card
  state or the list DOM, so an open board no longer resets your reading/scroll
  position every poll. Cards are memoized, so an unchanged poll re-renders only
  the header's "auto-refreshed at HH:mm:ss" liveness line (new, second-resolution
  `formatTimeWithSeconds`); a failed background poll keeps the current view
  instead of flashing an error and wiping the board. The manual refresh button
  and workspace switch still use the blocking loading path.
- **Two-line clamped card fields**: each of the three what/why/rejected fields
  on a card preview now clamps to at most two lines with an ellipsis
  (`-webkit-line-clamp: 2`), keeping cards compact and scannable.
- **Card-completeness discipline (the three what/why/rejected fields are now
  part of the contract, not a bonus)**:
  - system-prompt guidance rewritten: creation = title + `rationale` (为什么)
    expected on every card, `rejected` (放弃了什么) when a decision ruled out
    an alternative, `summary` (做了什么) filled at completion; closing a card
    requires all three fields — a done card must be self-explanatory for the
    next session;
  - the shared predicate `missingCardFields` (board-core.ts) applies ONE rule
    everywhere: every card needs rationale; a done card needs summary +
    rationale + rejected;
  - model-visible feedback loop: board tool outputs and the `/kanban` command
    flag incomplete cards (`⚠️缺:…` per card plus a summary line), and the
    session-start snapshot marks open cards missing rationale (`(缺:…)`) so a
    resuming session can fill them;
  - the Web board page shows a warning line (`缺字段：…`) under any card
    missing fields, so incompleteness is visible to humans too;
  - `board_add` / `board_update` tool descriptions now state the rule instead
    of "optional" framing.

### Added

- **Card detail dialog**: the card's title + description + the three
  what/why/rejected fields form a clickable/keyboard-reachable region (with a
  subtle inspect affordance) that opens a headless `Modal` (`CardDetail`):
  full, newline-preserving content in labeled sections with icons, a status
  badge + tag pills, the source-session jump button, and created/updated
  timestamps — a formatted, reading-friendly view of the whole card.
- **The kanban-use skill, maintained in this repository**: `skills/kanban-use/SKILL.md`
  is the deep manual for the card-completeness discipline (field semantics,
  good/bad card examples, create → advance → close flow, close checklist,
  templates). The system-prompt guidance points the model at it; `pnpm install:skill`
  (`scripts/install-skill.mjs`) symlinks/copies it into `~/.agents/skills/kanban-use`
  so sessions can load it on demand. The new dev gate `pnpm check:cards`
  (`scripts/check-card-discipline.mjs`, part of `pnpm test`) asserts the skill's
  field semantics and tool names stay consistent with the plugin schema;
  `scripts/audit-cards.mjs <workspace> [--fail]` audits any workspace's
  `KANBAN.json` for incomplete cards under the same rule.

### Fixed

- **Sidebar badge now follows workspace switches**: the 「看板」 open-count
  badge resolved its workspace from the workspaces feed's `recentWorkspaceId`
  — which DSH projects as "the workspace with the most recently updated
  session", not the workspace the user is currently viewing — so after
  switching workspace the badge kept showing the previous workspace's count
  while the board page itself followed the current session. The badge now
  resolves from the current session's cwd first (the same rule the board page
  uses), falling back to the recent workspace, and subscribes to the session
  list (the feed that actually changes on a switch) in addition to the
  workspace list, so it re-resolves immediately.

## [0.1.2] - 2026-08-19

### Added

- **note_add DSH-depth guidance**: tool + parameter descriptions now direct the
  model to write engineering-grade Agent Notes — Decision in present tense with
  concrete names/contracts/boundaries and negative guarantees (what is NOT
  done), Alternatives that are REAL rejected options each with why, and
  Consequences recording what the trade-off cost AND bought; the system-prompt
  guidance matches. Verified with a real model: generated notes now include
  negative guarantees, real alternatives, present-tense facts, and boundaries.
- **Session-start board snapshot** (`ctx.systemPrompt.context`,
  `board:open-items`, order 114): every prompt assembly for an agent with a
  workspace injects the board's open items (todo + in_progress), so the model
  sees the board without having to remember to `board_list`. No agent / no cwd /
  empty board / read errors contribute nothing. Only open items are injected
  (done cards churn would disturb the prompt prefix / KV-cache stability).
- **Wrap-up discipline (usage-strategy D)**: the board guidance now tells the
  model to close the loop at the end of every work session — move completed
  cards to done, add follow-ups as todos, update summaries, never leave stale
  `in_progress` cards.
- **Sidebar open-count badge (usage-strategy C)**:
  - New lightweight host route `GET /kanban/counts?cwd=` returning `{ ok, open }`
    (todo + in_progress count).
  - `src/client/board-counts.ts`: module-level observable + polling; resolves
    the workspace from the workspaces feed's most-recent workspace and
    subscribes to workspace-list changes so the badge appears as soon as data
    is ready.
  - The sidebar 「看板」 entry shows the open count (wide + rail states, 99+
    cap).
- **Board page auto-refresh**: while open, the page refreshes every 15s so
  model/other-session writes appear without a manual refresh.

### Fixed

- **Card delete now requires confirmation**: clicking the trash icon opens a
  Modal naming the card and stating the removal is permanent and irreversible;
  only confirming deletes (Cancel / Escape keep it). Protects against accidental
  one-click loss.

### Changed

- **README transparency**: added "How it works & transparency" section (zh/en)
  documenting the two mechanisms that drive model usage (fixed guidance +
  session-start auto-injection) and the auto-injection trade-offs (guaranteed
  visibility vs per-request token overhead and KV-cache prefix changes),
  plus the data-safety commitment (write-only, archiving not deleting).

## [0.1.1] - 2026-08-18

### Changed

- Version-only bump (no functional changes shipped in this release; the
  following 0.1.2 carries the accumulated features).

## [0.1.0] - 2026-08-17

### Added

- **External DSH kanban bundle** (`dsh-kanban`): installable via
  `dsh plugin --profile web add`, never touches the dsh repository source.
- **Cross-session workspace board**: a git-trackable `KANBAN.json` at the
  workspace root, shared by every session under that directory. Data survives
  session switches and branches; nothing is ever auto-cleaned by the plugin.
- **Model tools** (host half):
  - `board_list` — read the workspace board (cards, status, tags, timestamps).
  - `board_add` — add a card with title + optional summary (what), rationale
    (why), rejected (gave up), description, status, tags; records the owning
    session id (`sourceSessionId`) so the handling session can be located.
  - `board_update` — move a card between `todo` / `in_progress` / `done` and
    edit its fields.
  - `board_remove` — delete a card by id.
- **Agent Notes** (full replication of the DSH repo discipline):
  - `note_add` writes `.agents/notes/implemented/<class>/<date>-<topic>.md`
    with the DSH format (`# Agent Note`, `Status: implemented`, `Problem`,
    `Decision`, `Alternatives considered`, `Consequences`).
  - `note_list` lists existing notes.
- **System-prompt guidance**: tells the model to proactively record plans and
  todos on the board, move cards as work progresses, and write an Agent Note
  for every non-trivial change (with the DSH definition of non-trivial).
- **Editable Agent Note spec** (reuse, not re-invention; synced via overrides):
  note classes / format template / non-trivial definition are replicated from
  the deepseek-harness repo as editable defaults in `src/note-spec.ts`. The Web
  board page has an **Agent Note spec** section: three inputs to paste newer
  upstream content (each with a source hint), overrides stored at
  `.agents/notes/overrides.json`, a `specVersion` / `pluginSpecVersion` update
  warning (updating the plugin resets overrides), save + reset.
  `scripts/check-note-spec.mjs` (`pnpm check:spec`) diffs the defaults against a
  local dsh checkout so upstream changes are caught at dev time.
- **Web board page** (client half):
  - `sidebar.footer.action` 「看板」 entry, styled like the Settings trigger
    (icon + left-aligned label).
  - `shell.overlay` full-screen three-column board (To do / In progress / Done)
    with per-card status move (Menu), delete, and an add composer (title + the
    three what/why/rejected inputs laid out in one row of three columns).
  - **Workspace switcher**: an explicit grey capsule at the top lists every
    registered workspace; the board follows the chosen workspace (defaulting to
    the current session's), so it is always clear which board you are viewing.
  - **Source-session locate**: cards created by the model show an
    "Open source session" button that jumps to the handling session.
  - **Done-card archiving**: when done cards exceed 100, the oldest are moved to
    `.agents/notes/archive.json` (git-trackable) and a notice shows the archive
    location; model tools render the same notice.
  - Column card lists are capped (~3.5 rows) and scroll; status menus are
    portaled so they are never clipped by the scroll container.
  - `--dsw-alias-*` design-token styles (namespace `kb-`), zh/en copy.
- **Data channel**: the page reads/writes `KANBAN.json` through the host
  `webServer` routes `GET/POST /kanban/api` and `GET/POST /kanban/spec` —
  independent of built-in dsh RPC, so official upgrades don't touch it.
- **`/kanban` command**: view the workspace board; `/kanban done <card-id>`
  marks a card done quickly.
- **Verification**: `pnpm test` (typecheck + 19 unit tests + tool/spec smoke),
  `pnpm verify`, `pnpm check:spec`, `pnpm accept` (GUI acceptance against a live
  dsh web); real-model end-to-end verified (proactive board_add/board_update +
  note_add).
- **Docs**: bilingual README, CHANGELOG, CONTRIBUTING, LICENSE.

### Security / data-safety notes

- The plugin **only writes** board/note files; there is no startup, scheduled,
  or install-time cleanup. Cards are removed only by explicit `board_remove` /
  the Web delete button; excess done cards are **archived** (moved to
  `.agents/notes/archive.json`), never deleted.
