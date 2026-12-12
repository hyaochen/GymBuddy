"use client"

import { useEffect, useState } from "react"
import { AlignCenter, AlignLeft, AlignRight, Bold, ChevronDown, Check, Grid3x3, Italic, Percent, Plus, Printer, Redo2, Undo2, Underline } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * Shared look of the generic spreadsheet used by the disguise (fake sheet) and by the unlocked desktop chat.
 * Plain slate and indigo only: no logo, brand colour or product name.
 */

export const MENU_LABELS = ["檔案", "編輯", "檢視", "插入", "格式", "資料", "工具", "說明"] as const

export type MenuItem =
    | "sep"
    | { label: string; onClick?: () => void; disabled?: boolean; checked?: boolean }

export interface MenuDef {
    label: string
    items?: MenuItem[]
}

export function SheetLogo() {
    return (
        <svg viewBox="0 0 24 24" className="h-8 w-8 flex-shrink-0 text-indigo-600" aria-hidden="true">
            <rect x="3" y="2" width="18" height="20" rx="2.5" fill="currentColor" />
            <path d="M7 8h10M7 12h10M7 16h10M11 6v12" stroke="white" strokeWidth="1.4" fill="none" />
        </svg>
    )
}

function ToolButton({ children, label }: { children: React.ReactNode; label: string }) {
    return (
        <button type="button" aria-label={label} title={label} tabIndex={-1} className="flex h-7 w-7 items-center justify-center rounded text-slate-600 hover:bg-slate-200">
            {children}
        </button>
    )
}

function Sep() {
    return <span className="mx-1 h-5 w-px bg-slate-300" aria-hidden="true" />
}

export function SheetToolbar() {
    return (
        <div className="flex flex-shrink-0 items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-3 py-1">
            <ToolButton label="復原"><Undo2 className="h-4 w-4" /></ToolButton>
            <ToolButton label="重做"><Redo2 className="h-4 w-4" /></ToolButton>
            <ToolButton label="列印"><Printer className="h-4 w-4" /></ToolButton>
            <Sep />
            <span className="flex h-7 items-center gap-1 rounded px-2 text-slate-600 hover:bg-slate-200">
                100% <ChevronDown className="h-3 w-3" />
            </span>
            <Sep />
            <ToolButton label="百分比"><Percent className="h-4 w-4" /></ToolButton>
            <Sep />
            <span className="flex h-7 items-center gap-1 rounded px-2 text-slate-600 hover:bg-slate-200">
                預設字型 <ChevronDown className="h-3 w-3" />
            </span>
            <span className="flex h-7 items-center rounded px-2 text-slate-600 hover:bg-slate-200">10</span>
            <Sep />
            <ToolButton label="粗體"><Bold className="h-4 w-4" /></ToolButton>
            <ToolButton label="斜體"><Italic className="h-4 w-4" /></ToolButton>
            <ToolButton label="底線"><Underline className="h-4 w-4" /></ToolButton>
            <Sep />
            <ToolButton label="框線"><Grid3x3 className="h-4 w-4" /></ToolButton>
            <Sep />
            <ToolButton label="靠左"><AlignLeft className="h-4 w-4" /></ToolButton>
            <ToolButton label="置中"><AlignCenter className="h-4 w-4" /></ToolButton>
            <ToolButton label="靠右"><AlignRight className="h-4 w-4" /></ToolButton>
        </div>
    )
}

/** Menu bar. Menus without items are inert (the fake sheet); with items they open a dropdown. */
export function MenuBar({ menus }: { menus: MenuDef[] }) {
    const [open, setOpen] = useState<string | null>(null)

    useEffect(() => {
        if (!open) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setOpen(null)
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [open])

    return (
        <div className="relative flex gap-0.5" role="menubar">
            {open && <div className="fixed inset-0 z-[58]" onMouseDown={() => setOpen(null)} aria-hidden="true" />}
            {menus.map(m => {
                const live = !!m.items?.length
                return (
                    <div key={m.label} className="relative">
                        <button
                            type="button"
                            role="menuitem"
                            aria-haspopup={live ? "menu" : undefined}
                            aria-expanded={live ? open === m.label : undefined}
                            tabIndex={live ? 0 : -1}
                            onClick={() => { if (live) setOpen(o => (o === m.label ? null : m.label)) }}
                            onMouseEnter={() => { if (open && live) setOpen(m.label) }}
                            className={cn(
                                "cursor-default rounded px-2 py-0.5 text-slate-700 hover:bg-slate-100",
                                open === m.label && "bg-slate-200",
                            )}
                        >
                            {m.label}
                        </button>
                        {open === m.label && m.items && (
                            <div role="menu" className="absolute left-0 top-full z-[59] mt-0.5 min-w-48 rounded-md border border-slate-300 bg-white py-1 shadow-lg">
                                {m.items.map((it, i) =>
                                    it === "sep" ? (
                                        <div key={i} className="my-1 border-t border-slate-200" />
                                    ) : (
                                        <button
                                            key={it.label}
                                            type="button"
                                            role="menuitem"
                                            disabled={it.disabled}
                                            onClick={() => {
                                                setOpen(null)
                                                it.onClick?.()
                                            }}
                                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-800 hover:bg-slate-100 disabled:cursor-default disabled:text-slate-400 disabled:hover:bg-transparent"
                                        >
                                            <span className="inline-flex h-4 w-4 items-center justify-center text-indigo-600">
                                                {it.checked ? <Check className="h-3.5 w-3.5" /> : null}
                                            </span>
                                            {it.label}
                                        </button>
                                    ),
                                )}
                            </div>
                        )}
                    </div>
                )
            })}
        </div>
    )
}

export function SheetTabs({ tabs, extra }: { tabs: string[]; extra?: React.ReactNode }) {
    return (
        <div className="flex flex-shrink-0 items-center gap-2 border-t border-slate-200 bg-slate-50 px-3 py-1">
            <ToolButton label="新增工作表"><Plus className="h-4 w-4" /></ToolButton>
            {tabs.map((t, i) => (
                <span
                    key={t}
                    className={cn(
                        "rounded px-3 py-1",
                        i === 0 ? "bg-white font-medium text-indigo-700 shadow-sm ring-1 ring-slate-200" : "text-slate-600 hover:bg-slate-200",
                    )}
                >
                    {t}
                </span>
            ))}
            {extra}
        </div>
    )
}
