# 架构综述（供评审）

规则与理由在 [`AGENTS.md`](AGENTS.md)，运行与实测在 [`README.md`](README.md)。本文只讲结构，以及哪些地方还没想清楚。

## 1. 目标

用户通过对话完成地图相关的任务：查询和统计数据、查找并定位要素、筛选地图显示的内容。
agent 的回答用 A2UI 渲染在 chat 中，地图操作落在主地图上。

先选小场景验证，再逐步扩展。当前的验收场景是 ChicagoCr 上的 S1（统计）、S2（查找、定位，再点击定位）和 S3（筛选、清除筛选），三个场景都已用真实模型跑通。

## 2. 三层

| 层 | 内容 | 由谁决定 | 存放位置 |
| --- | --- | --- | --- |
| 能力 | 对"一张地图"能做的事，只认识图层和字段 | 代码 | `packages/map` |
| 绑定 | 用哪张 WebMap（portal + itemId），以及 app 的用途（intent） | builder | app 定义 |
| 数据知识 | 图层、字段、类型、取值 | 运行时从地图读取 | 不存储 |

app 只存 itemId，不记录它依赖哪些字段，也不在加载时校验。等真的出现"地图被改、app 悄悄答错"的情况再加。

保存下来的 app JSON：

```json
{ "id": "…", "version": 1, "savedAt": "…",
  "definition": { "title": "…", "map": { "portal": "https://…", "itemId": "<32 位十六进制>" }, "intent": "…" } }
```

目前存在浏览器的 `localStorage`，每个 app 一个 key。要分享给别人时，把同一份 JSON 存成 Portal item，格式不变。

原来的 capability/provider/scope 抽象已经移除。地图能否抽象成那个形状，要等地图这条路跑通之后再讨论。

## 3. 整体结构

```
apps/app ─→ builder ─→ runtime ─┬─→ map ──→ core
                                └─→ web ──→ core

apps/app 一个部署、一个文档：/login、/（app 列表）、/build、/?app=id。
         登录只做一次，页面之间不刷新，token 只在内存里。

builder  BuilderPage   顶栏放标题、地图选择、保存状态、Save、Open app；
                       左边是 builder 对话，右边是预览（runtime 的 MapApp，app 的 chat 默认收起）
         agent/        builder 对话：工具只有 setTitle、setIntent，限制和保存时的校验同一份
         MapPicker     列出当前登录 portal 上我的 Web Map（portal REST），或直接输入 itemId
         AppsPage      本浏览器里保存的 app

runtime  ChatView      app 和 builder 共用的对话界面

runtime  AppPage（主地图 + chat）
         app-definition / app-store  app 定义的校验和存储
         chat-runner   一轮对话的顺序：每轮一个 surface，先写入数据再写入组件，点击时的路由
         map-agent     工具循环 + send_ui_to_client 的校验与修复
         map-prompt    系统提示词和每轮消息

map      port.ts       地图接口（MapPort）
         session.ts    工具、点击动作、每轮的地图状态描述
         results.ts    结果句柄 /results/<id>
         schema-index  每轮给模型看的 schema（目前是全量内联，超过预算就拒绝）
         arcgis/       唯一使用 @arcgis/core 的地方
```

一轮对话的流程：

1. 用户输入一句话。
2. agent 调用 0 到 N 个地图工具。查询结果存成句柄，地图上同步高亮并缩放。
3. 视需要调用一次 `send_ui_to_client`，并在被拒时修复后重新提交。
4. 回复一句话。
5. runner 新建这一轮的 surface，依次写入这一轮的结果数据和组件。

点击 surface 里的按钮时：
- `zoomTo` 和设置/清除筛选的按钮直接执行，不调用模型。
- `ask` 按钮会作为用户的下一句话发出。
- 其他动作名在模型提交时就被拒绝，不会进入页面。

## 4. 已强制 vs 仅为偏好

**在代码中强制：**
- 地图只能通过工具和三个点击动作修改，参数都要对照真实图层校验。
- A2UI 走严格的 catalog 校验，不生成任何代码。
- 模型不能写数据模型。
- surface 只能绑定本轮产生的结果。
- 按钮只能使用有响应的动作名。

**通过提示词表达的偏好：**
- 什么时候画 surface、什么时候用一句话回答。
- 设置筛选后提供清除按钮。
- 绑定数据而不是把数据抄进组件。
- 比较字符串前先用 `getFieldValues` 查准确取值。
- 用用户的语言回复。

## 5. 借鉴 Experience Builder 的部分

参考的是 `ExperienceBuilder/client/jimu-ai`。它的 AI 功能和 widget 耦合，所以只取机制，不取结构：

- **结果作为句柄。** 查询结果存成带描述的输出数据源，渲染时只传 id。
- **查询顺带操作地图。** 查询和筛选默认高亮并缩放，不作为单独的一步让模型规划。
- **查询参数的形状**沿用 ArcGIS query 的语义。
- **按问题检索 schema。** 先为字段生成描述，再用 embedding 检索相关图层和字段。我们目前只留了接口，没有实现。

没有借鉴的部分：
- 多 agent 的 planner/evaluator 图。在不回放 reasoning 的 transport 上，每多一次往返都是成本。
- 以 widget 作为动作分组。
- 由 manifest 驱动的 renderer。

## 6. 已知的薄弱处

- **上下文带偏。** 有歧义的请求会沿用上一轮的条件。例如"只显示没有逮捕的"被理解为"2015 年的抢劫案里没有逮捕的"。
- **`UIAgentSurface` 的 `onAction` 属性不触发点击。** 现在改为在 runtime 级别接收点击，但还没查清原因。
- **app 只存在本浏览器**（`localStorage`），换浏览器或分享给别人都打不开。需要 Portal item 存储。
- **主地图不带登录加载。** 地图选择器能列出私有 Web Map，但它们可能打不开。要让 SDK 带上 token，它会把 token 放进请求 URL，这和"token 不进 URL"的规则冲突，还没解决。
- **builder 每次改 intent，预览里 app 的对话都会重置**，因为 app 的 agent 是按 intent 创建的。
- **登录过期会跳回登录页**，当前页面的对话会丢。凭证不续期。
- **schema 是全量内联的。** 遇到大 WebMap 时会直接拒绝，此时需要 embedding 检索。
- **没有写操作和编辑功能。** 需要先有确认卡片。
- **没有开场轮，也没有流式渲染。**
- **测试接口用的是假实现。** 只有 `arcgis/` 目录的代码要在浏览器里实测，`goTo` 的缩放比例也只能靠肉眼确认。

## 7. 希望评审回答的问题

1. 三层的划分，以及"只存 itemId"这个选择，在多图层、多张地图时是否还站得住？
2. "每轮一个 surface、只能绑定本轮结果"会不会太严？"把上一轮的结果再筛一下"这类请求，现在只能重新查询。
3. 点击地图动作时绕过模型。将来如果需要对点击做出解释，应该放在哪一层？
4. embedding 检索应该在什么规模下引入？描述生成放在 builder 里做，还是放在运行时做？
5. intent 现在是一段自由文本，直接进系统提示词。是否需要结构化（目标用户、常见问题、开场白）？
