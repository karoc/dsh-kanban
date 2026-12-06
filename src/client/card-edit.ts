/**
 * Pure helpers for the card detail editor: the draft shape, tag normalization,
 * and the wire payload sent through the existing POST /kanban/api {op:'update'}.
 *
 * Deliberately free of React/DSH imports so `node --test` can import this file
 * with native type-stripping (the same pattern board-view.ts uses). The rules
 * that decide what the editor saves are therefore asserted in CI instead of
 * eyeballed in a browser.
 */

/** The subset of a board card the editor reads (structurally satisfied by BoardCardView). */
export interface EditableCard {
  title: string
  description?: string
  summary?: string
  rationale?: string
  rejected?: string
  status: 'todo' | 'in_progress' | 'done'
  tags: readonly string[]
}

/** The editable draft of one card (tags stay a raw comma-separated string). */
export interface CardEditDraft {
  title: string
  description: string
  summary: string
  rationale: string
  rejected: string
  status: 'todo' | 'in_progress' | 'done'
  /** Raw comma-separated tag text; normalized by {@link parseTags} at save time. */
  tags: string
}

/**
 * The update body the editor sends. Every optional text field is a string (not
 * undefined): an empty string is how the backend is told to CLEAR a field, while
 * undefined would mean "leave it alone".
 */
export interface CardEditUpdate {
  title: string
  description: string
  summary: string
  rationale: string
  rejected: string
  status: 'todo' | 'in_progress' | 'done'
  tags: string[]
}

/** The outcome of one save attempt (the workspace can switch mid-flight). */
export type CardSaveResult =
  | { ok: true }
  | { ok: false; error: string; cancelled?: boolean }

/**
 * The update body for one ARCHIVED card edit: the same prose/tags as
 * {@link CardEditUpdate}, deliberately without `status`.
 *
 * An archived card is Done history: the host route rejects `status`, `id`,
 * `createdAt` and `updatedAt`, so the client must not send them. Sending a
 * status here would turn a repair edit into a loud 400 instead of a save.
 */
export interface ArchiveCardUpdate {
  title: string
  description: string
  summary: string
  rationale: string
  rejected: string
  tags: string[]
}

/**
 * Turn a card into an editable draft. Missing optional fields become empty
 * strings so the textareas are controlled; tags become the comma-separated text
 * the input shows.
 * @param card - the card being edited.
 * @returns a fresh draft (never shares arrays with the card).
 */
export function draftFromCard(card: EditableCard): CardEditDraft {
  return {
    title: card.title,
    description: card.description ?? '',
    summary: card.summary ?? '',
    rationale: card.rationale ?? '',
    rejected: card.rejected ?? '',
    status: card.status,
    tags: formatTags(card.tags),
  }
}

/**
 * Normalize raw tag input: split on ASCII or full-width commas, trim each tag,
 * drop empty entries, and dedupe while keeping first-seen order. Mirrors the
 * host's normalizeTags so the payload the UI sends is already canonical.
 * @param raw - the comma-separated text from the tags input.
 * @returns the normalized tag list (empty when the input is blank).
 */
export function parseTags(raw: string): string[] {
  const seen = new Set<string>()
  for (const part of raw.split(/[,，]/)) {
    const tag = part.trim()
    if (tag !== '') seen.add(tag)
  }
  return [...seen]
}

/**
 * Render a tag list as the comma-separated text the input shows.
 * @param tags - the card's tags.
 * @returns the joined tag text.
 */
export function formatTags(tags: readonly string[]): string {
  return tags.join(', ')
}

/**
 * Whether the draft's title is empty after trimming. This drives the inline
 * hint only: the Save button stays enabled and the backend remains the
 * authority that rejects an empty title (updateCard throws), so a future
 * validation rule cannot silently diverge from the host.
 * @param draft - the current draft.
 * @returns true when the title has no non-whitespace content.
 */
export function isBlankTitle(draft: Pick<CardEditDraft, 'title'>): boolean {
  return draft.title.trim() === ''
}

/**
 * Build the update payload from a draft. Text fields are trimmed; an empty
 * string is kept (the backend deletes that optional field). Tags are
 * normalized through {@link parseTags}.
 * @param draft - the current draft.
 * @returns the update body (without cwd/op/id).
 */
export function buildCardUpdate(draft: CardEditDraft): CardEditUpdate {
  return {
    title: draft.title.trim(),
    description: draft.description.trim(),
    summary: draft.summary.trim(),
    rationale: draft.rationale.trim(),
    rejected: draft.rejected.trim(),
    status: draft.status,
    tags: parseTags(draft.tags),
  }
}

/**
 * Whether the draft differs from the card it was created from. Drives the
 * discard confirmation on Escape: closing without saving is only silent when
 * there is nothing to lose.
 * @param draft - the current draft.
 * @param card - the card shown in the detail dialog.
 * @returns true when saving would change at least one field.
 */
/**
 * Build the archive update payload from a draft. Identical to
 * {@link buildCardUpdate} except that `status` is never sent: archived cards
 * keep the Done status they were archived with, and the host route rejects a
 * status key outright.
 * @param draft - the current draft.
 * @returns the archive update body (without cwd/op/id/status).
 */
export function buildArchiveCardUpdate(draft: CardEditDraft): ArchiveCardUpdate {
  return {
    title: draft.title.trim(),
    description: draft.description.trim(),
    summary: draft.summary.trim(),
    rationale: draft.rationale.trim(),
    rejected: draft.rejected.trim(),
    tags: parseTags(draft.tags),
  }
}

/**
 * Whether an archived-card draft differs from the card it was created from.
 * Deliberately ignores `status`: the archive editor has no status control, so
 * a draft that differs only there cannot be saved and must not block closing
 * with a discard confirmation.
 * @param draft - the current draft.
 * @param card - the archived card shown in the dialog.
 * @returns true when saving would change at least one editable field.
 */
export function isArchiveDraftDirty(draft: CardEditDraft, card: EditableCard): boolean {
  const update = buildArchiveCardUpdate(draft)
  return update.title !== card.title
    || update.description !== (card.description ?? '')
    || update.summary !== (card.summary ?? '')
    || update.rationale !== (card.rationale ?? '')
    || update.rejected !== (card.rejected ?? '')
    || JSON.stringify(update.tags) !== JSON.stringify(card.tags)
}

export function isDraftDirty(draft: CardEditDraft, card: EditableCard): boolean {
  const update = buildCardUpdate(draft)
  return update.title !== card.title
    || update.description !== (card.description ?? '')
    || update.summary !== (card.summary ?? '')
    || update.rationale !== (card.rationale ?? '')
    || update.rejected !== (card.rejected ?? '')
    || update.status !== card.status
    || JSON.stringify(update.tags) !== JSON.stringify(card.tags)
}

/** What a close request (Esc, mask, X) must do right now. */
export type CardCloseIntent = 'blocked' | 'confirm' | 'close'

/**
 * Decide how to handle a close request for the detail dialog. Saving blocks
 * every close path; an edit with unsaved changes requires confirmation; an
 * unchanged edit (or read mode) closes directly.
 * @param state - the dialog's current edit/save state.
 * @returns blocked while saving, confirm when a dirty draft would be lost,
 *          otherwise close.
 */
export function cardCloseIntent(state: {
  editing: boolean
  dirty: boolean
  saving: boolean
}): CardCloseIntent {
  if (state.saving) return 'blocked'
  if (state.editing && state.dirty) return 'confirm'
  return 'close'
}
