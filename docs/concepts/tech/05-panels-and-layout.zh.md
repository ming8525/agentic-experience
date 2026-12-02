# 面板与布局

聊天回答永不改变，保有自己的 surface 和 data model；面板画自己的 surface，对面板的修改是同一 key 上的一个新回答。布局是工作区的唯一真相：dockview 只负责画，用户的手动操作被读回布局。

## answer agent 的面板工具

| 参数 / 工具 | 作用 | 位置 |
|---|---|---|
| `send_ui` 的 `place {key, title, at?, refreshOn?}` | 把 surface 放进面板而不是聊天；同一 key 替换原面板 | `map-agent.ts` |
| `place.at` | 放在地图或某个面板的某一侧（占比 `share`）、新 dock、某面板旁的标签页、sidebar、launcher | `AT_PARAMETER` |
| `place.refreshOn` | `["filter"]`：结果所在图层的过滤器变化时重新查询；`["view"]`：视野停在新位置时重新查询 | `checkRefreshOn`、`refreshProblem` |
| `send_ui` 的 `change {panel, queries?, title?}` | 修改一个打开的面板：部分查询换参数、换 Express 但保留查询，或都换；由 `deriveSource` 推出新 source | `changeOf` |
| `send_ui` 的 `widget` | 按 key 打开 app 的 widget，不写 UI | `openedOf` |
| `arrangePanels {moves}` | 移动或调整打开的面板，全部成功或全部不做，回复新布局 | `arrangeTool` |

只有绑定了结果的 surface 才能放进面板；文字和选项留在聊天。`place.at` 和 `arrangePanels` 都对照当前布局检查，拒绝时列出打开的面板、dock 和 launcher。

## 面板刷新

- `refreshOn ["filter"]` 只用于在图层过滤器内查询的结果（没有 `base`、没有 `ignoreFilter`）；`["view"]` 只用于 `spatial: { view: true }` 的结果。
- 刷新时 Host 用原参数重新查询，得到新结果（如 `r9`），放进面板原来的路径，Express 不变；面板上由 Host 写出它所在的过滤器。
- 面板上的 Filter 选中状态和表格选中行由 Host 标记（`chosenRows`），模型写不了。

## 容器

| 产品名 | 代码与存储里的名字 | 规则 |
|---|---|---|
| dock | `pane` | 网格中的一组，至少两个面板；关闭后只剩一个就变回普通面板 |
| sidebar | `edges` | 每侧最多一个，全高；左侧在最左，右侧在地图与聊天之间 |
| launcher | `controllers` | 地图角落或底部中间，不占空间，没有大小 |

- dock 和 sidebar 不能在地图同一侧（`checkSides`）；违反的放置被拒绝，已保存的 app 仍能加载。
- 目前所有面板都没有关闭按钮（`AGENTS.md`）；手动移除的方式待定。
- sidebar 展开或收起由 `at`、`arrangeWidgets`、`writeApp` 决定并保存；用户的手动操作不保存，但下一轮会被告知。

## 每轮告诉模型什么

`describeWorkspace`（`runtime/src/ui/workspace.ts`）：打开的面板（key、title、显示的结果、刷新条件）、布局树、窄屏下实际画出的布局、用户手动移动过的面板、用户折叠过的 sidebar、用户关闭的面板（最多 5 个）。可修改的面板另外列出它们的查询和完整 Express（`offerChanges`）。没有工作区时（`canPlace` 为假）这些整段缺失。
