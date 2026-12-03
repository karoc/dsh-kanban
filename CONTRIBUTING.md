# Contributing

Thanks for contributing to `dsh-kanban`. This is an external DSH plugin
published as an installable **bundle** — it never touches the dsh repository
source, so official upgrades cannot overwrite it.

## Development

Prerequisites: Node.js ≥ 18, [pnpm](https://pnpm.io).

```sh
pnpm install      # installs build deps (tsdown, react)
pnpm bundle       # emits lib/index.js (host half) + lib/client.js (browser half)
```

- `src/board-core.ts` — the `KANBAN.json` domain (shared by tools and route).
- `src/index.ts` — host half: 4 model tools + `/kanban/*` webServer routes (live board, archive, counts, spec).
- `src/client/` — browser half: the global-panel entry (`sidebar.panellist` glyph + `main` occupant), the board page, styles, locales.
- The client bundle keeps `@deepseek-ai/*` + `react` external (resolved from the
  loader module table at runtime); everything else is inlined.
- UI must stay aligned with DSH: use `--dsw-alias-*` design tokens (verified by
  `pnpm check:tokens`), namespaced `kb-` to avoid collisions. Product copy is
  Chinese with a matching English key.

## Manual smoke check (no dsh server needed)

The host half can be verified in isolation:

```sh
node scripts/verify-tools.mjs
```

which boots `systemPrompt + ToolRuntime + FakeWebServer + kanban` on a bare
cordis context and prints the registered `board_*` tool names. The Web page and
the route are exercised against a real `dsh web` (install into a profile,
restart, open the sidebar 「思磨力看板」).

## Release contents (per version)

- Non-empty `CHANGELOG.md` entry matching `package.json` version.
- Both `README.md` and `README.zh.md` updated for user-visible changes — including compatibility statements (supported DSH floor, the release to use on older shells), re-checked sentence-by-sentence against the code before tagging (the gate checks structure only).
- **Before tagging — the semantic sweep.** Re-read every sentence the change could have invalidated (README en/zh, version/compat statements, CHANGELOG wording) against the code, then run the standing self-check:「我这次改的东西，有没有哪句话、哪个字段的说法现在已经不对了？」 Discipline source: `~/.agents/skills/dsh-plugin-development/SKILL.md` (§6).
- `lib/` built and fresh (`pnpm bundle`).
- **README figure current**: the board figure must show the current UI
  (`node scripts/capture-board-page.mjs` with a live `dsh web` + `DSH_GUI_URL`).
  The script captures the board PANEL only, never the window — the sidebar shows
  the maintainer's session list and this README is public.
- Tag `v<version>` at HEAD.
- **Changed the skill content? Bump `skill-version` in
  `skills/kanban-use/SKILL.md`.** On DSH ≥ 0.1.6 the skill is served straight
  from the package (`ctx.skills.register`, `src/skill-register.ts`), so the
  installed copy in `~/.agents/skills` is bypassed and no bump is needed; the
  fingerprint still drives the COPY FALLBACK (`src/skill-sync.ts`) used on older
  shells, where "same version, different content" is deliberately treated as a
  user edit and KEPT. Ship a content change under an unchanged fingerprint and
  the fix reaches fresh installs only. `check-card-discipline.mjs` can only
  assert the field exists and is numeric, so this bump is on the maintainer.
- **Keep `skills/kanban-use/SKILL.md` frontmatter parseable.** Two parsers read
  it: DSH's YAML (for the copy fallback) and this plugin's minimal reader in
  `src/skill-register.ts` (for the runtime registration). An UNQUOTED
  `description` containing an ASCII `": "` is read by YAML as a nested mapping,
  and DSH's skill provider then drops the whole file with only a server-side
  warning — the skill disappears from the model catalog and from the user's view
  with no visible error. Quote the value (escaping inner `"` as `\"`) or use a
  full-width colon. `scripts/verify-skill-runtime.mjs` (part of `pnpm test`)
  fails when the flat `name`/`description` shape breaks, so a mistake here now
  reddens the suite instead of degrading silently.
- **Upgrading the DSH the plugin runs against?** Run `pnpm check:tokens` (it
  reads the INSTALLED `@deepseek-ai/dsh-client-ui-theme` stylesheet) and re-read
  the panels it touches: `src/client/workspace-pick.ts` encodes two upstream
  facts (the `recentWorkspaceId` removal in 0.1.3-alpha.1 and the `current`
  removal in 0.1.6-alpha.2). Unknown CSS custom properties and removed snapshot
  fields both fail SILENTLY — nothing throws, the UI just goes flat.
  Icon exports fail the other way: 0.1.7 dropped the size-suffixed names
  (`IconX14` / `IconX16` became the `*Regular` / `*Medium` stroke variants of
  `IconX`), and an import that no longer resolves is an undefined component
  that crashes its slot entry on first render — `tsc --noEmit` in `pnpm test`
  catches it before that.

## Publishing to npm (human-operated, 2FA)

npm publishing is **human-operated**: the npm account requires two-factor
authentication (OTP), so an agent cannot complete the publish — only a human
can. The workflow:

1. **Prepare** (can be done by an agent): commit everything, bump
   `package.json` version, update `CHANGELOG.md` + bilingual README, run
   `pnpm bundle`, and run `pnpm release:check` until it passes.
2. **Tag**: `git tag v<version>` and push both `main` and the tag to GitHub.
3. **Publish from a clean worktree at that tag**, never from a feature branch:
   ```sh
   git worktree add /tmp/dsh-kanban-<version> v<version>
   cd /tmp/dsh-kanban-<version>
   npm ci
   npm run release:preflight   # HEAD must equal v<version>; tracked tree must be clean
   npm run bundle
   npm run release:check
   ```
4. **Publish (human)**:
   ```sh
   npm login     # interactive, 2FA
   npm run publish:release   # preflight -> full gate -> build -> pack -> publish tarball
   ```

The gate is **automated and blocking**:
- `prepublishOnly` runs `release-check.mjs` first, so `npm publish` cannot
  proceed until version / docs / changelog / tag / tree / build / registry all
  pass.
- `prepack` closes the `npm pack` route with the same gate.
- `postpublish` runs `post-publish-check.mjs` AFTER upload. It **polls the
  registry index** (npm is eventually consistent — the first `npm view` can
  404 for a few seconds) before judging `dist-tags.latest` and the published
  tarball's file list. A finding there means the release is already live; it
  does NOT mean the publish failed — do not re-publish the same version.

> `npm publish --ignore-scripts` bypasses every gate; it cannot be prevented
> mechanically. Treat any release published that way as manually verified.

## Policy notes

- A workspace owns one board; plans are expressed via tags or card groups.
- The `KANBAN.json` shape is validated on read — never silently repair a broken
  hand edit; fail loud instead.
- The plugin **only writes** board/note files (plus the `~/.agents/skills` copy
  of the kanban-use skill on a shell without a skill registry); there is no
  startup, scheduled, or install-time cleanup. Cards are removed only by explicit
  `board_remove` / the Web delete button; excess done cards (beyond 100, oldest
  first) are archived, never deleted.

## Publish verification contract (2026-11-01)

`npm publish` forwards lifecycle-hook exit codes: a nonzero `postpublish` makes a
**landed** upload look failed. Therefore:

- `postpublish` runs `node scripts/post-publish-check.mjs --advisory`: it reports
  the verdict (`CONFIRMED` / `PENDING_PROPAGATION` / `UNVERIFIED` /
  `CONTENT_MISMATCH` / `NOT_PUBLISHED`) but always exits 0.
- `npm run verify:publish` is the strict gate (`--strict`; PENDING exits 3).
- Preferred release path: `npm run publish:release` — starts with `scripts/release-preflight.mjs` (HEAD == tag, clean tracked tree), then gates, builds once, packs,
  verifies the packed bytes (sha512 + `files` whitelist → `.verify/pack.json`),
  publishes the tarball (npm runs no lifecycle scripts for a tarball argument),
  then verifies advisory.
- The check now waits **up to 10 minutes** for the registry to serve the new
  version (npm answers 202 Accepted and indexes asynchronously; the old ~60s
  window made successful publishes look ambiguous — 2026-11-29, 0.2.15 and
  0.3.1 were both live when the check had already given up). It polls the
  version document **every 20 seconds** (`DSH_POSTPUBLISH_INTERVAL_MS`): 30
  probes across the budget, so a version is noticed within 20s without
  hammering the registry. `--wait <minutes>` overrides the budget,
  `DSH_POSTPUBLISH_PROGRESS_MS` controls progress cadence.
- If it ends with `PENDING_PROPAGATION`: the upload was accepted but is not
  served yet. Do **not** re-publish at that point. Re-run
  `npm run verify:publish -- --wait 30` later; if the version is still absent
  after several hours, publish again — a duplicate upload fails with
  `EPUBLISHCONFLICT`, which proves the first one landed.
- Env seams: `DSH_POSTPUBLISH_{ATTEMPTS,INTERVAL_MS,TARBALL_ATTEMPTS,TARBALL_INTERVAL_MS,TARBALL_TIMEOUT_MS,BUDGET_MS,PROGRESS_MS}`,
  `DSH_POSTPUBLISH_ALLOW_CROSS_ORIGIN_TARBALL=1` for CDN-fronted mirrors.
