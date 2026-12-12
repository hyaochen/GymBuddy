"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { ArrowLeft, Ellipsis, Flame, ImagePlus, Phone, SendHorizontal, Smile, Video } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import StickerPanel from "./StickerPanel"

const MAX_CHARS = 2000
const TEXTAREA_MAX_PX = 138
const KEYBOARD_GAP_PX = 120
const FAKE_PANEL_PX = 320

interface FakeBubble {
    id: number
    text: string
    at: Date
}

function formatTime(d: Date): string {
    return d.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
}

/**
 * Phone disguise: looks like a conversation nobody has written in yet. Sent text is only shown locally,
 * never stored; every text goes to the probe (via onSubmitText) and a match unlocks the real chat.
 */
export default function DisguisePhone({
    peerName,
    onSubmitText,
}: {
    peerName: string
    onSubmitText: (text: string) => Promise<boolean>
}) {
    const [bubbles, setBubbles] = useState<FakeBubble[]>([])
    const [text, setText] = useState("")
    const [ephemeral, setEphemeral] = useState(false)
    const [notice, setNotice] = useState<string | null>(null)
    const [keyboardOpen, setKeyboardOpen] = useState(false)
    // The sticker button is part of the look; its panel is a fixed empty frame and nothing is ever fetched or sent.
    const [fakePanel, setFakePanel] = useState(false)
    const rootRef = useRef<HTMLDivElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const textareaRef = useRef<HTMLTextAreaElement>(null)
    const nextId = useRef(1)
    const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

    // Same full-screen sizing as the real chat so nothing shifts when it is unlocked.
    useEffect(() => {
        const vv = window.visualViewport
        const root = rootRef.current
        const html = document.documentElement
        const body = document.body
        const prev = { html: html.style.overflow, body: body.style.overflow }
        const mq = window.matchMedia("(min-width: 768px)")
        const lockScroll = () => {
            const desktop = mq.matches
            html.style.overflow = desktop ? prev.html : "hidden"
            body.style.overflow = desktop ? prev.body : "hidden"
        }
        lockScroll()
        mq.addEventListener("change", lockScroll)
        const apply = () => {
            if (!root) return
            if (vv) {
                root.style.setProperty("--dm-h", `${Math.round(vv.height)}px`)
                root.style.setProperty("--dm-top", `${Math.round(vv.offsetTop)}px`)
                setKeyboardOpen(window.innerHeight - vv.height > KEYBOARD_GAP_PX)
            }
            if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0)
        }
        apply()
        vv?.addEventListener("resize", apply)
        vv?.addEventListener("scroll", apply)
        window.addEventListener("resize", apply)
        return () => {
            mq.removeEventListener("change", lockScroll)
            vv?.removeEventListener("resize", apply)
            vv?.removeEventListener("scroll", apply)
            window.removeEventListener("resize", apply)
            html.style.overflow = prev.html
            body.style.overflow = prev.body
        }
    }, [])

    useEffect(() => {
        const el = textareaRef.current
        if (!el) return
        el.style.height = "auto"
        el.style.height = `${Math.min(el.scrollHeight + 2, TEXTAREA_MAX_PX)}px`
        el.style.overflowY = el.scrollHeight + 2 > TEXTAREA_MAX_PX ? "auto" : "hidden"
    }, [text])

    useEffect(() => {
        const el = listRef.current
        if (el) el.scrollTop = el.scrollHeight
    }, [bubbles])

    useEffect(() => {
        return () => {
            if (noticeTimer.current) clearTimeout(noticeTimer.current)
        }
    }, [])

    function fakeNotice() {
        setNotice("目前無法使用此功能")
        if (noticeTimer.current) clearTimeout(noticeTimer.current)
        noticeTimer.current = setTimeout(() => setNotice(null), 1800)
    }

    async function send() {
        const body = text.trim()
        if (!body) return
        textareaRef.current?.focus()
        setText("")
        const hit = await onSubmitText(body)
        if (hit) return // the phrase matched: nothing is shown, the real chat takes over
        setBubbles(b => [...b, { id: nextId.current++, text: body, at: new Date() }])
    }

    return (
        <div
            ref={rootRef}
            className="fixed inset-x-0 z-[45] top-[var(--dm-top,0px)] h-[var(--dm-h,100dvh)] flex flex-col overflow-hidden bg-background"
        >
            <div className="flex flex-shrink-0 items-center gap-2 px-3 py-2 border-b border-border bg-background">
                <Link href="/social" aria-label="返回社交" className="p-2 -ml-1 rounded-lg text-muted-foreground hover:text-foreground">
                    <ArrowLeft className="h-5 w-5" />
                </Link>
                <h1 className="flex-1 min-w-0 truncate font-semibold">{peerName}</h1>
                <button type="button" aria-label="語音通話" title="語音通話" onClick={fakeNotice} className="p-2 rounded-lg text-foreground hover:bg-muted">
                    <Phone className="h-5 w-5" />
                </button>
                <button type="button" aria-label="視訊通話" title="視訊通話" onClick={fakeNotice} className="p-2 rounded-lg text-foreground hover:bg-muted">
                    <Video className="h-5 w-5" />
                </button>
                <button type="button" aria-label="更多" onClick={fakeNotice} className="p-2 rounded-lg text-muted-foreground hover:bg-muted">
                    <Ellipsis className="h-5 w-5" />
                </button>
            </div>

            <div ref={listRef} className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain px-3 py-3 space-y-2">
                {bubbles.length === 0 && (
                    <p className="text-center text-sm text-muted-foreground py-10">還沒有對話，打聲招呼吧</p>
                )}
                {bubbles.map(b => (
                    <div key={b.id} className="flex flex-col items-end">
                        <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">
                            <p className="whitespace-pre-wrap break-words">{b.text}</p>
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">{formatTime(b.at)}</div>
                    </div>
                ))}
                {notice && (
                    <div className="pointer-events-none sticky bottom-2 flex justify-center">
                        <span className="rounded-full bg-foreground/85 px-3 py-1 text-xs text-background">{notice}</span>
                    </div>
                )}
            </div>

            <div
                className={cn(
                    "flex-shrink-0 border-t border-border bg-background px-3 pt-2 space-y-2",
                    keyboardOpen || fakePanel ? "pb-2" : "pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]"
                )}
            >
                <div className="flex items-end gap-2">
                    <button
                        type="button"
                        aria-label="選擇圖片"
                        onClick={fakeNotice}
                        className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
                    >
                        <ImagePlus className="h-5 w-5" />
                    </button>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={ephemeral}
                        aria-label="閱後即焚"
                        onClick={() => setEphemeral(v => !v)}
                        className={cn(
                            "p-2 rounded-lg transition-colors",
                            ephemeral ? "bg-destructive/15 text-destructive" : "text-muted-foreground hover:text-foreground hover:bg-muted"
                        )}
                    >
                        <Flame className="h-5 w-5" />
                    </button>
                    <button
                        type="button"
                        aria-label="貼圖"
                        aria-expanded={fakePanel}
                        data-testid="sticker-toggle"
                        onClick={() => {
                            if (fakePanel) {
                                setFakePanel(false)
                                textareaRef.current?.focus()
                            } else {
                                textareaRef.current?.blur()
                                setFakePanel(true)
                            }
                        }}
                        className={cn(
                            "p-2 rounded-lg transition-colors",
                            fakePanel ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-muted"
                        )}
                    >
                        <Smile className="h-5 w-5" />
                    </button>
                    <textarea
                        ref={textareaRef}
                        data-testid="disguise-input"
                        value={text}
                        onChange={e => setText(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault()
                                void send()
                            }
                        }}
                        onFocus={() => setFakePanel(false)}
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
                        disabled={!text.trim()}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => void send()}
                    >
                        <SendHorizontal className="h-4 w-4" />
                    </Button>
                </div>
                {ephemeral && (
                    <p className="text-[11px] text-destructive">閱後即焚已開啟：對方讀取後 30 秒雙方都會消失</p>
                )}
            </div>
            {fakePanel && <StickerPanel fake heightPx={FAKE_PANEL_PX} />}
        </div>
    )
}
