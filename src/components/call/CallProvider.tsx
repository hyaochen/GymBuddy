"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import type { CallType } from "@/lib/call-format"
import {
    INITIAL_CALL_STATE,
    describeMediaError,
    endedNotice,
    reduceCall,
    type CallAction,
    type CallUiState,
} from "@/lib/call-state"
import { Ringtone } from "@/lib/call-ringtone"
import { DM_LOCKED_EVENT, DM_UNLOCKED_EVENT } from "@/lib/dm-lock-events"
import CallOverlay from "./CallOverlay"

/** How the call UI should look: the normal full screen, or the small panel of the desktop spreadsheet view. */
export type CallSheetMode = null | "open" | "locked"

export interface CallContextValue {
    phase: CallUiState["phase"]
    startCall: (type: CallType) => void
    setSheetMode: (mode: CallSheetMode) => void
    /** Real name while the private chat is unlocked (T-GB-027j); null goes back to the page-supplied alias. */
    setPeerNameOverride: (name: string | null) => void
}

const CallContext = createContext<CallContextValue | null>(null)

/** Null outside the provider (users who may not call). */
export function useCall(): CallContextValue | null {
    return useContext(CallContext)
}

interface WireEvent {
    seq: number
    callId: string
    type: "offer" | "answer" | "ice" | "ringing" | "accept" | "ended"
    from: string
    callType?: CallType
    sdp?: { type: "offer" | "answer"; sdp: string }
    candidate?: RTCIceCandidateInit
    renegotiate?: boolean
    result?: string
}

interface IncomingOffer {
    callId: string
    callType: CallType
    sdp: { type: "offer"; sdp: string }
}

const ENDED_SHOW_MS = 1800
const ERROR_SHOW_MS = 3200
const STUN_FALLBACK: RTCIceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }]

export default function CallProvider({
    meId,
    peerName: pagePeerName,
    children,
}: {
    meId: string
    peerName: string
    children: React.ReactNode
}) {
    const [ui, setUi] = useState<CallUiState>(INITIAL_CALL_STATE)
    const uiRef = useRef<CallUiState>(INITIAL_CALL_STATE)
    const [localStream, setLocalStream] = useState<MediaStream | null>(null)
    const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null)
    const [muted, setMuted] = useState(false)
    const [camOff, setCamOff] = useState(false)
    const [facing, setFacing] = useState<"user" | "environment">("user")
    const [controlError, setControlError] = useState<string | null>(null)
    const [sheetMode, setSheetMode] = useState<CallSheetMode>(null)
    const [peerNameOverride, setPeerNameOverride] = useState<string | null>(null)
    const peerName = peerNameOverride ?? pagePeerName

    const dispatch = useCallback((action: CallAction) => {
        const next = reduceCall(uiRef.current, action)
        if (next === uiRef.current) return
        uiRef.current = next
        setUi(next)
    }, [])

    const pcRef = useRef<RTCPeerConnection | null>(null)
    const localRef = useRef<MediaStream | null>(null)
    const callIdRef = useRef<string | null>(null)
    const offerRef = useRef<IncomingOffer | null>(null)
    const pendingIceRef = useRef<RTCIceCandidateInit[]>([])
    const localIceQueueRef = useRef<RTCIceCandidateInit[]>([])
    const sendChainRef = useRef<Promise<unknown>>(Promise.resolve())
    const sessionRef = useRef(0)
    const restartedRef = useRef(false)
    const connectedSentRef = useRef(false)
    const iceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const endTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const lastSeqRef = useRef<number | null>(null)
    const ringtoneRef = useRef<Ringtone | null>(null)
    const mutedRef = useRef(false)
    const camOffRef = useRef(false)
    const facingRef = useRef<"user" | "environment">("user")

    if (!ringtoneRef.current && typeof window !== "undefined") ringtoneRef.current = new Ringtone()

    // ---- signalling -------------------------------------------------------------------------

    const post = useCallback((body: Record<string, unknown>): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> => {
        const run = async () => {
            try {
                const res = await fetch("/api/messages/call/signal", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body),
                })
                const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
                return { ok: res.ok, status: res.status, data }
            } catch {
                return { ok: false, status: 0, data: {} as Record<string, unknown> }
            }
        }
        // One request at a time keeps offer / accept / answer / ice in the order they were produced.
        const next = sendChainRef.current.then(run, run)
        sendChainRef.current = next
        return next
    }, [])

    const queueLocalIce = useCallback(
        (candidate: RTCIceCandidateInit) => {
            const id = callIdRef.current
            if (!id) {
                localIceQueueRef.current.push(candidate)
                return
            }
            void post({ type: "ice", callId: id, candidate })
        },
        [post],
    )

    const flushLocalIce = useCallback(() => {
        const id = callIdRef.current
        if (!id) return
        const queued = localIceQueueRef.current
        localIceQueueRef.current = []
        for (const candidate of queued) void post({ type: "ice", callId: id, candidate })
    }, [post])

    // ---- teardown ---------------------------------------------------------------------------

    const clearIceTimer = useCallback(() => {
        if (iceTimerRef.current) clearTimeout(iceTimerRef.current)
        iceTimerRef.current = null
    }, [])

    const closeCallNotifications = useCallback(() => {
        try {
            if (!("serviceWorker" in navigator)) return
            void navigator.serviceWorker
                .getRegistration()
                .then(reg => reg?.getNotifications({ tag: "call" }))
                .then(list => list?.forEach(n => n.close()))
                .catch(() => undefined)
        } catch {
            // notifications are optional
        }
    }, [])

    /** Stop camera and microphone, close the peer connection, forget everything about the call. */
    const teardown = useCallback(() => {
        sessionRef.current += 1
        clearIceTimer()
        ringtoneRef.current?.stop()
        const pc = pcRef.current
        pcRef.current = null
        if (pc) {
            pc.onicecandidate = null
            pc.ontrack = null
            pc.onconnectionstatechange = null
            pc.oniceconnectionstatechange = null
            try {
                pc.getSenders().forEach(s => s.track?.stop())
            } catch {
                // already closed
            }
            try {
                pc.close()
            } catch {
                // already closed
            }
        }
        localRef.current?.getTracks().forEach(t => t.stop())
        localRef.current = null
        setLocalStream(null)
        setRemoteStream(null)
        callIdRef.current = null
        offerRef.current = null
        pendingIceRef.current = []
        localIceQueueRef.current = []
        restartedRef.current = false
        connectedSentRef.current = false
        mutedRef.current = false
        camOffRef.current = false
        facingRef.current = "user"
        setMuted(false)
        setCamOff(false)
        setFacing("user")
        setControlError(null)
        closeCallNotifications()
    }, [clearIceTimer, closeCallNotifications])

    const finish = useCallback(
        (notice: string | null, showMs = ENDED_SHOW_MS) => {
            teardown()
            dispatch({ type: "ENDED", notice })
            if (endTimerRef.current) clearTimeout(endTimerRef.current)
            endTimerRef.current = setTimeout(() => {
                dispatch({ type: "RESET" })
            }, showMs)
            // The record is written by the server a moment after the call ends.
            setTimeout(() => window.dispatchEvent(new Event("gymbuddy:dm-refresh")), 700)
        },
        [dispatch, teardown],
    )

    // ---- media + peer connection ------------------------------------------------------------

    async function getMedia(type: CallType, facingMode: "user" | "environment"): Promise<MediaStream> {
        if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
            const e = new Error("unsupported")
            e.name = "UnsupportedError"
            throw e
        }
        return navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: type === "video" ? { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } } : false,
        })
    }

    async function fetchIceServers(): Promise<RTCIceServer[]> {
        try {
            const res = await fetch("/api/messages/call/ice", { cache: "no-store" })
            if (!res.ok) return STUN_FALLBACK
            const data = (await res.json()) as { iceServers?: RTCIceServer[] }
            return Array.isArray(data.iceServers) && data.iceServers.length > 0 ? data.iceServers : STUN_FALLBACK
        } catch {
            return STUN_FALLBACK
        }
    }

    const hangupLocal = useCallback(
        (notice: string | null, showMs?: number) => {
            const id = callIdRef.current
            const state = uiRef.current
            if (id) {
                const type = state.phase === "ringing" ? "reject" : state.phase === "calling" ? "cancel" : "hangup"
                void post({ type, callId: id })
            }
            finish(notice, showMs)
        },
        [finish, post],
    )

    const armIceTimer = useCallback(
        (delayMs: number) => {
            if (iceTimerRef.current) return
            const isCaller = uiRef.current.role === "caller"
            // The callee waits longer: the caller is the one who restarts ICE.
            const wait = isCaller ? delayMs : delayMs + 16000
            const token = sessionRef.current
            iceTimerRef.current = setTimeout(async () => {
                iceTimerRef.current = null
                if (token !== sessionRef.current) return
                const pc = pcRef.current
                if (!pc || pc.connectionState === "connected") return
                if (isCaller && !restartedRef.current) {
                    restartedRef.current = true
                    try {
                        const offer = await pc.createOffer({ iceRestart: true })
                        await pc.setLocalDescription(offer)
                        const id = callIdRef.current
                        if (id && pc.localDescription) void post({ type: "offer", callId: id, sdp: { type: "offer", sdp: pc.localDescription.sdp } })
                    } catch {
                        hangupLocal("連線中斷", ERROR_SHOW_MS)
                        return
                    }
                    iceTimerRef.current = setTimeout(() => {
                        iceTimerRef.current = null
                        if (token !== sessionRef.current) return
                        if (pcRef.current && pcRef.current.connectionState !== "connected") hangupLocal("連線中斷", ERROR_SHOW_MS)
                    }, 12000)
                    return
                }
                hangupLocal("連線中斷", ERROR_SHOW_MS)
            }, wait)
        },
        [hangupLocal, post],
    )

    const createPc = useCallback(
        (iceServers: RTCIceServer[]): RTCPeerConnection => {
            const pc = new RTCPeerConnection({ iceServers })
            const remote = new MediaStream()
            pc.onicecandidate = e => {
                if (e.candidate) queueLocalIce(e.candidate.toJSON())
            }
            pc.ontrack = e => {
                if (!remote.getTracks().includes(e.track)) remote.addTrack(e.track)
                setRemoteStream(remote)
            }
            pc.onconnectionstatechange = () => {
                if (pcRef.current !== pc) return
                const st = pc.connectionState
                if (st === "connected") {
                    clearIceTimer()
                    dispatch({ type: "CONNECTED", at: Date.now() })
                    const id = callIdRef.current
                    if (id && !connectedSentRef.current) {
                        connectedSentRef.current = true
                        void post({ type: "connected", callId: id })
                    }
                } else if (st === "disconnected") {
                    armIceTimer(4000)
                } else if (st === "failed") {
                    armIceTimer(0)
                }
            }
            setRemoteStream(remote)
            return pc
        },
        [armIceTimer, clearIceTimer, dispatch, post, queueLocalIce],
    )

    const addRemoteIce = useCallback(async (candidate: RTCIceCandidateInit) => {
        const pc = pcRef.current
        if (!pc || !pc.remoteDescription) {
            pendingIceRef.current.push(candidate)
            return
        }
        try {
            await pc.addIceCandidate(candidate)
        } catch {
            // a stale candidate must not break the call
        }
    }, [])

    async function flushRemoteIce(pc: RTCPeerConnection) {
        const queued = pendingIceRef.current
        pendingIceRef.current = []
        for (const c of queued) {
            try {
                await pc.addIceCandidate(c)
            } catch {
                // ignore stale candidates
            }
        }
    }

    // ---- actions ----------------------------------------------------------------------------

    const startCall = useCallback(
        (type: CallType) => {
            if (uiRef.current.phase !== "idle") return
            if (endTimerRef.current) clearTimeout(endTimerRef.current)
            ringtoneRef.current?.unlock()
            dispatch({ type: "START", callType: type })
            const token = sessionRef.current + 1
            sessionRef.current = token
            const aborted = () => token !== sessionRef.current

            void (async () => {
                let stream: MediaStream
                try {
                    // First await in the click handler: permission prompts and iOS both need the user gesture.
                    stream = await getMedia(type, "user")
                } catch (err) {
                    if (!aborted()) finish(describeMediaError(err), ERROR_SHOW_MS)
                    return
                }
                if (aborted()) {
                    stream.getTracks().forEach(t => t.stop())
                    return
                }
                localRef.current = stream
                setLocalStream(stream)
                const iceServers = await fetchIceServers()
                if (aborted()) return
                const pc = createPc(iceServers)
                pcRef.current = pc
                stream.getTracks().forEach(t => pc.addTrack(t, stream))
                try {
                    const offer = await pc.createOffer()
                    await pc.setLocalDescription(offer)
                } catch {
                    if (!aborted()) finish("無法建立通話連線", ERROR_SHOW_MS)
                    return
                }
                if (aborted() || !pc.localDescription) return
                const res = await post({ type: "offer", callType: type, sdp: { type: "offer", sdp: pc.localDescription.sdp } })
                const id = typeof res.data.callId === "string" ? res.data.callId : null
                if (aborted()) {
                    // The user hung up while the invite was in flight: take it back.
                    if (res.ok && id) void post({ type: "cancel", callId: id })
                    return
                }
                if (!res.ok || !id) {
                    finish(res.data.busy === true ? "對方忙線中" : res.status === 429 ? "撥打太頻繁，請稍後再試" : "無法撥打，請稍後再試", ERROR_SHOW_MS)
                    return
                }
                callIdRef.current = id
                dispatch({ type: "CALL_ID", callId: id })
                flushLocalIce()
            })()
        },
        [createPc, dispatch, finish, flushLocalIce, post],
    )

    const acceptCall = useCallback(() => {
        const offer = offerRef.current
        if (!offer || uiRef.current.phase !== "ringing") return
        ringtoneRef.current?.stop()
        dispatch({ type: "ACCEPTED" })
        const token = sessionRef.current + 1
        sessionRef.current = token
        const aborted = () => token !== sessionRef.current

        void (async () => {
            let stream: MediaStream
            try {
                stream = await getMedia(offer.callType, "user")
            } catch (err) {
                // Tell the caller we cannot take the call, then explain to the user.
                void post({ type: "reject", callId: offer.callId })
                if (!aborted()) finish(describeMediaError(err), ERROR_SHOW_MS)
                return
            }
            if (aborted()) {
                stream.getTracks().forEach(t => t.stop())
                return
            }
            localRef.current = stream
            setLocalStream(stream)
            const accepted = await post({ type: "accept", callId: offer.callId })
            if (aborted()) return
            if (!accepted.ok) {
                finish("通話已結束")
                return
            }
            const iceServers = await fetchIceServers()
            if (aborted()) return
            const pc = createPc(iceServers)
            pcRef.current = pc
            stream.getTracks().forEach(t => pc.addTrack(t, stream))
            try {
                await pc.setRemoteDescription(offer.sdp)
                await flushRemoteIce(pc)
                const answer = await pc.createAnswer()
                await pc.setLocalDescription(answer)
                if (!pc.localDescription) throw new Error("no local description")
                void post({ type: "answer", callId: offer.callId, sdp: { type: "answer", sdp: pc.localDescription.sdp } })
            } catch {
                if (!aborted()) hangupLocal("無法建立通話連線", ERROR_SHOW_MS)
            }
        })()
    }, [createPc, dispatch, finish, hangupLocal, post])

    const rejectCall = useCallback(() => {
        if (uiRef.current.phase !== "ringing") return
        hangupLocal("已拒接")
    }, [hangupLocal])

    const hangUp = useCallback(() => {
        const phase = uiRef.current.phase
        if (phase === "idle" || phase === "ended") return
        hangupLocal(phase === "in-call" ? "通話結束" : phase === "calling" ? "已取消" : "通話結束")
    }, [hangupLocal])

    const toggleMute = useCallback(() => {
        const next = !mutedRef.current
        mutedRef.current = next
        localRef.current?.getAudioTracks().forEach(t => (t.enabled = !next))
        setMuted(next)
    }, [])

    const toggleCamera = useCallback(() => {
        const next = !camOffRef.current
        camOffRef.current = next
        localRef.current?.getVideoTracks().forEach(t => (t.enabled = !next))
        setCamOff(next)
    }, [])

    const switchCamera = useCallback(async () => {
        const stream = localRef.current
        const pc = pcRef.current
        if (!stream || !pc) return
        const old = stream.getVideoTracks()[0]
        if (!old) return
        const prev = facingRef.current
        const next = prev === "user" ? "environment" : "user"
        const sender = pc.getSenders().find(s => s.track === old || s.track?.kind === "video")
        if (!sender) return
        // Some phones cannot open two cameras at once: release the old one first.
        old.stop()
        const swapIn = async (mode: "user" | "environment") => {
            const fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: mode } } })
            const track = fresh.getVideoTracks()[0]
            track.enabled = !camOffRef.current
            await sender.replaceTrack(track)
            stream.removeTrack(old)
            stream.addTrack(track)
        }
        try {
            await swapIn(next)
            facingRef.current = next
            setFacing(next)
        } catch {
            try {
                await swapIn(prev)
            } catch {
                // keep the call alive without video
            }
            setControlError("無法切換鏡頭")
            setTimeout(() => setControlError(null), 2500)
        }
    }, [])

    // ---- incoming events --------------------------------------------------------------------

    const handleEvent = useCallback(
        async (ev: WireEvent) => {
            const state = uiRef.current
            const fromMe = ev.from === meId
            switch (ev.type) {
                case "offer": {
                    if (ev.renegotiate) {
                        const pc = pcRef.current
                        if (!pc || ev.callId !== callIdRef.current || !ev.sdp) return
                        try {
                            await pc.setRemoteDescription(ev.sdp)
                            await flushRemoteIce(pc)
                            const answer = await pc.createAnswer()
                            await pc.setLocalDescription(answer)
                            if (pc.localDescription) void post({ type: "answer", callId: ev.callId, sdp: { type: "answer", sdp: pc.localDescription.sdp } })
                        } catch {
                            // the ICE watchdog ends the call if this does not recover
                        }
                        return
                    }
                    if (fromMe || state.phase !== "idle" || !ev.sdp || !ev.callType) return
                    if (endTimerRef.current) clearTimeout(endTimerRef.current)
                    offerRef.current = { callId: ev.callId, callType: ev.callType, sdp: { type: "offer", sdp: ev.sdp.sdp } }
                    callIdRef.current = ev.callId
                    pendingIceRef.current = []
                    dispatch({ type: "INCOMING", callId: ev.callId, callType: ev.callType })
                    ringtoneRef.current?.start()
                    if (document.visibilityState === "visible") void post({ type: "ringing", callId: ev.callId })
                    return
                }
                case "ringing":
                    if (ev.callId === callIdRef.current) dispatch({ type: "PEER_RINGING" })
                    return
                case "accept":
                    if (ev.callId !== callIdRef.current) return
                    if (fromMe) {
                        // Another tab or device of mine took the call.
                        if (state.phase === "ringing") {
                            teardown()
                            dispatch({ type: "ENDED", notice: null })
                            dispatch({ type: "RESET" })
                        }
                        return
                    }
                    if (state.role === "caller") dispatch({ type: "ACCEPTED" })
                    return
                case "answer": {
                    const pc = pcRef.current
                    if (!pc || ev.callId !== callIdRef.current || !ev.sdp) return
                    try {
                        await pc.setRemoteDescription(ev.sdp)
                        await flushRemoteIce(pc)
                    } catch {
                        // wrong signalling state for a duplicate answer
                    }
                    return
                }
                case "ice":
                    if (ev.callId !== callIdRef.current || !ev.candidate) return
                    await addRemoteIce(ev.candidate)
                    return
                case "ended": {
                    if (state.phase === "idle" || state.phase === "ended") return
                    if (callIdRef.current && ev.callId !== callIdRef.current) return
                    const notice = endedNotice(ev.result ?? "completed", state.role)
                    finish(notice)
                    return
                }
            }
        },
        [addRemoteIce, dispatch, finish, meId, post, teardown],
    )

    const handleEventRef = useRef(handleEvent)
    useEffect(() => {
        handleEventRef.current = handleEvent
    }, [handleEvent])

    // ---- SSE with polling fallback ----------------------------------------------------------

    useEffect(() => {
        let es: EventSource | null = null
        let pollTimer: ReturnType<typeof setInterval> | null = null
        let retryTimer: ReturnType<typeof setTimeout> | null = null
        let stopped = false
        let polling = false

        const deliver = (ev: WireEvent) => {
            if (lastSeqRef.current !== null && ev.seq <= lastSeqRef.current) return
            lastSeqRef.current = ev.seq
            void handleEventRef.current(ev)
        }

        const pollOnce = async () => {
            try {
                const qs = new URLSearchParams({ poll: "1" })
                if (lastSeqRef.current !== null) qs.set("since", String(lastSeqRef.current))
                const res = await fetch(`/api/messages/call/events?${qs}`, { cache: "no-store" })
                if (!res.ok) return
                const data = (await res.json()) as { events?: WireEvent[] }
                for (const ev of data.events ?? []) deliver(ev)
            } catch {
                // retry on the next tick
            }
        }

        const startPolling = () => {
            if (polling || stopped) return
            polling = true
            void pollOnce()
            pollTimer = setInterval(() => void pollOnce(), 1000)
        }

        const stopPolling = () => {
            polling = false
            if (pollTimer) clearInterval(pollTimer)
            pollTimer = null
        }

        const connect = () => {
            if (stopped) return
            es?.close()
            if (typeof EventSource === "undefined") {
                startPolling()
                return
            }
            const qs = lastSeqRef.current !== null ? `?since=${lastSeqRef.current}` : ""
            const source = new EventSource(`/api/messages/call/events${qs}`)
            es = source
            source.addEventListener("call", e => {
                try {
                    deliver(JSON.parse((e as MessageEvent).data) as WireEvent)
                } catch {
                    // ignore a malformed frame
                }
            })
            source.onopen = () => stopPolling()
            source.onerror = () => {
                // The browser retries on its own while CONNECTING; poll meanwhile so a call is never missed.
                startPolling()
                if (source.readyState === EventSource.CLOSED && !retryTimer) {
                    retryTimer = setTimeout(() => {
                        retryTimer = null
                        connect()
                    }, 15000)
                }
            }
        }

        // iOS freezes background connections: re-open the stream whenever the app comes back.
        const onVisible = () => {
            if (document.visibilityState !== "visible") return
            connect()
            const s = uiRef.current
            if (s.phase === "ringing" && callIdRef.current) void post({ type: "ringing", callId: callIdRef.current })
            if (s.phase === "idle") closeCallNotifications()
        }

        // The chat locked or unlocked: reopen the stream so the server serves it in the new mode.
        const onLockChange = () => connect()

        connect()
        document.addEventListener("visibilitychange", onVisible)
        window.addEventListener(DM_LOCKED_EVENT, onLockChange)
        window.addEventListener(DM_UNLOCKED_EVENT, onLockChange)
        return () => {
            window.removeEventListener(DM_LOCKED_EVENT, onLockChange)
            window.removeEventListener(DM_UNLOCKED_EVENT, onLockChange)
            stopped = true
            es?.close()
            stopPolling()
            if (retryTimer) clearTimeout(retryTimer)
            document.removeEventListener("visibilitychange", onVisible)
        }
    }, [closeCallNotifications, post])

    // Unlock Web Audio on the first touch so a later ring can make sound.
    useEffect(() => {
        const unlock = () => ringtoneRef.current?.unlock()
        window.addEventListener("pointerdown", unlock, { once: true })
        return () => window.removeEventListener("pointerdown", unlock)
    }, [])

    // Leaving the page mid-call must not leave the other side ringing or connected to nobody.
    useEffect(() => {
        const onHide = () => {
            const s = uiRef.current
            const id = callIdRef.current
            if (!id || s.phase === "idle" || s.phase === "ended") return
            const type = s.phase === "ringing" ? "reject" : s.phase === "calling" ? "cancel" : "hangup"
            try {
                navigator.sendBeacon("/api/messages/call/signal", new Blob([JSON.stringify({ type, callId: id })], { type: "application/json" }))
            } catch {
                // best effort
            }
        }
        window.addEventListener("pagehide", onHide)
        return () => window.removeEventListener("pagehide", onHide)
    }, [])

    useEffect(() => {
        return () => {
            if (endTimerRef.current) clearTimeout(endTimerRef.current)
        }
    }, [])

    const value = useMemo<CallContextValue>(() => ({ phase: ui.phase, startCall, setSheetMode, setPeerNameOverride }), [ui.phase, startCall])

    return (
        <CallContext.Provider value={value}>
            {children}
            <CallOverlay
                state={ui}
                peerName={peerName}
                localStream={localStream}
                remoteStream={remoteStream}
                muted={muted}
                camOff={camOff}
                facing={facing}
                controlError={controlError}
                sheetMode={sheetMode}
                onAccept={acceptCall}
                onReject={rejectCall}
                onHangUp={hangUp}
                onToggleMute={toggleMute}
                onToggleCamera={toggleCamera}
                onSwitchCamera={() => void switchCamera()}
            />
        </CallContext.Provider>
    )
}
