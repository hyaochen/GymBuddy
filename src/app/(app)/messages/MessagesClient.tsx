"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { ArrowLeft, Bell, BellOff, Flame, ImagePlus, Loader2, Reply, SendHorizontal, Trash2, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { compressImageForDm } from "@/lib/dm-client-image"
import {
    DM_WINDOW,
    EPHEMERAL_TTL_MS,
    isEphemeralExpired,
    reconcileMessages,
    type DmMessageDto,
    type LiveState,
} from "@/lib/dm-messages"

const POLL_MS = 3000
const MAX_CHARS = 2000

interface PollResponse {
    messages: DmMessageDto[]
    live: LiveState[]
    now: number
}

function formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
}

function replySummary(r: { body: string; hasImage: boolean }): string {
    if (r.body) return r.body
    return r.hasImage ? "[圖片]" : ""
}

export default function MessagesClient({ meId, peerName }: { meId: string; peerName: string }) {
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
            const current = messagesRef.current
            const since = current.length > 0 ? Math.max(...current.map(m => new Date(m.createdAt).getTime())) : null
            const visible = document.visibilityState === "visible"
            const qs = new URLSearchParams()
            if (since !== null) qs.set("since", String(since))
            if (visible) qs.set("visible", "1")
            const res = await fetch(`/api/messages?${qs.toString()}`, { cache: "no-store" })
            if (!res.ok) return
            const data = (await res.json()) as PollResponse
            clockOffset.current = data.now - Date.now()
            // Re-read the ref: a send may have landed while this request was in flight.
            const merged = reconcileMessages(messagesRef.current, data.messages, data.live)
            applyMessages(merged)
            setLoaded(true)
        } catch {
            // transient network error: try again on the next tick
        } finally {
            pollingRef.current = false
        }
    }, [applyMessages])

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
            if (!res.ok) {
                setError(typeof data.error === "string" ? data.error : "傳送失敗，請再試一次")
                return
            }
            setText("")
            clearImage()
            setReplyTo(null)
            stickToBottom.current = true
            const sent = data.message as DmMessageDto
            const liveForSent: LiveState = { id: sent.id, readAt: null, replyGone: false }
            const liveAll: LiveState[] = [
                ...messagesRef.current.map(m => ({ id: m.id, readAt: m.readAt, replyGone: m.replyTo === "gone" })),
                liveForSent,
            ]
            applyMessages(reconcileMessages(messagesRef.current, [sent], liveAll))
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

    function jumpTo(id: string) {
        const el = document.getElementById(`dm-${id}`)
        if (!el) return
        el.scrollIntoView({ block: "center", behavior: "smooth" })
        setHighlightId(id)
        setTimeout(() => setHighlightId(h => (h === id ? null : h)), 1500)
    }

    const lastMineId = [...messages].reverse().find(m => m.mine)?.id

    // Container fills <main> exactly: mobile = viewport - TopBar (3.5625rem) - BottomNav (4rem + safe-area); md = viewport - TopBar.
    return (
        <div className="flex flex-col overflow-hidden h-[calc(100dvh-7.5625rem-env(safe-area-inset-bottom,0px))] md:h-[calc(100dvh-3.5625rem)] -my-4 -mx-4 md:mx-0">
            {/* Header */}
            <div className="flex flex-shrink-0 items-center gap-2 px-3 py-2 border-b border-border bg-background">
                <Link href="/social" aria-label="返回社交" className="p-2 -ml-1 rounded-lg text-muted-foreground hover:text-foreground">
                    <ArrowLeft className="h-5 w-5" />
                </Link>
                <h1 className="flex-1 min-w-0 truncate font-semibold">{peerName}</h1>
                <button
                    type="button"
                    role="switch"
                    aria-checked={dmNotify ?? false}
                    aria-label="私訊通知"
                    disabled={dmNotify === null}
                    onClick={() => void toggleNotify()}
                    title={dmNotify ? "私訊通知：開" : "私訊通知：關"}
                    className={cn(
                        "p-2 rounded-lg transition-colors disabled:opacity-40",
                        dmNotify ? "text-primary hover:bg-muted" : "text-muted-foreground hover:bg-muted"
                    )}
                >
                    {dmNotify === false ? <BellOff className="h-5 w-5" /> : <Bell className="h-5 w-5" />}
                </button>
                <button
                    type="button"
                    onClick={() => setBurnOpen(true)}
                    className="flex items-center gap-1 px-3 py-2 rounded-lg text-sm text-destructive hover:bg-destructive/10"
                >
                    <Flame className="h-4 w-4" />
                    焚燒
                </button>
            </div>

            {/* Messages */}
            <div ref={listRef} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 space-y-2">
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
                    return (
                        <div key={m.id} id={`dm-${m.id}`} className={cn("flex flex-col", m.mine ? "items-end" : "items-start")}>
                            <div
                                role="button"
                                tabIndex={0}
                                onClick={() => setActionsFor(a => (a === m.id ? null : m.id))}
                                onKeyDown={e => { if (e.key === "Enter") setActionsFor(a => (a === m.id ? null : m.id)) }}
                                className={cn(
                                    "max-w-[80%] rounded-2xl px-3 py-2 text-sm cursor-pointer transition-shadow",
                                    m.mine ? "bg-primary text-primary-foreground rounded-br-sm" : "bg-muted text-foreground rounded-bl-sm",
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
                                            m.mine ? "border-primary-foreground/60 bg-black/15" : "border-primary bg-background/50"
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
            <div className="flex-shrink-0 border-t border-border bg-background px-3 pt-2 pb-2 space-y-2">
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
                        onClick={() => fileRef.current?.click()}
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
                    <textarea
                        value={text}
                        onChange={e => setText(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault()
                                void send()
                            }
                        }}
                        rows={1}
                        maxLength={MAX_CHARS}
                        placeholder={ephemeral ? "閱後即焚訊息" : "輸入訊息"}
                        className="flex-1 min-h-[40px] max-h-32 resize-none rounded-xl border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <Button
                        type="button"
                        size="icon"
                        aria-label="傳送"
                        disabled={sending || (!text.trim() && !image)}
                        onClick={() => void send()}
                    >
                        {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendHorizontal className="h-4 w-4" />}
                    </Button>
                </div>
                {ephemeral && (
                    <p className="text-[11px] text-destructive">閱後即焚已開啟：對方讀取後 30 秒雙方都會消失</p>
                )}
            </div>

            {/* Burn confirmation */}
            <Dialog open={burnOpen} onOpenChange={o => { if (!burning) setBurnOpen(o) }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>焚燒所有訊息</DialogTitle>
                        <DialogDescription>
                            你和 {peerName} 之間的全部訊息與圖片會立即永久刪除，雙方都無法復原，也不會留下任何紀錄。
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="outline" disabled={burning} onClick={() => setBurnOpen(false)}>
                            取消
                        </Button>
                        <Button type="button" variant="destructive" disabled={burning} onClick={() => void burn()}>
                            {burning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                            確定焚燒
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
