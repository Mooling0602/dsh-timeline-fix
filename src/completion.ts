import type {
  CleanupProtectionReason,
  TimelineTaskLike,
  TimelineTaskTree,
} from './types.js'

/**
 * Derive completion from the latest effective task leaves, matching Timeline's
 * progress model: retired tasks leave the plan entirely, groups derive their
 * state from non-retired descendants, and a tree is complete only when every
 * effective leaf is marked done. Empty and fully retired trees are not complete.
 * @param tree - task tree whose raw tasks should be inspected.
 * @returns whether the tree is at 100% progress with its effective work complete.
 */
export function isTreeCompleted(tree: Pick<TimelineTaskTree, 'tasks'>): boolean {
  const children = new Map<string | null, TimelineTaskLike[]>()
  for (const task of tree.tasks) {
    if (task.status === 'retired') continue
    const siblings = children.get(task.parent)
    if (siblings === undefined) children.set(task.parent, [task])
    else siblings.push(task)
  }
  const roots = children.get(null)
  if (roots === undefined) return false

  const visiting = new Set<string>()
  const isDone = (task: TimelineTaskLike): boolean => {
    if (visiting.has(task.id)) return false
    visiting.add(task.id)
    const descendants = children.get(task.id)
    const done = descendants === undefined
      ? task.status === 'done'
      : descendants.every(isDone)
    visiting.delete(task.id)
    return done
  }
  return roots.every(isDone)
}

/**
 * Decide whether autonomous cleanup may remove a tree from the current view.
 * The active tree is always protected, even when it is complete or the agent is idle.
 * @param tree - tree in the latest Timeline view.
 * @param activeTreeId - currently selected tree, when there is one.
 * @returns a protection reason, or undefined when the tree is removable.
 */
export function cleanupProtectionReason(
  tree: TimelineTaskTree,
  activeTreeId: string | null,
): CleanupProtectionReason | undefined {
  if (tree.id === activeTreeId) return 'current'
  return isTreeCompleted(tree) ? undefined : 'incomplete'
}
