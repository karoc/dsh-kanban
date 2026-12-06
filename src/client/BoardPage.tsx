/**
 * The kanban board page: the keyed occupant of the global "main" panel
 * (sidebar.panellist entry + main slot) — not an overlay of its own.
 *
 * Reads the workspace's KANBAN.json through the host webServer route
 * (GET/POST /kanban/api) and renders three columns (todo / in_progress / done)
 * with per-card status moves, delete, and an add composer. Interactive controls
 * use @deepseek-ai/dsh-client-ui-primitives (Button, Input, Menu, Pill, icons)
 * so the page matches the native DSH look; only layout lives in the plugin's
 * own token-based styles.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode, Ref } from 'react'
import {
  Button,
  IconArchiveOutlineRegular,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular,
  IconEditOutlineRegular,
  IconGoalOutlineRegular,
  IconInspectOutlineRegular,
  IconListPenOutlineRegular,
  IconPlusOutlineRegular,
  IconQueueOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconThinkOutlineRegular,
  IconTrashOutlineRegular,
  IconWarningOutlineRegular,
  Input,
  Menu,
  Modal,
  Pill,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { BoardKey } from './locales.ts'
import {
  buildArchiveCardUpdate,
  buildCardUpdate,
  cardCloseIntent,
  draftFromCard,
  isArchiveDraftDirty,
  isBlankTitle,
  isDraftDirty,
} from './card-edit.ts'
import type { ArchiveCardUpdate, CardEditDraft, CardEditUpdate, CardSaveResult } from './card-edit.ts'
import { buildArchiveView } from './archive-view.ts'
import {
  DONE_PAGE_SIZE,
  EMPTY_FILTERS,
  STATUS_ORDER,
  buildBoardView,
  sortCards,
} from './board-view.ts'
import type { BoardFilters, CardStatus, StatusFilter } from './board-view.ts'

/** One card as served by the host route. */
export interface BoardCardView {
  id: string
  title: string
  description?: string
  summary?: string
  rationale?: string
  rejected?: string
  sourceSessionId?: string
  status: 'todo' | 'in_progress' | 'done'
  tags: string[]
  createdAt: number
  updatedAt: number
}

/** The full board payload returned by GET/POST /kanban/api. */
export interface BoardViewPayload {
  path: string
  cards: BoardCardView[]
  counts: { todo: number; inProgress: number; done: number }
  archived?: { count: number; path: string }
}

/** The archive view returned by GET /kanban/archive?cwd=. */
export interface ArchiveViewPayload {
  /** Absolute path of the .agents/notes/archive.json document. */
  path: string
  /** Every archived card, insertion order (the dialog orders them for display). */
  archived: BoardCardView[]
  /** Number of archived cards. */
  count: number
}

/**
 * Wire request body for POST /kanban/archive. Only `update` exists: the route
 * has no restore/delete/re-archive op, and `status`, `id`, `createdAt` and
 * `updatedAt` are rejected by the host, so the client never sends them.
 */
export interface ArchiveMutationBody {
  cwd: string
  op: 'update'
  id: string
  title?: string
  description?: string
  summary?: string
  rationale?: string
  rejected?: string
  tags?: string[]
}

/** Wire mutation request body shared by every POST op. */
export interface BoardMutationBody {
  cwd: string
  op: 'add' | 'update' | 'remove'
  id?: string
  title?: string
  description?: string
  summary?: string
  rationale?: string
  rejected?: string
  status?: BoardCardView['status']
  tags?: string[]
}

/** One mutation without the workspace root; `cwd` is added at send time. */
export type BoardMutation = Omit<BoardMutationBody, 'cwd'>

/** Injected api face of the board page (over fetch /kanban/api). */
export interface BoardApi {
  /** GET the board for a workspace. */
  get: (cwd: string) => Promise<BoardViewPayload>
  /** POST one mutation and resolve with the fresh board. */
  mutate: (body: BoardMutationBody) => Promise<BoardViewPayload>
  /** GET one workspace's archive (the Web repair surface for done history). */
  getArchive: (cwd: string) => Promise<ArchiveViewPayload>
  /** POST one archived-card edit and resolve with the fresh archive. */
  updateArchive: (body: ArchiveMutationBody) => Promise<ArchiveViewPayload>
  /** GET the effective Agent Note spec for a workspace. */
  getSpec: (cwd: string) => Promise<NoteSpecView>
  /** POST spec overrides for a workspace. */
  setSpec: (cwd: string, body: NoteSpecMutation) => Promise<NoteSpecView>
}

/** The effective Agent Note spec as served by the host. */
export interface NoteSpecView {
  specVersion: number
  pluginSpecVersion: number
  noteClasses: string[]
  noteFormat: string
  nonTrivialDefinition: string
  hasOverrides: boolean
  overridesPath: string
}

/** One spec override mutation. */
export interface NoteSpecMutation {
  noteClasses?: string[]
  noteFormat?: string
  nonTrivialDefinition?: string
  acknowledgeSpecVersion?: number
}

/** The resolved workspace for this board view. */
export interface BoardWorkspace {
  /** Stable workspace id (dsh WorkspaceId). */
  workspaceId: string
  /** Absolute workspace root where KANBAN.json lives. */
  cwd: string
  /** Short display title (path basename). */
  title: string
}

/** Props delivered by the slot outlet: the api + workspace resolve + copy. */
export interface BoardPageProps {
  api: BoardApi
  /** The initially selected workspace (current session's workspace, if any). */
  workspace: BoardWorkspace | undefined
  /** Every workspace the user can switch the board to. */
  workspaces: readonly BoardWorkspace[]
  onClose: () => void
  t: (key: BoardKey, params?: Record<string, string>) => string
  /** Jump to the session that created a card (locate the handling session). */
  openSession?: (sessionId: string) => void
}

/** The columns, in render order (the view model owns the ordering rules). */
const STATUSES = STATUS_ORDER

/** The status chips of the filter bar, including the "every column" option. */
const STATUS_FILTERS: readonly StatusFilter[] = ['all', ...STATUS_ORDER]

/** Status label for a board status (locale-aware). */
function statusLabel(status: BoardCardView['status'], t: BoardPageProps['t']): string {
  if (status === 'todo') return t('statusTodo')
  if (status === 'in_progress') return t('statusInProgress')
  return t('statusDone')
}

/** Compact local timestamp (YYYY-MM-DD HH:mm) for card meta lines. */
function formatTime(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** The three Agent-Note-style what/why/rejected field names. */
type CardQualityField = 'summary' | 'rationale' | 'rejected'

/**
 * Which of the three what/why/rejected fields a card is missing — a local
 * mirror of the host's missingCardFields (kept here so the client bundle never
 * imports the node-side board-core): every card needs rationale (why); a done
 * card must carry all three so the next session can pick it up without asking.
 */
function missingCardFields(card: BoardCardView): CardQualityField[] {
  const missing: CardQualityField[] = []
  if (card.rationale === undefined || card.rationale.trim() === '') missing.push('rationale')
  if (card.status === 'done') {
    if (card.summary === undefined || card.summary.trim() === '') missing.push('summary')
    if (card.rejected === undefined || card.rejected.trim() === '') missing.push('rejected')
  }
  return missing
}

/** Localized field label for a quality-field name. */
function qualityFieldLabel(field: CardQualityField, t: BoardPageProps['t']): string {
  if (field === 'summary') return t('fieldSummary')
  if (field === 'rationale') return t('fieldRationale')
  return t('fieldRejected')
}

/** Second-resolution timestamp for the header's live auto-refresh indicator. */
function formatTimeWithSeconds(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${formatTime(epochMs)}:${pad(date.getSeconds())}`
}

/** The board page component (the board global panel's `main`-slot occupant). */
export function BoardPage({ api, workspace, workspaces, onClose, t, openSession }: BoardPageProps) {
  const [cards, setCards] = useState<BoardCardView[]>([])
  const [path, setPath] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>(undefined)
  const [lastUpdated, setLastUpdated] = useState<number | undefined>(undefined)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftSummary, setDraftSummary] = useState('')
  const [draftRationale, setDraftRationale] = useState('')
  const [draftRejected, setDraftRejected] = useState('')
  const [archivedNotice, setArchivedNotice] = useState<{ count: number; path: string } | undefined>(undefined)
  // Archive dialog (done-history repair surface). The dialog is rendered only
  // while open so its local filter/page state resets naturally; the data and
  // the in-flight guard live here because the page owns the workspace.
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [archiveView, setArchiveView] = useState<ArchiveViewPayload | undefined>(undefined)
  const [archiveLoading, setArchiveLoading] = useState(false)
  const [archiveError, setArchiveError] = useState<string | undefined>(undefined)
  // The ONE open live-board detail dialog. Owned here rather than by Card:
  // changing a card's status moves it to another column, which unmounts that
  // card's subtree — a Card-owned dialog would close (and drop its draft)
  // exactly when the user saves a status change. The card is looked up by id
  // from the current board, so the dialog follows the card across columns.
  const [detail, setDetail] = useState<{ id: string; editing: boolean } | undefined>(undefined)
  // Plain-text status for actions that remove content (e.g. a deleted card):
  // announced through a role=status live region, then cleared after a few
  // seconds. The user's focus is moved to the composer by removeCard.
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false)
  // View controls: a free-text query, which columns are visible, the selected
  // tag, and how many done pages are open. The rules that turn these into what
  // the page renders live in board-view.ts, where `node --test` asserts them.
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [tagFilter, setTagFilter] = useState<string | undefined>(undefined)
  const [donePages, setDonePages] = useState(1)
  // The selected workspace: starts at the current session's workspace, and the
  // user can switch to any registered workspace.
  const [selectedWorkspace, setSelectedWorkspace] = useState<BoardWorkspace | undefined>(workspace)
  // Content signature of the last rendered board (sorted cards serialized).
  // The background poll skips setState entirely when it matches, so an
  // unchanged board leaves the DOM — and the user's scroll position — intact.
  const lastSignature = useRef<string | null>(null)
  // Monotonic fetch sequence + the cwd the view currently belongs to. A slow
  // response for a previous workspace must never paint under the new picker.
  const requestSeq = useRef(0)
  const cwdRef = useRef<string | undefined>(undefined)
  // Archive reads/writes carry their own sequence: a slow GET/POST for the
  // previous workspace must never paint its cards (or its error) on the new one.
  const archiveSeq = useRef(0)
  // Stable focus target for the archive entry: Modal restores focus itself, but
  // the explicit park keeps the contract true even when the close path races
  // the modal's own restoration.
  const archiveButtonRef = useRef<HTMLButtonElement>(null)
  // True while a card detail is in edit mode. The background poll is paused
  // while it is set, so a refresh that lands mid-edit cannot replace the card
  // the user is editing. (The draft itself lives in CardDetail; pausing keeps
  // the contract explicit instead of relying on that implementation detail.)
  const editingRef = useRef(false)
  const handleEditingChange = useCallback((editing: boolean): void => {
    editingRef.current = editing
  }, [])
  // Stable focus targets for a11y: after a workspace switch the old dialog and
  // its card unmount, so focus must land on the workspace picker (not <body>);
  // after a delete it lands on the add composer.
  const workspaceButtonRef = useRef<HTMLButtonElement>(null)
  const composerInputRef = useRef<HTMLInputElement>(null)
  // Tracks the workspace the focus effect has already seen. A plain "skip the
  // first run" boolean breaks under React StrictMode (setup -> cleanup ->
  // setup), which would steal focus on the initial mount.
  const previousCwdRef = useRef<{ initialized: boolean; cwd: string | undefined }>({ initialized: false, cwd: undefined })

  const cwd = selectedWorkspace?.cwd
  cwdRef.current = cwd

  const refresh = useCallback(async (opts?: { silent?: boolean }): Promise<void> => {
    if (cwd === undefined) return
    const seq = ++requestSeq.current
    const silent = opts?.silent ?? false
    if (!silent) {
      setLoading(true)
      setError(undefined)
    }
    try {
      const board = await api.get(cwd)
      if (seq !== requestSeq.current) return
      // A silent poll that was already in flight when an edit opened must not
      // paint: the detail dialog stays stable until the edit is saved/cancelled.
      if (silent && editingRef.current) return
      const sorted = sortCards(board.cards)
      const signature = JSON.stringify(sorted)
      // Every successful fetch (silent or not) marks the header "auto-refreshed
      // at …" so the poll's liveness is visible without a manual refresh.
      setLastUpdated(Date.now())
      // A silent poll that sees no change must not touch the card state: even
      // with stable keys, swapping the array reference plus a loading flash
      // would churn the list DOM and drop the reading position mid-scroll.
      // Cards are memoized, so an unchanged poll re-renders only the header.
      if (silent && lastSignature.current === signature) return
      lastSignature.current = signature
      setCards(sorted)
      setPath(board.path)
    } catch (cause) {
      // Silent failures keep the current view — a stale board beats wiping
      // the cards the user is reading because one background poll hiccuped.
      if (!silent) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [api, cwd])

  // (Re)load whenever the workspace changes; the page mounts per open.
  useEffect(() => {
    // Workspace switch: the previous board's signature/notice must not leak.
    lastSignature.current = null
    setArchivedNotice(undefined)
    // Filters are per board, not global: a query typed for one workspace's
    // cards would silently hide everything in the next one.
    setQuery('')
    setStatusFilter('all')
    setTagFilter(undefined)
    setDonePages(1)
    // A workspace switch cancels any edit state: the old board's detail dialog
    // must not survive into the new workspace (cards are keyed by workspace id
    // too, so the Card unmounts; this is the defensive belt).
    editingRef.current = false
    // The archive belongs to the workspace too: invalidate any in-flight read,
    // drop the previous workspace's archive + error, and close the dialog. A
    // late GET/POST for the old workspace is ignored by the sequence guard.
    archiveSeq.current += 1
    setArchiveOpen(false)
    setArchiveView(undefined)
    setArchiveError(undefined)
    setArchiveLoading(false)
    // The live detail belongs to the workspace too: the card ids of the old
    // board mean nothing here, and its dialog must not survive the switch.
    setDetail(undefined)
    void refresh()
  }, [refresh])

  // A workspace switch unmounts the open detail dialog (cards are keyed by
  // workspace), and Modal's return-focus target disappears with it. Park focus
  // on the workspace picker, a stable control inside the board.
  useEffect(() => {
    const previous = previousCwdRef.current
    previousCwdRef.current = { initialized: true, cwd }
    if (!previous.initialized || previous.cwd === cwd) return
    const frame = requestAnimationFrame(() => { workspaceButtonRef.current?.focus() })
    return () => cancelAnimationFrame(frame)
  }, [cwd])

  // Clear the transient removal notice after it has been announced.
  useEffect(() => {
    if (notice === undefined) return
    const timer = setTimeout(() => { setNotice(undefined) }, 5000)
    return () => clearTimeout(timer)
  }, [notice])

  // Auto-refresh while open: the model or another session may write the board
  // at any time. Runs silently — the signature diff above skips setState when
  // nothing changed, so this never disturbs what the user is reading.
  useEffect(() => {
    const timer = setInterval(() => {
      // Editing pauses the poll: a background refresh must never move the card
      // (or its read view) under an open draft.
      if (editingRef.current) return
      void refresh({ silent: true })
    }, 15000)
    return () => clearInterval(timer)
  }, [refresh])

  const applyMutation = useCallback(async (body: BoardMutation): Promise<boolean> => {
    if (cwd === undefined) return false
    setError(undefined)
    try {
      const board = await api.mutate({ ...body, cwd })
      // The user may have switched workspaces while the POST was in flight.
      if (cwdRef.current !== cwd) return false
      setCards(sortCards(board.cards))
      setPath(board.path)
      setArchivedNotice(board.archived)
      return true
    } catch (cause) {
      // The user may have switched workspaces while the POST was in flight;
      // that old workspace's error must not paint on the new board either.
      if (cwdRef.current !== cwd) return false
      setError(cause instanceof Error ? cause.message : String(cause))
      return false
    }
  }, [api, cwd])

  /**
   * Save one card edit through the same POST /kanban/api {op:'update'} route
   * the rest of the page uses. The workspace is captured at call time: if the
   * user switches before the response lands, the result is reported as
   * cancelled and nothing is painted on the new board.
   */
  const saveCardEdit = useCallback(async (id: string, update: CardEditUpdate): Promise<CardSaveResult> => {
    if (cwd === undefined) return { ok: false, error: 'kanban: no workspace selected' }
    try {
      const board = await api.mutate({ cwd, op: 'update', id, ...update })
      if (cwdRef.current !== cwd) return { ok: false, error: '', cancelled: true }
      const sorted = sortCards(board.cards)
      lastSignature.current = JSON.stringify(sorted)
      setCards(sorted)
      setPath(board.path)
      setArchivedNotice(board.archived)
      return { ok: true }
    } catch (cause) {
      if (cwdRef.current !== cwd) return { ok: false, error: '', cancelled: true }
      return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
    }
  }, [api, cwd])

  /** Open one live card's detail; the page owns the single dialog. */
  const openDetail = useCallback((card: BoardCardView): void => {
    setDetail({ id: card.id, editing: false })
  }, [])

  /** Close the live detail dialog (the dialog itself owns draft confirmation). */
  const closeDetail = useCallback((): void => {
    setDetail(undefined)
  }, [])

  /**
   * Load the current workspace's archive through GET /kanban/archive.
   *
   * A broken archive document (invalid JSON / unrecognized shape) fails loud on
   * the host; this side then clears the view and shows the error instead of a
   * half-rendered list. The sequence + cwd guards mean a response from a
   * previous workspace can never paint on the new one.
   */
  const loadArchive = useCallback(async (): Promise<void> => {
    if (cwd === undefined) return
    const seq = ++archiveSeq.current
    setArchiveLoading(true)
    setArchiveError(undefined)
    try {
      const view = await api.getArchive(cwd)
      if (seq !== archiveSeq.current || cwdRef.current !== cwd) return
      setArchiveView(view)
    } catch (cause) {
      if (seq !== archiveSeq.current || cwdRef.current !== cwd) return
      // Fail loud and render nothing: an unreadable archive must not look like
      // an empty one, and must never show a partially parsed card list.
      setArchiveView(undefined)
      setArchiveError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (seq === archiveSeq.current) setArchiveLoading(false)
    }
  }, [api, cwd])

  const openArchive = useCallback((): void => {
    setArchiveOpen(true)
    setArchiveView(undefined)
    setArchiveError(undefined)
    void loadArchive()
  }, [loadArchive])

  const closeArchive = useCallback((): void => {
    setArchiveOpen(false)
    // Modal's own return-focus targets the invoking control; this explicit park
    // keeps the same guarantee when a close path lands outside that mechanism.
    requestAnimationFrame(() => { archiveButtonRef.current?.focus() })
  }, [])

  /**
   * Persist one archived-card edit through POST /kanban/archive {op:'update'}.
   * The workspace is captured at call time: a save that resolves after the user
   * switched workspaces is reported as cancelled and paints nothing.
   */
  const saveArchiveEdit = useCallback(async (id: string, update: ArchiveCardUpdate): Promise<CardSaveResult> => {
    if (cwd === undefined) return { ok: false, error: 'kanban: no workspace selected' }
    try {
      const view = await api.updateArchive({ cwd, op: 'update', id, ...update })
      if (cwdRef.current !== cwd) return { ok: false, error: '', cancelled: true }
      // The fresh archive is authoritative: the list (and the open detail, whose
      // card is looked up by id) re-renders from it.
      setArchiveView(view)
      return { ok: true }
    } catch (cause) {
      if (cwdRef.current !== cwd) return { ok: false, error: '', cancelled: true }
      return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
    }
  }, [api, cwd])

  const addCard = useCallback((): void => {
    const title = draftTitle.trim()
    if (title === '' || cwd === undefined) return
    void (async () => {
      const ok = await applyMutation({
        op: 'add',
        title,
        ...draftSummary.trim() !== '' ? { summary: draftSummary.trim() } : {},
        ...draftRationale.trim() !== '' ? { rationale: draftRationale.trim() } : {},
        ...draftRejected.trim() !== '' ? { rejected: draftRejected.trim() } : {},
      })
      // Keep the typed card on failure (locked/invalid board): clearing the
      // drafts before the POST resolves silently destroyed the user's text.
      if (!ok) return
      setDraftTitle('')
      setDraftSummary('')
      setDraftRationale('')
      setDraftRejected('')
    })()
  }, [applyMutation, cwd, draftTitle, draftSummary, draftRationale, draftRejected])

  const moveCard = useCallback((id: string, status: BoardCardView['status']): void => {
    void applyMutation({ op: 'update', id, status })
  }, [applyMutation])

  const removeCard = useCallback((id: string, title: string): void => {
    void (async () => {
      const ok = await applyMutation({ op: 'remove', id })
      if (!ok) return
      // Announce the removal and park focus on a stable control: the card and
      // the confirm Modal's invoking button are both gone, so Modal's own
      // return-focus target no longer exists.
      setNotice(t('cardRemoved', { title }))
      requestAnimationFrame(() => { composerInputRef.current?.focus() })
    })()
  }, [applyMutation, t])

  const filters = useMemo<BoardFilters>(
    () => ({ query, status: statusFilter, tag: tagFilter }),
    [query, statusFilter, tagFilter],
  )
  // One pass over the board per state change: order, filter, group, then window
  // the done column. Cheap at the audited 108 cards, and memoized so a 15 s
  // background poll that changed nothing does not rebuild it.
  const view = useMemo(() => buildBoardView(cards, filters, donePages), [cards, filters, donePages])
  // Resolve the open detail by id from the CURRENT cards, never from the
  // filtered view: a status change to another column, a filter change, or a
  // background poll must not close the dialog the user is reading/editing.
  const liveDetailCard = detail === undefined
    ? undefined
    : cards.find(card => card.id === detail.id)
  // A changed filter gets its own done window (page 1), or the previous page
  // count would make the new result set start scrolled past its first page.
  useEffect(() => { setDonePages(1) }, [query, statusFilter, tagFilter])
  const toggleTag = useCallback((tag: string): void => {
    setTagFilter(current => current === tag ? undefined : tag)
  }, [])
  const clearFilters = useCallback((): void => {
    setQuery('')
    setStatusFilter('all')
    setTagFilter(undefined)
  }, [])
  // Column count for the grid: one column when filtered to a single status.
  const columns = statusFilter === 'all' ? STATUSES : [statusFilter]
  // Cards matched by the visible columns — drives the "no matches" hint.
  const visibleMatches = columns.reduce((total, status) => total + view.totals[status], 0)

  // No workspace selected yet — if any are registered, let the user pick one;
  // otherwise show the empty hint.
  if (selectedWorkspace === undefined) {
    return (
      <div className="kb-panel">
        <BoardHeader onClose={onClose} t={t} />
        <div className="kb-body">
          {workspaces.length > 0 ? (
            <WorkspacePicker
              workspaces={workspaces}
              selected={undefined}
              open={workspacePickerOpen}
              onToggle={() => setWorkspacePickerOpen(v => !v)}
              onSelect={ws => { setSelectedWorkspace(ws); setWorkspacePickerOpen(false) }}
              t={t}
              buttonRef={workspaceButtonRef}
            />
          ) : (
            <p className="kb-empty" role="status">{t('noWorkspace')}</p>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="kb-panel" data-testid="kanban-page">
      <BoardHeader onClose={onClose} t={t} path={path} lastUpdated={lastUpdated} onRefresh={() => { void refresh() }} />
      <div className="kb-body">
        {workspaces.length > 0 && (
          <WorkspacePicker
            workspaces={workspaces}
            selected={selectedWorkspace}
            open={workspacePickerOpen}
            onToggle={() => setWorkspacePickerOpen(v => !v)}
            onSelect={ws => { setSelectedWorkspace(ws); setWorkspacePickerOpen(false) }}
            t={t}
            buttonRef={workspaceButtonRef}
          />
        )}
        {error !== undefined && <p className="kb-error" role="alert">{error}</p>}
        {/* Permanently mounted: an auto-archive mutates the text of an existing
            polite live region, which is what screen readers announce. Mounting
            the region only when the notice exists made that announcement
            unreliable (some readers skip a freshly inserted role=status). While
            empty it is clipped to 1px, never display:none, so it stays in the
            accessibility tree before the first announcement. */}
        <p className="kb-archived" role="status" aria-live="polite" aria-atomic="true">
          {archivedNotice === undefined
            ? ''
            : t('archivedNotice', { count: String(archivedNotice.count), path: archivedNotice.path })}
        </p>
        {/* Mounted permanently so a text update announces; :empty clips it to
            1px (not display:none) so the region exists before its first text. */}
        <p className="kb-archived kb-notice" role="status" aria-live="polite" aria-atomic="true">
          {notice ?? ''}
        </p>
        {loading
          ? <p className="kb-loading" role="status" aria-live="polite">{t('loading')}</p>
          : (
            <>
              <div className="kb-toolbar">
                <Input
                  className="kb-toolbar-search"
                  value={query}
                  placeholder={t('searchPlaceholder')}
                  aria-label={t('searchPlaceholder')}
                  onChange={event => setQuery(event.target.value)}
                />
                <div className="kb-toolbar-filters" role="group" aria-label={t('filterStatusLabel')}>
                  {STATUS_FILTERS.map(filter => (
                    <Pill
                      key={filter}
                      active={statusFilter === filter}
                      aria-pressed={statusFilter === filter}
                      onClick={() => setStatusFilter(filter)}
                    >
                      {filter === 'all' ? t('filterAll') : statusLabel(filter, t)}
                    </Pill>
                  ))}
                </div>
                {tagFilter !== undefined && (
                  <Pill active aria-pressed onClick={() => toggleTag(tagFilter)} title={t('filterClearTag')}>
                    #{tagFilter} ×
                  </Pill>
                )}
                {(view.narrowed || statusFilter !== 'all') && (
                  <Button variant="ghost" size="sm" onClick={clearFilters}>{t('filterClear')}</Button>
                )}
                {/* The archive is a repair surface for done history: a visible,
                    focusable toolbar control with a name that says what it opens
                    (not an icon-only affordance). */}
                <Button
                  ref={archiveButtonRef}
                  variant="outline"
                  size="sm"
                  className="kb-toolbar-archive"
                  icon={<IconArchiveOutlineRegular />}
                  aria-label={t('archiveOpenAria')}
                  onClick={openArchive}
                >
                  {t('archiveOpen')}
                </Button>
              </div>
              <div className={`kb-columns${statusFilter === 'all' ? '' : ' kb-columns-single'}`}>
                {columns.map(status => (
                  <section key={status} className="kb-column" data-status={status}>
                    <div className="kb-column-head">
                      <span className={`kb-dot kb-dot-${status}`} />
                      <h3 className="kb-column-title">{statusLabel(status, t)}</h3>
                      <span className="kb-column-count">{t('counts', { n: String(view.totals[status]) })}</span>
                    </div>
                    <div className="kb-column-cards">
                      {view.groups[status].map(card => (
                        <Card
                          // Keyed by workspace too: a workspace switch unmounts
                          // the old cards, closing any open detail dialog and
                          // dropping its in-flight edit draft.
                          key={`${selectedWorkspace.workspaceId}:${card.id}`}
                          card={card}
                          t={t}
                          onMove={moveCard}
                          onRemove={removeCard}
                          onOpenSession={openSession}
                          onTagClick={toggleTag}
                          activeTag={tagFilter}
                          onOpenDetail={openDetail}
                        />
                      ))}
                    </div>
                    {status === 'done' && view.totals.done > DONE_PAGE_SIZE && (
                      <div className="kb-column-foot">
                        <p className="kb-column-foot-note">
                          {t('doneShowing', {
                            shown: String(view.groups.done.length),
                            total: String(view.totals.done),
                          })}
                        </p>
                        {view.doneHidden > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDonePages(pages => pages + 1)}
                          >
                            {t('loadMore', { n: String(view.doneHidden) })}
                          </Button>
                        )}
                      </div>
                    )}
                  </section>
                ))}
              </div>
              {/* One detail dialog for the whole board, outside the column
                  subtrees: a status change moves the Card between columns, and
                  a Card-owned dialog unmounted with it. Rendering it here keeps
                  the dialog (and an in-place edit draft) mounted, and focus can
                  return to Edit after the save. */}
              {liveDetailCard !== undefined && detail !== undefined && (
                <CardDetail
                  card={liveDetailCard}
                  t={t}
                  open
                  initialEditing={detail.editing}
                  onClose={closeDetail}
                  onOpenSession={openSession}
                  onSave={saveCardEdit}
                  onEditingChange={handleEditingChange}
                />
              )}
              {cards.length === 0 && <p className="kb-empty" role="status" aria-live="polite">{t('empty')}</p>}
              {cards.length > 0 && visibleMatches === 0 && (
                <p className="kb-empty" role="status" aria-live="polite">{t('noMatches')}</p>
              )}
              <div className="kb-composer">
                <div className="kb-composer-row">
                  <Input
                    ref={composerInputRef}
                    className="kb-composer-field"
                    value={draftTitle}
                    placeholder={t('addPlaceholder')}
                    onChange={event => setDraftTitle(event.target.value)}
                    onKeyDown={event => {
                      // Enter also commits an IME composition (Chinese input):
                      // creating the card from partial text loses it.
                      if (event.key !== 'Enter') return
                      const native = event.nativeEvent as KeyboardEvent
                      if (native.isComposing || native.keyCode === 229) return
                      addCard()
                    }}
                    aria-label={t('addPlaceholder')}
                  />
                  <Button
                    variant="primary"
                    size="md"
                    icon={<IconPlusOutlineRegular />}
                    disabled={draftTitle.trim() === ''}
                    onClick={addCard}
                  >
                    {t('add')}
                  </Button>
                </div>
                <div className="kb-composer-fields">
                  <label className="kb-composer-field-col">
                    <span className="kb-composer-field-label">{t('fieldSummary')}</span>
                    <textarea
                      className="kb-composer-field-input"
                      rows={3}
                      value={draftSummary}
                      placeholder={t('addSummaryPlaceholder')}
                      onChange={event => setDraftSummary(event.target.value)}
                    />
                  </label>
                  <label className="kb-composer-field-col">
                    <span className="kb-composer-field-label">{t('fieldRationale')}</span>
                    <textarea
                      className="kb-composer-field-input"
                      rows={3}
                      value={draftRationale}
                      placeholder={t('addRationalePlaceholder')}
                      onChange={event => setDraftRationale(event.target.value)}
                    />
                  </label>
                  <label className="kb-composer-field-col">
                    <span className="kb-composer-field-label">{t('fieldRejected')}</span>
                    <textarea
                      className="kb-composer-field-input"
                      rows={3}
                      value={draftRejected}
                      placeholder={t('addRejectedPlaceholder')}
                      onChange={event => setDraftRejected(event.target.value)}
                    />
                  </label>
                </div>
              </div>
              {cwd !== undefined && <NoteSpecEditor api={api} cwd={cwd} t={t} />}
              {archiveOpen && (
                <ArchiveDialog
                  t={t}
                  view={archiveView}
                  loading={archiveLoading}
                  error={archiveError}
                  onClose={closeArchive}
                  onRetry={() => { void loadArchive() }}
                  onSave={saveArchiveEdit}
                  onEditingChange={handleEditingChange}
                  onOpenSession={openSession}
                />
              )}
            </>
          )}
      </div>
    </div>
  )
}

/** The Agent Note spec editor: editable overrides + upstream source + update warning. */
function NoteSpecEditor(props: { api: BoardApi; cwd: string; t: BoardPageProps['t'] }) {
  const { api, cwd, t } = props
  const [open, setOpen] = useState(false)
  const [spec, setSpec] = useState<NoteSpecView | undefined>(undefined)
  const [classesDraft, setClassesDraft] = useState('')
  const [formatDraft, setFormatDraft] = useState('')
  const [definitionDraft, setDefinitionDraft] = useState('')
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const load = useCallback(async (): Promise<void> => {
    try {
      const view = await api.getSpec(cwd)
      setSpec(view)
      setClassesDraft(view.noteClasses.join(', '))
      setFormatDraft(view.noteFormat)
      setDefinitionDraft(view.nonTrivialDefinition)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [api, cwd])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  const save = useCallback(async (): Promise<void> => {
    setError(undefined)
    setSaved(false)
    try {
      const classes = classesDraft.split(',').map(s => s.trim()).filter(s => s !== '')
      const view = await api.setSpec(cwd, {
        noteClasses: classes,
        noteFormat: formatDraft,
        nonTrivialDefinition: definitionDraft,
        acknowledgeSpecVersion: spec?.pluginSpecVersion,
      })
      setSpec(view)
      setSaved(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [api, cwd, classesDraft, formatDraft, definitionDraft, spec?.pluginSpecVersion])

  const reset = useCallback(async (): Promise<void> => {
    setError(undefined)
    setSaved(false)
    try {
      // Empty overrides = defaults; acknowledge current plugin version.
      const view = await api.setSpec(cwd, {
        noteClasses: [],
        noteFormat: '',
        nonTrivialDefinition: '',
        acknowledgeSpecVersion: spec?.pluginSpecVersion,
      })
      setSpec(view)
      setClassesDraft(view.noteClasses.join(', '))
      setFormatDraft(view.noteFormat)
      setDefinitionDraft(view.nonTrivialDefinition)
      setSaved(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [api, cwd, spec?.pluginSpecVersion])

  const needsUpdateWarning = spec !== undefined
    && spec.hasOverrides
    && spec.specVersion !== spec.pluginSpecVersion

  return (
    <section className="kb-spec">
      {/* The panel only exists while expanded, so aria-controls is only
          declared while there is a real target: a collapsed disclosure that
          references a missing id is an ARIA violation (some AT treat the
          dangling reference as the control being unavailable). */}
      <button
        type="button"
        className="kb-spec-toggle"
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        aria-controls={open ? 'kb-spec-panel' : undefined}
      >
        <span>{t('specTitle')}</span>
        {spec !== undefined && spec.hasOverrides && <span className="kb-spec-active">{t('specOverrideActive')}</span>}
      </button>
      {open && (
        <div className="kb-spec-body" id="kb-spec-panel">
          {needsUpdateWarning && spec !== undefined && (
            <p className="kb-spec-warning">{t('specUpdateWarning', { plugin: String(spec.pluginSpecVersion), current: String(spec.specVersion) })}</p>
          )}
          <p className="kb-spec-intro">{t('specIntro')}</p>
          <div className="kb-spec-label">
            <label htmlFor="kb-spec-classes">{t('specClassesLabel')}</label>
            <textarea
              id="kb-spec-classes"
              className="kb-spec-input"
              rows={2}
              value={classesDraft}
              aria-describedby="kb-spec-classes-source"
              onChange={event => setClassesDraft(event.target.value)}
            />
            <span className="kb-spec-source" id="kb-spec-classes-source">{t('specClassesSource')}</span>
          </div>
          <div className="kb-spec-label">
            <label htmlFor="kb-spec-format">{t('specFormatLabel')}</label>
            <textarea
              id="kb-spec-format"
              className="kb-spec-input kb-spec-monospace"
              rows={8}
              value={formatDraft}
              aria-describedby="kb-spec-format-source"
              onChange={event => setFormatDraft(event.target.value)}
            />
            <span className="kb-spec-source" id="kb-spec-format-source">{t('specFormatSource')}</span>
          </div>
          <div className="kb-spec-label">
            <label htmlFor="kb-spec-definition">{t('specDefinitionLabel')}</label>
            <textarea
              id="kb-spec-definition"
              className="kb-spec-input"
              rows={4}
              value={definitionDraft}
              aria-describedby="kb-spec-definition-source"
              onChange={event => setDefinitionDraft(event.target.value)}
            />
            <span className="kb-spec-source" id="kb-spec-definition-source">{t('specDefinitionSource')}</span>
          </div>
          {error !== undefined && <p className="kb-error" role="alert">{error}</p>}
          {saved && <p className="kb-spec-saved" role="status" aria-live="polite">{t('specSaved')}</p>}
          <div className="kb-spec-actions">
            <Button variant="primary" size="sm" onClick={() => { void save() }}>{t('specSave')}</Button>
            <Button variant="ghost" size="sm" onClick={() => { void reset() }}>{t('specReset')}</Button>
          </div>
          {spec !== undefined && <p className="kb-spec-source">{t('specOverridesFile', { path: spec.overridesPath })}</p>}
        </div>
      )}
    </section>
  )
}

/** Workspace switcher: a Menu listing every registered workspace, with the current one highlighted. */
function WorkspacePicker(props: {
  workspaces: readonly BoardWorkspace[]
  selected: BoardWorkspace | undefined
  open: boolean
  onToggle: () => void
  onSelect: (ws: BoardWorkspace) => void
  t: BoardPageProps['t']
  /** Stable focus target after a workspace switch (the old dialog unmounts). */
  buttonRef?: Ref<HTMLButtonElement>
}) {
  const { workspaces, selected, open, onToggle, onSelect, t, buttonRef } = props
  // Menu renders its own check for selectedId — no per-item icon here, or the
  // selected row would show two checks (ours + the built-in one).
  const items = workspaces.map(ws => ({
    id: ws.workspaceId,
    label: ws.title,
  }))
  return (
    <Menu
      open={open}
      onClose={onToggle}
      items={items}
      selectedId={selected?.workspaceId}
      onSelect={(id) => {
        const ws = workspaces.find(w => w.workspaceId === id)
        // The parent onSelect closes the picker; do not also toggle here or
        // the menu would flip straight back open.
        if (ws !== undefined) onSelect(ws)
      }}
      align="start"
      // Portal so the list is not clipped by the board body's scroll container.
      portal
      anchor={(
        <button
          ref={buttonRef}
          type="button"
          className="kb-workspace-picker"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={onToggle}
        >
          <span className="kb-workspace-label">{t('workspaceLabel')}:</span>
          <span className="kb-workspace-trigger">
            {selected?.title ?? t('workspaceChoose')}
            <IconChevronDownOutlineRegular />
          </span>
        </button>
      )}
    />
  )
}

/**
 * The archive dialog: done-history repair surface.
 *
 * Loads only when opened (GET /kanban/archive), lists every archived card with
 * search + exact tag filter + 20-card pages, and opens the SAME detail/editor
 * the live board uses — in archive mode, where status is immutable history and
 * the save goes through POST /kanban/archive {op:'update'}. There is deliberately
 * no restore, delete, or re-archive control: editing the archive must never move
 * cards between the board and the archive.
 *
 * A broken archive document fails loud: the host refuses to parse it, this
 * dialog renders ONLY the role=alert error (with the document path) and focuses
 * it, so a half-parsed card list can never look like a real archive.
 */
function ArchiveDialog(props: {
  t: BoardPageProps['t']
  view: ArchiveViewPayload | undefined
  loading: boolean
  error: string | undefined
  onClose: () => void
  onRetry: () => void
  onSave: (id: string, update: ArchiveCardUpdate) => Promise<CardSaveResult>
  onEditingChange: (editing: boolean) => void
  onOpenSession?: (sessionId: string) => void
}) {
  const { t, view, loading, error, onClose, onRetry, onSave, onEditingChange, onOpenSession } = props
  // Filters and the page window are dialog-local: the dialog unmounts when it
  // closes (BoardPage renders it conditionally), so the next opening starts at
  // page 1 of the unfiltered archive instead of somewhere in the previous view.
  const [query, setQuery] = useState('')
  const [tag, setTag] = useState<string | undefined>(undefined)
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<{ id: string; editing: boolean } | undefined>(undefined)
  const searchRef = useRef<HTMLInputElement>(null)
  const errorRef = useRef<HTMLParagraphElement>(null)
  const focusedOnLoad = useRef(false)

  const changeQuery = useCallback((value: string): void => {
    setQuery(value)
    setPage(1)
  }, [])
  const changeTag = useCallback((value: string | undefined): void => {
    setTag(value)
    setPage(1)
  }, [])
  const clearFilters = useCallback((): void => {
    setQuery('')
    setTag(undefined)
    setPage(1)
  }, [])
  const result = useMemo(
    () => view === undefined ? undefined : buildArchiveView(view.archived, { query, tag }, page),
    [view, query, tag, page],
  )

  // A fail-loud archive error is the only content on screen: announce it and
  // move focus there rather than leaving focus on the header's close button.
  useEffect(() => {
    if (error === undefined) return
    errorRef.current?.focus()
  }, [error])

  // The first clean load moves focus from the header close button into the
  // dialog body (the search field). A later save must not steal focus again.
  useEffect(() => {
    if (focusedOnLoad.current || view === undefined || error !== undefined) return
    focusedOnLoad.current = true
    const frame = requestAnimationFrame(() => { searchRef.current?.focus() })
    return () => cancelAnimationFrame(frame)
  }, [view, error])

  const detailCard = detail === undefined || view === undefined
    ? undefined
    : view.archived.find(card => card.id === detail.id)
  const openDetail = (card: BoardCardView, editing: boolean): void => {
    setDetail({ id: card.id, editing })
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('archiveTitle')}
      closeLabel={t('close')}
      className="kb-archive-modal"
    >
      <div className="kb-archive-body">
        {loading && <p className="kb-loading" role="status" aria-live="polite">{t('archiveLoading')}</p>}
        {!loading && error !== undefined && (
          <>
            <p
              ref={errorRef}
              tabIndex={-1}
              className="kb-error kb-archive-error"
              role="alert"
            >
              {t('archiveLoadFailed', { error })}
            </p>
            <div className="kb-archive-pager">
              <Button variant="outline" size="sm" onClick={onRetry}>{t('archiveRetry')}</Button>
            </div>
          </>
        )}
        {!loading && error === undefined && view !== undefined && result !== undefined && (
          <>
            <p className="kb-archive-summary">
              {t('archiveSummary', { count: String(view.count), path: view.path })}
            </p>
            <p className="kb-archive-note">{t('archiveIntro')}</p>
            <div className="kb-archive-controls">
              <Input
                ref={searchRef}
                className="kb-archive-search"
                value={query}
                placeholder={t('archiveSearchPlaceholder')}
                aria-label={t('archiveSearchPlaceholder')}
                data-modal-autofocus=""
                onChange={event => changeQuery(event.target.value)}
              />
              <label className="kb-archive-tag" htmlFor="kb-archive-tag-filter">{t('archiveFilterTag')}</label>
              <select
                id="kb-archive-tag-filter"
                className="kb-edit-select kb-archive-tag-select"
                value={tag ?? ''}
                onChange={event => changeTag(event.target.value === '' ? undefined : event.target.value)}
              >
                <option value="">{t('archiveFilterAllTags')}</option>
                {result.tags.map(entry => (
                  <option key={entry.tag} value={entry.tag}>{entry.tag} ({entry.count})</option>
                ))}
              </select>
              {result.narrowed && (
                <Button variant="ghost" size="sm" onClick={clearFilters}>{t('archiveClearFilters')}</Button>
              )}
            </div>
            {/* ONE mounted polite live region for the whole result state:
                paging, an empty archive, and an empty filter all announce
                through it. The visible hints below are deliberately NOT live
                regions — two simultaneous announcements of the same moment
                ("showing 0" + "no archived cards") are what screen readers
                double-announced before 0.2.17. Mounted for the life of the
                dialog so filtering updates an existing region instead of
                inserting a new one. */}
            <p className="kb-archive-status" role="status" aria-live="polite" aria-atomic="true">
              {view.count === 0
                ? t('archiveEmpty')
                : t('archiveShowing', {
                  page: String(result.page),
                  pages: String(result.pageCount),
                  n: String(result.total),
                })}
            </p>
            {view.count === 0 && <p className="kb-empty kb-archive-empty">{t('archiveEmpty')}</p>}
            {view.count > 0 && result.total === 0 && (
              <p className="kb-empty kb-archive-nomatch">{t('archiveNoMatches')}</p>
            )}
            {result.items.length > 0 && (
              <ul className="kb-archive-list">
                {result.items.map(card => (
                  <li key={card.id} className="kb-archive-card" data-archive-card-id={card.id}>
                    <div
                      role="button"
                      tabIndex={0}
                      className="kb-archive-card-hit"
                      aria-label={t('archiveViewForCard', { title: card.title })}
                      aria-haspopup="dialog"
                      onClick={() => openDetail(card, false)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          openDetail(card, false)
                        }
                      }}
                    >
                      <h3 className="kb-archive-card-title">{card.title}</h3>
                      <p className="kb-archive-card-meta">
                        {t('detailUpdated', { time: formatTime(card.updatedAt) })}
                        {' · '}
                        {statusLabel(card.status, t)}
                      </p>
                      {card.description !== undefined && card.description !== '' && (
                        <p className="kb-archive-card-desc">{card.description}</p>
                      )}
                      {card.tags.length > 0 && (
                        <div className="kb-archive-card-tags">
                          {card.tags.map(cardTag => <Pill key={cardTag}>{cardTag}</Pill>)}
                        </div>
                      )}
                    </div>
                    {/* Named with the card title: N identical "Edit" buttons are
                        indistinguishable to a screen reader's element list. */}
                    <Button
                      variant="outline"
                      size="sm"
                      className="kb-archive-card-edit"
                      icon={<IconEditOutlineRegular />}
                      aria-label={t('archiveEditCard', { title: card.title })}
                      onClick={() => openDetail(card, true)}
                    >
                      {t('edit')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {result.pageCount > 1 && (
              <div className="kb-archive-pager">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={result.page <= 1}
                  onClick={() => setPage(result.page - 1)}
                >
                  {t('archivePrevPage')}
                </Button>
                <span className="kb-archive-pager-label">
                  {t('archivePageOf', { page: String(result.page), pages: String(result.pageCount) })}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={result.page >= result.pageCount}
                  onClick={() => setPage(result.page + 1)}
                >
                  {t('archiveNextPage')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {detailCard !== undefined && detail !== undefined && (
        <CardDetail
          card={detailCard}
          t={t}
          open
          mode="archive"
          initialEditing={detail.editing}
          onClose={() => setDetail(undefined)}
          onOpenSession={onOpenSession}
          onSave={onSave}
          onEditingChange={onEditingChange}
        />
      )}
    </Modal>
  )
}

/** One card row: title, the what/why/rejected fields, tags, then an action row
 * (source session + status + delete pinned right). The title + description +
 * the three what/why/rejected fields form the clickable region that opens the
 * detail dialog; the action row is deliberately outside it. */
// Memoized so an unchanged background poll re-renders only the header (the
// card props are referentially stable when the cards array is untouched).
const Card = memo(function Card(props: {
  card: BoardCardView
  t: BoardPageProps['t']
  onMove: (id: string, status: BoardCardView['status']) => void
  onRemove: (id: string, title: string) => void
  onOpenSession?: (sessionId: string) => void
  /** Clicking a tag filters the board to it (the pills used to be decorative). */
  onTagClick: (tag: string) => void
  /** The tag currently filtered on, so its pill shows the active state. */
  activeTag?: string | undefined
  /** Open this card in the page-owned detail dialog. */
  onOpenDetail: (card: BoardCardView) => void
}) {
  const { card, t, onMove, onRemove, onOpenSession, onTagClick, activeTag, onOpenDetail } = props
  const [statusOpen, setStatusOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  // Menu renders its own check for selectedId — no per-item icon here, or the
  // selected row would show two checks.
  const statusItems = STATUSES.map(status => ({
    id: status,
    label: statusLabel(status, t),
  }))
  const fields: Array<[string, string | undefined]> = [
    [t('fieldSummary'), card.summary],
    [t('fieldRationale'), card.rationale],
    [t('fieldRejected'), card.rejected],
  ]
  // Card completeness: every card needs why; a done card needs all three
  // what/why/rejected fields (same rule as the host's missingCardFields).
  const missing = missingCardFields(card)
  const openDetail = useCallback((): void => { onOpenDetail(card) }, [onOpenDetail, card])
  return (
    <article className="kb-card" data-card-id={card.id}>
      <div
        role="button"
        tabIndex={0}
        aria-label={`${card.title} — ${t('detailHint')}`}
        aria-haspopup="dialog"
        className="kb-card-hit"
        onClick={openDetail}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openDetail()
          }
        }}
      >
        <h4 className="kb-card-title">
          <span className="kb-card-title-text">{card.title}</span>
          <IconInspectOutlineRegular className="kb-card-detail-icon" />
        </h4>
        {card.description !== undefined && <p className="kb-card-desc">{card.description}</p>}
        {fields.some(([, value]) => value !== undefined) && (
          <div className="kb-card-fields">
            {fields.map(([label, value]) => value !== undefined && value !== '' && (
              <p key={label} className="kb-card-field">
                <span className="kb-card-field-label">{label}:</span> {value}
              </p>
            ))}
          </div>
        )}
        {missing.length > 0 && (
          <p className="kb-card-missing">
            <IconWarningOutlineRegular />
            {t('missingFields', {
              fields: missing.map(field => qualityFieldLabel(field, t)).join('、'),
            })}
          </p>
        )}
      </div>
      <div className="kb-card-actions">
        {card.tags.length > 0 && (
          <div className="kb-card-meta">
            {card.tags.map(tag => (
              <Pill
                key={tag}
                active={activeTag === tag}
                aria-pressed={activeTag === tag}
                onClick={() => onTagClick(tag)}
                title={t('filterByTag', { tag })}
              >
                {tag}
              </Pill>
            ))}
          </div>
        )}
        <div className="kb-card-row">
          {card.sourceSessionId !== undefined && onOpenSession !== undefined && (
            <button
              type="button"
              className="kb-source-btn"
              onClick={() => onOpenSession(card.sourceSessionId as string)}
            >
              <IconQueueOutlineRegular />
              <span>{t('sourceSession')}</span>
            </button>
          )}
          <Menu
            open={statusOpen}
            onClose={() => { setStatusOpen(false) }}
            items={statusItems}
            selectedId={card.status}
            onSelect={(id) => { onMove(card.id, id as BoardCardView['status']); setStatusOpen(false) }}
            align="start"
            // Portal: the card sits inside the scrolling column, so a plain
            // bottom-anchored list would be clipped by the column's overflow.
            // Portaling renders the list fixed over document.body instead.
            portal
            anchor={(
              <Button
                variant="outline"
                size="sm"
                aria-label={t('statusForCard', { title: card.title, status: statusLabel(card.status, t) })}
                aria-haspopup="menu"
                aria-expanded={statusOpen}
                onClick={() => { setStatusOpen(v => !v) }}
              >
                {statusLabel(card.status, t)}
              </Button>
            )}
          />
          <Button
            variant="ghost"
            size="sm"
            icon={<IconTrashOutlineRegular />}
            aria-label={t('removeCard', { title: card.title })}
            aria-haspopup="dialog"
            onClick={() => setConfirmDelete(true)}
            className="kb-trash-btn"
          />
        </div>
      </div>
      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={t('deleteTitle')}
        closeLabel={t('close')}
        description={t('deleteConfirm', { title: card.title })}
        footer={(
          <>
            <Button variant="outline" size="sm" onClick={() => setConfirmDelete(false)}>
              {t('deleteCancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<IconTrashOutlineRegular />}
              onClick={() => {
                onRemove(card.id, card.title)
                setConfirmDelete(false)
              }}
            >
              {t('deleteConfirmAction')}
            </Button>
          </>
        )}
      />
    </article>
  )
})

/** Shared detail-dialog props (board and archive editors). */
interface CardDetailCommonProps {
  card: BoardCardView
  t: BoardPageProps['t']
  open: boolean
  onClose: () => void
  onOpenSession?: (sessionId: string) => void
  /**
   * Open directly into edit mode (the archive list's per-row Edit action).
   * Modal's initial-focus pass then lands on the form's first field, and the
   * card is never shown as a read view first.
   */
  initialEditing?: boolean
  /** Toggle the page's background poll while an edit is open. */
  onEditingChange: (editing: boolean) => void
}

/**
 * The board card detail dialog: read mode plus the in-place live-board editor.
 * Save goes through POST /kanban/api {op:'update'} and may move the card's
 * status.
 */
type BoardCardDetailProps = CardDetailCommonProps & {
  mode?: 'board'
  /** Persist the live-board draft (BoardPage owns the workspace guard). */
  onSave: (id: string, update: CardEditUpdate) => Promise<CardSaveResult>
}

/**
 * The archived-card detail dialog: the same reader and form, with two
 * deliberate differences. Save goes through POST /kanban/archive {op:'update'}
 * and NEVER sends status; the form shows the immutable status as a static row
 * with the reason, and types its save callback with the archive payload.
 */
type ArchiveCardDetailProps = CardDetailCommonProps & {
  mode: 'archive'
  /** Persist the archive draft (BoardPage owns the workspace guard). */
  onSave: (id: string, update: ArchiveCardUpdate) => Promise<CardSaveResult>
}

/**
 * The card detail dialog: a reading-friendly view of one card with an in-place
 * edit mode.
 *
 * Read mode shows the title with status/tags, then the description and each of
 * the three what/why/rejected fields as labeled sections with full
 * (newline-preserving) content, plus the source session and created/updated
 * times. Edit mode replaces the body with a labeled form over the same seven
 * live-board fields (six archived fields — status is immutable history) and
 * saves through the page's injected api. Headless modal — the plugin owns its
 * header chrome so the body can scroll independently.
 */
function CardDetail(props: BoardCardDetailProps | ArchiveCardDetailProps) {
  const { card, t, open, onClose, onOpenSession, onEditingChange, initialEditing } = props
  const archiveMode = props.mode === 'archive'
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | undefined>(undefined)
  const [savedNotice, setSavedNotice] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [draft, setDraft] = useState<CardEditDraft>(() => draftFromCard(card))
  const titleRef = useRef<HTMLInputElement>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const errorRef = useRef<HTMLParagraphElement>(null)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  // Set when a cancel/save ends edit mode so focus returns to the Edit button;
  // clearing the dialog itself relies on Modal's own return-focus behavior.
  const restoreEditFocus = useRef(false)
  const savingRef = useRef(false)
  const mountedRef = useRef(true)
  const openRef = useRef(open)
  openRef.current = open
  const formId = `kb-edit-${card.id}`
  const titleBlank = isBlankTitle(draft)
  // Archive drafts never carry a changeable status: the status column is
  // immutable history there, so dirtiness is measured over prose + tags only.
  const dirty = archiveMode ? isArchiveDraftDirty(draft, card) : isDraftDirty(draft, card)
  const editHeading = archiveMode ? t('archiveEditTitle') : t('editTitle')
  const editIntro = archiveMode ? t('archiveEditIntro') : t('editIntro')

  // StrictMode runs setup -> cleanup -> setup; reset the flag on setup so a
  // save resolving after the simulated remount is not mistaken for unmounted.
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // Opening straight into edit mode (an archive row's Edit action) is a state
  // change at open time: the form must be mounted for Modal's initial-focus
  // pass to find data-modal-autofocus, so this runs before the first paint and
  // only once per opening (saving must return to the read view, not re-enter).
  const initialEditApplied = useRef(false)
  useEffect(() => {
    if (!open) {
      initialEditApplied.current = false
      return
    }
    if (!archiveMode || initialEditing !== true || initialEditApplied.current) return
    initialEditApplied.current = true
    setDraft(draftFromCard(card))
    setSaveError(undefined)
    setSavedNotice(false)
    setConfirmDiscard(false)
    setEditing(true)
  }, [open, archiveMode, initialEditing, card])

  // Pause the page's background poll for exactly as long as an edit is open.
  useEffect(() => {
    if (!editing) return
    onEditingChange(true)
    return () => onEditingChange(false)
  }, [editing, onEditingChange])

  // Closing the dialog discards the draft; the requestClose/onKeyDownCapture
  // pair below is what makes that non-silent when the draft has changes.
  useEffect(() => {
    if (open) return
    savingRef.current = false
    setEditing(false)
    setSaving(false)
    setSaveError(undefined)
    setSavedNotice(false)
    setConfirmDiscard(false)
    restoreEditFocus.current = false
  }, [open])

  // Entering edit mode is an in-place state change inside an already-open
  // Modal, so Modal's initial-focus pass (which runs on open) cannot fire.
  // Focus the first field here; data-modal-autofocus stays on it so any future
  // Modal implementation that re-runs initial focus still finds the right one.
  useEffect(() => {
    if (!editing) return
    titleRef.current?.focus()
  }, [editing])

  // Return focus to Edit after cancel/save, mirroring Modal's return-to-card
  // behavior when the dialog itself closes. requestAnimationFrame waits for the
  // Edit button to mount in the same commit.
  useEffect(() => {
    if (!open || editing || !restoreEditFocus.current) return
    restoreEditFocus.current = false
    const frame = requestAnimationFrame(() => { editButtonRef.current?.focus() })
    return () => cancelAnimationFrame(frame)
  }, [open, editing])

  // A failed save keeps the draft and moves focus to the announced error, so a
  // keyboard user is not dropped onto <body> when the Save button disabled.
  useEffect(() => {
    if (saveError === undefined) return
    errorRef.current?.focus()
  }, [saveError])

  // The discard confirmation is a focusable sub-state: focus its safe action.
  useEffect(() => {
    if (!confirmDiscard) return
    keepEditingRef.current?.focus()
  }, [confirmDiscard])

  // "Saved." is announced for a few seconds, then the live region empties.
  useEffect(() => {
    if (!savedNotice) return
    const timer = setTimeout(() => { setSavedNotice(false) }, 4000)
    return () => clearTimeout(timer)
  }, [savedNotice])

  /** Close request from Esc / mask / the X button: never silently drop a draft. */
  const requestClose = useCallback((): void => {
    const intent = cardCloseIntent({ editing, dirty, saving: savingRef.current })
    if (intent === 'blocked') return
    if (intent === 'confirm') {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }, [dirty, editing, onClose])

  const startEdit = useCallback((): void => {
    if (savingRef.current) return
    setDraft(draftFromCard(card))
    setSaveError(undefined)
    setSavedNotice(false)
    setConfirmDiscard(false)
    setEditing(true)
  }, [card])

  const cancelEdit = useCallback((): void => {
    if (savingRef.current) return
    restoreEditFocus.current = true
    setSaveError(undefined)
    setConfirmDiscard(false)
    setEditing(false)
  }, [])

  const submitEdit = useCallback((event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (savingRef.current) return
    // Empty title: the inline hint is already visible and the backend remains
    // the authority that rejects the write (updateCard / updateArchivedCard
    // throw). Save stays enabled so a future host-side rule cannot silently
    // diverge from the UI.
    // The focused Save button disables below, and a disabled focused control
    // drops focus to <body> in some browsers; park focus on the form first.
    formRef.current?.focus()
    savingRef.current = true
    setSaveError(undefined)
    setSaving(true)
    void (async () => {
      // The route is chosen by mode, and the archive payload deliberately omits
      // status (the host rejects it). One shared form, two wire contracts.
      const result = props.mode === 'archive'
        ? await props.onSave(card.id, buildArchiveCardUpdate(draft))
        : await props.onSave(card.id, buildCardUpdate(draft))
      savingRef.current = false
      if (!mountedRef.current || !openRef.current) return
      setSaving(false)
      if (result.ok) {
        setSavedNotice(true)
        setConfirmDiscard(false)
        restoreEditFocus.current = true
        setEditing(false)
        return
      }
      if (result.cancelled === true) {
        // The workspace switched mid-save: the result belongs to the old board.
        setSaveError(undefined)
        setEditing(false)
        return
      }
      // Keep the draft and the dialog open; the error region announces it.
      setSaveError(t('editSaveFailed', { error: result.error }))
    })()
  }, [card.id, draft, props, t])
  const sections: Array<{ label: string; value?: string; icon: ReactNode }> = [
    { label: t('fieldSummary'), value: card.summary, icon: <IconGoalOutlineRegular /> },
    { label: t('fieldRationale'), value: card.rationale, icon: <IconThinkOutlineRegular /> },
    { label: t('fieldRejected'), value: card.rejected, icon: <IconWarningOutlineRegular /> },
  ]
  const present = sections.filter(section => section.value !== undefined && section.value !== '')
  const hasDescription = card.description !== undefined && card.description !== ''
  return (
    <Modal
      open={open}
      onClose={requestClose}
      title={editing ? editHeading : card.title}
      // headless: the plugin owns the header chrome (incl. the close button) —
      // closeLabel is rejected by ModalProps when headless, and unused by the
      // headless render path anyway.
      headless
      className="kb-detail-modal"
      onKeyDownCapture={(event) => {
        // Escape while editing with unsaved changes must confirm, never
        // silently discard. The mask/X path goes through requestClose; this
        // capture also stops Modal's document-level Escape listener before it
        // can close the dialog. While saving, Escape cannot close at all.
        if (event.key !== 'Escape') return
        const intent = cardCloseIntent({ editing, dirty, saving: savingRef.current })
        if (intent === 'blocked') {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (confirmDiscard) {
          // Escape dismisses the confirmation itself (keep editing) rather
          // than re-opening it.
          event.preventDefault()
          event.stopPropagation()
          setConfirmDiscard(false)
          requestAnimationFrame(() => { titleRef.current?.focus() })
          return
        }
        if (intent === 'confirm') {
          event.preventDefault()
          event.stopPropagation()
          setConfirmDiscard(true)
        }
      }}
    >
      <div className="kb-detail">
        <div className="kb-detail-head">
          {editing
            ? (
              <div className="kb-detail-head-text">
                <h2 className="kb-detail-title">{editHeading}</h2>
                <p className="kb-edit-intro">{editIntro}</p>
              </div>
            )
            : (
              <div className="kb-detail-head-text">
                <h2 className="kb-detail-title">{card.title}</h2>
                <div className="kb-detail-meta">
                  <span className="kb-detail-status">
                    <span className={'kb-dot kb-dot-' + card.status} />
                    {statusLabel(card.status, t)}
                  </span>
                  {card.tags.map(tag => <Pill key={tag} active>{tag}</Pill>)}
                </div>
              </div>
            )}
          <div className="kb-detail-head-actions">
            {!editing && (
              <Button
                ref={editButtonRef}
                variant="outline"
                size="sm"
                icon={<IconEditOutlineRegular />}
                className="kb-detail-edit"
                onClick={startEdit}
              >
                {t('edit')}
              </Button>
            )}
            <button
              type="button"
              className="kb-detail-close"
              aria-label={t('close')}
              onClick={requestClose}
              disabled={saving}
            >
              <IconCloseOutlineRegular size={14} />
            </button>
          </div>
        </div>
        <div className="kb-detail-scroll">
          {editing
            ? (
              <form
                ref={formRef}
                tabIndex={-1}
                className="kb-edit-form"
                aria-label={editHeading}
                aria-busy={saving || undefined}
                onSubmit={submitEdit}
              >
                <div className="kb-edit-field">
                  <label className="kb-edit-label" htmlFor={formId + '-title'}>{t('fieldTitle')}</label>
                  <Input
                    id={formId + '-title'}
                    ref={titleRef}
                    className="kb-edit-title"
                    value={draft.title}
                    disabled={saving}
                    data-modal-autofocus=""
                    aria-invalid={titleBlank || undefined}
                    aria-describedby={formId + '-title-hint'}
                    onChange={event => setDraft(current => ({ ...current, title: event.target.value }))}
                  />
                  <p className="kb-edit-hint kb-edit-title-hint" id={formId + '-title-hint'}>
                    {titleBlank ? t('editTitleRequired') : t('editTitleHint')}
                  </p>
                </div>
                <div className="kb-edit-field">
                  <label className="kb-edit-label" htmlFor={formId + '-description'}>{t('fieldDescription')}</label>
                  <textarea
                    id={formId + '-description'}
                    className="kb-edit-textarea kb-edit-description"
                    rows={3}
                    value={draft.description}
                    disabled={saving}
                    aria-describedby={formId + '-description-hint'}
                    onChange={event => setDraft(current => ({ ...current, description: event.target.value }))}
                  />
                  <p className="kb-edit-hint" id={formId + '-description-hint'}>{t('editDescriptionHint')}</p>
                </div>
                <div className="kb-edit-field">
                  <label className="kb-edit-label" htmlFor={formId + '-summary'}>{t('fieldSummary')}</label>
                  <textarea
                    id={formId + '-summary'}
                    className="kb-edit-textarea kb-edit-summary"
                    rows={4}
                    value={draft.summary}
                    disabled={saving}
                    aria-describedby={formId + '-summary-hint'}
                    onChange={event => setDraft(current => ({ ...current, summary: event.target.value }))}
                  />
                  <p className="kb-edit-hint" id={formId + '-summary-hint'}>{t('editSummaryHint')}</p>
                </div>
                <div className="kb-edit-field">
                  <label className="kb-edit-label" htmlFor={formId + '-rationale'}>{t('fieldRationale')}</label>
                  <textarea
                    id={formId + '-rationale'}
                    className="kb-edit-textarea kb-edit-rationale"
                    rows={4}
                    value={draft.rationale}
                    disabled={saving}
                    aria-describedby={formId + '-rationale-hint'}
                    onChange={event => setDraft(current => ({ ...current, rationale: event.target.value }))}
                  />
                  <p className="kb-edit-hint" id={formId + '-rationale-hint'}>{t('editRationaleHint')}</p>
                </div>
                <div className="kb-edit-field">
                  <label className="kb-edit-label" htmlFor={formId + '-rejected'}>{t('fieldRejected')}</label>
                  <textarea
                    id={formId + '-rejected'}
                    className="kb-edit-textarea kb-edit-rejected"
                    rows={4}
                    value={draft.rejected}
                    disabled={saving}
                    aria-describedby={formId + '-rejected-hint'}
                    onChange={event => setDraft(current => ({ ...current, rejected: event.target.value }))}
                  />
                  <p className="kb-edit-hint" id={formId + '-rejected-hint'}>{t('editRejectedHint')}</p>
                </div>
                <div className="kb-edit-row">
                  <div className="kb-edit-field kb-edit-field-status">
                    {archiveMode
                      ? (
                        <>
                          {/* Status is immutable archive history. Shown, labeled,
                              and explained rather than hidden: a missing control
                              would leave the reader guessing whether status is
                              disabled or simply absent. */}
                          <span className="kb-edit-label" id={formId + '-status-label'}>{t('fieldStatus')}</span>
                          <p className="kb-edit-static" id={formId + '-status-value'}>{statusLabel(card.status, t)}</p>
                          <p className="kb-edit-hint" id={formId + '-status-hint'}>{t('archiveStatusLocked')}</p>
                        </>
                      )
                      : (
                        <>
                          <label className="kb-edit-label" htmlFor={formId + '-status'}>{t('fieldStatus')}</label>
                          <select
                            id={formId + '-status'}
                            className="kb-edit-select"
                            value={draft.status}
                            disabled={saving}
                            aria-describedby={formId + '-status-hint'}
                            onChange={event => setDraft(current => ({ ...current, status: event.target.value as CardStatus }))}
                          >
                            {STATUSES.map(status => (
                              <option key={status} value={status}>{statusLabel(status, t)}</option>
                            ))}
                          </select>
                          <p className="kb-edit-hint" id={formId + '-status-hint'}>{t('editStatusHint')}</p>
                        </>
                      )}
                  </div>
                  <div className="kb-edit-field">
                    <label className="kb-edit-label" htmlFor={formId + '-tags'}>{t('fieldTags')}</label>
                    <Input
                      id={formId + '-tags'}
                      className="kb-edit-tags"
                      value={draft.tags}
                      disabled={saving}
                      placeholder={t('editTagsPlaceholder')}
                      aria-describedby={formId + '-tags-hint'}
                      onChange={event => setDraft(current => ({ ...current, tags: event.target.value }))}
                    />
                    <p className="kb-edit-hint" id={formId + '-tags-hint'}>{t('editTagsHint')}</p>
                  </div>
                </div>
                {confirmDiscard && (
                  <div className="kb-edit-confirm" role="group" aria-labelledby={formId + '-discard-label'}>
                    <p className="kb-edit-confirm-text" id={formId + '-discard-label'}>{t('editDiscardPrompt')}</p>
                    <div className="kb-edit-confirm-actions">
                      <Button
                        ref={keepEditingRef}
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-describedby={formId + '-discard-label'}
                        onClick={() => {
                          setConfirmDiscard(false)
                          // The focused button unmounts with the prompt; move
                          // focus back to the first field, never <body>.
                          requestAnimationFrame(() => { titleRef.current?.focus() })
                        }}
                      >
                        {t('editKeepEditing')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setConfirmDiscard(false)
                          onClose()
                        }}
                      >
                        {t('editDiscard')}
                      </Button>
                    </div>
                  </div>
                )}
                <p
                  ref={errorRef}
                  className="kb-edit-error kb-error"
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  tabIndex={-1}
                >
                  {saveError ?? ''}
                </p>
                <div className="kb-edit-actions">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="kb-edit-cancel"
                    disabled={saving}
                    onClick={cancelEdit}
                  >
                    {t('editCancel')}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    className="kb-edit-save"
                    icon={<IconCheckOutlineRegular />}
                    disabled={saving}
                  >
                    {saving ? t('editSaving') : t('editSave')}
                  </Button>
                </div>
              </form>
            )
            : (
              <>
                {hasDescription && (
                  <section className="kb-detail-block">
                    <div className="kb-detail-block-label"><IconListPenOutlineRegular />{t('fieldDescription')}</div>
                    <p className="kb-detail-block-body">{card.description}</p>
                  </section>
                )}
                {present.map(section => (
                  <section key={section.label} className="kb-detail-block">
                    <div className="kb-detail-block-label">{section.icon}{section.label}</div>
                    <p className="kb-detail-block-body">{section.value}</p>
                  </section>
                ))}
                {!hasDescription && present.length === 0 && (
                  <p className="kb-detail-empty">{t('detailEmpty')}</p>
                )}
                <div className="kb-detail-foot">
                  {card.sourceSessionId !== undefined && onOpenSession !== undefined && (
                    <button
                      type="button"
                      className="kb-source-btn"
                      onClick={() => onOpenSession(card.sourceSessionId as string)}
                    >
                      <IconQueueOutlineRegular />
                      <span>{t('sourceSession')}</span>
                    </button>
                  )}
                  <span className="kb-detail-times">
                    {t('detailCreated', { time: formatTime(card.createdAt) })}
                    {card.updatedAt !== card.createdAt && ' · ' + t('detailUpdated', { time: formatTime(card.updatedAt) })}
                  </span>
                </div>
              </>
            )}
          {/* Mounted in both modes so a successful save updates an existing
              live region instead of inserting a new one (some screen readers
              skip the initial content of a freshly mounted role=status); while
              empty it is clipped to 1px, never display:none. */}
          <p className="kb-edit-saved" role="status" aria-live="polite" aria-atomic="true">
            {savedNotice ? t('editSaved') : ''}
          </p>
        </div>
      </div>
    </Modal>
  )
}

/** Shared header strip of the board panel (native DSH ghost buttons). */
function BoardHeader(props: {
  onClose: () => void
  t: BoardPageProps['t']
  path?: string
  lastUpdated?: number
  onRefresh?: () => void
}) {
  return (
    <header className="kb-header">
      <div>
        <h2 className="kb-header-title">{props.t('title')}</h2>
        {props.path !== undefined && (
          <p className="kb-header-sub">
            {props.t('pathLabel')}: {props.path}
            {props.lastUpdated !== undefined && <> · {props.t('autoUpdatedAt', { time: formatTimeWithSeconds(props.lastUpdated) })}</>}
          </p>
        )}
      </div>
      <div className="kb-header-spacer" />
      {props.onRefresh !== undefined && (
        <Button variant="ghost" size="md" icon={<IconRefreshOutlineRegular />} onClick={props.onRefresh}>
          {props.t('refresh')}
        </Button>
      )}
      {/* Leaves the panel: selecting the Conversation restores the centre
          column (the sidebar's session rows do the same). */}
      <Button variant="ghost" size="md" icon={<IconChevronLeftOutlineRegular />} onClick={props.onClose}>
        {props.t('backToChat')}
      </Button>
    </header>
  )
}
