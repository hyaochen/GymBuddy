"use client"

import { useEffect, useState } from "react"
import { Clock, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { stickerUrl, type StickerLibraryDto, type StickerRef } from "@/lib/dm-stickers"

const EMPTY: StickerLibraryDto = { packs: [], recent: [] }

/**
 * LINE style sticker picker: a tab row (frequently used first, then one tab per pack) over a grid.
 * `fake` renders the same frame with nothing in it and never touches the network; the disguise screen uses it.
 */
export default function StickerPanel({
    heightPx,
    fake = false,
    sheet = false,
    disabled = false,
    onPick,
    onServerLocked,
}: {
    heightPx: number
    fake?: boolean
    /** Spreadsheet look (slate, no theme colours) for the desktop sheet view. */
    sheet?: boolean
    disabled?: boolean
    onPick?: (sticker: StickerRef) => void
    onServerLocked?: () => void
}) {
    const [library, setLibrary] = useState<StickerLibraryDto>(EMPTY)
    const [loading, setLoading] = useState(!fake)
    const [failed, setFailed] = useState(false)
    const [tab, setTab] = useState<string | null>(null)

    useEffect(() => {
        if (fake) return
        let cancelled = false
        fetch("/api/messages/stickers", { cache: "no-store" })
            .then(async res => {
                if (res.headers.get("X-DM-Locked") === "1" || res.status === 404) {
                    onServerLocked?.()
                    return null
                }
                if (!res.ok) throw new Error("load failed")
                return (await res.json()) as StickerLibraryDto
            })
            .then(data => {
                if (cancelled || !data) return
                setLibrary({ packs: data.packs ?? [], recent: data.recent ?? [] })
            })
            .catch(() => { if (!cancelled) setFailed(true) })
            .finally(() => { if (!cancelled) setLoading(false) })
        return () => { cancelled = true }
    }, [fake, onServerLocked])

    const muted = sheet ? "text-slate-500" : "text-muted-foreground"
    const packs = library.packs
    const hasRecent = library.recent.length > 0
    // Frequently used first when there is anything; otherwise the first pack.
    const active = tab === "recent" && hasRecent ? "recent" : packs.find(p => p.id === tab)?.id ?? (hasRecent ? "recent" : packs[0]?.id ?? null)
    const shown: StickerRef[] = active === "recent" ? library.recent : packs.find(p => p.id === active)?.stickers ?? []
    const empty = !loading && packs.length === 0 && !hasRecent

    return (
        <div
            data-testid="sticker-panel"
            style={{ height: heightPx }}
            className={cn(
                "flex flex-shrink-0 flex-col pb-[env(safe-area-inset-bottom,0px)] md:!h-72",
                sheet ? "bg-white text-slate-800" : "border-t border-border bg-background"
            )}
        >
            <div role="tablist" aria-label="貼圖分類" className={cn("flex flex-shrink-0 items-center gap-1 overflow-x-auto border-b px-2 py-1", sheet ? "border-slate-200" : "border-border")}>
                <button
                    type="button"
                    role="tab"
                    aria-selected={active === "recent"}
                    aria-label="常用"
                    title="常用"
                    data-testid="sticker-tab-recent"
                    onClick={() => setTab("recent")}
                    className={cn(
                        "flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg",
                        sheet
                            ? active === "recent" ? "bg-slate-200 text-slate-800" : "text-slate-500 hover:bg-slate-100"
                            : active === "recent" ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60"
                    )}
                >
                    <Clock className="h-5 w-5" aria-hidden="true" />
                </button>
                {packs.map(p => {
                    const first = p.stickers[0]
                    return (
                        <button
                            key={p.id}
                            type="button"
                            role="tab"
                            aria-selected={active === p.id}
                            aria-label={p.name}
                            title={p.name}
                            data-testid="sticker-tab-pack"
                            onClick={() => setTab(p.id)}
                            className={cn(
                                "flex h-10 w-10 flex-shrink-0 items-center justify-center overflow-hidden rounded-lg p-1",
                                sheet
                                    ? active === p.id ? "bg-slate-200" : "hover:bg-slate-100"
                                    : active === p.id ? "bg-muted" : "hover:bg-muted/60"
                            )}
                        >
                            {first ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={stickerUrl(first)} alt="" draggable={false} className="h-full w-full object-contain" />
                            ) : (
                                <span className={cn("text-xs", muted)}>{Array.from(p.name)[0]}</span>
                            )}
                        </button>
                    )
                })}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
                {loading && (
                    <div className={cn("flex justify-center py-8", muted)}>
                        <Loader2 className="h-5 w-5 animate-spin" />
                    </div>
                )}
                {failed && <p className={cn("py-8 text-center text-sm", muted)}>貼圖載入失敗</p>}
                {(empty || (fake && !loading)) && <p className={cn("py-8 text-center text-sm", muted)}>目前沒有貼圖</p>}
                {!loading && !failed && !empty && shown.length === 0 && (
                    <p className={cn("py-8 text-center text-sm", muted)}>
                        {active === "recent" ? "還沒有常用貼圖" : "這組還沒有貼圖"}
                    </p>
                )}
                {shown.length > 0 && (
                    <div className="grid grid-cols-4 gap-1 min-[400px]:grid-cols-5 md:grid-cols-6 lg:grid-cols-8">
                        {shown.map(s => (
                            <button
                                key={s.id}
                                type="button"
                                data-testid="sticker-cell"
                                disabled={disabled}
                                aria-label="傳送貼圖"
                                onClick={() => onPick?.(s)}
                                className={cn(
                                    "flex aspect-square items-center justify-center rounded-lg p-1 disabled:opacity-50",
                                    sheet ? "hover:bg-slate-100 active:bg-slate-200" : "hover:bg-muted active:bg-muted"
                                )}
                            >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={stickerUrl(s)} alt="" loading="lazy" draggable={false} className="max-h-full max-w-full object-contain" />
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </div>
    )
}
