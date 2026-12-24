import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const ACTIVE_TREE = 'active'
const NOTICE_SOURCE = 'dsh-timeline-fix'
const HOLD_PROMPT = 'timeline-fix-smoke: hold this model request open'
const timeoutMs = 15_000

interface RecordValue {
  [key: string]: unknown
}

interface TextBlock {
  type: 'text'
  text: string
}

interface UserMessage {
  id: string
  role: 'user'
  source: { kind: string }
  content: TextBlock[]
}

interface AgentLike {
  readonly session: Session
  readonly status: 'idle' | 'running'
  readonly inbox: {
    readonly nextStep: readonly UserMessage[]
  }
  followup(message: UserMessage): void
  whenIdle(): Promise<void>
}

interface AgentHandle {
  readonly agent: AgentLike
  dispose(): Promise<void>
}

interface Session {
  readonly id: string
}

interface AgentRegistry {
  create(options: {
    sessionId: string
    meta: { cwd: string }
    agentOptions: { provider: string; model: string }
  }): Promise<AgentHandle>
}

interface TimelineTree {
  readonly id: string
  readonly title: string
}

interface TimelineState {
  readonly hasTurn: boolean
  readonly view: {
    readonly trees: readonly TimelineTree[]
    readonly activeTreeId: string | null
  }
}

interface TimelineService {
  edit(input: RecordValue): Promise<unknown>
  stateOf(session: Session): TimelineState
}

interface CleanupTool {
  execute(args: unknown, exec: { agent: AgentLike; signal: AbortSignal }): Promise<unknown>
}

interface ToolRegistry {
  get(name: string, scope?: AgentLike): CleanupTool | undefined
}

interface CommandExecution {
  readonly result: {
    readonly kind: 'success' | 'error'
    readonly text?: string
  }
}

interface CommandRuntime {
  execute(
    agent: AgentLike,
    line: string,
    attachments: readonly unknown[],
    signal: AbortSignal,
  ): Promise<CommandExecution | undefined>
}

interface SessionHandle {
  read(): Promise<{ readonly events: readonly unknown[] }>
  close(): Promise<void>
}

interface SessionPersistence {
  open(sessionId: string, access: 'read'): Promise<SessionHandle>
}

interface RequestMessage {
  readonly role: string
  readonly content: unknown
}

interface GenerateOptions {
  readonly provider: string
  readonly model: string
  readonly messages: readonly RequestMessage[]
  readonly signal?: AbortSignal
}

type StreamChunk = RecordValue

interface LlmAdapter {
  providerInfo(provider: string): { id: string; name: string }
  providerRetryPolicy(provider: string): undefined
  listModels(provider: string): Promise<readonly never[]>
  resolveModel(provider: string, model: string): Promise<{ provider: string; id: string; name: string }>
  prepareCall(provider: string, model: string): Promise<{
    model: { provider: string; id: string; name: string }
    stream(options: GenerateOptions): AsyncIterable<StreamChunk>
  }>
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>
}

interface LlmRuntime {
  registerAdapter(providers: string[], adapter: LlmAdapter): () => void
}

/** Runtime context fields used by the real-profile behavior checks. */
export interface BehaviorContext {
  get<T = unknown>(name: string): T
}

interface ModelCall {
  readonly provider: string
  readonly model: string
  readonly messages: readonly RequestMessage[]
}

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTextBlock(value: unknown): value is TextBlock {
  return isRecord(value) && value.type === 'text' && typeof value.text === 'string'
}

function messageText(message: UserMessage): string {
  return message.content.map(block => block.text).join('\n')
}

function requestText(message: RequestMessage): string {
  if (typeof message.content === 'string') return message.content
  if (!Array.isArray(message.content)) return ''
  return message.content
    .filter(isTextBlock)
    .map(block => block.text)
    .join('\n')
}

function userMessage(text: string): UserMessage {
  return {
    id: randomUUID(),
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs} ms`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

interface Gate {
  readonly promise: Promise<void>
  release(): void
}

function createGate(): Gate {
  let release: (() => void) | undefined
  const promise = new Promise<void>(resolve => {
    release = resolve
  })
  let released = false
  return {
    promise,
    release() {
      if (released) return
      released = true
      release?.()
    },
  }
}

async function waitForGate(gate: Gate, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (signal === undefined) return gate.promise
  let abort: (() => void) | undefined
  try {
    await Promise.race([
      gate.promise,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
      }),
    ])
  } finally {
    if (abort !== undefined) signal.removeEventListener('abort', abort)
  }
}

/** A deterministic in-memory model that records every request and never uses the network. */
class LocalLlm implements LlmAdapter {
  readonly calls: ModelCall[] = []
  private gate: Gate | undefined

  holdNext(): void {
    this.gate = createGate()
  }

  releaseHold(): void {
    this.gate?.release()
  }

  providerInfo(provider: string): { id: string; name: string } {
    return { id: provider, name: 'Timeline fix local smoke adapter' }
  }

  providerRetryPolicy(_provider: string): undefined {
    return undefined
  }

  listModels(_provider: string): Promise<readonly never[]> {
    return Promise.resolve([])
  }

  resolveModel(provider: string, model: string): Promise<{ provider: string; id: string; name: string }> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  async prepareCall(provider: string, model: string): Promise<{
    model: { provider: string; id: string; name: string }
    stream(options: GenerateOptions): AsyncIterable<StreamChunk>
  }> {
    return {
      model: await this.resolveModel(provider, model),
      stream: options => this.stream(options),
    }
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push({
      provider: options.provider,
      model: options.model,
      messages: options.messages.map(message => ({ role: message.role, content: message.content })),
    })
    // The loop adds a runtime-context reminder after the prompt, so match the
    // complete marked user message rather than assuming it remains the final one.
    const held = options.messages.some(message =>
      message.role === 'user' && requestText(message) === HOLD_PROMPT) ? this.gate : undefined
    return (async function* (this: LocalLlm): AsyncIterable<StreamChunk> {
      if (held !== undefined) await waitForGate(held, options.signal)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'Local model completed the smoke request.' }
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'text', text: 'Local model completed the smoke request.' },
      }
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'stop' }, replayState: { response: 'local-smoke' } }
    }).call(this)
  }
}

interface Scenario {
  readonly name: string
  readonly handle: AgentHandle
  readonly agent: AgentLike
}

function timelineState(ctx: BehaviorContext, session: Session): TimelineState {
  return ctx.get<TimelineService>('timeline').stateOf(session)
}

function pluginNotices(agent: AgentLike): UserMessage[] {
  return agent.inbox.nextStep.filter(message => message.source.kind === NOTICE_SOURCE)
}

function assertNotice(agent: AgentLike, expectedTreeIds: readonly string[]): UserMessage {
  const notices = pluginNotices(agent)
  assert.equal(notices.length, 1, 'Removal must queue exactly one non-waking context notice.')
  const notice = notices[0]
  assert.ok(notice)
  for (const treeId of expectedTreeIds)
    assert.ok(messageText(notice).includes(treeId), `Context notice must identify removed tree ${treeId}.`)
  return notice
}

async function persistedEvents(ctx: BehaviorContext, sessionId: string): Promise<readonly unknown[]> {
  const persistence = ctx.get<SessionPersistence | undefined>('sessionPersistence')
  assert.ok(persistence, 'The smoke profile must configure durable session persistence.')
  const handle = await withTimeout(persistence.open(sessionId, 'read'), `opening persisted session ${sessionId}`)
  try {
    return (await withTimeout(handle.read(), `reading persisted session ${sessionId}`)).events
  } finally {
    await handle.close()
  }
}

function eventContains(event: unknown, fragments: readonly string[]): boolean {
  const text = JSON.stringify(event)
  return fragments.every(fragment => text.includes(fragment))
}

function turnStarts(events: readonly unknown[]): number {
  return events.filter(event => isRecord(event) && event.type === 'turn/start').length
}

async function assertDurableChanges(
  ctx: BehaviorContext,
  sessionId: string,
  removedTreeIds: readonly string[],
  notice: UserMessage,
): Promise<void> {
  const events = await persistedEvents(ctx, sessionId)
  for (const treeId of removedTreeIds) {
    assert.ok(
      events.some(event => eventContains(event, ['plugin:timeline/remove', JSON.stringify(treeId)])),
      `The removal record for ${treeId} must be readable from durable session persistence.`,
    )
  }
  assert.ok(
    events.some(event => eventContains(event, [JSON.stringify(notice.id), JSON.stringify(NOTICE_SOURCE)])),
    'The queued context notice must be readable from durable session persistence.',
  )
}

async function waitForCalls(fake: LocalLlm, count: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (fake.calls.length < count) {
    if (Date.now() >= deadline) throw new Error(`${label} did not reach the local model within ${timeoutMs} ms`)
    await sleep(10)
  }
}

async function waitForPrompt(
  fake: LocalLlm,
  prompt: string,
  startIndex: number,
  label: string,
): Promise<number> {
  const deadline = Date.now() + timeoutMs
  while (true) {
    const index = fake.calls.findIndex((call, position) =>
      position >= startIndex && call.messages.some(message => message.role === 'user' && requestText(message) === prompt))
    if (index >= 0) return index
    if (Date.now() >= deadline) throw new Error(`${label} did not reach the local model within ${timeoutMs} ms`)
    await sleep(10)
  }
}

async function createWarmAgent(
  ctx: BehaviorContext,
  fake: LocalLlm,
  provider: string,
  model: string,
  workspace: string,
  label: string,
): Promise<Scenario> {
  const sessionId = `session-timeline-fix-${label}-${randomUUID()}`
  const handle = await withTimeout(ctx.get<AgentRegistry>('agents').create({
    sessionId,
    meta: { cwd: workspace },
    agentOptions: { provider, model },
  }), `creating ${label} agent`)
  try {
    const agent = handle.agent
    const before = fake.calls.length
    agent.followup(userMessage(`Start the ${label} smoke session.`))
    await waitForCalls(fake, before + 1, `${label} initial turn`)
    await withTimeout(agent.whenIdle(), `${label} initial turn`)
    assert.equal(agent.status, 'idle')
    assert.equal(timelineState(ctx, agent.session).hasTurn, true, `${label} must have a real completed turn.`)
    return { name: label, handle, agent }
  } catch (error) {
    await handle.dispose()
    throw error
  }
}

async function importTree(
  ctx: BehaviorContext,
  scenario: Scenario,
  title: string,
  taskStatus: 'pending' | 'done' = 'pending',
): Promise<TimelineTree> {
  const checkpoint = {
    format: 'dsh-timeline-tree',
    version: 1,
    title,
    tasks: [{ id: 'smoke-task', title: `Task in ${title}`, status: taskStatus }],
  }
  const result = await ctx.get<TimelineService>('timeline').edit({
    action: 'import',
    sessionId: scenario.agent.session.id,
    id: `import-${randomUUID()}`,
    content: JSON.stringify(checkpoint),
    copy: false,
    continue: false,
  })
  assert.ok(isRecord(result) && result.action === 'import' && typeof result.tree === 'string',
    'Timeline import must return the published tree id.')
  const tree = timelineState(ctx, scenario.agent.session).view.trees.find(item => item.id === result.tree)
  assert.ok(tree, 'Timeline import must publish a real tree in session state.')
  return tree
}

async function runCleanupTool(
  ctx: BehaviorContext,
  scenario: Scenario,
  args: unknown = {},
): Promise<{
  removed: Array<{ id: string; title: string }>
  protected: Array<{ id: string; title: string; reason: string }>
  unknown: string[]
}> {
  const tools = ctx.get<ToolRegistry | undefined>('tools')
  assert.ok(tools, 'The smoke profile must provide the real tool registry.')
  const tool = tools.get('timeline_remove_completed', scenario.agent)
  assert.ok(tool, 'The linked plugin must register timeline_remove_completed.')
  const value = await withTimeout(
    tool.execute(args, { agent: scenario.agent, signal: new AbortController().signal }),
    `executing timeline_remove_completed for ${scenario.name}`,
  )
  assert.ok(isRecord(value) && typeof value.content === 'string',
    'The cleanup tool must return canonical text content.')
  const result: unknown = JSON.parse(value.content)
  assert.ok(isRecord(result) && Array.isArray(result.removed) && Array.isArray(result.protected)
    && Array.isArray(result.unknown), 'The cleanup tool must report removed, protected, and unknown trees.')
  return result as {
    removed: Array<{ id: string; title: string }>
    protected: Array<{ id: string; title: string; reason: string }>
    unknown: string[]
  }
}

async function deleteCommand(
  ctx: BehaviorContext,
  scenario: Scenario,
  treeIds: readonly string[],
): Promise<string> {
  const commands = ctx.get<CommandRuntime | undefined>('commands')
  assert.ok(commands, 'The smoke profile must provide the real command registry.')
  const execution = await withTimeout(commands.execute(
    scenario.agent,
    `/timeline-fix delete ${treeIds.join(' ')}`,
    [],
    new AbortController().signal,
  ), `executing /timeline-fix delete for ${scenario.name}`)
  assert.ok(execution, 'The linked plugin must register /timeline-fix.')
  assert.equal(execution.result.kind, 'success', execution.result.text ?? 'Batch deletion failed.')
  return execution.result.text ?? ''
}

async function verifySingleDelete(ctx: BehaviorContext, fake: LocalLlm, scenario: Scenario): Promise<void> {
  const tree = await importTree(ctx, scenario, 'Single delete smoke tree')
  const callsBefore = fake.calls.length
  const result = await ctx.get<TimelineService>('timeline').edit({
    action: 'remove',
    sessionId: scenario.agent.session.id,
    tree: tree.id,
  })
  assert.deepEqual(result, { action: 'remove', removed: true, notified: true, draft: false })
  assert.equal(scenario.agent.status, 'idle', 'A single removal must not wake the idle agent.')
  assert.equal(fake.calls.length, callsBefore, 'A single removal must make no model request.')
  assert.ok(!timelineState(ctx, scenario.agent.session).view.trees.some(item => item.id === tree.id))
  const notice = assertNotice(scenario.agent, [tree.id])
  await assertDurableChanges(ctx, scenario.agent.session.id, [tree.id], notice)
}

async function verifyBatchDelete(ctx: BehaviorContext, fake: LocalLlm, scenario: Scenario): Promise<void> {
  const first = await importTree(ctx, scenario, 'Batch delete smoke tree one')
  const second = await importTree(ctx, scenario, 'Batch delete smoke tree two')
  const callsBefore = fake.calls.length
  const output = await deleteCommand(ctx, scenario, [first.id, second.id])
  assert.match(output, /Context queued for the next message or tool call/u)
  assert.equal(scenario.agent.status, 'idle', 'An idle batch deletion must not wake the agent.')
  assert.equal(fake.calls.length, callsBefore, 'An idle batch deletion must make no model request.')
  const remaining = timelineState(ctx, scenario.agent.session).view.trees
  assert.ok(!remaining.some(item => item.id === first.id || item.id === second.id))
  const notice = assertNotice(scenario.agent, [first.id, second.id])
  await assertDurableChanges(ctx, scenario.agent.session.id, [first.id, second.id], notice)
}

async function verifyBusyDelete(ctx: BehaviorContext, fake: LocalLlm, scenario: Scenario): Promise<void> {
  const oldOne = await importTree(ctx, scenario, 'Busy delete old tree one')
  const oldTwo = await importTree(ctx, scenario, 'Busy delete old tree two')
  const active = await importTree(ctx, scenario, 'Busy delete active tree')
  assert.equal(timelineState(ctx, scenario.agent.session).view.activeTreeId, active.id)

  const callsBefore = fake.calls.length
  fake.holdNext()
  scenario.agent.followup(userMessage(HOLD_PROMPT))
  const busyCallIndex = await waitForPrompt(fake, HOLD_PROMPT, callsBefore, 'busy-true turn')
  const busyCall = fake.calls[busyCallIndex]
  assert.equal(scenario.agent.status, 'running',
    `The real agent must be running during the busy-delete check: ${JSON.stringify(busyCall?.messages.map(message => ({ role: message.role, text: requestText(message) })))}`)

  const output = await deleteCommand(ctx, scenario, [oldOne.id, oldTwo.id, active.id])
  assert.match(output, /Context queued for the next message or tool call/u)
  assert.match(output, /Kept the active task tree while the agent is busy/u)
  const state = timelineState(ctx, scenario.agent.session)
  assert.deepEqual(state.view.trees.map(tree => tree.id), [active.id], 'Only the active tree must remain.')
  assert.equal(state.view.activeTreeId, active.id)
  assert.equal(fake.calls.length, busyCallIndex + 1, 'Busy removal must not make an additional model request.')
  const notice = assertNotice(scenario.agent, [oldOne.id, oldTwo.id])
  assert.ok(!messageText(notice).includes(active.id), 'The retained active tree must stay out of the removal notice.')
  await assertDurableChanges(ctx, scenario.agent.session.id, [oldOne.id, oldTwo.id], notice)
  const turnsWhileBusy = turnStarts(await persistedEvents(ctx, scenario.agent.session.id))
  assert.ok(turnsWhileBusy > 0, 'The running agent must have a persisted turn before the notice is released.')

  fake.releaseHold()
  try {
    await withTimeout(scenario.agent.whenIdle(), 'busy-true turn completion')
  } catch (error) {
    throw new Error(
      `busy-true turn did not settle: status=${scenario.agent.status}, calls=${fake.calls.length - callsBefore}, `
      + `notices=${pluginNotices(scenario.agent).length}, cause=${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  assert.equal(scenario.agent.status, 'idle')
  assert.equal(
    turnStarts(await persistedEvents(ctx, scenario.agent.session.id)),
    turnsWhileBusy,
    'Consuming context at a later step must not wake a new turn.',
  )
}

async function verifyAgentCleanup(ctx: BehaviorContext, fake: LocalLlm, scenario: Scenario): Promise<void> {
  const completed = await importTree(ctx, scenario, 'Cleanup completed old tree', 'done')
  const incomplete = await importTree(ctx, scenario, 'Cleanup incomplete old tree')
  const current = await importTree(ctx, scenario, 'Cleanup current completed tree', 'done')
  assert.equal(timelineState(ctx, scenario.agent.session).view.activeTreeId, current.id)
  assert.deepEqual(
    timelineState(ctx, scenario.agent.session).view.trees.map(tree => tree.id),
    [completed.id, incomplete.id, current.id],
  )

  const callsBefore = fake.calls.length
  const result = await runCleanupTool(ctx, scenario)
  assert.deepEqual(result.removed, [{ id: completed.id, title: completed.title }])
  assert.deepEqual(result.protected, [
    { id: incomplete.id, title: incomplete.title, reason: 'incomplete' },
    { id: current.id, title: current.title, reason: 'current' },
  ])
  assert.deepEqual(result.unknown, [])
  const state = timelineState(ctx, scenario.agent.session)
  assert.deepEqual(state.view.trees.map(tree => tree.id), [incomplete.id, current.id])
  assert.equal(state.view.activeTreeId, current.id)
  assert.equal(pluginNotices(scenario.agent).length, 0, 'Agent cleanup must not queue an extra context notice.')
  assert.equal(fake.calls.length, callsBefore, 'Agent cleanup must not request another model call.')
  const events = await persistedEvents(ctx, scenario.agent.session.id)
  assert.ok(
    events.some(event => eventContains(event, ['plugin:timeline/remove', JSON.stringify(completed.id)])),
    'Agent cleanup must persist the official removal record.',
  )
}

/**
 * Exercise the linked plugin against real DSH agents and services in a disposable profile.
 * The supplied agent options point every scenario at a generated, blocked local provider.
 * @param context - booted DSH host context.
 * @param workspace - absolute working directory used in each real session header.
 */
export async function verifyDshBehavior(context: BehaviorContext, workspace: string): Promise<void> {
  const ctx = context
  assert.ok(isRecord(ctx) && typeof ctx.get === 'function', 'Behavior verification requires a DSH context.')
  const llm = ctx.get<LlmRuntime | undefined>('llm')
  assert.ok(llm, 'The smoke profile must provide the real LLM registry.')
  const provider = `timeline-fix-local-${randomUUID()}`
  const model = 'local-smoke'
  const fake = new LocalLlm()
  const unregister = llm.registerAdapter([provider], fake)
  const scenarios: Scenario[] = []
  let completed = false
  try {
    const single = await createWarmAgent(ctx, fake, provider, model, workspace, 'single')
    scenarios.push(single)
    await verifySingleDelete(ctx, fake, single)

    const batch = await createWarmAgent(ctx, fake, provider, model, workspace, 'batch')
    scenarios.push(batch)
    await verifyBatchDelete(ctx, fake, batch)

    const busy = await createWarmAgent(ctx, fake, provider, model, workspace, 'busy')
    scenarios.push(busy)
    await verifyBusyDelete(ctx, fake, busy)

    const cleanup = await createWarmAgent(ctx, fake, provider, model, workspace, 'cleanup')
    scenarios.push(cleanup)
    await verifyAgentCleanup(ctx, fake, cleanup)
    completed = true
  } finally {
    fake.releaseHold()
    for (const scenario of scenarios.reverse()) await scenario.handle.dispose()
    unregister()
  }
  assert.equal(completed, true)
  assert.ok(fake.calls.every(call => call.provider === provider && call.model === model),
    'Every model request in the behavior smoke must go to the local provider.')
}
