"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2, Settings, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { useForcedTitle } from "@/lib/use-forced-title"
import { useCall } from "@/components/call/CallProvider"
import { compressImageForDm } from "@/lib/dm-client-image"
import { DM_WINDOW, EPHEMERAL_TTL_MS, type DmMessageDto } from "@/lib/dm-messages"
import type { StickerRef } from "@/lib/dm-stickers"
import { formatCallDuration } from "@/lib/call-format"
import { MenuBar, SheetLogo, SheetTabs, SheetToolbar, type MenuDef } from "./sheet-chrome"
import StickerImage from "./StickerImage"
import StickerPanel from "./StickerPanel"
import { DM_MAX_CHARS, useDmChat } from "./useDmChat"

const FILE_TITLE = "工作紀錄"
const MIN_ROWS = 34
const REPLY_NOTE_CHARS = 24

// Plain grid icon, no brand colours or marks.
const NEUTRAL_FAVICON =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect x='3' y='2' width='26' height='28' rx='4' fill='#4f46e5'/><path d='M9 10h14M9 16h14M9 22h14M15 7v18' stroke='white' stroke-width='2' fill='none'/></svg>",
    )

type Pop = { kind: "image" | "sticker"; id: string; left: number; top: number }

function cellTime(iso: string): string {
    const d = new Date(iso)
    const hh = String(d.getHours()).padStart(2, "0")
    const mm = String(d.getMinutes()).padStart(2, "0")
    return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
}

function clip(text: string, n: number): string {
    const chars = Array.from(text.replace(/\s+/g, " ").trim())
    return chars.length > n ? `${chars.slice(0, n).join("")}...` : chars.join("")
}

/** What a quoted message looks like in a note or in the formula bar. */
function quoteSummary(r: { body: string; hasImage: boolean; isSticker?: boolean }): string {
    if (r.isSticker) return "[貼圖]"
    if (r.body) return clip(r.body, REPLY_NOTE_CHARS)
    return r.hasImage ? "[圖片]" : ""
}

/** Call records in plain meeting words (no call, phone or chat words on the sheet). */
function meetingRecord(call: { type: "audio" | "video"; result: string; durationSec: number }): string {
    const label = call.type === "video" ? "視訊會議" : "語音會議"
    switch (call.result) {
        case "completed":
            return `[${label}] ${formatCallDuration(call.durationSec)}`
        case "missed":
            return `[${label}] 未加入`
        case "rejected":
            return `[${label}] 已略過`
        case "cancelled":
            return `[${label}] 已取消`
        case "busy":
            return `[${label}] 忙碌中`
        default:
            return `[${label}]`
    }
}

/**
 * Desktop view of the real conversation while disguise is on: the whole thing is a spreadsheet. One row per
 * message (time | sender | content | note), a last empty row to type in, menus for everything else.
 * Locking unmounts this component, so nothing real stays in memory.
 */
export default function SheetChat({
    meId,
    peerName,
    onOpenDisguiseSettings,
    onServerLocked,
    onHoldBlur,
    isStickerAdmin,
    onOpenStickers,
}: {
    meId: string
    peerName: string
    onOpenDisguiseSettings: () => void
    onServerLocked: () => void
    onHoldBlur: () => void
    isStickerAdmin: boolean
    onOpenStickers: () => void
}) {
    const router = useRouter()
    const call = useCall()
    const callBusy = !call || call.phase !== "idle"

    const [draft, setDraft] = useState("")
    const [sel, setSel] = useState<string>("input")
    const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)
    const [pop, setPop] = useState<Pop | null>(null)
    const [zoom, setZoom] = useState<string | null>(null)
    const [burnOpen, setBurnOpen] = useState(false)
    const [stickerOpen, setStickerOpen] = useState(false)
    const [uploading, setUploading] = useState(false)

    const scrollRef = useRef<HTMLDivElement>(null)
    const inputRowRef = useRef<HTMLTableRowElement>(null)
    const cellInput = useRef<HTMLTextAreaElement>(null)
    const fileRef = useRef<HTMLInputElement>(null)
    const stickToBottom = useRef(true)

    const focusInput = useCallback(() => {
        setSel("input")
        requestAnimationFrame(() => cellInput.current?.focus({ preventScroll: true }))
    }, [])

    const handleSent = useCallback(() => {
        stickToBottom.current = true
        focusInput()
    }, [focusInput])

    const chat = useDmChat({ meId, disguiseEnabled: true, onServerLocked, onSent: handleSent })
    const { messages, loaded, replyTo, setReplyTo, ephemeral, toggleEphemeral, sending, error, setError, burning, dmNotify, toggleNotify, clockOffset } = chat

    // Neutral tab title and icon for as long as the real sheet is on screen.
    useForcedTitle(FILE_TITLE)
    useEffect(() => {
        const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'))
        const prevHrefs = links.map(l => l.href)
        for (const l of links) l.href = NEUTRAL_FAVICON
        return () => {
            links.forEach((l, i) => { l.href = prevHrefs[i] })
        }
    }, [])

    // The page itself must not scroll under the full-screen sheet.
    useEffect(() => {
        const html = document.documentElement
        const body = document.body
        const prev = { html: html.style.overflow, body: body.style.overflow }
        html.style.overflow = "hidden"
        body.style.overflow = "hidden"
        return () => {
            html.style.overflow = prev.html
            body.style.overflow = prev.body
        }
    }, [])

    useEffect(() => {
        cellInput.current?.focus({ preventScroll: true })
    }, [])

    // Newest row stays in view unless the reader scrolled up.
    useEffect(() => {
        if (stickToBottom.current) inputRowRef.current?.scrollIntoView({ block: "nearest" })
    }, [messages, loaded, replyTo])

    function onScroll() {
        const el = scrollRef.current
        if (!el) return
        stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    }

    async function send() {
        if (sending) return
        if (await chat.sendMessage(draft, null)) setDraft("")
    }

    async function onPickImage(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0]
        e.target.value = ""
        if (!file) return
        setError(null)
        setUploading(true)
        try {
            const compressed = await compressImageForDm(file)
            await chat.sendMessage("", compressed)
        } catch (err) {
            setError(err instanceof Error ? err.message : "無法處理圖片")
        } finally {
            setUploading(false)
        }
    }

    function chooseImage() {
        onHoldBlur()
        fileRef.current?.click()
    }

    async function pickSticker(s: StickerRef) {
        if (await chat.sendSticker(s)) setStickerOpen(false)
    }

    async function clearSheet() {
        if (await chat.burn()) {
            setBurnOpen(false)
            setSel("input")
            setMenu(null)
            setPop(null)
            focusInput()
        }
    }

    function startReply(m: DmMessageDto) {
        setReplyTo(m)
        setMenu(null)
        focusInput()
    }

    function copyText(m: DmMessageDto) {
        setMenu(null)
        const value = m.body || (m.hasImage ? "[圖片]" : m.kind === "sticker" ? "[貼圖]" : "")
        void navigator.clipboard?.writeText(value).catch(() => undefined)
    }

    function openPop(e: React.MouseEvent<HTMLElement>, kind: Pop["kind"], id: string) {
        e.stopPropagation()
        const r = e.currentTarget.getBoundingClientRect()
        const height = kind === "image" ? 250 : 190
        const top = r.bottom + 6 + height > window.innerHeight ? Math.max(8, r.top - height - 6) : r.bottom + 6
        setPop(p => (p && p.id === id && p.kind === kind ? null : { kind, id, left: Math.min(r.left, window.innerWidth - 300), top }))
    }

    const menus: MenuDef[] = useMemo(
        () => [
            {
                label: "檔案",
                items: [
                    { label: "偽裝設定", onClick: onOpenDisguiseSettings },
                    ...(isStickerAdmin ? [{ label: "貼圖管理", onClick: onOpenStickers }] : []),
                    "sep" as const,
                    { label: "關閉", onClick: () => router.push("/social") },
                ],
            },
            {
                label: "編輯",
                items: [{ label: "清除工作表", onClick: () => setBurnOpen(true) }],
            },
            { label: "檢視" },
            {
                label: "插入",
                items: [
                    { label: "圖片", onClick: chooseImage },
                    { label: "貼圖", onClick: () => setStickerOpen(true) },
                ],
            },
            { label: "格式" },
            {
                label: "資料",
                items: [
                    { label: "自動清除已讀列", checked: ephemeral, onClick: toggleEphemeral },
                    { label: "更新提醒", checked: dmNotify === true, disabled: dmNotify === null, onClick: () => void toggleNotify() },
                ],
            },
            {
                label: "工具",
                items: [
                    { label: "語音會議", disabled: callBusy, onClick: () => call?.startCall("audio") },
                    { label: "視訊會議", disabled: callBusy, onClick: () => call?.startCall("video") },
                ],
            },
            { label: "說明" },
        ],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [isStickerAdmin, ephemeral, dmNotify, callBusy, call, onOpenDisguiseSettings, onOpenStickers],
    )

    const composeRowNo = messages.length + 2
    const fillerRows = Math.max(0, MIN_ROWS - composeRowNo)
    const selIndex = sel === "input" ? -1 : messages.findIndex(m => m.id === sel)
    const selRowNo = selIndex >= 0 ? selIndex + 2 : composeRowNo
    const selMsg = selIndex >= 0 ? messages[selIndex] : null
    const barValue = selMsg ? selMsg.body || (selMsg.hasImage ? "[圖片]" : selMsg.kind === "sticker" ? "[貼圖]" : "") : draft

    const rowHead = (n: number, active: boolean) => (
        <th
            scope="row"
            className={cn(
                "sticky left-0 z-10 w-11 border-b border-r border-slate-300 px-0 text-center align-top font-normal leading-6",
                active ? "bg-indigo-100 text-indigo-800" : "bg-slate-100 text-slate-600",
            )}
        >
            {n}
        </th>
    )

    function onComposeKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
        if (e.nativeEvent.isComposing) return
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault()
            void send()
        } else if (e.key === "Escape" && replyTo) {
            e.preventDefault()
            setReplyTo(null)
        }
    }

    return (
        <div data-testid="sheet-chat" className="fixed inset-0 z-[55] flex flex-col bg-white text-[13px] text-slate-800" style={{ colorScheme: "light" }}>
            {/* Title and menus */}
            <div className="relative z-[59] flex flex-shrink-0 items-center gap-3 border-b border-slate-200 px-3 pb-1 pt-2">
                <SheetLogo />
                <div className="min-w-0 flex-1">
                    <input
                        aria-label="檔案名稱"
                        defaultValue={FILE_TITLE}
                        className="w-48 rounded border border-transparent bg-transparent px-1 text-[16px] leading-6 text-slate-900 hover:border-slate-300 focus:border-indigo-500 focus:outline-none"
                    />
                    <MenuBar menus={menus} />
                </div>
                <button
                    type="button"
                    aria-label="設定"
                    title="設定"
                    data-testid="sheet-settings"
                    onClick={onOpenDisguiseSettings}
                    className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
                >
                    <Settings className="h-5 w-5" />
                </button>
            </div>

            <SheetToolbar />

            {/* Formula bar */}
            <div className="flex flex-shrink-0 items-center border-b border-slate-200 bg-white">
                <div className="flex h-7 w-24 items-center justify-center border-r border-slate-200 text-slate-600" data-testid="name-box">
                    C{selRowNo}
                </div>
                <span className="px-3 font-serif italic text-slate-400" aria-hidden="true">fx</span>
                {replyTo && (
                    <span
                        data-testid="reply-tag"
                        className="mr-2 inline-flex max-w-[40%] flex-shrink-0 items-center gap-1 rounded bg-indigo-50 px-2 py-0.5 text-xs text-indigo-800"
                    >
                        <span className="truncate">回覆：{quoteSummary({ body: replyTo.body, hasImage: replyTo.hasImage, isSticker: replyTo.kind === "sticker" })}</span>
                        <button type="button" aria-label="取消回覆" onClick={() => setReplyTo(null)} className="rounded p-0.5 hover:bg-indigo-100">
                            <X className="h-3 w-3" />
                        </button>
                    </span>
                )}
                <textarea
                    aria-label="公式列"
                    data-testid="formula-bar"
                    rows={1}
                    value={barValue}
                    readOnly={!!selMsg}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={selMsg ? undefined : onComposeKeyDown}
                    onFocus={() => { if (selMsg) focusInput() }}
                    maxLength={DM_MAX_CHARS}
                    autoComplete="off"
                    spellCheck={false}
                    className="h-7 min-w-0 flex-1 resize-none overflow-hidden whitespace-nowrap bg-transparent px-1 leading-7 text-slate-900 focus:outline-none"
                />
            </div>

            {/* Grid */}
            <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-auto bg-white" data-testid="sheet-scroll">
                <table className="w-full min-w-[900px] table-fixed border-separate border-spacing-0">
                    <colgroup>
                        <col style={{ width: 44 }} />
                        <col style={{ width: 112 }} />
                        <col style={{ width: 96 }} />
                        <col />
                        <col style={{ width: 260 }} />
                    </colgroup>
                    <thead>
                        <tr>
                            <th className="sticky left-0 top-0 z-30 h-6 border-b border-r border-slate-300 bg-slate-100" />
                            {["A", "B", "C", "D"].map((l, i) => (
                                <th
                                    key={l}
                                    className={cn(
                                        "sticky top-0 z-20 h-6 border-b border-r border-slate-300 bg-slate-100 font-normal text-slate-600",
                                        selMsg === null && i === 2 && "bg-indigo-100 text-indigo-800",
                                    )}
                                >
                                    {l}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        <tr>
                            {rowHead(1, false)}
                            {["時間", "傳送者", "內容", "備註"].map(h => (
                                <td key={h} className="border-b border-r border-slate-200 bg-slate-50 px-2 font-semibold leading-6">
                                    {h}
                                </td>
                            ))}
                        </tr>
                        {!loaded && (
                            <tr>
                                {rowHead(2, false)}
                                <td colSpan={4} className="border-b border-r border-slate-200 px-2 leading-6 text-slate-400">
                                    <Loader2 className="inline h-3.5 w-3.5 animate-spin" />
                                </td>
                            </tr>
                        )}
                        {messages.length >= DM_WINDOW && (
                            <tr>
                                {rowHead(2, false)}
                                <td colSpan={4} className="border-b border-r border-slate-200 px-2 leading-6 text-slate-400">
                                    僅顯示最近 {DM_WINDOW} 列
                                </td>
                            </tr>
                        )}
                        {messages.map((m, i) => {
                            const rowNo = i + 2
                            const active = sel === m.id
                            const remaining =
                                m.ephemeral && m.readAt
                                    ? Math.max(0, Math.ceil((new Date(m.readAt).getTime() + EPHEMERAL_TTL_MS - (Date.now() + clockOffset.current)) / 1000))
                                    : null
                            const lastMine = [...messages].reverse().find(x => x.mine && x.kind !== "call")?.id === m.id
                            const notes: string[] = []
                            if (m.replyTo === "gone") notes.push("回覆：(已不存在)")
                            else if (m.replyTo) notes.push(`回覆：${quoteSummary(m.replyTo)}`)
                            if (m.ephemeral) notes.push(remaining !== null ? `自動清除 ${remaining}s` : "自動清除")
                            if (m.mine && lastMine && m.readAt) notes.push("已讀")
                            const isCall = m.kind === "call" && m.call
                            return (
                                <tr
                                    key={m.id}
                                    id={`dm-${m.id}`}
                                    data-testid="sheet-row"
                                    data-mine={m.mine ? "1" : "0"}
                                    onMouseDown={() => { setSel(m.id); setPop(null) }}
                                    onContextMenu={e => {
                                        e.preventDefault()
                                        setSel(m.id)
                                        setPop(null)
                                        if (!isCall) setMenu({ x: e.clientX, y: e.clientY, id: m.id })
                                    }}
                                    className={active ? "bg-indigo-50" : undefined}
                                >
                                    {rowHead(rowNo, active)}
                                    <td className="border-b border-r border-slate-200 px-2 align-top leading-6 tabular-nums">{cellTime(m.createdAt)}</td>
                                    <td className="truncate border-b border-r border-slate-200 px-2 align-top leading-6">{m.mine ? "我" : peerName}</td>
                                    <td className="border-b border-r border-slate-200 px-2 align-top leading-6" data-testid="cell-content">
                                        {isCall && m.call ? (
                                            <span>{meetingRecord(m.call)}</span>
                                        ) : (
                                            <>
                                                {m.body && <span className="whitespace-pre-wrap break-words">{m.body}</span>}
                                                {m.body && (m.hasImage || m.kind === "sticker") && <br />}
                                                {m.hasImage && (
                                                    <button
                                                        type="button"
                                                        data-testid="cell-image"
                                                        onClick={e => openPop(e, "image", m.id)}
                                                        className="text-indigo-700 underline decoration-dotted underline-offset-2"
                                                    >
                                                        [圖片]
                                                    </button>
                                                )}
                                                {m.kind === "sticker" &&
                                                    (m.sticker ? (
                                                        <button
                                                            type="button"
                                                            data-testid="cell-sticker"
                                                            onClick={e => openPop(e, "sticker", m.id)}
                                                            onMouseEnter={e => {
                                                                if (!pop || pop.id !== m.id) openPop(e, "sticker", m.id)
                                                            }}
                                                            className="text-indigo-700 underline decoration-dotted underline-offset-2"
                                                        >
                                                            [貼圖]
                                                        </button>
                                                    ) : (
                                                        <span className="text-slate-500">[貼圖已移除]</span>
                                                    ))}
                                            </>
                                        )}
                                    </td>
                                    <td className="border-b border-r border-slate-200 px-2 align-top text-xs leading-6 text-slate-500" data-testid="cell-note">
                                        {notes.join("；")}
                                    </td>
                                </tr>
                            )
                        })}
                        {/* The row to type in */}
                        <tr ref={inputRowRef} data-testid="compose-row" className={sel === "input" ? "bg-indigo-50/40" : undefined}>
                            {rowHead(composeRowNo, sel === "input")}
                            <td className="border-b border-r border-slate-200" />
                            <td className="border-b border-r border-slate-200" />
                            <td
                                onMouseDown={() => setSel("input")}
                                className={cn(
                                    "relative border-b border-r border-slate-200 p-0",
                                    sel === "input" && "outline outline-2 -outline-offset-1 outline-indigo-600",
                                )}
                            >
                                <textarea
                                    ref={cellInput}
                                    data-testid="cell-input"
                                    aria-label={`儲存格 C${composeRowNo}`}
                                    rows={1}
                                    value={draft}
                                    maxLength={DM_MAX_CHARS}
                                    onChange={e => setDraft(e.target.value)}
                                    onKeyDown={onComposeKeyDown}
                                    onFocus={() => setSel("input")}
                                    autoComplete="off"
                                    spellCheck={false}
                                    style={{ height: `${Math.max(1, draft.split("\n").length) * 24}px` }}
                                    className="block w-full resize-none overflow-hidden bg-transparent px-2 leading-6 text-slate-900 focus:outline-none"
                                />
                            </td>
                            <td className="border-b border-r border-slate-200 px-2 text-xs leading-6 text-slate-400">
                                {sending || uploading ? <Loader2 className="inline h-3.5 w-3.5 animate-spin" /> : ""}
                            </td>
                        </tr>
                        {Array.from({ length: fillerRows }).map((_, i) => (
                            <tr key={i} aria-hidden="true">
                                {rowHead(composeRowNo + 1 + i, false)}
                                {[0, 1, 2, 3].map(c => (
                                    <td key={c} className="h-6 border-b border-r border-slate-200" />
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            <SheetTabs
                tabs={["工作表1", "封存"]}
                extra={
                    error ? (
                        <span role="alert" className="ml-3 text-xs text-red-600">
                            {error}
                        </span>
                    ) : undefined
                }
            />

            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onPickImage} />

            {/* Right-click menu */}
            {menu &&
                (() => {
                    const m = messages.find(x => x.id === menu.id)
                    if (!m) return null
                    return (
                        <>
                            <div className="fixed inset-0 z-[60]" onMouseDown={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null) }} aria-hidden="true" />
                            <div
                                role="menu"
                                data-testid="row-menu"
                                style={{ left: Math.min(menu.x, window.innerWidth - 180), top: Math.min(menu.y, window.innerHeight - 100) }}
                                className="fixed z-[61] w-40 rounded-md border border-slate-300 bg-white py-1 shadow-lg"
                            >
                                <button type="button" role="menuitem" onClick={() => startReply(m)} className="block w-full px-3 py-1.5 text-left hover:bg-slate-100">
                                    回覆
                                </button>
                                <button type="button" role="menuitem" onClick={() => copyText(m)} className="block w-full px-3 py-1.5 text-left hover:bg-slate-100">
                                    複製
                                </button>
                            </div>
                        </>
                    )
                })()}

            {/* Cell comment style popover: image thumbnail or sticker */}
            {pop && (
                <>
                    <div className="fixed inset-0 z-[60]" onMouseDown={() => setPop(null)} aria-hidden="true" />
                    <div
                        data-testid="cell-comment"
                        style={{ left: pop.left, top: pop.top }}
                        className="fixed z-[61] rounded border border-slate-400 bg-white p-2 shadow-lg"
                    >
                        {pop.kind === "image" ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                                data-testid="comment-image"
                                src={`/api/messages/${pop.id}/image`}
                                alt="註解圖片"
                                onClick={() => { setZoom(`/api/messages/${pop.id}/image`); setPop(null) }}
                                className="max-h-56 max-w-64 cursor-zoom-in object-contain"
                            />
                        ) : (
                            (() => {
                                const s = messages.find(x => x.id === pop.id)?.sticker
                                return s ? <StickerImage sticker={s} edge={150} /> : null
                            })()
                        )}
                    </div>
                </>
            )}

            {/* Enlarged image */}
            {zoom && (
                <div
                    role="dialog"
                    aria-label="預覽"
                    data-testid="image-zoom"
                    onClick={() => setZoom(null)}
                    className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-900/60 p-8"
                >
                    <div className="relative max-h-full max-w-full rounded border border-slate-300 bg-white p-2 shadow-2xl" onClick={e => e.stopPropagation()}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={zoom} alt="預覽圖片" className="max-h-[80vh] max-w-[80vw] object-contain" />
                        <button type="button" aria-label="關閉" onClick={() => setZoom(null)} className="absolute -right-3 -top-3 rounded-full border border-slate-300 bg-white p-1 text-slate-700 shadow">
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            )}

            {/* Insert > Sticker */}
            {stickerOpen && (
                <div className="fixed inset-0 z-[62] flex items-center justify-center bg-slate-900/30" onMouseDown={() => setStickerOpen(false)}>
                    <div
                        role="dialog"
                        aria-label="插入貼圖"
                        data-testid="sticker-dialog"
                        onMouseDown={e => e.stopPropagation()}
                        className="flex w-[520px] max-w-[90vw] flex-col overflow-hidden rounded-md border border-slate-300 bg-white shadow-2xl"
                    >
                        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
                            <span className="font-medium">插入貼圖</span>
                            <button type="button" aria-label="關閉" onClick={() => setStickerOpen(false)} className="rounded p-1 text-slate-600 hover:bg-slate-200">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <StickerPanel sheet heightPx={288} disabled={sending} onPick={s => void pickSticker(s)} onServerLocked={onServerLocked} />
                    </div>
                </div>
            )}

            {/* Edit > Clear sheet */}
            {burnOpen && (
                <div className="fixed inset-0 z-[62] flex items-center justify-center bg-slate-900/30" onMouseDown={() => { if (!burning) setBurnOpen(false) }}>
                    <div role="alertdialog" aria-label="清除工作表" onMouseDown={e => e.stopPropagation()} className="w-96 rounded-md border border-slate-300 bg-white p-4 shadow-2xl">
                        <p className="font-medium">確定清除此工作表的所有內容？</p>
                        <p className="mt-1 text-xs text-slate-500">清除後這個工作表會回到空白，此動作無法復原。</p>
                        <div className="mt-4 flex justify-end gap-2">
                            <button type="button" disabled={burning} onClick={() => setBurnOpen(false)} className="rounded px-3 py-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-50">
                                取消
                            </button>
                            <button type="button" disabled={burning} onClick={() => void clearSheet()} className="inline-flex items-center gap-1 rounded bg-indigo-600 px-3 py-1.5 text-white hover:bg-indigo-500 disabled:opacity-50">
                                {burning && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                清除
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
