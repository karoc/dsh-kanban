/**
 * Design-token styles for the kanban board page (external plugin, no CSS
 * modules available). Re-declared against the official `--dsw-alias-*`
 * semantic tokens, namespaced under `kb-` to avoid collisions. Tokens carry
 * no fallback because the host theme always defines them on the app root.
 *
 * Layout and structure only: interactive controls (buttons, inputs, menus)
 * come from @deepseek-ai/dsh-client-ui-primitives so they match the native
 * DSH look.
 */
export const KANBAN_STYLES = `
/* Global-panel glyph: the sidebar owns the panel row (button, label, tooltip,
   selected tint); this only draws the icon plus the open-item badge. */
.kb-panel-icon {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.kb-panel-badge {
  position: absolute;
  top: -6px; right: -8px;
  min-width: 14px; height: 14px;
  padding: 0 3px;
  display: inline-flex; align-items: center; justify-content: center;
  box-sizing: border-box;
  border-radius: 7px;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
  font-size: 9px; line-height: 14px; font-weight: 600;
  pointer-events: none;
}
/* The board page is the 'main' global panel's occupant: it fills the centre
   column (no overlay positioning, no z-index — the frame sizes it). */
.kb-panel {
  display: flex; flex-direction: column;
  height: 100%; min-height: 0;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
}
.kb-header {
  display: flex; align-items: center; gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  flex: none;
}
.kb-header-title { margin: 0; font-size: 16px; line-height: 24px; }
.kb-header-sub { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.kb-header-spacer { flex: 1; }
.kb-body { flex: 1; overflow: auto; padding: 20px; }
/* Workspace switcher strip at the top of the board body: a clearly clickable
   grey capsule (hover darkens) so users can see it opens a menu. */
.kb-workspace-picker {
  display: inline-flex; align-items: center; gap: 8px;
  margin: 0 0 16px;
  padding: 6px 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
  transition: background 120ms ease;
}
.kb-workspace-picker:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kb-workspace-label { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.kb-workspace-picker .kb-workspace-trigger {
  font-size: 13px; line-height: 18px;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  display: inline-flex; align-items: center; gap: 6px;
}
.kb-workspace-trigger svg { flex: none; }
.kb-board-path {
  margin: 0 0 16px; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--dsw-font-markdown-code-font-family, var(--ds-font-family-code, ui-monospace, SFMono-Regular, monospace));
  word-break: break-all;
}
.kb-columns {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px; align-items: start;
}
.kb-column {
  display: flex; flex-direction: column; gap: 10px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px;
  padding: 12px; min-height: 120px;
  background: var(--dsw-alias-bg-module-platform);
}
/* The card list under the column header: at most ~3.5 rows visible, then
   scrolls. The header stays fixed; only the cards area scrolls. */
.kb-column-cards {
  display: flex; flex-direction: column; gap: 10px;
  max-height: 350px; overflow-y: auto;
}
.kb-column-head { display: flex; align-items: center; gap: 8px; flex: none; }
/* Done-column footer: "showing 20 of 80" + the load-more step. Pinned under the
   scrolling card area so the button does not travel with the list. */
.kb-column-foot {
  display: flex; flex-direction: column; gap: 6px; align-items: stretch;
  flex: none;
  border-top: 1px solid var(--dsw-alias-border-l2);
  padding-top: 8px;
}
.kb-column-foot-note { margin: 0; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); text-align: center; }
/* Search + filter toolbar above the columns: one row that wraps on narrow
   widths. The search field grows, the chips stay at their natural size. */
.kb-toolbar {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  margin: 0 0 16px;
}
.kb-toolbar-search { flex: 1 1 220px; min-width: 160px; }
.kb-toolbar-filters { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.kb-toolbar-label { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
/* Filtering to one status shows that column alone, full width: a 20-card page
   reads better across the panel than inside a third of it. */
.kb-columns-single { grid-template-columns: minmax(0, 1fr); }
.kb-columns-single .kb-column-cards { max-height: none; }
.kb-column-title { margin: 0; font-size: 13px; line-height: 18px; font-weight: 600; }
.kb-column-count {
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary);
}
.kb-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.kb-dot-todo { background: var(--dsw-alias-label-tertiary); }
.kb-dot-in_progress { background: var(--dsw-alias-brand-primary); }
.kb-dot-done { background: var(--dsw-alias-button-primary-fill); }
.kb-card {
  display: flex; flex-direction: column; gap: 6px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
  padding: 10px 12px;
  background: var(--dsw-alias-bg-base);
}
/* The clickable content region (title + description + the three what/why/
   rejected fields) that opens the detail dialog: pointer cursor, hover tint,
   and a subtle "inspect" affordance beside the title. Keyboard reachable
   (role=button). The action row below is outside this region. */
.kb-card-hit {
  display: flex; flex-direction: column; gap: 6px;
  padding: 2px; margin: -2px;
  border-radius: 8px;
  cursor: pointer;
  outline: none;
  transition: background 120ms ease;
}
.kb-card-hit:hover,
.kb-card-hit:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
}
.kb-card-title {
  margin: 0; font-size: 13px; line-height: 18px;
  display: flex; align-items: baseline; gap: 6px;
}
.kb-card-title-text { flex: 1; min-width: 0; word-break: break-word; }
.kb-card-detail-icon {
  flex: none; align-self: center;
  color: var(--dsw-alias-label-tertiary);
  transition: color 120ms ease;
}
.kb-card-hit:hover .kb-card-detail-icon,
.kb-card-hit:focus-visible .kb-card-detail-icon {
  color: var(--dsw-alias-label-primary);
}
/* A card's description is clamped to two lines with an ellipsis, like the
   what/why/rejected fields below it: one real card carried a 2,528-character
   description (a ~755px card), which pushed a single row past a full screen and
   made scanning impossible. The untruncated text lives in the detail dialog. */
.kb-card-desc {
  margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-secondary); word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.kb-card-fields { display: flex; flex-direction: column; gap: 4px; }
/* Each what/why/rejected field is clamped to at most two lines with an
   ellipsis (webkit-line-clamp); the full text lives in the detail dialog. */
.kb-card-field {
  margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-secondary); word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.kb-card-field-label { color: var(--dsw-alias-label-tertiary); font-weight: 600; }
/* Incomplete-card hint: a card missing rationale (or a done card missing any
   of the three what/why/rejected fields) shows a warning line under the
   fields — same rule as the host's missingCardFields, so the Web page and the
   model-facing surfaces agree on what "incomplete" means. */
.kb-card-missing {
  margin: 0; font-size: 12px; line-height: 18px;
  display: flex; align-items: center; gap: 5px;
  color: var(--dsw-alias-state-warn-primary);
}
.kb-card-missing svg { flex: none; color: var(--dsw-alias-state-warn-primary); }
.kb-card-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
/* Card footer: tags on their own line, then one action row holding
   [source-session][status] ... [delete pinned right]. */
.kb-card-actions { display: flex; flex-direction: column; gap: 6px; }
.kb-card-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.kb-source-btn {
  display: inline-flex; align-items: center; gap: 6px;
  height: 28px; padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 12px; line-height: 18px;
  cursor: pointer; white-space: nowrap;
}
.kb-source-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.kb-source-btn svg { flex: none; }
.kb-trash-btn { margin-left: auto; }
.kb-composer {
  display: flex; flex-direction: column; gap: 8px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px;
  padding: 12px; margin-top: 16px;
  background: var(--dsw-alias-bg-module-platform);
}
.kb-composer-row { display: flex; gap: 8px; align-items: center; }
.kb-composer-field { flex: 1; min-width: 0; }
/* The three "what/why/rejected" inputs: one row, three equal columns — the
   same rhythm as the board column headers above. */
.kb-composer-fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  align-items: stretch;
}
.kb-composer-field-col {
  display: flex; flex-direction: column; gap: 4px;
  min-width: 0;
}
.kb-composer-field-label {
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary);
  font-weight: 600;
}
.kb-composer-field-input {
  flex: 1;
  min-height: 108px;
  box-sizing: border-box;
  resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  padding: 8px 10px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; line-height: 18px;
}
.kb-composer-field-input:focus { outline: none; border-color: var(--dsw-alias-border-l3); }
.kb-spec {
  margin-top: 16px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px;
  background: var(--dsw-alias-bg-module-platform);
}
.kb-spec-toggle {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  width: 100%; padding: 10px 12px; border: none; background: transparent;
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 18px; cursor: pointer;
}
.kb-spec-toggle:hover { background: var(--dsw-alias-interactive-bg-hover); }
.kb-spec-active { color: var(--dsw-alias-button-primary-fill); font-size: 12px; }
.kb-spec-body { display: flex; flex-direction: column; gap: 12px; padding: 12px; border-top: 1px solid var(--dsw-alias-border-l2); }
.kb-spec-intro { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
/* Spec-drift warning: the shell's warn panel vocabulary (state-warn-tertiary
   fill, state-warn-label text, 20%-alpha state border) rather than a neutral
   card — the previous interactive-bg-hover-danger TEXT color was a 5%-alpha
   hover fill used as a foreground, i.e. unreadable in the light theme. */
.kb-spec-warning {
  margin: 0; padding: 8px 10px; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-state-warn-label);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-label) 20%, transparent);
  border-radius: 8px;
  background: var(--dsw-alias-state-warn-tertiary);
}
.kb-spec-label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.kb-spec-input {
  width: 100%; box-sizing: border-box; resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  padding: 8px 10px; background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 18px;
}
.kb-spec-input:focus { outline: none; border-color: var(--dsw-alias-border-l3); }
/* Official monospace stack: ui-theme's base.css defines --ds-font-family-code
   and exposes it as --dsw-font-markdown-code-font-family; --dsw-font-mono
   was never a DSH token, so the previous declaration silently fell through to
   the generic fallback list. */
.kb-spec-monospace { font-family: var(--dsw-font-markdown-code-font-family, var(--ds-font-family-code, ui-monospace, SFMono-Regular, monospace)); font-size: 12px; }
.kb-spec-source { font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); word-break: break-word; }
.kb-spec-saved { margin: 0; font-size: 12px; color: var(--dsw-alias-button-primary-fill); }
.kb-spec-actions { display: flex; gap: 8px; }
.kb-loading, .kb-empty, .kb-error {
  padding: 24px; text-align: center; font-size: 13px; line-height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
.kb-empty { border: 1px dashed var(--dsw-alias-border-l3); border-radius: 12px; }
.kb-error { color: var(--dsw-alias-state-error-primary); }
.kb-archived {
  margin: 0 0 12px; padding: 8px 12px; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l3); border-radius: 8px;
  background: var(--dsw-alias-bg-module-platform);
  word-break: break-all;
}
/* Card detail dialog (headless Modal): wider than the 380px default, with a
   fixed head (title + status/tags + close) over an independently scrolling,
   pre-formatted body. Portaled to document.body, so scope under body. */
body .kb-detail-modal { width: min(560px, 100%); }
.kb-detail { display: flex; flex-direction: column; width: 100%; }
.kb-detail-head {
  display: flex; align-items: flex-start; gap: 12px;
  padding: 22px 14px 14px 24px;
  flex: none;
}
.kb-detail-head-text {
  flex: 1; min-width: 0;
  display: flex; flex-direction: column; gap: 10px;
}
.kb-detail-title {
  margin: 0; font-size: 17px; line-height: 26px; font-weight: 600;
  color: var(--dsw-alias-label-primary);
  word-break: break-word; white-space: pre-wrap;
}
.kb-detail-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.kb-detail-status {
  display: inline-flex; align-items: center; gap: 6px;
  height: 20px; padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
  background: var(--dsw-alias-bg-module-platform);
  font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.kb-detail-close {
  flex: none;
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px;
  border: none; border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.kb-detail-close:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
/* Detail head actions: the Edit button sits beside the close control. */
.kb-detail-head-actions {
  display: flex; align-items: center; gap: 8px; flex: none;
}
.kb-detail-edit { white-space: nowrap; }
/* In-place edit mode: a labeled form over the same seven fields the card
   stores. The form owns its actions so Enter submits and Save/Cancel stay in
   one focus group. */
.kb-edit-intro {
  margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.kb-edit-form { display: flex; flex-direction: column; gap: 14px; }
.kb-edit-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.kb-edit-title,
.kb-edit-tags { width: 100%; }
.kb-edit-label {
  font-size: 12px; line-height: 18px; font-weight: 600;
  color: var(--dsw-alias-label-tertiary);
}
.kb-edit-textarea {
  width: 100%; box-sizing: border-box; resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  padding: 8px 10px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; line-height: 20px;
}
.kb-edit-textarea:focus,
.kb-edit-select:focus { outline: none; border-color: var(--dsw-alias-border-l3); }
.kb-edit-textarea:disabled,
.kb-edit-select:disabled { opacity: 0.6; cursor: not-allowed; }
.kb-edit-row {
  display: grid;
  grid-template-columns: minmax(0, 160px) minmax(0, 1fr);
  gap: 12px; align-items: start;
}
.kb-edit-select {
  height: 32px; box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
  padding: 0 8px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px;
}
.kb-edit-hint {
  margin: 0; font-size: 11px; line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.kb-edit-error {
  margin: 0; padding: 8px 10px; text-align: left;
  font-size: 12px; line-height: 18px;
  border: 1px solid var(--dsw-alias-border-l3); border-radius: 8px;
  background: var(--dsw-alias-bg-module-platform);
}
.kb-edit-actions {
  display: flex; justify-content: flex-end; gap: 8px;
  padding-top: 4px;
}
.kb-detail-scroll {
  display: flex; flex-direction: column; gap: 16px;
  overflow-y: auto;
  max-height: min(56vh, 520px);
  padding: 0 24px 8px;
}
.kb-detail-block { display: flex; flex-direction: column; gap: 6px; }
.kb-detail-block-label {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 12px; line-height: 18px; font-weight: 600;
  color: var(--dsw-alias-label-tertiary);
}
.kb-detail-block-label svg { flex: none; color: var(--dsw-alias-label-secondary); }
/* Full text with preserved line breaks, on a soft panel for comfortable
   reading; taller line-height than the card preview. */
.kb-detail-block-body {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
  background: var(--dsw-alias-bg-module-platform);
  font-size: 13px; line-height: 22px;
  color: var(--dsw-alias-label-primary);
  white-space: pre-wrap; word-break: break-word;
}
.kb-detail-empty {
  margin: 0; padding: 20px; text-align: center;
  font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  border: 1px dashed var(--dsw-alias-border-l3); border-radius: 10px;
}
.kb-detail-foot {
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  margin-top: 2px; padding-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.kb-detail-times {
  font-size: 11px; line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
/* Edit-mode a11y details. Appended after the shared .kb-error rule so the
   inline save error keeps the compact form layout instead of the page-level
   24px centered error block. */
.kb-edit-error.kb-error {
  padding: 8px 10px; text-align: left;
  border: 1px solid var(--dsw-alias-border-l3); border-radius: 8px;
  background: var(--dsw-alias-bg-module-platform);
}
.kb-edit-error:focus-visible { outline: 2px solid var(--dsw-alias-border-l3); outline-offset: 2px; }
.kb-edit-form:focus { outline: none; }
.kb-detail-close:disabled { opacity: 0.5; cursor: not-allowed; }
.kb-edit-confirm {
  display: flex; flex-direction: column; gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l3); border-radius: 8px;
  background: var(--dsw-alias-bg-module-platform);
}
.kb-edit-confirm-text { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); }
.kb-edit-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
.kb-edit-saved {
  margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-button-primary-fill);
}
/* The permanently mounted polite live regions (auto-archive notice, removal
   notice, save notice, edit error) must stay in the accessibility tree while
   empty: display:none removes the node, and some screen readers skip the first
   insertion into a region that was absent. Clip the placeholder to 1px
   instead — announced on the first text, never a visible box. */
.kb-archived:empty,
.kb-notice:empty,
.kb-edit-saved:empty,
.kb-edit-error:empty {
  position: absolute;
  width: 1px; height: 1px;
  margin: -1px; padding: 0;
  border: 0;
  background: none;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
}
.kb-spec-label label { font-weight: 600; color: var(--dsw-alias-label-tertiary); }
/* Archive entry in the board toolbar: pinned to the trailing edge like the
   card action row's controls. */
.kb-toolbar-archive { margin-left: auto; white-space: nowrap; }
/* Archive dialog (non-headless Modal): wider than the default 380px, with its
   own bounded scrolling body so 20 card rows never make the dialog taller than
   the viewport. Portaled to document.body, so scope under body. */
body .kb-archive-modal { width: min(760px, 100%); max-height: 100%; }
.kb-archive-body {
  display: flex; flex-direction: column; gap: 12px;
  min-height: 0;
  max-height: min(60vh, 560px);
  overflow-y: auto;
  padding-right: 2px;
}
.kb-archive-summary {
  margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  word-break: break-all;
}
/* The archive's negative guarantees, stated where the editing happens: a
   reader must not look for restore/delete/status controls that do not exist. */
.kb-archive-note {
  margin: 0; padding: 8px 10px; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l3); border-radius: 8px;
  background: var(--dsw-alias-bg-module-platform);
}
.kb-archive-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.kb-archive-search { flex: 1 1 220px; min-width: 160px; }
.kb-archive-tag { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.kb-archive-tag-select { height: 32px; }
.kb-archive-status {
  margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.kb-archive-error { text-align: left; word-break: break-word; }
.kb-archive-error:focus-visible { outline: 2px solid var(--dsw-alias-border-l3); outline-offset: 2px; }
.kb-archive-list {
  list-style: none; margin: 0; padding: 0;
  display: flex; flex-direction: column; gap: 8px;
}
.kb-archive-card {
  display: flex; align-items: flex-start; gap: 10px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
  padding: 10px 12px;
  background: var(--dsw-alias-bg-base);
}
/* A card's read region opens the detail dialog, exactly like the live board's
   card hit area: role=button + Enter/Space, unique accessible name. */
.kb-archive-card-hit {
  flex: 1; min-width: 0;
  display: flex; flex-direction: column; gap: 4px;
  padding: 2px; margin: -2px;
  border-radius: 8px;
  cursor: pointer; outline: none;
  transition: background 120ms ease;
}
.kb-archive-card-hit:hover,
.kb-archive-card-hit:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
}
.kb-archive-card-title {
  margin: 0; font-size: 13px; line-height: 18px; font-weight: 600;
  color: var(--dsw-alias-label-primary); word-break: break-word;
}
.kb-archive-card-meta {
  margin: 0; font-size: 11px; line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.kb-archive-card-desc {
  margin: 0; font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-secondary); word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.kb-archive-card-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.kb-archive-card-edit { flex: none; white-space: nowrap; }
.kb-archive-pager { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.kb-archive-pager-label { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
/* Archive edit form: the immutable status row. A static value plus the reason
   is deliberately visible — hiding the control would leave the reader guessing
   whether status is merely disabled or actually out of scope. */
.kb-edit-static {
  margin: 0; padding: 6px 0;
  font-size: 13px; line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
`

/**
 * Inject {@link KANBAN_STYLES} once, tagged by plugin id so re-evaluation
 * and repeated mounts stay idempotent (mirrors how the loader handles plugin
 * CSS — the same pattern dsh-model-reasoning uses).
 * @param pluginId - stable plugin id used as the style tag marker.
 */
export function injectKanbanStyles(pluginId: string): void {
  if (typeof document === 'undefined') return
  const selector = `style[data-dsh-plugin-css="${pluginId}"]`
  if (document.querySelector(selector) !== null) return
  const tag = document.createElement('style')
  tag.setAttribute('data-dsh-plugin-css', pluginId)
  tag.textContent = KANBAN_STYLES
  document.head.appendChild(tag)
}

// Inject at module evaluation rather than from an `apply` closure. The loader
// executes this factory after the DOM head exists (the same timing the loader
// uses for plugin CSS tags), and a module-top-level call is a preserved side
// effect: the whole module cannot be tree-shaken away leaving a dangling
// reference, which is what a closure-only use allowed rolldown to do.
injectKanbanStyles('dsh-kanban')
