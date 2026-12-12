export type CallType = 'audio' | 'video'
export type CallResult = 'completed' | 'missed' | 'rejected' | 'cancelled' | 'busy'

export const CALL_TYPES: readonly CallType[] = ['audio', 'video']
export const CALL_RESULTS: readonly CallResult[] = ['completed', 'missed', 'rejected', 'cancelled', 'busy']

export function isCallType(v: unknown): v is CallType {
    return v === 'audio' || v === 'video'
}

/** m:ss, or h:mm:ss from one hour up. */
export function formatCallDuration(totalSec: number): string {
    const sec = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0))
    const h = Math.floor(sec / 3600)
    const m = Math.floor((sec % 3600) / 60)
    const s = sec % 60
    const ss = String(s).padStart(2, '0')
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`
    return `${m}:${ss}`
}

export interface CallRecordInfo {
    type: CallType
    result: CallResult
    durationSec: number
}

/** The line shown in the middle of the chat for a call record. */
export function formatCallRecord(info: CallRecordInfo): string {
    const label = info.type === 'video' ? '視訊通話' : '語音通話'
    switch (info.result) {
        case 'completed':
            return `${label} ${formatCallDuration(info.durationSec)}`
        case 'missed':
            return '未接來電'
        case 'rejected':
            return '已拒接'
        case 'cancelled':
            return '已取消'
        case 'busy':
            return '對方忙線'
        default:
            return label
    }
}
