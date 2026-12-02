/** Package-owned durable multi-model comparison lifecycle invariants. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { comparisonEvent } from './types.ts'

type InvariantFailure = (message: string) => never

interface RunTrace {
  ended: boolean
  adopted?: number
  readonly workers: Map<number, 'pending' | 'running' | 'ended'>
}

type Trace = Map<string, RunTrace>

function owned(event: SessionEvent): boolean {
  return event.type.startsWith('dual-eval/')
}

function record(event: SessionEvent, fail: InvariantFailure): Record<string, unknown> {
  const data: unknown = event.data
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    fail(`${event.type} data must be an object`)
  }
  return data as Record<string, unknown>
}

function stringId(value: unknown, label: string, fail: InvariantFailure): string {
  if (typeof value !== 'string' || value.length === 0) fail(`${label} must be a non-empty string`)
  return value
}

function indexOf(value: unknown, label: string, fail: InvariantFailure): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(`${label} must be a non-negative safe integer`)
  return value as number
}

function openRun(trace: Trace, runId: string, event: SessionEvent, fail: InvariantFailure): RunTrace {
  const run = trace.get(runId)
  if (run === undefined) fail(`${event.type} has no matching run-start for ${runId}`)
  if (run.ended) fail(`${event.type} appears after run-end for ${runId}`)
  return run
}

function applyEvent(trace: Trace, event: SessionEvent, fail: InvariantFailure): void {
  const data = record(event, fail)
  const runId = stringId(data.runId, `${event.type} runId`, fail)
  if (event.type === 'dual-eval/run-start') {
    if (trace.has(runId)) fail(`dual-eval/run-start repeats ${runId}`)
    if (!Array.isArray(data.models) || data.models.length < 2) fail('dual-eval/run-start requires at least two models')
    const workers = new Map<number, 'pending' | 'running' | 'ended'>()
    for (const model of data.models) {
      if (typeof model !== 'object' || model === null) fail('dual-eval/run-start model must be an object')
      const index = indexOf((model as Record<string, unknown>).index, 'dual-eval model index', fail)
      if (workers.has(index)) fail(`dual-eval/run-start repeats model index ${String(index)}`)
      workers.set(index, 'pending')
    }
    trace.set(runId, { ended: false, workers })
    return
  }
  const known = trace.get(runId)
  if (event.type === 'dual-eval/adopted') {
    if (known === undefined) fail(`dual-eval/adopted has no matching run-start for ${runId}`)
    if (!known.ended) fail(`dual-eval/adopted appears before run-end for ${runId}`)
    const index = indexOf(data.index, 'dual-eval adopted index', fail)
    if (known.workers.get(index) !== 'ended') fail(`dual-eval/adopted has no completed worker index ${String(index)}`)
    if (known.adopted !== undefined && known.adopted !== index) fail(`dual-eval run ${runId} was already adopted`)
    known.adopted = index
    return
  }
  const run = openRun(trace, runId, event, fail)
  if (event.type === 'dual-eval/worker-start') {
    if (typeof data.model !== 'object' || data.model === null) fail('dual-eval/worker-start model must be an object')
    const index = indexOf((data.model as Record<string, unknown>).index, 'dual-eval worker index', fail)
    if (run.workers.get(index) !== 'pending') fail(`dual-eval/worker-start has invalid state for index ${String(index)}`)
    run.workers.set(index, 'running')
    return
  }
  if (event.type === 'dual-eval/worker-progress') {
    if (typeof data.progress !== 'object' || data.progress === null) {
      fail('dual-eval/worker-progress progress must be an object')
    }
    const index = indexOf((data.progress as Record<string, unknown>).index, 'dual-eval worker index', fail)
    if (run.workers.get(index) !== 'running') {
      fail(`dual-eval/worker-progress has no running worker index ${String(index)}`)
    }
    return
  }
  if (event.type === 'dual-eval/worker-end') {
    if (typeof data.evidence !== 'object' || data.evidence === null) fail('dual-eval/worker-end evidence must be an object')
    const index = indexOf((data.evidence as Record<string, unknown>).index, 'dual-eval worker index', fail)
    if (run.workers.get(index) !== 'running') fail(`dual-eval/worker-end has no open worker index ${String(index)}`)
    run.workers.set(index, 'ended')
    return
  }
  if (event.type === 'dual-eval/run-end') {
    if (data.status !== 'completed' && data.status !== 'cancelled' && data.status !== 'error') {
      fail(`dual-eval/run-end status ${String(data.status)} is invalid`)
    }
    if (data.status === 'completed') {
      const incomplete = [...run.workers].filter(([, state]) => state !== 'ended').map(([index]) => index)
      if (incomplete.length > 0) fail(`completed dual-eval run leaves workers ${incomplete.join(', ')} incomplete`)
    }
    run.ended = true
    return
  }
  fail(`unknown dual-eval event type ${event.type}`)
}

/** Check persisted comparison ordering without attaching to the removed invariants service. */
export function validateComparisonLog(events: readonly SessionEvent[]): void {
  const trace: Trace = new Map()
  const fail: InvariantFailure = message => { throw new Error(message) }
  for (const input of events) {
    const event = comparisonEvent(input)
    if (owned(event)) applyEvent(trace, event, fail)
  }
}
