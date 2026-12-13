"use client"

import { ArrowLeft, Ellipsis, ImagePlus, Phone, SendHorizontal, Smile, Video } from "lucide-react"
import { COVER_ID, hidePrivacyCover } from "@/lib/dm-privacy-cover"

/**
 * Always in the DOM, hidden. It is shown synchronously (see dm-privacy-cover.ts) when the page goes to
 * the background or after the phone sits idle. It carries only the fake look: the alias, an empty
 * conversation and an empty composer. A tap brings the real chat back; there is no real content in here.
 * The display style is a constant, so React never rewrites what the helpers set.
 */
export default function DmPrivacyCover({ peerName }: { peerName: string }) {
    return (
        <div
            id={COVER_ID}
            data-testid="dm-privacy-cover"
            style={{ display: "none" }}
            onClick={hidePrivacyCover}
            className="fixed inset-0 z-[300] cursor-pointer bg-background"
        >
            <div className="flex h-full flex-col md:hidden">
                <div className="flex flex-shrink-0 items-center gap-2 border-b border-border bg-background px-3 py-2">
                    <span className="p-2 -ml-1 text-muted-foreground"><ArrowLeft className="h-5 w-5" /></span>
                    <span className="flex-1 min-w-0 truncate font-semibold">{peerName}</span>
                    <span className="p-2"><Phone className="h-5 w-5" /></span>
                    <span className="p-2"><Video className="h-5 w-5" /></span>
                    <span className="p-2 text-muted-foreground"><Ellipsis className="h-5 w-5" /></span>
                </div>
                <div className="flex-1 min-h-0 px-3 py-3">
                    <p className="py-10 text-center text-sm text-muted-foreground">還沒有對話，打聲招呼吧</p>
                </div>
                <div className="flex flex-shrink-0 items-end gap-2 border-t border-border bg-background px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom,0px))]">
                    <span className="p-2 text-muted-foreground"><ImagePlus className="h-5 w-5" /></span>
                    <span className="p-2 text-muted-foreground"><Smile className="h-5 w-5" /></span>
                    <span className="flex-1 min-h-[42px] rounded-xl border border-input px-3 py-2 text-base leading-6 text-muted-foreground">輸入訊息</span>
                    <span className="p-2 text-muted-foreground"><SendHorizontal className="h-4 w-4" /></span>
                </div>
            </div>
            <div
                className="hidden h-full md:block"
                style={{
                    backgroundImage:
                        "linear-gradient(to right, #d4d4d8 1px, transparent 1px), linear-gradient(to bottom, #d4d4d8 1px, transparent 1px)",
                    backgroundSize: "100px 24px",
                    backgroundColor: "#ffffff",
                }}
            />
        </div>
    )
}
