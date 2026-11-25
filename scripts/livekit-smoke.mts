/**
 * Live smoke: start (or reuse) the LiveKit worker, join a tenant room as a
 * scripted participant, wait for the greeting TTS audio. Never prints secrets.
 *
 *   set -a; . /path/to/livekit.env; set +a
 *   npx tsx scripts/livekit-smoke.mts
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { Room, RoomEvent, TrackKind } from '@livekit/rtc-node'
import { mintLivekitToken, readLivekitConfig } from '../server/livekit/token.ts'

const secrets = [process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET].filter((s): s is string => Boolean(s))
function redact(line: string): string {
  let out = line
  for (const s of secrets) out = out.split(s).join('[redacted]')
  return out
}

function log(msg: string, fields: Record<string, unknown> = {}) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), msg, ...fields }) + '\n')
}

async function waitFor(ms: number, pred: () => boolean, tick = 200): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (pred()) return true
    await new Promise((r) => setTimeout(r, tick))
  }
  return pred()
}


async function main() {
  const cfg = readLivekitConfig()
  if (!cfg) {
    log('skip', { reason: 'LIVEKIT_* not set' })
    process.exit(0)
  }
  log('env_ok', { url_host: new URL(cfg.url.replace(/^ws/, 'http')).host })

  const lines: string[] = []
  let registered = false
  const child: ChildProcess = spawn('npm', ['run', 'agent:dev'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  const onData = (buf: Buffer) => {
    for (const raw of buf.toString().split(/\r?\n/)) {
      if (!raw) continue
      const line = redact(raw)
      lines.push(line)
      if (/worker_platform_ready|worker_starting|registered|registering worker|connected to livekit|agent server started|starting worker|livekit_job_ready/i.test(line)) {
        if (/registered|worker_platform_ready|agent server started|starting worker|connected to livekit/i.test(line)) registered = true
      }
    }
  }
  child.stdout?.on('data', onData)
  child.stderr?.on('data', onData)

  const ready = await waitFor(90_000, () => registered || (child.exitCode != null && child.exitCode !== 0))
  if (child.exitCode != null && child.exitCode !== 0) {
    log('worker_exited', { code: child.exitCode, tail: lines.slice(-15) })
    process.exit(1)
  }
  if (!ready && !registered) {
    // Some CLI builds log little; if the process is still up after the wait, try joining anyway.
    log('worker_no_ready_log', { still_running: child.exitCode == null, tail: lines.slice(-15) })
  } else {
    log('worker_ready', { registered })
  }

  const minted = await mintLivekitToken(cfg, {
    tenantId: 'erth-abu-dhabi',
    identity: 'smoke-bot',
    roomName: `erth-abu-dhabi-smoke-${Date.now().toString(36)}`,
  })
  log('token_minted', { room: minted.roomName, identity: minted.identity })

  const room = new Room()
  let firstAudioMs: number | null = null
  let participantMs: number | null = null
  const t0 = Date.now()
  room.on(RoomEvent.ParticipantConnected, () => {
    if (participantMs == null) participantMs = Date.now() - t0
  })
  room.on(RoomEvent.TrackSubscribed, (track) => {
    if (track.kind === TrackKind.KIND_AUDIO && firstAudioMs == null) firstAudioMs = Date.now() - t0
  })

  try {
    await room.connect(minted.url, minted.token)
    log('participant_joined', { room: minted.roomName })
    const ok = await waitFor(45_000, () => firstAudioMs != null)
    const remotes = room.remoteParticipants.size
    log('smoke_result', {
      ok: Boolean(ok && firstAudioMs != null),
      remote_participants: remotes,
      participant_connected_ms: participantMs,
      greeting_audio_ms: firstAudioMs,
      note: 'greeting_audio_ms is connect -> first remote audio (agent TTS). Per-turn STT/TTFA is logged by the worker on spoken turns.',
    })
    // Give the worker a moment to log livekit_job_ready, then print redacted matching lines.
    await waitFor(8_000, () => lines.some((l) => /livekit_job_ready/.test(l)))
    const interesting = lines.filter((l) => /livekit_|worker_|ttfa|error|Error|registered/i.test(l)).slice(-20)
    log('worker_log_tail', { lines: interesting })
    log('worker_still_running', { running: child.exitCode == null, exit_code: child.exitCode })
    try {
      writeFileSync('/tmp/livekit-worker-smoke.log', lines.join('\n') + '\n', { mode: 0o600 })
    } catch { /* best-effort, no secrets should be in lines */ }
    if (!ok) process.exitCode = 2
  } finally {
    // Do not await room.disconnect(): rtc-node can block the event loop so timers never fire.
    const pid = child.pid
    if (pid) {
      try { process.kill(-pid, 'SIGTERM') } catch { try { child.kill('SIGTERM') } catch { /* already gone */ } }
      try { process.kill(-pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* already gone */ } }
    }
    process.exit(process.exitCode ?? 0)
  }
}

main().catch((e) => {
  process.stderr.write(`smoke failed: ${e instanceof Error ? e.message : String(e)}\n`)
  process.exit(1)
})
