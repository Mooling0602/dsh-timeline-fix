import type { BatchRemoveRequest, HostContext, TimelineStorageLike } from './types.js';
/** Authenticated Connection channel used by the right-sidebar task-tree manager. */
export declare const MANAGER_CHANNEL = "/timeline-fix";
/** Method that batch-removes selected trees from the current session. */
export declare const MANAGER_REMOVE = "remove";
/**
 * Validate the browser's batch-removal payload. IDs must already identify existing trees;
 * duplicates are rejected so one tree cannot be reported twice in one result.
 * @param input - untrusted RPC payload.
 * @returns normalized request, or undefined when malformed.
 */
export declare function parseBatchRemoveRequest(input: unknown): BatchRemoveRequest | undefined;
/**
 * Register the manager's owner-only RPC channel. It reuses the same batch removal engine as
 * the chat command, including busy-safe old-tree removal and the single non-waking notice.
 * @param ctx - plugin host context.
 * @param storage - official Timeline storage instance.
 */
export declare function installTreeManagerRpc(ctx: HostContext, storage: TimelineStorageLike): void;
