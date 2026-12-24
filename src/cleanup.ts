import { removeCompletedTrees } from './removal.js'
import type {
  HostContext,
  TimelineStorageLike,
  ToolDefinitionLike,
  ToolOutputDefinitionLike,
  ToolTextBlock,
} from './types.js'

/** Model tool that removes only completed, non-current task trees. */
export const CLEANUP_TOOL_NAME = 'timeline_remove_completed'

const MAX_TREE_IDS = 200
const MAX_TREE_ID_LENGTH = 80

const CLEANUP_TOOL_DESCRIPTION =
  'Remove completed historical task trees from the current Timeline session. '
  + 'A tree is removable only when it is not active and all of its non-retired task leaves are marked done '
  + '(100% progress). Incomplete, empty, fully retired, and current trees are kept and reported. '
  + 'Use this after finished work to free Timeline tree slots. '
  + 'Returns removed trees, protected trees with the reason, and unknown IDs.'

const CLEANUP_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tree_ids: {
      type: 'array',
      items: { type: 'string' },
      description: 'Tree IDs to consider. Omit to consider every task tree in this session.',
    },
  },
} as const

interface CleanupToolOutput {
  content: string
}

const CLEANUP_TOOL_OUTPUT: ToolOutputDefinitionLike = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      content: { type: 'string' },
    },
    required: ['content'],
  },
  render(_args: unknown, value: unknown): ToolTextBlock[] {
    return [{ type: 'text', text: (value as CleanupToolOutput).content }]
  },
}

/** Validated optional targets for one autonomous cleanup call. */
export interface CleanupToolArgs {
  readonly treeIds?: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate and normalize model-supplied cleanup arguments before any Timeline write.
 * @param input - untrusted tool arguments.
 * @returns optional normalized tree IDs; omission means every tree in the session.
 */
export function parseCleanupToolArgs(input: unknown): CleanupToolArgs {
  if (input === undefined) return {}
  if (!isRecord(input)) throw new Error('Expected an object with optional tree_ids.')
  const unknown = Object.keys(input).find(key => key !== 'tree_ids')
  if (unknown !== undefined) throw new Error(`Unknown argument: ${unknown}`)
  const raw = input.tree_ids
  if (raw === undefined) return {}
  if (!Array.isArray(raw)) throw new Error('tree_ids must be an array of tree IDs.')
  if (raw.length > MAX_TREE_IDS) throw new Error(`tree_ids supports at most ${MAX_TREE_IDS} IDs.`)
  const ids: string[] = []
  const seen = new Set<string>()
  for (const value of raw) {
    if (typeof value !== 'string') throw new Error('Each tree_ids entry must be a string.')
    const id = value.trim()
    if (id.length < 1 || id.length > MAX_TREE_ID_LENGTH)
      throw new Error(`Each tree ID must contain 1 to ${MAX_TREE_ID_LENGTH} characters.`)
    if (seen.has(id)) throw new Error('tree_ids must not repeat a tree ID.')
    seen.add(id)
    ids.push(id)
  }
  return { treeIds: ids }
}

/**
 * Build the model-facing tool definition over the shared removal engine.
 * @param ctx - plugin host context.
 * @param storage - official Timeline storage instance.
 * @returns a Host tool definition ready for `ctx.tools.register`.
 */
export function createCompletedTreeCleanupTool(
  ctx: HostContext,
  storage: TimelineStorageLike,
): ToolDefinitionLike {
  return {
    name: CLEANUP_TOOL_NAME,
    host: 'independent',
    description: CLEANUP_TOOL_DESCRIPTION,
    parameters: CLEANUP_TOOL_PARAMETERS,
    output: CLEANUP_TOOL_OUTPUT,
    async execute(args: unknown, exec) {
      if (exec.agent === undefined) throw new Error(`${CLEANUP_TOOL_NAME} requires an agent session`)
      const parsed = parseCleanupToolArgs(args)
      const result = await removeCompletedTrees(ctx, storage, exec.agent, parsed.treeIds, exec.signal)
      const output: CleanupToolOutput = { content: JSON.stringify(result) }
      return output
    },
  }
}

/**
 * Register the optional-to-call model tool as a Host effect.
 * @param ctx - plugin host context.
 * @param storage - official Timeline storage instance.
 */
export function installCompletedTreeCleanupTool(
  ctx: HostContext,
  storage: TimelineStorageLike,
): void {
  ctx.effect(
    () => ctx.tools.register(createCompletedTreeCleanupTool(ctx, storage)),
    'timeline-fix: completed tree cleanup tool',
  )
}
