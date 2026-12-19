/** Structural contracts from the running DSH runtime that this plugin relies on. */
/** A task tree as much as the fix needs it for its notice. */
export interface TimelineTreeRef {
    id: string;
    title: string;
}
/** Timeline's private state fields used by removal. */
export interface TimelineStateLike {
    hasTurn: boolean;
    view: {
        trees: TimelineTreeRef[];
        activeTreeId: string | null;
    };
}
/** A remove edit as accepted by the official Timeline RPC. */
export interface RemoveRequest {
    action: 'remove';
    sessionId: string;
    tree: string;
    draft?: boolean;
}
/** The official remove response shape, including notification admission. */
export interface RemoveResult {
    action: 'remove';
    removed: boolean;
    notified: boolean;
    draft: boolean;
}
/** Plugin-owned source kind shown after Context injection in Chat. */
export type NoticeSourceKind = 'dsh-timeline-fix';
/**
 * A model user-role context message attributed to this plugin. The custom source kind keeps it
 * out of human user-message rendering while preserving the official injection and inbox contract.
 */
export interface ContextNotice {
    id: string;
    role: 'user';
    source: {
        kind: NoticeSourceKind;
    };
    content: {
        type: 'text';
        text: string;
    }[];
}
/** The part of a Session needed by the official timeline storage. */
export interface SessionLike {
    id: string;
}
/** Official Timeline record appended on removal. */
export interface RemovalRecord {
    version: 1;
    sessionId: string;
    treeId: string;
}
/** The official `ctx.timeline` service surface that this plugin uses. */
export interface TimelineStorageLike {
    edit(input: unknown): Promise<unknown>;
    append(session: SessionLike, type: 'plugin:timeline/remove', data: RemovalRecord | ((state: TimelineStateLike) => RemovalRecord | undefined)): Promise<void>;
    stateOf(session: SessionLike): TimelineStateLike;
}
/** The Agent surface used to serialize removal and queue context. */
export interface AgentLike {
    readonly session: SessionLike;
    readonly status?: 'idle' | 'running';
    inject(message: ContextNotice): void;
    runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>;
}
/** One tree included in a batch removal result. */
export interface RemovedTree {
    id: string;
    title: string;
}
/** Outcome of a command-driven batch removal. */
export interface BatchRemovalResult {
    removed: RemovedTree[];
    keptActive: RemovedTree[];
    unknown: string[];
    notified: boolean;
    draft: boolean;
    busy: boolean;
}
/** A validated request from the task-tree manager to remove trees from one session. */
export interface BatchRemoveRequest {
    sessionId: string;
    treeIds: string[];
}
/** The subset of a slash-command invocation used by the fix. */
export interface CommandInvocationLike {
    agent?: AgentLike;
    rawInput: string;
    signal?: AbortSignal;
}
/** Result returned by a slash command handler. */
export interface CommandResultLike {
    kind: 'success' | 'error';
    text: string;
}
/** Registration surface of the Host command registry. */
export interface CommandRegistryLike {
    register(definition: {
        name: string;
        description: string;
        input?: {
            hint: string;
        };
        handler: (invocation: CommandInvocationLike) => CommandResultLike | Promise<CommandResultLike>;
    }): () => void;
}
/** A context scope that provides the optional command registry. */
export interface CommandScope extends HostContext {
    commands: CommandRegistryLike;
}
/** Result envelope returned by a generic Connection RPC handler. */
export type ConnectionRpcResult = {
    ok: true;
    value: unknown;
} | {
    ok: false;
    error: {
        code: string;
        message: string;
        details: Record<string, unknown>;
    };
};
/** Handler signature of a generic Connection RPC channel. */
export type ConnectionRpcHandler = (method: string, payload: unknown, signal: AbortSignal, peer: {
    principal: {
        kind: string;
    };
}) => Promise<ConnectionRpcResult>;
/** The part of the Host connection service needed to register the manager endpoint. */
export interface ConnectionHandleLike {
    rpc: {
        handle(channel: string, handler: ConnectionRpcHandler): (() => void | Promise<void>) | void;
    };
}
/** A nested injection scope that may provide commands and Host connection RPC. */
export interface HostInjectionScope extends HostContext {
    commands: CommandRegistryLike;
    connection: ConnectionHandleLike;
}
/** Logger surface used when a saved removal cannot queue its notice. */
export interface LoggerLike {
    warn(message: string, error?: unknown): void;
}
/** Result of lazily resolving a cold session's agent. */
export interface ResolvedAgentLike {
    agent?: AgentLike;
    error?: unknown;
}
/** The optional session-controller surface used to resolve cold agents. */
export interface SessionControllerLike {
    resolveAgent(sessionId: string): Promise<ResolvedAgentLike | undefined>;
}
/** Host context fields this plugin touches. */
export interface HostContext {
    timeline: TimelineStorageLike;
    agents: {
        get(sessionId: string): AgentLike | undefined;
    };
    sessions: {
        flush(session: SessionLike): Promise<boolean> | boolean;
    };
    get(name: 'sessionController'): SessionControllerLike | undefined;
    get(name: string): unknown;
    logger?: LoggerLike;
    effect(callback: () => (() => void) | void, label?: string): void;
    inject(dependencies: string[], callback: (scope: HostInjectionScope) => void): void;
}
