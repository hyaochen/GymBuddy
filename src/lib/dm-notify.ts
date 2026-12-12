import prisma from '@/lib/prisma'
import { sendPushToMany } from '@/lib/push-scheduler'
import { canNotify } from '@/lib/social-privacy'
import { isDisguised } from '@/lib/dm-disguise'
import { dmPushBody } from '@/lib/dm-stickers'
import { NEUTRAL_PUSH_BODY, NEUTRAL_PUSH_TITLE } from '@/lib/dm-neutral-push'

/**
 * Push a "new message" notice to the recipient. Respects both the social
 * push switch and the per-person dmNotify switch. The payload never carries
 * the message text. Failures are swallowed and nothing about the message is logged.
 */
export async function notifyDmRecipient(recipientId: string, senderId: string, senderName: string, kind: 'text' | 'sticker' = 'text'): Promise<boolean> {
    try {
        const recipient = await prisma.userProfile.findUnique({
            where: { userId: recipientId },
            select: { dmNotify: true },
        })
        if (recipient && recipient.dmNotify === false) return false
        if (!(await canNotify(recipientId))) return false
        // Disguise mode: a generic notice, no name, no text. Tapping it opens /messages, which starts disguised.
        if (await isDisguised(recipientId)) {
            await sendPushToMany([recipientId], NEUTRAL_PUSH_TITLE, NEUTRAL_PUSH_BODY, 'dm')
            return true
        }
        const sender = await prisma.userProfile.findUnique({
            where: { userId: senderId },
            select: { displayName: true },
        })
        const who = sender?.displayName?.trim() || senderName
        await sendPushToMany([recipientId], '新訊息', dmPushBody(who, kind), 'dm')
        return true
    } catch {
        return false
    }
}
