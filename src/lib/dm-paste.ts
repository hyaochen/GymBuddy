/** Pasting an image into a message box (Ctrl/Cmd+V, long-press paste on phones). */

interface PasteItemLike {
    kind: string
    type: string
    getAsFile(): File | null
}

export interface PasteDataLike {
    items?: ArrayLike<PasteItemLike> | null
    files?: ArrayLike<File> | null
    getData?: (format: string) => string
}

/**
 * Images on the clipboard, in order. Empty when the clipboard also carries real text (copying a cell range from
 * Excel puts text and a picture side by side: the text wins and pastes as usual) or when it holds no image.
 */
export function getPasteImages(data: PasteDataLike | null | undefined): File[] {
    if (!data) return []
    let text = ""
    try {
        text = data.getData?.("text/plain") ?? ""
    } catch {
        text = ""
    }
    if (text.trim()) return []
    const out: File[] = []
    const items = data.items ? Array.from(data.items) : []
    for (const it of items) {
        if (it.kind === "file" && it.type.startsWith("image/")) {
            const f = it.getAsFile()
            if (f) out.push(f)
        }
    }
    if (out.length === 0 && data.files) {
        for (const f of Array.from(data.files)) if (f.type.startsWith("image/")) out.push(f)
    }
    return out
}

/** Only the first picture is used when several are pasted at once; the user is told. */
export const PASTE_MULTI_NOTICE = "一次只能貼一張圖片，已使用第一張"
