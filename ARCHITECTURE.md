# 架构综述（供评审）

规则与理由在 [`AGENTS.md`](AGENTS.md)，运行与实测在 [`README.md`](README.md)。本文只讲结构，以及哪些地方还没想清楚。

## 1. 目标

用户通过对话完成地图相关的任务：查询和统计数据、查找并定位要素、筛选地图显示的内容。
agent 的回答用 A2UI 渲染在 chat 中，地图操作落在主地图上。先在小场景上验证，再扩展；
已用真实模型在三张地图上跑过（ChicagoCr、USA_FeatureLayers、USA Census states）。

## 2. 三层

| 层 | 内容 | 由谁决定 | 存放位置 |
| --- | --- | --- | --- |
| 能力 | 对"一张地图"能做的事，只认识图层和字段 | 代码 | `packages/map` |
| 绑定 | 用哪张 WebMap（portal + itemId）、app 的用途（intent）、答案可用的 catalog | builder | app 定义 |
| 数据知识 | 图层、字段、类型、取值 | 运行时从地图读取 | 不存储 |

app 只存 itemId，不记录它依赖哪些字段，也不在加载时校验。等真的出现"地图被改、app 悄悄答错"的情况再加。

```json
{ "id": "…", "version": 1, "savedAt": "…",
  "definition": { "title": "…", "map": { "portal": "https://…", "itemId": "<32 位十六进制>" },
                  "intent": "…", "catalogs": ["chart", "format"], "starters": ["…"] } }
```

目前存在浏览器的 `localStorage`，每个 app 一个 key。要分享时，把同一份 JSON 存成 Portal item，格式不变。

## 3. 整体结构

```
apps/app ─→ builder ─→ runtime ─→ definition ─→ map, web ─→ core
                               └→ a2ui, chat（不依赖其他包）
            依赖方向由 tests/boundaries.test.ts 检查

apps/app    一个部署、一个文档：/login、/（app 列表）、/build、/?app=id，页面间不刷新
web         登录（PKCE，凭证在 tab 的 sessionStorage，到期前续期）、导航、Web Map 搜索
definition  app 定义的校验（parseDefinition）与存储
chat        对话记录与 ChatView，app 和 builder 共用
a2ui        官方 A2UI v1.0 包的唯一入口：catalog 组合、send_ui（Express）、surface、图表
map         port.ts 地图接口；session.ts 工具、点击动作、每轮的地图状态；arcgis/ 唯一用 SDK 的地方
runtime     MapApp（主地图 + chat）、chat-runner（每轮一个 surface）、map-agent（send_ui 的检查与修复）、
            map-prompt、answer-catalog（app 的 catalog）
builder     BuilderPage：左边 builder 对话（setTitle、setIntent、setCatalogs、setStarters），右边预览即 app 本身；
            MapPicker、AppsPage。只从 runtime 取 app 的页面
```

app 打开时，runner 先放一个第 0 轮 surface（`turn-0`）：由 Host 写，列出地图的图层，起手问题是 `ask` 按钮，不调用模型。

一轮对话：

1. 用户输入一句话。
2. agent 调用 0 到 N 个地图工具。查询结果存成句柄 `r1`…，地图上同步高亮并缩放。
3. 视需要调用一次 `send_ui`（A2UI Express），被拒时在同一轮内修复后重新提交。
4. 回复一句话。
5. runner 为这一轮新建 surface：模型的组件，加上它绑定的结果（本轮的或更早的）作为数据模型，一条消息写入。

点击 surface 里的按钮：
- `zoomTo`、设置/清除筛选：直接在地图上执行，不调用模型，结果作为一条记录写进对话。
- `ask`：作为用户的下一句话发出。
- 其他动作名在模型提交时就被拒绝。

## 4. 借鉴 Experience Builder 的部分

参考 `ExperienceBuilder/client/jimu-ai`。它的 AI 功能和 widget 耦合，所以只取机制，不取结构：

- **结果作为句柄。** 查询结果存成带描述的数据，渲染时只传 id。
- **查询顺带操作地图。** 查询默认高亮并缩放，不作为单独的一步让模型规划。
- **查询参数的形状**沿用 ArcGIS query 的语义。
- **按问题检索 schema。** 先为字段生成描述，再用 embedding 检索。我们只留了接口（`SchemaIndex`）。

没有借鉴：多 agent 的 planner/evaluator 图（在不回放 reasoning 的 transport 上，每次往返都是成本）、
以 widget 为动作分组、由 manifest 驱动的 renderer。

## 5. 已知的薄弱处

- **上下文带偏。** 有歧义的请求会沿用上一轮的条件，例如"哪里最需要关注"沿用了上一轮的 30 天范围。
- **app 只存在本浏览器**（`localStorage`），换浏览器或分享都打不开。需要 Portal item 存储。
- **私有图层服务尚不支持。** SDK 拦截器用现有登录读取 Portal JSON，通过 fetch 认证头发送且拒绝所有重定向，498 复用 PKCE 刷新后最多重试一次；不注册 SDK token，不把凭据放进 URL 或 SDK 请求选项。图层服务和非 JSON 资源仍匿名加载。加载失败或超时会结束并提供 Retry，换图/登出会取消旧加载。
- **builder 每次改 intent 或 catalog，预览里 app 的对话都会重置**，因为 app 的 agent 按它们创建。
- **登录只能续到 refresh token 过期**（devext 上一小时），之后回到登录页，页面上的对话会丢。
- **schema 全量内联。** 大 WebMap 会直接拒绝，此时需要 embedding 检索。
- **没有写操作和编辑**（需要先有确认卡片），开场是 Host 写的固定 surface（图层 + 起手问题），不由模型生成；没有流式渲染。
- **测试用假实现。** 单元测试用假 port 和脚本化模型，e2e 用桩服务；只有 `arcgis/` 的行为和缩放比例要在真实浏览器里看。

## 6. 希望评审回答的问题

1. 三层的划分，以及"只存 itemId"，在多图层、多张地图时是否还站得住？
2. 点击地图动作时绕过模型。将来需要对点击做出解释时，应该放在哪一层？
3. embedding 检索应该在什么规模下引入？字段描述在 builder 里生成，还是运行时生成？
4. intent 现在是一段自由文本，直接进系统提示词。是否需要结构化（目标用户、常见问题、开场白）？
