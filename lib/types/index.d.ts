import type { HostContext } from './types.js';
/** Plugin name displayed by the loader and diagnostics. */
export declare const name = "timeline-fix";
/** Official Timeline must be mounted before this fix can wrap its storage service. */
export declare const inject: string[];
/**
 * Make task-tree removal quiet: keep the official record and UI contract, but queue its
 * notice as next-step context instead of waking the model with a follow-up request.
 * @param ctx - plugin host context.
 */
export declare function apply(ctx: HostContext): void;
