/**
 * The Agents SDK skips generateReply (and preemptive generation) unless
 * `this.llm instanceof LLM`. Replies still come from Agent.llmNode / the
 * platform orchestrator — this class only satisfies that type check.
 */
import { llm } from '@livekit/agents'
import type { ChatContext } from '@livekit/agents'
import { DEFAULT_API_CONNECT_OPTIONS, type APIConnectOptions } from '@livekit/agents'

class EmptyLlmStream extends llm.LLMStream {
  protected async run(): Promise<void> {
    // no tokens — Agent.llmNode yields the orchestrator reply
  }
}

export class PlatformLlmPlaceholder extends llm.LLM {
  label(): string {
    return 'platform-orchestrator'
  }

  override get model(): string {
    return 'platform'
  }

  override get provider(): string {
    return 'platform'
  }

  chat({
    chatCtx,
    toolCtx,
    connOptions = DEFAULT_API_CONNECT_OPTIONS,
  }: {
    chatCtx: ChatContext
    toolCtx?: unknown
    connOptions?: APIConnectOptions
  }): llm.LLMStream {
    return new EmptyLlmStream(this, { chatCtx, toolCtx: toolCtx as never, connOptions })
  }
}

/** Short first yield so TTS can start while the orchestrator / Groq call is still running. */
export const VOICE_ACK = 'Sure, let me check.'
