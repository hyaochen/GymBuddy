import MessagesEntry from "../MessagesEntry"

export const dynamic = "force-dynamic"

export const viewport = { interactiveWidget: "resizes-content" as const }

// Sticker library management (owner only). Everyone else gets a plain 404; while disguise is locked the
// shell shows the disguise screen, never the manager.
export default async function StickersPage() {
    return <MessagesEntry initialView="stickers" />
}
