/**
 * dm-disguise-reset.ts: remove one user's chat disguise (secret phrase, PIN, lockout, unlock tokens).
 * For "forgot the PIN": there is deliberately no reset UI. Afterwards the user sees the real chat
 * again and can set a new phrase and PIN from the menu (disguise settings).
 *
 * This file is written as plain JavaScript on purpose (no type annotations, require instead of import)
 * so it also runs inside the production container, which has node but not tsx or the scripts folder:
 *
 *   # from the host (PowerShell: use cmd /c for the redirect)
 *   cmd /c "docker exec -i -w /app workout-app node - --user <USER_ID> < scripts\dm-disguise-reset.ts"
 *   # from a dev checkout
 *   npx tsx scripts/dm-disguise-reset.ts --user <USER_ID>
 *
 * Add --dry-run to only report what would be removed. The user id is an argument, never stored here.
 */

const { PrismaClient } = require('@prisma/client')

async function main() {
    const argv = process.argv.slice(2)
    const i = argv.indexOf('--user')
    const userId = i >= 0 ? argv[i + 1] : undefined
    const dry = argv.includes('--dry-run')
    if (!userId || userId.startsWith('--')) {
        console.error('usage: --user <USER_ID> [--dry-run]')
        process.exit(2)
    }

    const prisma = new PrismaClient()
    try {
        const disguise = await prisma.dmDisguise.findUnique({ where: { userId }, select: { failCount: true, lockedUntil: true } })
        const tokens = await prisma.dmDisguiseToken.count({ where: { userId } })
        console.log('disguise row:', disguise ? 'present' : 'none', '| tokens:', tokens)
        if (dry) {
            console.log('dry run: nothing changed')
            return
        }
        const t = await prisma.dmDisguiseToken.deleteMany({ where: { userId } })
        const d = await prisma.dmDisguise.deleteMany({ where: { userId } })
        console.log('removed disguise rows:', d.count, '| removed tokens:', t.count)
    } finally {
        await prisma.$disconnect()
    }
}

main().catch(err => {
    console.error(err)
    process.exit(1)
})
