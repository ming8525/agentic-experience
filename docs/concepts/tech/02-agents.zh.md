# Agents

一共三个模型 agent：运行中的 app 只有 app agent；surface agent 和 builder agent 只在 builder 里运行。Map session 不是 agent，它没有模型。

## 三个 agent

| Agent | 文件 | 何时运行 | Session | 做什么 |
|---|---|---|---|---|
| app agent | `app-agent/src/app-agent.ts` | runtime 里用户的每个问题 | live：工具会改变地图 | 调地图工具，用一句话或一个 surface（`send_ui`）回答；放置、修改、打开面板，`arrangePanels` 移动面板 |
| surface agent | `app-agent/src/surface-agent.ts` | builder 的 `draftSurface`，每个 saved surface 一次 | still：没有改变地图的工具 | 一次 `send_ui` 平铺地带上 `data`、Express 和 `key, title, purpose, watch, icon`；通过 `captureSavedSurface` 才被接受 |
| builder agent | `builder/src/agent/builder-agent.ts` | builder 对话的每一轮 | — | 写 app：`proposePlan`、`writeApp`、`draftSurface`、`arrangeSurfaces`、`removeSurface`、`askAuthor`、`declineInteractions` 等；自己从不写 surface |

## 谁调用谁

- runtime 只创建 app agent：`AppPage.tsx` 的 `createAppAgent`，每个会话一个，换模型时才重建（`chat-runner.ts` 的 `agentFor`）。
- surface agent 只由 builder 调用：`draftSurface` → `makeSurface` → `createSurfaceAgent`。每个 saved surface 一次，各用一个独立的 still session，可以并行；它拿到 app definition 和 Host 拼的 brief：builder 写的指令（标明是 builder 的）、作者这一轮亲手打的话、计划里这个 surface 的条目、同一次调用里一起做的其他 surface（各自的名字，加计划条目或 builder 的指令，每个最多 300 字符，让它显示别的没显示的）、它依据的字段读到的值（不带计数，超长截断并注明）、作者从 Live 引用的回答（问题，加上 surface kernel 重做的起点 `surfaceStart`：数据和 Express；若其中有只属于那次对话的东西——按行或按要素的句柄、找到的地点——就只给原因和它问了什么，不给回答那句话）；看不到 builder 对话本身（回复、工具输出、更早的轮次）。
- app agent 和 surface agent 共用 harness `surface-turn.ts`（`createSurfaceTurn`）：LangChain 循环、session 工具、`send_ui` 的编译与检查、同一轮内的修复。两者只在上下文、session 和 `accept` 上不同。
- 打开 saved surface 不需要模型：`openSurface`（`surface-kernel.ts`）重跑保存的查询，再让保存的 Express 通过 `send_ui` 的检查。

## 为什么 runtime 不用 surface agent

1. **缺上下文**：没有对话、reply 句柄、当前过滤和焦点、布局。
2. **结果不是这次对话的**：它在自己的 still session 上查询，结果不在对话的 `r1…` 里，按钮和后续 `base` 都用不了，也不会动地图。
3. **规则不对**：它为持久化而写，会拒绝对话回答正需要的东西（找到的地点、按行引用）。
4. **多一次模型请求**：一轮在 surface 被接受时就结束（`endWhen`）。

## 一轮的流程

1. 用户提问；`chat-runner` 读取 Host 当前状态，拼出这一轮的消息（`buildAppTurnMessage`）。
2. 开始一次全新的 run：`[system prompt, 这一轮的消息]`。上一轮的工具调用和回复不带过来，之前的轮次只以句子出现（最多 12 条，`HISTORY_LIMIT`）。
3. 每个 round 模型调用工具；每次请求都重发 system prompt、本轮消息和本轮至今的工具调用与回复（reasoning 被剥掉）。
4. `send_ui` 被拒：模型读原因、修复、重发（最多 `MAX_ATTEMPTS` 次）。被接受：这一轮立即结束。
5. Host 把 surface 和它绑定的结果作为一条 `createSurface` 消息渲染，放进聊天或面板。

## 系统提示词

两个 app agent 都用 `systemPromptOf`（`prompt-rules.ts`）按固定顺序拼出：

| # | 部分 | app agent 的内容 |
|---|---|---|
| 1 | role | 「你是一个地图 app，用户看着你旁边的地图……」 |
| 2 | intent | 作者写的 app 用途 |
| 3 | guidance（可选） | 作者的其他说明：怎么回答、词语在本 app 里的含义 |
| 4 | run | 一轮怎么走：调工具，然后用句子或一次 `send_ui` 回答；被拒就修复重发 |
| 5 | Rules | `fromData`、`language`、`highlight`、`filter`、`spatial`、`findPlace`、`base`、`keepNone`、`summary`（`fieldValues` 已去掉，#185：图层没有的值由代码拒绝） |
| 6 | Surfaces | `when`、`BINDS`、`rows`、`bound`、`numbers`、`buttons`、`short`，以及 6 条 `PANEL_RULES` |
| 7 | Shapes | catalog 的示例（`answer-shapes.ts`）和 `SHAPE_NOTES` |
| 8 | How to write a surface | `SendUi.prompt`：Express 语法和 catalog 中组件、函数的签名；只讲 `createSurface` 和 `updateComponents`，不讲写 data model 和删除 surface（#167，每个提示词短 380 字符；解析和拒绝不变） |

surface agent 同一骨架：role 是「为作者做一个 saved surface」，4 条通用规则（`fromData`、`language`、`spatial`、`summary`），没有 `PANEL_RULES`，多一节自己的规则（任何一天都成立、`key/title/purpose`、`watch`、不动地图）。

Shapes 里有几条关于文字的偏好：输入的标签说明选什么、画什么、输入什么，不另写使用说明；文字要少：聊天回答下 Host 已经写了数了什么，面板的标题和标签已说明它显示什么，不再用句子复述数了什么、范围或数据来源。文字是否太多由度量提示（`wordy`），不是拒绝。

工具定义（名字、描述、JSON Schema）不在系统提示词里，但每次请求都会带上；`place.at`、`place.watch` 等不少规则写在那里。

## 每轮消息：agent 知道的 app 状态

模型拿到的是 Host 渲染出的文字，不是结构化对象。还原成类型：

```ts
TurnMessage = {
  history: { role, text, replyingTo? }[],        // 最近 12 条：句子；画了 surface 的回答前面加一行 [Host: …]
  schema: Layer[],                                 // 图层与字段，预算 5,500 字符内尽量完整
  map: {                                           // session.describeState()
    view: { extent, scale },
    layers: { id, filter?: { where, matched, all } }[],
    hidden: layerId[], cornerTool?,
    highlighted?: { layerId, count, from },
    places: { id, name }[],                        // 最近 6 个找到的地点
    focus?: { id, text },                          // "these" 指什么
    results: { id, description, total, where, columns }[],  // 最近 8 个，加上历史和 key 的槽提到的
  },
  surfaces: {                                      // turnSurfaces(AppState)：每个 key 一条
    key,
    slot?: { open, title, drawsSaved, shows: resultId[], watch?,  // 没有工作区时没有槽位
             made?: { data: { [handle]: query }, ui: Express } },  // 只有打开的面板，供 change
    saved?: { title, purpose },                    // 这个 key 上 app 的 saved surface，总是给
    failed?, inChat?,
  }[],                                             // 关闭的、对话自己的面板最多 5 个，其余只给数目
  workspace?: { layout, drawn?, byHand（按顺序） },  // describeArrangement；没有工作区时整段缺失
  reply?: { quote: { question, answer }, handles: string[] },
  userText,
}
```

本轮中途的新信息只来自工具回复：`queryFeatures` 给出句柄、列、总数和样本行；`arrangePanels` 给出新布局；`send_ui` 的拒绝给出要修复的地方。

## Agent 看不到的

- 渲染出来的 UI 和面板里的行值，只知道结果 id 和描述。
- Filter 选中了哪组、哪些行被选中；只能从地图状态的 filter 和 highlight 间接看到。
- 之前聊天里的 surface 本身：历史只有句子和 Host 的一行（`[Host: this answer drew r3 "…"; placed as panel "…"]`），说它绑定了哪些结果、放到哪里，不给它的 Express。
- 第 9 个及更早、而且历史和 key 的槽都没提到的结果；未打开的 saved surface 的内部内容。
- Host 画在回答下的「Counted」块和面板下的「Kept from …」块：模型不被告知（它已从工具回复里知道条件和 kept）。
- builder 里：surface agent 不知道 `repeated`（和别的 surface 重复的话）和 Host 试输入的结果；试输入的结果哪个模型都不知道，只在 build 卡片那一行。builder agent 会被告知 app 缺哪类交互（每类一次，存在 runner 里，不在它的历史里）。
