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
a2ui        官方 A2UI v1.0 包的唯一入口：catalog 组合、send_ui（Express）、surface、图表、表格（官方没有 Table，按 a2ui#2674 的形状：columns 的 key/label，rows 绑定）、Filter 控件
map         port.ts 地图接口；session.ts 工具、点击动作、每轮的地图状态；arcgis/ 唯一用 SDK 的地方，map-tools.ts 是地图自带的图例和图层列表
runtime     MapApp（workspace + chat）、chat-runner（每轮一个 surface）、map-agent（send_ui 的检查与修复）、
            map-prompt、answer-catalog（app 的 catalog）
builder     BuilderPage：左边 builder 对话（先整份 proposeApp，再按部分修改，每次改动可撤销），
            右边预览即 app 本身；MapPicker、AppsPage。只从 runtime 取 app 的页面
```

app 打开时，runner 先放一个第 0 轮 surface（`turn-0`）：由 Host 写，列出地图的图层，起手问题是 `ask` 按钮，不调用模型。

一轮对话：

1. 用户输入一句话。
2. agent 调用 0 到 N 个地图工具。查询结果存成句柄 `r1`…，地图上同步高亮并缩放。
3. 视需要调用一次 `send_ui`（A2UI Express），被拒时在同一轮内修复后重新提交。
4. 回复一句话。
5. runner 为这一轮新建 surface：模型的组件，加上它绑定的结果（本轮的或更早的）作为数据模型，一条消息写入。

点击 surface 里的按钮：
- `zoomTo`、设置/清除筛选：直接在地图上执行，不调用模型。缩放只在地图上体现；chat 里点的筛选会影响之后的回答，写一条记录进对话（面板里点的不写，面板自己标出选择）；失败总会写。
  这些记录不进模型的对话历史，模型每轮从地图状态（筛选、高亮、焦点）得知点击的结果。
- `ask`：作为用户的下一句话发出。
- 其他动作名在模型提交时就被拒绝。

Workspace（`Workspace.tsx`、`ui/workspace.ts`）：地图常驻、不可关闭，回答可以作为面板放在它周围（dockview）。
chat 里的回答不变；面板有 key，同一 key 显示最后放进去的内容，各自有自己的 surface。面板首次的位置由 Host 定，
之后由用户拖动、调整、关闭。面板只属于当前对话，不随 app 保存；对话重置时清空。
放进面板有两条路：模型在 `send_ui` 给 `place {key, title}`，或用户 pin。Host 决定是否给：页面够宽、surface 绑定了结果才放，
否则留在 chat。一条回答同一时间只显示在一处：在面板里时，chat 只留它的文字和一行说明；
面板关闭或被替换后，surface 回到 chat。每轮告诉模型有哪些面板（key、标题、绑定的结果）和用户关掉了哪些，
不告诉位置。
随 filter 刷新的面板：`send_ui` 的 `place` 带 `refreshOn: ["filter"]` 时，图层 filter 一变（不论模型、点击还是以后的其他入口，
事件来自 map port），runner 用原参数在新 filter 下重查面板的结果，得到新结果（结果本身不可变），放到 surface 原来绑定的路径上。
地图有 filter 时，Host 在面板上写出数据所在的 filter（没有就不写）；`/results/<id>/filter` 也可绑定，没有 filter 时为空；chat 里的回答不变。只有在图层 filter 内查询的结果
（没有 base、ignoreFilter）能这样刷新，否则 `send_ui` 拒绝。
随视图刷新的面板：`refreshOn: ["view"]`，地图停在新的范围时（port 的 `onViewChange`，拖动、缩放或 zoomTo 都算）按当前视图重查；
只接受用 `spatial.view` 查询的结果。每个面板同时只有一次重查，期间的变化只留最后一次。
在这种面板里点 zoomTo（行或按钮），Host 只选中、不移动视图（按点击来源的 surface 判断，模型不参与），否则面板会因自己的点击重查、只剩那一行。
选中联动：选中就是地图的高亮。点表格的行、按钮、工具的 zoomTo，或用户在地图上点一个要素，都会选中；点地图空白处清除。
查询自带的高亮只是展示答案，不算选中。面板放出时，Host 给其中绑定结果行的表格和 Filter 控件注入 `selected` 绑定
（`/results/<id>/selected`，模型不写），选中或 filter 变化时标出对应行（表格还会滚动到可见处）；chat 里的回答不变。
Filter 控件（对应 ExB 的 Filter widget，但选项来自数据）：选项必须是统计结果的行，外加一个“全部”。点击的动作由 Host 在接受时
放进去（按行的 ref `setLayerFilter`，“全部”是 `clearLayerFilter`），模型不写。当前选择是图层 filter 正好等于那一行条件的选项
（`MapSession.chosenRows`），没有 filter 时是“全部”，不论 filter 是谁设的。它会替换图层原有的 filter，不做条件组合。
含 Filter 或 `setLayerFilter` 的 surface 不能用 `refreshOn: ["filter"]`，否则点一下就重查，只剩一个选项。
面板首次的位置由 Host 按内容定：含表格的放在地图下方（内容少时收缩到内容高度），其他放在右侧；同一边的面板合成标签页。

## 4. 借鉴 Experience Builder 的部分

参考 `ExperienceBuilder/client/jimu-ai`。它的 AI 功能和 widget 耦合，所以只取机制，不取结构：

- **结果作为句柄。** 查询结果存成带描述的数据，渲染时只传 id。
- **查询顺带操作地图。** 查询默认高亮并缩放，不作为单独的一步让模型规划。
- **查询参数的形状**沿用 ArcGIS query 的语义。
- **按问题检索 schema。** 它先为字段生成描述，再用 embedding 检索。我们没有用：它要依赖一个服务、要存向量，还可能漏选查询要用的字段。我们让模型自己查：schema 放不下时，最大的图层依次降级为"字段名加含义"、再到"只给概要"，用到这类图层前先 `describeLayer`，按名字或按含义的词搜索字段。字段的含义来自别名、地图 popup 的显示名和字段说明。检索藏在 search 后面，以后可以换成 embedding。

没有借鉴：多 agent 的 planner/evaluator 图（在不回放 reasoning 的 transport 上，每次往返都是成本）、
以 widget 为动作分组、由 manifest 驱动的 renderer。

## 5. 已知的薄弱处

- **上下文带偏。** 有歧义的追问可能沿用上一轮的条件（例如"哪里最需要关注"沿用 30 天范围）。代码无法判断用户是否想要沿用，所以不拒绝，只保证不沉默：沿用的条件会写在答案下方。条件换了写法（例如另一个日期）时检测不到。
- **app 只存在本浏览器**（`localStorage`），换浏览器或分享都打不开。需要 Portal item 存储。
- **私有图层只支持 Portal 自己或联合的服务器。** 其他服务器上的私有服务（需要另一次登录或订阅）仍打不开。
- **登录只能续到 refresh token 过期**（devext 上一小时），之后回到登录页，页面上的对话会丢。
- **schema 的上限。** 图层多到连概要都放不下（几十个大图层）时仍会拒绝，builder 会告诉作者删哪些图层。按词搜索依赖字段有可读的含义：字段名是编号、又没有别名或显示名时，只能按名字找。
- **没有写操作和编辑**（需要先有确认卡片），开场是 Host 写的固定 surface（图层 + 起手问题），不由模型生成；没有流式渲染。
- **测试用假实现。** 单元测试用假 port 和脚本化模型，e2e 用桩服务；只有 `arcgis/` 的行为和缩放比例要在真实浏览器里看。

## 6. 希望评审回答的问题

1. 三层的划分，以及"只存 itemId"，在多图层、多张地图时是否还站得住？
2. 点击地图动作时绕过模型。将来需要对点击做出解释时，应该放在哪一层？
3. embedding 检索应该在什么规模下引入？字段描述在 builder 里生成，还是运行时生成？
4. intent 现在是一段自由文本，直接进系统提示词。是否需要结构化（目标用户、常见问题、开场白）？
