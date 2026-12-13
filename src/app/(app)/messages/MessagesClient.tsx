"use client"

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react"
import Link from "next/link"
import { ArrowDown, ArrowLeft, Bell, BellOff, Ellipsis, EyeOff, Flame, ImagePlus, Loader2, Phone, PhoneMissed, Reply, Search, SendHorizontal, Sheet, Smile, Sticker, Trash2, Video, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { compressImageForDm } from "@/lib/dm-client-image"
import { PASTE_MULTI_NOTICE, getPasteImages } from "@/lib/dm-paste"
import { EPHEMERAL_TTL_MS, type DmMessageDto } from "@/lib/dm-messages"
import { useCall } from "@/components/call/CallProvider"
import { formatCallRecord } from "@/lib/call-format"
import { classifyGesture, hasReachedThreshold, swipeOffset, swipeProgress } from "@/lib/dm-swipe"
import { plainBody, type StickerRef } from "@/lib/dm-stickers"
import { phonePanelHeight } from "@/lib/sticker-grid"
import StickerImage, { StickerRemoved } from "./StickerImage"
import StickerPanel from "./StickerPanel"
import StickerComposer from "./StickerComposer"
import StickerSuggestions from "./StickerSuggestions"
import { RichText } from "./InlineSticker"
import { useStickerLibrary } from "./useStickerLibrary"
import { useStickerCompose } from "./useStickerCompose"
import { DM_MAX_CHARS, type DmChat } from "./useDmChat"
import { useNeutralTab } from "@/lib/use-neutral-tab"
import DmSearchPanel from "./DmSearchPanel"
import { useHistoryScroll } from "./useHistoryScroll"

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

const MAX_CHARS = DM_MAX_CHARS
// iOS keeps the layout viewport and only shrinks the visual one when the keyboard opens.
const KEYBOARD_GAP_PX = 120

function formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
}

function replySummary(r: { body: string; hasImage: boolean; isSticker?: boolean; kind?: string }): string {
    if (r.isSticker || r.kind === "sticker") return "[貼圖]"
    if (r.body) return plainBody(r.body)
    return r.hasImage ? "[圖片]" : ""
}

function NeutralTab() {
    useNeutralTab()
    return null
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
    chat,
    sentRef,
    fullscreen = false,
    onSwitchToSheet,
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
    /** The one shared conversation state (owned by the parent so switching views keeps it). */
    chat: DmChat
    sentRef: MutableRefObject<(() => void) | null>
    /** Disguised desktop: cover the whole window (no app navigation) and keep the neutral tab title. */
    fullscreen?: boolean
    /** Disguised desktop only: switch back to the spreadsheet view. */
    onSwitchToSheet?: () => void
}) {
    const [image, setImage] = useState<File | null>(null)
    const [imagePreview, setImagePreview] = useState<string | null>(null)
    const [actionsFor, setActionsFor] = useState<string | null>(null)
    const [searchOpen, setSearchOpen] = useState(false)
    const [burnOpen, setBurnOpen] = useState(false)
    const [lightbox, setLightbox] = useState<string | null>(null)
    const [menuOpen, setMenuOpen] = useState(false)
    const [stickerOpen, setStickerOpen] = useState(false)
    const [panelPx, setPanelPx] = useState<number | null>(null)
    const call = useCall()
    const callBusy = !call || call.phase !== "idle"

    const listRef = useRef<HTMLDivElement>(null)
    const stickToBottom = useRef(true)
    const fileRef = useRef<HTMLInputElement>(null)
    const handleSent = useCallback(() => {
        stickToBottom.current = true
    }, [])
    const getPinned = useCallback(() => stickToBottom.current, [])
    const setPinned = useCallback((v: boolean) => {
        stickToBottom.current = v
    }, [])
    const {
        messages,
        loaded,
        replyTo,
        setReplyTo,
        ephemeral,
        toggleEphemeral,
        sending,
        error,
        setError,
        burning,
        dmNotify,
        toggleNotify,
        clockOffset,
        sendMessage,
        sendSticker,
        burn: burnChat,
        usageVersion,
    } = chat
    const history = useHistoryScroll({ chat, scrollRef: listRef, getPinned, setPinned })
    const highlightId = history.highlightId
    useEffect(() => {
        sentRef.current = handleSent
        return () => {
            if (sentRef.current === handleSent) sentRef.current = null
        }
    }, [sentRef, handleSent])
    const stickerLib = useStickerLibrary(usageVersion, onServerLocked)
    const { composerRef, text, setText, setComposing, matches, dismissSuggestions, pickSticker } = useStickerCompose({
        library: stickerLib.library,
        sendSticker,
        setError,
    })
    const messagesRef = useRef<DmMessageDto[]>([])
    useEffect(() => {
        messagesRef.current = messages
    }, [messages])
    const rootRef = useRef<HTMLDivElement>(null)
    const [keyboardOpen, setKeyboardOpen] = useState(false)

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
                    setPanelPx(Math.round(kb))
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

    // The input grows with its content (the box itself caps the height); keep the newest message in view.
    useEffect(() => {
        const list = listRef.current
        if (list && stickToBottom.current) list.scrollTop = list.scrollHeight
    }, [text])

    function toggleStickerPanel() {
        if (stickerOpen) {
            setStickerOpen(false)
            composerRef.current?.focus()
            return
        }
        // Phones: the panel takes the keyboard's place, so drop the keyboard first.
        composerRef.current?.blur()
        setStickerOpen(true)
        stickToBottom.current = true
        setTimeout(keepPinnedToBottom, 100)
        setTimeout(keepPinnedToBottom, 400)
    }

    function onInputFocus() {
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
        if (composerRef.current?.isFocused()) composerRef.current.blur()
    }

    // Images load after the first paint and grow the list; keep the newest message in view.
    function keepPinnedToBottom() {
        const el = listRef.current
        if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
    }

    function onScroll() {
        const el = listRef.current
        if (!el) return
        stickToBottom.current = !chat.detached && el.scrollHeight - el.scrollTop - el.clientHeight < 80
        history.onScroll()
    }

    useEffect(() => {
        return () => {
            if (imagePreview) URL.revokeObjectURL(imagePreview)
        }
    }, [imagePreview])

    async function attachImage(file: File, notice?: string) {
        setError(null)
        try {
            const compressed = await compressImageForDm(file)
            setImage(compressed)
            setImagePreview(URL.createObjectURL(compressed))
            if (notice) setError(notice)
        } catch (err) {
            setError(err instanceof Error ? err.message : "無法處理圖片")
        }
    }

    async function onPickImage(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0]
        e.target.value = ""
        if (!file) return
        await attachImage(file)
    }

    // Pasted picture: same thumbnail-then-send flow as picking one. Plain text pastes as usual.
    function onPasteImage(e: React.ClipboardEvent) {
        const imgs = getPasteImages(e.clipboardData)
        if (imgs.length === 0) return
        e.preventDefault()
        void attachImage(imgs[0], imgs.length > 1 ? PASTE_MULTI_NOTICE : undefined)
    }

    function clearImage() {
        setImage(null)
        setImagePreview(null)
    }

    async function send() {
        const body = text.trim()
        if (sending || (!body && !image)) return
        // Keep the keyboard open on iOS: focus must be requested synchronously in the user gesture.
        composerRef.current?.focus()
        if (await sendMessage(body, image)) {
            setText("")
            clearImage()
        }
    }

    async function burn() {
        if (await burnChat()) {
            setActionsFor(null)
            setBurnOpen(false)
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
        composerRef.current?.focus()
    }

    function onBubbleClickCapture(e: React.MouseEvent<HTMLDivElement>) {
        if (Date.now() < suppressClickUntil.current) {
            e.stopPropagation()
            e.preventDefault()
        }
    }

    function jumpTo(id: string) {
        void history.jumpTo(id)
    }

    function pickSearchResult(id: string) {
        setSearchOpen(false)
        composerRef.current?.blur()
        void history.jumpTo(id)
    }

    const lastMineId = [...messages].reverse().find(m => m.mine && m.kind !== "call")?.id

    // Mobile: fixed full-screen over TopBar/BottomNav, sized by visualViewport (--dm-h / --dm-top set in an effect).
    // md and up: fills <main> exactly (viewport - TopBar 3.5625rem).
    return (
        <div
            ref={rootRef}
            data-testid={fullscreen ? "chat-fullscreen" : undefined}
            className={cn(
                "flex flex-col overflow-hidden bg-background",
                fullscreen
                    ? "fixed inset-0 z-[45]"
                    : "fixed inset-x-0 z-[45] top-[var(--dm-top,0px)] h-[var(--dm-h,100dvh)] md:relative md:z-auto md:top-auto md:h-[calc(100dvh-3.5625rem)] md:-my-4"
            )}
        >
            {fullscreen && <NeutralTab />}
            {/* Header */}
            <div className="flex-shrink-0 border-b border-border bg-background">
            <div className="mx-auto flex w-full items-center gap-2 px-3 py-2 md:max-w-3xl">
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
                <button
                    type="button"
                    aria-label="搜尋訊息"
                    title="搜尋訊息"
                    data-testid="dm-search-open"
                    onClick={() => { setMenuOpen(false); setSearchOpen(true) }}
                    className="p-2 rounded-lg text-foreground hover:bg-muted"
                >
                    <Search className="h-5 w-5" />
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
                {onSwitchToSheet && (
                    <button
                        type="button"
                        aria-label="試算表檢視"
                        title="試算表檢視"
                        data-testid="switch-to-sheet"
                        onClick={onSwitchToSheet}
                        className="p-2 rounded-lg text-muted-foreground/70 hover:bg-muted hover:text-foreground"
                    >
                        <Sheet className="h-5 w-5" />
                    </button>
                )}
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
                                {onSwitchToSheet && (
                                    <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => { setMenuOpen(false); onSwitchToSheet() }}
                                        className="flex w-full items-center gap-2 px-3 py-3 text-sm hover:bg-muted"
                                    >
                                        <Sheet className="h-4 w-4" />
                                        試算表檢視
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
            </div>

            {/* Messages */}
            <div className="relative flex-1 min-h-0">
            <div ref={listRef} onScroll={onScroll} onClick={onListClick} className="h-full overflow-y-auto overflow-x-hidden overscroll-contain">
            <div className="mx-auto w-full space-y-2 px-3 py-3 md:max-w-3xl">
                {!loaded && (
                    <div className="flex justify-center py-8 text-muted-foreground">
                        <Loader2 className="h-5 w-5 animate-spin" />
                    </div>
                )}
                {loaded && messages.length === 0 && (
                    <p className="text-center text-sm text-muted-foreground py-10">還沒有訊息</p>
                )}
                {chat.loadingOlder && (
                    <div className="flex justify-center py-2 text-muted-foreground" data-testid="dm-loading-older">
                        <Loader2 className="h-4 w-4 animate-spin" />
                    </div>
                )}
                {chat.atStart && !chat.hasOlder && messages.length > 0 && (
                    <p className="text-center text-xs text-muted-foreground" data-testid="dm-at-start">已經到最早的訊息</p>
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
                                onContextMenu={e => {
                                    // Wide screens: right-click opens the reply action (the swipe is a touch gesture).
                                    if (!fullscreen) return
                                    e.preventDefault()
                                    setActionsFor(m.id)
                                }}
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
                                    highlightId === m.id && "ring-2 ring-offset-2 ring-ring ring-offset-background"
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
                                {m.body && (
                                    <p className="whitespace-pre-wrap break-words">
                                        <RichText body={m.body} stickers={m.inlineStickers} onImageLoad={keepPinnedToBottom} />
                                    </p>
                                )}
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
                {chat.loadingNewer && (
                    <div className="flex justify-center py-2 text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                    </div>
                )}
            </div>
            </div>
            {history.showLatest && (
                <button
                    type="button"
                    data-testid="dm-back-to-latest"
                    onClick={() => void history.goLatest()}
                    className="absolute bottom-3 right-3 z-10 inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3.5 py-2 text-sm font-medium text-foreground shadow-lg hover:bg-muted"
                >
                    <ArrowDown className="h-4 w-4" aria-hidden="true" />
                    回到最新
                    {history.unread > 0 && (
                        <span data-testid="dm-unread-badge" className="ml-0.5 min-w-5 rounded-full bg-primary px-1.5 text-center text-xs leading-5 text-primary-foreground">
                            {history.unread > 99 ? "99+" : history.unread}
                        </span>
                    )}
                </button>
            )}
            </div>

            {/* Composer */}
            <div className="flex-shrink-0 border-t border-border bg-background">
            <div
                className={cn(
                    "mx-auto w-full space-y-2 px-3 pt-2 md:max-w-3xl md:pb-2",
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
                <StickerSuggestions matches={matches} variant="bar" onPick={m => void pickSticker(m.sticker, m.term)} />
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
                    <StickerComposer
                        ref={composerRef}
                        value={text}
                        onChange={setText}
                        onEnter={() => void send()}
                        onEscape={() => {
                            if (matches.length > 0) {
                                dismissSuggestions()
                                return true
                            }
                        }}
                        onPaste={onPasteImage}
                        onFocus={onInputFocus}
                        onComposingChange={setComposing}
                        maxChars={MAX_CHARS}
                        ariaLabel="訊息"
                        testId="message-input"
                        placeholder={ephemeral ? "閱後即焚訊息" : "輸入訊息"}
                        placeholderClassName="px-3 py-2 text-base leading-6 border border-transparent"
                        className="max-h-[138px] min-h-[42px] overflow-y-auto rounded-xl border border-input bg-background px-3 py-2 text-base leading-6 focus-visible:ring-2 focus-visible:ring-ring"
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
            </div>

            {stickerOpen && (
                <div className="flex-shrink-0 bg-background">
                    <div className="mx-auto w-full md:max-w-3xl">
                        <StickerPanel heightPx={phonePanelHeight(panelPx, typeof window === "undefined" ? 0 : window.innerHeight)} disabled={sending} lib={stickerLib} onPick={s => void pickSticker(s)} />
                    </div>
                </div>
            )}

            {searchOpen && (
                <DmSearchPanel peerName={peerName} onClose={() => setSearchOpen(false)} onPick={pickSearchResult} onServerLocked={onServerLocked} />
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
