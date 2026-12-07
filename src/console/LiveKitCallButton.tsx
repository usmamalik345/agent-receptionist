import { Phone, PhoneOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Room } from 'livekit-client'
import { RoomEvent } from 'livekit-client'
import { connectLiveKitRoom, disconnectLiveKitRoom, fetchLivekitStatus, mintLivekitToken } from './livekitCall'

type Phase = 'loading' | 'unavailable' | 'ready' | 'connecting' | 'connected' | 'waiting'

export function LiveKitCallButton({ tenantId }: { tenantId: string }) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [note, setNote] = useState<string | null>(null)
  const [roomName, setRoomName] = useState<string | null>(null)
  const [playground, setPlayground] = useState('https://agents-playground.livekit.io/')
  const roomRef = useRef<Room | null>(null)

  useEffect(() => {
    const ctl = new AbortController()
    void fetchLivekitStatus(ctl.signal)
      .then((s) => {
        if (s.playground) setPlayground(s.playground)
        if (s.configured) setPhase('ready')
        else {
          setPhase('unavailable')
          setNote('Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET, then run npm run agent:dev.')
        }
      })
      .catch(() => {
        setPhase('unavailable')
        setNote('Live call needs the API server (npm run dev:platform or npm run dev:all).')
      })
    return () => {
      ctl.abort()
      void disconnectLiveKitRoom(roomRef.current)
      roomRef.current = null
    }
  }, [])

  useEffect(() => {
    void disconnectLiveKitRoom(roomRef.current)
    roomRef.current = null
    setRoomName(null)
    setPhase((p) => (p === 'connected' || p === 'waiting' || p === 'connecting' ? 'ready' : p))
  }, [tenantId])

  async function start() {
    setNote(null)
    setPhase('connecting')
    try {
      const minted = await mintLivekitToken(tenantId)
      if (!minted.ok) {
        setPhase(minted.hint ? 'unavailable' : 'ready')
        setNote(minted.hint || minted.error || 'Could not start a live call.')
        return
      }
      const room = await connectLiveKitRoom(minted.url, minted.token)
      roomRef.current = room
      setRoomName(minted.roomName)
      const hasAgent = [...room.remoteParticipants.values()].length > 0
      setPhase(hasAgent ? 'connected' : 'waiting')
      room.on(RoomEvent.ParticipantConnected, () => setPhase('connected'))
      room.on(RoomEvent.Disconnected, () => {
        roomRef.current = null
        setRoomName(null)
        setPhase('ready')
      })
    } catch (e) {
      setPhase('ready')
      setNote(e instanceof Error ? e.message : 'Could not connect the live call.')
    }
  }

  async function stop() {
    await disconnectLiveKitRoom(roomRef.current)
    roomRef.current = null
    setRoomName(null)
    setPhase('ready')
  }

  const live = phase === 'connecting' || phase === 'connected' || phase === 'waiting'
  const disabled = phase === 'loading' || phase === 'unavailable' || phase === 'connecting'

  // Public production demo has no LiveKit server: hide the dev-only button instead of showing setup hints to visitors.
  if (import.meta.env.PROD && (phase === 'unavailable' || phase === 'loading')) return null

  return (
    <div className="lk-call">
      <button
        type="button"
        className={`btn ${live ? 'acc' : ''}`}
        onClick={() => void (live ? stop() : start())}
        disabled={disabled}
        aria-pressed={live}
        title={phase === 'unavailable' ? (note ?? 'LiveKit is not configured') : 'Live WebRTC call through LiveKit'}
      >
        {live ? <PhoneOff size={13} /> : <Phone size={13} />}
        {phase === 'connecting' ? 'Connecting…' : phase === 'waiting' ? 'Waiting for agent' : live ? 'End live call' : 'Live call (LiveKit)'}
      </button>
      {phase === 'unavailable' && note && <span className="lk-note">{note}</span>}
      {phase === 'waiting' && (
        <span className="lk-note">Connected. Start the worker with npm run agent:dev if it is not already running.</span>
      )}
      {phase === 'connected' && roomName && (
        <span className="lk-note">Live · speak into your mic · room {roomName}</span>
      )}
      {(phase === 'ready' || phase === 'connected' || phase === 'waiting') && (
        <a className="lk-note" href={playground} target="_blank" rel="noreferrer">Agents Playground</a>
      )}
      {phase === 'ready' && note && <span className="lk-note" style={{ color: 'var(--warn)' }}>{note}</span>}
    </div>
  )
}
