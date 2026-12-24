import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { dictionaries, LOCALE_NAMESPACE } from '../src/client/i18n.ts'

interface Dictionaries {
  en: Record<string, string>
  zh: Record<string, string>
}

type Translate = (key: string, params?: Record<string, string | number>) => string

interface ModuleDefinition {
  id: string
  factory(require: (name: string) => unknown): ClientModule
}

interface ClientModule {
  inject: string[]
  apply(ctx: ClientContext): void
}

interface SlotEntry {
  options: { id?: string; order?: number; priority?: number }
  component: (...args: any[]) => unknown
  locale?: string
  store?: unknown
  inject?: (sessionId: string, actions?: unknown) => any
}

interface MockElement {
  type: string
  props: Record<string, unknown>
  children: MockElement[]
}

interface Subscriber {
  name: string
  callback: () => void
}

interface Registration {
  name: string
  key?: string
  id?: string
  priority?: number
  order?: number
  locale?: string
  store?: unknown
  inject: (sessionId: string, actions?: unknown) => any
}

interface RegistrationEntry {
  registration: Registration
  component: (...args: any[]) => unknown
}

interface TabType {
  id: string
  kind: string
  priority: string
  title: () => string
  guide: Array<{
    id: string
    order: number
    title: () => string
    description: () => string
    icon: (...args: any[]) => unknown
  }>
}

interface ClientContext {
  locale: {
    register(namespace: string, locale: keyof Dictionaries, value: Record<string, string>): () => void
    bind(namespace: string): Translate
  }
  effect(callback: () => unknown): void
  get(name: string): unknown
  slots: {
    inject(name: string, callback: () => unknown): unknown
    subscribe(name: string, callback: () => void): () => void
    entries(name: string): SlotEntry[]
    register(registration: Registration, component: (...args: any[]) => unknown): () => void
  }
  sidebarRightTabs: {
    register(definition: TabType): () => void
  }
  sidebarRight: {
    openTabIn(sessionId: string, kind: string): void
  }
  connection: {
    rpc: {
      call(channel: string, method: string, payload: unknown, signal?: AbortSignal): Promise<unknown>
    }
  }
}

interface ClientOptions {
  rpcResult?: unknown
}

function loadDefinition(): ModuleDefinition {
  let definition: ModuleDefinition | undefined
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(value: ModuleDefinition) { definition = value } } },
  }, { filename: 'lib/client.js' })
  assert.ok(definition, 'client module registers itself with the module loader')
  return definition
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, key) => key in params ? String(params[key]) : match)
}

function createClient(options: ClientOptions = {}) {
  const definition = loadDefinition()
  const React = {
    createElement(type: string, props: Record<string, unknown> | null, ...children: MockElement[]): MockElement {
      return { type, props: props ?? {}, children }
    },
  }
  const clientModule = definition.factory((name: string) => {
    if (name === 'react') return React
    throw new Error(`Unexpected client require: ${name}`)
  })
  const dictionaries = new Map<string, Partial<Dictionaries>>()
  const disposed: Array<() => void> = []
  const tabTypes: TabType[] = []
  const registrations: RegistrationEntry[] = []
  const subscribers: Subscriber[] = []
  const slotEntries: Record<string, SlotEntry[]> = { 'conversation.input.dock': [] }
  const rpcCalls: Array<{ channel: string; method: string; payload: unknown; signal: AbortSignal | undefined }> = []
  const opened: Array<{ sessionId: string; kind: string }> = []
  const rpcResult: unknown = options.rpcResult ?? { ok: true, value: { removed: [], keptActive: [], unknown: [] } }

  const ctx: ClientContext = {
    locale: {
      register(namespace, locale, value) {
        const previous = dictionaries.get(namespace) ?? {}
        assert.equal(previous[locale], undefined, 'a locale dictionary is registered only once')
        dictionaries.set(namespace, { ...previous, [locale]: value })
        let active = true
        return () => {
          if (!active) return
          active = false
          const current = dictionaries.get(namespace)
          if (current?.[locale] !== value) return
          delete current[locale]
          if (Object.keys(current).length === 0) dictionaries.delete(namespace)
        }
      },
      bind(namespace) {
        return (key: string, params?: Record<string, string | number>) =>
          interpolate(dictionaries.get(namespace)?.zh?.[key] ?? key, params)
      },
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposed.push(dispose as () => void)
    },
    get(name) {
      return name === 'connection' ? ctx.connection : undefined
    },
    slots: {
      inject(_name, callback) {
        const dispose = callback()
        if (typeof dispose === 'function') disposed.push(dispose as () => void)
        return dispose
      },
      subscribe(name, callback) {
        const entry: Subscriber = { name, callback }
        subscribers.push(entry)
        return () => {
          const index = subscribers.indexOf(entry)
          if (index >= 0) subscribers.splice(index, 1)
        }
      },
      entries(name) {
        return slotEntries[name] ?? []
      },
      register(registration, component) {
        const entry: RegistrationEntry = { registration, component }
        registrations.push(entry)
        let active = true
        return () => {
          if (!active) return
          active = false
          const index = registrations.indexOf(entry)
          if (index >= 0) registrations.splice(index, 1)
        }
      },
    },
    sidebarRightTabs: {
      register(definition) {
        tabTypes.push(definition)
        let active = true
        return () => {
          if (!active) return
          active = false
          const index = tabTypes.indexOf(definition)
          if (index >= 0) tabTypes.splice(index, 1)
        }
      },
    },
    sidebarRight: {
      openTabIn(sessionId, kind) {
        opened.push({ sessionId, kind })
      },
    },
    connection: {
      rpc: {
        async call(channel: string, method: string, payload: unknown, signal?: AbortSignal) {
          rpcCalls.push({ channel, method, payload, signal })
          return rpcResult
        },
      },
    },
  }

  clientModule.apply(ctx)
  return {
    clientModule,
    ctx,
    dictionaries,
    disposed,
    tabTypes,
    registrations,
    subscribers,
    slotEntries,
    rpcCalls,
    opened,
  }
}

test('client registers the task-tree tab type, guide card, and pane body', () => {
  const h = createClient()
  assert.ok(h.clientModule.inject.includes('sidebarRightTabs'))
  assert.ok(h.clientModule.inject.includes('sidebarRight'))
  assert.ok(h.clientModule.inject.includes('connection'))
  const registered = h.dictionaries.get(LOCALE_NAMESPACE)
  assert.ok(registered)
  assert.deepEqual(JSON.parse(JSON.stringify(registered)), dictionaries)
  assert.equal(h.dictionaries.get(LOCALE_NAMESPACE)?.zh?.['manager.title'], '任务树管理')
  assert.equal(h.dictionaries.get(LOCALE_NAMESPACE)?.en?.['manager.title'], 'Task tree manager')

  assert.equal(h.tabTypes.length, 1)
  const tab = h.tabTypes[0]
  assert.equal(tab.id, 'dsh-timeline-fix/task-trees')
  assert.equal(tab.kind, 'timeline-fix-task-trees')
  assert.equal(tab.priority, 'extension')
  assert.equal(tab.title(), '任务树管理')
  assert.equal(tab.guide.length, 1)
  assert.equal(tab.guide[0].id, 'task-trees')
  assert.equal(tab.guide[0].order, 55)
  assert.equal(tab.guide[0].title(), '任务树管理')
  assert.match(tab.guide[0].description(), /当前会话/)
  assert.equal(typeof tab.guide[0].icon, 'function')

  const pane = h.registrations.find(entry => entry.registration.name === 'sidebar.right.pane.tab')
  assert.ok(pane)
  assert.equal(pane.registration.key, tab.id)
  assert.equal(pane.registration.locale, LOCALE_NAMESPACE)
  assert.equal(pane.component.name, 'TaskTreeManager')
  assert.equal(typeof pane.registration.inject, 'function')

  const injected = pane.registration.inject('session-1')
  assert.equal(typeof injected.removeTrees, 'function')
  assert.equal(h.opened.length, 0)
})

test('task-tree icon has one top loop, a straight trunk, and three straight branches', () => {
  const h = createClient()
  const icon = h.tabTypes[0].guide[0].icon({ size: 24 }) as MockElement
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props.viewBox, '0 0 16 16')
  assert.equal(icon.props.width, 24)
  assert.equal(icon.props.height, 24)
  assert.equal(icon.props['aria-hidden'], true)
  assert.deepEqual(icon.children.map(child => child.type), ['circle', 'path', 'path'])
  for (const child of icon.children) {
    assert.equal(child.props.stroke, 'currentColor')
  }
  const trunk = icon.children[1].props.d
  const branches = icon.children[2].props.d
  assert.equal(typeof trunk, 'string')
  assert.equal(typeof branches, 'string')
  assert.equal((branches as string).match(/M/g)?.length, 3)
  assert.doesNotMatch(trunk as string, /[CcQqSsTtAa]/)
  assert.doesNotMatch(branches as string, /[CcQqSsTtAa]/)
  const node = icon.children[0].props
  const nodeBottom = Number(node.cy) + Number(node.r) + Number(node.strokeWidth) / 2
  const firstBranch = (branches as string).match(/^M[\d.]+ ([\d.]+)/)
  assert.ok(firstBranch)
  const branchTop = Number(firstBranch[1]) - Number(icon.children[2].props.strokeWidth) / 2
  assert.ok(branchTop > nodeBottom, 'the first branch sits below the hollow node')
  const branchYs = [...(branches as string).matchAll(/M[\d.]+ ([\d.]+)/g)].map(match => Number(match[1]))
  assert.equal(branchYs.length, 3)
  for (let index = 1; index < branchYs.length; index += 1) {
    const gap = branchYs[index] - branchYs[index - 1] - Number(icon.children[2].props.strokeWidth)
    assert.ok(gap > 1, 'the branches leave clear space between their strokes')
  }
})

test('manager action calls the plugin owner RPC with the current session and selected IDs', async () => {
  const h = createClient()
  const pane = h.registrations.find(entry => entry.registration.name === 'sidebar.right.pane.tab')
  assert.ok(pane)
  const { removeTrees } = pane.registration.inject('session-7')
  await removeTrees(['tree-1', 'tree-2'])
  assert.deepEqual(JSON.parse(JSON.stringify(h.rpcCalls)), [{
    channel: '/timeline-fix',
    method: 'remove',
    payload: { sessionId: 'session-7', treeIds: ['tree-1', 'tree-2'] },
  }])
})

test('manager action surfaces a host RPC failure as an Error', async () => {
  const h = createClient({
    rpcResult: { ok: false, error: { code: 'timeline-fix/remove-failed', message: 'storage is read-only', details: {} } },
  })
  const pane = h.registrations.find(entry => entry.registration.name === 'sidebar.right.pane.tab')
  assert.ok(pane)
  const { removeTrees } = pane.registration.inject('session-1')
  await assert.rejects(removeTrees(['tree-1']), /storage is read-only/)
})

test('dock wrapper waits for official Timeline and its button opens the manager tab', () => {
  const h = createClient()
  const dockSubscriber = h.subscribers.find(entry => entry.name === 'conversation.input.dock')
  assert.ok(dockSubscriber)
  assert.equal(h.registrations.some(entry => entry.registration.name === 'conversation.input.dock'), false)

  let receivedArguments: { sessionId: string; actions: unknown } | undefined
  const originalInject = (sessionId: string, actions: unknown) => {
    receivedArguments = { sessionId, actions }
    return { originalValue: true, sessionId }
  }
  const original: SlotEntry = {
    options: { id: 'timeline', order: 20, priority: 0 },
    component: function OriginalTaskDock() {},
    locale: 'timeline',
    store: { marker: 'store' },
    inject: originalInject,
  }
  h.slotEntries['conversation.input.dock'].push(original)
  dockSubscriber.callback()
  assert.equal(h.registrations.filter(entry => entry.registration.name === 'conversation.input.dock').length, 1)
  const wrapped = h.registrations.find(entry => entry.registration.name === 'conversation.input.dock')
  assert.ok(wrapped)
  assert.equal(wrapped.registration.id, 'timeline')
  assert.equal(wrapped.registration.priority, -1)
  assert.equal(wrapped.registration.order, 20)
  assert.equal(wrapped.registration.locale, 'timeline')
  assert.equal(wrapped.registration.store, original.store)
  assert.equal(wrapped.component.name, 'TimelineFixDock')

  const injected = wrapped.registration.inject('session-9', { marker: 'actions' })
  assert.deepEqual(receivedArguments, { sessionId: 'session-9', actions: { marker: 'actions' } })
  assert.equal(injected.originalValue, true)
  assert.equal(injected.sessionId, 'session-9')
  assert.equal(typeof injected.openManager, 'function')
  const noTree = wrapped.component({ ...injected, useProjection: () => ({ trees: [], activeTreeId: null }) })
  assert.equal(noTree, null)
  const row = wrapped.component({
    ...injected,
    useProjection: (key: string) => {
      assert.equal(key, 'timeline')
      return { trees: [{ id: 'tree-9' }], activeTreeId: 'tree-9' }
    },
  }) as MockElement
  assert.equal(row.props['data-timeline-fix-dockrow'], '')
  assert.equal(row.children[1].type, original.component)
  assert.equal(row.children[2].type, 'button')
  assert.equal(row.children[2].props['aria-label'], '管理任务树')
  assert.equal(row.children[2].props.title, '打开任务树管理页')
  assert.equal(row.children[2].props.onClick, injected.openManager)
  ;(row.children[2].props.onClick as () => void)()
  assert.deepEqual(h.opened, [{ sessionId: 'session-9', kind: 'timeline-fix-task-trees' }])

  dockSubscriber.callback()
  assert.equal(h.registrations.filter(entry => entry.registration.name === 'conversation.input.dock').length, 1)
})

test('dock waits for the official priority-zero entry and stops waiting when disposed', () => {
  const h = createClient()
  const subscriber = h.subscribers.find(entry => entry.name === 'conversation.input.dock')
  assert.ok(subscriber)
  h.slotEntries['conversation.input.dock'].push({
    options: { id: 'timeline', priority: -1 },
    component: function OtherTimelineDock() {},
  })
  subscriber.callback()
  assert.equal(h.registrations.some(entry => entry.registration.name === 'conversation.input.dock'), false)

  for (const dispose of h.disposed.splice(0).reverse()) dispose()
  assert.equal(h.subscribers.length, 0)
  h.slotEntries['conversation.input.dock'].push({
    options: { id: 'timeline', priority: 0 },
    component: function OriginalTaskDock() {},
  })
  subscriber.callback()
  assert.equal(h.registrations.some(entry => entry.registration.name === 'conversation.input.dock'), false)
})

test('disposing the client removes tab, pane, dock, and locale registrations', () => {
  const h = createClient()
  h.slotEntries['conversation.input.dock'].push({
    options: { id: 'timeline', priority: 0, order: 20 },
    component: function OriginalTaskDock() {},
    locale: 'timeline',
    store: {},
    inject: () => ({}),
  })
  const subscriber = h.subscribers.find(entry => entry.name === 'conversation.input.dock')
  assert.ok(subscriber)
  subscriber.callback()
  assert.equal(h.tabTypes.length, 1)
  assert.equal(h.registrations.length, 2)
  assert.equal(h.subscribers.length, 0)

  for (const dispose of h.disposed.splice(0).reverse()) dispose()
  assert.equal(h.tabTypes.length, 0)
  assert.equal(h.registrations.length, 0)
  assert.equal(h.dictionaries.size, 0)
})
