"use client"

import { useState } from "react"
import { fitSticker, stickerUrl, type StickerRef } from "@/lib/dm-stickers"

/** The text shown where a deleted sticker used to be. */
export function StickerRemoved() {
    return (
        <span data-testid="sticker-removed" className="inline-block rounded-xl bg-muted px-3 py-2 text-xs italic text-muted-foreground">
            貼圖已移除
        </span>
    )
}

/** A sticker inside a chat message: no bubble, about 150px on the long edge. Falls back to "removed" if the file is gone. */
export default function StickerImage({ sticker, edge = 150, onLoad }: { sticker: StickerRef; edge?: number; onLoad?: () => void }) {
    const [failed, setFailed] = useState(false)
    if (failed) return <StickerRemoved />
    const { width, height } = fitSticker(sticker.w, sticker.h, edge)
    return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
            data-testid="sticker-image"
            src={stickerUrl(sticker)}
            alt="貼圖"
            width={width}
            height={height}
            draggable={false}
            onLoad={onLoad}
            onError={() => setFailed(true)}
            style={{ width, height }}
            className="select-none object-contain"
        />
    )
}
