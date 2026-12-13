import prisma from '@/lib/prisma'

/**
 * The name each person sees for the other side of the private chat (T-GB-027f). The real name, display
 * name and avatar of the peer never leave the server in anything the DM screens receive: every place that
 * shows "who" uses this alias instead. Stored per viewer on user_profiles.dmPeerAlias; empty means default.
 */
export const DEFAULT_PEER_ALIAS = '測試'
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

/** What `viewerId` sees as the other person's name. */
export async function getPeerAlias(viewerId: string): Promise<string> {
    try {
        const p = await prisma.userProfile.findUnique({ where: { userId: viewerId }, select: { dmPeerAlias: true } })
        return cleanPeerAlias(p?.dmPeerAlias) ?? DEFAULT_PEER_ALIAS
    } catch {
        return DEFAULT_PEER_ALIAS
    }
}
