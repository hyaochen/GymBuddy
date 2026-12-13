/** Paging, search and jump helpers for the direct-message history (T-GB-029). Pure, shared by server and client. */

export const DM_PAGE_DEFAULT = 50
export const DM_PAGE_MAX = 100
/** Messages loaded on each side of a jump target. */
export const DM_AROUND_SIDE = 25
export const DM_SEARCH_MAX_QUERY = 100
export const DM_SEARCH_PAGE = 50

export interface DmCursor {
    /** createdAt in epoch ms */
    ms: number
    id: string
}

export function encodeCursor(c: { createdAt: string | Date | number; id: string }): string {
    return `${new Date(c.createdAt).getTime()}_${c.id}`
}

/** "<ms>_<id>" or null when the value is missing or malformed. */
export function parseCursor(raw: string | null | undefined): DmCursor | null {
    if (!raw) return null
    const m = /^(\d{1,15})_([A-Za-z0-9_-]{1,64})$/.exec(raw)
    if (!m) return null
    return { ms: Number(m[1]), id: m[2] }
}

export function clampLimit(raw: string | null | undefined, fallback = DM_PAGE_DEFAULT, max = DM_PAGE_MAX): number {
    if (!raw || !/^\d{1,4}$/.test(raw)) return fallback
    const n = Number(raw)
    return n < 1 ? fallback : Math.min(n, max)
}

/** Prisma filter: strictly older than the cursor in (createdAt, id) order. */
export function olderThan(c: DmCursor) {
    const at = new Date(c.ms)
    return { OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: c.id } }] }
}

/** Prisma filter: strictly newer than the cursor in (createdAt, id) order. */
export function newerThan(c: DmCursor) {
    const at = new Date(c.ms)
    return { OR: [{ createdAt: { gt: at } }, { createdAt: at, id: { gt: c.id } }] }
}

export function normalizeQuery(raw: string | null | undefined): string | null {
    const q = (raw ?? '').trim()
    if (q.length < 1 || q.length > DM_SEARCH_MAX_QUERY) return null
    return q
}

export interface HighlightPart {
    text: string
    hit: boolean
}

/** Split `text` around case-insensitive occurrences of `q`. */
export function splitHighlight(text: string, q: string): HighlightPart[] {
    if (!q) return [{ text, hit: false }]
    const lower = text.toLowerCase()
    const needle = q.toLowerCase()
    // Lowercasing can change string length for a few characters; fall back to no highlight then.
    if (lower.length !== text.length) return [{ text, hit: false }]
    const parts: HighlightPart[] = []
    let i = 0
    while (i < text.length) {
        const at = lower.indexOf(needle, i)
        if (at < 0) break
        if (at > i) parts.push({ text: text.slice(i, at), hit: false })
        parts.push({ text: text.slice(at, at + needle.length), hit: true })
        i = at + needle.length
    }
    if (i < text.length) parts.push({ text: text.slice(i), hit: false })
    return parts.length > 0 ? parts : [{ text, hit: false }]
}

/** A short window of `text` around the first match, with ellipses where it was cut. */
export function makeSnippet(text: string, q: string, radius = 30): string {
    const flat = text.replace(/\s+/g, ' ').trim()
    const at = flat.toLowerCase().indexOf(q.toLowerCase())
    if (at < 0 || flat.length <= radius * 2 + q.length) return flat
    const start = Math.max(0, at - radius)
    const end = Math.min(flat.length, at + q.length + radius)
    return `${start > 0 ? '...' : ''}${flat.slice(start, end)}${end < flat.length ? '...' : ''}`
}

/** The unread badge for the "back to latest" button. */
export function unreadAfter(messages: Array<{ id: string; mine: boolean }>, seenId: string | null): number {
    if (messages.length === 0) return 0
    let from = 0
    if (seenId) {
        const i = messages.findIndex(m => m.id === seenId)
        if (i >= 0) from = i + 1
    }
    let n = 0
    for (let i = from; i < messages.length; i++) if (!messages[i].mine) n++
    return n
}

/** Show the button when scrolled more than `factor` screens from the bottom, or when the view is detached from the latest. */
export function showBackToLatest(
    m: { scrollHeight: number; scrollTop: number; clientHeight: number },
    detached: boolean,
    factor = 1.5,
): boolean {
    if (detached) return true
    return m.scrollHeight - m.scrollTop - m.clientHeight > m.clientHeight * factor
}
