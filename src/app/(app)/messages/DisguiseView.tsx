"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { SHEET_TITLE } from "@/lib/disguise-sheet"
import DisguisePhone from "./DisguisePhone"
import DisguiseSheet from "./DisguiseSheet"
import PinOverlay from "./PinOverlay"

const CHALLENGE_CLIENT_TTL_MS = 2 * 60 * 1000

// Plain grid icon, no brand colours or marks.
const NEUTRAL_FAVICON =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect x='3' y='2' width='26' height='28' rx='4' fill='#4f46e5'/><path d='M9 10h14M9 16h14M9 22h14M15 7v18' stroke='white' stroke-width='2' fill='none'/></svg>",
    )

/**
 * What /messages shows while locked. Phone widths get an empty chat, desktop widths a spreadsheet; both
 * send every submitted text to the server probe. A hit opens the PIN step, anything else is ignored.
 */
export default function DisguiseView({ peerName, onUnlocked }: { peerName: string; onUnlocked: () => void }) {
    const [challenge, setChallenge] = useState<string | null>(null)
    const challengeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

    const closePin = useCallback(() => {
        if (challengeTimer.current) clearTimeout(challengeTimer.current)
        challengeTimer.current = null
        setChallenge(null)
    }, [])

    const probe = useCallback(async (text: string): Promise<boolean> => {
        try {
            const res = await fetch("/api/messages/disguise/probe", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text }),
                cache: "no-store",
            })
            const data = await res.json().catch(() => null)
            if (data && typeof data.c === "string" && data.c) {
                setChallenge(data.c)
                if (challengeTimer.current) clearTimeout(challengeTimer.current)
                challengeTimer.current = setTimeout(() => setChallenge(null), CHALLENGE_CLIENT_TTL_MS)
                return true
            }
        } catch {
            // behave like a miss
        }
        return false
    }, [])

    const submitPin = useCallback(
        async (pin: string) => {
            const c = challenge
            let ok = false
            try {
                const res = await fetch("/api/messages/disguise/unlock", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ challenge: c, pin }),
                    cache: "no-store",
                })
                const data = await res.json().catch(() => null)
                ok = !!data && data.ok === true
            } catch {
                ok = false
            }
            closePin()
            if (ok) onUnlocked()
            // No error of any kind otherwise: the screen just goes back to the disguise.
        },
        [challenge, closePin, onUnlocked],
    )

    useEffect(() => {
        return () => {
            if (challengeTimer.current) clearTimeout(challengeTimer.current)
        }
    }, [])

    // Desktop only: tab title and icon look like an ordinary spreadsheet while disguised.
    useEffect(() => {
        const mq = window.matchMedia("(min-width: 768px)")
        const prevTitle = document.title
        const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'))
        const prevHrefs = links.map(l => l.href)
        const apply = () => {
            if (mq.matches) {
                document.title = SHEET_TITLE
                for (const l of links) l.href = NEUTRAL_FAVICON
            } else {
                document.title = prevTitle
                links.forEach((l, i) => { l.href = prevHrefs[i] })
            }
        }
        apply()
        mq.addEventListener("change", apply)
        return () => {
            mq.removeEventListener("change", apply)
            document.title = prevTitle
            links.forEach((l, i) => { l.href = prevHrefs[i] })
        }
    }, [])

    return (
        <>
            <div className="md:hidden">
                <DisguisePhone peerName={peerName} onSubmitText={probe} />
            </div>
            <div className="hidden md:block">
                <DisguiseSheet onSubmitText={probe} />
            </div>
            {challenge && <PinOverlay onSubmit={submitPin} onCancel={closePin} />}
        </>
    )
}
