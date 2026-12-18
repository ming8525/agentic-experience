# 核心概念

这个目录梳理项目的核心概念，分两部分：

- **产品**：用户和作者看到什么、能做什么。讲给产品、设计或新同事听时从这里开始。
- **技术**：这些行为在代码里怎么实现，由谁保证。

规则和不变量以 `AGENTS.md` 为准，结构以 `ARCHITECTURE.md` 为准；这里是讲解，不是规范。

在浏览器里读：`pnpm concepts`，把所有页面打包成 `index.html` 并打开。

## 产品

| 页 | 内容 |
|---|---|
| [产品总览](product/01-overview.zh.md) | app 是什么；用户与作者；runtime 与 builder |
| [对话与工作区](product/02-conversation-and-workspace.zh.md) | 聊天回答与它下面的「Counted」、面板与它的输入、容器、按钮点击 |
| [Builder](product/03-builder.zh.md) | 作者怎么从一张地图写出一个 app；试输入；app 让用户做什么 |

## 技术

| 页 | 内容 |
|---|---|
| [架构](tech/01-architecture.zh.md) | 包与边界；Host 与模型的分工；核心原则 |
| [Agents](tech/02-agents.zh.md) | 三个 agent；一轮的流程；系统提示词；每轮消息 |
| [Map session 与结果句柄](tech/03-map-session.zh.md) | 工具；`r1`…；句柄→条件；拒绝没有的值；数了什么（`counted`）；六条地图规则 |
| [Surface 与 data model](tech/04-surface-data-model.zh.md) | Host 映射；列；绑定；`send_ui` 检查；例子 |
| [面板与布局](tech/05-panels-and-layout.zh.md) | `place`、`change`、`watch`、`arrangePanels`；slice 与 live；布局是唯一真相 |
| [Surface 与 surface kernel](tech/06-surface-kernel.zh.md) | Surface 与 saved surface 的组成；打开；surface agent；度量建议 |

## 设计讨论

| 页 | 内容 |
|---|---|
| [已决定的设计](decided-design.zh.md) | 统一的 Surface（已实现）、聊天与工作区、句柄语法、列映射；每项标明是否已实现 |
| [问答](faq.zh.md) | 讨论中值得保留的问题，每条标明产品或技术 |
| [待评估问题](open-issues.zh.md) | 代码与已决定设计之间的差距 |

术语对照：Host = 我们的代码（页面、session、检查）；模型 = LLM；dock / launcher 是产品名，代码与存储格式里仍叫 `pane` / `controllers`。sidebar（`edges`）2026-12-05 起是 app 边缘的 dock，存了 `edges` 的 app 被拒绝。

2026-12-03 起（#116），回答、面板和 widget 统一为 `Surface`，各页已用新名字。旧名对照：widget → saved surface（`SavedSurface`，存于 `surfaces`）；source → surface；`queries`/`args` → `data`/`query`；`follows`、`place.refreshOn` → `watch`；`"filter"` → `"layerFilter"`；source kernel（`source.ts`）→ surface kernel（`surface-kernel.ts`）；widget agent → author agent（2026-12-07 起叫 surface agent）；`send_ui` 的 `widget` → `saved`；`draftWidget`/`arrangeWidgets`/`removeWidget` → `draftSurface`/`arrangeSurfaces`/`removeSurface`；`Answer` → `ConversationSurface`，`WorkspacePanel` → `Panel`，`TurnSurface` → `SurfaceRenderer`。#118、#119 之后：`WorkspaceState.moved` → `Panel.byHand`，`focus` → `onFocus` 事件，`Panel.drawn` → `boundAt`，`Panel` 和 `ConversationSurface` 持有 `surface`。2026-12-07 起：map agent（answer agent，`map-agent.ts`、`map-prompt.ts`）→ app agent（`app-agent.ts`、`app-prompt.ts`）；author agent（`author-agent.ts`、`author-prompt.ts`）→ surface agent（`surface-agent.ts`、`surface-prompt.ts`）；harness 的 `createSurfaceAgent` → `createSurfaceTurn`；用量标签 `agent: "answer"` → `"app"`，`"author"` → `"surface"`。
