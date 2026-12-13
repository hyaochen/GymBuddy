import prisma from '@/lib/prisma'
import { getDmPeerId } from '@/lib/dm-access'
import { isDisguised } from '@/lib/dm-disguise'
import { DISGUISE_FALLBACK_ALIAS } from '@/lib/dm-alias-const'

/**
 * The name each person sees for the other side of the private chat. T-GB-027f made an alias mandatory
 * (default below); T-GB-027h made it optional: with no alias the other person's normal name is shown.
 * Stored per viewer on user_profiles.dmPeerAlias; null means "show their name". The peer's avatar never
 * reaches the DM screens.
 */
export const PEER_ALIAS_MAX = 12

/** Trimmed alias of 1 to 12 characters without control characters, or null when it is not acceptable. */
export function cleanPeerAlias(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const v = raw.replace(/\s+/g, ' ').trim()
    if (v.length === 0 || Array.from(v).length > PEER_ALIAS_MAX) return null
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(v)) return null
    return v
}

export interface PeerNameInfo {
    /** What the viewer sees as the other person's name: their own alias, else the peer's normal name. */
    name: string
    /** The alias the viewer saved, or null when none (then `name` is the peer's normal name). */
    alias: string | null
}

const FALLBACK_PEER_NAME = '對方'

/**
 * Name shown for the other person to `viewerId` (T-GB-027h). The viewer's saved alias wins; without one the
 * peer's normal name (profile display name with blanks removed, else the account name) is used. The peer's
 * name is only read when the viewer has no alias, so with an alias nothing real leaves the database layer.
 * The peer's avatar is never read.
 */
export async function getPeerNameInfo(viewerId: string, peerId: string | null = getDmPeerId(viewerId)): Promise<PeerNameInfo> {
    try {
        const p = await prisma.userProfile.findUnique({ where: { userId: viewerId }, select: { dmPeerAlias: true } })
        const alias = cleanPeerAlias(p?.dmPeerAlias)
        if (alias) return { name: alias, alias }
        // T-GB-027j: a viewer with disguise on and no alias is shown the fixed fallback while locked, so the
        // disguise screens never carry the real name. The real name only comes from getUnlockedPeerName.
        if (await isDisguised(viewerId)) return { name: DISGUISE_FALLBACK_ALIAS, alias: null }
        if (!peerId) return { name: FALLBACK_PEER_NAME, alias: null }
        return { name: (await readPeerRealName(peerId)) ?? FALLBACK_PEER_NAME, alias: null }
    } catch {
        return { name: FALLBACK_PEER_NAME, alias: null }
    }
}

async function readPeerRealName(peerId: string): Promise<string | null> {
    const peer = await prisma.user.findUnique({ where: { id: peerId }, select: { name: true, profile: { select: { displayName: true } } } })
    return peer?.profile?.displayName?.trim() || peer?.name?.trim() || null
}

/**
 * The other person's normal name for a viewer who has disguise on and is UNLOCKED (T-GB-027j). The caller
 * must have verified the unlock token; the alias is ignored here on purpose. Never put this in page props.
 */
export async function getUnlockedPeerName(peerId: string): Promise<string> {
    try {
        return (await readPeerRealName(peerId)) ?? FALLBACK_PEER_NAME
    } catch {
        return FALLBACK_PEER_NAME
    }
}

export async function getPeerName(viewerId: string, peerId?: string | null): Promise<string> {
    return (await getPeerNameInfo(viewerId, peerId)).name
}
