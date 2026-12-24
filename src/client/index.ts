import type * as ReactModule from 'react'
import css from './styles.css'
import { dictionaries, LOCALE_NAMESPACE, type Translate } from './i18n.ts'

declare const require: (id: string) => unknown

const React = require('react') as typeof ReactModule
const h = React.createElement

const TAB_ID = 'dsh-timeline-fix/task-trees'
const TAB_KIND = 'timeline-fix-task-trees'
const RPC_CHANNEL = '/timeline-fix'
const RPC_REMOVE = 'remove'

type Disposer = () => void

interface TimelineTree {
  id: string
  title?: string
}

interface TimelineView {
  trees?: readonly TimelineTree[]
  activeTreeId?: string | null
}

interface SessionView {
  running?: boolean
}

interface RemovedTree {
  id?: string
  title?: string
}

interface RemovalResult {
  removed?: RemovedTree[]
  keptActive?: RemovedTree[]
  unknown?: string[]
  notified?: boolean
  draft?: boolean
  busy?: boolean
}

type Outcome =
  | { kind: 'success'; value: RemovalResult }
  | { kind: 'error'; message: string }

interface TaskTreeManagerProps {
  sessionId: string
  useProjection: (key: 'timeline') => TimelineView | undefined
  useSession: <T>(selector: (value: SessionView) => T) => T
  removeTrees: (treeIds: string[]) => Promise<RemovalResult>
  t: Translate
}

interface SlotEntry {
  options: {
    id?: string
    order?: number
    priority?: number
  }
  component: ReactModule.ComponentType<any>
  locale?: string
  store?: unknown
  inject?: ((sessionId: string, actions?: unknown) => Record<string, unknown>) | Record<string, unknown>
}

interface SlotRegistrationOptions {
  name: string
  key?: string
  id?: string
  priority?: number
  order?: number
  locale?: string | undefined
  store?: unknown
  inject?: (sessionId: string, actions?: unknown) => Record<string, unknown>
}

interface PluginContext {
  effect(callback: () => Disposer | void, label?: string): void
  locale: {
    register(namespace: typeof LOCALE_NAMESPACE, locale: keyof typeof dictionaries, messages: Record<string, string>): Disposer
    bind(namespace: typeof LOCALE_NAMESPACE): Translate
  }
  slots: {
    inject(name: string, callback: () => Disposer | void): Disposer | void
    entries(name: string): readonly SlotEntry[]
    register(options: SlotRegistrationOptions, component: ReactModule.ComponentType<any>): Disposer
    subscribe(name: string, callback: () => void): Disposer
  }
  sidebarRightTabs: {
    register(definition: {
      id: string
      kind: string
      priority: 'extension'
      title: () => string
      guide: Array<{
        id: string
        order: number
        title: () => string
        description: () => string
        icon: ReactModule.ComponentType<{ size?: number }>
      }>
    }): Disposer
  }
  sidebarRight: {
    openTabIn(sessionId: string, kind: string): void
  }
  get(name: 'connection'): {
    rpc: {
      call(channel: string, method: string, payload: unknown, signal?: AbortSignal): Promise<unknown>
    }
  }
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function TreeIcon({ size = 16 }: { size?: number }) {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': true,
  },
    h('circle', {
      cx: 4.25,
      cy: 3.6,
      r: 2,
      stroke: 'currentColor',
      strokeWidth: 1.35,
    }),
    h('path', {
      d: 'M4.25 5.6V14.55',
      stroke: 'currentColor',
      strokeWidth: 1.35,
      strokeLinecap: 'round',
    }),
    h('path', {
      d: 'M6.5 7.5h7.25M6.5 10.5h6.75M6.5 13.5h6.25',
      stroke: 'currentColor',
      strokeWidth: 1.35,
      strokeLinecap: 'round',
    })
  )
}

function OutcomeMessage({ outcome, t }: { outcome: Outcome; t: Translate }) {
  if (outcome.kind === 'error') {
    return h('div', {
      className: 'dsh-timeline-fix-outcome',
      role: 'alert',
      'data-kind': 'error',
    },
      h('p', { className: 'dsh-timeline-fix-outcome-title' },
        t('error.deleteFailed', { message: outcome.message || t('error.generic') }))
    )
  }
  const value: RemovalResult = isRecord(outcome.value) ? outcome.value : {}
  const removed = Array.isArray(value.removed) ? value.removed : []
  const keptActive = Array.isArray(value.keptActive) ? value.keptActive : []
  const unknown = Array.isArray(value.unknown) ? value.unknown : []
  const children: ReactModule.ReactNode[] = [
    h('p', { key: 'title', className: 'dsh-timeline-fix-outcome-title' },
      removed.length > 0
        ? t('outcome.deleted', { count: removed.length })
        : t('outcome.nothing')),
  ]
  if (keptActive.length > 0) {
    children.push(h('p', { key: 'kept', className: 'dsh-timeline-fix-outcome-line' },
      t('outcome.keptActive', {
        titles: keptActive.map(tree => tree?.title || tree?.id || '').filter(Boolean).join(', '),
      })))
  }
  if (unknown.length > 0) {
    children.push(h('p', { key: 'unknown', className: 'dsh-timeline-fix-outcome-line' },
      t('outcome.unknown', { ids: unknown.join(', ') })))
  }
  if (removed.length > 0) {
    children.push(h('p', { key: 'notice', className: 'dsh-timeline-fix-outcome-line' },
      value.draft
        ? t('outcome.draft')
        : (value.notified ? t('outcome.contextQueued') : t('outcome.noticeFailed'))))
  }
  return h('div', {
    className: 'dsh-timeline-fix-outcome',
    role: 'status',
    'data-kind': 'success',
  }, children)
}

function TaskTreeManager({ sessionId, useProjection, useSession, removeTrees, t }: TaskTreeManagerProps) {
  const view = useProjection('timeline')
  const running = useSession(value => value.running) === true
  const trees: readonly TimelineTree[] = Array.isArray(view?.trees) ? view.trees : []
  const activeTreeId = view?.activeTreeId ?? null
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set())
  const [confirming, setConfirming] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [outcome, setOutcome] = React.useState<Outcome | null>(null)
  const headingId = React.useId()
  const confirmTitleId = headingId + '-confirm'
  const selectAllRef = React.useRef<HTMLInputElement | null>(null)

  const ids = trees.map(tree => tree.id)
  const idsKey = ids.join('\u0000')
  const selectableTrees = running ? trees.filter(tree => tree.id !== activeTreeId) : trees
  const selectedTrees = trees.filter(tree => selected.has(tree.id))
  const allSelected = selectableTrees.length > 0 && selectableTrees.every(tree => selected.has(tree.id))
  const someSelected = selectableTrees.some(tree => selected.has(tree.id))

  React.useEffect(() => {
    setSelected(previous => {
      let changed = false
      const next = new Set<string>()
      for (const id of previous) {
        if (!ids.includes(id) || (running && id === activeTreeId)) {
          changed = true
          continue
        }
        next.add(id)
      }
      return changed ? next : previous
    })
  }, [idsKey, running, activeTreeId])

  React.useEffect(() => {
    if (confirming && selected.size === 0) setConfirming(false)
  }, [confirming, selected])

  React.useEffect(() => {
    if (selectAllRef.current !== null) selectAllRef.current.indeterminate = someSelected && !allSelected
  }, [someSelected, allSelected, selected])

  const toggleTree = (id: string) => {
    if (submitting) return
    setOutcome(null)
    setConfirming(false)
    setSelected(previous => {
      const next = new Set<string>(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAll = () => {
    if (submitting || selectableTrees.length === 0) return
    setOutcome(null)
    setConfirming(false)
    setSelected(previous => {
      const all = selectableTrees.length > 0 && selectableTrees.every(tree => previous.has(tree.id))
      return all ? new Set<string>() : new Set<string>(selectableTrees.map(tree => tree.id))
    })
  }

  const submit = async () => {
    if (submitting || selectedTrees.length === 0) return
    const treeIds = selectedTrees.map(tree => tree.id)
    setSubmitting(true)
    setConfirming(false)
    setOutcome(null)
    try {
      const result = await removeTrees(treeIds)
      setSelected(new Set())
      setOutcome({ kind: 'success', value: result })
    } catch (error) {
      setOutcome({
        kind: 'error',
        message: error instanceof Error && error.message ? error.message : t('error.generic'),
      })
    } finally {
      setSubmitting(false)
    }
  }

  const confirmIncludesActive = !running && activeTreeId !== null && selected.has(activeTreeId)
  const confirmation = confirming
    ? h('div', {
        className: 'dsh-timeline-fix-confirm',
        role: 'alertdialog',
        'aria-labelledby': confirmTitleId,
        onKeyDown: event => {
          if (event.key === 'Escape' && !submitting) setConfirming(false)
        },
      },
        h('p', { id: confirmTitleId, className: 'dsh-timeline-fix-confirm-title' },
          t('manager.confirmTitle', { count: selectedTrees.length })),
        h('p', { className: 'dsh-timeline-fix-confirm-body' },
          t(running ? 'manager.confirmRunning' : (confirmIncludesActive ? 'manager.confirmIdleActive' : 'manager.confirmIdle'))),
        h('div', { className: 'dsh-timeline-fix-confirm-actions' },
          h('button', {
            type: 'button',
            className: 'dsh-timeline-fix-btn ghost',
            autoFocus: true,
            disabled: submitting,
            onClick: () => setConfirming(false),
          }, t('manager.cancel')),
          h('button', {
            type: 'button',
            className: 'dsh-timeline-fix-btn danger',
            disabled: submitting || selectedTrees.length === 0,
            onClick: () => { void submit() },
          }, t('manager.confirmDelete'))
        )
      )
    : null

  return h('section', {
    className: 'dsh-timeline-fix-manager',
    'aria-labelledby': headingId,
    'data-running': running ? 'true' : 'false',
    'data-session-id': sessionId,
  },
    h('style', null, css),
    h('header', { className: 'dsh-timeline-fix-manager-header' },
      h('span', { className: 'dsh-timeline-fix-manager-mark', 'aria-hidden': true }, h(TreeIcon, { size: 18 })),
      h('div', { className: 'dsh-timeline-fix-manager-heading' },
        h('h2', { id: headingId }, t('manager.title')),
        h('p', null, t('manager.subtitle'))
      )
    ),
    h('div', { className: 'dsh-timeline-fix-manager-body' },
      h('div', {
        className: 'dsh-timeline-fix-manager-status',
        'data-running': running ? 'true' : 'false',
      },
        h('span', { className: 'dsh-timeline-fix-manager-dot', 'aria-hidden': true }),
        h('p', null, t(running ? 'manager.runningNotice' : 'manager.idleNotice'))
      ),
      outcome === null ? null : h(OutcomeMessage, { outcome, t }),
      trees.length === 0
        ? h('div', { className: 'dsh-timeline-fix-empty' },
            h('span', { className: 'dsh-timeline-fix-empty-mark', 'aria-hidden': true }, h(TreeIcon, { size: 24 })),
            h('strong', null, t('manager.emptyTitle')),
            h('span', null, t('manager.emptyBody'))
          )
        : h('div', { className: 'dsh-timeline-fix-list' },
            h('div', { className: 'dsh-timeline-fix-list-head' },
              h('label', { className: 'dsh-timeline-fix-check' },
                h('input', {
                  ref: selectAllRef,
                  type: 'checkbox',
                  checked: allSelected,
                  disabled: submitting || selectableTrees.length === 0,
                  onChange: toggleAll,
                  'aria-label': t('manager.selectAll'),
                }),
                h('span', null, t('manager.selectAll'))
              ),
              h('span', { className: 'dsh-timeline-fix-list-count' },
                t('manager.treeCount', { count: trees.length }))
            ),
            h('ul', { className: 'dsh-timeline-fix-rows' },
              trees.map(tree => {
                const active = tree.id === activeTreeId
                const retained = active && running
                const checked = selected.has(tree.id)
                const disabled = submitting || retained
                const title = tree.title || tree.id
                const rowRetained = retained ? { 'data-running-retained': 'true' } : {}
                return h('li', {
                  key: tree.id,
                  className: 'dsh-timeline-fix-row',
                  'data-active': active ? 'true' : 'false',
                  'data-selected': checked ? 'true' : 'false',
                  ...rowRetained,
                },
                  h('label', { className: 'dsh-timeline-fix-check dsh-timeline-fix-row-check' },
                    h('input', {
                      type: 'checkbox',
                      checked,
                      disabled,
                      onChange: () => toggleTree(tree.id),
                      'aria-label': t('manager.selectTree', { title }),
                    }),
                    h('span', { className: 'dsh-timeline-fix-row-content' },
                      h('span', { className: 'dsh-timeline-fix-row-title', title }, title),
                      h('span', { className: 'dsh-timeline-fix-row-meta' },
                        active ? h('span', { className: 'dsh-timeline-fix-badge', 'data-tone': 'active' }, t('manager.activeBadge')) : null,
                        retained ? h('span', { className: 'dsh-timeline-fix-badge', 'data-tone': 'kept' }, t('manager.keptBadge')) : null,
                        h('span', { className: 'dsh-timeline-fix-row-id', title: tree.id }, tree.id)
                      )
                    )
                  )
                )
              })
            )
          )
    ),
    h('footer', { className: 'dsh-timeline-fix-manager-footer' },
      confirming
        ? confirmation
        : h('div', { className: 'dsh-timeline-fix-footer-row' },
            h('span', { className: 'dsh-timeline-fix-footer-count' },
              t('manager.selectedCount', { count: selectedTrees.length })),
            h('button', {
              type: 'button',
              className: 'dsh-timeline-fix-btn danger',
              disabled: submitting || selectedTrees.length === 0,
              onClick: () => {
                setOutcome(null)
                setConfirming(true)
              },
            }, submitting ? t('manager.deleting') : t('manager.deleteSelected'))
          )
    )
  )
}

export const inject = ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'connection']

export function apply(ctx: PluginContext): void {
  ctx.effect(() => {
    const disposers: Disposer[] = []
    try {
      for (const locale of Object.keys(dictionaries) as Array<keyof typeof dictionaries>) {
        disposers.push(ctx.locale.register(LOCALE_NAMESPACE, locale, dictionaries[locale]))
      }
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose()
      throw error
    }
    return () => {
      for (const dispose of disposers.reverse()) dispose()
    }
  }, 'timeline-fix: labels')
  const fixT = ctx.locale.bind(LOCALE_NAMESPACE)
  const connection = ctx.get('connection')

  ctx.effect(
    () => ctx.sidebarRightTabs.register({
      id: TAB_ID,
      kind: TAB_KIND,
      priority: 'extension',
      title: () => fixT('manager.title'),
      guide: [{
        id: 'task-trees',
        order: 55,
        title: () => fixT('manager.title'),
        description: () => fixT('manager.guide'),
        icon: TreeIcon,
      }],
    }),
    'timeline-fix: task tree page',
  )

  ctx.slots.inject('sidebar.right.pane.tab', () =>
    ctx.slots.register({
      name: 'sidebar.right.pane.tab',
      key: TAB_ID,
      locale: LOCALE_NAMESPACE,
      inject: sessionId => ({
        removeTrees: async (treeIds: string[]) => {
          const result: unknown = await connection.rpc.call(RPC_CHANNEL, RPC_REMOVE, { sessionId, treeIds })
          if (!isRecord(result) || result.ok !== true) {
            const error = isRecord(result) && isRecord(result.error) ? result.error : undefined
            const message = typeof error?.message === 'string' && error.message.length > 0
              ? error.message
              : fixT('error.generic')
            throw new Error(message)
          }
          return result.value as RemovalResult
        },
      }),
    }, TaskTreeManager)
  )

  ctx.slots.inject('conversation.input.dock', () => {
    let stopped = false
    let unsubscribe: Disposer | undefined
    let disposeRegistration: Disposer | undefined

    const install = () => {
      if (stopped || disposeRegistration !== undefined) return
      const timelineEntry = ctx.slots.entries('conversation.input.dock').find(entry =>
        entry.options.id === 'timeline' && (entry.options.priority ?? 0) === 0)
      if (timelineEntry === undefined) return

      const OriginalTimelineDock = timelineEntry.component
      const originalInject = timelineEntry.inject

      function TimelineFixDock(props: TaskTreeManagerProps & { openManager: () => void }) {
        const view = props.useProjection('timeline')
        const tree = view?.trees?.find(item => item.id === view.activeTreeId)
        if (tree === undefined) return null

        return h('div', {
          className: 'dsh-timeline-fix-dockrow',
          'data-timeline-fix-dockrow': '',
        },
          h('style', null, css),
          h(OriginalTimelineDock, props),
          h('button', {
            type: 'button',
            className: 'dsh-timeline-fix-manage',
            title: fixT('dock.manageHint'),
            'aria-label': fixT('dock.manage'),
            'data-timeline-fix-manage': '',
            onClick: props.openManager,
          },
            h('svg', {
              width: 14,
              height: 14,
              viewBox: '0 0 16 16',
              fill: 'none',
              'aria-hidden': true,
            }, h('path', {
              d: 'M2.5 4.25h11M2.5 8h11M2.5 11.75h11M1 4.25h.01M1 8h.01M1 11.75h.01',
              stroke: 'currentColor',
              strokeWidth: 1.4,
              strokeLinecap: 'round',
            })),
            h('span', null, fixT('dock.manage'))
          )
        )
      }

      disposeRegistration = ctx.slots.register({
        name: 'conversation.input.dock',
        id: 'timeline',
        order: timelineEntry.options.order ?? 20,
        priority: -1,
        locale: timelineEntry.locale,
        store: timelineEntry.store,
        inject: (sessionId, actions) => {
          const base = typeof originalInject === 'function'
            ? originalInject(sessionId, actions)
            : (originalInject ?? {})
          return {
            ...base,
            openManager: () => ctx.sidebarRight.openTabIn(sessionId, TAB_KIND),
          }
        },
      }, TimelineFixDock)

      if (unsubscribe !== undefined) {
        unsubscribe()
        unsubscribe = undefined
      }
    }

    unsubscribe = ctx.slots.subscribe('conversation.input.dock', install)
    install()

    return () => {
      stopped = true
      if (unsubscribe !== undefined) unsubscribe()
      if (disposeRegistration !== undefined) disposeRegistration()
    }
  })
}
