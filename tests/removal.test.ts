import assert from 'node:assert/strict'
import test from 'node:test'
import { CLEANUP_TOOL_NAME, parseCleanupToolArgs } from '../lib/cleanup.js'
import { cleanupProtectionReason, isTreeCompleted } from '../lib/completion.js'
import { apply, inject, name } from '../lib/index.js'
import { installQuietRemoval, parseRemoveRequest, removalNotice } from '../lib/removal.js'
import { MANAGER_CHANNEL, parseBatchRemoveRequest } from '../lib/rpc.js'
import type {
  AgentLike,
  CommandRegistryLike,
  CommandResultLike,
  CompletedTreeCleanupResult,
  ContextNotice,
  ConnectionRpcHandler,
  HostContext,
  HostInjectionScope,
  RemovalRecord,
  ResolvedAgentLike,
  SessionControllerLike,
  SessionLike,
  TimelineStateLike,
  TimelineStorageLike,
  TimelineTaskLike,
  TimelineTaskTree,
  TimelineTreeRef,
  ToolDefinitionLike,
} from '../src/types.ts'

type RegisteredCommand = Parameters<CommandRegistryLike['register']>[0]

interface HarnessTree extends TimelineTreeRef {
  tasks?: readonly TimelineTaskLike[]
}

interface HarnessOptions {
  trees?: HarnessTree[]
  hasTurn?: boolean
  activeTreeId?: string | null
  running?: boolean
  injectError?: unknown
  maintenanceError?: unknown
  cold?: boolean
  restoreError?: unknown
  flush?: boolean | ((flushes: number) => boolean | Promise<boolean>)
  beforeAppend?: (state: TimelineStateLike, index: number) => void
}

interface AppendedRecord {
  session: SessionLike
  type: 'plugin:timeline/remove'
  data: RemovalRecord
}

interface HarnessStorage extends TimelineStorageLike {
  edit(input: unknown): Promise<Record<string, unknown>>
}

function createHarness(options: HarnessOptions = {}) {
  const calls: {
    appended: AppendedRecord[]
    injected: ContextNotice[]
    followups: number
    delegated: unknown[]
    warnings: Array<{ message: string; error: unknown }>
    flushes: number
    maintenanceCalls: number
    effectCleanups: Array<() => void>
    commands: Map<string, RegisteredCommand>
    rpcHandlers: Map<string, ConnectionRpcHandler>
    tools: Map<string, ToolDefinitionLike>
  } = {
    appended: [],
    injected: [],
    followups: 0,
    delegated: [],
    warnings: [],
    flushes: 0,
    maintenanceCalls: 0,
    effectCleanups: [],
    commands: new Map(),
    rpcHandlers: new Map(),
    tools: new Map(),
  }
  const trees: TimelineTaskTree[] = (options.trees ?? [{ id: 'tree-1', title: 'Plan' }]).map(tree => ({
    id: tree.id,
    title: tree.title,
    tasks: tree.tasks ?? [{ id: `${tree.id}-task`, parent: null, status: 'done' }],
  }))
  const state: TimelineStateLike = {
    hasTurn: options.hasTurn ?? true,
    view: {
      trees,
      activeTreeId: options.activeTreeId !== undefined ? options.activeTreeId : (trees[0]?.id ?? null),
    },
  }
  const agent: AgentLike & { followup(): void } = {
    session: { id: 'session-1' },
    status: options.running === true ? 'running' : 'idle',
    inject(message: ContextNotice) {
      if (options.injectError !== undefined) throw options.injectError
      calls.injected.push(message)
    },
    followup() {
      calls.followups += 1
    },
    async runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
      calls.maintenanceCalls += 1
      if (options.maintenanceError !== undefined) throw options.maintenanceError
      if (options.running === true) throw new Error('agent "session-1" already has active work')
      return task(new AbortController().signal)
    },
  }
  const liveAgent: AgentLike | undefined = options.cold === true ? undefined : agent
  const restoredAgent: AgentLike | undefined = options.cold === true ? agent : undefined
  const restoredError = options.restoreError
  const sessionController: SessionControllerLike = {
    async resolveAgent(_sessionId: string): Promise<ResolvedAgentLike | undefined> {
      if (restoredError !== undefined) return { error: restoredError }
      return restoredAgent === undefined ? undefined : { agent: restoredAgent }
    },
  }
  let appendIndex = 0
  const storage: HarnessStorage = {
    async edit(input: unknown): Promise<Record<string, unknown>> {
      calls.delegated.push(input)
      return { delegated: true, input }
    },
    async append(session, type, change) {
      const index = appendIndex++
      options.beforeAppend?.(state, index)
      const data = typeof change === 'function' ? change(state) : change
      if (data === undefined) return
      calls.appended.push({ session, type, data })
      if (type === 'plugin:timeline/remove') {
        const index = state.view.trees.findIndex(tree => tree.id === data.treeId)
        if (index < 0) return
        state.view.trees = state.view.trees.filter(tree => tree.id !== data.treeId)
        if (state.view.activeTreeId === data.treeId) {
          state.view.activeTreeId = state.view.trees[index]?.id ?? state.view.trees.at(-1)?.id ?? null
        }
      }
    },
    stateOf(_session: SessionLike): TimelineStateLike {
      return state
    },
  }
  function getService(name: 'sessionController'): SessionControllerLike | undefined
  function getService(name: string): unknown
  function getService(name: string): unknown {
    return name === 'sessionController' ? sessionController : undefined
  }
  const ctx: HostContext = {
    timeline: storage,
    tools: {
      register(tool) {
        calls.tools.set(tool.name, tool)
        return () => {
          if (calls.tools.get(tool.name) === tool) calls.tools.delete(tool.name)
        }
      },
    },
    agents: { get: id => (id === 'session-1' ? liveAgent : undefined) },
    sessions: {
      async flush(_session: SessionLike) {
        calls.flushes += 1
        if (options.flush !== undefined) {
          return typeof options.flush === 'function' ? await options.flush(calls.flushes) : options.flush
        }
        return true
      },
    },
    get: getService,
    logger: {
      warn(message: string, error?: unknown) {
        calls.warnings.push({ message, error })
      },
    },
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') calls.effectCleanups.push(cleanup)
    },
    inject(dependencies, callback) {
      if (dependencies.includes('commands')) {
        const commands: CommandRegistryLike = {
          register(definition) {
            calls.commands.set(definition.name, definition)
            return () => { calls.commands.delete(definition.name) }
          },
        }
        callback({ ...ctx, commands } as HostInjectionScope)
      }
      if (dependencies.includes('connection') && dependencies.includes('webServer')) {
        const connection: HostInjectionScope['connection'] = {
          rpc: {
            handle(channel, handler) {
              calls.rpcHandlers.set(channel, handler)
              return () => { calls.rpcHandlers.delete(channel) }
            },
          },
        }
        callback({ ...ctx, connection } as HostInjectionScope)
      }
    },
  }
  const originalEdit = storage.edit
  apply(ctx)
  const dispose = () => {
    for (const cleanup of calls.effectCleanups.splice(0)) cleanup()
  }
  return { ctx, storage, agent, state, calls, originalEdit, dispose }
}

type Harness = ReturnType<typeof createHarness>

function task(
  id: string,
  status: TimelineTaskLike['status'] = 'done',
  parent: string | null = null,
): TimelineTaskLike {
  return { id, parent, status }
}

async function runCommand(h: Harness, rawInput: string): Promise<CommandResultLike> {
  const command = h.calls.commands.get('timeline-fix')
  assert.ok(command, 'timeline-fix command is registered')
  return await command.handler({ agent: h.agent, rawInput })
}

async function runCleanup(
  h: Harness,
  args: unknown = {},
  signal: AbortSignal = new AbortController().signal,
): Promise<CompletedTreeCleanupResult> {
  const tool = h.calls.tools.get(CLEANUP_TOOL_NAME)
  assert.ok(tool, 'completed tree cleanup tool is registered')
  const value = await tool.execute(args, { agent: h.agent, signal })
  assert.ok(typeof value === 'object' && value !== null && 'content' in value)
  const { content } = value as { content: unknown }
  assert.equal(typeof content, 'string')
  return JSON.parse(content as string) as CompletedTreeCleanupResult
}

test('remove queues context without waking the model', async () => {
  const h = createHarness()
  const result = await h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'tree-1' })

  assert.deepEqual(result, { action: 'remove', removed: true, notified: true, draft: false })
  assert.equal(h.calls.followups, 0)
  assert.equal(h.calls.delegated.length, 0)
  assert.equal(h.calls.appended.length, 1)
  assert.deepEqual(h.calls.appended[0], {
    session: h.agent.session,
    type: 'plugin:timeline/remove',
    data: { version: 1, sessionId: 'session-1', treeId: 'tree-1' },
  })
  assert.equal(h.calls.injected.length, 1)
  const notice = h.calls.injected[0]
  assert.equal(notice.role, 'user')
  assert.deepEqual(notice.source, { kind: 'dsh-timeline-fix' })
  assert.equal(typeof notice.id, 'string')
  assert.ok(notice.id.length > 0)
  assert.deepEqual(notice.content, [{
    type: 'text',
    text: 'User removed task tree "Plan" (tree-1) from this session. Leave it removed unless the user requests it again.',
  }])
  assert.equal(h.calls.flushes, 2)
  assert.equal(h.state.view.trees.length, 0)
})

test('draft removal before the first turn does not queue a notice', async () => {
  const h = createHarness({ hasTurn: false })
  const result = await h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'tree-1' })

  assert.deepEqual(result, { action: 'remove', removed: true, notified: false, draft: true })
  assert.equal(h.calls.appended.length, 1)
  assert.equal(h.calls.injected.length, 0)
  assert.equal(h.calls.followups, 0)
})

test('draft removal after the conversation started is rejected before writing', async () => {
  const h = createHarness({ hasTurn: true })
  await assert.rejects(
    h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'tree-1', draft: true }),
    /This conversation has started/,
  )
  assert.equal(h.calls.appended.length, 0)
  assert.equal(h.calls.injected.length, 0)
})

test('removing an unknown tree is a quiet no-op', async () => {
  const h = createHarness()
  const result = await h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'missing' })

  assert.deepEqual(result, { action: 'remove', removed: false, notified: false, draft: false })
  assert.equal(h.calls.appended.length, 0)
  assert.equal(h.calls.injected.length, 0)
  assert.equal(h.calls.followups, 0)
})

test('a failed context injection keeps the removal and reports notified false', async () => {
  const failure = new Error('inbox unavailable')
  const h = createHarness({ injectError: failure })
  const result = await h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'tree-1' })

  assert.deepEqual(result, { action: 'remove', removed: true, notified: false, draft: false })
  assert.equal(h.calls.appended.length, 1)
  assert.equal(h.calls.injected.length, 0)
  assert.equal(h.calls.warnings.length, 1)
  assert.match(h.calls.warnings[0].message, /context notice failed/)
  assert.equal(h.calls.warnings[0].error, failure)
  assert.equal(h.calls.flushes, 1)
})

test('a failed flush after injection reports notified false and keeps the notice', async () => {
  const h = createHarness({ flush: count => count === 1 })
  const result = await h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'tree-1' })

  assert.deepEqual(result, { action: 'remove', removed: true, notified: false, draft: false })
  assert.equal(h.calls.appended.length, 1)
  assert.equal(h.calls.injected.length, 1)
  assert.equal(h.calls.warnings.length, 1)
})

test('an initial flush failure rejects before removing the tree', async () => {
  const h = createHarness({ flush: false })
  await assert.rejects(
    h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'tree-1' }),
    /durable session persistence/,
  )
  assert.equal(h.calls.appended.length, 0)
  assert.equal(h.calls.injected.length, 0)
})

test('non-remove edits and malformed removals delegate to the original method', async () => {
  const h = createHarness()
  const annotate = { action: 'annotate', sessionId: 'session-1', target: { kind: 'tree', tree: 'tree-1' }, id: 'note-1', text: 'hi' }
  assert.deepEqual(await h.storage.edit(annotate), { delegated: true, input: annotate })
  assert.equal(h.calls.delegated.at(-1), annotate)

  const malformed = { action: 'remove', sessionId: 'session-1', tree: 'tree-1', extra: true }
  assert.deepEqual(await h.storage.edit(malformed), { delegated: true, input: malformed })
  assert.equal(h.calls.delegated.at(-1), malformed)
  assert.equal(h.calls.appended.length, 0)
})

test('a cold session resolves its agent through the session controller', async () => {
  const h = createHarness({ cold: true })
  const result = await h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'tree-1' })
  assert.equal(result.removed, true)
  assert.equal(h.calls.injected.length, 1)
})

test('a session-controller restore error is surfaced', async () => {
  const h = createHarness({ cold: true, restoreError: new Error('restore failed') })
  await assert.rejects(
    h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'tree-1' }),
    /restore failed/,
  )
  assert.equal(h.calls.appended.length, 0)
})

test('an unknown session is rejected like the official edit', async () => {
  const h = createHarness()
  await assert.rejects(
    h.storage.edit({ action: 'remove', sessionId: 'session-other', tree: 'tree-1' }),
    /Open the conversation before editing Timeline/,
  )
})

test('dispose restores the original edit method and removes the command', async () => {
  const h = createHarness()
  assert.notEqual(h.storage.edit, h.originalEdit)
  assert.ok(h.calls.commands.has('timeline-fix'))
  assert.ok(h.calls.tools.has(CLEANUP_TOOL_NAME))
  h.dispose()
  assert.equal(h.storage.edit, h.originalEdit)
  assert.equal(h.calls.commands.has('timeline-fix'), false)
  assert.equal(h.calls.tools.has(CLEANUP_TOOL_NAME), false)
  const input = { action: 'remove', sessionId: 'session-1', tree: 'tree-1' }
  assert.deepEqual(await h.storage.edit(input), { delegated: true, input })
})

test('installQuietRemoval can be disposed independently and only once', async () => {
  const h = createHarness()
  h.dispose()
  const original = h.storage.edit
  const dispose = installQuietRemoval(h.ctx)
  assert.notEqual(h.storage.edit, original)
  dispose()
  assert.equal(h.storage.edit, original)
  dispose()
  assert.equal(h.storage.edit, original)
})

test('parseRemoveRequest trims IDs and rejects non-remove shapes', () => {
  assert.deepEqual(
    parseRemoveRequest({ action: 'remove', sessionId: 's', tree: '  tree-1  ' }),
    { action: 'remove', sessionId: 's', tree: 'tree-1' },
  )
  assert.equal(parseRemoveRequest({ action: 'remove', sessionId: 's', tree: '   ' }), undefined)
  assert.equal(parseRemoveRequest({ action: 'remove', sessionId: 's', tree: 't', draft: 'yes' }), undefined)
  assert.equal(parseRemoveRequest({ action: 'select', sessionId: 's', tree: 't' }), undefined)
  assert.equal(parseRemoveRequest(null), undefined)
})

test('removalNotice is a fresh context injection attributed to this plugin', () => {
  const first = removalNotice({ id: 'tree-1', title: 'Plan' })
  const second = removalNotice({ id: 'tree-1', title: 'Plan' })
  assert.notEqual(first.id, second.id)
  assert.equal(first.role, 'user')
  assert.deepEqual(first.source, { kind: 'dsh-timeline-fix' })
  assert.deepEqual(first.source, second.source)
  assert.deepEqual(first.content, second.content)
})

test('the plugin entry declares its Timeline dependency and installs the fix as an effect', async () => {
  assert.equal(name, 'timeline-fix')
  assert.ok(inject.includes('timeline'))
  assert.ok(inject.includes('tools'))
  const h = createHarness()
  assert.equal(h.calls.commands.has('timeline-fix'), true)
  assert.equal(h.calls.tools.has(CLEANUP_TOOL_NAME), true)
  const result = await h.storage.edit({ action: 'remove', sessionId: 'session-1', tree: 'tree-1' })
  assert.equal(result.removed, true)
  assert.equal(h.calls.injected.length, 1)
  assert.equal(h.calls.followups, 0)
})

test('command list shows usage and current tree IDs', async () => {
  const h = createHarness()
  const bare = await runCommand(h, '')
  assert.equal(bare.kind, 'success')
  assert.match(bare.text, /Usage: \/timeline-fix list \| delete <tree-id>/)
  assert.match(bare.text, /"Plan" — tree-1/)
  const list = await runCommand(h, 'list')
  assert.equal(list.kind, 'success')
  assert.match(list.text, /Current task trees:/)
  assert.match(list.text, /tree-1/)
})

test('command batch-deletes trees in one maintenance and injects one combined notice', async () => {
  const h = createHarness({
    trees: [
      { id: 'tree-1', title: 'First' },
      { id: 'tree-2', title: 'Second' },
      { id: 'tree-3', title: 'Keep' },
    ],
  })
  const result = await runCommand(h, 'delete tree-1 tree-2')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /Removed 2 task trees:/)
  assert.match(result.text, /Context queued for the next message or tool call/)
  assert.deepEqual(h.calls.appended.map(item => item.data.treeId), ['tree-1', 'tree-2'])
  assert.equal(h.calls.injected.length, 1)
  assert.deepEqual(h.calls.injected[0].source, { kind: 'dsh-timeline-fix' })
  assert.deepEqual(h.calls.injected[0].content, [{
    type: 'text',
    text: 'User removed task trees "First" (tree-1), "Second" (tree-2) from this session. Leave them removed unless the user requests it again.',
  }])
  assert.equal(h.calls.followups, 0)
  assert.deepEqual(h.state.view.trees.map(tree => tree.id), ['tree-3'])
})

test('command batch delete reports unknown IDs and leaves them untouched', async () => {
  const h = createHarness({
    trees: [
      { id: 'tree-1', title: 'First' },
      { id: 'tree-2', title: 'Second' },
    ],
  })
  const result = await runCommand(h, 'rm tree-1 missing')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /Removed 1 task tree:/)
  assert.match(result.text, /Unknown tree IDs left untouched: missing/)
  assert.deepEqual(h.calls.appended.map(item => item.data.treeId), ['tree-1'])
  assert.equal(h.calls.injected.length, 1)
  assert.match(h.calls.injected[0].content[0].text, /tree "First" \(tree-1\)/)
})

test('command rejects duplicate IDs and invalid verbs without writing', async () => {
  const h = createHarness()
  const duplicate = await runCommand(h, 'delete tree-1 tree-1')
  assert.equal(duplicate.kind, 'error')
  assert.match(duplicate.text, /only once/)
  const missing = await runCommand(h, 'delete')
  assert.equal(missing.kind, 'error')
  assert.match(missing.text, /Usage/)
  const invalid = await runCommand(h, 'frobnicate tree-1')
  assert.equal(invalid.kind, 'error')
  assert.equal(h.calls.appended.length, 0)
})

test('command on a draft session removes trees without injecting a notice', async () => {
  const h = createHarness({ hasTurn: false })
  const result = await runCommand(h, 'delete tree-1')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /has not started yet, so no model notice was queued/)
  assert.equal(h.calls.appended.length, 1)
  assert.equal(h.calls.injected.length, 0)
})

test('busy command removes old trees and keeps the active tree with an explicit reason', async () => {
  const h = createHarness({
    running: true,
    trees: [
      { id: 'tree-1', title: 'First' },
      { id: 'tree-2', title: 'Current' },
      { id: 'tree-3', title: 'Third' },
    ],
    activeTreeId: 'tree-2',
  })
  const result = await runCommand(h, 'delete tree-1 tree-2 tree-3')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /Removed 2 task trees:/)
  assert.match(result.text, /Kept the active task tree while the agent is busy:/)
  assert.match(result.text, /"Current" — tree-2/)
  assert.deepEqual(h.calls.appended.map(item => item.data.treeId), ['tree-1', 'tree-3'])
  assert.equal(h.calls.injected.length, 1)
  assert.deepEqual(h.calls.injected[0].source, { kind: 'dsh-timeline-fix' })
  assert.match(h.calls.injected[0].content[0].text, /"First" \(tree-1\), "Third" \(tree-3\)/)
  assert.doesNotMatch(h.calls.injected[0].content[0].text, /Current/)
  assert.equal(h.calls.followups, 0)
  assert.equal(h.calls.maintenanceCalls, 0)
  assert.deepEqual(h.state.view.trees.map(tree => tree.id), ['tree-2'])
  assert.equal(h.state.view.activeTreeId, 'tree-2')
})

test('busy command selecting only the active tree reports why nothing was removed', async () => {
  const h = createHarness({
    running: true,
    trees: [
      { id: 'tree-1', title: 'Current' },
      { id: 'tree-2', title: 'Old' },
    ],
    activeTreeId: 'tree-1',
  })
  const result = await runCommand(h, 'delete tree-1')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /No task trees were removed\./)
  assert.match(result.text, /Kept the active task tree while the agent is busy:/)
  assert.equal(h.calls.appended.length, 0)
  assert.equal(h.calls.injected.length, 0)
  assert.equal(h.state.view.trees.length, 2)
})

test('idle command still removes the active tree and moves activeTreeId like official Timeline', async () => {
  const h = createHarness({
    trees: [
      { id: 'tree-1', title: 'Current' },
      { id: 'tree-2', title: 'Next' },
    ],
    activeTreeId: 'tree-1',
  })
  const result = await runCommand(h, 'delete tree-1')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /Removed 1 task tree:/)
  assert.doesNotMatch(result.text, /Kept the active/)
  assert.deepEqual(h.calls.appended.map(item => item.data.treeId), ['tree-1'])
  assert.deepEqual(h.state.view.trees.map(tree => tree.id), ['tree-2'])
  assert.equal(h.state.view.activeTreeId, 'tree-2')
  assert.equal(h.calls.injected.length, 1)
  assert.equal(h.calls.maintenanceCalls, 1)
})

test('an active-work maintenance error falls back to busy removal without deleting the active tree', async () => {
  const h = createHarness({
    maintenanceError: new Error('agent "session-1" already has active work'),
    trees: [
      { id: 'tree-1', title: 'Old' },
      { id: 'tree-2', title: 'Current' },
    ],
    activeTreeId: 'tree-2',
  })
  const result = await runCommand(h, 'delete tree-1 tree-2')
  assert.equal(result.kind, 'success')
  assert.deepEqual(h.calls.appended.map(item => item.data.treeId), ['tree-1'])
  assert.deepEqual(h.state.view.trees.map(tree => tree.id), ['tree-2'])
  assert.match(result.text, /Kept the active task tree/)
  assert.equal(h.calls.maintenanceCalls, 1)
})

test('a non-busy maintenance failure is surfaced and never triggers the fallback', async () => {
  const h = createHarness({ maintenanceError: new Error('maintenance unavailable') })
  const result = await runCommand(h, 'delete tree-1')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /maintenance unavailable/)
  assert.equal(h.calls.appended.length, 0)
  assert.equal(h.calls.maintenanceCalls, 1)
})

test('command requires an agent session', async () => {
  const h = createHarness()
  const command = h.calls.commands.get('timeline-fix')
  assert.ok(command)
  const result = await command.handler({ rawInput: 'list' })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /requires an agent session/)
})

test('manager RPC removes old trees while busy and reports retained, unknown, and notice state', async () => {
  const h = createHarness({
    running: true,
    trees: [
      { id: 'tree-1', title: 'First' },
      { id: 'tree-2', title: 'Current' },
      { id: 'tree-3', title: 'Third' },
    ],
    activeTreeId: 'tree-2',
  })
  const handler = h.calls.rpcHandlers.get(MANAGER_CHANNEL)
  assert.ok(handler)
  const result = await handler(
    'remove',
    { sessionId: 'session-1', treeIds: ['tree-1', 'tree-2', 'tree-3', 'missing'] },
    new AbortController().signal,
    { principal: { kind: 'owner' } },
  )
  assert.deepEqual(result, {
    ok: true,
    value: {
      removed: [
        { id: 'tree-1', title: 'First' },
        { id: 'tree-3', title: 'Third' },
      ],
      keptActive: [{ id: 'tree-2', title: 'Current' }],
      unknown: ['missing'],
      notified: true,
      draft: false,
      busy: true,
    },
  })
  assert.deepEqual(h.calls.appended.map(item => item.data.treeId), ['tree-1', 'tree-3'])
  assert.equal(h.calls.injected.length, 1)
  assert.match(h.calls.injected[0].content[0].text, /"First" \(tree-1\), "Third" \(tree-3\)/)
  assert.equal(h.calls.followups, 0)
})

test('manager RPC is owner-only and validates method, payload, session, and cancellation', async () => {
  const h = createHarness()
  const handler = h.calls.rpcHandlers.get(MANAGER_CHANNEL)
  assert.ok(handler)
  const signal = new AbortController().signal
  const owner = { principal: { kind: 'owner' } }
  const denied = await handler('remove', { sessionId: 'session-1', treeIds: ['tree-1'] }, signal, { principal: { kind: 'guest' } })
  assert.deepEqual(denied, {
    ok: false,
    error: { code: 'timeline-fix/forbidden', message: 'Timeline Fix requests require owner access.', details: {} },
  })
  const wrongMethod = await handler('edit', { sessionId: 'session-1', treeIds: ['tree-1'] }, signal, owner)
  assert.equal(wrongMethod.ok, false)
  assert.equal(wrongMethod.error.code, 'timeline-fix/forbidden')
  const invalid = await handler('remove', { sessionId: 'session-1', treeIds: ['tree-1', 'tree-1'] }, signal, owner)
  assert.equal(invalid.ok, false)
  assert.equal(invalid.error.code, 'timeline-fix/invalid-request')
  const unavailable = await handler('remove', { sessionId: 'session-other', treeIds: ['tree-1'] }, signal, owner)
  assert.equal(unavailable.ok, false)
  assert.equal(unavailable.error.code, 'timeline-fix/session-unavailable')
  assert.equal(h.calls.appended.length, 0)
  assert.equal(h.calls.injected.length, 0)
})

test('parseBatchRemoveRequest trims IDs and rejects malformed payloads', () => {
  assert.deepEqual(
    parseBatchRemoveRequest({ sessionId: 's', treeIds: [' tree-1 ', 'tree-2'] }),
    { sessionId: 's', treeIds: ['tree-1', 'tree-2'] },
  )
  assert.equal(parseBatchRemoveRequest(null), undefined)
  assert.equal(parseBatchRemoveRequest({ sessionId: 's', treeIds: [] }), undefined)
  assert.equal(parseBatchRemoveRequest({ sessionId: 's', treeIds: ['tree-1', 'tree-1'] }), undefined)
  assert.equal(parseBatchRemoveRequest({ sessionId: 's', treeIds: ['   '] }), undefined)
  assert.equal(parseBatchRemoveRequest({ sessionId: 's', treeIds: ['tree-1'], extra: true }), undefined)
  assert.equal(parseBatchRemoveRequest({ sessionId: '', treeIds: ['tree-1'] }), undefined)
  assert.equal(parseBatchRemoveRequest({ sessionId: 's', treeIds: [1] }), undefined)
})

test('completion requires every effective task leaf to be done', () => {
  assert.equal(isTreeCompleted({ tasks: [task('a')] }), true)
  assert.equal(isTreeCompleted({ tasks: [] }), false)
  assert.equal(isTreeCompleted({ tasks: [task('a', 'pending')] }), false)
  assert.equal(isTreeCompleted({ tasks: [task('a', 'active')] }), false)
  assert.equal(isTreeCompleted({ tasks: [task('a', 'paused')] }), false)
  assert.equal(isTreeCompleted({ tasks: [task('a', 'blocked')] }), false)
  assert.equal(isTreeCompleted({ tasks: [task('a', 'retired')] }), false)
  assert.equal(isTreeCompleted({ tasks: [task('a'), task('b', 'pending')] }), false)
  assert.equal(isTreeCompleted({ tasks: [task('a'), task('b', 'retired')] }), true)
  assert.equal(
    isTreeCompleted({ tasks: [task('group', 'done'), task('child', 'pending', 'group')] }),
    false,
  )
  assert.equal(
    isTreeCompleted({ tasks: [task('group', 'active'), task('child', 'done', 'group')] }),
    true,
  )
  assert.equal(
    isTreeCompleted({ tasks: [task('group', 'retired'), task('child', 'done', 'group')] }),
    false,
  )
})

test('cleanup protection always prioritizes the current tree and otherwise requires completion', () => {
  const complete: TimelineTaskTree = { id: 'complete', title: 'Complete', tasks: [task('a')] }
  const incomplete: TimelineTaskTree = {
    id: 'incomplete',
    title: 'Incomplete',
    tasks: [task('a', 'pending')],
  }
  assert.equal(cleanupProtectionReason(complete, 'other'), undefined)
  assert.equal(cleanupProtectionReason(incomplete, 'other'), 'incomplete')
  assert.equal(cleanupProtectionReason(complete, 'complete'), 'current')
  assert.equal(cleanupProtectionReason(incomplete, 'incomplete'), 'current')
})

test('parseCleanupToolArgs validates optional tree IDs before any write', () => {
  assert.deepEqual(parseCleanupToolArgs(undefined), {})
  assert.deepEqual(parseCleanupToolArgs({}), {})
  assert.deepEqual(parseCleanupToolArgs({ tree_ids: [] }), { treeIds: [] })
  assert.deepEqual(
    parseCleanupToolArgs({ tree_ids: [' tree-1 ', 'tree-2'] }),
    { treeIds: ['tree-1', 'tree-2'] },
  )
  assert.throws(() => parseCleanupToolArgs(null), /Expected an object/)
  assert.throws(() => parseCleanupToolArgs([]), /Expected an object/)
  assert.throws(() => parseCleanupToolArgs({ extra: true }), /Unknown argument: extra/)
  assert.throws(() => parseCleanupToolArgs({ tree_ids: 'tree-1' }), /must be an array/)
  assert.throws(() => parseCleanupToolArgs({ tree_ids: [1] }), /must be a string/)
  assert.throws(() => parseCleanupToolArgs({ tree_ids: ['   '] }), /1 to 80 characters/)
  assert.throws(() => parseCleanupToolArgs({ tree_ids: ['x'.repeat(81)] }), /1 to 80 characters/)
  assert.throws(
    () => parseCleanupToolArgs({ tree_ids: ['tree-1', ' tree-1 '] }),
    /must not repeat/,
  )
  assert.throws(
    () => parseCleanupToolArgs({ tree_ids: Array.from({ length: 201 }, (_, index) => `tree-${index}`) }),
    /at most 200 IDs/,
  )
})

test('cleanup tool registers on the tool registry and renders its canonical text output', () => {
  const h = createHarness()
  const tool = h.calls.tools.get(CLEANUP_TOOL_NAME)
  assert.ok(tool)
  assert.equal(tool.name, CLEANUP_TOOL_NAME)
  assert.equal(tool.host, 'independent')
  assert.match(tool.description, /non-retired task leaves/u)
  assert.match(tool.description, /Incomplete, empty, fully retired, and current trees are kept/u)
  const parameters = tool.parameters as {
    properties?: { tree_ids?: { type?: string; items?: { type?: string } } }
  }
  assert.equal(parameters.properties?.tree_ids?.type, 'array')
  assert.equal(parameters.properties?.tree_ids?.items?.type, 'string')
  const outputSchema = tool.output.schema as {
    required?: string[]
    properties?: { content?: { type?: string; required?: unknown } }
  }
  assert.deepEqual(outputSchema.required, ['content'])
  assert.equal(outputSchema.properties?.content?.type, 'string')
  assert.equal(outputSchema.properties?.content?.required, undefined)
  assert.deepEqual(
    tool.output.render({}, { content: '{"removed":[],"protected":[],"unknown":[]}' }),
    [{ type: 'text', text: '{"removed":[],"protected":[],"unknown":[]}' }],
  )
})

test('cleanup removes only completed historical trees and protects every other state', async () => {
  const h = createHarness({
    running: true,
    activeTreeId: 'active-done',
    trees: [
      { id: 'old-done', title: 'Old done', tasks: [task('a')] },
      { id: 'active-done', title: 'Active done', tasks: [task('a')] },
      {
        id: 'nested-done',
        title: 'Nested done',
        tasks: [task('group', 'done'), task('child', 'done', 'group')],
      },
      { id: 'old-pending', title: 'Old pending', tasks: [task('a', 'pending')] },
      { id: 'old-active', title: 'Old active', tasks: [task('a', 'active')] },
      { id: 'old-paused', title: 'Old paused', tasks: [task('a', 'paused')] },
      { id: 'old-blocked', title: 'Old blocked', tasks: [task('a', 'blocked')] },
      {
        id: 'mixed-group',
        title: 'Mixed group',
        tasks: [task('group', 'done'), task('child', 'pending', 'group')],
      },
      { id: 'retired-only', title: 'Retired only', tasks: [task('a', 'retired')] },
      { id: 'empty-tree', title: 'Empty tree', tasks: [] },
    ],
  })
  const result = await runCleanup(h)

  assert.deepEqual(result, {
    removed: [
      { id: 'old-done', title: 'Old done' },
      { id: 'nested-done', title: 'Nested done' },
    ],
    protected: [
      { id: 'active-done', title: 'Active done', reason: 'current' },
      { id: 'old-pending', title: 'Old pending', reason: 'incomplete' },
      { id: 'old-active', title: 'Old active', reason: 'incomplete' },
      { id: 'old-paused', title: 'Old paused', reason: 'incomplete' },
      { id: 'old-blocked', title: 'Old blocked', reason: 'incomplete' },
      { id: 'mixed-group', title: 'Mixed group', reason: 'incomplete' },
      { id: 'retired-only', title: 'Retired only', reason: 'incomplete' },
      { id: 'empty-tree', title: 'Empty tree', reason: 'incomplete' },
    ],
    unknown: [],
  })
  assert.deepEqual(h.calls.appended.map(item => item.data.treeId), ['old-done', 'nested-done'])
  assert.equal(h.calls.injected.length, 0)
  assert.equal(h.calls.followups, 0)
  assert.equal(h.calls.maintenanceCalls, 0)
  assert.deepEqual(
    h.state.view.trees.map(tree => tree.id),
    ['active-done', 'old-pending', 'old-active', 'old-paused', 'old-blocked', 'mixed-group', 'retired-only', 'empty-tree'],
  )
  assert.equal(h.state.view.activeTreeId, 'active-done')
})

test('cleanup with explicit IDs considers only those trees and reports unknown IDs', async () => {
  const h = createHarness({
    running: true,
    activeTreeId: 'current',
    trees: [
      { id: 'old-done', title: 'Old done', tasks: [task('a')] },
      { id: 'other-done', title: 'Other done', tasks: [task('a')] },
      { id: 'current', title: 'Current', tasks: [task('a')] },
    ],
  })
  const result = await runCleanup(h, { tree_ids: [' old-done ', 'current', 'missing'] })

  assert.deepEqual(result, {
    removed: [{ id: 'old-done', title: 'Old done' }],
    protected: [{ id: 'current', title: 'Current', reason: 'current' }],
    unknown: ['missing'],
  })
  assert.deepEqual(h.calls.appended.map(item => item.data.treeId), ['old-done'])
  assert.deepEqual(h.state.view.trees.map(tree => tree.id), ['other-done', 'current'])
})

test('cleanup protects the current tree even when the agent is idle', async () => {
  const h = createHarness({
    activeTreeId: 'current',
    trees: [
      { id: 'old-done', title: 'Old done', tasks: [task('a')] },
      { id: 'current', title: 'Current', tasks: [task('a')] },
    ],
  })
  const result = await runCleanup(h)
  assert.deepEqual(result, {
    removed: [{ id: 'old-done', title: 'Old done' }],
    protected: [{ id: 'current', title: 'Current', reason: 'current' }],
    unknown: [],
  })
  assert.equal(h.state.view.activeTreeId, 'current')
  assert.equal(h.calls.injected.length, 0)
})

test('cleanup rechecks completion inside the append queue before deleting', async () => {
  const h = createHarness({
    running: true,
    activeTreeId: null,
    trees: [{ id: 'tree-1', title: 'Old done', tasks: [task('a')] }],
    beforeAppend(state, index) {
      if (index === 0)
        state.view.trees[0] = { id: 'tree-1', title: 'Old done', tasks: [task('a', 'pending')] }
    },
  })
  const result = await runCleanup(h)
  assert.deepEqual(result, {
    removed: [],
    protected: [{ id: 'tree-1', title: 'Old done', reason: 'incomplete' }],
    unknown: [],
  })
  assert.equal(h.calls.appended.length, 0)
  assert.equal(h.state.view.trees.length, 1)
})

test('cleanup rechecks the active tree inside the append queue before each deletion', async () => {
  const h = createHarness({
    running: true,
    activeTreeId: 'tree-3',
    trees: [
      { id: 'tree-1', title: 'Old done', tasks: [task('a')] },
      { id: 'tree-2', title: 'Becomes current', tasks: [task('a')] },
      { id: 'tree-3', title: 'Previously current', tasks: [task('a')] },
    ],
    beforeAppend(state, index) {
      if (index === 1) state.view.activeTreeId = 'tree-2'
    },
  })
  const result = await runCleanup(h, { tree_ids: ['tree-1', 'tree-2'] })
  assert.deepEqual(result, {
    removed: [{ id: 'tree-1', title: 'Old done' }],
    protected: [{ id: 'tree-2', title: 'Becomes current', reason: 'current' }],
    unknown: [],
  })
  assert.deepEqual(h.state.view.trees.map(tree => tree.id), ['tree-2', 'tree-3'])
  assert.equal(h.state.view.activeTreeId, 'tree-2')
})

test('cleanup rejects malformed, duplicate, or agentless calls before writing', async () => {
  const h = createHarness({ running: true })
  await assert.rejects(runCleanup(h, { tree_ids: ['tree-1', 'tree-1'] }), /must not repeat/)
  await assert.rejects(runCleanup(h, { tree_ids: 'tree-1' }), /must be an array/)
  const tool = h.calls.tools.get(CLEANUP_TOOL_NAME)
  assert.ok(tool)
  await assert.rejects(tool.execute({}, {}), /requires an agent session/)
  assert.equal(h.calls.appended.length, 0)
  assert.equal(h.calls.injected.length, 0)
  assert.equal(h.state.view.trees.length, 1)
})

test('cleanup honors an aborted tool signal before writing', async () => {
  const h = createHarness({ running: true })
  const controller = new AbortController()
  controller.abort(new Error('cleanup cancelled'))
  await assert.rejects(runCleanup(h, {}, controller.signal), /cleanup cancelled/)
  assert.equal(h.calls.appended.length, 0)
  assert.equal(h.calls.flushes, 1)
})
