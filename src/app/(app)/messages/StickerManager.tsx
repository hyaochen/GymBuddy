"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowLeft, ChevronDown, ChevronUp, FileArchive, FolderUp, GripVertical, ImagePlus, Loader2, Pencil, Tags, Trash2, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { STICKER_PACK_NAME_MAX, STICKER_KEYWORDS_MAX, stickerUrl, type StickerLibraryDto, type StickerPackDto } from "@/lib/dm-stickers"
import { groupsFromDrop, groupsFromFiles, type UploadGroup } from "@/lib/sticker-upload-client"

const PACK_DRAG_TYPE = "application/x-sticker-pack"

interface StagedGroup extends UploadGroup {
    /** "new" or an existing pack id */
    target: string
}

interface UploadReport {
    running: boolean
    done: number
    total: number
    current: string
    added: number
    duplicates: { file: string; packName: string }[]
    failures: { file: string; reason: string }[]
}

const IDLE_REPORT: UploadReport = { running: false, done: 0, total: 0, current: "", added: 0, duplicates: [], failures: [] }

type Confirm = { kind: "pack" | "sticker"; id: string; label: string } | null

/** Owner-only sticker library page: batch upload (files, folder, zip, drag and drop), rename, reorder, delete. */
export default function StickerManager({
    disguiseEnabled,
    onBack,
    onServerLocked,
    onHoldBlur,
    onActivity,
}: {
    disguiseEnabled: boolean
    onBack: () => void
    onServerLocked: () => void
    onHoldBlur: () => void
    /** Tell the idle auto lock that the user is still working (uploads can run for minutes without input). */
    onActivity: () => void
}) {
    const [library, setLibrary] = useState<StickerLibraryDto | null>(null)
    const [loadError, setLoadError] = useState(false)
    const [staged, setStaged] = useState<StagedGroup[]>([])
    const [report, setReport] = useState<UploadReport>(IDLE_REPORT)
    const [dragging, setDragging] = useState(false)
    const [confirm, setConfirm] = useState<Confirm>(null)
    const [deleting, setDeleting] = useState(false)
    const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    // Keyword editor: which pack and which sticker (by position), and the text being typed.
    const [kw, setKw] = useState<{ packId: string; index: number; value: string } | null>(null)
    const [kwSaving, setKwSaving] = useState(false)
    const [reading, setReading] = useState(false)
    const dragPackId = useRef<string | null>(null)
    const filesRef = useRef<HTMLInputElement>(null)
    const folderRef = useRef<HTMLInputElement>(null)
    const zipRef = useRef<HTMLInputElement>(null)

    const load = useCallback(async () => {
        try {
            const res = await fetch("/api/messages/stickers", { cache: "no-store" })
            if (res.headers.get("X-DM-Locked") === "1" || res.status === 404) {
                onServerLocked()
                return
            }
            if (!res.ok) throw new Error("load failed")
            setLibrary((await res.json()) as StickerLibraryDto)
            setLoadError(false)
        } catch {
            setLoadError(true)
        }
    }, [onServerLocked])

    useEffect(() => {
        void load()
    }, [load])

    // Same full-screen behaviour as the chat: the page itself never scrolls, the body area does.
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

    function flash(msg: string) {
        setNotice(msg)
        setTimeout(() => setNotice(n => (n === msg ? null : n)), 2500)
    }

    async function api(url: string, init?: RequestInit): Promise<Response | null> {
        try {
            const res = await fetch(url, init)
            onActivity()
            return res
        } catch {
            return null
        }
    }

    // ---------- collecting files ----------

    async function stage(make: () => Promise<UploadGroup[]>) {
        setReading(true)
        try {
            const groups = await make()
            if (groups.length === 0) {
                flash("沒有找到可上傳的圖片")
                return
            }
            setStaged(s => [...s, ...groups.map(g => ({ ...g, target: "new" }))])
        } catch {
            flash("讀取檔案失敗（zip 可能已損毀）")
        } finally {
            setReading(false)
        }
    }

    function pick(ref: React.RefObject<HTMLInputElement | null>) {
        if (disguiseEnabled) onHoldBlur()
        ref.current?.click()
    }

    function onInput(e: React.ChangeEvent<HTMLInputElement>) {
        const files = e.target.files ? Array.from(e.target.files) : []
        e.target.value = ""
        if (files.length === 0) return
        void stage(() => groupsFromFiles(files))
    }

    function hasFiles(e: React.DragEvent): boolean {
        return Array.from(e.dataTransfer.types).includes("Files")
    }

    function onDragOverPage(e: React.DragEvent) {
        if (!hasFiles(e)) return
        e.preventDefault()
        setDragging(true)
    }

    function onDropPage(e: React.DragEvent) {
        if (!hasFiles(e)) return
        e.preventDefault()
        setDragging(false)
        const dt = e.dataTransfer
        void stage(() => groupsFromDrop(dt))
    }

    // ---------- upload ----------

    async function startUpload() {
        const groups = staged.filter(g => g.files.length > 0)
        if (groups.length === 0 || report.running) return
        const total = groups.reduce((n, g) => n + g.files.length, 0)
        const rep: UploadReport = { ...IDLE_REPORT, running: true, total, duplicates: [], failures: [] }
        const publish = () => setReport({ ...rep, duplicates: [...rep.duplicates], failures: [...rep.failures] })
        publish()

        for (const g of groups) {
            let packId = g.target
            if (packId === "new") {
                const res = await api("/api/messages/stickers/packs", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name: g.name }),
                })
                const data = res && res.ok ? await res.json().catch(() => null) : null
                if (!data?.pack?.id) {
                    for (const f of g.files) rep.failures.push({ file: f.name, reason: "建立貼圖組失敗" })
                    rep.done += g.files.length
                    publish()
                    continue
                }
                packId = data.pack.id as string
            }
            for (const f of g.files) {
                rep.current = f.name
                publish()
                const form = new FormData()
                form.set("file", f)
                const res = await api(`/api/messages/stickers/packs/${encodeURIComponent(packId)}/stickers`, { method: "POST", body: form })
                if (!res) {
                    rep.failures.push({ file: f.name, reason: "網路異常" })
                } else {
                    const data = await res.json().catch(() => ({}))
                    if (res.ok && data.status === "added") rep.added += 1
                    else if (res.ok && data.status === "duplicate") rep.duplicates.push({ file: f.name, packName: String(data.packName ?? "") })
                    else rep.failures.push({ file: f.name, reason: typeof data.error === "string" ? data.error : `失敗 (${res.status})` })
                }
                rep.done += 1
                publish()
            }
        }
        rep.running = false
        rep.current = ""
        publish()
        setStaged([])
        await load()
    }

    // ---------- keywords ----------

    function openKeywords(pack: StickerPackDto, index: number) {
        const s = pack.stickers[index]
        if (!s) return
        setKw({ packId: pack.id, index, value: (s.k ?? []).join(", ") })
    }

    /** Start at the first sticker that has no keywords yet (or the first one when all have). */
    function startKeywords(pack: StickerPackDto) {
        const firstEmpty = pack.stickers.findIndex(s => !s.k || s.k.length === 0)
        openKeywords(pack, firstEmpty >= 0 ? firstEmpty : 0)
    }

    async function saveKeywords(pack: StickerPackDto, move: number) {
        if (!kw || kwSaving) return
        const cur = pack.stickers[kw.index]
        if (!cur) return
        setKwSaving(true)
        const res = await api(`/api/messages/stickers/${encodeURIComponent(cur.id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keywords: kw.value }),
        })
        const data = res && res.ok ? await res.json().catch(() => null) : null
        setKwSaving(false)
        if (!data || !Array.isArray(data.keywords)) {
            flash("關鍵字儲存失敗")
            return
        }
        const saved = data.keywords as string[]
        setLibrary(lib =>
            lib
                ? { ...lib, packs: lib.packs.map(p => (p.id === pack.id ? { ...p, stickers: p.stickers.map(x => (x.id === cur.id ? { ...x, k: saved.length ? saved : undefined } : x)) } : p)) }
                : lib,
        )
        const next = kw.index + move
        if (next < 0 || next >= pack.stickers.length) {
            setKw(null)
            flash("已儲存")
            return
        }
        const target = pack.stickers[next]
        setKw({ packId: pack.id, index: next, value: (target.k ?? []).join(", ") })
    }

    // ---------- pack management ----------

    async function commitRename() {
        if (!renaming) return
        const { id, value } = renaming
        setRenaming(null)
        const res = await api(`/api/messages/stickers/packs/${encodeURIComponent(id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: value }),
        })
        if (!res || !res.ok) flash("改名失敗")
        await load()
    }

    async function saveOrder(ids: string[]) {
        const res = await api("/api/messages/stickers/packs", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids }),
        })
        if (!res || !res.ok) {
            flash("排序儲存失敗")
            await load()
        }
    }

    function reorder(from: number, to: number) {
        if (!library || from === to || to < 0 || to >= library.packs.length) return
        const packs = [...library.packs]
        const [moved] = packs.splice(from, 1)
        packs.splice(to, 0, moved)
        setLibrary({ ...library, packs })
        void saveOrder(packs.map(p => p.id))
    }

    async function doDelete() {
        if (!confirm) return
        setDeleting(true)
        const url =
            confirm.kind === "pack"
                ? `/api/messages/stickers/packs/${encodeURIComponent(confirm.id)}`
                : `/api/messages/stickers/${encodeURIComponent(confirm.id)}`
        const res = await api(url, { method: "DELETE" })
        setDeleting(false)
        setConfirm(null)
        setKw(null)
        if (!res || !res.ok) flash("刪除失敗")
        await load()
    }

    const packs = library?.packs ?? []
    const stagedCount = staged.reduce((n, g) => n + g.files.length, 0)

    return (
        <div
            data-testid="sticker-manager"
            onDragOver={onDragOverPage}
            onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false) }}
            onDrop={onDropPage}
            className="fixed inset-0 z-[45] flex flex-col overflow-hidden bg-background md:static md:z-auto md:h-[calc(100dvh-3.5625rem)] md:-my-4"
        >
            <div className="flex flex-shrink-0 items-center gap-2 border-b border-border bg-background px-3 py-2">
                <button type="button" aria-label="返回私訊" onClick={onBack} className="-ml-1 rounded-lg p-2 text-muted-foreground hover:text-foreground">
                    <ArrowLeft className="h-5 w-5" />
                </button>
                <h1 className="min-w-0 flex-1 truncate font-semibold">貼圖管理</h1>
            </div>

            <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
                <div className="mx-auto max-w-3xl space-y-4">
                    {/* Upload */}
                    <section
                        className={cn(
                            "rounded-xl border-2 border-dashed p-4 transition-colors",
                            dragging ? "border-primary bg-primary/5" : "border-border"
                        )}
                    >
                        <p className="text-sm font-medium">批次上傳</p>
                        <p className="mt-1 text-xs text-muted-foreground">
                            一次選多張、選整個資料夾，或上傳 zip；電腦也可以把檔案、資料夾、zip 直接拖到這裡。支援 PNG、GIF、WebP、APNG、JPEG，單檔 2MB。
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                            <input ref={filesRef} type="file" multiple accept="image/png,image/gif,image/webp,image/jpeg,.png,.gif,.webp,.apng,.jpg,.jpeg" className="hidden" data-testid="sticker-input-files" onChange={onInput} />
                            <input
                                ref={folderRef}
                                type="file"
                                multiple
                                className="hidden"
                                data-testid="sticker-input-folder"
                                onChange={onInput}
                                // Not in React's typings: lets the picker choose a whole folder.
                                {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                            />
                            <input ref={zipRef} type="file" accept=".zip,application/zip" className="hidden" data-testid="sticker-input-zip" onChange={onInput} />
                            <Button type="button" variant="outline" size="sm" onClick={() => pick(filesRef)} disabled={reading || report.running}>
                                <ImagePlus className="h-4 w-4" />
                                選擇檔案
                            </Button>
                            <Button type="button" variant="outline" size="sm" onClick={() => pick(folderRef)} disabled={reading || report.running}>
                                <FolderUp className="h-4 w-4" />
                                選擇資料夾
                            </Button>
                            <Button type="button" variant="outline" size="sm" onClick={() => pick(zipRef)} disabled={reading || report.running}>
                                <FileArchive className="h-4 w-4" />
                                上傳 zip
                            </Button>
                            {reading && <Loader2 className="h-4 w-4 animate-spin self-center text-muted-foreground" />}
                        </div>
                    </section>

                    {/* Staged groups */}
                    {staged.length > 0 && (
                        <section className="space-y-2" data-testid="sticker-staged">
                            {staged.map(g => (
                                <div key={g.key} className="rounded-xl border border-border bg-card p-3">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <input
                                            aria-label="貼圖組名稱"
                                            value={g.name}
                                            maxLength={STICKER_PACK_NAME_MAX}
                                            disabled={g.target !== "new" || report.running}
                                            onChange={e => setStaged(s => s.map(x => (x.key === g.key ? { ...x, name: e.target.value } : x)))}
                                            className="min-w-0 flex-1 rounded-lg border border-input bg-background px-3 py-2 text-base disabled:opacity-50"
                                        />
                                        <select
                                            aria-label="上傳到"
                                            value={g.target}
                                            disabled={report.running}
                                            onChange={e => setStaged(s => s.map(x => (x.key === g.key ? { ...x, target: e.target.value } : x)))}
                                            className="rounded-lg border border-input bg-background px-2 py-2 text-base"
                                        >
                                            <option value="new">建新組</option>
                                            {packs.map(p => (
                                                <option key={p.id} value={p.id}>
                                                    加到「{p.name}」
                                                </option>
                                            ))}
                                        </select>
                                        <button
                                            type="button"
                                            aria-label="移除這批"
                                            disabled={report.running}
                                            onClick={() => setStaged(s => s.filter(x => x.key !== g.key))}
                                            className="rounded-lg p-2 text-muted-foreground hover:bg-muted"
                                        >
                                            <X className="h-4 w-4" />
                                        </button>
                                    </div>
                                    <p className="mt-2 text-xs text-muted-foreground">{g.files.length} 張待上傳</p>
                                    {g.skipped.length > 0 && (
                                        <ul className="mt-1 space-y-0.5 text-xs text-destructive">
                                            {g.skipped.map((s, i) => (
                                                <li key={i}>{s.name}：{s.reason}（不會上傳）</li>
                                            ))}
                                        </ul>
                                    )}
                                </div>
                            ))}
                            <Button type="button" data-testid="sticker-start-upload" onClick={() => void startUpload()} disabled={report.running || stagedCount === 0}>
                                {report.running ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                                開始上傳（{stagedCount} 張）
                            </Button>
                        </section>
                    )}

                    {/* Progress / result */}
                    {(report.running || report.total > 0) && (
                        <section data-testid="sticker-report" className="rounded-xl border border-border bg-card p-3 text-sm">
                            {report.running ? (
                                <>
                                    <p>
                                        上傳中 {report.done} / {report.total}
                                    </p>
                                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
                                        <div className="h-full bg-primary transition-all" style={{ width: `${report.total ? (report.done / report.total) * 100 : 0}%` }} />
                                    </div>
                                    <p className="mt-1 truncate text-xs text-muted-foreground">{report.current}</p>
                                </>
                            ) : (
                                <p>
                                    完成：新增 {report.added} 張，重複略過 {report.duplicates.length} 張，失敗 {report.failures.length} 張
                                </p>
                            )}
                            {report.duplicates.length > 0 && (
                                <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                                    {report.duplicates.map((d, i) => (
                                        <li key={i}>
                                            {d.file}：已存在於「{d.packName}」，已略過
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {report.failures.length > 0 && (
                                <ul className="mt-2 space-y-0.5 text-xs text-destructive">
                                    {report.failures.map((f, i) => (
                                        <li key={i}>
                                            {f.file}：{f.reason}
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {!report.running && (
                                <button type="button" onClick={() => setReport(IDLE_REPORT)} className="mt-2 text-xs text-muted-foreground underline">
                                    關閉
                                </button>
                            )}
                        </section>
                    )}

                    {/* Packs */}
                    <section className="space-y-3" data-testid="sticker-packs">
                        {library === null && !loadError && (
                            <div className="flex justify-center py-8 text-muted-foreground">
                                <Loader2 className="h-5 w-5 animate-spin" />
                            </div>
                        )}
                        {loadError && <p className="py-6 text-center text-sm text-destructive">載入失敗，請重新整理</p>}
                        {library !== null && packs.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">還沒有貼圖組，先上傳一些吧</p>}
                        {packs.map((p: StickerPackDto, idx) => (
                            <div
                                key={p.id}
                                data-testid="sticker-pack"
                                onDragOver={e => {
                                    if (dragPackId.current) e.preventDefault()
                                }}
                                onDrop={e => {
                                    const from = packs.findIndex(x => x.id === dragPackId.current)
                                    if (from < 0) return
                                    e.preventDefault()
                                    dragPackId.current = null
                                    reorder(from, idx)
                                }}
                                className="rounded-xl border border-border bg-card p-3"
                            >
                                <div className="flex items-center gap-1">
                                    <span
                                        draggable
                                        aria-hidden="true"
                                        title="拖曳排序"
                                        onDragStart={e => {
                                            dragPackId.current = p.id
                                            e.dataTransfer.setData(PACK_DRAG_TYPE, p.id)
                                            e.dataTransfer.effectAllowed = "move"
                                            const card = e.currentTarget.closest("[data-testid='sticker-pack']")
                                            if (card) e.dataTransfer.setDragImage(card, 16, 16)
                                        }}
                                        onDragEnd={() => { dragPackId.current = null }}
                                        className="hidden cursor-grab rounded p-1 text-muted-foreground md:block"
                                    >
                                        <GripVertical className="h-5 w-5" />
                                    </span>
                                    {renaming?.id === p.id ? (
                                        <input
                                            autoFocus
                                            aria-label="貼圖組名稱"
                                            value={renaming.value}
                                            maxLength={STICKER_PACK_NAME_MAX}
                                            onChange={e => setRenaming({ id: p.id, value: e.target.value })}
                                            onBlur={() => void commitRename()}
                                            onKeyDown={e => {
                                                if (e.key === "Enter" && !e.nativeEvent.isComposing) void commitRename()
                                                if (e.key === "Escape") setRenaming(null)
                                            }}
                                            className="min-w-0 flex-1 rounded-lg border border-input bg-background px-2 py-1 text-base"
                                        />
                                    ) : (
                                        <button
                                            type="button"
                                            aria-label={`改名：${p.name}`}
                                            onClick={() => setRenaming({ id: p.id, value: p.name })}
                                            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1 py-1 text-left hover:bg-muted"
                                        >
                                            <span className="truncate font-medium">{p.name}</span>
                                            <Pencil className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
                                        </button>
                                    )}
                                    <span className="flex-shrink-0 text-xs text-muted-foreground">{p.stickers.length} 張</span>
                                    <button type="button" aria-label="填關鍵字" title="逐張填關鍵字" data-testid="sticker-kw-start" disabled={p.stickers.length === 0} onClick={() => startKeywords(p)} className="rounded-lg p-2 text-muted-foreground hover:bg-muted disabled:opacity-30">
                                        <Tags className="h-4 w-4" />
                                    </button>
                                    <button type="button" aria-label="上移" disabled={idx === 0} onClick={() => reorder(idx, idx - 1)} className="rounded-lg p-2 text-muted-foreground hover:bg-muted disabled:opacity-30">
                                        <ChevronUp className="h-4 w-4" />
                                    </button>
                                    <button type="button" aria-label="下移" disabled={idx === packs.length - 1} onClick={() => reorder(idx, idx + 1)} className="rounded-lg p-2 text-muted-foreground hover:bg-muted disabled:opacity-30">
                                        <ChevronDown className="h-4 w-4" />
                                    </button>
                                    <button type="button" aria-label="刪除整組" onClick={() => setConfirm({ kind: "pack", id: p.id, label: p.name })} className="rounded-lg p-2 text-destructive hover:bg-destructive/10">
                                        <Trash2 className="h-4 w-4" />
                                    </button>
                                </div>
                                <div className="mt-2 grid grid-cols-4 gap-2 min-[400px]:grid-cols-5 md:grid-cols-8">
                                    {p.stickers.map((s, si) => (
                                        <div key={s.id} className="relative flex flex-col">
                                            <button
                                                type="button"
                                                aria-label="編輯關鍵字"
                                                data-testid="sticker-tile"
                                                onClick={() => openKeywords(p, si)}
                                                className={cn(
                                                    "flex aspect-square items-center justify-center rounded-lg bg-muted/40 p-1",
                                                    kw?.packId === p.id && kw.index === si && "ring-2 ring-primary"
                                                )}
                                            >
                                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                                <img src={stickerUrl(s)} alt="" loading="lazy" draggable={false} className="max-h-full max-w-full object-contain" />
                                            </button>
                                            <span data-testid="sticker-kw-caption" className="mt-0.5 h-3.5 truncate text-center text-[10px] leading-[14px] text-muted-foreground">
                                                {(s.k ?? []).join(" ")}
                                            </span>
                                            <button
                                                type="button"
                                                aria-label="刪除這張"
                                                onClick={() => setConfirm({ kind: "sticker", id: s.id, label: p.name })}
                                                className="absolute -right-1 -top-1 rounded-full border border-border bg-card p-0.5 text-muted-foreground hover:text-destructive"
                                            >
                                                <X className="h-3 w-3" />
                                            </button>
                                        </div>
                                    ))}
                                    {p.stickers.length === 0 && <p className="col-span-full text-xs text-muted-foreground">這組是空的</p>}
                                </div>
                                {kw?.packId === p.id && p.stickers[kw.index] && (
                                    <div data-testid="sticker-kw-editor" className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-primary/40 bg-muted/30 p-2">
                                        <div className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-lg bg-background p-1">
                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                            <img src={stickerUrl(p.stickers[kw.index])} alt="" draggable={false} className="max-h-full max-w-full object-contain" />
                                        </div>
                                        <div className="min-w-0 flex-1 basis-48">
                                            <p className="text-xs text-muted-foreground">
                                                關鍵字（逗號或空白分隔，最多 {STICKER_KEYWORDS_MAX} 個）　{kw.index + 1} / {p.stickers.length}
                                            </p>
                                            <input
                                                autoFocus
                                                data-testid="sticker-kw-input"
                                                aria-label="貼圖關鍵字"
                                                value={kw.value}
                                                disabled={kwSaving}
                                                onChange={e => setKw({ ...kw, value: e.target.value })}
                                                onKeyDown={e => {
                                                    if (e.nativeEvent.isComposing) return
                                                    if (e.key === "Enter") {
                                                        e.preventDefault()
                                                        void saveKeywords(p, 1)
                                                    } else if (e.key === "Escape") setKw(null)
                                                }}
                                                placeholder="例如：好累, 累, 睏"
                                                className="mt-1 w-full rounded-lg border border-input bg-background px-3 py-2 text-base"
                                            />
                                        </div>
                                        <div className="flex flex-shrink-0 gap-1">
                                            <Button type="button" variant="outline" size="sm" disabled={kwSaving || kw.index === 0} onClick={() => void saveKeywords(p, -1)}>
                                                上一張
                                            </Button>
                                            <Button type="button" size="sm" data-testid="sticker-kw-next" disabled={kwSaving} onClick={() => void saveKeywords(p, 1)}>
                                                {kwSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                                                {kw.index === p.stickers.length - 1 ? "儲存" : "儲存並下一張"}
                                            </Button>
                                            <Button type="button" variant="ghost" size="sm" disabled={kwSaving} onClick={() => setKw(null)}>
                                                完成
                                            </Button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        ))}
                    </section>
                </div>
                {notice && (
                    <div className="pointer-events-none sticky bottom-2 flex justify-center">
                        <span className="rounded-full bg-foreground/85 px-3 py-1 text-xs text-background">{notice}</span>
                    </div>
                )}
            </div>

            <Dialog open={confirm !== null} onOpenChange={o => { if (!o && !deleting) setConfirm(null) }}>
                <DialogContent className="max-w-[420px]">
                    <DialogHeader>
                        <DialogTitle>{confirm?.kind === "pack" ? "刪除整組貼圖" : "刪除這張貼圖"}</DialogTitle>
                        <DialogDescription>
                            {confirm?.kind === "pack"
                                ? `「${confirm.label}」整組貼圖會被刪除。聊天裡已傳出的這些貼圖會顯示「貼圖已移除」。`
                                : `這張貼圖會從「${confirm?.label ?? ""}」刪除。聊天裡已傳出的這張貼圖會顯示「貼圖已移除」。`}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="outline" disabled={deleting} onClick={() => setConfirm(null)}>
                            取消
                        </Button>
                        <Button type="button" variant="destructive" disabled={deleting} onClick={() => void doDelete()}>
                            {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                            刪除
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    )
}
