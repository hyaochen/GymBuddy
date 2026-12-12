import { notFound } from "next/navigation"
import prisma from "@/lib/prisma"
import { requireAuth } from "@/lib/auth"
import { getDmPeerId, resolveDmLock } from "@/lib/dm-access"
import { isStickerAdmin } from "@/lib/sticker-access"
import MessagesShell from "./MessagesShell"

/**
 * Server side of /messages and /messages/stickers. Both render the same shell; the sticker route only
 * starts on the sticker view and is a 404 for everyone who is not a sticker admin.
 */
export default async function MessagesEntry({ initialView }: { initialView: "chat" | "stickers" }) {
    const user = await requireAuth()
    const peerId = getDmPeerId(user.id)
    if (!peerId) notFound()
    const admin = isStickerAdmin(user.id)
    if (initialView === "stickers" && !admin) notFound()

    const peer = await prisma.user.findUnique({
        where: { id: peerId },
        select: { name: true, profile: { select: { displayName: true } } },
    })
    if (!peer) notFound()

    // Disguise on and no live unlock token: the page is only the shell, no message data is rendered
    // into the HTML or the RSC payload (messages are fetched by the client after unlocking).
    // The sticker page follows the same rule: locked means the disguise screen, never the manager.
    const { disguised, locked } = await resolveDmLock(user.id)

    return (
        <MessagesShell
            meId={user.id}
            peerName={peer.profile?.displayName?.trim() || peer.name}
            disguiseEnabled={disguised}
            initiallyLocked={locked}
            isStickerAdmin={admin}
            initialView={initialView}
        />
    )
}
