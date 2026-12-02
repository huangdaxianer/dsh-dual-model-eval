import type { ISessions, SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { comparisonEvent } from '../types.ts'

const BLOCK_OWNER = 'ui-dual-model-eval'

interface ComposerBlockFace {
  setFor(sessionId: SessionId, owner: string, block: { readonly reason: string } | undefined): void
}

/** Check the latest settled run in the loaded durable history. */
export function requiresComparisonAdoption(binding: SessionBinding): boolean {
  const entries = binding.eventSource.getSnapshot().entries
  const adopted = new Set<string>()
  let currentRun: string | undefined
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry?.type !== 'event') continue
    const event = comparisonEvent(entry.event)
    if (event.type === 'dual-eval/adopted') adopted.add(event.data.runId)
    if (event.type === 'dual-eval/run-end' && currentRun === undefined) {
      if (event.data.status !== 'completed' || adopted.has(event.data.runId)) return false
      currentRun = event.data.runId
    }
    if (event.type === 'dual-eval/run-start' && (currentRun === undefined || event.data.runId === currentRun)) return false
    if (event.type === 'dual-eval/worker-end' && currentRun !== undefined && event.data.runId === currentRun) {
      const { evidence } = event.data
      if (evidence.stopReason === 'completed' && evidence.error === undefined) return true
    }
  }
  return false
}

/** Keeps each listed session's composer block in sync with its latest comparison run. */
export class ComparisonAdoptionGate {
  private readonly sessionStops = new Map<SessionId, () => void>()
  private listStop: (() => void) | undefined

  constructor(
    private readonly sessions: ISessions,
    private readonly blocks: ComposerBlockFace,
    private readonly reason: () => string,
  ) {}

  /** Begin observing the list and every listed session. */
  start(): () => void {
    this.reconcile()
    this.listStop = this.sessions.list.subscribe(() => { this.reconcile() })
    return () => { this.dispose() }
  }

  private reconcile(): void {
    const ids = new Set<SessionId>(this.sessions.list.getSnapshot().ids)
    for (const sessionId of ids) {
      if (this.sessionStops.has(sessionId)) continue
      const binding = this.sessions.binding(sessionId)
      if (binding === undefined) continue
      const publish = (): void => {
        this.blocks.setFor(
          sessionId,
          BLOCK_OWNER,
          requiresComparisonAdoption(binding) ? { reason: this.reason() } : undefined,
        )
      }
      publish()
      this.sessionStops.set(sessionId, binding.eventSource.subscribe(publish))
    }
    for (const [sessionId, stop] of this.sessionStops) {
      if (ids.has(sessionId)) continue
      stop()
      this.blocks.setFor(sessionId, BLOCK_OWNER, undefined)
      this.sessionStops.delete(sessionId)
    }
  }

  private dispose(): void {
    this.listStop?.()
    this.listStop = undefined
    for (const [sessionId, stop] of this.sessionStops) {
      stop()
      this.blocks.setFor(sessionId, BLOCK_OWNER, undefined)
    }
    this.sessionStops.clear()
  }
}
