# 问答

设计评审中值得保留的问题。每条标明【产品】或【技术】。问题按当时的说法保留，答案用 2026-12-03 改名后的名字（widget → saved surface，widget agent → author agent，refreshOn → watch）。

### 【技术】surface 的 data model 只能引用地图数据吗？

是。data model 只装这次会话的查询结果，放在 `/results/<id>`，由 Host 填入。模型写 data model（`$/path = …`）或绑定会话里没有的结果，`send_ui` 都会拒绝。

### 【技术】Express 绑定依赖 data model 的结构，Host 怎么保证这个结构？

列由查询参数决定，不由服务返回决定。同一份列表既写进给模型的查询回复，也用于 `knownPaths` 检查，唯一来源是查询参数。服务返回的命名由 port 的 `namedColumns` 归一化。

### 【技术】`EXPR_1`、`EXPR_2` 和 `namedColumns` 是怎么回事？

服务不能给表达式分组（如 `EXTRACT(MONTH FROM Date)`）起名，返回时叫 `EXPR_1`、`EXPR_2`。`namedColumns` 按表达式分组的顺序把它们改回请求的名字；统计量和计算列则忽略大小写匹配。普通字段分组用字段名本身。已决定统一成一条规则（见[已决定的设计](decided-design.zh.md)）。

### 【技术】日期为什么不该是不带时区的 UTC 字符串？

A2UI 的 `formatDate` 会按字面读它：芝加哥时间 23:30 的事件显示成第二天，页面语言也不生效。建议：给带图层时区偏移的 ISO 时间，由 `formatDate` 按 locale 格式化；显示的时间要和服务端 `EXTRACT` 的分组一致。

### 【产品】【技术】绑定查询的 surface 和 widget 有本质区别吗？

没有。两者都是「查询 + Express」，区别只在：是否会重新计算（slice / live），以及是否通过持久化关卡。所以统一成一个 Surface 加 `mode`，持久化是模型输出之外的关卡。已实现（#116）：widget 现在是 `SavedSurface`。

### 【技术】live 和 refreshOn（现在的 `watch`）是一回事吗？

不是。live 是「会被重新计算」（watch 触发、模型修改、重新打开都会）；`watch` 只是其中一种触发方式。

### 【产品】聊天里能有可操作的控件吗？

能，但只是单向的：按钮或 Filter 发出动作改变地图或工作区，自己不显示实时状态；状态变化写成一条 note。

### 【技术】app 里只有一个 map agent 吗？它会调用 widget agent 吗？

运行时只有 answer agent（即 map agent），不调用 author agent（原 widget agent）。author agent 只由 builder 的 `draftSurface` 调用。打开 saved surface 不需要模型。原因见 [Agents](tech/02-agents.zh.md)。

### 【技术】按最新的 Surface 定义，还需要 widget agent 吗？

需要它做的事（隔离上下文、still session、为持久化关卡而写），但不需要它作为独立概念：它是 app agent 的 author run。目前只改了名（author agent），还是独立的 agent。

### 【技术】用户每问一句，agent 知道的所有状态都发给模型吗？

每个问题是一次全新的 run：系统提示词加一条按当前状态重建的消息。一轮内每次模型请求都重发两者和本轮的工具调用。上一轮的工具调用不带过来，只留句子。最贵的是每个可修改面板的完整 Express 和查询。

### 【技术】模型生成 Express 时，怎么知道绑定哪个结果、哪行哪列？

结果是它自己这一轮查的，查询回复给出路径和列名。多数组件绑定整个 rows，模板里用相对列名，不需要选行；单个单元格按位置 `rows/<n>/<column>`。`knownPaths` 在渲染前检查。见 [Surface 与 data model](tech/04-surface-data-model.zh.md)。

### 【技术】`base: "r3"` 代表什么？`r3` 是谁写的？

`r3` 由 Host 在本会话第三次查询成功时命名，模型从回复或地图状态里看到后抄进参数。它代表一组要素，Host 把它解析成一个条件，与新查询的 where 用 AND 连接。见 [Map session 与结果句柄](tech/03-map-session.zh.md)。

### 【技术】`highlight`、`filter`、`spatial`、`findPlace`、`base`、`keepNone` 这些规则是做什么的？

都是 answer agent 关于用地图的偏好，各自防止一类错误；必须成立的部分由代码强制或显示出来。见 [Map session 与结果句柄](tech/03-map-session.zh.md) 的六条地图规则。
