"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Clock, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { stickerUrl, type StickerRef } from "@/lib/dm-stickers"
import { GRID_GAP_PX, TAB_GAP_PX, TAB_SIZE_PX, planStickerPanel } from "@/lib/sticker-grid"
import type { StickerLibraryState } from "./useStickerLibrary"

const GRID_PAD_X = 8
const GRID_PAD_Y = 2
const LONG_PRESS_MS = 420
const HOVER_PREVIEW_MS = 350

const EMPTY_LIB: StickerLibraryState = { library: { packs: [], recent: [] }, loading: false, failed: false }

/**
 * LINE style sticker picker: a tab row (frequently used first, then one tab per pack) over a grid.
 * The grid sizes itself so the whole pack is visible at once (see lib/sticker-grid); it only scrolls when even the
 * smallest cell cannot hold the pack. Long press (touch) or hover (mouse) shows one sticker enlarged.
 * The data comes from useStickerLibrary (shared with the typing suggestions and refreshed after every send).
 * `fake` renders the same frame with nothing in it and never touches the network; the disguise screen uses it.
 */
export default function StickerPanel({
    heightPx,
    fake = false,
    sheet = false,
    disabled = false,
    lib = EMPTY_LIB,
    onPick,
}: {
    heightPx: number
    fake?: boolean
    /** Spreadsheet look (slate, no theme colours) for the desktop sheet view. */
    sheet?: boolean
    disabled?: boolean
    lib?: StickerLibraryState
    onPick?: (sticker: StickerRef) => void
}) {
    const [tab, setTab] = useState<string | null>(null)
    const { library, loading, failed } = lib
    const areaRef = useRef<HTMLDivElement>(null)
    const tabsRef = useRef<HTMLDivElement>(null)
    // Width of the grid area and the height shared by the tab strip and the grid area (their sum never changes
    // when the tab strip switches between one and two rows, so the plan below cannot flip-flop).
    const [box, setBox] = useState<{ w: number; h: number } | null>(null)
    const [preview, setPreview] = useState<StickerRef | null>(null)
    const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    // A touch long press ends with a synthetic click; it must only close the preview, not send. Clicks until this time are dropped.
    const suppressClickUntil = useRef(0)
    const touchPreview = useRef(false)

    useLayoutEffect(() => {
        const el = areaRef.current
        if (!el) return
        const measure = () => {
            const w = el.clientWidth
            const h = el.clientHeight + (tabsRef.current?.offsetHeight ?? 0)
            setBox(prev => (prev && prev.w === w && prev.h === h ? prev : { w, h }))
        }
        measure()
        const ro = new ResizeObserver(measure)
        ro.observe(el)
        if (tabsRef.current) ro.observe(tabsRef.current)
        return () => ro.disconnect()
    }, [])

    useEffect(() => () => { if (pressTimer.current) clearTimeout(pressTimer.current) }, [])

    const muted = sheet ? "text-slate-500" : "text-muted-foreground"
    const packs = library.packs
    const hasRecent = library.recent.length > 0
    // Frequently used first when there is anything; otherwise the first pack.
    const active = tab === "recent" && hasRecent ? "recent" : packs.find(p => p.id === tab)?.id ?? (hasRecent ? "recent" : packs[0]?.id ?? null)
    const shown: StickerRef[] = active === "recent" ? library.recent : packs.find(p => p.id === active)?.stickers ?? []
    const empty = !loading && packs.length === 0 && !hasRecent

    const plan = box && shown.length > 0
        ? planStickerPanel({ n: shown.length, packCount: packs.length, widthPx: Math.max(0, box.w - GRID_PAD_X * 2), contentHeightPx: box.h, gridPadY: GRID_PAD_Y })
        : null
    const layout = plan?.grid ?? null
    const tabMode = plan?.tabMode ?? 1

    function clearPress() {
        if (pressTimer.current) clearTimeout(pressTimer.current)
        pressTimer.current = null
    }
    function startPress(s: StickerRef, delay: number, touch: boolean) {
        clearPress()
        pressTimer.current = setTimeout(() => {
            touchPreview.current = touch
            setPreview(s)
        }, delay)
    }
    function endPress() {
        clearPress()
        if (touchPreview.current) {
            touchPreview.current = false
            suppressClickUntil.current = Date.now() + 600
        }
        setPreview(null)
    }

    const tabBtn = (isActive: boolean) =>
        cn(
            "flex flex-shrink-0 items-center justify-center overflow-hidden rounded-md",
            sheet
                ? isActive ? "bg-slate-200 text-slate-800" : "text-slate-500 hover:bg-slate-100"
                : isActive ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60"
        )

    return (
        <div
            data-testid="sticker-panel"
            style={{ height: `calc(${heightPx}px + env(safe-area-inset-bottom, 0px))` }}
            className={cn(
                "relative flex flex-shrink-0 flex-col pb-[env(safe-area-inset-bottom,0px)] md:!h-80",
                sheet ? "bg-white text-slate-800" : "border-t border-border bg-background"
            )}
        >
            <div
                role="tablist"
                aria-label="貼圖分類"
                data-testid="sticker-tabs"
                data-rows={tabMode}
                ref={tabsRef}
                style={{ gap: TAB_GAP_PX }}
                className={cn(
                    "flex flex-shrink-0 items-center border-b px-2",
                    tabMode === "scroll" ? "overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" : "flex-wrap",
                    sheet ? "border-slate-200" : "border-border"
                )}
            >
                <button
                    type="button"
                    role="tab"
                    aria-selected={active === "recent"}
                    aria-label="常用"
                    title="常用"
                    data-testid="sticker-tab-recent"
                    onClick={() => setTab("recent")}
                    style={{ width: TAB_SIZE_PX, height: TAB_SIZE_PX }}
                    className={tabBtn(active === "recent")}
                >
                    <Clock className="h-4 w-4" aria-hidden="true" />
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
                            style={{ width: TAB_SIZE_PX, height: TAB_SIZE_PX }}
                            className={cn(tabBtn(active === p.id), "p-0.5")}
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
            <div
                ref={areaRef}
                data-testid="sticker-grid-area"
                data-scroll={layout?.scroll ? "1" : "0"}
                className={cn("min-h-0 flex-1 overscroll-contain", layout?.scroll ? "overflow-y-auto" : "overflow-hidden")}
                style={{ padding: `${GRID_PAD_Y}px ${GRID_PAD_X}px` }}
            >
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
                {layout && (
                    <div
                        data-testid="sticker-grid"
                        data-cols={layout.cols}
                        data-cell={layout.cell}
                        className="grid justify-center"
                        style={{
                            gridTemplateColumns: `repeat(${layout.cols}, ${layout.cell}px)`,
                            gridAutoRows: `${layout.cell}px`,
                            gap: GRID_GAP_PX,
                        }}
                    >
                        {shown.map(s => (
                            <button
                                key={s.id}
                                type="button"
                                data-testid="sticker-cell"
                                disabled={disabled}
                                aria-label="傳送貼圖"
                                onMouseDown={e => e.preventDefault()}
                                onClick={e => {
                                    if (Date.now() < suppressClickUntil.current) {
                                        e.preventDefault()
                                        return
                                    }
                                    onPick?.(s)
                                }}
                                onPointerDown={e => { if (e.pointerType === "touch") startPress(s, LONG_PRESS_MS, true) }}
                                onPointerUp={() => endPress()}
                                onPointerCancel={() => {
                                    // The browser took the gesture over (scrolling): drop the preview and never send.
                                    clearPress()
                                    touchPreview.current = false
                                    setPreview(null)
                                }}
                                onPointerLeave={() => endPress()}
                                onPointerEnter={e => { if (e.pointerType === "mouse") startPress(s, HOVER_PREVIEW_MS, false) }}
                                onContextMenu={e => e.preventDefault()}
                                style={{ WebkitTouchCallout: "none" } as React.CSSProperties}
                                className={cn(
                                    "flex select-none items-center justify-center rounded-md p-0.5 disabled:opacity-50",
                                    sheet ? "hover:bg-slate-100 active:bg-slate-200" : "hover:bg-muted active:bg-muted"
                                )}
                            >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={stickerUrl(s)} alt="" loading="lazy" draggable={false} className="h-full w-full object-contain" />
                            </button>
                        ))}
                    </div>
                )}
            </div>
            {preview && (
                <div
                    data-testid="sticker-preview"
                    data-dm-hold=""
                    aria-hidden="true"
                    className={cn(
                        "pointer-events-none absolute left-1/2 top-12 z-10 -translate-x-1/2 rounded-xl border p-2 shadow-xl",
                        sheet ? "border-slate-300 bg-white" : "border-border bg-background"
                    )}
                >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={stickerUrl(preview)} alt="" draggable={false} className="h-40 w-40 object-contain" />
                </div>
            )}
        </div>
    )
}
