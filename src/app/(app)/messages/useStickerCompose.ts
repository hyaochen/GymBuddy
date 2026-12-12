"use client"

import { useCallback, useMemo, useRef, useState } from "react"
import {
    DM_INLINE_STICKER_MAX,
    extractStickerIds,
    inputEqualsTerm,
    matchStickers,
    type StickerLibraryDto,
    type StickerMatch,
    type StickerRef,
} from "@/lib/dm-stickers"
import type { ComposerHandle } from "./StickerComposer"

/**
 * What the message input does with stickers, shared by the phone chat and the spreadsheet view:
 * - empty input: a picked sticker is sent as a big sticker
 * - input has text: a picked sticker is inserted into the text as a small inline sticker
 * - typing suggestions (client side, from the library already loaded), closed by Esc or by typing on
 *   - when the input is exactly the matched word a suggestion click sends a big sticker instead
 */
export function useStickerCompose({
    library,
    sendSticker,
    setError,
    composerRef: externalRef,
    insert,
}: {
    /** Pass one in when the view needs the ref before this hook can run. */
    composerRef?: React.RefObject<ComposerHandle | null>
    /** Where an inline sticker goes (default: the composer in `composerRef`). */
    insert?: (s: StickerRef) => void
    library: StickerLibraryDto
    sendSticker: (s: StickerRef) => Promise<boolean>
    setError: (msg: string | null) => void
}) {
    const ownRef = useRef<ComposerHandle>(null)
    const composerRef = externalRef ?? ownRef
    const [text, setText] = useState("")
    const [composing, setComposing] = useState(false)
    const [dismissedAt, setDismissedAt] = useState<string | null>(null)

    const matches: StickerMatch[] = useMemo(
        () => (dismissedAt === text ? [] : matchStickers(text, library, { composing })),
        [text, composing, library, dismissedAt],
    )

    const dismissSuggestions = useCallback(() => setDismissedAt(text), [text])

    /** Click on a sticker (panel or suggestion). `term` is set for suggestions. Returns whether anything happened. */
    const pickSticker = useCallback(
        async (s: StickerRef, term?: string): Promise<boolean> => {
            if (text.trim() === "") return sendSticker(s)
            if (term !== undefined && inputEqualsTerm(text, term)) {
                const previous = text
                setText("")
                const ok = await sendSticker(s)
                if (!ok) setText(previous)
                return ok
            }
            if (extractStickerIds(text).length >= DM_INLINE_STICKER_MAX) {
                setError(`一則訊息最多 ${DM_INLINE_STICKER_MAX} 個貼圖`)
                return false
            }
            setError(null)
            if (insert) insert(s)
            else composerRef.current?.insertSticker(s)
            return true
        },
        [text, sendSticker, setError, insert, composerRef],
    )

    return { composerRef, text, setText, composing, setComposing, matches, dismissSuggestions, pickSticker }
}
