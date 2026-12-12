"use client"

import { useEffect } from "react"
import { useForcedTitle } from "@/lib/use-forced-title"

export const NEUTRAL_FILE_TITLE = "工作紀錄"

// Plain grid icon, no brand colours or marks.
const NEUTRAL_FAVICON =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect x='3' y='2' width='26' height='28' rx='4' fill='#4f46e5'/><path d='M9 10h14M9 16h14M9 22h14M15 7v18' stroke='white' stroke-width='2' fill='none'/></svg>",
    )

/** Neutral tab title and icon for as long as the caller is mounted. */
export function useNeutralTab(): void {
    useForcedTitle(NEUTRAL_FILE_TITLE)
    useEffect(() => {
        const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'))
        const prevHrefs = links.map(l => l.href)
        for (const l of links) l.href = NEUTRAL_FAVICON
        return () => {
            links.forEach((l, i) => { l.href = prevHrefs[i] })
        }
    }, [])
}
