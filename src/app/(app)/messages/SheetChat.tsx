"use client"

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react"
import { useRouter } from "next/navigation"
import { Loader2, Settings, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { NEUTRAL_FILE_TITLE, useNeutralTab } from "@/lib/use-neutral-tab"
import { useCall } from "@/components/call/CallProvider"
import { compressImageForDm } from "@/lib/dm-client-image"
import type { DmMessageDto } from "@/lib/dm-messages"
import { plainBody } from "@/lib/dm-stickers"
import { PASTE_MULTI_NOTICE, getPasteImages } from "@/lib/dm-paste"
import { CHAT_COLS_KEY, defaultChatWidths, loadColWidths, saveColWidths } from "@/lib/sheet-cols"
import { joinNotes, quoteSummary, rowNotes } from "@/lib/sheet-notes"
import type { StickerRef } from "@/lib/dm-stickers"
import { formatCallDuration } from "@/lib/call-format"
import { MenuBar, SheetLogo, SheetTabs, SheetToolbar, type MenuDef } from "./sheet-chrome"
import { ColResizeHandle } from "./sheet-resize"
import StickerImage from "./StickerImage"
import StickerPanel from "./StickerPanel"
import StickerComposer, { type ComposerHandle } from "./StickerComposer"
import StickerSuggestions from "./StickerSuggestions"
import { RichText } from "./InlineSticker"
import { useStickerLibrary } from "./useStickerLibrary"
import { useStickerCompose } from "./useStickerCompose"
import { DM_MAX_CHARS, type DmChat } from "./useDmChat"
import { useHistoryScroll } from "./useHistoryScroll"

const FILE_TITLE = NEUTRAL_FILE_TITLE
const MIN_ROWS = 34

const COL_LABELS = ["A", "B", "C", "D"] as const

const HELP_ITEMS: [string, string][] = [
    ["送出", "在最後一列的 C 格輸入文字，按 Enter 送出；Shift+Enter 換行。也可以在上方公式列輸入。"],
    ["回覆", "在某一列按右鍵選「回覆」，或在該列連按兩下，或先點選該列再從「編輯」選「回覆所選列」。回覆中公式列左側會顯示引用內容，按 Esc 或按旁邊的 x 取消。"],
    ["插入圖片與貼圖", "從「插入」選單選「圖片」或「貼圖」。格子是空的時候選貼圖會整列送出；格子裡已有文字時，貼圖會插在游標位置，可以連續插入，之後按 Enter 一起送出。打字時如果有相關的貼圖，格子下方會出現建議，點一下即可。內容格裡的 [圖片]、[貼圖] 可以點開預覽。"],
    ["備註欄", "D 欄會標示自己送出的每一列是「未讀」還是「已讀」，以及回覆對象與自動清除倒數。"],
    ["清除工作表", "「編輯」選單 > 「清除工作表」，只會清空自己這一側的內容，無法復原。"],
    ["自動清除", "「資料」選單 > 「自動清除已讀列」。開啟後新送出的列在對方看過約 30 秒後自動清除。"],
    ["通話", "「工具」選單 > 「語音會議」或「視訊會議」。"],
    ["欄寬", "拖曳欄標頭之間的分隔線可以調整欄寬，下次開啟會沿用。"],
    ["切換視窗", "切到其他視窗或分頁、或閒置約 3 分鐘，畫面會自動換成另一份一般工作表。"],
    ["回到工作表", "在任一格輸入你的關鍵字並按 Enter。"],
]

type Pop = { kind: "image" | "sticker"; id: string; left: number; top: number }

function cellTime(iso: string): string {
    const d = new Date(iso)
    const hh = String(d.getHours()).padStart(2, "0")
    const mm = String(d.getMinutes()).padStart(2, "0")
    return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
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
    chat,
    sentRef,
    onSwitchToChat,
}: {
    meId: string
    peerName: string
    onOpenDisguiseSettings: () => void
    onServerLocked: () => void
    onHoldBlur: () => void
    isStickerAdmin: boolean
    onOpenStickers: () => void
    /** The one shared conversation state (owned by the parent so switching views keeps it). */
    chat: DmChat
    sentRef: MutableRefObject<(() => void) | null>
    onSwitchToChat: () => void
}) {
    const router = useRouter()
    const call = useCall()
    const callBusy = !call || call.phase !== "idle"

    const [sel, setSel] = useState<string>("input")
    const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)
    const [pop, setPop] = useState<Pop | null>(null)
    const [zoom, setZoom] = useState<string | null>(null)
    const [burnOpen, setBurnOpen] = useState(false)
    const [stickerOpen, setStickerOpen] = useState(false)
    const [uploading, setUploading] = useState(false)
    const [helpOpen, setHelpOpen] = useState(false)
    const [paste, setPaste] = useState<{ file: File; url: string } | null>(null)
    const [widths, setWidths] = useState<number[]>(() =>
        typeof window === "undefined" ? [110, 100, 480, 300] : (loadColWidths(CHAT_COLS_KEY, 4) ?? defaultChatWidths(window.innerWidth)),
    )
    const widthsRef = useRef(widths)
    widthsRef.current = widths

    const scrollRef = useRef<HTMLDivElement>(null)
    const inputRowRef = useRef<HTMLTableRowElement>(null)
    const cellRef = useRef<ComposerHandle>(null)
    const barRef = useRef<ComposerHandle>(null)
    const [barActive, setBarActive] = useState(false)
    const cellTdRef = useRef<HTMLTableCellElement>(null)
    const barWrapRef = useRef<HTMLDivElement>(null)
    const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null)
    const fileRef = useRef<HTMLInputElement>(null)
    const stickToBottom = useRef(true)

    const focusInput = useCallback(() => {
        setSel("input")
        requestAnimationFrame(() => cellRef.current?.focus())
        // A re-render (new row arriving, selection change) can land between the click and the focus: try once more.
        setTimeout(() => {
            if (cellRef.current && !cellRef.current.isFocused()) cellRef.current.focus()
        }, 120)
    }, [])

    const handleSent = useCallback(() => {
        stickToBottom.current = true
        focusInput()
    }, [focusInput])

    useEffect(() => {
        sentRef.current = handleSent
        return () => {
            if (sentRef.current === handleSent) sentRef.current = null
        }
    }, [sentRef, handleSent])
    const getPinned = useCallback(() => stickToBottom.current, [])
    const setPinned = useCallback((v: boolean) => {
        stickToBottom.current = v
    }, [])
    const history = useHistoryScroll({ chat, scrollRef, getPinned, setPinned })
    const { messages, loaded, replyTo, setReplyTo, ephemeral, toggleEphemeral, sending, error, setError, burning, dmNotify, toggleNotify, clockOffset } = chat
    const stickerLib = useStickerLibrary(chat.usageVersion, onServerLocked)
    const insertInline = useCallback((s: StickerRef) => (barActive ? barRef : cellRef).current?.insertSticker(s), [barActive])
    const { text: draft, setText: setDraft, setComposing, matches, dismissSuggestions, pickSticker } = useStickerCompose({
        library: stickerLib.library,
        sendSticker: chat.sendSticker,
        setError,
        composerRef: cellRef,
        insert: insertInline,
    })

    // Neutral tab title and icon for as long as the real sheet is on screen.
    useNeutralTab()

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
        cellRef.current?.focus()
    }, [])

    // Newest row stays in view unless the reader scrolled up.
    useEffect(() => {
        if (stickToBottom.current) inputRowRef.current?.scrollIntoView({ block: "nearest" })
    }, [messages, loaded, replyTo])

    function onScroll() {
        const el = scrollRef.current
        if (!el) return
        stickToBottom.current = !chat.detached && el.scrollHeight - el.scrollTop - el.clientHeight < 120
        history.onScroll()
    }

    async function send() {
        if (sending) return
        if (await chat.sendMessage(draft, null)) setDraft("")
    }

    function onPasteImage(e: React.ClipboardEvent) {
        const imgs = getPasteImages(e.clipboardData)
        if (imgs.length === 0) return
        e.preventDefault()
        setError(imgs.length > 1 ? PASTE_MULTI_NOTICE : null)
        setPaste({ file: imgs[0], url: URL.createObjectURL(imgs[0]) })
    }

    function closePaste() {
        setPaste(p => {
            if (p) URL.revokeObjectURL(p.url)
            return null
        })
    }

    async function insertPasted() {
        const file = paste?.file
        closePaste()
        if (file) await sendImageFile(file)
        focusInput()
    }

    async function onPickImage(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0]
        e.target.value = ""
        if (!file) return
        await sendImageFile(file)
    }

    async function sendImageFile(file: File) {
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
        if (m.kind === "call") return
        setReplyTo(m)
        setMenu(null)
        setPop(null)
        stickToBottom.current = true
        focusInput()
    }

    // Esc cancels a reply from anywhere, unless a dialog is open (it handles Esc itself).
    useEffect(() => {
        if (!replyTo) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape" && !zoom && !stickerOpen && !burnOpen && !helpOpen && !paste && matches.length === 0) setReplyTo(null)
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [replyTo, zoom, stickerOpen, burnOpen, helpOpen, paste, matches.length, setReplyTo])

    useEffect(() => {
        if (!stickerOpen) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                setStickerOpen(false)
                focusInput()
            }
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [stickerOpen, focusInput])

    useEffect(() => {
        if (!paste) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") closePaste()
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [paste])

    function copyText(m: DmMessageDto) {
        setMenu(null)
        const value = m.body ? plainBody(m.body) : m.hasImage ? "[圖片]" : m.kind === "sticker" ? "[貼圖]" : ""
        void navigator.clipboard?.writeText(value).catch(() => undefined)
    }

    function openPop(e: React.MouseEvent<HTMLElement>, kind: Pop["kind"], id: string) {
        e.stopPropagation()
        const r = e.currentTarget.getBoundingClientRect()
        const height = kind === "image" ? 250 : 190
        const top = r.bottom + 6 + height > window.innerHeight ? Math.max(8, r.top - height - 6) : r.bottom + 6
        setPop(p => (p && p.id === id && p.kind === kind ? null : { kind, id, left: Math.min(r.left, window.innerWidth - 300), top }))
    }

    const composeRowNo = messages.length + 2
    const fillerRows = Math.max(0, MIN_ROWS - composeRowNo)
    const selIndex = sel === "input" ? -1 : messages.findIndex(m => m.id === sel)
    const selRowNo = selIndex >= 0 ? selIndex + 2 : composeRowNo
    const selMsg = selIndex >= 0 ? messages[selIndex] : null
    const replyable = selMsg && selMsg.kind !== "call" ? selMsg : null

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
                items: [
                    { label: "回覆所選列", disabled: !replyable, onClick: () => { if (replyable) startReply(replyable) } },
                    "sep" as const,
                    { label: "清除工作表", onClick: () => setBurnOpen(true) },
                ],
            },
            { label: "檢視", items: [{ label: "對話框檢視", onClick: onSwitchToChat }] },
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
            { label: "說明", items: [{ label: "使用說明", onClick: () => setHelpOpen(true) }] },
        ],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [isStickerAdmin, ephemeral, dmNotify, callBusy, call, onOpenDisguiseSettings, onOpenStickers, onSwitchToChat, replyable],
    )

    const barSelBody = selMsg ? selMsg.body || (selMsg.hasImage ? "[圖片]" : selMsg.kind === "sticker" ? "[貼圖]" : "") : ""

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

    // Esc closes the typing suggestions first, then cancels a reply.
    function onComposeEscape(): boolean {
        if (matches.length > 0) {
            dismissSuggestions()
            return true
        }
        if (replyTo) {
            setReplyTo(null)
            return true
        }
        return false
    }

    // Where the suggestion list hangs: under whichever of the cell or the formula bar is being typed in.
    useLayoutEffect(() => {
        if (matches.length === 0) {
            setAnchor(null)
            return
        }
        const host = barActive ? barWrapRef.current : cellTdRef.current
        if (!host) return
        const r = host.getBoundingClientRect()
        const below = r.bottom + 2
        const top = below + 64 > window.innerHeight ? Math.max(4, r.top - 64) : below
        setAnchor({ left: Math.max(4, Math.min(r.left, window.innerWidth - 8 * 48 - 24)), top })
    }, [matches.length, barActive, draft, messages.length])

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
                {selMsg ? (
                    <div
                        data-testid="formula-bar"
                        aria-label="公式列"
                        onMouseDown={e => { e.preventDefault(); focusInput() }}
                        className="h-7 min-w-0 flex-1 overflow-hidden whitespace-nowrap px-1 leading-7 text-slate-900"
                    >
                        <RichText body={barSelBody} stickers={selMsg.inlineStickers} />
                    </div>
                ) : (
                    <div ref={barWrapRef} className="flex min-w-0 flex-1">
                        <StickerComposer
                            ref={barRef}
                            value={draft}
                            onChange={setDraft}
                            onEnter={() => void send()}
                            onEscape={onComposeEscape}
                            onPaste={onPasteImage}
                            onFocus={() => setBarActive(true)}
                            onComposingChange={setComposing}
                            maxChars={DM_MAX_CHARS}
                            ariaLabel="公式列"
                            testId="formula-bar"
                            singleLine
                            enterKeyHint="enter"
                            className="h-7 px-1 leading-7 text-slate-900"
                        />
                    </div>
                )}
            </div>

            {/* Grid */}
            <div className="relative min-h-0 flex-1">
            <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-auto bg-white" data-testid="sheet-scroll">
                <table
                    className="w-full table-fixed border-separate border-spacing-0"
                    style={{ minWidth: 44 + widths.reduce((a, b) => a + b, 0) + 64 }}
                >
                    <colgroup>
                        <col style={{ width: 44 }} />
                        {widths.map((w, i) => (
                            <col key={i} style={{ width: w }} />
                        ))}
                        <col />
                    </colgroup>
                    <thead>
                        <tr>
                            <th className="sticky left-0 top-0 z-30 h-6 border-b border-r border-slate-300 bg-slate-100" />
                            {COL_LABELS.map((l, i) => (
                                <th
                                    key={l}
                                    className={cn(
                                        "sticky top-0 z-20 h-6 border-b border-r border-slate-300 bg-slate-100 font-normal text-slate-600",
                                        selMsg === null && i === 2 && "bg-indigo-100 text-indigo-800",
                                    )}
                                >
                                    {l}
                                    <ColResizeHandle
                                        width={widths[i]}
                                        label={l}
                                        onResize={w => setWidths(ws => ws.map((x, j) => (j === i ? w : x)))}
                                        onEnd={() => saveColWidths(CHAT_COLS_KEY, widthsRef.current)}
                                    />
                                </th>
                            ))}
                            <th className="sticky top-0 z-20 h-6 border-b border-r border-slate-300 bg-slate-100 font-normal text-slate-600">E</th>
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
                            <td className="border-b border-r border-slate-200 bg-slate-50" />
                        </tr>
                        {!loaded && (
                            <tr>
                                {rowHead(2, false)}
                                <td colSpan={5} className="border-b border-r border-slate-200 px-2 leading-6 text-slate-400">
                                    <Loader2 className="inline h-3.5 w-3.5 animate-spin" />
                                </td>
                            </tr>
                        )}
                        {(chat.loadingOlder || (chat.atStart && !chat.hasOlder && messages.length > 0)) && (
                            <tr>
                                {rowHead(2, false)}
                                <td colSpan={5} className="border-b border-r border-slate-200 px-2 leading-6 text-slate-400">
                                    {chat.loadingOlder ? <Loader2 className="inline h-3.5 w-3.5 animate-spin" /> : "已經到最前面一列"}
                                </td>
                            </tr>
                        )}
                        {messages.map((m, i) => {
                            const rowNo = i + 2
                            const active = sel === m.id
                            const notes = rowNotes(m, Date.now() + clockOffset.current)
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
                                    onDoubleClick={e => {
                                        if (isCall || (e.target as HTMLElement).closest("button")) return
                                        startReply(m)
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
                                                {m.body && (
                                                    <span className="whitespace-pre-wrap break-words">
                                                        <RichText body={m.body} stickers={m.inlineStickers} />
                                                    </span>
                                                )}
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
                                    <td className="break-words border-b border-r border-slate-200 px-2 align-top text-xs leading-6 text-slate-500" data-testid="cell-note">
                                        {joinNotes(notes)}
                                    </td>
                                    <td className="border-b border-r border-slate-200" />
                                </tr>
                            )
                        })}
                        {/* The row to type in */}
                        <tr ref={inputRowRef} data-testid="compose-row" className={sel === "input" ? "bg-indigo-50/40" : undefined}>
                            {rowHead(composeRowNo, sel === "input")}
                            <td className="border-b border-r border-slate-200" />
                            <td className="border-b border-r border-slate-200" />
                            <td
                                ref={cellTdRef}
                                onMouseDown={() => setSel("input")}
                                className={cn(
                                    "relative border-b border-r border-slate-200 p-0",
                                    sel === "input" && "outline outline-2 -outline-offset-1 outline-indigo-600",
                                )}
                            >
                                <StickerComposer
                                    ref={cellRef}
                                    value={draft}
                                    onChange={setDraft}
                                    onEnter={() => void send()}
                                    onEscape={onComposeEscape}
                                    onPaste={onPasteImage}
                                    onFocus={() => { setSel("input"); setBarActive(false) }}
                                    onComposingChange={setComposing}
                                    maxChars={DM_MAX_CHARS}
                                    ariaLabel={`儲存格 C${composeRowNo}`}
                                    testId="cell-input"
                                    enterKeyHint="enter"
                                    className="min-h-6 px-2 leading-6 text-slate-900"
                                />
                            </td>
                            <td className="border-b border-r border-slate-200 px-2 text-xs leading-6 text-slate-400">
                                {sending || uploading ? (
                                    <span data-testid="note-sending" className="text-slate-500">
                                        <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />
                                        傳送中
                                    </span>
                                ) : error && draft.trim() ? (
                                    <button type="button" data-testid="note-retry" onClick={() => void send()} className="text-red-600 underline decoration-dotted underline-offset-2">
                                        傳送失敗，點此重試
                                    </button>
                                ) : (
                                    ""
                                )}
                            </td>
                            <td className="border-b border-r border-slate-200" />
                        </tr>
                        {Array.from({ length: fillerRows }).map((_, i) => (
                            <tr key={i} aria-hidden="true">
                                {rowHead(composeRowNo + 1 + i, false)}
                                {[0, 1, 2, 3, 4].map(c => (
                                    <td key={c} className="h-6 border-b border-r border-slate-200" />
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {history.showLatest && (
                <button
                    type="button"
                    data-testid="sheet-jump-last"
                    onClick={() => void history.goLatest()}
                    className="absolute bottom-3 right-5 z-40 inline-flex items-center gap-1 border border-slate-400 bg-slate-100 px-2.5 py-1 text-xs text-slate-800 shadow hover:bg-slate-200"
                >
                    <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <path d="M8 2v11M3.5 8.5 8 13l4.5-4.5" />
                    </svg>
                    跳到最後一列
                    {history.unread > 0 && <span className="ml-0.5 bg-indigo-600 px-1 text-[10px] leading-4 text-white">{history.unread > 99 ? "99+" : history.unread}</span>}
                </button>
            )}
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

            {/* Typing suggestions: autocomplete style list under the cell (or the formula bar) */}
            {anchor && matches.length > 0 && (
                <StickerSuggestions
                    matches={matches}
                    variant="popup"
                    style={{ position: "fixed", left: anchor.left, top: anchor.top, zIndex: 58 }}
                    onPick={m => void pickSticker(m.sticker, m.term)}
                />
            )}

            {/* Insert > Sticker */}
            {stickerOpen && (
                <div className="fixed inset-0 z-[62] flex items-center justify-center bg-slate-900/30" onMouseDown={() => setStickerOpen(false)}>
                    <div
                        role="dialog"
                        aria-label="插入貼圖"
                        data-testid="sticker-dialog"
                        onMouseDown={e => e.stopPropagation()}
                        className="flex w-[800px] max-w-[94vw] flex-col overflow-hidden rounded-md border border-slate-300 bg-white shadow-2xl"
                    >
                        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
                            <span className="font-medium">插入貼圖</span>
                            <button type="button" aria-label="關閉" onClick={() => setStickerOpen(false)} className="rounded p-1 text-slate-600 hover:bg-slate-200">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <StickerPanel sheet heightPx={320} disabled={sending} lib={stickerLib} onPick={s => void pickSticker(s)} />
                    </div>
                </div>
            )}

            {/* Pasted picture: confirm before inserting */}
            {paste && (
                <div className="fixed inset-0 z-[62] flex items-center justify-center bg-slate-900/30" onMouseDown={closePaste}>
                    <div
                        role="dialog"
                        aria-label="插入圖片"
                        data-testid="paste-dialog"
                        onMouseDown={e => e.stopPropagation()}
                        className="flex w-[420px] max-w-[90vw] flex-col overflow-hidden rounded-md border border-slate-300 bg-white shadow-2xl"
                    >
                        <div className="border-b border-slate-200 bg-slate-50 px-3 py-2 font-medium">插入圖片</div>
                        <div className="flex items-center justify-center bg-slate-50 p-3">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img data-testid="paste-thumb" src={paste.url} alt="預覽圖片" className="max-h-60 max-w-full object-contain" />
                        </div>
                        <div className="flex justify-end gap-2 border-t border-slate-200 px-3 py-2">
                            <button type="button" data-testid="paste-cancel" onClick={closePaste} className="rounded px-3 py-1.5 text-slate-700 hover:bg-slate-100">
                                取消
                            </button>
                            <button type="button" autoFocus data-testid="paste-insert" onClick={() => void insertPasted()} className="rounded bg-indigo-600 px-3 py-1.5 text-white hover:bg-indigo-500">
                                插入
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Help > How to use */}
            {helpOpen && (
                <div className="fixed inset-0 z-[62] flex items-center justify-center bg-slate-900/30" onMouseDown={() => setHelpOpen(false)}>
                    <div
                        role="dialog"
                        aria-label="使用說明"
                        data-testid="help-dialog"
                        onMouseDown={e => e.stopPropagation()}
                        className="flex max-h-[85vh] w-[560px] max-w-[92vw] flex-col overflow-hidden rounded-md border border-slate-300 bg-white shadow-2xl"
                    >
                        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
                            <span className="font-medium">使用說明</span>
                            <button type="button" aria-label="關閉" onClick={() => setHelpOpen(false)} className="rounded p-1 text-slate-600 hover:bg-slate-200">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <dl className="space-y-2 overflow-auto px-4 py-3 text-[13px] leading-6">
                            {HELP_ITEMS.map(([t, d]) => (
                                <div key={t}>
                                    <dt className="font-semibold text-slate-900">{t}</dt>
                                    <dd className="text-slate-700">{d}</dd>
                                </div>
                            ))}
                        </dl>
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
