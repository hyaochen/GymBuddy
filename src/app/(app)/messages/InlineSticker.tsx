"use client"

import { useState } from "react"
import { STICKER_TEXT, parseBodyParts, stickerUrl, type StickerRef } from "@/lib/dm-stickers"

/** Height of an inline sticker relative to the surrounding text. */
export const INLINE_STICKER_EM = 1.4

/** One inline sticker inside text. A deleted sticker (missing from the map, or its image fails) is drawn as plain "[貼圖]". */
export function InlineSticker({ sticker, onLoad }: { sticker: StickerRef | undefined; onLoad?: () => void }) {
    const [failed, setFailed] = useState(false)
    if (!sticker || failed) return <span data-testid="inline-sticker-removed">{STICKER_TEXT}</span>
    const width = Math.min(3, (INLINE_STICKER_EM * sticker.w) / Math.max(1, sticker.h))
    return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
            data-testid="inline-sticker"
            src={stickerUrl(sticker)}
            alt={STICKER_TEXT}
            loading="lazy"
            draggable={false}
            onLoad={onLoad}
            onError={() => setFailed(true)}
            style={{ height: `${INLINE_STICKER_EM}em`, width: `${width.toFixed(2)}em` }}
            className="mx-px inline-block select-none object-contain align-text-bottom"
        />
    )
}

/** A message body with its `[[s:id]]` tokens drawn as small images, same height as the text. */
export function RichText({ body, stickers, onImageLoad }: { body: string; stickers?: Record<string, StickerRef>; onImageLoad?: () => void }) {
    return (
        <>
            {parseBodyParts(body).map((p, i) =>
                p.t === "text" ? <span key={i}>{p.v}</span> : <InlineSticker key={i} sticker={stickers?.[p.id]} onLoad={onImageLoad} />,
            )}
        </>
    )
}
