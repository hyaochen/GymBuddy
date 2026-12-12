"use client"

import { useEffect, useRef, useState } from "react"
import { Mic, MicOff, Phone, PhoneOff, SwitchCamera, Video, VideoOff } from "lucide-react"
import { cn } from "@/lib/utils"
import { formatCallDuration } from "@/lib/call-format"
import type { CallUiState } from "@/lib/call-state"
import CallSheetPanel from "./CallSheetPanel"

export interface CallOverlayProps {
    state: CallUiState
    peerName: string
    localStream: MediaStream | null
    remoteStream: MediaStream | null
    muted: boolean
    camOff: boolean
    facing: "user" | "environment"
    controlError: string | null
    /** Desktop spreadsheet view: show the call as a small side panel instead of a full screen. */
    sheetMode?: null | "open" | "locked"
    onAccept: () => void
    onReject: () => void
    onHangUp: () => void
    onToggleMute: () => void
    onToggleCamera: () => void
    onSwitchCamera: () => void
}

function useElapsed(connectedAt: number | null): number {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        if (connectedAt === null) return
        const t = setInterval(() => setNow(Date.now()), 500)
        return () => clearInterval(t)
    }, [connectedAt])
    return connectedAt === null ? 0 : Math.max(0, Math.floor((now - connectedAt) / 1000))
}

function RoundButton({
    label,
    onClick,
    tone = "neutral",
    active = false,
    children,
}: {
    label: string
    onClick: () => void
    tone?: "neutral" | "danger" | "accept"
    active?: boolean
    children: React.ReactNode
}) {
    return (
        <div className="flex flex-col items-center gap-1.5">
            <button
                type="button"
                aria-label={label}
                onClick={onClick}
                className={cn(
                    "flex h-14 w-14 items-center justify-center rounded-full transition-colors active:scale-95",
                    tone === "danger" && "bg-red-600 text-white hover:bg-red-500",
                    tone === "accept" && "bg-green-600 text-white hover:bg-green-500",
                    tone === "neutral" && (active ? "bg-white text-neutral-900" : "bg-white/15 text-white hover:bg-white/25"),
                )}
            >
                {children}
            </button>
            <span className="text-xs text-white/80">{label}</span>
        </div>
    )
}

export default function CallOverlay(p: CallOverlayProps) {
    return p.sheetMode ? <CallSheetPanel {...p} mode={p.sheetMode} /> : <FullCallOverlay {...p} />
}

function FullCallOverlay(p: CallOverlayProps) {
    const { state } = p
    const remoteRef = useRef<HTMLVideoElement>(null)
    const localRef = useRef<HTMLVideoElement>(null)
    const elapsed = useElapsed(state.connectedAt)

    // Keep the remote element mounted for the whole call so audio plays even in a voice call.
    useEffect(() => {
        const el = remoteRef.current
        if (!el) return
        if (el.srcObject !== p.remoteStream) el.srcObject = p.remoteStream
        if (p.remoteStream) void el.play().catch(() => undefined)
    }, [p.remoteStream, state.phase])

    useEffect(() => {
        const el = localRef.current
        if (!el) return
        if (el.srcObject !== p.localStream) el.srcObject = p.localStream
        if (p.localStream) void el.play().catch(() => undefined)
    }, [p.localStream, state.phase])

    if (state.phase === "idle") return null

    const isVideo = state.type === "video"
    const inCall = state.phase === "in-call"
    const ringing = state.phase === "ringing"
    const ended = state.phase === "ended"
    const showRemoteVideo = isVideo && inCall
    const initial = (p.peerName.trim()[0] ?? "?").toUpperCase()

    let status = ""
    if (ended) status = state.notice ?? "通話結束"
    else if (ringing) status = isVideo ? "視訊來電" : "語音來電"
    else if (inCall) status = formatCallDuration(elapsed)
    else if (state.phase === "connecting") status = "連線中..."
    else if (state.phase === "calling") status = state.peerRinging ? "響鈴中..." : "撥號中..."

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label={ringing ? "來電" : "通話"}
            data-testid="call-overlay"
            data-phase={state.phase}
            className="fixed inset-0 z-[80] flex flex-col bg-neutral-950 text-white"
            style={{
                paddingTop: "env(safe-area-inset-top, 0px)",
                paddingBottom: "env(safe-area-inset-bottom, 0px)",
                paddingLeft: "env(safe-area-inset-left, 0px)",
                paddingRight: "env(safe-area-inset-right, 0px)",
            }}
        >
            {/* Remote media. Always mounted: in a voice call it is invisible but carries the sound. */}
            <video
                ref={remoteRef}
                data-testid="call-remote-video"
                autoPlay
                playsInline
                className={cn(showRemoteVideo ? "absolute inset-0 h-full w-full object-cover" : "pointer-events-none absolute h-px w-px opacity-0")}
            />

            {/* Name, avatar and status */}
            <div className={cn("relative z-10 flex flex-col items-center px-6 pt-10", showRemoteVideo && "bg-gradient-to-b from-black/60 to-transparent pb-8")}>
                {!showRemoteVideo && (
                    <div className="mb-5 flex h-28 w-28 items-center justify-center rounded-full bg-white/10 text-4xl font-semibold">{initial}</div>
                )}
                <h2 className="max-w-full truncate text-2xl font-semibold">{p.peerName}</h2>
                <p data-testid="call-status" className="mt-1 text-base text-white/80 tabular-nums">{status}</p>
                {!ended && !inCall && state.type && (
                    <p className="mt-1 flex items-center gap-1 text-xs text-white/60">
                        {isVideo ? <Video className="h-3.5 w-3.5" aria-hidden="true" /> : <Phone className="h-3.5 w-3.5" aria-hidden="true" />}
                        {isVideo ? "視訊通話" : "語音通話"}
                    </p>
                )}
                {p.controlError && <p role="alert" className="mt-2 rounded-full bg-black/60 px-3 py-1 text-xs">{p.controlError}</p>}
            </div>

            {/* Self view: small, mirrored for the front camera */}
            {isVideo && p.localStream && !ended && !ringing && (
                <div className="absolute right-3 top-[calc(env(safe-area-inset-top,0px)+0.75rem)] z-20 h-36 w-24 overflow-hidden rounded-xl border border-white/30 bg-black shadow-lg">
                    <video
                        ref={localRef}
                        data-testid="call-local-video"
                        autoPlay
                        playsInline
                        muted
                        className={cn("h-full w-full object-cover", p.facing === "user" && "-scale-x-100", p.camOff && "invisible")}
                    />
                    {p.camOff && (
                        <div className="absolute inset-0 flex items-center justify-center bg-neutral-800">
                            <VideoOff className="h-6 w-6 text-white/70" aria-hidden="true" />
                        </div>
                    )}
                </div>
            )}

            <div className="flex-1" />

            {/* Controls */}
            {!ended && (
                <div className="relative z-10 flex items-end justify-center gap-6 px-6 pb-8 pt-6">
                    {ringing ? (
                        <>
                            <RoundButton label="拒接" tone="danger" onClick={p.onReject}>
                                <PhoneOff className="h-6 w-6" />
                            </RoundButton>
                            <RoundButton label="接聽" tone="accept" onClick={p.onAccept}>
                                {isVideo ? <Video className="h-6 w-6" /> : <Phone className="h-6 w-6" />}
                            </RoundButton>
                        </>
                    ) : (
                        <>
                            <RoundButton label={p.muted ? "取消靜音" : "靜音"} active={p.muted} onClick={p.onToggleMute}>
                                {p.muted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
                            </RoundButton>
                            {isVideo && (
                                <>
                                    <RoundButton label={p.camOff ? "開啟鏡頭" : "關閉鏡頭"} active={p.camOff} onClick={p.onToggleCamera}>
                                        {p.camOff ? <VideoOff className="h-6 w-6" /> : <Video className="h-6 w-6" />}
                                    </RoundButton>
                                    <RoundButton label="切換鏡頭" onClick={p.onSwitchCamera}>
                                        <SwitchCamera className="h-6 w-6" />
                                    </RoundButton>
                                </>
                            )}
                            <RoundButton label="掛斷" tone="danger" onClick={p.onHangUp}>
                                <PhoneOff className="h-6 w-6" />
                            </RoundButton>
                        </>
                    )}
                </div>
            )}
        </div>
    )
}
