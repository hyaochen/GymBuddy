"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useIsDesktop } from "@/lib/use-is-desktop"
import { useForcedTitle } from "@/lib/use-forced-title"
import DisguisePhone from "./DisguisePhone"
import DisguiseSheet from "./DisguiseSheet"

// Plain grid icon, no brand colours or marks.
const NEUTRAL_FAVICON =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect x='3' y='2' width='26' height='28' rx='4' fill='#4f46e5'/><path d='M9 10h14M9 16h14M9 22h14M15 7v18' stroke='white' stroke-width='2' fill='none'/></svg>",
    )

/**
 * What /messages shows while locked. Phone widths get an empty chat, desktop widths a spreadsheet; both
 * send every submitted text to the server probe. A hit unlocks right away (the server sets the cookie),
 * anything else is ignored without a sound.
 */
export default function DisguiseView({ peerName, onUnlocked }: { peerName: string; onUnlocked: () => void }) {
    const [sheetTitle, setSheetTitle] = useState<string | null>(null)
    const unlockedRef = useRef(false)
    const desktop = useIsDesktop()
    useForcedTitle(desktop ? sheetTitle : null)

    const probe = useCallback(
        async (text: string): Promise<boolean> => {
            try {
                const res = await fetch("/api/messages/disguise/probe", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ text }),
                    cache: "no-store",
                })
                const data = await res.json().catch(() => null)
                if (data && data.u === true && !unlockedRef.current) {
                    unlockedRef.current = true
                    onUnlocked()
                    return true
                }
            } catch {
                // behave like a miss
            }
            return false
        },
        [onUnlocked],
    )

    // Desktop only: the tab icon looks like an ordinary spreadsheet too.
    useEffect(() => {
        if (!desktop) return
        const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'))
        const prevHrefs = links.map(l => l.href)
        for (const l of links) l.href = NEUTRAL_FAVICON
        return () => {
            links.forEach((l, i) => { l.href = prevHrefs[i] })
        }
    }, [desktop])

    return (
        <>
            <div className="md:hidden">
                <DisguisePhone peerName={peerName} onSubmitText={probe} />
            </div>
            <div className="hidden md:block">
                <DisguiseSheet onSubmitText={probe} onTitle={setSheetTitle} />
            </div>
        </>
    )
}
