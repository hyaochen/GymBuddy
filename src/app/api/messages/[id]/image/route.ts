import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { dmNotFound, requireDmUser } from '@/lib/dm-access'
import { getClearedAt, sweepCleared, sweepEphemeral, visibleSince } from '@/lib/dm-messages'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const guard = await requireDmUser()
    if (guard instanceof NextResponse) return guard
    const { user, peerId } = guard
    if (guard.locked) return dmNotFound()

    await sweepEphemeral(prisma)
    await sweepCleared(prisma, user.id, peerId)
    const clearedAt = await getClearedAt(prisma, user.id)

    const { id } = await params
    const msg = await prisma.directMessage.findFirst({
        where: {
            id,
            imageMime: { not: null },
            ...visibleSince(clearedAt), // cleared by me -> 404
            OR: [
                { senderId: user.id, receiverId: peerId },
                { senderId: peerId, receiverId: user.id },
            ],
        },
        select: { imageData: true, imageMime: true },
    })
    if (!msg || !msg.imageData || !msg.imageMime) return dmNotFound()

    return new NextResponse(new Uint8Array(msg.imageData), {
        status: 200,
        headers: {
            'Content-Type': msg.imageMime,
            'Content-Length': String(msg.imageData.length),
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
        },
    })
}
