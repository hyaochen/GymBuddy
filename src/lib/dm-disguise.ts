import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import prisma from '@/lib/prisma'

/**
 * Disguise mode for the private chat (T-GB-027, no PIN since T-GB-027b).
 *
 * The secret phrase is only ever compared on the server, against a scrypt hash. The client never
 * receives it (or the hash). A matching phrase yields an unlock token that lives in an httpOnly
 * cookie and, hashed, in dm_disguise_tokens with a sliding TTL.
 */

export const DM_UNLOCK_COOKIE = 'dm_unlock'
export const UNLOCK_TTL_MS = 10 * 60 * 1000
export const CODE_MAX_CHARS = 32
// Every fake "send" while disguised is a probe, so ordinary typing must never lock anyone out:
// past the limit a probe is simply treated as a miss until the window rolls over (10 minutes at most).
export const PROBE_MAX_PER_WINDOW = 30
export const PROBE_WINDOW_MS = 10 * 60 * 1000

const SCRYPT_KEYLEN = 32
const SCRYPT_FORMAT = 'scrypt1'

function scryptAsync(secret: string, salt: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scryptCb(secret.normalize('NFKC'), salt, SCRYPT_KEYLEN, (err, key) => (err ? reject(err) : resolve(key)))
    })
}

/** `scrypt1$<salt hex>$<hash hex>` with a fresh random salt. */
export async function hashSecret(secret: string): Promise<string> {
    const salt = randomBytes(16)
    const key = await scryptAsync(secret, salt)
    return `${SCRYPT_FORMAT}$${salt.toString('hex')}$${key.toString('hex')}`
}

// Used when there is nothing to compare against so a miss costs the same as a real check.
const DUMMY_SALT = Buffer.from('00112233445566778899aabbccddeeff', 'hex')

/** Constant-time check. A missing or malformed stored value always yields false (after doing the same work). */
export async function verifySecret(secret: string, stored: string | null | undefined): Promise<boolean> {
    const parts = (stored ?? '').split('$')
    const valid = parts.length === 3 && parts[0] === SCRYPT_FORMAT && /^[0-9a-f]+$/.test(parts[1]) && /^[0-9a-f]+$/.test(parts[2])
    const salt = valid ? Buffer.from(parts[1], 'hex') : DUMMY_SALT
    const expected = valid ? Buffer.from(parts[2], 'hex') : Buffer.alloc(SCRYPT_KEYLEN)
    const actual = await scryptAsync(secret, salt)
    if (actual.length !== expected.length) return false
    return timingSafeEqual(actual, expected) && valid
}

function sha256(token: string): string {
    return createHash('sha256').update(token).digest('hex')
}

function newToken(): string {
    return randomBytes(32).toString('base64url')
}

export function normalizeCode(raw: unknown): string {
    return typeof raw === 'string' ? raw.trim() : ''
}

export async function getDisguise(userId: string) {
    return prisma.dmDisguise.findUnique({ where: { userId } })
}

export async function isDisguised(userId: string): Promise<boolean> {
    return !!(await prisma.dmDisguise.findUnique({ where: { userId }, select: { userId: true } }))
}

async function sweepExpiredTokens(userId: string, now: Date): Promise<void> {
    await prisma.dmDisguiseToken.deleteMany({ where: { userId, expiresAt: { lte: now } } }).catch(() => undefined)
}

/** Is this cookie value a live unlock token of this user? */
export async function hasValidUnlock(userId: string, token: string | undefined | null, now: Date = new Date()): Promise<boolean> {
    if (!token) return false
    const row = await prisma.dmDisguiseToken.findUnique({
        where: { tokenHash: sha256(token) },
        select: { userId: true, kind: true, expiresAt: true },
    })
    return !!row && row.userId === userId && row.kind === 'session' && row.expiresAt.getTime() > now.getTime()
}

/** Does this user have an unlock session on any device right now? (calls ring only for these) */
export async function hasAnyActiveUnlock(userId: string, now: Date = new Date()): Promise<boolean> {
    const row = await prisma.dmDisguiseToken.findFirst({
        where: { userId, kind: 'session', expiresAt: { gt: now } },
        select: { id: true },
    })
    return !!row
}

/** True when the user set up disguise and has no live unlock session on any device. */
export async function isLockedEverywhere(userId: string, now: Date = new Date()): Promise<boolean> {
    return (await isDisguised(userId)) && !(await hasAnyActiveUnlock(userId, now))
}

/**
 * Phrase check. A match issues the unlock token directly (the caller puts it in the cookie); anything
 * else returns null. Always does one scrypt so hit, miss and "not configured" cost about the same.
 */
export async function probeCode(userId: string, rawText: unknown, now: Date = new Date()): Promise<string | null> {
    const text = normalizeCode(rawText)
    const row = await getDisguise(userId)
    const tooLong = text.length === 0 || text.length > CODE_MAX_CHARS
    const match = await verifySecret(tooLong ? '' : text, row?.codeHash ?? null)
    if (!row || tooLong || !match) return null
    await sweepExpiredTokens(userId, now)
    const token = newToken()
    await prisma.dmDisguiseToken.create({
        data: { userId, kind: 'session', tokenHash: sha256(token), expiresAt: new Date(now.getTime() + UNLOCK_TTL_MS) },
    })
    return token
}

/** Slide the TTL of a live unlock token. Returns whether it was still valid. */
export async function extendUnlock(userId: string, token: string | undefined | null, now: Date = new Date()): Promise<boolean> {
    if (!(await hasValidUnlock(userId, token, now))) return false
    await prisma.dmDisguiseToken.update({
        where: { tokenHash: sha256(token as string) },
        data: { expiresAt: new Date(now.getTime() + UNLOCK_TTL_MS) },
    })
    return true
}

export async function revokeToken(userId: string, token: string | undefined | null): Promise<void> {
    if (!token) return
    await prisma.dmDisguiseToken.deleteMany({ where: { tokenHash: sha256(token), userId } })
}

export async function revokeAllTokens(userId: string): Promise<void> {
    await prisma.dmDisguiseToken.deleteMany({ where: { userId } })
}

export type DisguiseChangeResult = { ok: true } | { ok: false; error: 'bad-input' }

/** Set or change the phrase. The caller is already unlocked (or has no disguise yet). Ends with every device locked. */
export async function saveDisguise(userId: string, input: { code: unknown }): Promise<DisguiseChangeResult> {
    const code = normalizeCode(input.code)
    if (code.length < 1 || code.length > CODE_MAX_CHARS) return { ok: false, error: 'bad-input' }
    const codeHash = await hashSecret(code)
    await prisma.dmDisguise.upsert({
        where: { userId },
        create: { userId, codeHash },
        update: { codeHash },
    })
    await revokeAllTokens(userId)
    return { ok: true }
}

export async function removeDisguise(userId: string): Promise<DisguiseChangeResult> {
    await prisma.dmDisguise.deleteMany({ where: { userId } })
    await revokeAllTokens(userId)
    return { ok: true }
}
