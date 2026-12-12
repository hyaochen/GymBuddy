"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
    DM_WINDOW,
    isEphemeralExpired,
    nextPollCursor,
    pollSince,
    reconcileMessages,
    type DmMessageDto,
    type LiveState,
} from "@/lib/dm-messages"
import { DM_INLINE_STICKER_MAX, bodyDisplayLength, extractStickerIds, hasStickerToken, type StickerRef } from "@/lib/dm-stickers"

const POLL_MS = 3000
export const DM_MAX_CHARS = 2000

interface PollResponse {
    messages: DmMessageDto[]
    live: LiveState[]
    now: number
}

/**
 * Everything about the conversation itself (state, polling, sending, burning, settings), shared by the phone
 * chat and the desktop spreadsheet view. Views only render and decide where focus and scroll go.
 * Unmounting the view drops all of it from memory, which is what locking relies on.
 */
export function useDmChat({
    meId,
    disguiseEnabled,
    onServerLocked,
    onSent,
}: {
    meId: string
    disguiseEnabled: boolean
    /** The server answered as if locked (token expired, revoked elsewhere): go back to the disguise. */
    onServerLocked: () => void
    /** A message of mine was stored (view scrolls to the end, clears its draft, ...). */
    onSent?: () => void
}) {
    const [messages, setMessages] = useState<DmMessageDto[]>([])
    const [loaded, setLoaded] = useState(false)
    const [replyTo, setReplyTo] = useState<DmMessageDto | null>(null)
    const [ephemeral, setEphemeral] = useState(false)
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [burning, setBurning] = useState(false)
    const [dmNotify, setDmNotify] = useState<boolean | null>(null)
    // Bumped whenever a sticker (big or inline) was just stored, so the library (frequently used) reloads.
    const [usageVersion, setUsageVersion] = useState(0)
    const [, setTick] = useState(0)

    const messagesRef = useRef<DmMessageDto[]>([])
    const clockOffset = useRef(0) // server now - client now
    const pollingRef = useRef(false)
    // Server-clock cursor: only ever advanced from poll responses, never from our own sends.
    const cursorRef = useRef<number | null>(null)
    // Ids this client just created, with the time they were added (guards against an in-flight poll).
    const localSentRef = useRef<Map<string, number>>(new Map())
    const onSentRef = useRef(onSent)
    useEffect(() => {
        onSentRef.current = onSent
    }, [onSent])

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

    /** A message the server just stored for me: show it now and protect it from an in-flight poll. */
    function acceptSent(sent: DmMessageDto) {
        setReplyTo(null)
        if (sent.kind === "sticker" || hasStickerToken(sent.body)) setUsageVersion(v => v + 1)
        localSentRef.current.set(sent.id, Date.now())
        const liveForSent: LiveState = { id: sent.id, readAt: null, replyGone: false }
        const liveAll: LiveState[] = [
            ...messagesRef.current.map(m => ({ id: m.id, readAt: m.readAt, replyGone: m.replyTo === "gone" })),
            liveForSent,
        ]
        applyMessages(reconcileMessages(messagesRef.current, [sent], liveAll))
        onSentRef.current?.()
    }

    async function post(init: RequestInit): Promise<boolean> {
        setSending(true)
        setError(null)
        try {
            const res = await fetch("/api/messages", { method: "POST", ...init })
            const data = await res.json().catch(() => ({}))
            if (res.status === 404 && disguiseEnabled) {
                onServerLocked()
                return false
            }
            if (!res.ok) {
                setError(typeof data.error === "string" ? data.error : "傳送失敗，請再試一次")
                return false
            }
            acceptSent(data.message as DmMessageDto)
            return true
        } catch {
            setError("網路異常，請再試一次")
            return false
        } finally {
            setSending(false)
        }
    }

    /** Text and/or an already compressed image. Returns whether the server stored it. */
    async function sendMessage(rawBody: string, image: File | null): Promise<boolean> {
        const body = rawBody.trim()
        if (sending || (!body && !image)) return false
        if (bodyDisplayLength(body) > DM_MAX_CHARS) {
            setError(`訊息不能超過 ${DM_MAX_CHARS} 字`)
            return false
        }
        if (extractStickerIds(body).length > DM_INLINE_STICKER_MAX) {
            setError(`一則訊息最多 ${DM_INLINE_STICKER_MAX} 個貼圖`)
            return false
        }
        const form = new FormData()
        form.set("body", body)
        if (replyTo) form.set("replyToId", replyTo.id)
        if (ephemeral) form.set("ephemeral", "true")
        if (image) form.set("image", image)
        return post({ body: form })
    }

    async function sendSticker(sticker: StickerRef): Promise<boolean> {
        if (sending) return false
        return post({
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ stickerId: sticker.id, replyToId: replyTo?.id ?? undefined, ephemeral }),
        })
    }

    /** Clears only my side (T-GB-026). Returns whether it worked. */
    async function burn(): Promise<boolean> {
        setBurning(true)
        try {
            const res = await fetch("/api/messages", { method: "DELETE" })
            if (!res.ok) {
                setError("清除失敗，請再試一次")
                return false
            }
            applyMessages([])
            setReplyTo(null)
            return true
        } catch {
            setError("網路異常，請再試一次")
            return false
        } finally {
            setBurning(false)
        }
    }

    return {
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
        usageVersion,
        burn,
    }
}

export type DmChat = ReturnType<typeof useDmChat>
