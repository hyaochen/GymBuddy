// Pure helpers shared by the sticker routes and the chat client (no prisma, no node-only imports).

/** Longest edge of a stored sticker, in pixels. */
export const STICKER_MAX_EDGE = 320
/** Upload limit for one source file. */
export const STICKER_MAX_BYTES = 2 * 1024 * 1024
/** The "frequently used" tab never shows more than this. */
export const STICKER_RECENT_LIMIT = 24
export const STICKER_PACK_NAME_MAX = 30
export const STICKER_DEFAULT_PACK_NAME = '新貼圖組'
export const STICKERS_PER_PACK_MAX = 300
export const STICKER_PACKS_MAX = 60

/** What the chat needs to draw one sticker: id, cache-busting version (sha prefix), pixel size. */
export interface StickerRef {
    id: string
    v: string
    w: number
    h: number
}

export interface StickerPackDto {
    id: string
    name: string
    stickers: StickerRef[]
}

export interface StickerLibraryDto {
    packs: StickerPackDto[]
    recent: StickerRef[]
}

export function stickerUrl(ref: Pick<StickerRef, 'id' | 'v'>): string {
    return `/api/messages/stickers/${encodeURIComponent(ref.id)}/image?v=${encodeURIComponent(ref.v)}`
}

export function toStickerRef(row: { id: string; sha256: string; width: number; height: number }): StickerRef {
    return { id: row.id, v: row.sha256.slice(0, 12), w: row.width, h: row.height }
}

export interface UsageRow {
    count: number
    lastUsedAt: Date | string | number
    sticker: { id: string; sha256: string; width: number; height: number }
}

/** Most used first, ties broken by most recently used; at most STICKER_RECENT_LIMIT. */
export function rankRecent(rows: UsageRow[], limit = STICKER_RECENT_LIMIT): StickerRef[] {
    return [...rows]
        .sort((a, b) => b.count - a.count || new Date(b.lastUsedAt).getTime() - new Date(a.lastUsedAt).getTime())
        .slice(0, limit)
        .map(r => toStickerRef(r.sticker))
}

export function cleanPackName(raw: unknown): string {
    const s = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : ''
    return Array.from(s).slice(0, STICKER_PACK_NAME_MAX).join('') || STICKER_DEFAULT_PACK_NAME
}

/** Display size: longest edge scaled to `edge` px, never enlarged beyond it. */
export function fitSticker(w: number, h: number, edge: number): { width: number; height: number } {
    const longest = Math.max(w, h, 1)
    const scale = Math.min(1, edge / longest)
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

/** Push notice text for a message; the text never says which sticker. */
export function dmPushBody(who: string, kind: 'text' | 'sticker'): string {
    return kind === 'sticker' ? `${who} 傳送了貼圖` : `${who} 傳了一則訊息`
}
