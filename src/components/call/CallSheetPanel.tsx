"use client"

import { useEffect, useRef, useState } from "react"
import { Mic, MicOff, PhoneOff, Video, VideoOff } from "lucide-react"
import { cn } from "@/lib/utils"
import { formatCallDuration } from "@/lib/call-format"
import type { CallOverlayProps } from "./CallOverlay"

function useElapsed(connectedAt: number | null): number {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        if (connectedAt === null) return
        const t = setInterval(() => setNow(Date.now()), 500)
        return () => clearInterval(t)
    }, [connectedAt])
    return connectedAt === null ? 0 : Math.max(0, Math.floor((now - connectedAt) / 1000))
}

/**
 * The call UI while the desktop chat is a spreadsheet: an invitation toast at the top right, and a narrow
 * side panel that looks like an online-meeting sidebar. While the sheet is locked (fake sheet on screen) only
 * a small pill with the timer and a leave button stays, with no name.
 */
export default function CallSheetPanel(p: CallOverlayProps & { mode: "open" | "locked" }) {
    const { state } = p
    const remoteRef = useRef<HTMLVideoElement>(null)
    const localRef = useRef<HTMLVideoElement>(null)
    const elapsed = useElapsed(state.connectedAt)

    // The remote element stays mounted for the whole call so the sound plays even when only the pill shows.
    useEffect(() => {
        const el = remoteRef.current
        if (!el) return
        if (el.srcObject !== p.remoteStream) el.srcObject = p.remoteStream
        if (p.remoteStream) void el.play().catch(() => undefined)
    }, [p.remoteStream, state.phase, p.mode])

    useEffect(() => {
        const el = localRef.current
        if (!el) return
        if (el.srcObject !== p.localStream) el.srcObject = p.localStream
        if (p.localStream) void el.play().catch(() => undefined)
    }, [p.localStream, state.phase, p.mode])

    if (state.phase === "idle") return null

    const isVideo = state.type === "video"
    const ringing = state.phase === "ringing"
    const inCall = state.phase === "in-call"
    const ended = state.phase === "ended"
    const locked = p.mode === "locked"
    const showRemoteVideo = isVideo && inCall && !locked

    const remote = (
        <video
            ref={remoteRef}
            data-testid="call-remote-video"
            autoPlay
            playsInline
            className={cn(showRemoteVideo ? "h-full w-full object-cover" : "pointer-events-none absolute h-px w-px opacity-0")}
        />
    )

    if (ringing && !locked) {
        return (
            <div
                role="alertdialog"
                aria-label="共同編輯邀請"
                data-testid="call-overlay"
                data-phase={state.phase}
                className="fixed right-4 top-16 z-[80] w-72 rounded-md border border-slate-300 bg-white p-3 text-[13px] text-slate-800 shadow-xl"
                style={{ colorScheme: "light" }}
            >
                {remote}
                <p className="font-medium">{p.peerName} 邀請你共同編輯</p>
                <p className="mt-0.5 text-xs text-slate-500">{isVideo ? "含視訊會議" : "含語音會議"}</p>
                <div className="mt-3 flex justify-end gap-2">
                    <button type="button" onClick={p.onReject} className="rounded px-3 py-1 text-slate-600 hover:bg-slate-100">
                        略過
                    </button>
                    <button type="button" onClick={p.onAccept} className="rounded bg-indigo-600 px-3 py-1 text-white hover:bg-indigo-500">
                        接受
                    </button>
                </div>
            </div>
        )
    }
    if (ringing) return <div className="hidden">{remote}</div>

    let status = ""
    if (ended) status = state.notice ?? "會議結束"
    else if (inCall) status = formatCallDuration(elapsed)
    else if (state.phase === "connecting") status = "連線中..."
    else if (state.phase === "calling") status = state.peerRinging ? "等待對方加入..." : "邀請中..."

    if (locked) {
        return (
            <div
                data-testid="call-overlay"
                data-phase={state.phase}
                className="fixed bottom-10 right-4 z-[80] flex items-center gap-2 rounded-full border border-slate-300 bg-white py-1 pl-3 pr-1 text-xs text-slate-700 shadow-lg"
                style={{ colorScheme: "light" }}
            >
                <div className="hidden">{remote}</div>
                <span className="tabular-nums">會議中 {status}</span>
                {!ended && (
                    <button type="button" aria-label="離開會議" onClick={p.onHangUp} className="rounded-full bg-slate-100 p-1.5 text-slate-700 hover:bg-slate-200">
                        <PhoneOff className="h-3.5 w-3.5" />
                    </button>
                )}
            </div>
        )
    }

    return (
        <aside
            role="complementary"
            aria-label="線上會議"
            data-testid="call-overlay"
            data-phase={state.phase}
            className="fixed bottom-9 right-0 top-[8rem] z-[80] flex w-72 flex-col border-l border-slate-300 bg-white text-[13px] text-slate-800 shadow-xl"
            style={{ colorScheme: "light" }}
        >
            <div className="flex flex-shrink-0 items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
                <span className="font-medium">會議</span>
                <span data-testid="call-status" className="tabular-nums text-slate-500">{status}</span>
            </div>
            <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center bg-slate-100">
                {showRemoteVideo ? (
                    <div className="h-full w-full">{remote}</div>
                ) : (
                    <>
                        {remote}
                        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-indigo-100 text-xl font-semibold text-indigo-700">
                            {(p.peerName.trim()[0] ?? "?").toUpperCase()}
                        </div>
                        <p className="mt-2 max-w-full truncate px-3">{p.peerName}</p>
                    </>
                )}
                {isVideo && p.localStream && !ended && (
                    <div className="absolute bottom-2 right-2 h-24 w-16 overflow-hidden rounded border border-white/70 bg-black shadow">
                        <video
                            ref={localRef}
                            data-testid="call-local-video"
                            autoPlay
                            playsInline
                            muted
                            className={cn("h-full w-full object-cover", p.facing === "user" && "-scale-x-100", p.camOff && "invisible")}
                        />
                        {p.camOff && (
                            <div className="absolute inset-0 flex items-center justify-center bg-slate-700">
                                <VideoOff className="h-5 w-5 text-white/70" aria-hidden="true" />
                            </div>
                        )}
                    </div>
                )}
                {p.controlError && <p role="alert" className="absolute left-2 right-2 top-2 rounded bg-black/70 px-2 py-1 text-xs text-white">{p.controlError}</p>}
            </div>
            {!ended && (
                <div className="flex flex-shrink-0 items-center justify-center gap-3 border-t border-slate-200 bg-white px-3 py-2">
                    <button
                        type="button"
                        aria-label={p.muted ? "取消靜音" : "靜音"}
                        onClick={p.onToggleMute}
                        className={cn("rounded-full p-2", p.muted ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200")}
                    >
                        {p.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                    </button>
                    {isVideo && (
                        <button
                            type="button"
                            aria-label={p.camOff ? "開啟鏡頭" : "關閉鏡頭"}
                            onClick={p.onToggleCamera}
                            className={cn("rounded-full p-2", p.camOff ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200")}
                        >
                            {p.camOff ? <VideoOff className="h-4 w-4" /> : <Video className="h-4 w-4" />}
                        </button>
                    )}
                    <button type="button" aria-label="離開會議" onClick={p.onHangUp} className="rounded-full bg-red-600 p-2 text-white hover:bg-red-500">
                        <PhoneOff className="h-4 w-4" />
                    </button>
                </div>
            )}
        </aside>
    )
}
