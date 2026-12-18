# 面板与布局

聊天回答永不改变，保有自己的 surface 和 data model；面板画自己的 surface，对面板的修改是同一 key 上的一个新回答。布局是工作区的唯一真相：dockview 只负责画，用户的手动操作被读回布局。

## app agent 的面板工具

| 参数 / 工具 | 作用 | 位置 |
|---|---|---|
| `send_ui` 的 `place {key, title, at?, watch?}` | 把 surface 放进面板而不是聊天；同一 key 替换原面板 | `app-agent.ts` |
| `place.at` | 放在地图或某个面板的某一侧（占比 `share`）、新 dock、某面板旁的标签页、app 边缘的 dock（`{edge, collapsed?}`，没有就做一个）、launcher | `AT_PARAMETER` |
| `place.watch` | `["layerFilter"]`：结果所在图层的过滤器变化时重新查询；`["view"]`：视野停在新位置时重新查询 | `checkWatch`、`watchProblem` |
| `send_ui` 的 `change {panel, data?, title?}` | 修改一个打开的面板：`data` 是 `[{id, query}]` 列表，部分数据换查询、换 Express 但保留数据，或都换；由 `deriveSurface` 推出新 surface | `changeOf` |
| `send_ui` 的 `saved` | 按 key 打开 app 的 saved surface，不写 UI | `openedOf` |
| `send_ui` 的 `reopen` | 按 key 重开用户关闭的面板，不写 UI：画 saved surface 的从 app 的定义重开，对话自己的按它的回答重新查询；`saved` 和 `reopen` 被拒绝时各自指向对方 | `reopenOf` |
| `arrangePanels {moves}` | 移动或调整打开的面板，全部成功或全部不做，回复新布局 | `arrangeTool` |

只有绑定了结果的 surface 才能放进面板；文字和选项留在聊天。放进面板或从 saved surface 打开的回答是 `live`，其余聊天回答是 `slice`。`place.at` 和 `arrangePanels` 都对照当前布局检查，拒绝时列出打开的面板、dock 和 launcher。

面板的标题栏已经写着标题，所以面板画它的 surface 时，去掉顶部只重复标题的 Heading（`withoutTitle`；不动根，只去掉父组件唯一引用的那个），再去掉上面什么都没有的分隔线（`withoutLeadingRule`，`send_ui` 编译时也做）。聊天里的副本和保存的 Express 保留原样。

## 面板刷新

- 面板都是 `live`，都会重新查询；`slice` 只在聊天里。放进工作区的回答只在工作区：聊天只留它的文字和一条「已放进工作区」的提示，面板被替换或关闭后也不回到聊天。
- `watch ["layerFilter"]` 只用于在图层过滤器内查询的结果（没有 `base`、没有 `ignoreFilter`）；`["view"]` 只用于 `spatial: { view: true }` 的结果。
- 刷新时 Host 用原参数重新查询，得到新结果（如 `r9`），放进面板原来的路径，Express 不变。没有模型的重新查询（`requery`、`choose`、`replay`）不数别的读法。
- 过滤器不写在面板上：对话设的过滤器在地图上方说一次，每个图层一条，带清除按钮（`MapSession.filters`，见 [Map session](03-map-session.zh.md)）。面板可以绑定 `/results/<id>/filter`。
- 面板不画「Counted」块（#182）：它的标题和标签说明它显示什么。只有它的查询按句柄保留了之前结果的条件时，Host 在 surface 下面画一块（`Panel.kept`，`keptByHandle`），标题说是谁的，一行说那个结果或行现在代表什么；每次重新查询时更新。聊天里放下它的那个回答保留自己的「Counted」块。
- 面板上方 Host 的提示（`Panel.note`）说它的输入选了什么、画了什么、输入了什么，以及 Run 会用什么。
- 面板上的 Filter 选中状态和表格选中行由 Host 标记（`chosenRows`），模型写不了。

## 容器

| 产品名 | 代码与存储里的名字 | 规则 |
|---|---|---|
| dock | `pane` | 网格中的一组，一个或多个面板，像网格的其他部分一样调整大小和拖动；rail 在它背向地图的一侧。在整个网格一侧的 dock 就在 app 边缘、全高（`edgeDockOf`）：左边的在最左，右边的在地图和聊天之间，`{edge}` 放进去，没有就做一个（占 25%）。收起的 dock 把空间让给地图 |
| launcher | `controllers` | 地图角落或底部中间，不占空间，没有大小 |

- 2026-12-05 起没有 sidebar：它就是 app 边缘的 dock。保存格式里去掉了 `edges`（存了它的 app 被拒绝），也去掉了「dock 至少两个面板」和 `checkSides`。
- 每个面板都能手动关闭：标签组里在标签上，dock 和 launcher 里在标题栏；地图不能。关闭的 key 留着它显示的回答（`ClosedPanel.from`），模型用 `reopen`、或用户点聊天里的提示时，按那时的地图重新做出来；对话自己的面板若文字写了它显示过的数字（`staleWords`），就拒绝重开，模型要重画，聊天提示说明原因（`AGENTS.md`）。
- dock 打开时显示哪个面板、是否收起（`pane.collapsed`），由 `at`、`arrangeSurfaces`、`writeApp` 决定并保存，从屏幕读回的布局也保留它；用户之后的手显示哪个、收起或展开，属于用户，不保存，也不告诉模型。

## 工作区状态 `WorkspaceState`

Host 在内存里的真相（`runtime/src/ui/workspace.ts`）。字段不是同一类东西：

| 字段 | 是什么 | 类别 | 告诉模型 |
|---|---|---|---|
| `panels` | 打开了什么（见下面的 `Panel`） | 事实（内容） | 是 |
| `layout` | 放在哪里：分割、占比，以及容器（dock = `tabs`+`pane`，launcher = `controllers`） | 事实（位置） | 是 |
| `drawn` | 窗口不够大时实际画出的样子 | 视图的报告 | 与 `layout` 不同时 |
| `closed` | 用户关闭的面板（key、title、shows、它显示的回答 `from`），最新在前 | 历史 | 是，最多 5 个 |

一个 `Panel` 持有它画的 `surface`（`{data, ui, watch?, mode}`，就是它回答的那个，不复制），其余是面板自己的：

| 字段 | 是什么 |
|---|---|
| `key`、`title` | 面板的身份和标签上的名字 |
| `surface` | 它画的 Surface：怎么做出来、watch 什么、`mode` |
| `shows` | 它此刻显示的结果；刷新会变（`r3` → `r9`） |
| `boundAt` | 它的渲染器在哪些路径上持有数据；刷新后新结果仍写到这里，绑定不变 |
| `view`、`surfaceId`、`from` | 它自己的渲染器、渲染器的 surface id、它显示的聊天回答 |
| `icon`、`note`、`edge` | 图标、Host 写在面板上的输入说明（选了什么、画了什么、输入了什么，Run 会用什么）、Host 第一次放它的边 |
| `kept` | 它的查询按句柄保留了什么（`keptByHandle`），Host 画在 surface 下面；没有就不画 |
| `byHand` | 用户的手把它放在现在的位置时记一个序号，直到模型移动它；随面板一起消失，每轮按这个顺序告诉模型 |

`surface` 的数据按它自己的 `r1`…`rn` 编号；聊天回答（`ConversationSurface`，即 `HeldSurface` 加上 messages、title、key）另有 `held`，把这些编号对到会话的句柄（例子里 by-month 的 `r1` 是会话的 `r3`）。它在 watch 什么（`watchingOf`）由 `surface.watch` 和 `shows` 的图层算出，不另存。把面板带到前面不是状态，是视图订阅的事件（`onFocus`），不告诉模型。这些是 2026-12-03 的 #118、#119 简化后的样子。

`panels` 不是容器信息：容器在 `layout` 里。一个面板的 key 出现在两处：`panels` 说它是什么，`layout` 在它所在的位置写出它。

## 例子

地图在左，右上角一个 launcher 放「Summary」；右边一个 dock 放两个面板：

```
┌──────────────────────────┬────────────────┐
│ map              [Σ]     │ ▣ by-month     │  ← dock，显示 "by-month"
│                          │ ▢ top-areas    │    （图标栏切换）
└──────────────────────────┴────────────────┘
          60%                     40%
```

状态：

```ts
{
  panels: [
    { key: "by-month",  title: "Incidents by month", shows: ["r3"], view, …,
      surface: { data: [{ id: "d1", query: {…} }], ui: "…", watch: ["layerFilter"], mode: "live" } },
    { key: "top-areas", title: "Top areas", shows: ["r5"], view, …, byHand: 1,   // 用户把它拖进了 dock
      surface: { data: [{ id: "d1", query: {…} }], ui: "…", mode: "live" } },
    { key: "summary",   title: "Summary",   shows: ["r2"], view, …,
      surface: { data: [{ id: "d1", query: {…} }], ui: "…", mode: "live" } },
  ],
  layout: {
    split: "row",
    parts: [
      { map: true, share: 60, controllers: [{ corner: "top-right", keys: ["summary"] }] },  // launcher
      { tabs: ["by-month", "top-areas"], pane: { shown: "by-month" }, share: 40 },          // dock
    ],
  },
  closed: [],
  // 没有 drawn（空间够）
}
```

模型读到的（每个 key 一条，由 `turnSurfaces` 得出；布局由 `describeArrangement` 写；打开的面板下面还跟着它的查询和 Express，这里省略）：

```
Each key as it stands: what it shows, as a panel beside the map or closed by the user, and the app's saved surface on it.
- key "by-month": "Incidents by month", a panel, showing r3, asked again when the filter of layer "L1" changes
- key "top-areas": "Top areas", a panel, showing r5
- key "summary": "Summary", a panel, showing r2; from saved surface — <purpose>
Arranged around the map: row(map 60% with launcher top-right("summary"), dock("by-month", "top-areas"; showing "by-month") 40%). A row sets … dock(...) is one area … A launcher is …
Put where they are by the user's hand: "top-areas".
```

布局的写法由 `describeLayout`（`definition/src/layout.ts`）给出：`row(...)`、`column(...)`、`N%`、`tabs(...)`、`dock(...; showing …)`、`dock(...; showing …; opens collapsed)`、`map with launcher top-right(...)`；`describeContainers` 只为出现的容器加一句定义。如果模型之后用 `arrangePanels` 移动「top-areas」，它的 `byHand` 就去掉：放置由模型接管。

## 每轮告诉模型什么

一个面板在一条轮次消息里：

| 内容 | 给吗 | 在哪里 |
|---|---|---|
| key、title、`showing r3`、watch | 给 | 它那一条（`turnSurfaces`，`app-prompt.ts` 格式化） |
| 位置 | 给 | `describeArrangement`（`Arranged around the map: …`） |
| 数据：每个结果按句柄的**查询** | 给 | 它那一条下面 |
| **Express ui** 全文 | 给 | 它那一条下面 |
| 结果摘要（描述、总数、where、列） | 给 | 地图状态「Results earlier…」（最近 8 个，加上提到的） |
| **data model**（`/results/r3/rows` 的值） | **不给** | 留在面板的渲染器（`Panel.view`）里 |

- 模型知道每个面板怎么做出来（查询 + Express）和放在哪里，不知道它此刻显示的值。
- 给查询和 Express 是因为修改面板是它 key 上的一个新 surface（`change {panel, data, ui}`），模型要在原来的基础上改。代价是每轮、每个 round 都重发。
- 只有能被 `capturePanel` 读回的面板才在它那一条下面给出查询和 Express（`app-state.ts`）；读不回的照样有它那一条，但不能修改。
- 这是轮次开始时的快照。轮内的变化只从工具回复得知：`arrangePanels` 和 `place.at` 经 `TurnLayout.arrange`（`chat-runner.ts`），回复新布局或列出可用面板的拒绝。
- 没有工作区时（只有无页面的 headless 运行）整段换成「There is no workspace on this screen」。页面不论多窄都有工作区。

## layout 和 drawn

`layout` 是这次对话里面板**应该**在哪里；`drawn` 是屏幕放不下时**实际**画出的挤压版本。

- `layout` 不是保存的布局：它从 app 保存的布局开始，对话中随模型的移动（`place.at`、`arrangePanels`）和用户的手而变，对话结束就丢弃。Live 从不写回 app。
- `drawn` 只在屏幕与 `layout` 不同时存在；没有它，屏幕上就是 `layout`。
- 用户自己的视图选择（dock 显示哪个、launcher 打开哪个）两者都不记。

**例子。** 模型把三者并排：`row(map 50%, "chart" 25%, "table" 25%)`。用户把浏览器变窄，每部分有最小宽度，放不下了。`fittedLayout`（`layout.ts`）把不含地图的两个相邻部分合成一个标签组：`drawn = row(map 50%, tabs("chart", "table") 50%)`。窗口变宽后，按原来的 `layout` 重画。

**为什么不把 drawn 写回 layout，以渲染结果为真相：**

1. **挤压丢信息。** `fittedLayout(layout, size)` 只能单向算。`tabs("chart", "table")` 可能来自 row 也可能来自 column、任意占比；覆盖后窗口变宽时无法拆回去。
2. **只会越来越糟。** 窗口宽度一直在变（调整大小、打开 devtools、展开 dock）。挤压只合并不拆分；以它为真相，每次短暂变窄都会永久合并更多面板。
3. **会记错人。** `layout` 的变化只有两个来源：模型，或用户的手（记成面板的 `byHand` 并告诉模型）。挤压两者都不是；写进 `layout` 会被当成用户的操作。放在 `drawn` 里就是「屏幕做的」。
4. **模型的移动和检查需要稳定的参照。** `place.at`、`arrangePanels`（`{side: "right", of: "table"}`） 和 dock 规则都对照 `layout`；它们的结果不能随用户窗口大小而变，否则同一个移动在显示器上成功、在笔记本上被拒绝。

**屏幕什么时候被读回为真相：** 不是挤压的时候。用户拖动或调整面板而没有挤压，`Workspace.tsx` 把画出的样子读回 `layout`（`arranged(drawn, "page")`）；挤压时只记成 `drawn`。规则是：**用户做的更新 `layout`，Host 挤的记进 `drawn`**。就像窗口变窄时不会改写页面的 CSS：样式表是意图，某个宽度下看到的是由它算出来的。

模型两者都会被告知（「Drawn now, as the screen has too little room for it: … The arrangement above is kept」），所以它不会对用户说「chart 在 table 左边」，也不会去「修」已经在正确位置的面板。

**有了 dock、launcher，空间不足还会发生吗？** 会，只是少了：

- 容器是选择，不是强制。普通面板（`{side, of}`）仍然允许，`CONTAINER_USES` 说「no place comes first」。
- 容器也占空间。最小宽度（`layout.ts`）：地图 280px（`LEAST_MAP`），普通面板 220px（`LEAST_PANEL`），dock 220 + 44（`PANE_RAIL`），launcher 0。地图 + dock + 一个普通面板至少 764px。
- app 在一块屏幕上写、在另一块上打开：1920px 显示器上合适的，到 1280px 笔记本上可能放不下。工作区在任何宽度都有；1024px 以下聊天改成盖在工作区右侧的抽屉，工作区占满宽度，挤压在更窄处起作用。

容器改变的是：溢出更少（dock 把 N 个面板放在一处，launcher 不占空间），挤压的兜底（相邻合成 `tabs(...)`）本身就像自动 dock。要去掉 `drawn`，只能要求网格里每部分都是容器，或在创建时拒绝会溢出的布局；而溢出的是用户的屏幕，创建时不知道。所以保留 `drawn`。
