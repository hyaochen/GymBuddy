import prisma from '@/lib/prisma'
import { sendPushToMany } from '@/lib/push-scheduler'
import { canNotify } from '@/lib/social-privacy'

/**
 * Push a "new message" notice to the recipient. Respects both the social
 * push switch and the per-person dmNotify switch. The payload never carries
 * the message text. Failures are swallowed and nothing about the message is logged.
 */
export async function notifyDmRecipient(recipientId: string, senderId: string, senderName: string): Promise<boolean> {
    try {
        const recipient = await prisma.userProfile.findUnique({
            where: { userId: recipientId },
            select: { dmNotify: true },
        })
        if (recipient && recipient.dmNotify === false) return false
        if (!(await canNotify(recipientId))) return false
        const sender = await prisma.userProfile.findUnique({
            where: { userId: senderId },
            select: { displayName: true },
        })
        const who = sender?.displayName?.trim() || senderName
        await sendPushToMany([recipientId], '新訊息', `${who} 傳了一則訊息`, 'dm')
        return true
    } catch {
        return false
    }
}
