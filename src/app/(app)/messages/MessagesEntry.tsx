import { notFound } from "next/navigation"
import { getPeerNameInfo } from "@/lib/dm-alias"
import { requireAuth } from "@/lib/auth"
import { getDmPeerId, resolveDmLock } from "@/lib/dm-access"
import { isStickerAdmin } from "@/lib/sticker-access"
import { DM_THEME_PRE_PAINT_SCRIPT } from "@/lib/dm-theme"
import DmThemeRoot from "./DmThemeRoot"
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

    // The viewer's alias if set, else the other person's normal name; their avatar never goes into this page.
    const peerInfo = await getPeerNameInfo(user.id, peerId)

    // Disguise on and no live unlock token: the page is only the shell, no message data is rendered
    // into the HTML or the RSC payload (messages are fetched by the client after unlocking).
    // The sticker page follows the same rule: locked means the disguise screen, never the manager.
    const { disguised, locked } = await resolveDmLock(user.id)

    return (
        <DmThemeRoot>
        <script dangerouslySetInnerHTML={{ __html: DM_THEME_PRE_PAINT_SCRIPT }} />
        <MessagesShell
            meId={user.id}
            peerName={peerInfo.name}
            peerAliasSetting={peerInfo.alias ?? ""}
            disguiseEnabled={disguised}
            initiallyLocked={locked}
            isStickerAdmin={admin}
            initialView={initialView}
        />
        </DmThemeRoot>
    )
}
