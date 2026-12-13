"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useCall } from "@/components/call/CallProvider"
import {
    DM_BLUR_HOLD_MS,
    DM_HEARTBEAT_MS,
    DM_LOCKED_EVENT,
    DM_UNLOCKED_EVENT,
    shouldIdleLock,
} from "@/lib/dm-lock-events"
import {
    EDGE_RESTORE_MS,
    hidePrivacyCover,
    isSystemGestureStart,
    REAL_ROOT_ATTR,
    showPrivacyCover,
} from "@/lib/dm-privacy-cover"
import { DISGUISE_FALLBACK_ALIAS } from "@/lib/dm-alias-const"
import { useIsDesktop } from "@/lib/use-is-desktop"
import { loadDmView, saveDmView, type DmViewMode } from "@/lib/dm-view-pref"
import DisguiseView from "./DisguiseView"
import DmPrivacyCover from "./DmPrivacyCover"
import DisguiseSettingsDialog from "./DisguiseSettingsDialog"
import MessagesClient from "./MessagesClient"
import SheetChat from "./SheetChat"
import StickerManager from "./StickerManager"
import { useDmChat } from "./useDmChat"

type View = "chat" | "stickers"

/**
 * The real conversation. Mounted only while unlocked, so locking drops it (state, polling) from memory.
 * It owns the single chat state and hands it to whichever view is showing, so switching between the
 * spreadsheet and the ordinary chat never refetches or loses a message.
 */
function RealChat({
    meId,
    peerName,
    disguiseEnabled,
    desktopDisguise,
    viewMode,
    onChangeView,
    onOpenDisguiseSettings,
    onServerLocked,
    onHoldBlur,
    isStickerAdmin,
    onOpenStickers,
}: {
    meId: string
    peerName: string
    disguiseEnabled: boolean
    desktopDisguise: boolean
    viewMode: DmViewMode
    onChangeView: (m: DmViewMode) => void
    onOpenDisguiseSettings: () => void
    onServerLocked: () => void
    onHoldBlur: () => void
    isStickerAdmin: boolean
    onOpenStickers: () => void
}) {
    const sentRef = useRef<(() => void) | null>(null)
    const onSent = useCallback(() => sentRef.current?.(), [])
    const chat = useDmChat({ meId, disguiseEnabled, onServerLocked, onSent })
    if (desktopDisguise && viewMode === "sheet") {
        return (
            <SheetChat
                meId={meId}
                peerName={peerName}
                onOpenDisguiseSettings={onOpenDisguiseSettings}
                onServerLocked={onServerLocked}
                onHoldBlur={onHoldBlur}
                isStickerAdmin={isStickerAdmin}
                onOpenStickers={onOpenStickers}
                chat={chat}
                sentRef={sentRef}
                onSwitchToChat={() => onChangeView("chat")}
            />
        )
    }
    return (
        <MessagesClient
            meId={meId}
            peerName={peerName}
            disguiseEnabled={disguiseEnabled}
            onOpenDisguiseSettings={onOpenDisguiseSettings}
            onServerLocked={onServerLocked}
            onHoldBlur={onHoldBlur}
            isStickerAdmin={isStickerAdmin}
            onOpenStickers={onOpenStickers}
            chat={chat}
            sentRef={sentRef}
            fullscreen={desktopDisguise}
            onSwitchToSheet={desktopDisguise ? () => onChangeView("sheet") : undefined}
        />
    )
}

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "beforeinput", "input", "compositionupdate", "wheel", "touchstart", "touchmove", "scroll"] as const

/**
 * Decides what /messages shows. With disguise on and no unlock: only the fake screen is mounted,
 * so no real message exists in client memory. Locking unmounts the real chat. With disguise on, desktop
 * widths show the real conversation as a spreadsheet (SheetChat), phones show the normal chat.
 */
export default function MessagesShell({
    meId,
    peerName: initialPeerName,
    peerAliasSetting: initialAliasSetting,
    disguiseEnabled,
    initiallyLocked,
    isStickerAdmin,
    initialView,
}: {
    meId: string
    peerName: string
    /** The alias this person saved, "" when none. */
    peerAliasSetting: string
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
    // What this person sees for the other side; changed in the settings dialog, never a real name.
    const [peerName, setPeerName] = useState(initialPeerName)
    const [aliasSetting, setAliasSetting] = useState(initialAliasSetting)
    // T-GB-027j: the other person's normal name, only while unlocked with disguise on. Fetched from the
    // server after the unlock token is verified and dropped synchronously on every lock.
    const [unlockedName, setUnlockedName] = useState<string | null>(null)
    const router = useRouter()
    const call = useCall()
    const isDesktop = useIsDesktop()
    // Desktop with disguise on: the real conversation is a spreadsheet too.
    const desktopDisguise = enabled && isDesktop
    // Which view the unlocked desktop disguise shows. Default sheet; the saved choice is read after mount
    // (the server render cannot know it) and only holds "sheet" or "chat", never any content.
    const [viewMode, setViewMode] = useState<DmViewMode>("sheet")
    useEffect(() => {
        setViewMode(loadDmView())
    }, [])
    const changeView = useCallback((m: DmViewMode) => {
        setViewMode(m)
        saveDmView(m)
    }, [])
    // The sheet-styled call UI and settings dialog only go with the spreadsheet (or the fake sheet while locked).
    const sheetMode = desktopDisguise && (locked || viewMode === "sheet")
    const setCallSheetMode = call?.setSheetMode
    useEffect(() => {
        setCallSheetMode?.(sheetMode ? (locked ? "locked" : "open") : null)
    }, [setCallSheetMode, sheetMode, locked])
    useEffect(() => () => setCallSheetMode?.(null), [setCallSheetMode])
    const callPhaseRef = useRef(call?.phase)
    useEffect(() => {
        callPhaseRef.current = call?.phase
    }, [call?.phase])

    const setCallNameOverride = call?.setPeerNameOverride
    const shownName = enabled && !locked && unlockedName ? unlockedName : peerName
    useEffect(() => {
        setCallNameOverride?.(enabled && !locked && unlockedName ? unlockedName : null)
    }, [setCallNameOverride, enabled, locked, unlockedName])
    useEffect(() => () => setCallNameOverride?.(null), [setCallNameOverride])
    useEffect(() => {
        if (!enabled || locked) return
        let cancelled = false
        fetch("/api/messages/peer", { cache: "no-store" })
            .then(r => (r.ok ? r.json() : null))
            .then(d => {
                if (!cancelled && d && typeof d.peerName === "string" && d.peerName) setUnlockedName(d.peerName)
            })
            .catch(() => undefined)
        return () => {
            cancelled = true
        }
    }, [enabled, locked])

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
        setUnlockedName(null)
        setCallNameOverride?.(null)
        setLocked(true)
        setSettingsOpen(false)
        window.dispatchEvent(new Event(DM_LOCKED_EVENT))
        if (tellServer) {
            fetch("/api/messages/disguise/lock", { method: "POST", keepalive: true }).catch(() => undefined)
        }
    }, [setCallNameOverride])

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

        // Cover first, synchronously: iOS snapshots the screen before a React render can land.
        const onVisibility = () => {
            if (document.visibilityState === "hidden") {
                showPrivacyCover()
                lock(true)
            }
        }
        const onPageHide = () => {
            showPrivacyCover()
            lock(true)
        }
        const onFreeze = () => {
            showPrivacyCover()
            lock(true)
        }
        const onPageShow = (e: PageTransitionEvent) => {
            // Restored from the back/forward cache: never trust what was frozen on screen.
            if (e.persisted) lock(true)
        }
        const onBlur = () => {
            if (Date.now() < blurHoldUntil.current) return
            showPrivacyCover()
            lock(true)
        }
        const onFocus = () => {
            blurHoldUntil.current = 0
        }
        const onActivity = () => {
            lastActivity.current = Date.now()
        }
        hidePrivacyCover()

        // Phone only: a touch that starts on the home-indicator strip (or the control-center corner) is the
        // start of a system gesture. iOS snapshots before any background event, so cover now; lift the cover
        // only if the touch ends and the page is still visible and focused shortly after.
        const isPhone = window.matchMedia("(pointer: coarse)").matches
        let probe: HTMLElement | null = null
        const safeBottom = () => {
            if (!probe) {
                probe = document.createElement("div")
                probe.style.cssText = "position:fixed;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none"
                document.body.appendChild(probe)
            }
            return probe.getBoundingClientRect().height
        }
        let edgeCovered = false
        let restoreTimer: ReturnType<typeof setTimeout> | null = null
        const clearRestore = () => {
            if (restoreTimer) clearTimeout(restoreTimer)
            restoreTimer = null
        }
        const onEdgeStart = (e: TouchEvent) => {
            const t = e.changedTouches[0]
            if (!t) return
            const vv = window.visualViewport
            const hit = isSystemGestureStart({
                x: t.clientX,
                y: t.clientY,
                viewportWidth: window.innerWidth,
                viewportHeight: Math.max(window.innerHeight, vv ? vv.height + vv.offsetTop : 0),
                safeBottom: safeBottom(),
            })
            if (!hit) return
            clearRestore()
            edgeCovered = true
            showPrivacyCover()
        }
        const onEdgeCancel = () => {
            if (!edgeCovered) return
            clearRestore()
            showPrivacyCover()
            lock(true)
        }
        const onEdgeEnd = () => {
            if (!edgeCovered) return
            clearRestore()
            restoreTimer = setTimeout(() => {
                restoreTimer = null
                if (!edgeCovered) return
                if (document.visibilityState === "visible" && document.hasFocus()) {
                    edgeCovered = false
                    hidePrivacyCover()
                }
            }, EDGE_RESTORE_MS)
        }
        if (isPhone) {
            document.addEventListener("touchstart", onEdgeStart, { capture: true, passive: true })
            document.addEventListener("touchcancel", onEdgeCancel, { capture: true, passive: true })
            document.addEventListener("pointercancel", onEdgeCancel, { capture: true, passive: true })
            document.addEventListener("touchend", onEdgeEnd, { capture: true, passive: true })
        }

        document.addEventListener("visibilitychange", onVisibility)
        document.addEventListener("freeze", onFreeze)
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
            document.removeEventListener("freeze", onFreeze)
            window.removeEventListener("pagehide", onPageHide)
            window.removeEventListener("pageshow", onPageShow)
            window.removeEventListener("blur", onBlur)
            window.removeEventListener("focus", onFocus)
            for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, onActivity, { capture: true })
            document.removeEventListener("touchstart", onEdgeStart, { capture: true })
            document.removeEventListener("touchcancel", onEdgeCancel, { capture: true })
            document.removeEventListener("pointercancel", onEdgeCancel, { capture: true })
            document.removeEventListener("touchend", onEdgeEnd, { capture: true })
            clearRestore()
            probe?.remove()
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
            <div {...{ [REAL_ROOT_ATTR]: "" }}>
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
            ) : (
                <RealChat
                    meId={meId}
                    peerName={shownName}
                    disguiseEnabled={enabled}
                    desktopDisguise={desktopDisguise}
                    viewMode={viewMode}
                    onChangeView={changeView}
                    onOpenDisguiseSettings={() => setSettingsOpen(true)}
                    onServerLocked={onServerLocked}
                    onHoldBlur={holdBlur}
                    isStickerAdmin={isStickerAdmin}
                    onOpenStickers={() => setView("stickers")}
                />
            )}
            </div>
            <DmPrivacyCover peerName={peerName} />
            <DisguiseSettingsDialog
                sheet={sheetMode}
                open={settingsOpen}
                onOpenChange={setSettingsOpen}
                enabled={enabled}
                peerAlias={aliasSetting}
                onAliasSaved={(alias, shownName) => {
                    setAliasSetting(alias)
                    setPeerName(shownName)
                    // The call layer gets the name from the layout, so refresh it too.
                    router.refresh()
                }}
                onSaved={() => {
                    // The server has already locked every device; follow it.
                    setEnabled(true)
                    enabledRef.current = true
                    // Locked screens never carry the real name: alias, else the fixed fallback.
                    setPeerName(aliasSetting || DISGUISE_FALLBACK_ALIAS)
                    lock(false)
                }}
                onRemoved={() => {
                    setEnabled(false)
                    enabledRef.current = false
                    // No disguise any more: the viewer's alias if saved, else the normal name.
                    setPeerName(aliasSetting || unlockedName || peerName)
                    setUnlockedName(null)
                    setSettingsOpen(false)
                }}
            />
        </>
    )
}
