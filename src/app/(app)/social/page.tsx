import { Suspense } from "react"
import Link from "next/link"
import { MessageCircle } from "lucide-react"
import { getCurrentUser } from "@/lib/auth"
import { canUseDm } from "@/lib/dm-access"
import SocialClient from "./SocialClient"
import Loading from "./loading"

export const dynamic = "force-dynamic"

export default async function SocialPage() {
    // Decided on the server so the allow list never reaches the client.
    const user = await getCurrentUser()
    const showMessages = user ? canUseDm(user.id) : false

    return (
        <>
            {showMessages && (
                <Link
                    href="/messages"
                    className="mb-4 flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium hover:bg-muted"
                >
                    <MessageCircle className="h-5 w-5 text-primary" aria-hidden="true" />
                    私訊
                </Link>
            )}
            <Suspense fallback={<Loading />}>
                <SocialClient />
            </Suspense>
        </>
    )
}
