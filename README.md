---
description: "Manage Timeline task trees in the right sidebar and remove them without waking the model."
kind: "package-bundle"
---

# Timeline Fix

English | [中文](README.zh.md)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

## Summary

Timeline Fix is a companion to the official Timeline plugin (`@deepseek-ai/dsh-timeline`). It does not replace the official plugin, its tools, its storage, or its UI. It adds a **Task tree manager** entry to the right sidebar's start page and a dedicated page for batch-cleaning the current session's task trees. Deleting a task tree no longer calls `agent.followup` to wake the model as a fresh request: the official removal record is still appended, and the official notice is queued with `agent.inject` so it stays in the durable session inbox until the next message or tool call admits it.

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

Deleting a tree from the official UI returns immediately with the official response shape. No model turn starts. If the agent is still working on a turn, the official UI keeps its delete action disabled and the single-tree wrapper keeps the same maintenance lock. Before the first turn the tree is removed without a queued notice, just like the official draft path.

### Manage task trees in the right sidebar

Open the right sidebar's **Start** page and select **Task tree manager**. The manager lists only the task trees in the current session, marks the active tree, and supports selecting individual trees or all removable trees. The **Manage task trees** button beside the Timeline progress dock opens the same page.

- **Idle:** every selected tree, including the active tree, is removed.
- **Busy:** selected old trees are removed, while the active tree is kept and reported explicitly. Its row is marked **Kept while busy** and its checkbox is disabled in the manager.
- Every operation asks for confirmation first and reports removed, kept, and unknown trees afterward. Each removed tree still gets its own official removal record, and one combined notice is queued without waking the model.

For batch cleanup, type `/timeline-fix` in the message box:

- `/timeline-fix` or `/timeline-fix list` prints the usage and every tree ID with its title.
- `/timeline-fix delete <tree-id>...` (also `remove` or `rm`) removes several trees and queues one combined context notice. Unknown IDs are reported and left untouched; listing the same ID twice is rejected.

The command is a human action: it creates no model message. When the agent is idle it removes every known selected tree, including the active one. While busy it removes selected old trees and keeps the active tree, just like the manager. Batch deletion does not raise Timeline's tree limit; it frees slots so new trees can be created again.

## Understand the implementation

The Host entry injects `timeline`, `agents`, and `sessions`. It wraps the instance method `ctx.timeline.edit` only for structurally valid `remove` edits, and delegates every other edit and malformed payload to the official method so the official validation and errors remain authoritative. The wrapper uses the official `plugin:timeline/remove` record, the official `agent.runMaintenance` lock, the official cold-session lookup, and the official response fields (`action`, `removed`, `notified`, `draft`). It never calls `followup`.

The notice text is the official sentence. For a single removal, `agent.inject` queues a user-role context message whose source kind is the plugin-owned identifier `dsh-timeline-fix`; this appends to the durable inbox without waking the driver, and Chat renders it as **Context injection · dsh-timeline-fix** instead of a human user message. For a batch, one message lists all removed trees. If queueing or the follow-up flush fails, the tree stays removed and the response reports `notified: false`; the UI shows its usual warning and the Host logs the reason. The wrapper is restored when the plugin unloads.

The batch engine uses official maintenance while the agent is idle. When active work prevents maintenance, it removes only old trees through the official Timeline append queue. Whether a tree is the active one is decided from the latest view inside that queue, so a tree that becomes active during the request is kept. The right-sidebar page reads the live official `timeline` projection and calls this bundle's owner-only `/timeline-fix` remove RPC. Its tab type and start-page card are registered through the official right-sidebar tab API; the official Timeline panel is neither replaced nor copied.

There are no new session event types, no external storage, and no new model tools. The batch RPC and the optional `commands` registration share the same removal and notice builders.

## Further Exploration

- [Official Timeline README](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/timeline/README.md)
- The official `agent.inject` contract: queued context does not wake an idle agent, is claimed at the next step boundary, and is persisted as `agent/inbox/spliced`.

## Model Experience

Before this fix, deleting a tree while the agent was idle opened a new follow-up turn whose only user message was the removal notice. With this fix the removal is silent until the next real user message or running tool step, which receives the notice as context in the same step. The notice text is unchanged. `/timeline-fix delete` injects one combined notice for the batch. No additional tokens are requested at deletion time.

## Known Limitations and Deferred Work

- The manager covers only task trees in the current session; it is not a cross-session tree browser. When the agent is busy, the active tree is intentionally kept.
- Compatibility CI boots every published DSH version admitted by `engines.dsh`; the linked-host checks cover activation and core removal flows in an isolated profile.
- It depends on the official Timeline service surface (`edit`, `append`, `stateOf`) and record shape. The declared range covers DSH 0.3 from `0.3.0-rc.1` and 0.4 from `0.4.0-alpha.1`. Recheck the wrapper after upgrading the official Timeline plugin.
- Todo is not integrated as a task-tree child yet. Official Todo items have no stable ID or task reference and are cleared from the client projection at the next turn start, so a trustworthy task link needs an upstream contract or a larger companion UI. This bundle leaves Todo behavior to the official plugins; enable Timeline's **Replace Todo tools** setting as before to allow `todo_write` alongside Timeline.
- The official 30-tree default limit is unchanged. Use the manager, the command, or the official delete action to free slots first.
- Pending notices are discarded if the session's inbox is cancelled before the next message, following the official inbox semantics.

## Development

```sh
npm install
npm test
```

`npm test` type-checks the host, browser, test, build-script, and CI-script sources, builds the host TypeScript sources in `src/` to `lib/`, and bundles the browser entry `src/client/index.ts` into `lib/client.js` with esbuild. The Node test suite in `tests/*.test.ts`, the esbuild driver in `scripts/build-client.ts`, and CI tools in `.github/scripts/*.ts` are written in TypeScript and run directly with Node's built-in type stripping. The suite runs against the built host plugin with fake Timeline storage and agent objects, and loads `lib/client.js` with a mock module loader to test its tab registration, RPC call, and dock entry cleanup. Use `npm run typecheck` to check every TypeScript source set without emitting files. The package is ESM and supports Node 22.18 or newer.

GitHub Actions runs the same checks on pushes to `main`, pull requests, and manual dispatches. A push is skipped when its head commit subject uses the `docs` or `chore` type (with an optional scope or `!` breaking marker), or begins with `ci(no-build):` or `ci(no-build)!:`. Plain `ci` and `ci(build)` still run; pull requests and manual dispatches always run. Skipped pushes do not cancel earlier runs because the workflow has no cross-run cancellation. After a non-skipped `test` job succeeds, `.github/scripts/discover-dsh-versions.ts` reads `engines.dsh` and the npm registry to build a matrix of every matching DSH release, including prereleases under DSH's matching rules. Each `verify` job installs that official DSH runtime and official Timeline plugin into an isolated profile, links this repository, boots the web profile non-interactively, and requires the Host plugin to reach the active state. The final `build` job packs the plugin and uploads the tarball as a workflow artifact.
