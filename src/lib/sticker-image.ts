import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { STICKER_MAX_BYTES, STICKER_MAX_EDGE } from '@/lib/dm-stickers'

export type StickerFormat = 'jpeg' | 'png' | 'apng' | 'gif' | 'webp'

function ascii(bytes: Uint8Array, at: number, text: string): boolean {
    if (bytes.length < at + text.length) return false
    for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false
    return true
}

/** PNG chunks: an animation control chunk (acTL) before the first IDAT makes it an APNG. */
function isApng(bytes: Uint8Array): boolean {
    let pos = 8
    while (pos + 8 <= bytes.length) {
        const len = ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0
        if (ascii(bytes, pos + 4, 'acTL')) return true
        if (ascii(bytes, pos + 4, 'IDAT')) return false
        pos += 12 + len
    }
    return false
}

/** Real format from magic bytes only; the file name and the declared type are never trusted. */
export function detectStickerFormat(bytes: Uint8Array): StickerFormat | null {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
    if (
        bytes.length >= 8 &&
        bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
        bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    ) return isApng(bytes) ? 'apng' : 'png'
    if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return 'gif'
    if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'webp'
    return null
}

export interface ProcessedSticker {
    data: Buffer
    mime: string
    width: number
    height: number
    animated: boolean
    sha256: string
}

export type StickerProcessResult =
    | { ok: true; sticker: ProcessedSticker }
    | { ok: false; error: string; status: 400 | 413 }

export function sha256Hex(data: Uint8Array): string {
    return createHash('sha256').update(data).digest('hex')
}

const MIME: Record<StickerFormat, string> = {
    jpeg: 'image/jpeg',
    png: 'image/png',
    apng: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
}

function pack(data: Buffer, mime: string, width: number, height: number, animated: boolean): StickerProcessResult {
    return { ok: true, sticker: { data, mime, width, height, animated, sha256: sha256Hex(data) } }
}

/**
 * Validate and normalise one uploaded file.
 * Still images become WebP with the longest edge at most 320px (transparency kept).
 * GIF / animated WebP are resized with their animation; if that fails or comes out larger, the original is stored.
 * APNG is stored as uploaded: libvips cannot read its animation, so re-encoding would freeze it.
 */
export async function processSticker(input: Uint8Array): Promise<StickerProcessResult> {
    if (input.length === 0) return { ok: false, error: '檔案是空的', status: 400 }
    if (input.length > STICKER_MAX_BYTES) return { ok: false, error: '單檔不能超過 2MB', status: 413 }
    const format = detectStickerFormat(input)
    if (!format) return { ok: false, error: '只接受 PNG、GIF、WebP、APNG、JPEG 圖片', status: 400 }
    const original = Buffer.from(input)

    if (format === 'apng') {
        try {
            const meta = await sharp(original).metadata()
            if (!meta.width || !meta.height) throw new Error('no size')
            return pack(original, 'image/png', meta.width, meta.height, true)
        } catch {
            return { ok: false, error: '無法讀取這張圖片', status: 400 }
        }
    }

    if (format === 'gif' || format === 'webp') {
        let animatedMeta: { width: number; height: number; pages: number } | null = null
        try {
            const m = await sharp(original, { animated: true }).metadata()
            if (m.width && m.height) {
                const pages = m.pages ?? 1
                animatedMeta = { width: m.width, height: pages > 1 ? (m.pageHeight ?? Math.round(m.height / pages)) : m.height, pages }
            }
        } catch {
            animatedMeta = null
        }
        if (animatedMeta && animatedMeta.pages > 1) {
            try {
                const longest = Math.max(animatedMeta.width, animatedMeta.height)
                let pipeline = sharp(original, { animated: true })
                if (longest > STICKER_MAX_EDGE) {
                    pipeline = pipeline.resize({ width: Math.max(1, Math.round((animatedMeta.width * STICKER_MAX_EDGE) / longest)) })
                }
                const out = await pipeline.webp({ quality: 80 }).toBuffer({ resolveWithObject: true })
                const frameH = out.info.pageHeight ?? Math.round(out.info.height / animatedMeta.pages)
                if (out.data.length < original.length) {
                    return pack(out.data, 'image/webp', out.info.width, frameH, true)
                }
            } catch {
                // fall through: keep the original bytes
            }
            return pack(original, MIME[format], animatedMeta.width, animatedMeta.height, true)
        }
    }

    try {
        const out = await sharp(original)
            .rotate()
            .resize({ width: STICKER_MAX_EDGE, height: STICKER_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 85, alphaQuality: 100 })
            .toBuffer({ resolveWithObject: true })
        return pack(out.data, 'image/webp', out.info.width, out.info.height, false)
    } catch {
        return { ok: false, error: '無法處理這張圖片', status: 400 }
    }
}
