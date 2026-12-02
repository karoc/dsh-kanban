/**
 * Pure view-model logic for the archive dialog: ordering, search, the exact
 * tag filter, and the fixed 20-card page window.
 *
 * Deliberately free of React/DSH imports so `node --test` imports this file
 * with native type-stripping (the same pattern board-view.ts uses). The rules
 * that decide what a 131-card archive renders are therefore asserted in CI
 * instead of eyeballed in a browser.
 *
 * Why the archive is ordered by `updatedAt`: the store is append-only history
 * (oldest archival first), so insertion order would put the cards a reader just
 * finished at the very end. `updatedAt` is the last time the card was touched
 * (moving it to Done, or repairing it here), which makes the recently finished
 * end of the archive page 1 — the same rule the live done column follows.
 */

import { cardMatchesQuery, collectTags } from './board-view.ts'
import type { TagCount, ViewCard } from './board-view.ts'

/** An archived card (structurally identical to a board card). */
export type ArchiveCard = ViewCard

/**
 * Archive page window: 20 cards per page.
 *
 * The audited workspace has 131 archived cards. 20 is one bounded screen of
 * repair work: large enough that a reader sees a useful slice, small enough
 * that the dialog never mounts more than 20 card rows (and their focus stops)
 * at once. The live done column uses the same size for the same reason.
 */
export const ARCHIVE_PAGE_SIZE = 20

/** The archive dialog's filter state. */
export interface ArchiveFilters {
  /** Free-text query (whitespace-separated terms are ANDed, like the board). */
  query: string
  /** Exact tag filter, or undefined for "any tag". */
  tag: string | undefined
}

/** The unfiltered archive. */
export const EMPTY_ARCHIVE_FILTERS: ArchiveFilters = { query: '', tag: undefined }

/** What the archive dialog renders for one archive + filter state. */
export interface ArchivePage<T extends ArchiveCard> {
  /** The cards on this page, in render order. */
  items: T[]
  /** Matching cards BEFORE the page window (the count line). */
  total: number
  /** The clamped 1-based page number that was rendered. */
  page: number
  /** Total pages (at least 1, even for an empty archive). */
  pageCount: number
  /** Cards per page (ARCHIVE_PAGE_SIZE). */
  pageSize: number
  /** Every tag in the archive (unfiltered) with its card count. */
  tags: TagCount[]
  /** True when a query or tag narrows the archive. */
  narrowed: boolean
}

/** Locale-independent string ordering (deterministic across machines). */
function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * Order archived cards: most recently touched first.
 *
 * `updatedAt` decides, `createdAt` breaks a same-millisecond tie, and the id
 * makes the order total so a re-render cannot reshuffle equal cards and move
 * the reader's focus target.
 * @param cards - the archived cards as served by the host route.
 * @returns a new array; the input is never mutated.
 */
export function sortArchivedCards<T extends ArchiveCard>(cards: readonly T[]): T[] {
  return [...cards].sort((left, right) => {
    const byUpdated = right.updatedAt - left.updatedAt
    if (byUpdated !== 0) return byUpdated
    const byCreated = right.createdAt - left.createdAt
    if (byCreated !== 0) return byCreated
    return compareText(left.id, right.id)
  })
}

/**
 * Apply the tag + query filters (the archive has no status filter: every
 * archived card is Done history).
 * @param cards - any archived-card list.
 * @param filters - current filter state.
 * @returns the matching cards in render order, input order preserved.
 */
export function filterArchivedCards<T extends ArchiveCard>(cards: readonly T[], filters: ArchiveFilters): T[] {
  return sortArchivedCards(cards).filter(card =>
    (filters.tag === undefined || card.tags.includes(filters.tag))
    && cardMatchesQuery(card, filters.query))
}

/**
 * Number of pages for a matching-card count (always at least 1).
 * @param total - matching cards.
 */
export function archivePageCount(total: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / ARCHIVE_PAGE_SIZE))
}

/**
 * Clamp a requested page into the rendered range. Pages are 1-based; a page
 * that no longer exists (a filter shrank the result set) falls back to the
 * nearest real page instead of rendering an empty window.
 * @param page - the requested page (may be 0, negative, NaN, or past the end).
 * @param pageCount - the page count from {@link archivePageCount}.
 */
export function clampArchivePage(page: number, pageCount: number): number {
  const requested = Number.isFinite(page) ? Math.trunc(page) : 1
  return Math.min(Math.max(1, requested), Math.max(1, pageCount))
}

/**
 * Build the archive dialog's render model: order, filter, then window one page.
 * @param cards - the archived cards as served by the host route.
 * @param filters - current filter state.
 * @param page - requested 1-based page (clamped).
 */
export function buildArchiveView<T extends ArchiveCard>(
  cards: readonly T[],
  filters: ArchiveFilters,
  page: number,
): ArchivePage<T> {
  const matching = filterArchivedCards(cards, filters)
  const pageCount = archivePageCount(matching.length)
  const current = clampArchivePage(page, pageCount)
  const start = (current - 1) * ARCHIVE_PAGE_SIZE
  return {
    items: matching.slice(start, start + ARCHIVE_PAGE_SIZE),
    total: matching.length,
    page: current,
    pageCount,
    pageSize: ARCHIVE_PAGE_SIZE,
    tags: collectTags(cards),
    narrowed: filters.query.trim() !== '' || filters.tag !== undefined,
  }
}
