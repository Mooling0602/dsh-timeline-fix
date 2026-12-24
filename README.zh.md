---
description: "在右侧栏管理时间线任务树，并让删除通知等待下一轮上下文，而不是立刻唤醒模型。"
kind: "package-bundle"
---

# 时间线修复

[English](README.md) | 中文

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

## 概述

时间线修复是官方时间线插件（`@deepseek-ai/dsh-timeline`）的配套扩展。它不替代官方插件、工具、存储或界面，在右侧栏的开始页增加一个 **任务树管理** 入口，并提供一个批量清理当前会话任务树的页面。删除任务树时不再调用 `agent.followup` 把通知作为新请求立刻唤醒模型：官方删除记录仍会照常写入，官方通知改用 `agent.inject` 排队，留在可持久化的会话收件箱中，等下一条消息或下一次工具调用时随上下文交给模型。

![时间线任务树的删除通知留在收件箱中等待下一条消息](docs/preview.svg)

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步了解](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)

-----

## 使用此包

### 从 GitHub 安装

本包暂未发布到 npm 或 GitHub Releases，可以直接从仓库安装：

```sh
dsh plugin --profile desktop add github:Mooling0602/dsh-timeline-fix
```

将 `desktop` 替换为实际使用的 profile。仓库已提交 `lib/` 下的编译产物，因此从 GitHub 安装不会运行构建步骤，也不需要为 pnpm 放行构建脚本。

在图形界面的 **插件 → 添加插件** 中输入 `github:Mooling0602/dsh-timeline-fix` 并确认即可。本地 checkout 也可以通过同一页面的 `link:<绝对路径>` 或 `plugin_manager` 添加。

保持官方 **时间线** 插件启用，无需修改配置。修复覆盖现有的 **任务树操作 → 删除任务树** 菜单，以及进度条浮层中删除草稿任务树的入口，因为两者走同一条官方 `edit` RPC。

在官方界面删除任务树会立即返回，响应结构与官方完全一致，不会开启模型回合。智能体仍在处理当前回合时，官方界面仍会禁用其删除操作，单棵删除包装也保留同一个维护锁。首次对话开始前删除草稿树仍不排入通知，与官方草稿行为一致。

### 在右侧栏管理任务树

打开右侧栏的 **开始** 页面，选择 **任务树管理**。管理页只列出当前会话里的任务树，标出当前活动树，并支持勾选单棵或全选可删除的树。进度条旁的 **管理任务树** 按钮也会打开同一个页面。

- **空闲时：** 删除全部所选任务树，包括当前任务树。
- **忙碌时：** 删除所选的旧任务树，保留当前任务树并明确说明原因。当前树在页面中标记为 **忙碌时保留**，复选框不可选。
- 每次删除都会先要求确认，完成后分别报告已删除、已保留和已不存在的树。每棵已删除的任务树仍各有一条官方删除记录，所有移除共用一条排队通知，不会唤醒模型。

需要批量清理时，在消息框输入 `/timeline-fix`：

- `/timeline-fix` 或 `/timeline-fix list` 打印用法，并列出当前每棵任务树的 ID 与标题。
- `/timeline-fix delete <任务树 ID>...`（也可用 `remove` 或 `rm`）删除多棵任务树，并只排入一条合并的上下文通知。未知 ID 会原样报告并保持不变；同一个 ID 重复出现会被拒绝。

该命令是用户操作，不会创建模型消息。智能体空闲时会删除全部所选的已知任务树，包括当前树；忙碌时则删除所选的旧树并保留当前树，行为与管理页一致。批量删除不会调高时间线自带的 30 棵上限；它通过释放名额让新任务树可以重新创建。

## 了解实现

Host 入口注入 `timeline`、`agents`、`sessions`，只对结构合法的 `remove` 编辑包装 `ctx.timeline.edit` 实例方法；其他编辑和格式错误的载荷都交回官方方法处理，因此官方的参数校验与报错仍然是唯一依据。包装后的删除沿用官方 `plugin:timeline/remove` 记录、官方 `agent.runMaintenance` 锁、官方冷会话解析流程以及官方响应字段（`action`、`removed`、`notified`、`draft`），绝不调用 `followup`。

通知文案就是官方原句。单棵删除通过 `agent.inject` 排入一条 user 角色的上下文消息，其来源使用插件自定义标识 `dsh-timeline-fix`；这会写入可持久化收件箱但不会唤醒驱动，界面也会将它显示为 **上下文注入 · dsh-timeline-fix**，而不是人类用户发送的消息。批量删除只发送一条包含所有已删任务树的消息。如果排入通知或随后的 flush 失败，任务树保持已删除状态，响应报告 `notified: false`，官方界面会显示原有告警，Host 记录原因。插件卸载时会恢复原方法。

批量删除在智能体空闲时走官方维护锁。当前有活动工作、无法取得维护锁时，只通过官方时间线的追加队列删除旧树。是否属于活动树以该队列内的最新视图判断，因此请求期间刚变为活动状态的树也会保留。右侧栏页面读取官方 `timeline` 的实时投影，并调用本包仅限 owner 的 `/timeline-fix` 删除 RPC；它的 tab 类型和开始页卡片通过官方右侧栏 tab API 注册，不替换也不复制官方时间线面板。

没有新增会话事件类型、外部存储或模型工具。批量 RPC 与可选的 `commands` 注册共用同一套删除和通知构造逻辑。

## 进一步了解

- [官方时间线插件 README](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/timeline/README.md)
- 官方 `agent.inject` 约定：排队上下文不会唤醒空闲智能体，会在下一个步骤边界被领取，并以 `agent/inbox/spliced` 持久化。

## 模型体验

修复前，智能体空闲时删除任务树会开启一个新的跟随回合，其中唯一的用户消息就是删除通知。修复后，删除保持静默，直到下一条真实用户消息或正在运行的工具步骤到来时，在同一步中作为上下文收到通知。通知文案保持不变。`/timeline-fix delete` 为批量删除发送一条合并通知。删除当下不会请求任何额外 token。

## 已知限制与待办工作

- 管理页只覆盖当前会话的任务树，不是跨会话的树浏览器。智能体忙碌时会刻意保留当前任务树。
- 兼容性 CI 会启动 `engines.dsh` 接受的每个已发布 DSH 版本；链接宿主的检查在隔离配置中覆盖插件激活和核心删除流程。
- 它依赖官方时间线服务 `edit`、`append`、`stateOf` 接口与记录格式。声明范围覆盖 DSH 0.3（自 `0.3.0-rc.1` 起）及 0.4（自 `0.4.0-alpha.1` 起）。升级官方时间线插件后请重新核对包装层。
- Todo 还没有集成为任务树子项。官方 Todo 条目没有稳定 ID，也没有任务引用，并且会在下一轮开始时从客户端投影中清空；要建立可信的任务关联，需要上游契约或更大的配套界面。本包不改变 Todo 行为；如需与时间线一起使用 `todo_write`，仍按官方设置开启时间线的“替换 Todo 工具”。
- 官方默认 30 棵任务树的上限保持不变。可以先通过管理页、命令或官方删除入口释放名额。
- 如果会话收件箱在下一条消息到来前被取消，已排队的通知也会被丢弃，这遵循官方收件箱语义。

## 开发

```sh
npm install
npm test
```

`npm test` 会先检查宿主、浏览器、测试、构建脚本与 CI 脚本源码的类型，再把 `src/` 中的宿主 TypeScript 源码构建到 `lib/`，并用 esbuild 把浏览器入口 `src/client/index.ts` 打包为 `lib/client.js`。Node 测试套件 `tests/*.test.ts`、esbuild 构建驱动 `scripts/build-client.ts` 与 CI 工具 `.github/scripts/*.ts` 都使用 TypeScript 编写，并由 Node 内置的类型剥离直接运行。测试套件用伪造的时间线存储与智能体对象测试构建后的宿主插件，并用模拟模块加载器运行 `lib/client.js`，检查 tab 注册、RPC 调用和进度条入口清理。需要只检查全部 TypeScript 源码的类型而不输出文件时，使用 `npm run typecheck`。包使用 ESM，支持 Node 22.18 或更新版本。

GitHub Actions 会在推送到 `main`、拉取请求和手动触发时运行同样的检查。推送的 head commit 标题使用 `docs` 或 `chore` 类型（可带 scope 或 `!` 破坏性标记），或以 `ci(no-build):`、`ci(no-build)!:` 开头时，会跳过整个任务图；普通 `ci` 和 `ci(build)` 仍会运行，拉取请求和手动触发始终运行。被跳过的推送不会取消更早的运行，因为工作流没有设置跨 run 取消。`test` 任务在未被跳过并成功后，`.github/scripts/discover-dsh-versions.ts` 会读取 `engines.dsh` 和 npm 注册表，按 DSH 的匹配规则列出所有兼容版本（包括预发布版本），组成测试矩阵。每个 `verify` 任务都会在隔离配置中安装对应版本的官方 DSH 运行时与官方 Timeline 插件、链接本仓库、以非交互方式启动 Web 配置，并要求 Host 插件进入激活状态。最后的 `build` 任务会打包插件，并将压缩包作为工作流产物上传。
