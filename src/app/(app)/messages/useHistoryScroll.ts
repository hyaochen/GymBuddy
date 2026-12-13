"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { showBackToLatest, unreadAfter } from "@/lib/dm-history"
import type { DmChat } from "./useDmChat"

/** Distance from the top (or the bottom of a detached window) at which the next page is requested. */
const PAGE_TRIGGER_PX = 400
const NEAR_BOTTOM_PX = 80
const HIGHLIGHT_MS = 1800

/**
 * Scrolling behaviour for a long, paged history, shared by the chat and the sheet view:
 * load older pages near the top without the view jumping, load newer pages near the bottom of a jumped-to
 * window, jump to a message (loading a window around it when needed), and the "back to latest" button state.
 * The view keeps its own "stick to the newest message" ref and passes a setter/getter for it.
 */
export function useHistoryScroll({
    chat,
    scrollRef,
    getPinned,
    setPinned,
}: {
    chat: DmChat
    scrollRef: RefObject<HTMLElement | null>
    getPinned: () => boolean
    setPinned: (v: boolean) => void
}) {
    const { messages, detached, hasOlder, loadingOlder, loadOlder, loadNewer, jumpToMessage, backToLatest, detachedNew } = chat
    const [showLatest, setShowLatest] = useState(false)
    const [seenId, setSeenId] = useState<string | null>(null)
    const [highlightId, setHighlightId] = useState<string | null>(null)
    const restoreRef = useRef<{ h: number; top: number; firstId: string } | null>(null)
    const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

    // Prepending older rows grows the list above the viewport: shift scrollTop by the added height.
    useLayoutEffect(() => {
        const r = restoreRef.current
        const el = scrollRef.current
        if (!r || !el || messages.length === 0 || messages[0].id === r.firstId) return
        el.scrollTop = r.top + (el.scrollHeight - r.h)
        restoreRef.current = null
    }, [messages, scrollRef])

    const refreshButton = useCallback(() => {
        const el = scrollRef.current
        if (!el) return
        setShowLatest(showBackToLatest(el, detached))
    }, [scrollRef, detached])

    // Newest message the reader has actually been at the bottom for (basis of the unread count).
    useEffect(() => {
        if (!detached && getPinned() && messages.length > 0) setSeenId(messages[messages.length - 1].id)
        refreshButton()
    }, [messages, detached, getPinned, refreshButton])

    const onScroll = useCallback(() => {
        const el = scrollRef.current
        if (!el) return
        const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
        if (!detached && fromBottom < NEAR_BOTTOM_PX && messages.length > 0) setSeenId(messages[messages.length - 1].id)
        setShowLatest(showBackToLatest(el, detached))
        if (el.scrollTop < PAGE_TRIGGER_PX && hasOlder && !loadingOlder && messages.length > 0) {
            restoreRef.current = { h: el.scrollHeight, top: el.scrollTop, firstId: messages[0].id }
            void loadOlder().then(n => {
                if (n === 0) restoreRef.current = null
            })
        }
        if (detached && fromBottom < PAGE_TRIGGER_PX) void loadNewer()
    }, [scrollRef, detached, hasOlder, loadingOlder, messages, loadOlder, loadNewer])

    const unread = detached ? detachedNew : unreadAfter(messages, seenId)

    /** Highlight a message briefly. */
    const flash = useCallback((id: string) => {
        setHighlightId(id)
        if (highlightTimer.current) clearTimeout(highlightTimer.current)
        highlightTimer.current = setTimeout(() => setHighlightId(h => (h === id ? null : h)), HIGHLIGHT_MS)
    }, [])
    useEffect(() => () => { if (highlightTimer.current) clearTimeout(highlightTimer.current) }, [])

    /** Scroll to a message and highlight it, loading a window around it when it is not loaded. */
    const jumpTo = useCallback(async (id: string): Promise<boolean> => {
        const wasLoaded = messages.some(m => m.id === id)
        setPinned(false)
        const ok = await jumpToMessage(id)
        if (!ok) return false
        // Two frames: the replaced list has to be laid out before the target can be measured.
        requestAnimationFrame(() => requestAnimationFrame(() => {
            document.getElementById(`dm-${id}`)?.scrollIntoView({ block: "center", behavior: wasLoaded ? "smooth" : "auto" })
            flash(id)
        }))
        return true
    }, [messages, jumpToMessage, setPinned, flash])

    /** Back to the newest messages: reload when the view was detached, otherwise just scroll down. */
    const goLatest = useCallback(async () => {
        setPinned(true)
        if (detached) {
            await backToLatest()
        }
        const el = scrollRef.current
        if (el) el.scrollTo({ top: el.scrollHeight, behavior: detached ? "auto" : "smooth" })
        setShowLatest(false)
    }, [detached, backToLatest, scrollRef, setPinned])

    return { onScroll, showLatest: showLatest || detached, unread, highlightId, jumpTo, goLatest }
}
