"use client"

import { useEffect, useRef, useState } from "react"
import { registerStickerRefs, type StickerLibraryDto } from "@/lib/dm-stickers"

export interface StickerLibraryState {
    library: StickerLibraryDto
    loading: boolean
    failed: boolean
}

const EMPTY: StickerLibraryDto = { packs: [], recent: [] }

/**
 * The sticker library (packs with keywords, and my frequently used list), loaded once when the real chat mounts and
 * again whenever `refreshKey` changes (a sticker was just used), without a spinner. The panel and the typing
 * suggestions share it, so typing never calls the API. Only the real chat uses this; the disguise screens never do.
 */
export function useStickerLibrary(refreshKey: number, onServerLocked: () => void): StickerLibraryState {
    const [state, setState] = useState<StickerLibraryState>({ library: EMPTY, loading: true, failed: false })
    const lockedCb = useRef(onServerLocked)
    lockedCb.current = onServerLocked

    useEffect(() => {
        let cancelled = false
        fetch("/api/messages/stickers", { cache: "no-store" })
            .then(async res => {
                if (res.headers.get("X-DM-Locked") === "1" || res.status === 404) {
                    lockedCb.current()
                    return null
                }
                if (!res.ok) throw new Error("load failed")
                return (await res.json()) as StickerLibraryDto
            })
            .then(data => {
                if (cancelled || !data) return
                const library = { packs: data.packs ?? [], recent: data.recent ?? [] }
                registerStickerRefs(library.packs.flatMap(p => p.stickers))
                setState({ library, loading: false, failed: false })
            })
            .catch(() => { if (!cancelled) setState(s => ({ ...s, loading: false, failed: s.library === EMPTY })) })
        return () => { cancelled = true }
    }, [refreshKey])

    return state
}
