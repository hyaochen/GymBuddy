import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { removePushSubscription, savePushSubscription } from '@/lib/push-scheduler'
import { parsePushSubscriptionInput } from '@/lib/push-endpoint'

export const runtime = 'nodejs'

// POST /api/push/subscribe
// Body: { subscription: PushSubscriptionJSON, oldEndpoint?: string }
//
// `oldEndpoint` is sent by sw.js's `pushsubscriptionchange` handler when the
// browser rotates the endpoint — we purge the dead row so DB doesn't accumulate
// zombie subscriptions over months of rotation. It only selects the caller's own
// old row to delete, so it is not subject to the endpoint allowlist.
export async function POST(req: NextRequest) {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object') {
        return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }

    const { subscription, oldEndpoint } = body as { subscription?: unknown; oldEndpoint?: unknown }
    const parsed = parsePushSubscriptionInput(subscription)
    if (!parsed) {
        return NextResponse.json({ error: 'Invalid subscription' }, { status: 400 })
    }

    if (typeof oldEndpoint === 'string' && oldEndpoint && oldEndpoint !== parsed.endpoint) {
        await removePushSubscription(user.id, oldEndpoint)
    }

    await savePushSubscription(user.id, parsed)
    return NextResponse.json({ ok: true })
}
