import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, inject, name } from '../lib/index.js'
import { installQuietRemoval, parseRemoveRequest, removalNotice } from '../lib/removal.js'

function createHarness(options = {}) {
  const calls = {
    appended: [],
    injected: [],
    followups: 0,
    delegated: [],
    warnings: [],
    flushes: 0,
    effectCleanups: [],
    commands: new Map(),
  }
  const state = {
    hasTurn: options.hasTurn ?? true,
    view: { trees: [...(options.trees ?? [{ id: 'tree-1', title: 'Plan' }])] },
  }
  const agent = {
    session: { id: 'session-1' },
    inject(message) {
      if (options.injectError !== undefined) throw options.injectError
      calls.injected.push(message)
    },
    followup() {
      calls.followups += 1
    },
    async runMaintenance(task) {
      if (options.maintenanceError !== undefined) throw options.maintenanceError
      return task(new AbortController().signal)
    },
  }
  const liveAgent = options.cold === true ? undefined : agent
  const restoredAgent = options.cold === true ? agent : undefined
  const restoredError = options.restoreError
  const sessionController = {
    async resolveAgent() {
      if (restoredError !== undefined) return { error: restoredError }
      return restoredAgent === undefined ? undefined : { agent: restoredAgent }
    },
  }
  const ctx = {
    timeline: undefined,
    agents: { get: id => (id === 'session-1' ? liveAgent : undefined) },
    sessions: {
      async flush() {
        calls.flushes += 1
        if (options.flush !== undefined) {
          return typeof options.flush === 'function' ? options.flush(calls.flushes) : options.flush
        }
        return true
      },
    },
    get(service) {
      return service === 'sessionController' ? sessionController : undefined
    },
    logger: {
      warn(message, error) {
        calls.warnings.push({ message, error })
      },
    },
    effect(callback) {
      calls.effectCleanups.push(callback())
    },
    inject(dependencies, callback) {
      if (!dependencies.includes('commands')) return
      const commands = {
        register(definition) {
          calls.commands.set(definition.name, definition)
          return () => { calls.commands.delete(definition.name) }
        },
      }
      callback({ ...ctx, commands })
    },
  }
  const storage = {
    async edit(input) {
      calls.delegated.push(input)
      return { delegated: true, input }
    },
    async append(session, type, data) {
      calls.appended.push({ session, type, data })
      if (type === 'plugin:timeline/remove') {
        state.view.trees = state.view.trees.filter(tree => tree.id !== data.treeId)
      }
    },
    stateOf() {
      return state
    },
  }
  ctx.timeline = storage
  const originalEdit = storage.edit
  apply(ctx)
  const dispose = () => {
    for (const cleanup of calls.effectCleanups.splice(0)) cleanup?.()
  }
  return { ctx, storage, agent, state, calls, originalEdit, dispose }
}

async function runCommand(h, rawInput) {
  const command = h.calls.commands.get('timeline-fix')
  assert.ok(command, 'timeline-fix command is registered')
  return command.handler({ agent: h.agent, rawInput })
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
  assert.deepEqual(notice.source, { kind: 'user' })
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
  h.dispose()
  assert.equal(h.storage.edit, h.originalEdit)
  assert.equal(h.calls.commands.has('timeline-fix'), false)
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

test('removalNotice is a fresh plain user message', () => {
  const first = removalNotice({ id: 'tree-1', title: 'Plan' })
  const second = removalNotice({ id: 'tree-1', title: 'Plan' })
  assert.notEqual(first.id, second.id)
  assert.equal(first.role, 'user')
  assert.deepEqual(first.content, second.content)
})

test('the plugin entry declares its Timeline dependency and installs the fix as an effect', async () => {
  assert.equal(name, 'timeline-fix')
  assert.ok(inject.includes('timeline'))
  const h = createHarness()
  assert.equal(h.calls.commands.has('timeline-fix'), true)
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

test('command reports a busy agent without changing the trees', async () => {
  const h = createHarness({ maintenanceError: new Error('agent "session-1" already has active work') })
  const result = await runCommand(h, 'delete tree-1')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /Wait for the current turn to finish/)
  assert.equal(h.calls.appended.length, 0)
})

test('command requires an agent session', async () => {
  const h = createHarness()
  const command = h.calls.commands.get('timeline-fix')
  const result = await command.handler({ rawInput: 'list' })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /requires an agent session/)
})
