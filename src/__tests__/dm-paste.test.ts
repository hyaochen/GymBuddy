import { describe, it, expect } from "vitest"
import { getPasteImages, type PasteDataLike } from "@/lib/dm-paste"

const png = (name = "截圖.png") => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" })
const item = (type: string, file: File | null, kind = "file") => ({ kind, type, getAsFile: () => file })

describe("貼上圖片", () => {
    it("剪貼簿是圖片時回傳該圖片", () => {
        const f = png()
        const data: PasteDataLike = { items: [item("image/png", f)], getData: () => "" }
        expect(getPasteImages(data)).toEqual([f])
    })

    it("純文字照常貼文字（不攔截）", () => {
        const data: PasteDataLike = { items: [item("text/plain", null, "string")], getData: () => "今天的進度" }
        expect(getPasteImages(data)).toEqual([])
    })

    it("文字與圖片並存（從試算表複製儲存格）時以文字為準", () => {
        const data: PasteDataLike = { items: [item("image/png", png())], getData: t => (t === "text/plain" ? "12\t34" : "") }
        expect(getPasteImages(data)).toEqual([])
    })

    it("一次貼多張依序回傳，非圖片檔忽略", () => {
        const a = png("甲.png")
        const b = png("乙.png")
        const doc = new File(["x"], "報表.pdf", { type: "application/pdf" })
        const data: PasteDataLike = { items: [item("image/png", a), item("application/pdf", doc), item("image/png", b)], getData: () => "" }
        expect(getPasteImages(data)).toEqual([a, b])
    })

    it("沒有 items 時退回 files；空資料回空陣列", () => {
        const f = png()
        expect(getPasteImages({ files: [f], getData: () => "" })).toEqual([f])
        expect(getPasteImages(null)).toEqual([])
        expect(getPasteImages({})).toEqual([])
    })
})
