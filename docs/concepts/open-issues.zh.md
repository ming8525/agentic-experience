# 待评估问题

当前代码与[已决定的设计](decided-design.zh.md)之间的差距，以及评审中发现的问题。来源：2026-12-01/02 的评审笔记。

## 代码与设计的差距

| # | 问题 | 位置 |
|---|---|---|
| 1 | ~~冻结检查按类型混在一起，只在 `captureSavedSurface` 运行；应拆成 live 组和持久化组，live 组在 `send_ui`（有 `place`/`watch`）和保留 Express 的 `change` 上运行~~ 已完成：会被重新查询的面板（有 watch 或 Run）拒绝写死的数字，以及按句柄或 id 保留的行或要素（它们带着当初查询时的过滤和位置）；保留 Express 换数据的 `change` 只查数字。固定日期和找到的地点在对话内成立，只在保存时拒绝 | `surface-kernel.ts` 的 `savedSurfaceProblems`、`deriveSurface` |
| 2 | ~~待移除的转移：pin（`canPin`/`pin`），pin 进工作区的回答是 `slice`，不随地图更新；关闭或被替换的面板回到聊天~~ 已完成：pin 已去掉，放进工作区的回答不再回到聊天，聊天只留文字和「已放进工作区」的提示 | `chat-runner.ts` |
| 3 | ~~Bug：`canPlace` 为假（1024px 以下）时，放置的回答悄悄落进聊天，`watch` 丢失；而且这一轮完全不告诉模型有工作区。dock、sidebar、launcher 总能放下~~ 已完成：`canPlace` 已去掉，页面总有工作区，每轮都告诉模型；窄页上聊天是抽屉，提示按钮显示面板 | `chat-runner.ts`、`AppPage.tsx` |
| 4 | ~~`ask` 以纯文本发送，旧回答里的「定位它们」指向当前焦点；应附带句柄~~ 已完成：`ask` 点击作为对所在回答的回复发送，带它的句柄（面板按标题、用它现在显示的结果） | `askedText` |
| 5 | ~~聊天里的 Filter 选项画成 `aria-pressed=false`，读作「都没选」；聊天里去掉 pressed 状态~~ 已完成：聊天里的 Filter 不带状态，选项是普通按钮，点击仍作用于地图 | `FilterView.tsx` |
| 6 | ~~同一个概念散在 `Answer`、`WorkspacePanel`、`Widget`、`Source`、`HeldSource`、`OpenedSurface`；以及命名改动（`data`、`watch`、`layerFilter`）涉及存储的 app 和两个 agent 的提示词~~ 已于 2026-12-03 完成（#116）：统一为 `Surface` 加 `mode`，只改结构和命名。剩下的记录复制也已于 #119 去掉：`ConversationSurface` 和 `Panel` 都持有它画的 `Surface` | `surface-panels.ts`、`ui/workspace.ts` |

## data model

| # | 问题 |
|---|---|
| 1 | ~~行从不对照列检查：服务用 `namedColumns` 不认识的方式命名一列，会通过所有检查然后画成空白。已决定：统一列映射，找不到就拒绝~~ 已完成：每次 `port.query` 的回答都按查询要的列名读（`rowsAsAsked`），大小写不同的唯一一列也认；找不到或有两列只差大小写就拒绝，并列出服务返回的列 |
| 2 | 日期是不带时区的 UTC 字符串（见[问答](faq.zh.md)）。暂不做（2026-12-09）：是否出错取决于每个图层的时区设置，目前用的地图没有一张被证明显示错了。已查明：A2UI 的 `formatDate`（`parseTimestamp`）对带偏移的值（`2020-01-31T23:30-06:00`）按写下的钟点画，不看浏览器时区；不带偏移的值按 UTC 读。第一步的轮廓：时区从图层读（显示用 `preferredTimeZone`，否则 `dateFieldsTimeZone`，否则 UTC 并说明；存储用 `dateFieldsTimeZone`，否则 UTC；`datesInUnknownTimezone` 时按写下的钟点、不带偏移；从不用浏览器的）；session 给带偏移的值，回复的样本行和 surface 的 data model 是同一份；schema 说明每个图层的时区；`groupClause` 按存储时区写日期字面量（现在写 UTC，存储时区不是 UTC 的服务会错）。显示时区和存储时区不同时，`EXTRACT` 分组要先平移（`INTERVAL`，跨夏令时用 `CASE`），模型写的日期字面量要从显示时区换算；这两件等有一张两个时区确实不同的真实图层再做，先探测服务是否接受这样的分组表达式。已核实（2026-12-14）：Chicago Crime 的日期全在 UTC 零点（2020-01-01 到 02-29 共 60 个值，无空值），是日历日期。规则：只有日期、存为 UTC 零点的值永远不能平移，按哪个时区读都是同一天；按芝加哥时间读会变成前一天傍晚（2020 年 2 月的抢劫案由 641 起变成 619 起）。任务评测把平移后的答案判错，标为 shifted |
| 3 | 可以绑定模型没见过的行：`knownPaths` 接受保留行内的任意行（最多 200），回复只给 10 行样本 |
| 4 | 行的整形（`objectId`、`ref`、`—`、日期、列）写在 session 闭包里；它是 Host 的契约，应是 `results.ts` 旁的一个纯函数，列检查也放在那里 |

## 告诉 agent 的内容

| # | 问题 |
|---|---|
| 1 | 每个打开面板的查询和完整 Express 每轮、每个 round 都重发；每面板一行，`change` 点名时再给 surface 即可。暂不做（2026-12-08）：改面板时要多一轮去取 surface，耗时和 token 都更多，而面板的部分在整轮消息里不大；轮次消息明显变大时再看 |
| 2 | ~~面板用三种形状说了三遍（`panels`、`closed`、`changeable`）；可合成一个 surface 列表~~ 已完成（#151）：每个 key 只说一次，按它的槽现在的样子 |
| 3 | ~~之前的结果不带列，之前轮次的查询回复也不重放：绑定旧结果的列靠猜，多花一轮~~ 已完成：地图状态里的之前结果都带列，除了最近 8 个，还列出这一轮按句柄提到的每个结果（历史里、某个 key 的槽里） |
| 4 | ~~只有 surface 没有句子的回答，在历史里什么都不留~~ 已完成：每个画了 surface 的回答在历史里有一行 Host 的话（`[Host: …]`），说它绑定了哪些结果（句柄和描述）、放到了哪里；只有 surface 的回答也靠这一行留下 |

## 工作区状态的简化（已实现：#118、#119，2026-12-03）

来源：2026-12-03 的讨论。按[面板与布局](tech/05-panels-and-layout.zh.md)里字段的类别（事实、报告、来源、历史、命令）看：

| # | 改动 | 理由 | 状态 |
|---|---|---|---|
| 1 | `moved` 改成面板上的标记 `byHand` | `moved` 是与 `panels` 平行的 key 列表，放置、移动、关闭、丢弃都要手动修剪；标记随面板一起消失。`byHand` 是序号，每轮按用户动手的顺序告诉模型。`folded` 按 sidebar 记，不能放进 `LayoutEdgePane`（那是保存格式，用户的手不保存），仍是一个小列表 | 已实现（#118） |
| 2 | `closed` 保持单独的列表 | 不宜做成标记：关闭的面板 `view` 已销毁、不在 `layout` 里、不刷新；几乎所有代码只要打开的面板（布局检查、可修改的面板 `changeablePanels`、watch 刷新、渲染、图标去重），每处都要过滤，漏一处就是静默 bug。用户手动关闭时进来，带着它显示的回答（`from`），重开时用 | 保持 |
| 3 | `focus` 改成事件 `onFocus`，移出状态 | 原来的 `seq` 说明它是存成状态的事件，只为同一 key 放两次也能触发；模型不被告知 | 已实现（#118） |
| 4 | 保留 `drawn` | 见[面板与布局](tech/05-panels-and-layout.zh.md)的「layout 和 drawn」 | 保持 |
| 5 | 精简 `Panel` | 收益最大：`Panel` 原来复制它的回答（`mode`、`watching` 等）。现在持有它画的 `surface`，只留自己的东西；watch 由 `watchingOf` 从 surface 和 `shows` 算出 | 已实现（#119） |

每轮仍告诉模型哪些面板是用户的手放的（`describeArrangement`），直到模型移动它们（`AGENTS.md` 的工作区一节）。

## 仍未决定

- 已知局限（2026-12-15）：「有多少所高中」这类问题，同一个概念落在不同字段上。Chicago Public Schools 里按 `Is_High_School` 是 179 所，按 `Primary_Category` 是 176 所；裸地图上的回答用前者，app 里的用后者，每次只说自己用的读法，不说还有别的。在回复里检测它（查询描述找到的其他字段）大多是噪声：核心任务的 10 轮里多数无关（一个排名旁的学生数、一所学校的评级），已去掉（#176）。查询值的其他读法（`THEFT` 旁的 `MOTOR VEHICLE THEFT`）留着，盗窃陷阱 4 次都说出了歧义。候选的修法在 builder：它读数据时发现一个概念有不止一个字段，就提出一个定义，作者在计划卡上批准，回答下的块显示它。这就是 HANDOFF 里搁置的「命名条件」等的证据。暂不做

- 没有数据的 surface 不能保存（`checkSavedSurface` 要求至少一个查询）；要支持纯文字的 saved surface 就得改。
- 地图只有约 400px 宽时，右上角 launcher 的 360px 面板会越过地图左边，盖住缩放按钮（2026-12-16）。搁置（HANDOFF）。
- ~~围绕选择、没选时退回视图的 surface，与「监听 selection 的面板只放按选择查询的结果」冲突。2026-12-10 在 Chicago Public Schools 上让 builder 做 app 自己的「Around a school」（选中学校一英里内的公园和 CTA 站，没选学校时显示视图内的）：`develop` 上三次发送都被拒，先是 d1 为空、无法从中取形状，然后同时监听 `selection` 和 `view` 被拒（选择查询不在视图内），去掉 `view` 后又因视图查询不按选择被拒。builder 告诉作者：“I couldn’t add “Around a school”: the surface builder couldn’t make it update when a school is selected. Would you like me to try a version where users choose a school within the panel, or one that shows only parks and stations in the current map view?”~~ 已决定（2026-12-11）：规则不变，是两个 surface，一个按选择、一个按视图；作者要两者就做两个；builder 被拒后提议的按视图那个就是其中之一。
- ~~surface agent 在空的选择上做围绕选择的 surface，只能猜行。同一天的分支上，三次里两次第一次发送被拒：一次以选择结果 d1 为 `spatial.result`（“result d1 has no features to take a shape from”），一次绑定 d1 的第 0 行（“names row "0", but d1 kept rows 0 to -1”），都在第二次改对。Host 是否应在 brief 里告诉它选择现在是空的、哪些查询因此没有行，让它不必靠拒绝才知道？~~ 已完成（#166）：surface agent 的规则里有一句，做 surface 时什么都没选，按选择的查询现在没有行；空的选择结果被当作位置或按行号绑定时，拒绝会说明原因，并指向 `spatial: { selection }` 或按模板绑定它的行
