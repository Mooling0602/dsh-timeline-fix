import type { HostContext, TimelineStorageLike, ToolDefinitionLike } from './types.js';
/** Model tool that removes only completed, non-current task trees. */
export declare const CLEANUP_TOOL_NAME = "timeline_remove_completed";
/** Validated optional targets for one autonomous cleanup call. */
export interface CleanupToolArgs {
    readonly treeIds?: readonly string[];
}
/**
 * Validate and normalize model-supplied cleanup arguments before any Timeline write.
 * @param input - untrusted tool arguments.
 * @returns optional normalized tree IDs; omission means every tree in the session.
 */
export declare function parseCleanupToolArgs(input: unknown): CleanupToolArgs;
/**
 * Build the model-facing tool definition over the shared removal engine.
 * @param ctx - plugin host context.
 * @param storage - official Timeline storage instance.
 * @returns a Host tool definition ready for `ctx.tools.register`.
 */
export declare function createCompletedTreeCleanupTool(ctx: HostContext, storage: TimelineStorageLike): ToolDefinitionLike;
/**
 * Register the optional-to-call model tool as a Host effect.
 * @param ctx - plugin host context.
 * @param storage - official Timeline storage instance.
 */
export declare function installCompletedTreeCleanupTool(ctx: HostContext, storage: TimelineStorageLike): void;
