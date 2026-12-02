import type {
  ConversationNodeContext, ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { comparisonEvent } from '../types.ts'
import type {
  DualEvalModelRoute, DualEvalRunStatus, DualEvalToolEvidence, DualEvalWorkerEvidence,
  DualEvalWorkerMetrics, DualEvalWorkerProgress,
} from '../types.ts'

export interface DualEvalWorkerProgressSnapshot {
  readonly childSessionId: string
  readonly elapsedMs: number
  readonly metrics: DualEvalWorkerMetrics
  readonly tools: readonly DualEvalToolEvidence[]
  readonly toolsTruncated: boolean
}

export interface DualEvalWorkerSnapshot {
  readonly route: DualEvalModelRoute
  readonly started: boolean
  readonly startedAt?: number
  readonly progress?: DualEvalWorkerProgressSnapshot
  readonly evidence?: DualEvalWorkerEvidence
}

export interface DualEvalRunSnapshot {
  readonly runId: string
  readonly task: string
  readonly repository: string
  readonly baseCommit: string
  readonly artifactDirectory: string
  readonly startedAt: number
  readonly status: 'running' | DualEvalRunStatus
  readonly elapsedMs?: number
  readonly worktreesKept: boolean
  readonly cleanupErrors: readonly string[]
  readonly error?: string
  readonly adopted?: { readonly index: number; readonly commit: string }
  readonly workers: readonly DualEvalWorkerSnapshot[]
}

interface RunState {
  readonly runId: string
  readonly task: string
  readonly repository: string
  readonly baseCommit: string
  readonly artifactDirectory: string
  readonly startedAt: number
  readonly status: 'running' | DualEvalRunStatus
  readonly elapsedMs?: number
  readonly worktreesKept: boolean
  readonly cleanupErrors: readonly string[]
  readonly error?: string
  readonly adopted?: { readonly index: number; readonly commit: string }
  readonly workers: ReadonlyMap<number, DualEvalWorkerSnapshot>
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** One durable multi-model comparison run rendered inside the ordinary Chat flow. */
    'dual-eval-run': DualEvalRunSnapshot
  }
}

function buildSnapshot(state: RunState): DualEvalRunSnapshot {
  return {
    runId: state.runId,
    task: state.task,
    repository: state.repository,
    baseCommit: state.baseCommit,
    artifactDirectory: state.artifactDirectory,
    startedAt: state.startedAt,
    status: state.status,
    ...(state.elapsedMs === undefined ? {} : { elapsedMs: state.elapsedMs }),
    worktreesKept: state.worktreesKept,
    cleanupErrors: state.cleanupErrors,
    ...(state.error === undefined ? {} : { error: state.error }),
    ...(state.adopted === undefined ? {} : { adopted: state.adopted }),
    workers: [...state.workers.values()].sort((left, right) => left.route.index - right.route.index),
  }
}

function mergeProgress(
  current: DualEvalWorkerProgressSnapshot | undefined,
  next: DualEvalWorkerProgress,
): DualEvalWorkerProgressSnapshot {
  let tools = next.tools ?? current?.tools ?? []
  const changedTool = next.tool
  if (changedTool !== undefined) {
    const index = tools.findIndex(tool => tool.callId === changedTool.callId)
    tools = index < 0
      ? [...tools, changedTool]
      : tools.map((tool, candidate) => candidate === index ? changedTool : tool)
  }
  return {
    childSessionId: next.childSessionId,
    elapsedMs: next.elapsedMs,
    metrics: next.metrics,
    tools,
    toolsTruncated: next.toolsTruncated,
  }
}

export const dualEvalRunDefinition: ConversationNodeDefinition<RunState> = {
  kind: 'dual-eval-run',
  target: 'chat',
  match: (input) => {
    const event = comparisonEvent(input)
    if (event.type === 'dual-eval/run-start') return { id: event.data.runId, role: 'start' }
    if (event.type === 'dual-eval/worker-start'
      || event.type === 'dual-eval/worker-progress'
      || event.type === 'dual-eval/worker-end'
      || event.type === 'dual-eval/run-end'
      || event.type === 'dual-eval/adopted') {
      return { id: event.data.runId, role: 'update' }
    }
    return null
  },
  start: (_context, match) => {
    const event = comparisonEvent(match.event)
    if (event.type !== 'dual-eval/run-start') throw new Error('dual-eval run started without run-start')
    return {
      runId: event.data.runId,
      task: event.data.task,
      repository: event.data.repository,
      baseCommit: event.data.baseCommit,
      artifactDirectory: event.data.artifactDirectory,
      startedAt: event.time,
      status: 'running',
      worktreesKept: false,
      cleanupErrors: [],
      workers: new Map(event.data.models.map(route => [route.index, { route, started: false }])),
    }
  },
  update: (context, match) => {
    const state = context.state
    const event = comparisonEvent(match.event)
    if (event.type === 'dual-eval/worker-start') {
      const workers = new Map(state.workers)
      workers.set(event.data.model.index, {
        route: event.data.model,
        started: true,
        startedAt: event.time,
      })
      return { ...state, workers }
    }
    if (event.type === 'dual-eval/worker-progress') {
      const workers = new Map(state.workers)
      const index = event.data.progress.index
      const current = workers.get(index)
      if (current === undefined) return state
      workers.set(index, {
        ...current,
        started: true,
        progress: mergeProgress(current.progress, event.data.progress),
      })
      return { ...state, workers }
    }
    if (event.type === 'dual-eval/worker-end') {
      const workers = new Map(state.workers)
      const index = event.data.evidence.index
      const previous = workers.get(index)
      workers.set(index, {
        route: event.data.evidence,
        started: true,
        ...(previous?.startedAt === undefined ? {} : { startedAt: previous.startedAt }),
        evidence: event.data.evidence,
      })
      return { ...state, workers }
    }
    if (event.type === 'dual-eval/run-end') {
      return {
        ...state,
        status: event.data.status,
        elapsedMs: event.data.elapsedMs,
        worktreesKept: event.data.worktreesKept,
        cleanupErrors: event.data.cleanupErrors,
        ...(event.data.error === undefined ? {} : { error: event.data.error }),
      }
    }
    if (event.type === 'dual-eval/adopted') {
      return {
        ...state,
        adopted: { index: event.data.index, commit: event.data.commit },
      }
    }
    return state
  },
  buildViewNode: (context: ConversationNodeContext<RunState>): ChatConversationViewNode | null => {
    if (context.state === undefined || context.start === undefined) return null
    return {
      key: context.key,
      kind: 'dual-eval-run',
      id: context.id,
      target: 'chat',
      anchorSeq: context.start.event.seq,
      location: context.start.location,
      visibility: 'visible',
      groupTree: 'turn',
      data: buildSnapshot(context.state),
    }
  },
}
