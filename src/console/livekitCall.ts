/** Browser helper for a LiveKit WebRTC test call (mic in, agent audio out). */

import { Room, RoomEvent, Track } from 'livekit-client'

export type LivekitStatus = { ok: boolean; configured: boolean; playground?: string }
export type LivekitToken = {
  ok: boolean
  url: string
  token: string
  roomName: string
  tenantId: string
  identity: string
  expiresIn: number
  playground?: string
  error?: string
  hint?: string
}

export async function fetchLivekitStatus(signal?: AbortSignal): Promise<LivekitStatus> {
  const r = await fetch('/api/v1/livekit/status', { credentials: 'same-origin', headers: { accept: 'application/json' }, signal })
  if (!r.ok) return { ok: false, configured: false }
  const j = (await r.json()) as LivekitStatus
  return { ok: Boolean(j.ok), configured: Boolean(j.configured), playground: j.playground }
}

export async function mintLivekitToken(tenantId: string): Promise<LivekitToken> {
  const r = await fetch('/api/v1/livekit/token', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ tenantId }),
  })
  const j = (await r.json().catch(() => ({}))) as LivekitToken
  if (!r.ok || !j.ok || !j.token || !j.url) {
    return { ok: false, url: '', token: '', roomName: '', tenantId, identity: '', expiresIn: 0, error: j.error || 'could not start a live call', hint: j.hint }
  }
  return j
}

export async function connectLiveKitRoom(url: string, token: string): Promise<Room> {
  const room = new Room({ adaptiveStream: true, dynacast: true })
  room.on(RoomEvent.TrackSubscribed, (track) => {
    if (track.kind !== Track.Kind.Audio) return
    const el = track.attach()
    el.dataset.livekitAudio = '1'
    el.autoplay = true
    el.setAttribute('playsinline', 'true')
    el.style.position = 'absolute'
    el.style.width = '0'
    el.style.height = '0'
    el.style.opacity = '0'
    document.body.appendChild(el)
    void el.play().catch(() => {})
  })
  room.on(RoomEvent.TrackUnsubscribed, (track) => {
    for (const el of track.detach()) el.remove()
  })
  await room.connect(url, token)
  await room.localParticipant.setMicrophoneEnabled(true)
  return room
}

export async function disconnectLiveKitRoom(room: Room | null): Promise<void> {
  if (!room) return
  await room.disconnect()
  document.querySelectorAll('[data-livekit-audio]').forEach((el) => el.remove())
}
