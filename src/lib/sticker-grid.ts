/**
 * Layout maths for the sticker panel: show a whole pack at once (no vertical scrolling) whenever the
 * smallest allowed cell still fits. Pure so it can be unit tested without a DOM.
 */

export const GRID_GAP_PX = 4
export const TAB_SIZE_PX = 32
export const TAB_GAP_PX = 4

export interface GridProfile {
    /** Preferred number of columns. */
    targetCols: number
    minCell: number
    maxCell: number
}

/** Phone-sized panel (narrow container). */
export const PHONE_PROFILE: GridProfile = { targetCols: 8, minCell: 40, maxCell: 72 }
/** Wide panel (chat column on a computer is 640px at most; the spreadsheet sticker window is 800px). */
export const DESKTOP_PROFILE: GridProfile = { targetCols: 12, minCell: 44, maxCell: 96 }
/** Containers at least this wide use the desktop profile. */
export const DESKTOP_MIN_WIDTH_PX = 600

export interface GridLayout {
    cols: number
    /** Cell edge in px (integer). */
    cell: number
    rows: number
    /** True when even the smallest cell cannot show the whole pack: the grid scrolls vertically. */
    scroll: boolean
}

export function profileForWidth(widthPx: number): GridProfile {
    return widthPx >= DESKTOP_MIN_WIDTH_PX ? DESKTOP_PROFILE : PHONE_PROFILE
}

/**
 * Pick the column count and cell size for `n` stickers in a (width x height) box.
 * Among the layouts that fit without scrolling it takes the largest cell (fewest columns on a tie), so a
 * small pack gets few big cells and a 48 pack gets the target column count. Columns may go past the target
 * (up to what the width allows at the minimum cell) only when the target cannot fit the pack.
 */
export function computeStickerGrid(n: number, widthPx: number, heightPx: number, profile: GridProfile = profileForWidth(widthPx)): GridLayout {
    const g = GRID_GAP_PX
    const count = Math.max(0, Math.floor(n))
    const maxFitCols = Math.max(1, Math.floor((widthPx + g) / (profile.minCell + g)))
    const widthCell = (cols: number) => Math.floor((widthPx - (cols - 1) * g) / cols)
    const layoutFor = (cols: number): GridLayout => {
        const rows = Math.max(1, Math.ceil(count / cols))
        const heightCell = Math.floor((heightPx - (rows - 1) * g) / rows)
        const cell = Math.max(1, Math.min(profile.maxCell, widthCell(cols), heightCell))
        return { cols, cell, rows, scroll: cell < profile.minCell }
    }
    if (count === 0) return { cols: Math.min(profile.targetCols, maxFitCols), cell: profile.minCell, rows: 0, scroll: false }

    const search = (limit: number): GridLayout | null => {
        let best: GridLayout | null = null
        for (let cols = 1; cols <= Math.min(limit, count); cols++) {
            const l = layoutFor(cols)
            if (l.scroll) continue
            if (!best || l.cell > best.cell) best = l
        }
        return best
    }
    const fitted = search(Math.min(profile.targetCols, maxFitCols)) ?? search(maxFitCols)
    if (fitted) return fitted
    // Does not fit even at the smallest cell: scroll vertically at the target columns.
    const cols = Math.min(profile.targetCols, maxFitCols, count)
    const rows = Math.max(1, Math.ceil(count / cols))
    return { cols, cell: Math.max(1, Math.min(profile.minCell, widthCell(cols))), rows, scroll: true }
}

/**
 * Whether the tab row (1 "recent" tab + `packCount` pack tabs) fits in at most two wrapped rows
 * (returns the row count 1 or 2) or needs a horizontal scroll (returns 0).
 */
export function tabRowCount(packCount: number, widthPx: number): 0 | 1 | 2 {
    const total = packCount + 1
    const perRow = Math.max(1, Math.floor((widthPx + TAB_GAP_PX) / (TAB_SIZE_PX + TAB_GAP_PX)))
    if (total <= perRow) return 1
    if (total <= perRow * 2) return 2
    return 0
}

/** Phone panel height: the remembered keyboard height clamped to 300..340 and at most 45% of the visible height. */
export function phonePanelHeight(keyboardPx: number | null, visibleHeightPx: number): number {
    const base = keyboardPx == null ? 340 : Math.min(340, Math.max(300, Math.round(keyboardPx)))
    const cap = Math.floor(visibleHeightPx * 0.45)
    return Math.max(240, Math.min(base, cap > 0 ? cap : base))
}

export type TabMode = 1 | 2 | 'scroll'

/** Height of the tab strip (buttons plus the 1px bottom border). */
export function tabStripHeight(mode: TabMode): number {
    const rows = mode === 2 ? 2 : 1
    return rows * TAB_SIZE_PX + (rows - 1) * TAB_GAP_PX + 1
}

export interface PanelPlan {
    tabMode: TabMode
    grid: GridLayout
}

/**
 * Decide the tab strip mode and the grid together. `contentHeightPx` is the panel height available to the tab
 * strip plus the grid area (grid vertical padding included). The tabs wrap to two rows when they must; if that
 * leaves too little room to show the whole pack, a single horizontally scrolling tab row is preferred over a
 * vertically scrolling grid. If nothing lets the pack fit, the natural tab mode wins and the grid scrolls.
 */
export function planStickerPanel(opts: {
    n: number
    packCount: number
    widthPx: number
    contentHeightPx: number
    gridPadY: number
}): PanelPlan {
    const natural = tabRowCount(opts.packCount, opts.widthPx)
    const modes: TabMode[] = natural === 0 ? ['scroll'] : natural === 1 ? [1] : [2, 'scroll']
    let first: PanelPlan | null = null
    for (const tabMode of modes) {
        const h = Math.max(0, opts.contentHeightPx - tabStripHeight(tabMode) - opts.gridPadY * 2)
        const grid = computeStickerGrid(opts.n, opts.widthPx, h)
        const plan = { tabMode, grid }
        if (!first) first = plan
        if (!grid.scroll) return plan
    }
    return first as PanelPlan
}
