import MessagesEntry from "./MessagesEntry"

export const dynamic = "force-dynamic"

// Android Chrome: shrink the layout with the keyboard. Scoped to this page so other pages keep their layout.
export const viewport = { interactiveWidget: "resizes-content" as const }

export default async function MessagesPage() {
    return <MessagesEntry initialView="chat" />
}
