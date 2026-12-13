/** Tiny helpers for the generic spreadsheet shown while the chat is disguised. Nothing here touches the server. */

export const SHEET_COLS = 12
export const SHEET_ROWS = 40

export function colLabel(index: number): string {
    return String.fromCharCode(65 + index)
}

export function cellKey(col: number, row: number): string {
    return `${colLabel(col)}${row + 1}`
}

/** "B3" -> { col: 1, row: 2 }; null when it is not a valid reference inside the grid. */
export function parseRef(ref: string): { col: number; row: number } | null {
    const m = /^([A-L])([1-9]\d?)$/i.exec(ref.trim())
    if (!m) return null
    const col = m[1].toUpperCase().charCodeAt(0) - 65
    const row = Number(m[2]) - 1
    return row < SHEET_ROWS ? { col, row } : null
}

/** Right-aligned like a spreadsheet does: plain or comma-grouped numbers, percentages and yyyy/mm/dd dates. */
export function isNumericLike(shown: string): boolean {
    const t = shown.trim()
    if (t === '') return false
    if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(t)) return true
    return Number.isFinite(Number(t.replace(/,/g, '').replace(/%$/, '')))
}

const MAX_DEPTH = 6

/** Display value of a cell: numbers stay numbers, =SUM(A1:B2) and =A1+B1 style formulas are evaluated, the rest is shown as typed. */
export function displayValue(raw: string, get: (key: string) => string, depth = 0): string {
    const text = raw.trim()
    if (!text.startsWith('=')) return raw
    if (depth > MAX_DEPTH) return '#REF!'
    const n = numericOf(text.slice(1), get, depth)
    if (n === null) return '#NAME?'
    return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100)
}

function valueOfRef(key: string, get: (key: string) => string, depth: number): number {
    const raw = get(key)
    const shown = raw.trim().startsWith('=') ? displayValue(raw, get, depth + 1) : raw
    const n = Number(shown.replace(/,/g, ''))
    return Number.isFinite(n) && shown.trim() !== '' ? n : 0
}

function numericOf(expr: string, get: (key: string) => string, depth: number): number | null {
    const sum = /^SUM\(\s*([A-L][1-9]\d?)\s*:\s*([A-L][1-9]\d?)\s*\)$/i.exec(expr.trim())
    if (sum) {
        const a = parseRef(sum[1])
        const b = parseRef(sum[2])
        if (!a || !b) return null
        let total = 0
        for (let c = Math.min(a.col, b.col); c <= Math.max(a.col, b.col); c++) {
            for (let r = Math.min(a.row, b.row); r <= Math.max(a.row, b.row); r++) total += valueOfRef(cellKey(c, r), get, depth)
        }
        return total
    }
    // A1+B2-C3 style sums of references and numbers.
    const terms = expr.replace(/\s+/g, '').match(/[+-]?[^+-]+/g)
    if (!terms || terms.join('') !== expr.replace(/\s+/g, '')) return null
    let total = 0
    for (const t of terms) {
        const sign = t.startsWith('-') ? -1 : 1
        const body = t.replace(/^[+-]/, '')
        if (parseRef(body)) total += sign * valueOfRef(body.toUpperCase(), get, depth)
        else if (/^\d+(\.\d+)?$/.test(body)) total += sign * Number(body)
        else return null
    }
    return total
}
