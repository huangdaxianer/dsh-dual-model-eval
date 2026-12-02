/** Own one candidate Agent whose durable permission root is its Git worktree. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  appendDelegatedPolicyOverrides, applyChildComposition, captureDelegatedPolicyOverrides,
  childSessionMeta, resolveChildAgentOptions, resolveChildDepth,
} from '@deepseek-ai/dsh-subagent'

interface CandidateOptions {
  readonly id: SessionId
  readonly cwd: string
  readonly parent: Agent
  readonly route: AgentOptions
  readonly signal: AbortSignal
  readonly prompt: string
  readonly instruction: string
}

/** Run to quiescence without changing the parent Session's working directory or permissions. */
export async function runIsolatedCandidate(ctx: Context, options: CandidateOptions): Promise<void> {
  const { id, cwd, parent, route, signal, prompt, instruction } = options
  signal.throwIfAborted()
  const depth = resolveChildDepth(parent, 1)
  const delegated = captureDelegatedPolicyOverrides(parent)
  const handle = await ctx.agents.create({
    sessionId: id,
    meta: { ...childSessionMeta(parent, depth, false), cwd },
    agentOptions: resolveChildAgentOptions(parent, route, depth),
    signal,
    setup: async (scope, child) => {
      appendDelegatedPolicyOverrides(child.session, delegated)
      await applyChildComposition(scope, parent, { persona: instruction })
    },
  })
  const child = handle.agent
  const cancel = () => { child.cancel({ kind: 'parent' }) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    child.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
    await child.whenIdle()
  } finally {
    signal.removeEventListener('abort', cancel)
    await handle.dispose()
  }
}
