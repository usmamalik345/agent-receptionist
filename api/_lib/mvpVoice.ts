/**
 * Voice helpers for the multi-tenant AI receptionist MVP (Level 1: web voice call mode).
 *
 *  STT: Groq Whisper (whisper-large-v3-turbo) with the existing Groq key.
 *  TTS: Microsoft Edge neural voice (en-US-AvaNeural) over WebSocket, primary; Gemini TTS
 *       (gemini-3.8-flash-lite-tts) with the existing GEMINI_API_KEY as the server-side fallback.
 *       The browser's own speechSynthesis is the last, client-side fallback.
 */
import WebSocket from 'ws'

type FetchLike = typeof fetch

// ---------------------------------------------------------------- keys
export function groqKey(env: Record<string, string | undefined> = process.env): string {
  if (env.GROQ_API_KEY) return env.GROQ_API_KEY
  if ((env.LLM_PROVIDER ?? '').toLowerCase() === 'groq' && env.LLM_API_KEY) return env.LLM_API_KEY
  if ((env.FALLBACK_LLM_PROVIDER ?? '').toLowerCase() === 'groq' && env.FALLBACK_LLM_API_KEY) return env.FALLBACK_LLM_API_KEY
  return ''
}

// ---------------------------------------------------------------- STT
export const STT_MODEL = 'whisper-large-v3-turbo'
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024
const AUDIO_EXT: Record<string, string> = {
  'audio/webm': 'webm', 'video/webm': 'webm', 'audio/mp4': 'mp4', 'video/mp4': 'mp4', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a',
  'audio/wav': 'wav', 'audio/wave': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'application/ogg': 'ogg', 'audio/flac': 'flac',
}

export function audioExt(mime: string): string | null {
  return AUDIO_EXT[mime.toLowerCase().split(';')[0].trim()] ?? null
}

export interface DecodedAudio { bytes: Buffer; mime: string; ext: string }

/** Accepts raw base64 or a data: URL. */
export function decodeAudio(input: unknown, mimeHint: unknown): DecodedAudio | { error: string } {
  if (typeof input !== 'string' || !input.trim()) return { error: 'missing_audio' }
  let mime = typeof mimeHint === 'string' ? mimeHint : ''
  let b64 = input.trim()
  const dm = b64.match(/^data:([^;,]+)[^,]*,/)
  if (dm) { mime = mime || dm[1]; b64 = b64.slice(dm[0].length) }
  b64 = b64.replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) return { error: 'bad_audio' }
  const bytes = Buffer.from(b64.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
  if (bytes.length < 200) return { error: 'audio_too_short' }
  if (bytes.length > MAX_AUDIO_BYTES) return { error: 'audio_too_large' }
  const base = (mime || 'audio/webm').split(';')[0].trim().toLowerCase()
  const ext = audioExt(base)
  if (!ext) return { error: 'unsupported_audio_type' }
  return { bytes, mime: base, ext }
}

export async function transcribe(audio: DecodedAudio, f: FetchLike, key: string, language?: string): Promise<{ text: string; language?: string }> {
  const form = new FormData()
  form.append('model', STT_MODEL)
  form.append('response_format', 'verbose_json')
  form.append('temperature', '0')
  if (language && /^[a-z]{2}$/.test(language)) form.append('language', language)
  form.append('file', new Blob([new Uint8Array(audio.bytes)], { type: audio.mime }), `speech.${audio.ext}`)
  const res = await f('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`stt_http_${res.status}`)
  const j = (await res.json()) as { text?: string; language?: string }
  return { text: String(j.text ?? '').trim(), language: j.language }
}

// ---------------------------------------------------------------- spoken text
/** Make a receptionist reply safe to read aloud: no markdown, links, emojis or list markers. */
export function speakable(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|www\.)[^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+|www\.\S+/g, 'our booking page')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')
    .replace(/[*_#`~>|]+/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/\.\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

// ---------------------------------------------------------------- Edge neural TTS
const EDGE_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
const EDGE_WSS = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
const EDGE_COPYRIGHT = 'Copyright (C) Microsoft Corporation. All rights reserved.'
export const EDGE_VOICE = 'en-US-AvaNeural'

const SWAP_FIRST_WORD = { swappedWord: 0xef0569fb, swappedSum: 0x76f50f34, swappedProduct: 0xc3efea97 }
const SWAP_SECOND_WORD = { swappedWord: 0xc31713db, swappedSum: 0x1881ce3c, swappedProduct: 0x35bd1ec9 }
const MIX_FIRST_WORD = [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83]
const MIX_SECOND_WORD = [0xa27416f5, 0xd38396ff, 0x7c932b89, 0xbfa49f69]
const swapHalves = (v: number) => ((v << 16) | (v >>> 16)) >>> 0
const upperHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase()

function swapTerm(word: number, key: number, m: { swappedWord: number; swappedSum: number; swappedProduct: number }): number {
  const sum = Math.imul(word, key) + Math.imul(swapHalves(word), m.swappedWord)
  const product = Math.imul(swapHalves(sum), m.swappedSum) >>> 0
  return (Math.imul(swapHalves(product), m.swappedProduct) + product) >>> 0
}
function swapAndMultiply(value: number, ms: number[]): number {
  for (const m of ms) value = Math.imul(swapHalves(value), m) >>> 0
  return value
}

/** Sec-MS-GEC v2 (same algorithm as msedge-tts 2.1.1). */
async function secMsGec(): Promise<string> {
  const ticks = Math.floor(Date.now() / 1000) + 11644473600
  const windowsTicks = (ticks - (ticks % 300)) * 10000000
  const message = new TextEncoder().encode(EDGE_COPYRIGHT + `${windowsTicks}${EDGE_TOKEN}`)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', message))
  const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength)
  const k1 = (view.getUint32(0, true) | 1) >>> 0
  const k2 = (view.getUint32(4, true) | 1) >>> 0
  const padded = new Uint8Array(Math.ceil(message.length / 8) * 8)
  padded.set(message)
  const words = new DataView(padded.buffer)
  let swapSum = 0, lastSwap = 0, mix = 0, mixSum = 0
  for (let o = 0; o < padded.length; o += 8) {
    const w1 = words.getUint32(o, true)
    const w2 = words.getUint32(o + 4, true)
    const s1 = swapTerm(w1, k1, SWAP_FIRST_WORD)
    lastSwap = swapTerm(w2, k2, SWAP_SECOND_WORD)
    swapSum = (swapSum + s1 + lastSwap) >>> 0
    mix = swapAndMultiply(Math.imul(mix + w1, k1), MIX_FIRST_WORD)
    mixSum = (mixSum + mix) >>> 0
    mix = swapAndMultiply(Math.imul(mix + w2, k2), MIX_SECOND_WORD)
    mixSum = (mixSum + mix) >>> 0
  }
  const checksum = new Uint8Array(8)
  const cv = new DataView(checksum.buffer)
  cv.setUint32(0, lastSwap ^ mix, true)
  cv.setUint32(4, swapSum ^ mixSum, true)
  return `${upperHex(checksum)}-${upperHex(digest)}`
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const hexId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

export async function edgeTts(text: string, timeoutMs = 9000, voice = EDGE_VOICE): Promise<Buffer> {
  const gec = await secMsGec()
  const url = `${EDGE_WSS}?TrustedClientToken=${EDGE_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=2-143.0.3650.96&ConnectionId=${hexId()}`
  return await new Promise<Buffer>((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
      },
    })
    const chunks: Buffer[] = []
    let done = false
    const finish = (err?: Error) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { ws.close() } catch { /* ignore */ }
      if (err) reject(err)
      else if (!chunks.length) reject(new Error('edge_empty'))
      else resolve(Buffer.concat(chunks))
    }
    const timer = setTimeout(() => finish(new Error('edge_timeout')), timeoutMs)
    ws.on('unexpected-response', (_req, res) => finish(new Error(`edge_http_${res.statusCode}`)))
    ws.on('error', (e) => finish(new Error(`edge_error_${(e as Error).message.slice(0, 60)}`)))
    ws.on('close', () => finish(new Error('edge_closed_early')))
    ws.on('open', () => {
      ws.send('Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}')
      const name = voice.replace(/^en-US-/, '')
      const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US"><voice name="Microsoft Server Speech Text to Speech Voice (en-US, ${name})"><prosody pitch="+0Hz" rate="+0%" volume="+0%">${xmlEscape(text)}</prosody></voice></speak>`
      ws.send(`X-RequestId:${hexId()}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n${ssml}`)
    })
    ws.on('message', (data, isBinary) => {
      const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer)
      if (isBinary) {
        if (buf.length < 2) return
        const headerLen = buf.readUInt16BE(0)
        const header = buf.subarray(2, 2 + headerLen).toString('utf8')
        if (/Path:audio/i.test(header)) chunks.push(buf.subarray(2 + headerLen))
        return
      }
      if (/Path:turn\.end/i.test(buf.toString('utf8'))) finish()
    })
  })
}

// ---------------------------------------------------------------- Gemini TTS fallback
export const GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts'

export async function geminiTts(text: string, f: FetchLike, key: string): Promise<Buffer> {
  const res = await f(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TTS_MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`gemini_tts_http_${res.status}`)
  const j = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> } }> }
  const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData
  if (!part?.data) throw new Error('gemini_tts_empty')
  const raw = Buffer.from(part.data, 'base64')
  if (raw.subarray(0, 4).toString('latin1') === 'RIFF') return raw
  const rate = Number(part.mimeType?.match(/rate=(\d+)/)?.[1] ?? 24000)
  return pcmToWav(raw, rate)
}

export function pcmToWav(pcm: Buffer, sampleRate: number, channels = 1, bits = 16): Buffer {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12)
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22); h.writeUInt32LE(sampleRate, 24)
  h.writeUInt32LE(sampleRate * channels * bits / 8, 28); h.writeUInt16LE(channels * bits / 8, 32); h.writeUInt16LE(bits, 34)
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

export interface TtsResult { audio: Buffer; contentType: string; engine: string; ms: number }

export async function synthesize(text: string, f: FetchLike, edge: (t: string) => Promise<Buffer> = edgeTts): Promise<TtsResult> {
  const t0 = Date.now()
  if (process.env.MVP_EDGE_TTS_DISABLED !== '1') {
    try {
      const audio = await edge(text)
      return { audio, contentType: 'audio/mpeg', engine: `edge-neural:${EDGE_VOICE}`, ms: Date.now() - t0 }
    } catch (e) {
      console.error(JSON.stringify({ ev: 'mvp_tts_edge_error', error: (e instanceof Error ? e.message : String(e)).slice(0, 120) }))
    }
  }
  const gkey = process.env.GEMINI_API_KEY || ((process.env.LLM_PROVIDER ?? '').toLowerCase() === 'gemini' ? process.env.LLM_API_KEY : '') || ''
  if (gkey) {
    const audio = await geminiTts(text, f, gkey)
    return { audio, contentType: 'audio/wav', engine: `gemini-tts:${GEMINI_TTS_MODEL}`, ms: Date.now() - t0 }
  }
  throw new Error('tts_unavailable')
}
