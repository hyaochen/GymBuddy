"use client"

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react"
import { cn } from "@/lib/utils"
import {
    STICKER_TEXT,
    bodyDisplayLength,
    parseBodyParts,
    stickerSrc,
    stickerToken,
    type StickerRef,
    registerStickerRefs,
} from "@/lib/dm-stickers"
import { INLINE_STICKER_EM } from "./InlineSticker"

export interface ComposerHandle {
    focus: () => void
    blur: () => void
    /** Whether the editable element has focus. */
    isFocused: () => boolean
    /** Insert one inline sticker at the caret (or where the caret last was). Returns the new value. */
    insertSticker: (s: StickerRef) => string | null
}

interface Props {
    /** The message as text with `[[s:id]]` tokens. The element shows stickers as small images. */
    value: string
    onChange: (value: string) => void
    onEnter: () => void
    onEscape?: (e: React.KeyboardEvent) => boolean | void
    /** Look at the paste first; call preventDefault to take it over (images). Plain text is handled here. */
    onPaste?: (e: React.ClipboardEvent) => void
    onFocus?: () => void
    onBlur?: () => void
    onComposingChange?: (composing: boolean) => void
    maxChars: number
    placeholder?: string
    ariaLabel?: string
    testId?: string
    /** One line, no wrapping or growing (formula bar). */
    singleLine?: boolean
    className?: string
    /** Padding and text size of the placeholder, so it lines up with the typed text. */
    placeholderClassName?: string
    enterKeyHint?: "send" | "enter"
}

function makeImg(id: string): HTMLImageElement {
    const img = document.createElement("img")
    img.src = stickerSrc(id)
    img.alt = STICKER_TEXT
    img.draggable = false
    img.dataset.sid = id
    img.dataset.testid = "composer-sticker"
    img.setAttribute("data-testid", "composer-sticker")
    img.style.height = `${INLINE_STICKER_EM}em`
    img.style.width = "auto"
    img.style.maxWidth = "3em"
    img.style.display = "inline-block"
    img.style.verticalAlign = "text-bottom"
    img.style.margin = "0 1px"
    return img
}

/** DOM -> message text. Stickers become tokens, <br> and block boundaries become newlines, trailing newlines go. */
export function serializeComposer(root: Node): string {
    let out = ""
    const walk = (node: Node) => {
        node.childNodes.forEach(c => {
            if (c.nodeType === Node.TEXT_NODE) {
                out += (c.nodeValue ?? "").replace(/​/g, "").replace(/ /g, " ")
            } else if (c instanceof HTMLImageElement) {
                const id = c.dataset.sid
                if (id) out += stickerToken(id)
            } else if (c.nodeName === "BR") {
                out += "\n"
            } else if (c.nodeType === Node.ELEMENT_NODE) {
                if (out && !out.endsWith("\n")) out += "\n"
                walk(c)
            }
        })
    }
    walk(root)
    return out.replace(/\n+$/, "")
}

function renderInto(root: HTMLElement, value: string) {
    root.textContent = ""
    for (const p of parseBodyParts(value)) {
        if (p.t === "sticker") {
            root.appendChild(makeImg(p.id))
        } else {
            const lines = p.v.split("\n")
            lines.forEach((line, i) => {
                if (i > 0) root.appendChild(document.createElement("br"))
                if (line) root.appendChild(document.createTextNode(line))
            })
        }
    }
}

/**
 * The message input as a contenteditable box: text plus small sticker images, serialised to `[[s:id]]` tokens.
 * Plain text only on paste/drop (never HTML), Backspace removes a whole sticker, Enter sends and Shift+Enter breaks
 * the line, and nothing is done to the text while an IME composition is open.
 */
const StickerComposer = forwardRef<ComposerHandle, Props>(function StickerComposer(
    { value, onChange, onEnter, onEscape, onPaste, onFocus, onBlur, onComposingChange, maxChars, placeholder, ariaLabel, testId, singleLine, className, placeholderClassName, enterKeyHint = "send" },
    ref,
) {
    const elRef = useRef<HTMLDivElement>(null)
    const lastRef = useRef("")
    const composingRef = useRef(false)
    const savedRange = useRef<Range | null>(null)
    const cbs = useRef({ onChange, onEnter, onEscape, onComposingChange })
    cbs.current = { onChange, onEnter, onEscape, onComposingChange }
    const maxCharsRef = useRef(maxChars)
    maxCharsRef.current = maxChars
    const insertLineBreakRef = useRef<() => void>(() => undefined)

    const emit = useCallback(() => {
        const el = elRef.current
        if (!el) return
        const v = serializeComposer(el)
        if (v !== lastRef.current) {
            lastRef.current = v
            cbs.current.onChange(v)
        }
    }, [])

    // Parent changed the value (cleared after send, restored after a failed send): rebuild the DOM.
    useLayoutEffect(() => {
        const el = elRef.current
        if (!el || value === lastRef.current) return
        lastRef.current = value
        renderInto(el, value)
        if (document.activeElement === el) {
            const sel = window.getSelection()
            const r = document.createRange()
            r.selectNodeContents(el)
            r.collapse(false)
            sel?.removeAllRanges()
            sel?.addRange(r)
        }
    }, [value])

    useEffect(() => {
        const el = elRef.current
        if (el && !el.hasChildNodes() && value) renderInto(el, value)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // Remember where the caret is, so a sticker picked from a panel (which steals focus) lands there.
    useEffect(() => {
        const onSel = () => {
            const el = elRef.current
            const sel = window.getSelection()
            if (!el || !sel || sel.rangeCount === 0) return
            const r = sel.getRangeAt(0)
            if (el.contains(r.startContainer) && el.contains(r.endContainer)) savedRange.current = r.cloneRange()
        }
        document.addEventListener("selectionchange", onSel)
        return () => document.removeEventListener("selectionchange", onSel)
    }, [])

    function insertAtCaret(nodes: Node[]) {
        const el = elRef.current
        if (!el) return
        let range: Range
        const sel = window.getSelection()
        const live = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
        if (live && el.contains(live.startContainer) && el.contains(live.endContainer)) range = live
        else if (savedRange.current && el.contains(savedRange.current.startContainer)) range = savedRange.current
        else {
            range = document.createRange()
            range.selectNodeContents(el)
            range.collapse(false)
        }
        range.deleteContents()
        let last: Node | null = null
        for (const n of nodes) {
            range.insertNode(n)
            range.setStartAfter(n)
            range.collapse(true)
            last = n
        }
        if (last) {
            range.setStartAfter(last)
            range.collapse(true)
        }
        savedRange.current = range.cloneRange()
        if (document.activeElement === el && sel) {
            sel.removeAllRanges()
            sel.addRange(range)
        }
        emit()
    }

    function insertText(text: string) {
        const nodes: Node[] = []
        text.replace(/\r\n?/g, "\n").split("\n").forEach((line, i) => {
            if (i > 0) nodes.push(document.createElement("br"))
            if (line) nodes.push(document.createTextNode(line))
        })
        if (nodes.length) insertAtCaret(nodes)
    }

    function insertLineBreak() {
        const br = document.createElement("br")
        insertAtCaret([br])
        const el = elRef.current
        if (!el) return
        // Splitting a text node leaves empty text nodes behind; they would hide that the break is the last thing.
        let n = br.nextSibling
        while (n && n.nodeType === Node.TEXT_NODE && !n.nodeValue) {
            const next = n.nextSibling
            n.parentNode?.removeChild(n)
            n = next
        }
        // A break at the very end needs one more to show the new line (the serialiser drops trailing breaks).
        if (!br.nextSibling) {
            el.appendChild(document.createElement("br"))
            const sel = window.getSelection()
            const r = document.createRange()
            r.setStartAfter(br)
            r.collapse(true)
            savedRange.current = r.cloneRange()
            if (document.activeElement === el && sel) {
                sel.removeAllRanges()
                sel.addRange(r)
            }
        }
    }

    insertLineBreakRef.current = insertLineBreak

    useImperativeHandle(ref, () => ({
        focus: () => elRef.current?.focus({ preventScroll: true }),
        blur: () => elRef.current?.blur(),
        isFocused: () => !!elRef.current && document.activeElement === elRef.current,
        insertSticker: (s: StickerRef) => {
            registerStickerRefs([s])
            insertAtCaret([makeImg(s.id)])
            return elRef.current ? serializeComposer(elRef.current) : null
        },
    }))

    function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === "Enter") {
            e.preventDefault()
            if (e.shiftKey) insertLineBreak()
            else cbs.current.onEnter()
        } else if (e.key === "Escape") {
            if (cbs.current.onEscape?.(e)) e.preventDefault()
        }
    }

    // Native beforeinput (React's onBeforeInput is a keypress polyfill without inputType).
    useEffect(() => {
        const el = elRef.current
        if (!el) return
        const onBeforeInput = (ev: Event) => {
            const ne = ev as InputEvent
            const type = ne.inputType ?? ""
            if (type.startsWith("format")) {
                ne.preventDefault()
                return
            }
            if (type === "insertParagraph" || type === "insertLineBreak") {
                ne.preventDefault()
                if (ne.isComposing) return
                if (type === "insertLineBreak") insertLineBreakRef.current()
                else cbs.current.onEnter()
                return
            }
            if (type === "insertFromDrop") {
                ne.preventDefault()
                return
            }
            if ((type === "insertText" || type === "insertFromPaste") && !ne.isComposing) {
                const incoming = ne.data ? Array.from(ne.data).length : 0
                if (bodyDisplayLength(serializeComposer(el)) + incoming > maxCharsRef.current) ne.preventDefault()
            }
        }
        el.addEventListener("beforeinput", onBeforeInput)
        return () => el.removeEventListener("beforeinput", onBeforeInput)
    }, [])

    function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
        onPaste?.(e)
        if (e.defaultPrevented) return
        e.preventDefault()
        const text = e.clipboardData.getData("text/plain")
        if (!text) return
        const room = maxChars - bodyDisplayLength(elRef.current ? serializeComposer(elRef.current) : "")
        if (room <= 0) return
        insertText(Array.from(text).slice(0, room).join(""))
    }

    const empty = value.trim() === ""

    return (
        <div className={cn("relative", singleLine ? "min-w-0 flex-1" : "flex-1 min-w-0")}>
            <div
                ref={elRef}
                role="textbox"
                aria-multiline={!singleLine}
                aria-label={ariaLabel}
                data-testid={testId}
                contentEditable
                suppressContentEditableWarning
                spellCheck={false}
                autoCapitalize="off"
                enterKeyHint={enterKeyHint}
                onInput={emit}
                onKeyDown={onKeyDown}
                onPaste={handlePaste}
                onDrop={e => e.preventDefault()}
                onDragOver={e => e.preventDefault()}
                onFocus={onFocus}
                onBlur={onBlur}
                onCompositionStart={() => {
                    composingRef.current = true
                    cbs.current.onComposingChange?.(true)
                }}
                onCompositionEnd={() => {
                    composingRef.current = false
                    emit()
                    cbs.current.onComposingChange?.(false)
                }}
                className={cn(
                    "block w-full break-words outline-none [overflow-wrap:anywhere]",
                    singleLine ? "overflow-hidden whitespace-nowrap" : "whitespace-pre-wrap",
                    className,
                )}
            />
            {empty && placeholder && (
                <span aria-hidden="true" className={cn("pointer-events-none absolute left-0 top-0 max-w-full truncate text-muted-foreground", placeholderClassName)}>
                    {placeholder}
                </span>
            )}
        </div>
    )
})

export default StickerComposer
