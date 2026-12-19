---
description: "Fix Timeline task-tree removal so it queues context for the next turn instead of waking the model immediately."
kind: "package-bundle"
---

# Timeline Fix

English | [中文](README.zh.md)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

## Summary

Timeline Fix is a Host-only companion to the official Timeline plugin (`@deepseek-ai/dsh-timeline`). It does not replace the official plugin, its tools, its storage, or its UI. It changes one behavior: deleting a task tree no longer calls `agent.followup` to wake the model as a fresh request. The official removal record is still appended, and the official notice is queued with `agent.inject` so it stays in the durable session inbox until the next message or tool call admits it.

![A Timeline task tree whose removal notice waits in the inbox for the next message](docs/preview.svg)

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

## Use this package

### Install from GitHub

This package is not published to npm or GitHub Releases yet, so install it straight from the repository:

```sh
dsh plugin --profile desktop add github:Mooling0602/dsh-timeline-fix
```

Replace `desktop` with the profile you use. The repository commits the compiled JavaScript in `lib/`, so installing from GitHub runs no build step and needs no pnpm build-script approval.

In the graphical plugin installer, enter `github:Mooling0602/dsh-timeline-fix` in **Plugins → Add plugin** and confirm. A local checkout can also be added as `link:<absolute path>` from the same page or with `plugin_manager`.

Keep the official **Timeline** plugin enabled. There is no configuration to edit. The fix applies to the existing **Task tree actions → Delete tree** menu and to the draft-session delete in the progress dock, because both use the same official `edit` RPC path.

Deleting a tree from the official UI returns immediately with the official response shape. No model turn starts. If the agent is still working on a turn, the official UI keeps the delete action disabled; removing through the RPC while busy is rejected by the same maintenance lock. Before the first turn the tree is removed without a queued notice, just like the official draft path.

For batch cleanup, type `/timeline-fix` in the message box:

- `/timeline-fix` or `/timeline-fix list` prints the usage and every tree ID with its title.
- `/timeline-fix delete <tree-id>...` (also `remove` or `rm`) removes several trees in one maintenance window and queues one combined context notice. Unknown IDs are reported and left untouched; listing the same ID twice is rejected.

The command is a human action: it creates no model message. When the agent is busy, wait for the current turn to finish and run it again. Batch deletion does not raise Timeline's tree limit; it frees slots so new trees can be created again.

## Understand the implementation

The Host entry injects `timeline`, `agents`, and `sessions`. It wraps the instance method `ctx.timeline.edit` only for structurally valid `remove` edits, and delegates every other edit and malformed payload to the official method so the official validation and errors remain authoritative. The wrapper uses the official `plugin:timeline/remove` record, the official `agent.runMaintenance` lock, the official cold-session lookup, and the official response fields (`action`, `removed`, `notified`, `draft`). It never calls `followup`.

The notice text is the official sentence. For a single removal it is sent as a plain user-role message through `agent.inject`, which appends to the durable inbox without waking the driver. For a batch, one message lists all removed trees. If queueing or the follow-up flush fails, the tree stays removed and the response reports `notified: false`; the UI shows its usual warning and the Host logs the reason. The wrapper is restored when the plugin unloads.

There are no new session event types, no external storage, and no new model tools. The batch command registers through the optional `commands` service and shares the same removal and notice builders as the RPC path.

## Further Exploration

- [Official Timeline README](https://github.com/deepseek-ai/deepseek-harness/tree/main/packages/experimental/timeline)
- The official `agent.inject` contract: queued context does not wake an idle agent, is claimed at the next step boundary, and is persisted as `agent/inbox/spliced`.

## Model Experience

Before this fix, deleting a tree while the agent was idle opened a new follow-up turn whose only user message was the removal notice. With this fix the removal is silent until the next real user message or running tool step, which receives the notice as context in the same step. The notice text is unchanged. `/timeline-fix delete` injects one combined notice for the batch. No additional tokens are requested at deletion time.

## Known Limitations and Deferred Work

- This is a Host-only bundle. It adds no React panel and does not modify the official Timeline UI; batch cleanup is exposed through `/timeline-fix`.
- It depends on the official Timeline service surface (`edit`, `append`, `stateOf`) and record shape from DSH `0.3.0-rc.3`. Recheck the wrapper after upgrading the official Timeline plugin.
- Todo is not integrated as a task-tree child yet. Official Todo items have no stable ID or task reference and are cleared from the client projection at the next turn start, so a trustworthy task link needs an upstream contract or a larger companion UI. This bundle leaves Todo behavior to the official plugins; enable Timeline's **Replace Todo tools** setting as before to allow `todo_write` alongside Timeline.
- The official 30-tree default limit is unchanged. Use the command or the official delete action to free slots first.
- Pending notices are discarded if the session's inbox is cancelled before the next message, following the official inbox semantics.

## Development

```sh
npm install
npm test
```

`npm test` compiles `src/**/*.ts` to `lib/` with TypeScript and runs the Node test suite against the built plugin with fake Timeline storage and agent objects. The package is ESM and supports Node 22.18 or newer.
