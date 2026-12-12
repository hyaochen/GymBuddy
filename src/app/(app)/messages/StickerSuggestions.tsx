"use client"

import { cn } from "@/lib/utils"
import { stickerUrl, type StickerMatch } from "@/lib/dm-stickers"

/**
 * Related stickers while typing: one row of up to 8 small thumbnails. `bar` sits right above the phone input,
 * `popup` is the spreadsheet autocomplete list (positioned by the parent). Buttons keep the editor focused.
 */
export default function StickerSuggestions({
    matches,
    variant,
    onPick,
    style,
}: {
    matches: StickerMatch[]
    variant: "bar" | "popup"
    onPick: (m: StickerMatch) => void
    style?: React.CSSProperties
}) {
    if (matches.length === 0) return null
    return (
        <div
            role="listbox"
            aria-label="相關貼圖"
            data-testid="sticker-suggest"
            style={style}
            className={cn(
                "flex items-center gap-1",
                variant === "bar"
                    ? "overflow-x-auto rounded-xl border border-border bg-card px-1.5 py-1"
                    : "rounded border border-slate-400 bg-white p-1 shadow-lg",
            )}
        >
            {matches.map(m => (
                <button
                    key={m.sticker.id}
                    type="button"
                    role="option"
                    aria-selected="false"
                    aria-label="插入相關貼圖"
                    data-testid="sticker-suggest-item"
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => onPick(m)}
                    className={cn(
                        "flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg p-0.5",
                        variant === "bar" ? "hover:bg-muted active:bg-muted" : "hover:bg-slate-100 active:bg-slate-200",
                    )}
                >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={stickerUrl(m.sticker)} alt="" draggable={false} className="max-h-full max-w-full object-contain" />
                </button>
            ))}
        </div>
    )
}
