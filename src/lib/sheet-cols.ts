/**
 * Column widths of the desktop sheets: clamping, defaults and the localStorage round trip.
 * Only numbers are ever stored, never any conversation content.
 */

export const MIN_COL_W = 48
export const MAX_COL_W = 1200
export const CHAT_COLS_KEY = "sheet.colw.v1"
export const CHAT_ROW_HEAD_W = 44

const A_W = 110
const B_W = 100

export function clampColWidth(w: number): number {
    if (!Number.isFinite(w)) return MIN_COL_W
    return Math.min(MAX_COL_W, Math.max(MIN_COL_W, Math.round(w)))
}

/**
 * Default widths of the four chat columns (time, sender, content, note) for a viewport. After A and B the
 * content column takes about 48% of what is left and the note column about 30%; the rest is an empty filler
 * column, so neither 1280 nor 1920 wide screens end up with one huge column.
 */
export function defaultChatWidths(viewportW: number): [number, number, number, number] {
    const rest = Math.max(480, viewportW - CHAT_ROW_HEAD_W - A_W - B_W)
    const c = clampColWidth(Math.min(rest * 0.48, 760))
    const d = clampColWidth(Math.max(rest * 0.3, 240))
    return [A_W, B_W, c, d]
}

/** Parses what was stored; anything that is not exactly `count` finite numbers is ignored. */
export function parseStoredWidths(raw: string | null, count: number): number[] | null {
    if (!raw) return null
    try {
        const v: unknown = JSON.parse(raw)
        if (!Array.isArray(v) || v.length !== count) return null
        if (!v.every(x => typeof x === "number" && Number.isFinite(x))) return null
        return (v as number[]).map(clampColWidth)
    } catch {
        return null
    }
}

export function loadColWidths(key: string, count: number): number[] | null {
    try {
        return parseStoredWidths(localStorage.getItem(key), count)
    } catch {
        return null
    }
}

export function saveColWidths(key: string, widths: number[]): void {
    try {
        localStorage.setItem(key, JSON.stringify(widths.map(clampColWidth)))
    } catch {
        // storage unavailable: the widths just do not persist
    }
}
