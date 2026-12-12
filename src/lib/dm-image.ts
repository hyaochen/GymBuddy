export const DM_IMAGE_MAX_BYTES = 2 * 1024 * 1024
export const DM_BODY_MAX_CHARS = 2000

export type DmImageMime = 'image/jpeg' | 'image/png' | 'image/webp'

/** Detects the real format from magic bytes; the client-declared type is never trusted. */
export function detectImageMime(bytes: Uint8Array): DmImageMime | null {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
    if (
        bytes.length >= 8 &&
        bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
        bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    ) return 'image/png'
    if (
        bytes.length >= 12 &&
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) return 'image/webp'
    return null
}

export type DmImageCheck =
    | { ok: true; mime: DmImageMime }
    | { ok: false; error: string; status: 400 | 413 }

export function validateDmImage(bytes: Uint8Array): DmImageCheck {
    if (bytes.length === 0) return { ok: false, error: '圖片是空的', status: 400 }
    if (bytes.length > DM_IMAGE_MAX_BYTES) return { ok: false, error: '圖片不能超過 2MB', status: 413 }
    const mime = detectImageMime(bytes)
    if (!mime) return { ok: false, error: '只接受 JPEG、PNG、WebP 圖片', status: 400 }
    return { ok: true, mime }
}
