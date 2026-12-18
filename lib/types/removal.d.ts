import type { AgentLike, BatchRemovalResult, HostContext, RemoveRequest, RemoveResult, TimelineStorageLike, TimelineTreeRef, UserNotice } from './types.js';
/**
 * Recognize a structurally valid official remove edit. Malformed edits are left to the
 * official handler so its validation and errors stay authoritative.
 * @param input - raw edit payload.
 * @returns normalized remove request, or undefined when another edit should handle it.
 */
export declare function parseRemoveRequest(input: unknown): RemoveRequest | undefined;
/**
 * Build the same notice the official Timeline would send as a follow-up, as a user-role
 * context message. Its identity is fresh and stable once queued in the session inbox.
 * @param tree - tree that was removed.
 * @returns plain user message for context injection.
 */
export declare function removalNotice(tree: TimelineTreeRef): UserNotice;
/**
 * Build one non-waking notice for a command-driven batch. A single removed tree keeps the
 * exact official sentence; several trees share one message to avoid repeating context.
 * @param trees - trees removed by one maintenance operation.
 * @returns user message for context injection.
 */
export declare function batchRemovalNotice(trees: readonly TimelineTreeRef[]): UserNotice;
/**
 * Remove one tree exactly like the official edit, except its notice is queued as
 * non-waking context (`agent.inject`) instead of a follow-up that wakes the model.
 * @param ctx - plugin host context, including the official timeline service.
 * @param storage - official timeline storage instance.
 * @param request - validated remove edit.
 * @returns the official remove response shape.
 */
export declare function removeTreeSilently(ctx: HostContext, storage: TimelineStorageLike, request: RemoveRequest): Promise<RemoveResult>;
/**
 * Remove several trees in one maintenance window and queue a single context notice.
 * Used by the `/timeline-fix` command; every tree still gets its own official removal record.
 * @param ctx - plugin host context.
 * @param storage - official timeline storage instance.
 * @param agent - invoking session's agent.
 * @param treeIds - tree IDs to remove, in request order.
 * @returns removed and unknown IDs plus notice state.
 */
export declare function removeTreesSilently(ctx: HostContext, storage: TimelineStorageLike, agent: AgentLike, treeIds: readonly string[]): Promise<BatchRemovalResult>;
/**
 * Wrap the official storage's `edit` method in place. Only valid `remove` edits take the
 * quiet path; every other edit and invalid payload delegates to the original method.
 * @param ctx - plugin host context, including the official timeline service.
 * @returns disposer restoring the original method when this plugin unloads.
 */
export declare function installQuietRemoval(ctx: HostContext): () => void;
