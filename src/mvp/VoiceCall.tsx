import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarCheck, MessageSquare, Mic, MicOff, PhoneOff, Send, Hand } from 'lucide-react'

export interface Citation { id: string; title: string; sourceType: string; snippet: string }
export interface CallTenant { slug: string; name: string }
import CallOutcomeCard, { type CallOutcome } from './CallOutcomeCard'
import './saas.css'
export interface CallTurn { id: string; role: 'user' | 'assistant'; text: string; citations?: Citation[]; handoff?: boolean; leadCaptured?: boolean; callOutcome?: CallOutcome | null }

type CallState = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'handoff' | 'ended' | 'error'

const LABELS: Record<CallState, string> = {
  connecting: 'Connecting', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', handoff: 'Passed to team', ended: 'Call ended', error: 'Microphone unavailable',
}
const BARS = 28
const SILENCE_MS = 1500
const MAX_TURN_MS = 20_000
const NO_SPEECH_MS = 12_000

function pickMime(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    try { if (MediaRecorder.isTypeSupported(m)) return m } catch { /* ignore */ }
  }
  return ''
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`

export default function VoiceCall({ tenant, visitorId, embed, onClose, onBook }: {
  tenant: CallTenant
  visitorId: string
  embed: boolean
  onClose: (turns: CallTurn[], conversationId: string | null) => void
  onBook: () => void
}) {
  const [state, setState] = useState<CallState>('connecting')
  const [seconds, setSeconds] = useState(0)
  const [turns, setTurns] = useState<CallTurn[]>([])
  const [muted, setMuted] = useState(false)
  const [hint, setHint] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(0.06))
  const [heardSpeech, setHeardSpeech] = useState(false)

  const stateRef = useRef<CallState>('connecting')
  const mutedRef = useRef(false)
  const endedRef = useRef(false)
  const streamRef = useRef<MediaStream | null>(null)
  const ctxRef = useRef<AudioContext | null>(null)
  const micAnalyser = useRef<AnalyserNode | null>(null)
  const outAnalyser = useRef<AnalyserNode | null>(null)
  const audioEl = useRef<HTMLAudioElement | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const chunks = useRef<Blob[]>([])
  const recMime = useRef('')
  const raf = useRef<number>(0)
  const turnTimer = useRef<number>(0)
  const convId = useRef<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const playResolve = useRef<(() => void) | null>(null)
  const gen = useRef(0) // invalidates in-flight turns after interrupt / end
  const turnsRef = useRef<CallTurn[]>([])
  const transcriptRef = useRef<HTMLDivElement>(null)
  const startedAt = useRef(Date.now())

  const setS = (s: CallState) => { stateRef.current = s; setState(s) }
  const addTurn = (t: CallTurn) => { turnsRef.current = [...turnsRef.current, t]; setTurns(turnsRef.current) }

  // ---- audio playback (neural TTS from the server, browser voice as last fallback) ----
  const stopPlayback = useCallback(() => {
    const a = audioEl.current
    if (a) { a.onended = null; a.onerror = null; a.pause(); a.removeAttribute('src'); a.load() }
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
    playResolve.current?.()
    playResolve.current = null
  }, [])

  const ensureCtx = () => {
    if (!ctxRef.current) {
      const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (C) ctxRef.current = new C()
    }
    if (ctxRef.current?.state === 'suspended') void ctxRef.current.resume()
    return ctxRef.current
  }

  const speakFallback = (text: string) => new Promise<void>((resolve) => {
    if (typeof speechSynthesis === 'undefined') { resolve(); return }
    const u = new SpeechSynthesisUtterance(text)
    u.rate = 1
    u.onend = () => resolve()
    u.onerror = () => resolve()
    playResolve.current = resolve
    speechSynthesis.cancel()
    speechSynthesis.speak(u)
  })

  const playBlob = (blob: Blob) => new Promise<void>((resolve) => {
    const a = audioEl.current ?? new Audio()
    audioEl.current = a
    const ctx = ensureCtx()
    if (ctx && !outAnalyser.current) {
      try {
        const src = ctx.createMediaElementSource(a)
        const an = ctx.createAnalyser()
        an.fftSize = 256
        src.connect(an)
        an.connect(ctx.destination)
        outAnalyser.current = an
      } catch { /* analyser is cosmetic */ }
    }
    const url = URL.createObjectURL(blob)
    const done = () => { URL.revokeObjectURL(url); playResolve.current = null; resolve() }
    playResolve.current = done
    a.onended = done
    a.onerror = done
    a.src = url
    a.play().catch(done)
  })

  const say = async (text: string, myGen: number) => {
    if (endedRef.current || myGen !== gen.current) return
    setS('speaking')
    let blob: Blob | null = null
    try {
      const r = await fetch('/api/mvp?action=tts', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: tenant.slug, text }), signal: abortRef.current?.signal,
      })
      if (r.ok && (r.headers.get('content-type') ?? '').startsWith('audio/')) blob = await r.blob()
    } catch { /* aborted or network */ }
    if (endedRef.current || myGen !== gen.current) return
    if (blob && blob.size > 0) await playBlob(blob)
    else await speakFallback(text)
  }

  // ---- listening (MediaRecorder + silence detection) ----
  const stopRecorder = (send: boolean) => {
    window.clearTimeout(turnTimer.current)
    const rec = recorder.current
    recorder.current = null
    if (!rec) return
    rec.onstop = null
    const finish = () => {
      const blob = new Blob(chunks.current, { type: rec.mimeType || recMime.current || 'audio/webm' })
      chunks.current = []
      if (send && !endedRef.current) void handleUtterance(blob)
    }
    if (rec.state !== 'inactive') {
      rec.addEventListener('stop', finish, { once: true })
      try { rec.stop() } catch { finish() }
    } else finish()
  }

  const startListening = useCallback(() => {
    if (endedRef.current || !streamRef.current) return
    setHeardSpeech(false)
    setS('listening')
    if (mutedRef.current) { setHint('Microphone is muted. Tap unmute to talk.'); return }
    setHint('')
    if (recorder.current) return
    const mime = recMime.current
    let rec: MediaRecorder
    try { rec = mime ? new MediaRecorder(streamRef.current, { mimeType: mime }) : new MediaRecorder(streamRef.current) } catch {
      setS('error'); setErrorMsg('Recording is not supported in this browser. Please switch to chat.'); return
    }
    chunks.current = []
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.current.push(e.data) }
    recorder.current = rec
    rec.start(250)
    turnTimer.current = window.setTimeout(() => { if (recorder.current === rec) stopRecorder(true) }, MAX_TURN_MS)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function handleUtterance(blob: Blob) {
    const myGen = ++gen.current
    if (blob.size < 1200) { startListening(); return }
    setS('thinking')
    setHint('')
    const ac = new AbortController()
    abortRef.current = ac
    try {
      const audio = await blobToBase64(blob)
      const r = await fetch('/api/mvp?action=stt', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug: tenant.slug, audio, mimeType: (blob.type || 'audio/webm').split(';')[0] }), signal: ac.signal,
      })
      const j = await r.json().catch(() => ({}))
      if (myGen !== gen.current || endedRef.current) return
      if (!r.ok || !j.ok) throw new Error(j.message || 'Speech recognition failed')
      const text = String(j.text ?? '').trim()
      if (!text || j.speech === false) {
        setHint("Sorry, I didn't catch that. Could you say it again?")
        startListening()
        window.setTimeout(() => setHint((h) => (h.startsWith('Sorry') ? '' : h)), 3500)
        return
      }
      addTurn({ id: crypto.randomUUID(), role: 'user', text })
      const cr = await fetch('/api/mvp?action=chat', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug: tenant.slug, text, conversationId: convId.current, visitorId, channel: 'voice' }), signal: ac.signal,
      })
      const cj = await cr.json().catch(() => ({}))
      if (myGen !== gen.current || endedRef.current) return
      if (!cr.ok || !cj.ok) throw new Error(cj.message || 'The receptionist could not answer')
      convId.current = cj.conversationId
      addTurn({ id: crypto.randomUUID(), role: 'assistant', text: cj.reply, citations: cj.citations ?? [], handoff: Boolean(cj.handoff), leadCaptured: Boolean(cj.leadCaptured), callOutcome: cj.callOutcome ?? null })
      await say(cj.reply, myGen)
      if (myGen !== gen.current || endedRef.current) return
      if (cj.handoff) {
        setS('handoff')
        window.setTimeout(() => { if (!endedRef.current && stateRef.current === 'handoff') startListening() }, 1400)
      } else startListening()
    } catch (e) {
      if (myGen !== gen.current || endedRef.current || (e instanceof DOMException && e.name === 'AbortError')) return
      setHint('Sorry, something went wrong. Please try again.')
      startListening()
    }
  }

  // ---- level meter + silence detection loop ----
  useEffect(() => {
    const buf = new Uint8Array(128)
    let noise = 0.012
    let speechStart = 0
    let lastVoice = 0
    let listenStart = 0
    let voicedMs = 0
    let lastT = performance.now()
    let wasListening = false
    const loop = () => {
      raf.current = requestAnimationFrame(loop)
      const now = performance.now()
      const dt = now - lastT
      lastT = now
      const st = stateRef.current
      const an = st === 'speaking' ? outAnalyser.current : st === 'listening' && !mutedRef.current ? micAnalyser.current : null
      let rms = 0
      const next: number[] = []
      if (an) {
        an.getByteTimeDomainData(buf)
        let sum = 0
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v }
        rms = Math.sqrt(sum / buf.length)
        const bins = new Uint8Array(an.frequencyBinCount)
        an.getByteFrequencyData(bins)
        for (let b = 0; b < BARS; b++) {
          const idx = Math.floor((b / BARS) * bins.length * 0.7)
          next.push(Math.max(0.06, Math.min(1, bins[idx] / 190)))
        }
      } else {
        for (let b = 0; b < BARS; b++) next.push(0.06 + (st === 'thinking' ? 0.05 * Math.abs(Math.sin(now / 300 + b / 2)) : 0))
      }
      setLevels(next)

      if (st !== 'listening' || mutedRef.current || !recorder.current) { wasListening = false; return }
      if (!wasListening) { wasListening = true; listenStart = now; speechStart = 0; voicedMs = 0; lastVoice = now }
      const threshold = Math.max(0.025, noise * 2.6)
      if (rms > threshold) {
        voicedMs += dt
        lastVoice = now
        if (!speechStart && voicedMs > 180) { speechStart = now; setHeardSpeech(true) }
      } else {
        noise = noise * 0.95 + rms * 0.05
        if (!speechStart) voicedMs = Math.max(0, voicedMs - dt)
      }
      if (speechStart && now - lastVoice > SILENCE_MS) stopRecorder(true)
      else if (!speechStart && now - listenStart > NO_SPEECH_MS) setHint((h) => h || 'Take your time. Speak when you are ready, or tap "Send now" after speaking.')
    }
    raf.current = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---- call timer ----
  useEffect(() => {
    const id = window.setInterval(() => { if (!endedRef.current) setSeconds(Math.floor((Date.now() - startedAt.current) / 1000)) }, 500)
    return () => window.clearInterval(id)
  }, [])

  useEffect(() => { transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight, behavior: 'smooth' }) }, [turns, hint])

  const cleanup = useCallback(() => {
    endedRef.current = true
    gen.current++
    abortRef.current?.abort()
    stopPlayback()
    window.clearTimeout(turnTimer.current)
    const rec = recorder.current
    recorder.current = null
    if (rec && rec.state !== 'inactive') { rec.onstop = null; try { rec.stop() } catch { /* ignore */ } }
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    void ctxRef.current?.close().catch(() => undefined)
    ctxRef.current = null
  }, [stopPlayback])

  // ---- start the call ----
  useEffect(() => {
    let cancelled = false
    // Defer the start so React StrictMode's dev-only mount/unmount/mount does not open two calls.
    const startTimer = window.setTimeout(() => { void begin() }, 0)
    async function begin() {
    endedRef.current = false
    startedAt.current = Date.now()
    ;(async () => {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        setS('error')
        setErrorMsg('Voice calls need microphone recording, which this browser does not support. You can keep chatting instead.')
        return
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return }
        streamRef.current = stream
        recMime.current = pickMime()
        const ctx = ensureCtx()
        if (ctx) {
          const src = ctx.createMediaStreamSource(stream)
          const an = ctx.createAnalyser()
          an.fftSize = 256
          src.connect(an)
          micAnalyser.current = an
        }
      } catch (e) {
        const name = e instanceof DOMException ? e.name : ''
        setS('error')
        setErrorMsg(name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Microphone access was blocked. Allow the microphone for this site in your browser settings to use voice calls, or continue in chat.'
          : name === 'NotFoundError' ? 'No microphone was found on this device. You can continue in chat.' : 'The microphone could not be started. You can continue in chat.')
        return
      }
      const greeting = `Hi, thanks for calling ${tenant.name}. How can I help you today?`
      addTurn({ id: crypto.randomUUID(), role: 'assistant', text: greeting })
      const myGen = ++gen.current
      await say(greeting, myGen)
      if (!cancelled && myGen === gen.current && !endedRef.current) startListening()
    })()
    }
    return () => { cancelled = true; window.clearTimeout(startTimer); cleanup() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function interrupt() {
    gen.current++
    abortRef.current?.abort()
    stopPlayback()
    startListening()
  }

  function sendNow() {
    if (stateRef.current === 'listening' && recorder.current) stopRecorder(true)
  }

  function toggleMute() {
    const m = !mutedRef.current
    mutedRef.current = m
    setMuted(m)
    streamRef.current?.getAudioTracks().forEach((t) => { t.enabled = !m })
    if (m) { stopRecorder(false); if (stateRef.current === 'listening') setHint('Microphone is muted. Tap unmute to talk.') }
    else if (stateRef.current === 'listening') startListening()
  }

  function endCall() {
    cleanup()
    setS('ended')
    onClose(turnsRef.current, convId.current)
  }

  const live = state !== 'ended' && state !== 'error'

  return (
    <div className="vc" data-embed={embed} role="dialog" aria-label={`Voice call with ${tenant.name}`}>
      <div className="vc-head">
        <div className="vc-who">
          <span className="vc-avatar">{tenant.name.slice(0, 1).toUpperCase()}</span>
          <div><strong>{tenant.name}</strong><span>AI voice receptionist</span></div>
        </div>
        <div className="vc-status-wrap">
          <span className={`vc-status s-${state}`} role="status"><i /> {LABELS[state]}</span>
          <span className="vc-timer" aria-label="Call duration">{fmt(seconds)}</span>
        </div>
      </div>

      {state === 'error' ? (
        <div className="vc-error">
          <MicOff size={34} />
          <p>{errorMsg}</p>
          <button type="button" className="mv-btn mv-btn-primary" onClick={() => onClose([], null)}><MessageSquare size={16} /> Continue in chat</button>
        </div>
      ) : (
        <>
          <div className={`vc-wave s-${state}`} aria-hidden>
            {levels.map((l, i) => <i key={i} style={{ transform: `scaleY(${l.toFixed(3)})` }} />)}
          </div>

          <div className="vc-transcript" ref={transcriptRef} aria-live="polite">
            {turns.map((t) => (
              <div key={t.id} className={`vc-turn ${t.role}`}>
                <span className="vc-role">{t.role === 'user' ? 'You' : 'Receptionist'}</span>
                <p>{t.text}</p>
                {t.role === 'assistant' && (t.citations?.length || t.handoff || t.leadCaptured) ? (
                  <div className="mv-meta">
                    {t.citations?.map((c) => <span key={c.id} className="mv-cite" title={c.snippet}>Source: {c.title}</span>)}
                    {t.handoff && <span className="mv-handoff">Passed to the team</span>}
                    {t.leadCaptured && <span className="mv-lead-ok">✓ Request saved for the team</span>}
                  </div>
                ) : null}
                {t.role === 'assistant' && <CallOutcomeCard outcome={t.callOutcome} />}
              </div>
            ))}
            {state === 'thinking' && <div className="vc-turn assistant"><span className="vc-role">Receptionist</span><p className="mv-typing" aria-label="Thinking"><i /><i /><i /></p></div>}
            {hint && <p className="vc-hint">{hint}</p>}
          </div>

          <div className="vc-controls">
            <button type="button" className="vc-ctl" onClick={toggleMute} aria-pressed={muted} disabled={!live}>
              {muted ? <MicOff size={20} /> : <Mic size={20} />}<span>{muted ? 'Unmute' : 'Mute'}</span>
            </button>
            {state === 'speaking' || state === 'thinking' ? (
              <button type="button" className="vc-ctl vc-ctl-main" onClick={interrupt} disabled={!live}>
                <Hand size={20} /><span>Interrupt / Speak</span>
              </button>
            ) : (
              <button type="button" className="vc-ctl vc-ctl-main" onClick={sendNow} disabled={state !== 'listening' || muted}>
                <Send size={20} /><span>{heardSpeech ? 'Send now' : 'Tap to speak / Send'}</span>
              </button>
            )}
            <button type="button" className="vc-ctl" onClick={onBook} disabled={!live}>
              <CalendarCheck size={20} /><span>Book / Callback</span>
            </button>
            <button type="button" className="vc-ctl" onClick={endCall} disabled={!live}>
              <MessageSquare size={20} /><span>Switch to chat</span>
            </button>
            <button type="button" className="vc-ctl vc-ctl-end" onClick={endCall}>
              <PhoneOff size={20} /><span>End call</span>
            </button>
          </div>
        </>
      )}
    </div>
  )
}
