"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { ArrowLeft, Bell, BellOff, Ellipsis, EyeOff, Flame, ImagePlus, Loader2, Phone, PhoneMissed, Reply, SendHorizontal, Smile, Sticker, Trash2, Video, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { compressImageForDm } from "@/lib/dm-client-image"
import {
    DM_WINDOW,
    EPHEMERAL_TTL_MS,
    isEphemeralExpired,
    nextPollCursor,
    pollSince,
    reconcileMessages,
    type DmMessageDto,
    type LiveState,
} from "@/lib/dm-messages"
import { useCall } from "@/components/call/CallProvider"
import { formatCallRecord } from "@/lib/call-format"
import { classifyGesture, hasReachedThreshold, swipeOffset, swipeProgress } from "@/lib/dm-swipe"
import type { StickerRef } from "@/lib/dm-stickers"
import StickerImage, { StickerRemoved } from "./StickerImage"
import StickerPanel from "./StickerPanel"

interface SwipeState {
    id: string
    pointerId: number
    startX: number
    startY: number
    mode: "pending" | "swipe" | "ignore"
    reached: boolean
    dx: number
}

// A click arriving within this window after a swipe ended is the browser's synthetic click: drop it.
const SWIPE_CLICK_GUARD_MS = 400

const POLL_MS = 3000
const MAX_CHARS = 2000
// 5 lines of text-base/leading-6 (24px) + py-2 (16px) + border (2px).
const TEXTAREA_MAX_PX = 138
// iOS keeps the layout viewport and only shrinks the visual one when the keyboard opens.
const KEYBOARD_GAP_PX = 120
// The sticker panel is about as tall as the keyboard it replaces; before a keyboard height is known, use this.
const STICKER_PANEL_DEFAULT_PX = 300
const STICKER_PANEL_MIN_PX = 240
const STICKER_PANEL_MAX_PX = 380

interface PollResponse {
    messages: DmMessageDto[]
    live: LiveState[]
    now: number
}

function formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
}

function replySummary(r: { body: string; hasImage: boolean; isSticker?: boolean; kind?: string }): string {
    if (r.isSticker || r.kind === "sticker") return "[貼圖]"
    if (r.body) return r.body
    return r.hasImage ? "[圖片]" : ""
}

export default function MessagesClient({
    meId,
    peerName,
    disguiseEnabled,
    onOpenDisguiseSettings,
    onServerLocked,
    onHoldBlur,
    isStickerAdmin,
    onOpenStickers,
}: {
    meId: string
    peerName: string
    disguiseEnabled: boolean
    onOpenDisguiseSettings: () => void
    /** The server answered as if locked (token expired, revoked elsewhere): go back to the disguise. */
    onServerLocked: () => void
    /** The native file chooser is about to blur the window; do not treat that as switching away. */
    onHoldBlur: () => void
    /** The owner who manages the sticker library sees the menu entry. */
    isStickerAdmin: boolean
    onOpenStickers: () => void
}) {
    const [messages, setMessages] = useState<DmMessageDto[]>([])
    const [loaded, setLoaded] = useState(false)
    const [text, setText] = useState("")
    const [image, setImage] = useState<File | null>(null)
    const [imagePreview, setImagePreview] = useState<string | null>(null)
    const [replyTo, setReplyTo] = useState<DmMessageDto | null>(null)
    const [actionsFor, setActionsFor] = useState<string | null>(null)
    const [highlightId, setHighlightId] = useState<string | null>(null)
    const [ephemeral, setEphemeral] = useState(false)
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [burnOpen, setBurnOpen] = useState(false)
    const [burning, setBurning] = useState(false)
    const [lightbox, setLightbox] = useState<string | null>(null)
    const [, setTick] = useState(0)
    const [dmNotify, setDmNotify] = useState<boolean | null>(null)
    const [menuOpen, setMenuOpen] = useState(false)
    const [stickerOpen, setStickerOpen] = useState(false)
    const [panelPx, setPanelPx] = useState(STICKER_PANEL_DEFAULT_PX)
    const call = useCall()
    const callBusy = !call || call.phase !== "idle"

    useEffect(() => {
        let cancelled = false
        fetch("/api/messages/settings", { cache: "no-store" })
            .then(r => (r.ok ? r.json() : null))
            .then(d => { if (!cancelled && d && typeof d.dmNotify === "boolean") setDmNotify(d.dmNotify) })
            .catch(() => undefined)
        return () => { cancelled = true }
    }, [])

    async function toggleNotify() {
        if (dmNotify === null) return
        const next = !dmNotify
        setDmNotify(next)
        try {
            const res = await fetch("/api/messages/settings", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ dmNotify: next }),
            })
            if (!res.ok) throw new Error("save failed")
        } catch {
            setDmNotify(!next)
            setError("通知設定儲存失敗")
        }
    }

    const messagesRef = useRef<DmMessageDto[]>([])
    const clockOffset = useRef(0) // server now - client now
    const listRef = useRef<HTMLDivElement>(null)
    const stickToBottom = useRef(true)
    const fileRef = useRef<HTMLInputElement>(null)
    const pollingRef = useRef(false)
    // Server-clock cursor: only ever advanced from poll responses, never from our own sends.
    const cursorRef = useRef<number | null>(null)
    // Ids this client just created, with the time they were added (guards against an in-flight poll).
    const localSentRef = useRef<Map<string, number>>(new Map())
    const rootRef = useRef<HTMLDivElement>(null)
    const textareaRef = useRef<HTMLTextAreaElement>(null)
    const [keyboardOpen, setKeyboardOpen] = useState(false)

    const storageKey = `gymbuddy-dm-ephemeral:${meId}`

    useEffect(() => {
        try {
            setEphemeral(localStorage.getItem(storageKey) === "1")
        } catch {
            // storage unavailable: keep default off
        }
    }, [storageKey])

    function toggleEphemeral() {
        const next = !ephemeral
        setEphemeral(next)
        try {
            localStorage.setItem(storageKey, next ? "1" : "0")
        } catch {
            // ignore
        }
    }

    const applyMessages = useCallback((next: DmMessageDto[]) => {
        messagesRef.current = next
        setMessages(next)
    }, [])

    const poll = useCallback(async () => {
        if (pollingRef.current) return
        pollingRef.current = true
        try {
            const startedAt = Date.now()
            const since = pollSince(cursorRef.current)
            const visible = document.visibilityState === "visible"
            const qs = new URLSearchParams()
            if (since !== null) qs.set("since", String(since))
            if (visible) qs.set("visible", "1")
            const res = await fetch(`/api/messages?${qs.toString()}`, { cache: "no-store" })
            if (res.headers.get("X-DM-Locked") === "1") {
                onServerLocked()
                return
            }
            if (!res.ok) return
            const data = (await res.json()) as PollResponse
            clockOffset.current = data.now - Date.now()
            cursorRef.current = nextPollCursor(cursorRef.current, data.now, data.messages, since !== null && data.messages.length >= DM_WINDOW)
            // Re-read the ref: a send may have landed while this request was in flight. Such a message is
            // missing from this response's `live`, so keep it alive explicitly.
            const liveIds = new Set(data.live.map(l => l.id))
            const keep: LiveState[] = []
            for (const m of messagesRef.current) {
                const addedAt = localSentRef.current.get(m.id)
                if (addedAt !== undefined && addedAt >= startedAt - 1000 && !liveIds.has(m.id)) {
                    keep.push({ id: m.id, readAt: m.readAt, replyGone: m.replyTo === "gone" })
                }
            }
            for (const [id, t] of localSentRef.current) if (t < startedAt - 60_000) localSentRef.current.delete(id)
            const merged = reconcileMessages(messagesRef.current, data.messages, [...data.live, ...keep])
            applyMessages(merged)
            setLoaded(true)
        } catch {
            // transient network error: try again on the next tick
        } finally {
            pollingRef.current = false
        }
    }, [applyMessages, onServerLocked])

    // Poll every 3s; pause while the page is hidden, catch up when it returns.
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | null = null
        let stopped = false
        const loop = async () => {
            if (stopped) return
            if (document.visibilityState === "visible") await poll()
            if (!stopped) timer = setTimeout(loop, POLL_MS)
        }
        const onVisible = () => {
            if (document.visibilityState === "visible") void poll()
        }
        void loop()
        document.addEventListener("visibilitychange", onVisible)
        return () => {
            stopped = true
            if (timer) clearTimeout(timer)
            document.removeEventListener("visibilitychange", onVisible)
        }
    }, [poll])

    // A call just ended: pick up its record without waiting for the next tick.
    useEffect(() => {
        const onRefresh = () => void poll()
        window.addEventListener("gymbuddy:dm-refresh", onRefresh)
        return () => window.removeEventListener("gymbuddy:dm-refresh", onRefresh)
    }, [poll])

    // 1s tick: drop expired ephemeral messages locally and refresh countdowns.
    useEffect(() => {
        const t = setInterval(() => {
            const now = Date.now() + clockOffset.current
            const kept = messagesRef.current.filter(m => !isEphemeralExpired(m, now))
            if (kept.length !== messagesRef.current.length) applyMessages(kept)
            else setTick(n => n + 1)
        }, 1000)
        return () => clearInterval(t)
    }, [applyMessages])

    // Keep the view pinned to the newest message unless the user scrolled up.
    useEffect(() => {
        const el = listRef.current
        if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
    }, [messages, loaded])

    // Full-screen chat on mobile: size the container to the visual viewport so the header stays at the
    // top and the composer sits right above the keyboard. The page itself must not scroll.
    useEffect(() => {
        const vv = window.visualViewport
        const root = rootRef.current
        const html = document.documentElement
        const body = document.body
        const prev = { html: html.style.overflow, body: body.style.overflow }
        html.style.overflow = "hidden"
        body.style.overflow = "hidden"
        const apply = () => {
            if (!root) return
            if (vv) {
                root.style.setProperty("--dm-h", `${Math.round(vv.height)}px`)
                root.style.setProperty("--dm-top", `${Math.round(vv.offsetTop)}px`)
                const kb = window.innerHeight - vv.height
                setKeyboardOpen(kb > KEYBOARD_GAP_PX)
                if (kb > KEYBOARD_GAP_PX) {
                    setPanelPx(Math.min(STICKER_PANEL_MAX_PX, Math.max(STICKER_PANEL_MIN_PX, Math.round(kb))))
                }
            }
            // iOS may scroll the layout viewport to reveal the focused field; keep it pinned.
            if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0)
            const el = listRef.current
            if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
        }
        apply()
        vv?.addEventListener("resize", apply)
        vv?.addEventListener("scroll", apply)
        window.addEventListener("resize", apply)
        return () => {
            vv?.removeEventListener("resize", apply)
            vv?.removeEventListener("scroll", apply)
            window.removeEventListener("resize", apply)
            html.style.overflow = prev.html
            body.style.overflow = prev.body
        }
    }, [])

    // Grow the textarea with its content (up to ~5 lines), then scroll inside it.
    useEffect(() => {
        const el = textareaRef.current
        if (!el) return
        el.style.height = "auto"
        const next = Math.min(el.scrollHeight + 2, TEXTAREA_MAX_PX)
        el.style.height = `${next}px`
        el.style.overflowY = el.scrollHeight + 2 > TEXTAREA_MAX_PX ? "auto" : "hidden"
        const list = listRef.current
        if (list && stickToBottom.current) list.scrollTop = list.scrollHeight
    }, [text])

    function toggleStickerPanel() {
        if (stickerOpen) {
            setStickerOpen(false)
            textareaRef.current?.focus()
            return
        }
        // Phones: the panel takes the keyboard's place, so drop the keyboard first.
        textareaRef.current?.blur()
        setStickerOpen(true)
        stickToBottom.current = true
        setTimeout(keepPinnedToBottom, 100)
        setTimeout(keepPinnedToBottom, 400)
    }

    function onTextareaFocus() {
        // On phones typing and the panel exclude each other; on wide screens the panel stays.
        if (window.matchMedia("(max-width: 767px)").matches) setStickerOpen(false)
        stickToBottom.current = true
        // The keyboard animates in; re-pin once it has settled.
        setTimeout(keepPinnedToBottom, 100)
        setTimeout(keepPinnedToBottom, 400)
    }

    function onListClick(e: React.MouseEvent<HTMLDivElement>) {
        const target = e.target as HTMLElement
        if (target.closest("button, [role='button'], img, a")) return
        if (document.activeElement === textareaRef.current) textareaRef.current?.blur()
    }

    // Images load after the first paint and grow the list; keep the newest message in view.
    function keepPinnedToBottom() {
        const el = listRef.current
        if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
    }

    function onScroll() {
        const el = listRef.current
        if (!el) return
        stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    }

    useEffect(() => {
        return () => {
            if (imagePreview) URL.revokeObjectURL(imagePreview)
        }
    }, [imagePreview])

    async function onPickImage(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0]
        e.target.value = ""
        if (!file) return
        setError(null)
        try {
            const compressed = await compressImageForDm(file)
            setImage(compressed)
            setImagePreview(URL.createObjectURL(compressed))
        } catch (err) {
            setError(err instanceof Error ? err.message : "無法處理圖片")
        }
    }

    function clearImage() {
        setImage(null)
        setImagePreview(null)
    }

    async function send() {
        const body = text.trim()
        if (sending || (!body && !image)) return
        // Keep the keyboard open on iOS: focus must be requested synchronously in the user gesture.
        textareaRef.current?.focus()
        if (body.length > MAX_CHARS) {
            setError(`訊息不能超過 ${MAX_CHARS} 字`)
            return
        }
        setSending(true)
        setError(null)
        try {
            const form = new FormData()
            form.set("body", body)
            if (replyTo) form.set("replyToId", replyTo.id)
            if (ephemeral) form.set("ephemeral", "true")
            if (image) form.set("image", image)
            const res = await fetch("/api/messages", { method: "POST", body: form })
            const data = await res.json().catch(() => ({}))
            if (res.status === 404 && disguiseEnabled) {
                onServerLocked()
                return
            }
            if (!res.ok) {
                setError(typeof data.error === "string" ? data.error : "傳送失敗，請再試一次")
                return
            }
            setText("")
            clearImage()
            acceptSent(data.message as DmMessageDto)
        } catch {
            setError("網路異常，請再試一次")
        } finally {
            setSending(false)
        }
    }

    /** A message the server just stored for me: show it now and protect it from an in-flight poll. */
    function acceptSent(sent: DmMessageDto) {
        setReplyTo(null)
        stickToBottom.current = true
        localSentRef.current.set(sent.id, Date.now())
        const liveForSent: LiveState = { id: sent.id, readAt: null, replyGone: false }
        const liveAll: LiveState[] = [
            ...messagesRef.current.map(m => ({ id: m.id, readAt: m.readAt, replyGone: m.replyTo === "gone" })),
            liveForSent,
        ]
        applyMessages(reconcileMessages(messagesRef.current, [sent], liveAll))
    }

    async function sendSticker(sticker: StickerRef) {
        if (sending) return
        setSending(true)
        setError(null)
        try {
            const res = await fetch("/api/messages", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ stickerId: sticker.id, replyToId: replyTo?.id ?? undefined, ephemeral }),
            })
            const data = await res.json().catch(() => ({}))
            if (res.status === 404 && disguiseEnabled) {
                onServerLocked()
                return
            }
            if (!res.ok) {
                setError(typeof data.error === "string" ? data.error : "傳送失敗，請再試一次")
                return
            }
            acceptSent(data.message as DmMessageDto)
        } catch {
            setError("網路異常，請再試一次")
        } finally {
            setSending(false)
        }
    }

    async function burn() {
        setBurning(true)
        try {
            const res = await fetch("/api/messages", { method: "DELETE" })
            if (!res.ok) {
                setError("清除失敗，請再試一次")
                return
            }
            applyMessages([])
            setReplyTo(null)
            setActionsFor(null)
            setBurnOpen(false)
        } catch {
            setError("網路異常，請再試一次")
        } finally {
            setBurning(false)
        }
    }

    const swipeRef = useRef<SwipeState | null>(null)
    const suppressClickUntil = useRef(0)

    function paintSwipe(el: HTMLElement, dx: number, reached: boolean) {
        el.style.transition = "none"
        el.style.transform = `translateX(${-swipeOffset(dx)}px)`
        const icon = el.querySelector<HTMLElement>("[data-swipe-icon]")
        if (icon) {
            icon.style.opacity = String(swipeProgress(dx))
            icon.dataset.reached = reached ? "true" : "false"
        }
    }

    function resetSwipePaint(el: HTMLElement) {
        el.style.transition = "transform 200ms ease-out"
        el.style.transform = ""
        const icon = el.querySelector<HTMLElement>("[data-swipe-icon]")
        if (icon) {
            icon.style.opacity = "0"
            icon.dataset.reached = "false"
        }
    }

    function onBubblePointerDown(e: React.PointerEvent<HTMLDivElement>, m: DmMessageDto) {
        // Touch / pen only: desktop keeps click-to-reply and normal text selection.
        if (e.pointerType === "mouse" || !e.isPrimary) return
        swipeRef.current = { id: m.id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, mode: "pending", reached: false, dx: 0 }
    }

    function onBubblePointerMove(e: React.PointerEvent<HTMLDivElement>) {
        const s = swipeRef.current
        if (!s || s.pointerId !== e.pointerId || s.mode === "ignore") return
        const dx = e.clientX - s.startX
        const dy = e.clientY - s.startY
        if (s.mode === "pending") {
            const kind = classifyGesture(dx, dy)
            if (kind === "pending") return
            if (kind !== "swipe") {
                s.mode = "ignore"
                return
            }
            s.mode = "swipe"
            try {
                e.currentTarget.setPointerCapture(e.pointerId)
            } catch {
                // element may be gone or capture unsupported; the gesture still works without it
            }
        }
        s.dx = dx
        const reached = hasReachedThreshold(dx)
        if (reached && !s.reached && typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
            try {
                navigator.vibrate(10)
            } catch {
                // vibration is best effort
            }
        }
        s.reached = reached
        paintSwipe(e.currentTarget, dx, reached)
    }

    function endSwipe(e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) {
        const s = swipeRef.current
        if (!s || s.pointerId !== e.pointerId) return
        swipeRef.current = null
        if (s.mode !== "swipe") return
        // A swipe never doubles as a tap.
        suppressClickUntil.current = Date.now() + SWIPE_CLICK_GUARD_MS
        resetSwipePaint(e.currentTarget)
        if (cancelled || !hasReachedThreshold(s.dx)) return
        // The message may have been burned / expired while the finger was down.
        const target = messagesRef.current.find(x => x.id === s.id)
        if (!target) return
        setReplyTo(target)
        setActionsFor(null)
        // Focus inside the gesture so the keyboard opens on iOS.
        textareaRef.current?.focus()
    }

    function onBubbleClickCapture(e: React.MouseEvent<HTMLDivElement>) {
        if (Date.now() < suppressClickUntil.current) {
            e.stopPropagation()
            e.preventDefault()
        }
    }

    function jumpTo(id: string) {
        const el = document.getElementById(`dm-${id}`)
        if (!el) return
        el.scrollIntoView({ block: "center", behavior: "smooth" })
        setHighlightId(id)
        setTimeout(() => setHighlightId(h => (h === id ? null : h)), 1500)
    }

    const lastMineId = [...messages].reverse().find(m => m.mine && m.kind !== "call")?.id

    // Mobile: fixed full-screen over TopBar/BottomNav, sized by visualViewport (--dm-h / --dm-top set in an effect).
    // md and up: fills <main> exactly (viewport - TopBar 3.5625rem).
    return (
        <div
            ref={rootRef}
            className="fixed inset-x-0 z-[45] top-[var(--dm-top,0px)] h-[var(--dm-h,100dvh)] flex flex-col overflow-hidden bg-background md:static md:z-auto md:top-auto md:h-[calc(100dvh-3.5625rem)] md:-my-4"
        >
            {/* Header */}
            <div className="flex flex-shrink-0 items-center gap-2 px-3 py-2 border-b border-border bg-background">
                <Link href="/social" aria-label="返回社交" className="p-2 -ml-1 rounded-lg text-muted-foreground hover:text-foreground">
                    <ArrowLeft className="h-5 w-5" />
                </Link>
                <h1 className="flex-1 min-w-0 truncate font-semibold">{peerName}</h1>
                <button
                    type="button"
                    aria-label="語音通話"
                    title="語音通話"
                    disabled={callBusy}
                    onClick={() => call?.startCall("audio")}
                    className="p-2 rounded-lg text-foreground hover:bg-muted disabled:opacity-40"
                >
                    <Phone className="h-5 w-5" />
                </button>
                <button
                    type="button"
                    aria-label="視訊通話"
                    title="視訊通話"
                    disabled={callBusy}
                    onClick={() => call?.startCall("video")}
                    className="p-2 rounded-lg text-foreground hover:bg-muted disabled:opacity-40"
                >
                    <Video className="h-5 w-5" />
                </button>
                {/* sm and up: bell and burn stay inline. Phones: they fold into the overflow menu below. */}
                <button
                    type="button"
                    role="switch"
                    aria-checked={dmNotify ?? false}
                    aria-label="私訊通知"
                    disabled={dmNotify === null}
                    onClick={() => void toggleNotify()}
                    title={dmNotify ? "私訊通知：開" : "私訊通知：關"}
                    className={cn(
                        "hidden sm:block p-2 rounded-lg transition-colors disabled:opacity-40",
                        dmNotify ? "text-primary hover:bg-muted" : "text-muted-foreground hover:bg-muted"
                    )}
                >
                    {dmNotify === false ? <BellOff className="h-5 w-5" /> : <Bell className="h-5 w-5" />}
                </button>
                <button
                    type="button"
                    onClick={() => setBurnOpen(true)}
                    className="hidden sm:flex items-center gap-1 px-3 py-2 rounded-lg text-sm text-destructive hover:bg-destructive/10"
                >
                    <Flame className="h-4 w-4" />
                    焚燒
                </button>
                <div className="relative">
                    <button
                        type="button"
                        aria-label="更多"
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        onClick={() => setMenuOpen(o => !o)}
                        className="p-2 rounded-lg text-muted-foreground hover:bg-muted"
                    >
                        <Ellipsis className="h-5 w-5" />
                    </button>
                    {menuOpen && (
                        <>
                            <div className="fixed inset-0 z-[46]" onClick={() => setMenuOpen(false)} aria-hidden="true" />
                            <div role="menu" className="absolute right-0 top-full z-[47] mt-1 w-44 overflow-hidden rounded-xl border border-border bg-card shadow-lg">
                                <button
                                    type="button"
                                    role="menuitem"
                                    disabled={dmNotify === null}
                                    onClick={() => { setMenuOpen(false); void toggleNotify() }}
                                    className="flex w-full items-center gap-2 px-3 py-3 text-sm hover:bg-muted disabled:opacity-40 sm:hidden"
                                >
                                    {dmNotify === false ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4 text-primary" />}
                                    {dmNotify === false ? "私訊通知：關" : "私訊通知：開"}
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => { setMenuOpen(false); setBurnOpen(true) }}
                                    className="flex w-full items-center gap-2 px-3 py-3 text-sm text-destructive hover:bg-destructive/10 sm:hidden"
                                >
                                    <Flame className="h-4 w-4" />
                                    焚燒
                                </button>
                                {isStickerAdmin && (
                                    <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => { setMenuOpen(false); onOpenStickers() }}
                                        className="flex w-full items-center gap-2 px-3 py-3 text-sm hover:bg-muted"
                                    >
                                        <Sticker className="h-4 w-4" />
                                        貼圖管理
                                    </button>
                                )}
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => { setMenuOpen(false); onOpenDisguiseSettings() }}
                                    className="flex w-full items-center gap-2 px-3 py-3 text-sm hover:bg-muted"
                                >
                                    <EyeOff className="h-4 w-4" />
                                    偽裝設定
                                </button>
                            </div>
                        </>
                    )}
                </div>
            </div>

            {/* Messages */}
            <div ref={listRef} onScroll={onScroll} onClick={onListClick} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain px-3 py-3 space-y-2">
                {!loaded && (
                    <div className="flex justify-center py-8 text-muted-foreground">
                        <Loader2 className="h-5 w-5 animate-spin" />
                    </div>
                )}
                {loaded && messages.length === 0 && (
                    <p className="text-center text-sm text-muted-foreground py-10">還沒有訊息</p>
                )}
                {messages.length >= DM_WINDOW && (
                    <p className="text-center text-xs text-muted-foreground">只顯示最近 {DM_WINDOW} 則</p>
                )}
                {messages.map(m => {
                    const remaining =
                        m.ephemeral && m.readAt
                            ? Math.max(0, Math.ceil((new Date(m.readAt).getTime() + EPHEMERAL_TTL_MS - (Date.now() + clockOffset.current)) / 1000))
                            : null
                    if (m.kind === "call" && m.call) {
                        // System record: centred, never quotable (no swipe, no tap menu).
                        const missed = m.call.result === "missed" || m.call.result === "busy"
                        const Icon = missed ? PhoneMissed : m.call.type === "video" ? Video : Phone
                        return (
                            <div key={m.id} id={`dm-${m.id}`} data-testid="call-record" className="flex justify-center py-1">
                                <span
                                    className={cn(
                                        "inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs",
                                        missed ? "text-destructive" : "text-muted-foreground"
                                    )}
                                >
                                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                                    {formatCallRecord(m.call)}
                                    <span className="opacity-70">{formatTime(m.createdAt)}</span>
                                </span>
                            </div>
                        )
                    }
                    return (
                        <div key={m.id} id={`dm-${m.id}`} className={cn("flex flex-col", m.mine ? "items-end" : "items-start")}>
                            <div
                                role="button"
                                tabIndex={0}
                                onClickCapture={onBubbleClickCapture}
                                onClick={() => setActionsFor(a => (a === m.id ? null : m.id))}
                                onKeyDown={e => { if (e.key === "Enter") setActionsFor(a => (a === m.id ? null : m.id)) }}
                                onPointerDown={e => onBubblePointerDown(e, m)}
                                onPointerMove={onBubblePointerMove}
                                onPointerUp={e => endSwipe(e, false)}
                                onPointerCancel={e => endSwipe(e, true)}
                                onLostPointerCapture={e => { if (e.target === e.currentTarget) endSwipe(e, true) }}
                                className={cn(
                                    "relative max-w-[80%] text-sm cursor-pointer transition-shadow touch-pan-y",
                                    m.kind === "sticker"
                                        ? cn("flex flex-col rounded-2xl", m.mine ? "items-end" : "items-start")
                                        : m.mine
                                            ? "rounded-2xl px-3 py-2 bg-primary text-primary-foreground rounded-br-sm"
                                            : "rounded-2xl px-3 py-2 bg-muted text-foreground rounded-bl-sm",
                                    highlightId === m.id && "ring-2 ring-ring"
                                )}
                            >
                                {m.replyTo && (
                                    <div
                                        onClick={e => {
                                            e.stopPropagation()
                                            const quoted = m.replyTo
                                            if (quoted && quoted !== "gone") jumpTo(quoted.id)
                                        }}
                                        className={cn(
                                            "mb-1.5 rounded-lg border-l-2 px-2 py-1 text-xs",
                                            m.kind === "sticker"
                                                ? "border-primary bg-muted text-foreground"
                                                : m.mine ? "border-primary-foreground/60 bg-black/15" : "border-primary bg-background/50"
                                        )}
                                    >
                                        {m.replyTo === "gone" ? (
                                            <span className="italic opacity-70">訊息已不存在</span>
                                        ) : (
                                            <>
                                                <span className="font-medium">{m.replyTo.mine ? "你" : peerName}</span>
                                                <p className="line-clamp-2 break-words opacity-80">{replySummary(m.replyTo)}</p>
                                            </>
                                        )}
                                    </div>
                                )}
                                {m.kind === "sticker" && (m.sticker ? <StickerImage sticker={m.sticker} onLoad={keepPinnedToBottom} /> : <StickerRemoved />)}
                                {m.hasImage && (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                        src={`/api/messages/${m.id}/image`}
                                        alt="傳送的圖片"
                                        loading="lazy"
                                        onLoad={keepPinnedToBottom}
                                        onClick={e => { e.stopPropagation(); setLightbox(`/api/messages/${m.id}/image`) }}
                                        className="mb-1 max-h-64 w-auto rounded-lg object-contain"
                                    />
                                )}
                                {m.body && <p className="whitespace-pre-wrap break-words">{m.body}</p>}
                                <span
                                    data-swipe-icon
                                    data-reached="false"
                                    aria-hidden="true"
                                    style={{ opacity: 0 }}
                                    className="pointer-events-none absolute left-full top-1/2 ml-3 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-muted text-muted-foreground transition-[transform,background-color,color] duration-150 data-[reached=true]:scale-125 data-[reached=true]:bg-primary data-[reached=true]:text-primary-foreground"
                                >
                                    <Reply className="h-4 w-4" />
                                </span>
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                {m.ephemeral && (
                                    <span className="inline-flex items-center gap-0.5 text-destructive">
                                        <Flame className="h-3 w-3" aria-hidden="true" />
                                        閱後即焚{remaining !== null ? ` ${remaining}s` : ""}
                                    </span>
                                )}
                                <span>{formatTime(m.createdAt)}</span>
                                {m.mine && m.id === lastMineId && m.readAt && <span>已讀</span>}
                            </div>
                            {actionsFor === m.id && (
                                <button
                                    type="button"
                                    onClick={() => { setReplyTo(m); setActionsFor(null) }}
                                    className="mt-1 inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted"
                                >
                                    <Reply className="h-3.5 w-3.5" />
                                    回覆
                                </button>
                            )}
                        </div>
                    )
                })}
            </div>

            {/* Composer */}
            <div
                className={cn(
                    "flex-shrink-0 border-t border-border bg-background px-3 pt-2 space-y-2 md:pb-2",
                    keyboardOpen || stickerOpen ? "pb-2" : "pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]"
                )}
            >
                {replyTo && (
                    <div className="flex items-start gap-2 rounded-lg bg-muted px-3 py-1.5 text-xs">
                        <div className="flex-1 min-w-0">
                            <span className="font-medium">回覆{replyTo.mine ? "自己" : peerName}</span>
                            <p className="line-clamp-1 break-words text-muted-foreground">{replySummary(replyTo)}</p>
                        </div>
                        <button type="button" aria-label="取消回覆" onClick={() => setReplyTo(null)} className="p-0.5 text-muted-foreground hover:text-foreground">
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                )}
                {imagePreview && (
                    <div className="relative inline-block">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={imagePreview} alt="待傳送的圖片" className="h-20 w-auto rounded-lg object-cover" />
                        <button
                            type="button"
                            aria-label="移除圖片"
                            onClick={clearImage}
                            className="absolute -right-2 -top-2 rounded-full bg-card border border-border p-0.5"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                )}
                {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
                <div className="flex items-end gap-2">
                    <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onPickImage} />
                    <button
                        type="button"
                        aria-label="選擇圖片"
                        onClick={() => {
                            if (disguiseEnabled) onHoldBlur()
                            fileRef.current?.click()
                        }}
                        className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
                    >
                        <ImagePlus className="h-5 w-5" />
                    </button>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={ephemeral}
                        aria-label="閱後即焚"
                        onClick={toggleEphemeral}
                        className={cn(
                            "p-2 rounded-lg transition-colors",
                            ephemeral ? "bg-destructive/15 text-destructive" : "text-muted-foreground hover:text-foreground hover:bg-muted"
                        )}
                        title={ephemeral ? "閱後即焚：開" : "閱後即焚：關"}
                    >
                        <Flame className="h-5 w-5" />
                    </button>
                    <button
                        type="button"
                        aria-label="貼圖"
                        aria-expanded={stickerOpen}
                        data-testid="sticker-toggle"
                        onClick={toggleStickerPanel}
                        className={cn(
                            "p-2 rounded-lg transition-colors",
                            stickerOpen ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-muted"
                        )}
                    >
                        <Smile className="h-5 w-5" />
                    </button>
                    <textarea
                        ref={textareaRef}
                        value={text}
                        onChange={e => setText(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault()
                                void send()
                            }
                        }}
                        onFocus={onTextareaFocus}
                        enterKeyHint="send"
                        rows={1}
                        maxLength={MAX_CHARS}
                        placeholder={ephemeral ? "閱後即焚訊息" : "輸入訊息"}
                        className="flex-1 min-h-[42px] resize-none rounded-xl border border-input bg-background px-3 py-2 text-base leading-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <Button
                        type="button"
                        size="icon"
                        aria-label="傳送"
                        disabled={sending || (!text.trim() && !image)}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => void send()}
                    >
                        {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendHorizontal className="h-4 w-4" />}
                    </Button>
                </div>
                {ephemeral && (
                    <p className="text-[11px] text-destructive">閱後即焚已開啟：對方讀取後 30 秒雙方都會消失</p>
                )}
            </div>

            {stickerOpen && (
                <StickerPanel heightPx={panelPx} disabled={sending} onPick={s => void sendSticker(s)} onServerLocked={onServerLocked} />
            )}

            {/* Burn confirmation */}
            <Dialog open={burnOpen} onOpenChange={o => { if (!burning) setBurnOpen(o) }}>
                <DialogContent className="max-w-[420px]">
                    <DialogHeader>
                        <DialogTitle>焚燒</DialogTitle>
                        <DialogDescription>
                            焚燒後，你這邊的對話會全部清除，像沒聊過一樣。對方那邊仍會保留，也不會收到通知。
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="outline" disabled={burning} onClick={() => setBurnOpen(false)}>
                            取消
                        </Button>
                        <Button type="button" variant="destructive" disabled={burning} onClick={() => void burn()}>
                            {burning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                            焚燒
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Image viewer */}
            {lightbox && (
                <div
                    role="dialog"
                    aria-label="圖片檢視"
                    onClick={() => setLightbox(null)}
                    className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-4"
                >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={lightbox} alt="圖片" className="max-h-full max-w-full object-contain" />
                    <button type="button" aria-label="關閉" className="absolute right-4 top-4 rounded-full bg-black/60 p-2 text-white">
                        <X className="h-5 w-5" />
                    </button>
                </div>
            )}
        </div>
    )
}
