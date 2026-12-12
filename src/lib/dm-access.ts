import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { getCurrentUser, type CurrentUser } from '@/lib/auth'
import { DM_UNLOCK_COOKIE, hasValidUnlock, isDisguised } from '@/lib/dm-disguise'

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

export interface DmGuard {
    user: CurrentUser
    peerId: string
    /** The user set up disguise mode. */
    disguised: boolean
    /** Disguise is set up and there is no live unlock token on this request: serve nothing real. */
    locked: boolean
    /** The unlock cookie of this request (may be invalid); used to extend or revoke it. */
    token: string | undefined
}

export async function readUnlockToken(): Promise<string | undefined> {
    try {
        return (await cookies()).get(DM_UNLOCK_COOKIE)?.value
    } catch {
        return undefined
    }
}

/**
 * Resolve disguise state for a user already known to be on the allow list.
 * Users without disguise never touch the cookie and are never "locked".
 */
export async function resolveDmLock(userId: string): Promise<{ disguised: boolean; locked: boolean; token: string | undefined }> {
    if (!(await isDisguised(userId))) return { disguised: false, locked: false, token: undefined }
    const token = await readUnlockToken()
    return { disguised: true, locked: !(await hasValidUnlock(userId, token)), token }
}

/**
 * Guard for every direct-message API route. Not logged in, not on the
 * allow list and feature disabled all look the same: a plain 404.
 * Routes must also look at `locked` and return nothing real while it is true.
 */
export async function requireDmUser(): Promise<DmGuard | NextResponse> {
    const user = await getCurrentUser()
    if (!user) return dmNotFound()
    const peerId = getDmPeerId(user.id)
    if (!peerId) return dmNotFound()
    const lock = await resolveDmLock(user.id)
    return { user, peerId, ...lock }
}
