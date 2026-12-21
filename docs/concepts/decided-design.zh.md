# 已决定的设计

设计评审（2026-12-01/02）的决定。每项标明状态：**已实现**（#116，2026-12-03，只改结构和命名，行为不变）或**未实现**。当前代码见技术各页；未实现部分的差距见[待评估问题](open-issues.zh.md)。

## 产品层面的决定

| 决定 | 内容 | 状态 |
|---|---|---|
| 聊天是日志 | 聊天里的 surface 是静态切片（`slice`），从不重新计算，也不显示实时状态。可以有按钮或 Filter，但点击是单向的：聊天 → 地图 / 工作区，状态变化作为一条 note 写进日志 | 已实现（聊天回答本来就不重算；`mode` 已显式） |
| 工作区是状态 | 面板随地图更新（`live`） | 已实现：面板都是 `live` |
| 不互相转移 | 取消把聊天回答 pin 到工作区；关闭或被替换的面板不回到聊天；「提升」等出现具体需求再做 | 已实现：pin 已去掉；放进工作区的回答，聊天只留文字和一条提示 |
| 关闭的面板可再打开 | 用户关闭的面板留在会话里（保存配方，不保存数据），可由模型按 key 或无模型的 `@key` 重新打开，按当时的地图重新计算。被模型替换的面板不保留 | 已实现：每个面板都能手动关闭（标签组里在标签上，dock 和 launcher 里在标题栏）；模型用 `send_ui` 的 `reopen` 重开，无模型的入口是聊天里那条「已放进工作区」的提示（轮次进行中也立即重开，同 Run）；画 saved surface 的面板从 app 的定义重开。`@key` 暂缓：要在输入框里做补全，用户不知道 key |
| `ask` 携带句柄 | 旧回答里的「定位它们」指向那个回答的结果，而不是当前焦点 | 已实现：`ask` 点击是对它所在回答的回复，带那个回答的句柄；面板按标题，用它现在显示的结果 |
| 不再叫 widget | 界面和保存格式都改称 surface；保存进 app 的叫 saved surface | 已实现 |
| 回答写明数了什么 | 一个问题有几种读法时（同一个值在别的值里也出现、条件没被问到），回答不能悄悄只取一种；在 Host 里修，不加提示词规则（2026-12-15 批准）；有别的读法时先问用户，再回答（2026-12-20） | 已实现：每个聊天回答下 Host 画「Counted」或「Asked this turn」，按字段标签写出条件、分组、地点、过滤器和沿用的条件（#173、#174）；面板不画，只画按句柄保留了什么（#182）；地图的过滤器在地图上方说一次。模型不被告知。比较的值在范围里有别的读法时，这一轮不回答，Host 画一张卡问用户指哪种，每种读法一个按钮加「All of these」，不带数目；builder 里这样的 surface 先不写进 app，在 build 卡片那一行问作者。不同字段上的读法（高中的陷阱）暂不做，见[待评估问题](open-issues.zh.md) |
| 窄屏 | 窄屏也有工作区（聊天可收起），之后单独处理 | 已实现：页面总有工作区；1024px（按 app 自身宽度）以下聊天是盖在工作区上的抽屉，「已放进工作区」的提示可显示那个面板并收起抽屉。手机上地图和面板上下排列还没做 |

## 技术层面的决定

### 统一的 Surface（已实现）

聊天回答、工作区面板、saved surface 是同一种东西：一份配方，区别在 `mode`。

```ts
Surface = {
  data: [{ id: "d1", query: { /* 图层查询参数 */ } }],   // 每项用键表明数据种类，以后新增是并列的键；自己的编号 d1、d2…
  ui: Express,
  watch?: ("layerFilter" | "view" | "selection")[],
  mode: "slice" | "live",
}
SavedSurface = Surface & { mode: "live", key, title, purpose, icon? }
// 绘制出来：{ surfaceId, messages, results }，data model 即 /results/<id> 处的结果
```

| mode | 什么时候 | 规则 | 何时重新计算 |
|---|---|---|---|
| `slice` | 聊天回答 | ① 数据只来自查询；文字自由 | 从不 |
| `live` | 模型放进工作区，或从 saved surface 打开 | ① + 可由查询复现 + ② 文字不冻结数据 + `key`、`title` | `watch` 触发、模型修改、重新打开 |

两条规则：① 数据只来自查询（所有 surface，模型从不写 data model）；② 文字不冻结数据（仅 live：数据重算后，文字不能与新数据矛盾）。① 已由 `send_ui` 的检查保证；② 由 `send_ui` 对会被重新查询的面板检查，保存时再查一次（见下）。

### 持久化是模型输出之外的关卡（已实现，名字已改）

保存进 app 是对 live surface 的额外检查（`captureSavedSurface`）：自包含（依赖的查询一并带上，重新编号为它自己的 `d1…dn`，不同于会话结果的 `r1…`）、`purpose`、`icon`、与地图图层和组件目录一致。不通过就拒绝，由 surface agent 改写。

### 冻结检查按原因分两组（已实现）

| 原因 | 检查项 | 何时检查 |
|---|---|---|
| 重新查询：数据换了，这些还是旧的 | 文字里出现查询没问的数字；`base`、`spatial.ref` 或按钮写某一行的句柄（`rN/k`），或 `base` 用要素结果：它们带着那个结果当初的过滤和位置；按钮写要素 id | 会被重新查询的面板（有 `watch` 或 Run）的 `send_ui` 和 `change`（`panelProblems`）；保留 Express 换数据的 `change` 只查数字。保存时也查 |
| 持久化：换个对话、换一天 | 固定日期；对话中找到的地点 | 只在持久化关卡（`savedSurfaceProblems`） |

固定日期和找到的地点在一次对话内一直成立，所以只在保存时检查。不会被重新查询的面板（没有 `watch` 也没有 Run）和聊天回答一样，可以写它看到的数字。数字被拒绝时，refusal 说明它该去哪：文字要跟着结果变就绑定；记录此刻所见就写进聊天的句子；否则去掉；不要为了让数字算「问过的」而加用户没要的条件。

### 句柄（未实现）

- 语法：`r1`、`r1/rows/<n>`，行号从 0 开始，与路径一致；句柄就是路径去掉 `/results/` 的尾部（今天是 `r1/3`，从 1 开始）。
- 每一行都有 `ref` 列存着自己的句柄，要素行也一样；按钮和 `base` 一律用 `{ref: $ref}`（今天只有统计行有 `ref`）。
- 路径里的 `r1` 是 surface 的槽名；刷新后槽里装的可能是 `r9`，行里的 `ref` 是 `r9/rows/<n>`。
- Host 把句柄解析成一个条件 `{ where, spatial? }`：要素结果保留全部行时是查询条件，否则 `<oid> IN (…)`；统计行是存下的行条件；整个统计结果是各行条件 OR（地点不同则拒绝）。

### 模型写的字符串值（已实现，#185）

模型的查询或过滤器拿字符串字段和图层里没有的值比较，在发出前就拒绝，列出字段有的值（只差大小写的在前）；没有模型的重新查询、读值失败、没有要素的图层照常运行。原来提示词里「先 `getFieldValues`」的规则是模型能跳过的规则，所以换成代码里的拒绝，规则从两个提示词里去掉（#186 也从 `getFieldValues` 的描述里去掉）。

### 列映射（已实现）

每次 `port.query` 的回答都按查询要的列名读（`rowsAsAsked`，`results.ts`）：`outFields` 和 `groupBy` 的字段、统计量、计算列，要素查询再加图层的 id 字段。先原名，再只差大小写的唯一一列；找不到，或有两列只差大小写，就拒绝这次查询并列出服务返回的列，而不是画成空白。行里只留这些列。表达式分组的 `EXPR_n` 仍由 ArcGIS port 按顺序改回请求的名字。

### Agent（已实现）

决定：三个有名字的 agent。app agent 和 surface agent 建在同一份代码上，共用 harness `surface-turn.ts`（`createSurfaceTurn`），只在上下文、session 和接受条件上不同；builder agent 是 builder 对话自己的。

```
app agent      — 对话上下文，live session → 一个 surface（slice 或 live）                    app-agent.ts
surface agent  — definition + brief（builder 指令、作者原话、计划条目、读到的值、引用回答的起点），still session
                 → live surface + key/title/purpose/icon，过持久化关卡                      surface-agent.ts
                 （由 builder 的 draftSurface 调用；以后运行时「保存这个面板」被关卡拒绝时也调用）
builder agent  — builder 对话 → 写 app 的定义，自己不写 surface                              builder-agent.ts
```

名字（2026-12-07）：map agent（answer agent）→ app agent，author agent → surface agent。「map」是整个产品的领域，挨着 map session 又像地图层的一部分；「author」指人，author agent 读起来像 builder agent。模型读到的文字没有变：提示词里一直叫「the app's assistant」。

### 命名（已实现）

| 旧 | 新 |
|---|---|
| `queries`（`{id, args}`） | `data`（`{ id, query }`） |
| `follows`、`place.refreshOn` | `watch` |
| `"filter"` | `"layerFilter"` |
| `Widget` | `SavedSurface`（存于 `surfaces`） |
| `Source`、`HeldSource` | `Surface`、`HeldSurface` |
| `AcceptedSurface`、`OpenedSurface` | `DrawnSurface` |
| `Answer`、`WorkspacePanel`、`TurnSurface` | `ConversationSurface`、`Panel`、`SurfaceRenderer` |
| `send_ui` 的 `widget` | `saved` |
| `draftWidget`、`arrangeWidgets`、`removeWidget` | `draftSurface`、`arrangeSurfaces`、`removeSurface` |
| map agent（answer agent）：`map-agent.ts`、`map-prompt.ts`、`createMapAgent` | app agent：`app-agent.ts`、`app-prompt.ts`、`createAppAgent` |
| author agent：`author-agent.ts`、`author-prompt.ts`、`createAuthorAgent`、`AuthorRequest` | surface agent：`surface-agent.ts`、`surface-prompt.ts`、`createSurfaceAgent`、`SurfaceRequest` |
| `surface-turn.ts` 的 `createSurfaceAgent` | `createSurfaceTurn` |

记录也已合并（#119，2026-12-03）：聊天回答 `ConversationSurface` 就是它画的 `HeldSurface`（`surface` 加 `held`），面板 `Panel` 持有同一个 `surface`，都不再复制 `ui`、`watch`、`mode`；面板只留自己的东西（key、title、当前的 `shows`、`boundAt`、渲染器、图标、note）。
