import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import prisma from '@/lib/prisma'

/**
 * Disguise mode for the private chat (T-GB-027).
 *
 * The secret phrase and the PIN are only ever compared on the server, against scrypt hashes.
 * The client never receives either of them (or their hashes). A matching phrase yields a short
 * single-use challenge; challenge + correct PIN yields an unlock token that lives in an httpOnly
 * cookie and, hashed, in dm_disguise_tokens with a sliding TTL.
 */

export const DM_UNLOCK_COOKIE = 'dm_unlock'
export const CHALLENGE_TTL_MS = 2 * 60 * 1000
export const UNLOCK_TTL_MS = 10 * 60 * 1000
export const MAX_PIN_FAILS = 5
export const PIN_LOCK_MS = 30 * 60 * 1000
export const CODE_MAX_CHARS = 32
export const PIN_PATTERN = /^\d{6}$/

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

/** Phrase check. Returns a one-time challenge when it matches, otherwise null. */
export async function probeCode(userId: string, rawText: unknown, now: Date = new Date()): Promise<string | null> {
    const text = normalizeCode(rawText)
    const row = await getDisguise(userId)
    // Always do one scrypt so hit, miss and "not configured" cost about the same.
    const tooLong = text.length === 0 || text.length > CODE_MAX_CHARS
    const match = await verifySecret(tooLong ? '' : text, row?.codeHash ?? null)
    if (!row || tooLong || !match) return null
    await sweepExpiredTokens(userId, now)
    const challenge = newToken()
    await prisma.dmDisguiseToken.create({
        data: {
            userId,
            kind: 'challenge',
            tokenHash: sha256(challenge),
            expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
        },
    })
    return challenge
}

/**
 * Challenge + PIN. Returns the new unlock token, or null for every failure (wrong PIN, expired
 * challenge, locked out): callers must not tell these apart.
 */
export async function unlockWithPin(userId: string, challenge: unknown, pin: unknown, now: Date = new Date()): Promise<string | null> {
    if (typeof challenge !== 'string' || typeof pin !== 'string' || !challenge) return null
    const hash = sha256(challenge)
    // Single use: the challenge is consumed whatever happens next.
    const consumed = await prisma.dmDisguiseToken.deleteMany({
        where: { tokenHash: hash, userId, kind: 'challenge', expiresAt: { gt: now } },
    })
    if (consumed.count !== 1) return null

    const row = await getDisguise(userId)
    const pinOk = await verifySecret(PIN_PATTERN.test(pin) ? pin : '', row?.pinHash ?? null)
    if (!row) return null
    if (row.lockedUntil && row.lockedUntil.getTime() > now.getTime()) return null // locked: even the right PIN does nothing

    if (!pinOk) {
        const updated = await prisma.dmDisguise.update({ where: { userId }, data: { failCount: { increment: 1 } } })
        if (updated.failCount >= MAX_PIN_FAILS) {
            await prisma.dmDisguise.update({
                where: { userId },
                data: { failCount: 0, lockedUntil: new Date(now.getTime() + PIN_LOCK_MS) },
            })
            await revokeAllTokens(userId)
        }
        return null
    }

    await prisma.dmDisguise.update({ where: { userId }, data: { failCount: 0, lockedUntil: null } })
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

export type DisguiseChangeResult = { ok: true } | { ok: false; error: 'bad-input' | 'bad-pin' }

/** The caller is unlocked (or has no disguise yet); a change to an existing setup also needs the current PIN. */
async function checkCurrentPin(userId: string, currentPin: unknown, now: Date): Promise<boolean> {
    const row = await getDisguise(userId)
    if (!row) return true
    const locked = !!row.lockedUntil && row.lockedUntil.getTime() > now.getTime()
    const ok = await verifySecret(typeof currentPin === 'string' && PIN_PATTERN.test(currentPin) ? currentPin : '', row.pinHash)
    if (locked) return false
    if (!ok) {
        const updated = await prisma.dmDisguise.update({ where: { userId }, data: { failCount: { increment: 1 } } })
        if (updated.failCount >= MAX_PIN_FAILS) {
            await prisma.dmDisguise.update({
                where: { userId },
                data: { failCount: 0, lockedUntil: new Date(now.getTime() + PIN_LOCK_MS) },
            })
            await revokeAllTokens(userId)
        }
        return false
    }
    return true
}

export async function saveDisguise(
    userId: string,
    input: { code: unknown; pin: unknown; currentPin?: unknown },
    now: Date = new Date(),
): Promise<DisguiseChangeResult> {
    const code = normalizeCode(input.code)
    if (code.length < 1 || code.length > CODE_MAX_CHARS) return { ok: false, error: 'bad-input' }
    if (typeof input.pin !== 'string' || !PIN_PATTERN.test(input.pin)) return { ok: false, error: 'bad-input' }
    if (!(await checkCurrentPin(userId, input.currentPin, now))) return { ok: false, error: 'bad-pin' }
    const [codeHash, pinHash] = await Promise.all([hashSecret(code), hashSecret(input.pin)])
    await prisma.dmDisguise.upsert({
        where: { userId },
        create: { userId, codeHash, pinHash },
        update: { codeHash, pinHash, failCount: 0, lockedUntil: null },
    })
    // Setting up puts every device straight back into disguise.
    await revokeAllTokens(userId)
    return { ok: true }
}

export async function removeDisguise(userId: string, currentPin: unknown, now: Date = new Date()): Promise<DisguiseChangeResult> {
    if (!(await checkCurrentPin(userId, currentPin, now))) return { ok: false, error: 'bad-pin' }
    await prisma.dmDisguise.deleteMany({ where: { userId } })
    await revokeAllTokens(userId)
    return { ok: true }
}
