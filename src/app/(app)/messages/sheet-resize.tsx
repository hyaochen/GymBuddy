"use client"

import { useRef } from "react"
import { clampColWidth } from "@/lib/sheet-cols"

/** Drag handle on the right edge of a column header: the column behaves like in any spreadsheet. */
export function ColResizeHandle({
    width,
    label,
    onResize,
    onEnd,
}: {
    width: number
    label: string
    onResize: (w: number) => void
    onEnd?: () => void
}) {
    const start = useRef<{ x: number; w: number } | null>(null)
    return (
        <div
            role="separator"
            aria-orientation="vertical"
            aria-label={`調整 ${label} 欄寬`}
            data-testid="col-resize"
            data-col={label}
            onPointerDown={e => {
                e.preventDefault()
                e.stopPropagation()
                e.currentTarget.setPointerCapture(e.pointerId)
                start.current = { x: e.clientX, w: width }
            }}
            onPointerMove={e => {
                if (start.current) onResize(clampColWidth(start.current.w + e.clientX - start.current.x))
            }}
            onPointerUp={() => {
                if (start.current) {
                    start.current = null
                    onEnd?.()
                }
            }}
            onPointerCancel={() => {
                start.current = null
            }}
            className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-indigo-400/60"
        />
    )
}
