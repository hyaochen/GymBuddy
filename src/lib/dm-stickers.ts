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
    /** Search keywords for the typing suggestions (library listing only; absent or empty = none). */
    k?: string[]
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

export function toStickerRef(row: { id: string; sha256: string; width: number; height: number; keywords?: string[] | null }): StickerRef {
    const ref: StickerRef = { id: row.id, v: row.sha256.slice(0, 12), w: row.width, h: row.height }
    if (row.keywords && row.keywords.length > 0) ref.k = row.keywords
    return ref
}

export interface UsageRow {
    count: number
    lastUsedAt: Date | string | number
    sticker: { id: string; sha256: string; width: number; height: number; keywords?: string[] | null }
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

// ---------------------------------------------------------------------------
// Inline stickers inside a text message (T-GB-028b)
//
// A text message body may contain tokens of the form `[[s:<stickerId>]]`. The id is the dm_stickers primary key
// (cuid: letters, digits, `_`, `-`). The server validates every token when the message is sent (unknown id ->
// replaced by the plain text "[貼圖]"), clients draw a token as a small image. A token for a sticker that was
// deleted later is drawn as "[貼圖]".
// ---------------------------------------------------------------------------

/** At most this many inline stickers in one message. */
export const DM_INLINE_STICKER_MAX = 20
/** Placeholder text for a sticker that cannot be shown (deleted, summaries, copy). */
export const STICKER_TEXT = '[貼圖]'
/** Raw-length slack per token on top of the text limit (a token counts as ONE character against the limit). */
export const STICKER_TOKEN_RAW_MAX = 72

const TOKEN_SOURCE = '\\[\\[s:([A-Za-z0-9_-]{1,64})\\]\\]'

export function stickerToken(id: string): string {
    return `[[s:${id}]]`
}

export type BodyPart = { t: 'text'; v: string } | { t: 'sticker'; id: string }

/** Split a body into text runs and sticker tokens, in order. */
export function parseBodyParts(body: string): BodyPart[] {
    const re = new RegExp(TOKEN_SOURCE, 'g')
    const parts: BodyPart[] = []
    let last = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(body)) !== null) {
        if (m.index > last) parts.push({ t: 'text', v: body.slice(last, m.index) })
        parts.push({ t: 'sticker', id: m[1] })
        last = m.index + m[0].length
    }
    if (last < body.length) parts.push({ t: 'text', v: body.slice(last) })
    return parts
}

/** Sticker ids in order of appearance, duplicates kept (one entry per use). */
export function extractStickerIds(body: string): string[] {
    return parseBodyParts(body).flatMap(p => (p.t === 'sticker' ? [p.id] : []))
}

export function hasStickerToken(body: string): boolean {
    return new RegExp(TOKEN_SOURCE).test(body)
}

/** Length measured against the text limit: every token counts as one character. */
export function bodyDisplayLength(body: string): number {
    return parseBodyParts(body).reduce((n, p) => n + (p.t === 'sticker' ? 1 : Array.from(p.v).length), 0)
}

/** Body as plain text: every token becomes "[貼圖]" (quote summaries, copy, formula bar placeholder). */
export function plainBody(body: string): string {
    return parseBodyParts(body).map(p => (p.t === 'sticker' ? STICKER_TEXT : p.v)).join('')
}

/** Replace tokens whose id is not in `valid` with the plain "[貼圖]" text. */
export function replaceUnknownTokens(body: string, valid: ReadonlySet<string>): string {
    return parseBodyParts(body).map(p => (p.t === 'sticker' && !valid.has(p.id) ? STICKER_TEXT : p.t === 'sticker' ? stickerToken(p.id) : p.v)).join('')
}

/** Client-side memory of sticker refs seen so far, so a token id can be turned into an image URL. */
const REGISTRY = new Map<string, StickerRef>()
export function registerStickerRefs(refs: Iterable<StickerRef>): void {
    for (const r of refs) REGISTRY.set(r.id, r)
}
export function stickerSrc(id: string, ref?: StickerRef | null): string {
    const r = ref ?? REGISTRY.get(id)
    return r ? stickerUrl(r) : `/api/messages/stickers/${encodeURIComponent(id)}/image`
}

// ---------------------------------------------------------------------------
// Keywords (typing suggestions)
// ---------------------------------------------------------------------------

export const STICKER_KEYWORDS_MAX = 12
export const STICKER_KEYWORD_MAX_CHARS = 16

const FILENAME_STOPWORDS = new Set(['img', 'image', 'images', 'sticker', 'stickers', 'stk', 'screenshot', 'untitled', 'copy', 'png', 'gif', 'webp', 'jpg', 'jpeg'])

function normalizeKeyword(k: string): string {
    return Array.from(k.normalize('NFKC').trim().toLowerCase()).slice(0, STICKER_KEYWORD_MAX_CHARS).join('')
}

function dedupeKeywords(list: string[]): string[] {
    const out: string[] = []
    for (const raw of list) {
        const k = normalizeKeyword(raw)
        if (k && !out.includes(k)) out.push(k)
        if (out.length >= STICKER_KEYWORDS_MAX) break
    }
    return out
}

/** Owner input ("好累, 累 睏" ...): split on comma, space, newline, ideographic comma. */
export function parseKeywordInput(raw: unknown): string[] {
    const text = Array.isArray(raw) ? raw.filter(x => typeof x === 'string').join(',') : typeof raw === 'string' ? raw : ''
    return dedupeKeywords(text.split(/[\s,，、;；]+/u))
}

/**
 * Default keywords from an upload file name: drop the extension, split on anything that is not a letter or
 * digit (so `_` and `-` split words), strip leading and trailing digits from each word, drop words that end
 * up empty or are generic ("img", "sticker", ...). "好累_03.png" -> ["好累"], "12.png" -> [].
 */
export function defaultKeywordsFromFilename(name: string): string[] {
    const base = name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '')
    const words = base
        .split(/[^\p{L}\p{N}]+/u)
        .map(w => w.replace(/^\p{N}+|\p{N}+$/gu, ''))
        .filter(w => w && !FILENAME_STOPWORDS.has(w.toLowerCase()))
    return dedupeKeywords(words)
}

export interface StickerMatch {
    sticker: StickerRef
    /** The part of the typed text that matched (what a click compares with the whole input). */
    term: string
}

export const STICKER_SUGGEST_MAX = 8

/**
 * Typing suggestions, computed on the client from the library the panel already has.
 * Candidate terms are the last 1 to 4 characters of the trailing word (the whole word when it is longer in
 * Latin letters). Per sticker the best of: exact keyword (100) > keyword starts with the term (50) >
 * keyword contains the term (20), plus the term length so longer matches win ties. No suggestions while an
 * IME composition is open, when the text ends in a space or punctuation, or for an empty input.
 */
export function matchStickers(input: string, library: Pick<StickerLibraryDto, 'packs'>, opts: { composing?: boolean; limit?: number } = {}): StickerMatch[] {
    if (opts.composing) return []
    const text = input.replace(/\[\[s:[A-Za-z0-9_-]{1,64}\]\]/g, ' ')
    const tail = /[\p{L}\p{N}]+$/u.exec(text.normalize('NFKC'))?.[0]
    if (!tail) return []
    const chars = Array.from(tail.toLowerCase())
    const latin = /^[a-z0-9]+$/.test(tail.toLowerCase())
    const terms: string[] = []
    if (latin) {
        if (chars.length >= 2) terms.push(chars.join(''))
    } else {
        for (let n = Math.min(4, chars.length); n >= 1; n--) terms.push(chars.slice(-n).join(''))
    }
    if (terms.length === 0) return []
    const limit = opts.limit ?? STICKER_SUGGEST_MAX
    const scored: Array<StickerMatch & { score: number; order: number }> = []
    let order = 0
    const seen = new Set<string>()
    for (const pack of library.packs) {
        for (const sticker of pack.stickers) {
            order++
            if (!sticker.k || sticker.k.length === 0 || seen.has(sticker.id)) continue
            let best = 0
            let bestTerm = ''
            for (const kw of sticker.k) {
                for (const term of terms) {
                    const score = kw === term ? 100 + term.length : kw.startsWith(term) ? 50 + term.length : kw.includes(term) ? 20 + term.length : 0
                    if (score > best) { best = score; bestTerm = term }
                }
            }
            if (best > 0) {
                seen.add(sticker.id)
                scored.push({ sticker, term: bestTerm, score: best, order })
            }
        }
    }
    scored.sort((a, b) => b.score - a.score || a.order - b.order)
    return scored.slice(0, limit).map(({ sticker, term }) => ({ sticker, term }))
}

/** True when the whole input (trimmed) is exactly the matched term: the click then sends a big sticker. */
export function inputEqualsTerm(input: string, term: string): boolean {
    return input.trim().normalize('NFKC').toLowerCase() === term
}
