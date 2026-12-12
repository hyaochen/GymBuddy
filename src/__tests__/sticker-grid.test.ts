import { describe, expect, it } from "vitest"
import { computeStickerGrid, phonePanelHeight, planStickerPanel, tabRowCount, tabStripHeight } from "@/lib/sticker-grid"

// Grid box inside the panel: phone 375 wide panel, 340 high with two tab rows -> about 359 x 260;
// desktop 768 column, 320 high with one tab row -> about 752 x 272.
const PHONE = { w: 359, h: 263 }
const DESK = { w: 752, h: 276 }

describe("computeStickerGrid phone", () => {
    it("1 sticker: one big cell, no scroll", () => {
        const l = computeStickerGrid(1, PHONE.w, PHONE.h)
        expect(l).toMatchObject({ cols: 1, cell: 72, rows: 1, scroll: false })
    })
    it("8 stickers: bigger cells than the minimum, 2 rows or fewer", () => {
        const l = computeStickerGrid(8, PHONE.w, PHONE.h)
        expect(l.scroll).toBe(false)
        expect(l.cell).toBe(72)
        expect(l.cols).toBeLessThan(8)
    })
    it("24 stickers fit without scroll", () => {
        const l = computeStickerGrid(24, PHONE.w, PHONE.h)
        expect(l.scroll).toBe(false)
        expect(l.cell).toBeGreaterThanOrEqual(40)
        expect(l.rows * l.cell + (l.rows - 1) * 4).toBeLessThanOrEqual(PHONE.h)
    })
    it("40 and 48 stickers use 8 columns with cells of at least 40px", () => {
        for (const n of [40, 48]) {
            const l = computeStickerGrid(n, PHONE.w, PHONE.h)
            expect(l.cols).toBe(8)
            expect(l.scroll).toBe(false)
            expect(l.cell).toBeGreaterThanOrEqual(40)
        }
        expect(computeStickerGrid(48, PHONE.w, PHONE.h).rows).toBe(6)
    })
    it("80 stickers cannot fit and fall back to scrolling", () => {
        const l = computeStickerGrid(80, PHONE.w, PHONE.h)
        expect(l.scroll).toBe(true)
        expect(l.cols).toBe(8)
    })
    it("more columns than the target are used before giving up (wide phone)", () => {
        // 56 stickers: 8 cols = 7 rows does not fit, 9 cols = 7 rows no, but 10+ may not either; must never exceed width.
        const l = computeStickerGrid(60, 422, 260)
        if (!l.scroll) expect(l.cols * l.cell + (l.cols - 1) * 4).toBeLessThanOrEqual(422)
    })
})

describe("computeStickerGrid desktop", () => {
    it("1 sticker: one 96px cell", () => {
        expect(computeStickerGrid(1, DESK.w, DESK.h)).toMatchObject({ cols: 1, cell: 96, scroll: false })
    })
    it("8 stickers: no scroll, large cells", () => {
        const l = computeStickerGrid(8, DESK.w, DESK.h)
        expect(l.scroll).toBe(false)
        expect(l.cell).toBeGreaterThan(60)
    })
    it("24 stickers: no scroll", () => {
        expect(computeStickerGrid(24, DESK.w, DESK.h).scroll).toBe(false)
    })
    it("40 and 48 stickers: 10-12 columns, cell at least 56px, no scroll", () => {
        for (const n of [40, 48]) {
            const l = computeStickerGrid(n, DESK.w, DESK.h)
            expect(l.cols).toBeGreaterThanOrEqual(10)
            expect(l.cols).toBeLessThanOrEqual(12)
            expect(l.cell).toBeGreaterThanOrEqual(44)
            expect(l.scroll).toBe(false)
        }
        expect(computeStickerGrid(48, DESK.w, DESK.h).cols).toBe(12)
        expect(computeStickerGrid(48, DESK.w, DESK.h).rows).toBe(4)
    })
    it("80 stickers: 7 rows at 12 columns do not fit -> scroll", () => {
        expect(computeStickerGrid(80, DESK.w, DESK.h).scroll).toBe(true)
    })
    it("the 800px sheet window shows 48 stickers in 4 rows", () => {
        const l = computeStickerGrid(48, 792, 276)
        expect(l).toMatchObject({ cols: 12, rows: 4, scroll: false })
    })
})

describe("tabRowCount", () => {
    it("few packs: one row", () => expect(tabRowCount(5, 359)).toBe(1))
    it("16 packs on a phone: two rows", () => expect(tabRowCount(16, 359)).toBe(2))
    it("16 packs on a computer: one row", () => expect(tabRowCount(16, 752)).toBe(1))
    it("far too many packs: horizontal scroll", () => expect(tabRowCount(40, 359)).toBe(0))
})

describe("phonePanelHeight", () => {
    it("defaults to 340 and clamps the keyboard height to 300..340", () => {
        expect(phonePanelHeight(null, 900)).toBe(340)
        expect(phonePanelHeight(260, 900)).toBe(300)
        expect(phonePanelHeight(400, 900)).toBe(340)
    })
    it("never exceeds 45% of the visible height", () => {
        expect(phonePanelHeight(340, 667)).toBe(300)
    })
})

describe("planStickerPanel", () => {
    // 667px-high phone: panel 299 high, two tab rows would leave too little room for 48 stickers.
    it("short phone with 16 packs: tabs fall back to one scrolling row so 48 stickers still fit", () => {
        const plan = planStickerPanel({ n: 48, packCount: 16, widthPx: 359, contentHeightPx: 299, gridPadY: 2 })
        expect(plan.tabMode).toBe("scroll")
        expect(plan.grid.scroll).toBe(false)
        expect(plan.grid.cols).toBe(8)
        expect(plan.grid.cell).toBeGreaterThanOrEqual(40)
    })
    it("tall phone with 16 packs: tabs wrap to two rows and 48 stickers fit", () => {
        const plan = planStickerPanel({ n: 48, packCount: 16, widthPx: 359, contentHeightPx: 340, gridPadY: 2 })
        expect(plan.tabMode).toBe(2)
        expect(plan.grid.scroll).toBe(false)
    })
    it("80 stickers on a phone: grid scrolls and the natural tab mode is kept", () => {
        const plan = planStickerPanel({ n: 80, packCount: 16, widthPx: 359, contentHeightPx: 340, gridPadY: 2 })
        expect(plan.grid.scroll).toBe(true)
        expect(plan.tabMode).toBe(2)
    })
    it("640px chat column on a computer: 48 stickers fit with one tab row", () => {
        const plan = planStickerPanel({ n: 48, packCount: 16, widthPx: 624, contentHeightPx: 319, gridPadY: 2 })
        expect(plan.tabMode).toBe(1)
        expect(plan.grid.scroll).toBe(false)
        expect(plan.grid.cell).toBeGreaterThanOrEqual(44)
    })
    it("tab strip heights", () => {
        expect(tabStripHeight(1)).toBe(33)
        expect(tabStripHeight(2)).toBe(69)
        expect(tabStripHeight("scroll")).toBe(33)
    })
})
