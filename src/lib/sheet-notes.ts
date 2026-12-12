import { EPHEMERAL_TTL_MS, type DmMessageDto } from "@/lib/dm-messages"
import { plainBody } from "@/lib/dm-stickers"

/** Text of the note column (D) for each row of the desktop sheet, kept pure so it can be tested. */

export const REPLY_NOTE_CHARS = 24
export const NOTE_SEP = "｜"

export function clip(text: string, n: number): string {
    const chars = Array.from(text.replace(/\s+/g, " ").trim())
    return chars.length > n ? `${chars.slice(0, n).join("")}...` : chars.join("")
}

/** What a quoted message looks like in a note or in the formula bar. */
export function quoteSummary(r: { body: string; hasImage: boolean; isSticker?: boolean }): string {
    if (r.isSticker) return "[貼圖]"
    if (r.body) return clip(plainBody(r.body), REPLY_NOTE_CHARS)
    return r.hasImage ? "[圖片]" : ""
}

export function clockHM(iso: string): string {
    const d = new Date(iso)
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

/**
 * @param nowServerMs current time on the server clock (Date.now() + clock offset)
 */
export function rowNotes(m: DmMessageDto, nowServerMs: number): string[] {
    const notes: string[] = []
    if (m.kind === "call") return notes
    if (m.mine) notes.push(m.readAt ? `已讀 ${clockHM(m.readAt)}` : "未讀")
    if (m.replyTo === "gone") notes.push("回覆：(已不存在)")
    else if (m.replyTo) notes.push(`回覆：${quoteSummary(m.replyTo)}`)
    if (m.ephemeral) {
        if (m.readAt) {
            const left = Math.max(0, Math.ceil((new Date(m.readAt).getTime() + EPHEMERAL_TTL_MS - nowServerMs) / 1000))
            notes.push(`自動清除 ${left}s`)
        } else {
            notes.push("已讀後自動清除")
        }
    }
    return notes
}

export function joinNotes(notes: string[]): string {
    return notes.join(NOTE_SEP)
}
