"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useCall } from "@/components/call/CallProvider"
import {
    DM_BLUR_HOLD_MS,
    DM_HEARTBEAT_MS,
    DM_LOCKED_EVENT,
    DM_UNLOCKED_EVENT,
    shouldIdleLock,
} from "@/lib/dm-lock-events"
import { useIsDesktop } from "@/lib/use-is-desktop"
import DisguiseView from "./DisguiseView"
import DisguiseSettingsDialog from "./DisguiseSettingsDialog"
import MessagesClient from "./MessagesClient"
import SheetChat from "./SheetChat"
import StickerManager from "./StickerManager"

type View = "chat" | "stickers"

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "touchmove", "scroll"] as const

/**
 * Decides what /messages shows. With disguise on and no unlock: only the fake screen is mounted,
 * so no real message exists in client memory. Locking unmounts the real chat. With disguise on, desktop
 * widths show the real conversation as a spreadsheet (SheetChat), phones show the normal chat.
 */
export default function MessagesShell({
    meId,
    peerName,
    disguiseEnabled,
    initiallyLocked,
    isStickerAdmin,
    initialView,
}: {
    meId: string
    peerName: string
    disguiseEnabled: boolean
    initiallyLocked: boolean
    isStickerAdmin: boolean
    initialView: View
}) {
    // The sticker page is a view of this same shell (not a separate route navigation), so switching to it
    // never counts as "leaving /messages" and never revokes the unlock.
    const [view, setView] = useState<View>(isStickerAdmin && initialView === "stickers" ? "stickers" : "chat")
    const [enabled, setEnabled] = useState(disguiseEnabled)
    const [locked, setLocked] = useState(disguiseEnabled && initiallyLocked)
    const [settingsOpen, setSettingsOpen] = useState(false)
    const call = useCall()
    const isDesktop = useIsDesktop()
    // Desktop with disguise on: the real conversation is a spreadsheet too.
    const sheetMode = enabled && isDesktop
    const setCallSheetMode = call?.setSheetMode
    useEffect(() => {
        setCallSheetMode?.(sheetMode ? (locked ? "locked" : "open") : null)
    }, [setCallSheetMode, sheetMode, locked])
    useEffect(() => () => setCallSheetMode?.(null), [setCallSheetMode])
    const callPhaseRef = useRef(call?.phase)
    useEffect(() => {
        callPhaseRef.current = call?.phase
    }, [call?.phase])

    const lockedRef = useRef(locked)
    useEffect(() => {
        lockedRef.current = locked
    }, [locked])
    const enabledRef = useRef(enabled)
    useEffect(() => {
        enabledRef.current = enabled
    }, [enabled])

    const lastActivity = useRef(0)
    const blurHoldUntil = useRef(0)

    /** Lock now: drop the real chat from the screen and from memory, then revoke the token on the server. */
    const lock = useCallback((tellServer: boolean) => {
        if (!enabledRef.current) return
        lockedRef.current = true
        setLocked(true)
        setSettingsOpen(false)
        window.dispatchEvent(new Event(DM_LOCKED_EVENT))
        if (tellServer) {
            fetch("/api/messages/disguise/lock", { method: "POST", keepalive: true }).catch(() => undefined)
        }
    }, [])

    const onUnlocked = useCallback(() => {
        lastActivity.current = Date.now()
        lockedRef.current = false
        setLocked(false)
        window.dispatchEvent(new Event(DM_UNLOCKED_EVENT))
    }, [])

    const onServerLocked = useCallback(() => lock(false), [lock])

    const touchActivity = useCallback(() => {
        lastActivity.current = Date.now()
    }, [])

    const holdBlur = useCallback(() => {
        blurHoldUntil.current = Date.now() + DM_BLUR_HOLD_MS
    }, [])

    // Auto lock while unlocked: leaving the page, losing focus, going idle; plus the keep-alive.
    useEffect(() => {
        if (!enabled || locked) return
        lastActivity.current = Date.now()

        const onVisibility = () => {
            if (document.visibilityState === "hidden") lock(true)
        }
        const onPageHide = () => lock(true)
        const onPageShow = (e: PageTransitionEvent) => {
            // Restored from the back/forward cache: never trust what was frozen on screen.
            if (e.persisted) lock(true)
        }
        const onBlur = () => {
            if (Date.now() < blurHoldUntil.current) return
            lock(true)
        }
        const onFocus = () => {
            blurHoldUntil.current = 0
        }
        const onActivity = () => {
            lastActivity.current = Date.now()
        }

        document.addEventListener("visibilitychange", onVisibility)
        window.addEventListener("pagehide", onPageHide)
        window.addEventListener("pageshow", onPageShow)
        window.addEventListener("blur", onBlur)
        window.addEventListener("focus", onFocus)
        for (const ev of ACTIVITY_EVENTS) window.addEventListener(ev, onActivity, { passive: true, capture: true })

        const idleTimer = setInterval(() => {
            if (shouldIdleLock(Date.now(), lastActivity.current, callPhaseRef.current)) lock(true)
        }, 5000)

        const beat = setInterval(async () => {
            if (document.visibilityState !== "visible") return
            try {
                const res = await fetch("/api/messages/disguise/heartbeat", { method: "POST", cache: "no-store" })
                if (res.status === 404) return lock(false)
                const data = await res.json().catch(() => null)
                if (data && data.unlocked === false) lock(false)
            } catch {
                // offline: the server TTL will end the session on its own
            }
        }, DM_HEARTBEAT_MS)

        return () => {
            document.removeEventListener("visibilitychange", onVisibility)
            window.removeEventListener("pagehide", onPageHide)
            window.removeEventListener("pageshow", onPageShow)
            window.removeEventListener("blur", onBlur)
            window.removeEventListener("focus", onFocus)
            for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, onActivity, { capture: true })
            clearInterval(idleTimer)
            clearInterval(beat)
        }
    }, [enabled, locked, lock])

    // Navigating away from /messages while unlocked counts as "switching away".
    useEffect(() => {
        return () => {
            if (enabledRef.current && !lockedRef.current) {
                window.dispatchEvent(new Event(DM_LOCKED_EVENT))
                fetch("/api/messages/disguise/lock", { method: "POST", keepalive: true }).catch(() => undefined)
            }
        }
    }, [])

    if (enabled && locked) {
        return <DisguiseView peerName={peerName} onUnlocked={onUnlocked} />
    }

    return (
        <>
            {view === "stickers" && isStickerAdmin ? (
                <StickerManager
                    disguiseEnabled={enabled}
                    onBack={() => {
                        setView("chat")
                        // Opened through /messages/stickers: the address bar should say /messages again.
                        if (window.location.pathname.startsWith("/messages/stickers")) {
                            window.history.replaceState(window.history.state, "", "/messages")
                        }
                    }}
                    onServerLocked={onServerLocked}
                    onHoldBlur={holdBlur}
                    onActivity={touchActivity}
                />
            ) : sheetMode ? (
                <SheetChat
                    meId={meId}
                    peerName={peerName}
                    onOpenDisguiseSettings={() => setSettingsOpen(true)}
                    onServerLocked={onServerLocked}
                    onHoldBlur={holdBlur}
                    isStickerAdmin={isStickerAdmin}
                    onOpenStickers={() => setView("stickers")}
                />
            ) : (
                <MessagesClient
                    meId={meId}
                    peerName={peerName}
                    disguiseEnabled={enabled}
                    onOpenDisguiseSettings={() => setSettingsOpen(true)}
                    onServerLocked={onServerLocked}
                    onHoldBlur={holdBlur}
                    isStickerAdmin={isStickerAdmin}
                    onOpenStickers={() => setView("stickers")}
                />
            )}
            <DisguiseSettingsDialog
                sheet={sheetMode}
                open={settingsOpen}
                onOpenChange={setSettingsOpen}
                enabled={enabled}
                onSaved={() => {
                    // The server has already locked every device; follow it.
                    setEnabled(true)
                    enabledRef.current = true
                    lock(false)
                }}
                onRemoved={() => {
                    setEnabled(false)
                    enabledRef.current = false
                    setSettingsOpen(false)
                }}
            />
        </>
    )
}
