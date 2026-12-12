import type { CallResult, CallType } from '@/lib/call-format'

/** Client-side call state machine: idle -> calling/ringing -> connecting -> in-call -> ended -> idle. */
export type CallPhase = 'idle' | 'calling' | 'ringing' | 'connecting' | 'in-call' | 'ended'

export interface CallUiState {
    phase: CallPhase
    role: 'caller' | 'callee' | null
    type: CallType | null
    callId: string | null
    /** caller only: the other phone has started ringing */
    peerRinging: boolean
    notice: string | null
    connectedAt: number | null
}

export const INITIAL_CALL_STATE: CallUiState = {
    phase: 'idle',
    role: null,
    type: null,
    callId: null,
    peerRinging: false,
    notice: null,
    connectedAt: null,
}

export type CallAction =
    | { type: 'START'; callType: CallType }
    | { type: 'CALL_ID'; callId: string }
    | { type: 'INCOMING'; callId: string; callType: CallType }
    | { type: 'PEER_RINGING' }
    | { type: 'ACCEPTED' }
    | { type: 'CONNECTED'; at: number }
    | { type: 'ENDED'; notice: string | null }
    | { type: 'RESET' }

/** Pure transition function. Illegal transitions return the same state object. */
export function reduceCall(state: CallUiState, action: CallAction): CallUiState {
    switch (action.type) {
        case 'START':
            if (state.phase !== 'idle') return state
            return { ...INITIAL_CALL_STATE, phase: 'calling', role: 'caller', type: action.callType }
        case 'CALL_ID':
            if (state.phase === 'idle' || state.phase === 'ended') return state
            return { ...state, callId: action.callId }
        case 'INCOMING':
            if (state.phase !== 'idle') return state
            return { ...INITIAL_CALL_STATE, phase: 'ringing', role: 'callee', type: action.callType, callId: action.callId }
        case 'PEER_RINGING':
            if (state.phase !== 'calling') return state
            return { ...state, peerRinging: true }
        case 'ACCEPTED':
            if (state.phase !== 'calling' && state.phase !== 'ringing') return state
            return { ...state, phase: 'connecting' }
        case 'CONNECTED':
            if (state.phase !== 'connecting') return state
            return { ...state, phase: 'in-call', connectedAt: action.at }
        case 'ENDED':
            if (state.phase === 'idle' || state.phase === 'ended') return state
            return { ...state, phase: 'ended', notice: action.notice }
        case 'RESET':
            if (state.phase !== 'ended') return state
            return INITIAL_CALL_STATE
        default:
            return state
    }
}

/** What the person sees when the server ends a call. */
export function endedNotice(result: CallResult | string, role: 'caller' | 'callee' | null): string | null {
    switch (result) {
        case 'completed':
            return '通話結束'
        case 'rejected':
            return role === 'callee' ? '已拒接' : '對方已拒接'
        case 'cancelled':
            return role === 'callee' ? '對方已取消' : '已取消'
        case 'missed':
            return role === 'callee' ? '未接來電' : '對方未接聽'
        case 'busy':
            return '對方忙線中'
        default:
            return '通話結束'
    }
}

export function describeMediaError(err: unknown): string {
    const name = err instanceof Error ? err.name : typeof err === 'object' && err && 'name' in err ? String((err as { name: unknown }).name) : ''
    switch (name) {
        case 'NotAllowedError':
        case 'SecurityError':
            return '沒有麥克風或鏡頭權限，請到瀏覽器或系統設定允許後再試'
        case 'NotFoundError':
        case 'OverconstrainedError':
            return '找不到麥克風或鏡頭'
        case 'NotReadableError':
        case 'AbortError':
            return '麥克風或鏡頭正被其他程式使用'
        case 'UnsupportedError':
            return '此瀏覽器或連線不支援通話'
        default:
            return '無法取得麥克風或鏡頭'
    }
}
