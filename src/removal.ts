import { randomUUID } from 'node:crypto'
import { cleanupProtectionReason } from './completion.js'
import type {
  AgentLike,
  BatchRemovalResult,
  CleanupProtectionReason,
  CompletedTreeCleanupResult,
  ContextNotice,
  HostContext,
  ProtectedTree,
  RemoveRequest,
  RemoveResult,
  ResolvedAgentLike,
  TimelineStateLike,
  TimelineStorageLike,
  TimelineTaskTree,
  TimelineTreeRef,
} from './types.js'

const REMOVE_KEYS = new Set(['action', 'sessionId', 'tree', 'draft'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Recognize a structurally valid official remove edit. Malformed edits are left to the
 * official handler so its validation and errors stay authoritative.
 * @param input - raw edit payload.
 * @returns normalized remove request, or undefined when another edit should handle it.
 */
export function parseRemoveRequest(input: unknown): RemoveRequest | undefined {
  if (!isRecord(input) || input.action !== 'remove') return undefined
  if (Object.keys(input).some(key => !REMOVE_KEYS.has(key))) return undefined
  if (typeof input.sessionId !== 'string' || input.sessionId.length < 1 || input.sessionId.length > 256)
    return undefined
  if (typeof input.tree !== 'string') return undefined
  const tree = input.tree.trim()
  if (tree.length < 1 || tree.length > 80) return undefined
  if (input.draft !== undefined && typeof input.draft !== 'boolean') return undefined
  return {
    action: 'remove',
    sessionId: input.sessionId,
    tree,
    ...(input.draft === undefined ? {} : { draft: input.draft }),
  }
}

/**
 * Build the same notice the official Timeline would send as a follow-up, as a sourced context
 * message. The plugin-owned source kind makes Chat present it as Context injection instead of a
 * human user message. Its identity is fresh and stable once queued in the session inbox.
 * @param tree - tree that was removed.
 * @returns sourced user-role message for context injection.
 */
export function removalNotice(tree: TimelineTreeRef): ContextNotice {
  return {
    id: randomUUID(),
    role: 'user',
    source: { kind: 'dsh-timeline-fix' },
    content: [{
      type: 'text',
      text: `User removed task tree ${JSON.stringify(tree.title)} (${tree.id}) from this session. Leave it removed unless the user requests it again.`,
    }],
  }
}

/**
 * Build one non-waking notice for a command-driven batch. A single removed tree keeps the
 * exact official sentence; several trees share one message to avoid repeating context.
 * @param trees - trees removed by one maintenance operation.
 * @returns sourced user-role message for context injection.
 */
export function batchRemovalNotice(trees: readonly TimelineTreeRef[]): ContextNotice {
  if (trees.length === 1) return removalNotice(trees[0]!)
  const listed = trees.map(tree => `${JSON.stringify(tree.title)} (${tree.id})`).join(', ')
  return {
    id: randomUUID(),
    role: 'user',
    source: { kind: 'dsh-timeline-fix' },
    content: [{
      type: 'text',
      text: `User removed task trees ${listed} from this session. Leave them removed unless the user requests it again.`,
    }],
  }
}

/**
 * Resolve a live agent, or restore a cold session through the optional session controller.
 * @param ctx - plugin host context.
 * @param sessionId - session that owns the trees.
 * @returns the live agent, when the session can be edited.
 */
export async function resolveAgent(ctx: HostContext, sessionId: string): Promise<AgentLike | undefined> {
  const live = ctx.agents.get(sessionId)
  if (live !== undefined) return live
  const restored = await ctx.get('sessionController')?.resolveAgent(sessionId)
  if (restored !== undefined && 'error' in restored && restored.error !== undefined) throw restored.error
  return (restored as ResolvedAgentLike | undefined)?.agent
}

/**
 * Remove one tree exactly like the official edit, except its notice is queued as
 * non-waking context (`agent.inject`) instead of a follow-up that wakes the model.
 * @param ctx - plugin host context, including the official timeline service.
 * @param storage - official timeline storage instance.
 * @param request - validated remove edit.
 * @returns the official remove response shape.
 */
export async function removeTreeSilently(
  ctx: HostContext,
  storage: TimelineStorageLike,
  request: RemoveRequest,
): Promise<RemoveResult> {
  const agent = await resolveAgent(ctx, request.sessionId)
  if (agent === undefined) throw new Error('Open the conversation before editing Timeline')
  const session = agent.session
  if (!(await ctx.sessions.flush(session)))
    throw new Error('Timeline requires durable session persistence')
  return agent.runMaintenance(async (signal) => {
    signal.throwIfAborted()
    const state = storage.stateOf(session)
    if (request.draft === true && state.hasTurn)
      throw new Error('This conversation has started. Remove the task tree from its menu instead.')
    const tree = state.view.trees.find(item => item.id === request.tree)
    if (tree === undefined)
      return { action: 'remove', removed: false, notified: false, draft: false }
    const draft = !state.hasTurn
    signal.throwIfAborted()
    await storage.append(session, 'plugin:timeline/remove', {
      version: 1,
      sessionId: session.id,
      treeId: tree.id,
    })
    signal.throwIfAborted()
    if (draft) return { action: 'remove', removed: true, notified: false, draft: true }
    let notified = false
    try {
      agent.inject(removalNotice(tree))
      if (!(await ctx.sessions.flush(session)))
        throw new Error('Timeline requires durable session persistence')
      notified = true
    } catch (error: unknown) {
      ctx.logger?.warn('Timeline tree removed, but queuing its context notice failed', error)
    }
    return { action: 'remove', removed: true, notified, draft: false }
  })
}

function isActiveWorkError(error: unknown): boolean {
  return error instanceof Error && /already has active work/u.test(error.message)
}

type BatchTreeOutcome =
  | { kind: 'removed' | 'keptActive'; tree: TimelineTreeRef }
  | { kind: 'protected'; tree: TimelineTreeRef; reason: CleanupProtectionReason }
  | { kind: 'unknown' }

type TreeRemovalDecision =
  | { kind: 'remove' }
  | { kind: 'keepActive' }
  | { kind: 'protect'; reason: CleanupProtectionReason }

interface TreeBatchResult {
  removed: TimelineTreeRef[]
  keptActive: TimelineTreeRef[]
  protected: ProtectedTree[]
  unknown: string[]
}

/**
 * Apply one batch against the official append queue. Each decision is made from the
 * latest state inside that queue, so concurrent edits cannot bypass its checks.
 */
async function appendTreeRemovals(
  storage: TimelineStorageLike,
  agent: AgentLike,
  treeIds: readonly string[],
  checkAborted: (() => void) | undefined,
  decide: (tree: TimelineTaskTree, current: TimelineStateLike) => TreeRemovalDecision,
): Promise<TreeBatchResult> {
  const session = agent.session
  const removed: TimelineTreeRef[] = []
  const keptActive: TimelineTreeRef[] = []
  const protectedTrees: ProtectedTree[] = []
  const unknown: string[] = []
  for (const id of treeIds) {
    checkAborted?.()
    let outcome: BatchTreeOutcome | undefined
    await storage.append(session, 'plugin:timeline/remove', (current) => {
      checkAborted?.()
      const tree = current.view.trees.find(item => item.id === id)
      if (tree === undefined) {
        outcome = { kind: 'unknown' }
        return undefined
      }
      const item = { id: tree.id, title: tree.title }
      const decision = decide(tree, current)
      if (decision.kind === 'keepActive') {
        outcome = { kind: 'keptActive', tree: item }
        return undefined
      }
      if (decision.kind === 'protect') {
        outcome = { kind: 'protected', tree: item, reason: decision.reason }
        return undefined
      }
      outcome = { kind: 'removed', tree: item }
      return { version: 1, sessionId: session.id, treeId: tree.id }
    })
    const result = outcome
    if (result?.kind === 'removed') removed.push(result.tree)
    else if (result?.kind === 'keptActive') keptActive.push(result.tree)
    else if (result?.kind === 'protected')
      protectedTrees.push({ ...result.tree, reason: result.reason })
    else unknown.push(id)
  }
  checkAborted?.()
  return { removed, keptActive, protected: protectedTrees, unknown }
}

/**
 * Apply one batch against the official append queue. While busy, the decision to keep the
 * active tree is made from the latest state inside that queue, so a tree that becomes active
 * during the batch is not removed. Each deletion still gets its own official removal record.
 */
async function removeTreesInSession(
  ctx: HostContext,
  storage: TimelineStorageLike,
  agent: AgentLike,
  treeIds: readonly string[],
  busy: boolean,
  checkAborted?: () => void,
): Promise<BatchRemovalResult> {
  const session = agent.session
  if (!(await ctx.sessions.flush(session)))
    throw new Error('Timeline requires durable session persistence')
  checkAborted?.()
  const draft = !storage.stateOf(session).hasTurn
  const batch = await appendTreeRemovals(
    storage,
    agent,
    treeIds,
    checkAborted,
    (tree, current) => busy && current.view.activeTreeId === tree.id
      ? { kind: 'keepActive' }
      : { kind: 'remove' },
  )
  let notified = false
  if (!draft && batch.removed.length > 0) {
    try {
      agent.inject(batchRemovalNotice(batch.removed))
      if (!(await ctx.sessions.flush(session)))
        throw new Error('Timeline requires durable session persistence')
      notified = true
    } catch (error: unknown) {
      ctx.logger?.warn('Timeline trees removed, but queuing their context notice failed', error)
    }
  }
  return {
    removed: batch.removed,
    keptActive: batch.keptActive,
    unknown: batch.unknown,
    notified,
    draft,
    busy,
  }
}

/**
 * Remove several trees and queue one combined context notice. When the agent is busy, the
 * maintenance lock cannot be acquired, so old trees are removed through the official append
 * queue while the active tree is retained and reported. When idle, every known selected tree
 * is removed inside maintenance exactly as before.
 * @param ctx - plugin host context.
 * @param storage - official timeline storage instance.
 * @param agent - invoking session's agent.
 * @param treeIds - tree IDs to remove, in request order.
 * @param signal - optional cancellation signal for a browser request.
 * @returns removed, retained-active, and unknown IDs plus notice and busy state.
 */
export async function removeTreesSilently(
  ctx: HostContext,
  storage: TimelineStorageLike,
  agent: AgentLike,
  treeIds: readonly string[],
  signal?: AbortSignal,
): Promise<BatchRemovalResult> {
  const unique = [...new Set(treeIds.map(id => id.trim()).filter(id => id.length > 0))]
  const runBusy = () => removeTreesInSession(ctx, storage, agent, unique, true, () => {
    signal?.throwIfAborted()
  })
  if (agent.status === 'running') return runBusy()

  let enteredMaintenance = false
  try {
    return await agent.runMaintenance(async (maintenanceSignal) => {
      enteredMaintenance = true
      return removeTreesInSession(ctx, storage, agent, unique, false, () => {
        signal?.throwIfAborted()
        maintenanceSignal.throwIfAborted()
      })
    })
  } catch (error: unknown) {
    if (enteredMaintenance || !isActiveWorkError(error)) throw error
    return runBusy()
  }
}

/**
 * Remove only completed historical trees for an agent-initiated maintenance call.
 * Eligibility and current-tree protection are checked again inside the official append
 * queue. The current tree is always protected, including when the agent is idle. The tool
 * call's own result reports the removal, so no additional context notice is queued.
 * @param ctx - plugin host context.
 * @param storage - official timeline storage instance.
 * @param agent - invoking session's agent.
 * @param treeIds - optional selected targets; omitted means every tree in this session.
 * @param signal - optional cancellation signal for the tool call.
 * @returns removed trees, protected trees with reasons, and unknown IDs.
 */
export async function removeCompletedTrees(
  ctx: HostContext,
  storage: TimelineStorageLike,
  agent: AgentLike,
  treeIds?: readonly string[],
  signal?: AbortSignal,
): Promise<CompletedTreeCleanupResult> {
  const session = agent.session
  if (!(await ctx.sessions.flush(session)))
    throw new Error('Timeline requires durable session persistence')
  const checkAborted = () => {
    signal?.throwIfAborted()
  }
  checkAborted()
  const candidates = treeIds === undefined
    ? [...new Set(storage.stateOf(session).view.trees.map(tree => tree.id))]
    : [...new Set(treeIds)]
  const result = await appendTreeRemovals(storage, agent, candidates, checkAborted, (tree, current) => {
    const reason = cleanupProtectionReason(tree, current.view.activeTreeId)
    return reason === undefined ? { kind: 'remove' } : { kind: 'protect', reason }
  })
  return {
    removed: result.removed,
    protected: result.protected,
    unknown: result.unknown,
  }
}

/**
 * Wrap the official storage's `edit` method in place. Only valid `remove` edits take the
 * quiet path; every other edit and invalid payload delegates to the original method.
 * @param ctx - plugin host context, including the official timeline service.
 * @returns disposer restoring the original method when this plugin unloads.
 */
export function installQuietRemoval(ctx: HostContext): () => void {
  const storage = ctx.timeline
  const original = storage.edit
  const wrapped: TimelineStorageLike['edit'] = function (input: unknown) {
    const request = parseRemoveRequest(input)
    if (request === undefined) return original.call(storage, input)
    return removeTreeSilently(ctx, storage, request)
  }
  storage.edit = wrapped
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    if (storage.edit === wrapped) storage.edit = original
  }
}
