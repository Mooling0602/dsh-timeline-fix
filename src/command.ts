import { removeTreesSilently } from './removal.js'
import type { CommandInvocationLike, CommandResultLike, HostContext, HostInjectionScope, TimelineStorageLike } from './types.js'

const USAGE = [
  'Usage: /timeline-fix list | delete <tree-id> [<tree-id> ...]',
  'Deletes Timeline task trees without waking the model; a context notice waits for the next message or tool call.',
  'While the agent is busy, old trees are deleted and the active tree is kept.',
].join('\n')

function parseIds(rawInput: string): { verb: string; ids: string[] } {
  const tokens = rawInput.trim().split(/\s+/u).filter(Boolean)
  return { verb: (tokens[0] ?? '').toLowerCase(), ids: tokens.slice(1) }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Timeline tree command failed'
}

async function runCommand(
  ctx: HostContext,
  storage: TimelineStorageLike,
  invocation: CommandInvocationLike,
): Promise<CommandResultLike> {
  const agent = invocation.agent
  if (agent === undefined) return { kind: 'error', text: 'This command requires an agent session.' }
  const { verb, ids } = parseIds(invocation.rawInput)
  const trees = storage.stateOf(agent.session).view.trees
  if (verb === '' || verb === 'help' || verb === 'list') {
    const lines = [USAGE, '', trees.length === 0 ? 'No task trees in this session.' : 'Current task trees:']
    for (const tree of trees) lines.push(`- ${JSON.stringify(tree.title)} — ${tree.id}`)
    return { kind: 'success', text: lines.join('\n') }
  }
  if (!['delete', 'remove', 'rm'].includes(verb) || ids.length === 0)
    return { kind: 'error', text: USAGE }
  if (new Set(ids).size !== ids.length)
    return { kind: 'error', text: 'List each tree ID only once.' }
  try {
    const result = await removeTreesSilently(ctx, storage, agent, ids, invocation.signal)
    const lines: string[] = []
    if (result.removed.length === 0) {
      lines.push('No task trees were removed.')
    } else {
      lines.push(`Removed ${result.removed.length} task tree${result.removed.length === 1 ? '' : 's'}:`)
      for (const tree of result.removed) lines.push(`- ${JSON.stringify(tree.title)} — ${tree.id}`)
      if (result.draft) lines.push('This conversation has not started yet, so no model notice was queued.')
      else if (result.notified) lines.push('Context queued for the next message or tool call.')
      else lines.push('The trees were removed, but the context notice could not be queued. Check the conversation before deleting again.')
    }
    if (result.keptActive.length > 0) {
      lines.push('Kept the active task tree while the agent is busy:')
      for (const tree of result.keptActive) lines.push(`- ${JSON.stringify(tree.title)} — ${tree.id}`)
    }
    if (result.unknown.length > 0) lines.push(`Unknown tree IDs left untouched: ${result.unknown.join(', ')}`)
    return { kind: 'success', text: lines.join('\n') }
  } catch (error: unknown) {
    const text = errorText(error)
    if (/already has active work/u.test(text))
      return { kind: 'error', text: 'Wait for the current turn to finish before deleting task trees.' }
    return { kind: 'error', text }
  }
}

/**
 * Register the optional `/timeline-fix` command for listing and batch-deleting trees without
 * creating a model message. The command shares removal logic with the official UI edit path.
 * @param ctx - plugin host context.
 * @param storage - official timeline storage instance.
 */
export function installCommand(ctx: HostContext, storage: TimelineStorageLike): void {
  ctx.inject(['commands'], (scope: HostInjectionScope) => {
    scope.effect(
      () =>
        scope.commands.register({
          name: 'timeline-fix',
          description: 'List or batch-delete Timeline task trees without waking the model',
          input: { hint: 'list | delete <tree-id>...' },
          handler: invocation => runCommand(ctx, storage, invocation),
        }),
      'timeline-fix: command',
    )
  })
}
