export const DM_CLIENT_MAX_EDGE = 1600
export const DM_CLIENT_TARGET_BYTES = 1.5 * 1024 * 1024

/** Scale (w, h) down so the long edge is at most `max`; never upscales. */
export function fitWithin(w: number, h: number, max: number = DM_CLIENT_MAX_EDGE): { width: number; height: number } {
    const long = Math.max(w, h)
    if (long <= max) return { width: w, height: h }
    const scale = max / long
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

function loadImage(file: File): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file)
        const img = new Image()
        img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('無法讀取這張圖片')) }
        img.src = url
    })
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
    return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
}

/**
 * Re-encode as JPEG with long edge <= 1600px and size <= ~1.5MB.
 * JPEG is used everywhere because older iOS Safari silently falls back to PNG for WebP.
 */
export async function compressImageForDm(file: File): Promise<File> {
    const img = await loadImage(file)
    const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('無法處理圖片')
    ctx.fillStyle = '#ffffff' // flatten transparency
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)

    let blob: Blob | null = null
    for (const q of [0.85, 0.75, 0.65, 0.5, 0.4]) {
        blob = await toBlob(canvas, q)
        if (blob && blob.size <= DM_CLIENT_TARGET_BYTES) break
    }
    if (!blob) throw new Error('無法處理圖片')
    return new File([blob], 'photo.jpg', { type: 'image/jpeg' })
}
