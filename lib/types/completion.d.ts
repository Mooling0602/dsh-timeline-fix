import type { CleanupProtectionReason, TimelineTaskTree } from './types.js';
/**
 * Derive completion from the latest effective task leaves, matching Timeline's
 * progress model: retired tasks leave the plan entirely, groups derive their
 * state from non-retired descendants, and a tree is complete only when every
 * effective leaf is marked done. Empty and fully retired trees are not complete.
 * @param tree - task tree whose raw tasks should be inspected.
 * @returns whether the tree is at 100% progress with its effective work complete.
 */
export declare function isTreeCompleted(tree: Pick<TimelineTaskTree, 'tasks'>): boolean;
/**
 * Decide whether autonomous cleanup may remove a tree from the current view.
 * The active tree is always protected, even when it is complete or the agent is idle.
 * @param tree - tree in the latest Timeline view.
 * @param activeTreeId - currently selected tree, when there is one.
 * @returns a protection reason, or undefined when the tree is removable.
 */
export declare function cleanupProtectionReason(tree: TimelineTaskTree, activeTreeId: string | null): CleanupProtectionReason | undefined;
