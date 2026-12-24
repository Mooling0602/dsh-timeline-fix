import { installCompletedTreeCleanupTool } from './cleanup.js'
import { installCommand } from './command.js'
import { installQuietRemoval } from './removal.js'
import { installTreeManagerRpc } from './rpc.js'
import type { HostContext } from './types.js'

/** Plugin name displayed by the loader and diagnostics. */
export const name = 'timeline-fix'

/** Official Timeline must be mounted before this fix can wrap its storage service. */
export const inject = ['timeline', 'agents', 'sessions', 'tools']

/**
 * Make task-tree removal quiet: keep the official record and UI contract, but queue its
 * notice as next-step context instead of waking the model with a follow-up request.
 * @param ctx - plugin host context.
 */
export function apply(ctx: HostContext): void {
  ctx.effect(() => installQuietRemoval(ctx), 'timeline-fix: quiet tree removal')
  installCommand(ctx, ctx.timeline)
  installTreeManagerRpc(ctx, ctx.timeline)
  installCompletedTreeCleanupTool(ctx, ctx.timeline)
}
