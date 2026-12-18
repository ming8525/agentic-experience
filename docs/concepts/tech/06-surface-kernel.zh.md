# Surface 与 surface kernel

聊天回答、工作区面板和 app 保存的东西是同一种结构：**Surface**，「怎么做」的记录——数据（查询）加一段 Express。保存进 app 的叫 **saved surface**，多了名字和用途。它每次打开都由 Host 无模型地重做，只有在 builder 里生成时才用到模型。

## 组成（`definition/app-definition.ts`）

```ts
Surface = {
  data: { id: "d1", query: { /* queryFeatures 参数 */ } }[],   // 自己的编号 d1、d2…，画的时候对应 session 的 r1、r2…
  ui: Express,
  watch?: ("layerFilter" | "view" | "selection")[],   // 何时重新查询
  mode: "slice" | "live",
}

SavedSurface = Surface & {
  mode: "live",
  key, title, purpose,                           // purpose：让模型和用户判断何时打开
  icon?: SurfaceIcon,                            // 来自 SURFACE_ICONS
}
```

- `slice`：聊天里的回答，画一次，不再重新计算。
- `live`：模型放进工作区（`place`）或从 saved surface 打开的；只有 live 面板会按 `watch` 重新查询。
- app 存的是 `surfaces: SavedSurface[]`；旧格式（`widgets`）被 `parseDefinition` 拒绝。

## surface kernel（`app-agent/src/surface-kernel.ts`）

唯一能重新执行保存的查询、读取结果是怎么问的、重新编号查询、生成 `SavedSurface` 的地方。

| 函数 | 作用 |
|---|---|
| `captureSurface` | 从画出来的 surface 得到它的配方：模型调用的查询 + 它发的 Express，而不是显示出的值 |
| `captureSavedSurface` | 从一次 `send_ui` 得到 `SavedSurface`；拒绝只在今天成立的东西（`savedSurfaceProblems`） |
| `capturePanel` | 从一个面板得到它现在的 surface：打开的供 `change`，关闭的（对话自己的）供重开 |
| `panelProblems` | 会被重新查询的面板（有 `watch` 或 Run）不能有的：文字里查询没问的数字（包括把查询的 `limit` 说成显示了多少）、按句柄或 id 保留的行或要素 |
| `staleWords` | 只查文字里查询没问的数字；重开对话自己的面板时用，因为它放下时没有 watch 或 Run，从没查过 |
| `keptByHandle` | 面板的查询按句柄保留了哪些之前结果的条件，用 Host 的话说（行按它现在代表的），画在面板 surface 下面（`Panel.kept`），标题说是谁的 |
| `openSurface` | 打开一个 surface：按顺序重跑查询（`session.replay`），把 `d1…` 映射到这次的结果（会话的 `r…`），Express 通过 `send_ui` 的检查 |
| `deriveSurface` | 按 `change` 推出新 surface：被点名的数据按模型的调用重问，其余保留或由 kernel 重问；同一份数据点名两次被拒绝 |
| `measureSurface` / `measureDrawn` | 度量结果：空、单值、大部分为空 |
| `measureProse` | 度量不绑定数据的文字：超过 `PROSE_WORDS`（12 个词）标为 `wordy` |

`savedSurfaceProblems` 拒绝：文字里出现查询没问的数字（`limit` 是上限，只在另一个参数也问了同一个数时才算问过，描述里写了不算；拒绝时建议绑定 `shown` 和 `total`；purpose 描述做出来时的样子，可以写它，#169）、固定日期、按 id 指定的要素或行、对话中找到的地点。其中数字和按句柄或 id 的行、要素也由 `panelProblems` 在会被重新查询的面板上检查，`send_ui` 和 `change` 都查；固定日期和找到的地点只在保存时拒绝（见[已决定的设计](../decided-design.zh.md)）。

## 打开 saved surface

- app 打开时按布局打开；对话中 app agent 用 `send_ui {saved: key}` 打开；builder 的 Design view 也这样打开。都不调用模型。
- 用户关闭的面板也这样重开：模型用 `send_ui {reopen: key}`，或用户点聊天里「已放进工作区」的提示（不调用模型，轮次进行中也立即重开，同 Run）。画 saved surface 的从 app 的定义打开；对话自己的由 `capturePanel` 得到它的 surface 再 `openSurface`，文字写了数字的（`staleWords`）被拒绝。
- 打不开的被略过，用户和下一轮会被告知。

## 作者引用的回答作为起点（`surfaceStart`）

- 作者在 Live 里把一个回答引用到 builder 时，chat runner 在回答画出时就用 kernel 算好它的起点，随引用一起交给 builder，再进每个这轮做的 surface 的 brief。
- 起点是它的数据和 Express，像 saved surface 那样重新编号 d1…dn；若查询或按钮里有只属于那次对话的东西（按行或按要素的 `base`、`spatial.ref` 的行、找到的地点、按位置或 id 指定的按钮），就退回文字：原因和每个查询问了什么。固定日期、文字里的数字留给持久化关卡去拒绝。
- 它的查询不是任何人的问题：它自己的条件不算「保留自之前的问题」；按句柄引用它时说成「app 显示的」。

## surface agent（`app-agent/src/surface-agent.ts`）

- 由 builder 的 `draftSurface` 调用，每个 surface 一次；`revise` 时改写已有的，保留 key。
- 自己的 still session（`createMapSession(…, { still: true })`），用完释放；只拿到 app definition、brief（builder 的指令、作者这一轮的原话、计划条目、同一次调用里一起做的其他 surface 各显示什么、读到的值、引用回答的起点）、schema 和地图状态。
- 一次 `send_ui` 平铺地带上 `data[]`、`ui`、`key`、`title`、`purpose`、`watch`、`icon`；`data[i].id` 按顺序是 `d1, d2…`（可省略），与它 still session 里的结果 `r1…` 分开。`accept` = `openSurface` → `captureSavedSurface` → 度量。
- 度量有标记时给一次建议（`advise`）：结果的（空、单值、大部分为空）和文字的（`wordy`）；模型可以改了再发，也可以用一句话保留原样。一次调用的 surfaces 都写完后，后做的 surface 说了前一个也说过的话，标为 `repeated`，这个不告诉 surface agent。仍有标记的让 builder 多一轮（同一轮里也告诉它 app 缺哪类交互，`coverageOf`），之后交给作者（Try again / Remove）。
- 调用结束后，Host 试一次有输入的 saved surface（`trySurface`，`surface-trial.ts`）：在自己的另一个 still session 上重新打开它，按 Run 会做的那样，用 Host 从地图挑的样本重新查询：Choice 提供的第一组和最后一组、TextBox 字段最常见的值（和它的前几个字母，试建议值）、围着一个要素的矩形（`MapPort.shapeAround`）、按选择的查询就在那个 session 里选中一个要素（`MapSessionOptions.selected`，从不交给 `port.select`）。最多 `MAX_TRIAL_QUERIES`（8）个查询、`TRIAL_MS`（20 秒）。只有样本一定会匹配的地方，查到零个才算问题；问题和出错只写在 build 卡片那一行，没有模型知道，不拒绝、不多一轮。试过的全部是开发时的记录（`.trials`），任务评测按 app 保存。
