/**
 * Ringtone built with Web Audio (no audio file). Browsers, iOS above all, only let audio start after a
 * user gesture. If the context cannot run we fall back to vibration and the full-screen UI alone.
 */
type AudioCtor = typeof AudioContext

function getCtor(): AudioCtor | null {
    if (typeof window === 'undefined') return null
    const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor }
    return w.AudioContext ?? w.webkitAudioContext ?? null
}

export class Ringtone {
    private ctx: AudioContext | null = null
    private timer: ReturnType<typeof setInterval> | null = null

    /** Call from any user gesture so a later incoming call may play sound. */
    unlock(): void {
        const Ctor = getCtor()
        if (!Ctor) return
        try {
            if (!this.ctx) this.ctx = new Ctor()
            if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined)
        } catch {
            // no audio available
        }
    }

    start(): void {
        if (this.timer) return
        this.unlock()
        const cycle = () => {
            this.vibrate()
            this.beep(0, 440, 0.35)
            this.beep(0.45, 480, 0.35)
        }
        cycle()
        this.timer = setInterval(cycle, 2200)
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
        try {
            navigator.vibrate?.(0)
        } catch {
            // best effort
        }
    }

    private vibrate(): void {
        try {
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate([400, 200, 400])
        } catch {
            // vibration is optional
        }
    }

    private beep(offset: number, freq: number, dur: number): void {
        const ctx = this.ctx
        if (!ctx || ctx.state !== 'running') return
        try {
            const osc = ctx.createOscillator()
            const gain = ctx.createGain()
            osc.type = 'sine'
            osc.frequency.value = freq
            const t0 = ctx.currentTime + offset
            gain.gain.setValueAtTime(0.0001, t0)
            gain.gain.exponentialRampToValueAtTime(0.25, t0 + 0.03)
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
            osc.connect(gain).connect(ctx.destination)
            osc.start(t0)
            osc.stop(t0 + dur + 0.05)
        } catch {
            // ignore audio failures
        }
    }
}
