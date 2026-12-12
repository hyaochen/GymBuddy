import { requireAuth } from "@/lib/auth"
import prisma from "@/lib/prisma"
import BottomNav from "@/components/layout/BottomNav"
import TopBar from "@/components/layout/TopBar"
import AIFloatingButton from "@/components/layout/AIFloatingButton"
import DesktopSidebar from "@/components/layout/DesktopSidebar"
import PushSubscriber from "@/components/layout/PushSubscriber"
import { canUseDm, getDmPeerId } from "@/lib/dm-access"
import CallProvider from "@/components/call/CallProvider"

export const dynamic = "force-dynamic"

export default async function AppLayout({
    children,
}: {
    children: React.ReactNode
}) {
    const user = await requireAuth()
    const profile = await prisma.userProfile.findUnique({
        where: { userId: user.id },
        select: { avatarUrl: true },
    })

    // Calls are only for the two whitelisted people; the list itself never reaches the client.
    const dmPeerId = getDmPeerId(user.id)
    let callPeerName: string | null = null
    if (dmPeerId) {
        const peer = await prisma.user.findUnique({
            where: { id: dmPeerId },
            select: { name: true, profile: { select: { displayName: true } } },
        })
        if (peer) callPeerName = peer.profile?.displayName?.trim() || peer.name
    }

    const shell = (
        <div className="flex h-[100dvh] bg-background text-foreground">
            {/* Desktop sidebar */}
            <DesktopSidebar userName={user.name} avatarUrl={profile?.avatarUrl || null} showMessages={canUseDm(user.id)} />

            {/* Main content area */}
            <div className="flex flex-col flex-1 min-w-0">
                {/* Top bar */}
                <TopBar userName={user.name} avatarUrl={profile?.avatarUrl || null} />

                {/* Page content */}
                <main className="flex-1 overflow-y-auto p-4 pb-20 md:pb-4 max-w-2xl mx-auto w-full">
                    {children}
                </main>

                {/* Mobile bottom nav */}
                <BottomNav />

                {/* Mobile AI floating button */}
                <AIFloatingButton />

                {/* Sync push subscription to DB on every app load */}
                <PushSubscriber />
            </div>
        </div>
    )

    return callPeerName ? (
        <CallProvider meId={user.id} peerName={callPeerName}>
            {shell}
        </CallProvider>
    ) : (
        shell
    )
}
