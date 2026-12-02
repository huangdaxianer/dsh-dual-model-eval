/** Browser half: model-seat takeover, comparison submission, and inline evidence. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ISessions, SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ComposerBlocks, SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { DualEvalFilePreview, DualEvalModelRoute } from '../types.ts'
import { ComparisonAdoptionGate, requiresComparisonAdoption } from './adoption-gate.ts'
import { ComparisonRunNode, type ComparisonRunInjected } from './ComparisonView.tsx'
import { ComparisonMenuExtension } from './ComparisonMenuExtension.tsx'
import { dualEvalRunDefinition } from './comparison-view-model.ts'
import { en, NS, zh, type DualEvalKey } from './locales.ts'
import { ComparisonSelectionRuntime } from './selection-runtime.ts'
import type { ComparisonMenuInjected } from './slots.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Multi-model comparison selector and evidence view copy. */
    dualEval: DualEvalKey
  }
}

const MAX_MODELS = 4
const RUNNING_BLOCK_OWNER = 'dsh-dual-model-eval-running'

type ComposerBlock = Parameters<ComposerBlocks['set']>[1]
type Submit = (...args: [...Parameters<SessionInput['submit']>, allowEmpty?: boolean]) => void

function encodeRequest(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

function transportError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const FILES_ENDPOINT = '/dual-model-eval-files'

async function postJson<T>(path: string, value: unknown): Promise<T> {
  const response = await fetch(`${FILES_ENDPOINT}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  })
  const payload = await response.json() as { error?: unknown } & T
  if (!response.ok) {
    throw new Error(typeof payload.error === 'string' ? payload.error : `HTTP ${String(response.status)}`)
  }
  return payload
}

async function downloadCandidate(value: unknown): Promise<void> {
  const download = await postJson<{ url: string; filename: string }>('prepare', value)
  const anchor = document.createElement('a')
  anchor.href = download.url
  anchor.download = download.filename
  anchor.hidden = true
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}

/** Coordinate the plugin's blocks with the built-in single-owner composer API. */
function ownedBlocks(blocks: ComposerBlocks) {
  const original = blocks.set
  const bySession = new Map<SessionId, Map<string, ComposerBlock>>()
  const setFor = (sessionId: SessionId, owner: string, block: ComposerBlock | undefined): void => {
    let owners = bySession.get(sessionId)
    if (owners === undefined) {
      owners = new Map()
      bySession.set(sessionId, owners)
    }
    if (block === undefined) owners.delete(owner)
    else owners.set(owner, block)
    if (owners.size === 0) bySession.delete(sessionId)
    original.call(blocks, sessionId, [...owners.values()].at(-1))
  }
  blocks.set = (sessionId, block) => { setFor(sessionId, 'legacy', block) }
  return {
    setFor,
    dispose: () => {
      blocks.set = original
      for (const [sessionId, owners] of bySession) original.call(blocks, sessionId, owners.get('legacy'))
      bySession.clear()
    },
  }
}

function markEngaged(session: unknown): void {
  const compatible = session as { handleBlank?: (blank: boolean) => void }
  compatible.handleBlank?.(false)
}

/** Wrap only the Session input facade. The host still owns ordinary command submission. */
function comparisonSubmission(
  ctx: ClientContext,
  sessions: ISessions,
  comparison: ComparisonSelectionRuntime,
  blocks: ReturnType<typeof ownedBlocks>,
  t: TranslateNS<'dualEval'>,
) {
  const restores = new Map<SessionId, { binding: SessionBinding; restore: () => void }>()

  const attach = (binding: SessionBinding): void => {
    const { sessionId } = binding
    if (restores.get(sessionId)?.binding === binding) return
    restores.get(sessionId)?.restore()
    const input = ctx.conversation.input.for(binding.ctx)
    const original = input.submit as Submit
    const wasOwn = Object.hasOwn(input, 'submit')
    input.submit = (...args: Parameters<Submit>): void => {
      const selected = comparison.storeFor(sessionId).getSnapshot()
      const snapshot = input.state.getSnapshot()
      if (!selected.enabled || snapshot.phase !== 'plain' || snapshot.draft.trimStart().startsWith('/')) {
        original.call(input, ...args)
        return
      }
      if (selected.submitting) {
        input.notify('error', t('submit.busy'))
        return
      }
      if (requiresComparisonAdoption(binding)) {
        input.notify('error', t('submit.adoptRequired'))
        return
      }
      if (snapshot.draft.trim() === '' && snapshot.attachmentIds.length === 0) return
      if (snapshot.attachmentIds.length > 0) {
        input.notify('error', t('submit.images'))
        return
      }
      if (selected.selected.length < 2) {
        input.notify('error', t('submit.minimum'))
        return
      }
      if (selected.selected.length > MAX_MODELS) {
        input.notify('error', t('submit.maximum'))
        return
      }
      const text = snapshot.draft
      const models: DualEvalModelRoute[] = selected.selected.map((choice, index) => ({ index, ...choice }))
      const line = `/compare-models ${encodeRequest({ version: 1, runId: crypto.randomUUID(), task: text, models })}`
      markEngaged(binding.session)
      comparison.setSubmitting(sessionId, true)
      blocks.setFor(sessionId, RUNNING_BLOCK_OWNER, { reason: t('submit.busy') })
      input.setDraft('')
      void execute(ctx, sessionId, line).catch((error: unknown) => {
        if (input.state.getSnapshot().draft === '') input.setDraft(text)
        input.notify('error', t('submit.transport', { message: transportError(error) }))
      }).finally(() => {
        comparison.setSubmitting(sessionId, false)
        blocks.setFor(sessionId, RUNNING_BLOCK_OWNER, undefined)
      })
    }
    restores.set(sessionId, { binding, restore: () => {
      if (wasOwn) input.submit = original
      else delete (input as Partial<SessionInput>).submit
    } })
  }

  const stop = sessions.list.subscribe(() => {
    for (const [id, entry] of restores) {
      if (sessions.binding(id) === entry.binding) continue
      entry.restore()
      restores.delete(id)
    }
  })
  return { attach, dispose: () => {
    stop()
    for (const { restore } of restores.values()) restore()
    restores.clear()
  } }
}

async function execute(ctx: ClientContext, sessionId: SessionId, line: string): Promise<void> {
  const result = await ctx.remote.commands.execute(sessionId, line, [])
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  if (result.value === undefined) throw new Error('Comparison command is unavailable')
  if (result.value.result.kind === 'error') throw new Error(result.value.result.text)
}

export const inject = [
  'slots', 'locale', 'sessions', 'remote', 'remote.commands', 'conversation', 'uiConversation',
  'modelDirectories',
]

/** Mount the comparison UI, compatibility seams, and durable result cards. */
export function apply(ctx: ClientContext): void {
  const comparison = new ComparisonSelectionRuntime(MAX_MODELS)
  const sessions = ctx.get('sessions') as unknown as ISessions
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-dual-model-eval: dictionaries')
  ctx.effect(() => ctx.uiConversation.events.register(dualEvalRunDefinition), 'dsh-dual-model-eval: event definition')

  const blocks = ownedBlocks(ctx.conversation.blocks)
  ctx.effect(() => () => { blocks.dispose() }, 'dsh-dual-model-eval: composer block compatibility')

  const adoptionGate = new ComparisonAdoptionGate(sessions, blocks, () => t('submit.adoptRequired'))
  ctx.effect(() => adoptionGate.start(), 'dsh-dual-model-eval: adoption composer gate')
  const submission = comparisonSubmission(ctx, sessions, comparison, blocks, t)
  ctx.effect(() => submission.dispose, 'dsh-dual-model-eval: composer submission')

  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'dual-eval-run',
    locale: NS,
    inject: (sessionId: SessionId): ComparisonRunInjected => ({
      adopt: (runId, index) => execute(ctx, sessionId,
        `/compare-models-adopt ${encodeRequest({ version: 1, runId, index })}`),
      previewFile: request => postJson<DualEvalFilePreview>('preview', request),
      downloadFile: request => downloadCandidate({ ...request, kind: 'file' }),
      downloadWorkspace: request => downloadCandidate({ ...request, kind: 'workspace' }),
    }),
  }, ComparisonRunNode))

  ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
    name: 'conversation.input.model.options',
    id: 'dual-model-eval',
    locale: NS,
    inject: (sessionId: SessionId): ComparisonMenuInjected => {
      const directory = ctx.modelDirectories.directoryFor(sessionId)
      return {
        directory: directory.store,
        comparison: comparison.storeFor(sessionId),
        maxModels: MAX_MODELS,
        load: () => { void directory.load().catch(() => {}) },
        setEnabled: (enabled) => {
          const binding = sessions.binding(sessionId)
          if (binding === undefined) return
          if (enabled) submission.attach(binding)
          comparison.setEnabled(sessionId, enabled, directory.store.getSnapshot())
        },
        toggleChoice: (choice) => { comparison.toggleChoice(sessionId, choice) },
      }
    },
  }, ComparisonMenuExtension))
}

export { dualEvalRunDefinition } from './comparison-view-model.ts'
export { ComparisonAdoptionGate, requiresComparisonAdoption } from './adoption-gate.ts'
export type { DualEvalRunSnapshot, DualEvalWorkerSnapshot } from './comparison-view-model.ts'
export { ComparisonSelectionRuntime, choicesOf } from './selection-runtime.ts'
export type { ComparisonChoice, ComparisonSelectionState } from './selection-runtime.ts'
