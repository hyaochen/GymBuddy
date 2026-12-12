import { NextResponse } from 'next/server'
import { getCurrentUser, type CurrentUser } from '@/lib/auth'

/**
 * Two-person direct messages are only open to the two user ids listed in
 * DM_ALLOWED_USER_IDS (comma separated). Anything other than exactly two
 * distinct ids turns the whole feature off. The list is read on the server
 * only and never sent to the client.
 */
export function parseDmAllowedIds(raw: string | undefined | null): string[] {
    if (!raw) return []
    const ids = Array.from(new Set(raw.split(',').map(s => s.trim()).filter(Boolean)))
    return ids.length === 2 ? ids : []
}

export function getDmAllowedIds(env: NodeJS.ProcessEnv = process.env): string[] {
    return parseDmAllowedIds(env.DM_ALLOWED_USER_IDS)
}

/** The other participant's id, or null when the user may not use direct messages. */
export function getDmPeerId(userId: string, allowed: string[] = getDmAllowedIds()): string | null {
    if (allowed.length !== 2 || !allowed.includes(userId)) return null
    return allowed.find(id => id !== userId) ?? null
}

export function canUseDm(userId: string, allowed: string[] = getDmAllowedIds()): boolean {
    return getDmPeerId(userId, allowed) !== null
}

export function dmNotFound(): NextResponse {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
}

/**
 * Guard for every direct-message API route. Not logged in, not on the
 * allow list and feature disabled all look the same: a plain 404.
 */
export async function requireDmUser(): Promise<{ user: CurrentUser; peerId: string } | NextResponse> {
    const user = await getCurrentUser()
    if (!user) return dmNotFound()
    const peerId = getDmPeerId(user.id)
    if (!peerId) return dmNotFound()
    return { user, peerId }
}
