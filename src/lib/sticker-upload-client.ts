import { unzip } from 'fflate'
import { STICKER_DEFAULT_PACK_NAME, STICKER_MAX_BYTES } from '@/lib/dm-stickers'

// Browser-side collection of sticker files: loose files, a picked or dropped folder, or a zip.
// The server re-checks everything (magic bytes, size); this only decides what is worth sending.

export interface UploadGroup {
    key: string
    name: string
    files: File[]
    /** Files dropped before upload (too big, ...), shown to the user. */
    skipped: { name: string; reason: string }[]
}

const IMAGE_EXT = /\.(png|gif|webp|apng|jpe?g)$/i
const COLLATOR = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' })

/** Ignore macOS zip metadata, hidden files and anything that is not an image by extension. */
export function isStickerCandidate(path: string): boolean {
    const parts = path.split(/[\\/]/).filter(Boolean)
    if (parts.length === 0) return false
    if (parts.some(p => p === '__MACOSX' || p.startsWith('.'))) return false
    return IMAGE_EXT.test(parts[parts.length - 1])
}

export function baseName(path: string): string {
    const parts = path.split(/[\\/]/).filter(Boolean)
    return parts[parts.length - 1] ?? path
}

export function stripExt(name: string): string {
    return name.replace(/\.[^./\\]+$/, '')
}

export function sortByName<T extends { name: string }>(files: T[]): T[] {
    return [...files].sort((a, b) => COLLATOR.compare(a.name, b.name))
}

let seq = 0
function newKey(): string {
    seq += 1
    return `g${Date.now().toString(36)}-${seq}`
}

function mimeFor(name: string): string {
    const ext = name.split('.').pop()?.toLowerCase() ?? ''
    if (ext === 'png' || ext === 'apng') return 'image/png'
    if (ext === 'gif') return 'image/gif'
    if (ext === 'webp') return 'image/webp'
    return 'image/jpeg'
}

function makeGroup(name: string, files: File[], skipped: UploadGroup['skipped'] = []): UploadGroup {
    const ok: File[] = []
    const bad = [...skipped]
    for (const f of sortByName(files)) {
        if (f.size > STICKER_MAX_BYTES) bad.push({ name: f.name, reason: '單檔不能超過 2MB' })
        else if (f.size === 0) bad.push({ name: f.name, reason: '檔案是空的' })
        else ok.push(f)
    }
    return { key: newKey(), name: name.trim() || STICKER_DEFAULT_PACK_NAME, files: ok, skipped: bad }
}

/** Unzip in the browser (fflate). Names inside the zip may contain folders; only the file name is kept. */
export function unzipToGroup(zip: File): Promise<UploadGroup> {
    return new Promise((resolve, reject) => {
        zip.arrayBuffer().then(buf => {
            const skipped: UploadGroup['skipped'] = []
            unzip(
                new Uint8Array(buf),
                {
                    filter: entry => {
                        if (entry.name.endsWith('/') || !isStickerCandidate(entry.name)) return false
                        if (entry.originalSize > STICKER_MAX_BYTES) {
                            skipped.push({ name: baseName(entry.name), reason: '單檔不能超過 2MB' })
                            return false
                        }
                        return true
                    },
                },
                (err, data) => {
                    if (err) return reject(err)
                    const files = Object.entries(data).map(
                        ([path, bytes]) => new File([bytes as Uint8Array<ArrayBuffer>], baseName(path), { type: mimeFor(path) }),
                    )
                    resolve(makeGroup(stripExt(zip.name), files, skipped))
                },
            )
        }, reject)
    })
}

interface RelFile extends File {
    webkitRelativePath: string
}

/**
 * Files from <input multiple>, <input webkitdirectory> or a flat drop.
 * zip -> one group per zip (named after the file); folder files -> one group named after the folder;
 * anything else -> one group of loose files.
 */
export async function groupsFromFiles(list: ArrayLike<File>): Promise<UploadGroup[]> {
    const files = Array.from(list)
    const groups: UploadGroup[] = []
    const folders = new Map<string, File[]>()
    const loose: File[] = []
    for (const f of files) {
        const rel = (f as RelFile).webkitRelativePath
        if (rel) {
            if (!isStickerCandidate(rel)) continue
            const top = rel.split('/')[0]
            folders.set(top, [...(folders.get(top) ?? []), f])
        } else if (/\.zip$/i.test(f.name)) {
            groups.push(await unzipToGroup(f))
        } else if (isStickerCandidate(f.name)) {
            loose.push(f)
        }
    }
    for (const [name, fs] of folders) groups.push(makeGroup(name, fs))
    if (loose.length > 0) groups.push(makeGroup(STICKER_DEFAULT_PACK_NAME, loose))
    return groups.filter(g => g.files.length > 0 || g.skipped.length > 0)
}

type Entry = FileSystemEntry

function readAllEntries(dir: FileSystemDirectoryEntry): Promise<Entry[]> {
    const reader = dir.createReader()
    return new Promise((resolve, reject) => {
        const all: Entry[] = []
        const next = () =>
            reader.readEntries(batch => {
                if (batch.length === 0) return resolve(all)
                all.push(...batch)
                next()
            }, reject)
        next()
    })
}

function entryFile(e: FileSystemFileEntry): Promise<File> {
    return new Promise((resolve, reject) => e.file(resolve, reject))
}

async function walk(entry: Entry, out: File[]): Promise<void> {
    if (entry.isFile) {
        const f = await entryFile(entry as FileSystemFileEntry)
        if (isStickerCandidate(entry.fullPath)) out.push(f)
        return
    }
    if (entry.isDirectory) {
        if (entry.name.startsWith('.') || entry.name === '__MACOSX') return
        for (const child of await readAllEntries(entry as FileSystemDirectoryEntry)) await walk(child, out)
    }
}

/** A drop from the desktop: folders are walked recursively (one group per dropped folder). */
export async function groupsFromDrop(dt: DataTransfer): Promise<UploadGroup[]> {
    // Everything that needs the live DataTransfer has to be read before the first await.
    const picked: { entry: Entry | null; file: File | null }[] = []
    for (const item of Array.from(dt.items)) {
        if (item.kind !== 'file') continue
        const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
        picked.push({ entry, file: item.getAsFile() })
    }
    if (picked.length === 0) return groupsFromFiles(Array.from(dt.files))

    const groups: UploadGroup[] = []
    const looseFiles: File[] = []
    for (const { entry, file } of picked) {
        if (entry?.isDirectory) {
            const files: File[] = []
            await walk(entry, files)
            if (files.length > 0) groups.push(makeGroup(entry.name, files))
        } else if (file) {
            looseFiles.push(file)
        }
    }
    groups.push(...(await groupsFromFiles(looseFiles)))
    return groups
}
