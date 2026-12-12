import { NextResponse } from 'next/server'
import { dmNotFound, requireDmUser, type DmGuard } from '@/lib/dm-access'

/**
 * Sticker management is limited to the ids in STICKER_ADMIN_USER_IDS (comma separated, server only).
 * An admin must also be one of the two direct-message users. Everyone else gets a plain 404.
 */
export function parseStickerAdminIds(raw: string | undefined | null): string[] {
    if (!raw) return []
    return Array.from(new Set(raw.split(',').map(s => s.trim()).filter(Boolean)))
}

export function getStickerAdminIds(env: NodeJS.ProcessEnv = process.env): string[] {
    return parseStickerAdminIds(env.STICKER_ADMIN_USER_IDS)
}

export function isStickerAdmin(userId: string, admins: string[] = getStickerAdminIds()): boolean {
    return admins.includes(userId)
}

/** DM guard plus admin check. Not admin and disguise-locked both look like a missing route. */
export async function requireStickerAdmin(): Promise<DmGuard | NextResponse> {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    if (guard.locked || !isStickerAdmin(guard.user.id)) return dmNotFound()
    return guard
}
