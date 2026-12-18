# 问答

设计评审中值得保留的问题。每条标明【产品】或【技术】。问题按当时的说法保留，答案用改名后的名字（2026-12-03：widget → saved surface，refreshOn → watch；2026-12-07：map agent → app agent，widget agent 与后来的 author agent → surface agent）。

### 【技术】surface 的 data model 只能引用地图数据吗？

是。data model 只装这次会话的查询结果，放在 `/results/<id>`，由 Host 填入。模型写 data model（`$/path = …`）或绑定会话里没有的结果，`send_ui` 都会拒绝。

### 【技术】Express 绑定依赖 data model 的结构，Host 怎么保证这个结构？

列由查询参数决定，不由服务返回决定。同一份列表既写进给模型的查询回复，也用于 `knownPaths` 检查，唯一来源是查询参数。服务的回答按这些列名读（`rowsAsAsked`）：对不上就拒绝，不会画成空白。

### 【技术】`EXPR_1`、`EXPR_2` 和 `namedColumns` 是怎么回事？

服务不能给表达式分组（如 `EXTRACT(MONTH FROM Date)`）起名，返回时叫 `EXPR_1`、`EXPR_2`。ArcGIS port 的 `namedColumns` 按表达式分组的顺序把它们改回请求的名字，它只做这一件事。之后 session 对每一列用同一条规则（`rowsAsAsked`）：先原名，再只差大小写的唯一一列（实测：要 `school_count`，服务回 `SCHOOL_COUNT`）；都没有就拒绝，并列出服务返回的列（见[已决定的设计](decided-design.zh.md)）。

### 【技术】日期为什么不该是不带时区的 UTC 字符串？

A2UI 的 `formatDate` 会按字面读它：芝加哥时间 23:30 的事件显示成第二天，页面语言也不生效。建议：给带图层时区偏移的 ISO 时间，由 `formatDate` 按 locale 格式化；显示的时间要和服务端 `EXTRACT` 的分组一致。

### 【产品】【技术】绑定查询的 surface 和 widget 有本质区别吗？

没有。两者都是「查询 + Express」，区别只在：是否会重新计算（slice / live），以及是否通过持久化关卡。所以统一成一个 Surface 加 `mode`，持久化是模型输出之外的关卡。已实现（#116）：widget 现在是 `SavedSurface`。

### 【技术】live 和 refreshOn（现在的 `watch`）是一回事吗？

不是。live 是「会被重新计算」（watch 触发、模型修改、重新打开都会）；`watch` 只是其中一种触发方式。

### 【产品】聊天里能有可操作的控件吗？

能，但只是单向的：按钮或 Filter 发出动作改变地图或工作区，自己不显示实时状态；状态变化写成一条 note。

### 【技术】app 里只有一个 map agent 吗？它会调用 widget agent 吗？

运行时只有 app agent（原 map agent），不调用 surface agent（原 widget agent）。surface agent 只由 builder 的 `draftSurface` 调用。打开 saved surface 不需要模型。原因见 [Agents](tech/02-agents.zh.md)。

### 【技术】按最新的 Surface 定义，还需要 widget agent 吗？

需要它做的事（只给 Host 拼的 brief、不给 builder 对话，still session，为持久化关卡而写），它现在是 surface agent：和 app agent 建在同一份代码上（`surface-turn.ts`），但有自己的名字、提示词和接受条件，是三个 agent 之一（见 [已决定的设计](decided-design.zh.md) 的 Agent）。

### 【技术】用户每问一句，agent 知道的所有状态都发给模型吗？

每个问题是一次全新的 run：系统提示词加一条按当前状态重建的消息。一轮内每次模型请求都重发两者和本轮的工具调用。上一轮的工具调用不带过来，只留句子。最贵的是每个可修改面板的完整 Express 和查询。

### 【技术】模型生成 Express 时，怎么知道绑定哪个结果、哪行哪列？

结果是它自己这一轮查的，查询回复给出路径和列名。多数组件绑定整个 rows，模板里用相对列名，不需要选行；单个单元格按位置 `rows/<n>/<column>`。`knownPaths` 在渲染前检查。见 [Surface 与 data model](tech/04-surface-data-model.zh.md)。

### 【技术】`base: "r3"` 代表什么？`r3` 是谁写的？

`r3` 由 Host 在本会话第三次查询成功时命名，模型从回复或地图状态里看到后抄进参数。它代表一组要素，Host 把它解析成一个条件，与新查询的 where 用 AND 连接。见 [Map session 与结果句柄](tech/03-map-session.zh.md)。

### 【技术】`highlight`、`filter`、`spatial`、`findPlace`、`base`、`keepNone` 这些规则是做什么的？

都是 app agent 关于用地图的偏好，各自防止一类错误；必须成立的部分由代码强制或显示出来。见 [Map session 与结果句柄](tech/03-map-session.zh.md) 的六条地图规则。

### 【技术】surface 渲染用的数据会整个发给模型吗？

不会。列由模型调用 `queryFeatures` 的参数决定，查询由 Host 执行并保存最多 200 行。模型看到全部列名、总数和最多 10 行样本（合计最多 4,000 字符，长单元格截断）。surface 里只有路径，渲染器从 data model 取值，数据不经过模型。见 [Surface 与 data model](tech/04-surface-data-model.zh.md)。

### 【技术】`/results/r3/rows` 是 map session 里的文件级变量吗？

不是文件级，是 `createMapSession` 闭包里的结果存储，每个 session 一份，活一次对话。另外每个 surface 在被接受时复制一份它绑定的结果作为自己的 data model；保存的 app 只存查询，不存行。见 [Surface 与 data model](tech/04-surface-data-model.zh.md) 的「存在哪里，活多久」。

### 【技术】工作区的最新状态是怎么给模型的？

不是 JSON。每轮开始时 runtime 读一次 `AppState`（app 的定义、session、聊天、工作区的快照），由 `turnSurfaces` 得出每个 key 一条 `TurnSurface`，`app-prompt.ts` 把它们写成一张英文列表：每个 key 的槽位（打开的面板或用户关闭的）、它显示的句柄和 watch、打开的面板的查询和 Express，以及这个 key 上 app 的 saved surface。列表之后是 `describeArrangement` 写的布局树、挤压时实际画出的样子和用户手动改过的面板。见[面板与布局](tech/05-panels-and-layout.zh.md)。

### 【技术】给模型的面板信息里有 data model 和 Express 吗？

Express 有，data model 没有。每个打开的面板在它那一条里给出 key、title、显示的句柄和 watch，下面跟着每个结果的查询和 Express 全文，供 `change` 修改。面板此刻显示的值从不发给模型。

### 【技术】`layout` 是保存的布局，`drawn` 是实际的布局？

接近。`layout` 是这次对话里面板应该在哪里：从 app 保存的布局开始，随模型和用户的手而变，不写回 app。`drawn` 只在屏幕放不下 `layout` 时存在，是挤压后的样子。

### 【技术】为什么不把 `drawn` 直接写回 `layout`，以渲染结果为真相？

挤压丢信息、不可逆，窗口宽度又一直在变，只合并不拆分的挤压会让布局越来越糟；它也不是用户的手，写进去会被当成用户的操作；模型的移动和检查需要不随窗口大小变化的参照。用户没有被挤压的拖动会读回 `layout`。见[面板与布局](tech/05-panels-and-layout.zh.md)的「layout 和 drawn」。

### 【技术】有了 dock、sidebar、launcher，还会空间不足吗？

会，少了而已（sidebar 2026-12-05 起就是 app 边缘的 dock）。普通面板仍然允许，容器也有最小宽度（只有 launcher 不占空间），app 在大屏上写、在小屏上打开。所以 `drawn` 保留。

### 【技术】`WorkspaceState` 能不能更简单？`closed` 能不能是一个标记？

可以，已经简化（#118、#119）：`moved` 改成面板上的 `byHand` 标记，`focus` 改成事件，`Panel` 持有它画的 `Surface` 不再复制。`closed` 没有做成标记：几乎所有代码只要打开的面板，标记意味着每处都要过滤。见[待评估问题](open-issues.zh.md)的「工作区状态的简化」。
