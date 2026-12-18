import type { HostContext, TimelineStorageLike } from './types.js';
/**
 * Register the optional `/timeline-fix` command for listing and batch-deleting trees without
 * creating a model message. The command shares removal logic with the official UI edit path.
 * @param ctx - plugin host context.
 * @param storage - official timeline storage instance.
 */
export declare function installCommand(ctx: HostContext, storage: TimelineStorageLike): void;
