import { removeTreesSilently, resolveAgent } from './removal.js'
import type {
  BatchRemoveRequest,
  ConnectionRpcHandler,
  ConnectionRpcResult,
  HostContext,
  HostInjectionScope,
  TimelineStorageLike,
} from './types.js'

/** Authenticated Connection channel used by the right-sidebar task-tree manager. */
export const MANAGER_CHANNEL = '/timeline-fix'
/** Method that batch-removes selected trees from the current session. */
export const MANAGER_REMOVE = 'remove'

const MAX_BATCH_TREES = 200

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate the browser's batch-removal payload. IDs must already identify existing trees;
 * duplicates are rejected so one tree cannot be reported twice in one result.
 * @param input - untrusted RPC payload.
 * @returns normalized request, or undefined when malformed.
 */
export function parseBatchRemoveRequest(input: unknown): BatchRemoveRequest | undefined {
  if (!isRecord(input)) return undefined
  if (Object.keys(input).some(key => key !== 'sessionId' && key !== 'treeIds')) return undefined
  const { sessionId, treeIds } = input
  if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 256) return undefined
  if (!Array.isArray(treeIds) || treeIds.length === 0 || treeIds.length > MAX_BATCH_TREES) return undefined
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const value of treeIds) {
    if (typeof value !== 'string') return undefined
    const id = value.trim()
    if (id.length < 1 || id.length > 80 || seen.has(id)) return undefined
    seen.add(id)
    normalized.push(id)
  }
  return { sessionId, treeIds: normalized }
}

function failure(code: string, message: string): ConnectionRpcResult {
  return { ok: false, error: { code, message, details: {} } }
}

/**
 * Register the manager's owner-only RPC channel. It reuses the same batch removal engine as
 * the chat command, including busy-safe old-tree removal and the single non-waking notice.
 * @param ctx - plugin host context.
 * @param storage - official Timeline storage instance.
 */
export function installTreeManagerRpc(ctx: HostContext, storage: TimelineStorageLike): void {
  ctx.inject(['connection', 'webServer'], (scope: HostInjectionScope) => {
    const handler: ConnectionRpcHandler = async (method, payload, signal, peer) => {
      if (peer.principal.kind !== 'owner' || method !== MANAGER_REMOVE) {
        return failure('timeline-fix/forbidden', 'Timeline Fix requests require owner access.')
      }
      try {
        signal.throwIfAborted()
        const request = parseBatchRemoveRequest(payload)
        if (request === undefined) return failure('timeline-fix/invalid-request', 'Invalid task tree removal request.')
        const agent = await resolveAgent(ctx, request.sessionId)
        if (agent === undefined)
          return failure('timeline-fix/session-unavailable', 'Open the conversation before editing Timeline.')
        const value = await removeTreesSilently(ctx, storage, agent, request.treeIds, signal)
        return { ok: true, value }
      } catch (error: unknown) {
        if (signal.aborted) throw error
        return failure(
          'timeline-fix/remove-failed',
          error instanceof Error ? error.message : 'Timeline tree removal failed.',
        )
      }
    }
    scope.connection.rpc.handle(MANAGER_CHANNEL, handler)
  })
}
