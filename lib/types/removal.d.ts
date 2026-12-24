import type { AgentLike, BatchRemovalResult, CompletedTreeCleanupResult, ContextNotice, HostContext, RemoveRequest, RemoveResult, TimelineStorageLike, TimelineTreeRef } from './types.js';
/**
 * Recognize a structurally valid official remove edit. Malformed edits are left to the
 * official handler so its validation and errors stay authoritative.
 * @param input - raw edit payload.
 * @returns normalized remove request, or undefined when another edit should handle it.
 */
export declare function parseRemoveRequest(input: unknown): RemoveRequest | undefined;
/**
 * Build the same notice the official Timeline would send as a follow-up, as a sourced context
 * message. The plugin-owned source kind makes Chat present it as Context injection instead of a
 * human user message. Its identity is fresh and stable once queued in the session inbox.
 * @param tree - tree that was removed.
 * @returns sourced user-role message for context injection.
 */
export declare function removalNotice(tree: TimelineTreeRef): ContextNotice;
/**
 * Build one non-waking notice for a command-driven batch. A single removed tree keeps the
 * exact official sentence; several trees share one message to avoid repeating context.
 * @param trees - trees removed by one maintenance operation.
 * @returns sourced user-role message for context injection.
 */
export declare function batchRemovalNotice(trees: readonly TimelineTreeRef[]): ContextNotice;
/**
 * Resolve a live agent, or restore a cold session through the optional session controller.
 * @param ctx - plugin host context.
 * @param sessionId - session that owns the trees.
 * @returns the live agent, when the session can be edited.
 */
export declare function resolveAgent(ctx: HostContext, sessionId: string): Promise<AgentLike | undefined>;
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
export declare function removeTreesSilently(ctx: HostContext, storage: TimelineStorageLike, agent: AgentLike, treeIds: readonly string[], signal?: AbortSignal): Promise<BatchRemovalResult>;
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
export declare function removeCompletedTrees(ctx: HostContext, storage: TimelineStorageLike, agent: AgentLike, treeIds?: readonly string[], signal?: AbortSignal): Promise<CompletedTreeCleanupResult>;
/**
 * Wrap the official storage's `edit` method in place. Only valid `remove` edits take the
 * quiet path; every other edit and invalid payload delegates to the original method.
 * @param ctx - plugin host context, including the official timeline service.
 * @returns disposer restoring the original method when this plugin unloads.
 */
export declare function installQuietRemoval(ctx: HostContext): () => void;
