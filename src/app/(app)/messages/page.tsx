import { notFound } from "next/navigation"
import prisma from "@/lib/prisma"
import { requireAuth } from "@/lib/auth"
import { getDmPeerId } from "@/lib/dm-access"
import MessagesClient from "./MessagesClient"

export const dynamic = "force-dynamic"

export default async function MessagesPage() {
    const user = await requireAuth()
    const peerId = getDmPeerId(user.id)
    if (!peerId) notFound()

    const peer = await prisma.user.findUnique({
        where: { id: peerId },
        select: { name: true, profile: { select: { displayName: true } } },
    })
    if (!peer) notFound()

    return (
        <MessagesClient
            meId={user.id}
            peerName={peer.profile?.displayName?.trim() || peer.name}
        />
    )
}
