import { describe, it, expect, beforeEach } from "vitest"
import {
    CHAT_COLS_KEY,
    MIN_COL_W,
    MAX_COL_W,
    clampColWidth,
    defaultChatWidths,
    loadColWidths,
    parseStoredWidths,
    saveColWidths,
} from "@/lib/sheet-cols"
import { joinNotes, rowNotes } from "@/lib/sheet-notes"
import type { DmMessageDto } from "@/lib/dm-messages"

function msg(over: Partial<DmMessageDto>): DmMessageDto {
    return {
        id: "m1",
        mine: true,
        kind: "text",
        call: null,
        body: "今天的進度表",
        hasImage: false,
        ephemeral: false,
        readAt: null,
        createdAt: new Date(2026, 11, 12, 21, 40).toISOString(),
        replyTo: null,
        ...over,
    }
}

describe("D 欄備註", () => {
    const now = new Date(2026, 11, 12, 21, 50).getTime()

    it("自己送出的每一則都有狀態，不只最後一則", () => {
        const read = new Date(2026, 11, 12, 21, 52).toISOString()
        const list = [
            msg({ id: "a", readAt: read }),
            msg({ id: "b", readAt: null }),
            msg({ id: "c", readAt: null }),
        ]
        const notes = list.map(m => joinNotes(rowNotes(m, now)))
        expect(notes[0]).toBe("已讀 21:52")
        expect(notes[1]).toBe("未讀")
        expect(notes[2]).toBe("未讀")
    })

    it("對方的訊息與通話紀錄沒有已讀狀態", () => {
        expect(rowNotes(msg({ mine: false }), now)).toEqual([])
        expect(rowNotes(msg({ kind: "call" }), now)).toEqual([])
    })

    it("回覆註記與已不存在", () => {
        const withReply = msg({ replyTo: { id: "x", body: "明天交報告", hasImage: false } as never })
        expect(joinNotes(rowNotes(withReply, now))).toBe("未讀｜回覆：明天交報告")
        expect(joinNotes(rowNotes(msg({ mine: false, replyTo: "gone" }), now))).toBe("回覆：(已不存在)")
    })

    it("自動清除：未讀顯示已讀後清除，已讀顯示剩餘秒數，多個備註用｜分隔", () => {
        expect(joinNotes(rowNotes(msg({ ephemeral: true }), now))).toBe("未讀｜已讀後自動清除")
        const readAt = new Date(now - 10_000).toISOString()
        expect(joinNotes(rowNotes(msg({ ephemeral: true, readAt }), now))).toMatch(/^已讀 \d\d:\d\d｜自動清除 20s$/)
    })
})

describe("欄寬", () => {
    beforeEach(() => {
        const store = new Map<string, string>()
        ;(globalThis as { localStorage?: unknown }).localStorage = {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
        }
    })

    it("最小與最大寬度", () => {
        expect(clampColWidth(3)).toBe(MIN_COL_W)
        expect(clampColWidth(99999)).toBe(MAX_COL_W)
        expect(clampColWidth(NaN)).toBe(MIN_COL_W)
        expect(clampColWidth(150.4)).toBe(150)
    })

    it("預設比例：1280 與 1920 的 C 不會佔滿，D 明顯比 B 寬", () => {
        for (const vw of [1280, 1920]) {
            const [a, b, c, d] = defaultChatWidths(vw)
            expect(a).toBe(110)
            expect(b).toBe(100)
            expect(c).toBeLessThan(vw * 0.5)
            expect(d).toBeGreaterThanOrEqual(240)
            expect(a + b + c + d + 44).toBeLessThan(vw)
        }
    })

    it("localStorage 存取只有數字，錯誤格式被忽略", () => {
        saveColWidths(CHAT_COLS_KEY, [120, 10, 500, 9000])
        expect(localStorage.getItem(CHAT_COLS_KEY)).toBe(`[120,${MIN_COL_W},500,${MAX_COL_W}]`)
        expect(loadColWidths(CHAT_COLS_KEY, 4)).toEqual([120, MIN_COL_W, 500, MAX_COL_W])
        expect(parseStoredWidths("[1,2]", 4)).toBeNull()
        expect(parseStoredWidths('["a",1,2,3]', 4)).toBeNull()
        expect(parseStoredWidths("not json", 4)).toBeNull()
        expect(parseStoredWidths(null, 4)).toBeNull()
    })
})
