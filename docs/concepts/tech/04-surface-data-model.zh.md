# Surface 与 data model

一个 A2UI surface = Express（组件树）+ data model（组件绑定的数据）。模型只写 Express；data model 永远由 Host 填入，只装查询结果，放在 `/results/<id>`。所以显示的每个值都等于查询返回的值，绑定路径在渲染前就能检查。

## 为什么由 Host 映射

| 方案 | 做法 | 问题 |
|---|---|---|
| LLM 生成 data model | 模型把查询结果重打进 data model | 会抄错、编造；大结果要进 prompt 再被重打一遍；无法校验 |
| **Host 映射（采用）** | 模型只发起查询、拿到句柄 `r1`，在 Express 里绑定 `/results/r1/rows`；Host 把结果放进 data model | — |

## data model 的结构

```
/results/<id> = { description, total, shown, rows, filter? }
```

- `description` 模型给这次查询写的描述；`total` 匹配总数；`shown` 保留的行数（最多 200）；`filter` 运行时所在的图层过滤器。
- `rows` 的列由**查询参数**决定，不由服务返回决定（`session.ts`）：
    - 要素查询：`objectId` + `outFields` + 计算列的 `as`
    - 统计查询：`ref` + `groupByArea` 的标签列（若有）+ `groupBy` 字段 + 统计量的 `as`
- 表达式分组（如 `EXTRACT(MONTH FROM Date)`）服务会叫它 `EXPR_1`、`EXPR_2`，ArcGIS port 按顺序改回请求的名字（`namedColumns`，`arcgis-port.ts`）。
- session 再按查询要的列读每个回答（`rowsAsAsked`，`results.ts`）：先原名，再只差大小写的唯一一列；找不到或有歧义就拒绝，列出服务返回的列；行里只留这些列。
- 再由 session 补全（`present`）：要素 id 改名为 `objectId`；统计行加 `ref`；空分组写成 `—`；日期变成不带时区的 UTC 字符串。

## 模型怎么知道绑定什么

**哪个结果**：它自己这一轮查的。每次 `queryFeatures` 的回复写明：

```
Result r1 — 2015 年每月犯罪数: 12 groups.
Rows are at /results/r1/rows, each with: "ref", "Date_month", "count".
/results/r1/total is the count and /results/r1/description the description; …
A row's ref names its features: zoomTo and setLayerFilter take { ref }.
Bind these paths to show the values — one row's at /results/r1/rows/<n>/<column> — …
<最多 10 行样本>
```

**哪行哪列**，三种绑定方式（`answer-shapes.ts`）：

| 方式 | 例子 | 行 | 列 |
|---|---|---|---|
| 整个 rows，由组件迭代 | `List(_template($/results/r1/rows, item))`，`item` 里写 `$count`；`Table(rows=…, columns=[{key:"count"}])`；VegaChart 的 `data.values` + `encoding.field`；一个 surface 有几个结果时，每个一个 `Section(title, rows=$/results/r1/rows, item=…)`，标题旁由 Host 绑定「shown / total」 | 不选行，每行都画 | 模板内是相对名字 |
| 结果的汇总值 | `${/results/r1/total}`、`/shown`、`/description`；查询的 `limit` 只是上限，文字不能把它当成显示了多少（「最多 10 条，共 6 条」），要绑定 `shown` 和 `total` | — | — |
| 单个单元格 | `$/results/r3/rows/0/count` | 按位置，来自看过的样本 | 绝对路径 |

大多数回答用第一种，模型不需要选行。第三种在会刷新的面板里很脆弱：刷新后 `rows/0` 可能是另一行。

之前轮次的结果，地图状态给 `id, description, total, where` 和列（见下文「模型看到多少数据」的最后一段）；列写错仍由 `knownPaths` 拒绝并列出正确的列。

## 模型看到多少数据

列由模型调用 `queryFeatures` 时的参数决定，查询由 Host 执行。完整的行只在 Host 手里，模型只看到摘要（`sampleOf`，`session.ts`；常量在 `results.ts`）：

| | 模型看到 | Host 保存 |
|---|---|---|
| 列名 | 全部 | 全部 |
| 总数 | `total` | `total` |
| 行 | 样本：最多 10 行（`SAMPLE_ROWS`），合计最多 4,000 字符（`SAMPLE_CHARACTERS`），行太长就少给并说明 | 最多 200 行（`MAX_RESULT_ROWS`） |
| 单元格 | 超过 200 字符截断，以「…」标记（`SAMPLE_CELL_CHARACTERS`） | 完整值 |
| 列类型、全部取值 | 不给 | — |

模型写的 surface 只有路径，渲染器从 data model 取值，数据不经过模型。所以模型知道数据的形状，不知道全部内容。由此有两点：

- 模型可以绑定没看过的行（如 `rows/150`），`knownPaths` 只检查在保留行之内（见[待评估问题](../open-issues.zh.md)）。
- 总数和排名来自服务，不是模型数样本行；所以有 `top`、`groupByArea`，模型不需要翻页。

查询回复只在产生它的那一轮内可见。之后的轮次只有地图状态里「Results earlier…」的一行，带列：最近 8 个，加上这一轮在历史或某个 key 的槽里提到的每个结果。用户回复某个答案时只列它所指的结果，再带图层和保留行数。

## 存在哪里，活多久

| | 在哪里 | 生命周期 | 装什么 |
|---|---|---|---|
| 结果存储 | `createMapSession` 闭包里的 `createResultStore()`（`session.ts`、`results.ts`），每个 session 一份 | 一次对话（run）：新对话就是新 session，`r1` 重新编号 | 所有结果，完整：行、列、条件、总数、kept… |
| surface 的 data model | 该 surface 的 `createSurface.dataModel`，由 `withResults` 复制（`chat-runner.ts`） | 该 surface | 只有它绑定的结果：本轮的，加上它绑定的之前的（`app-agent.ts`） |
| 保存的 app | `surfaces[].data` | 持久 | 只有查询，没有行 |

- 每个 surface 有自己的一份复制，所以聊天回答在之后的轮次里不会变。
- live 面板重新查询得到新结果（如 `r9`），Host 用 `updateDataModel` 写到面板原来的路径（`surface-panels.ts`），绑定不变，下面的数据换了。
- 所有这些都在浏览器内存里。打开 saved surface 时在新 session 上重新查询（`saved-surfaces.ts`），不需要模型。

builder 有自己的 still session（`builder-agent.ts`），和 app 的不共享。

## send_ui 的检查

`send_ui`（`createSendUi`，`a2ui/src/express.ts`）先编译 Express，再跑 catalog 和 app 的检查；失败就拒绝并说明原因，模型在同一轮修复。

| 检查 | 位置 | 拒绝什么 |
|---|---|---|
| `noDataWrites` | `result-bindings.ts` | 写 data model（`$/path = …`） |
| `heldResults` | `result-bindings.ts` | 绑定 `/results/` 以外的路径，或这次对话没有的结果 |
| `knownPaths` | `result-bindings.ts` | 结果没有的部分；超出保留行数的行号；行里没有的列（大小写也要一致）；模板和图表读的列 |
| 图表数据 | `chart.ts` | 图表内联数值，而不是绑定某个结果的 rows |
| 按钮 | `actions.ts`（`knownActions`） | 没有东西响应的事件名 |
| Filter / Table | `filter.ts`、`table.ts` | 模型写的 Filter 点击、选项、`unfiltered` 或 `Table.selected` |
| 输入 | `inputs.ts`、`surface-inputs.ts` | Choice、Draw、TextBox、Run 或对应的查询缺了另一半；聊天里的任何输入；Run 的图标不在 `RUN_ICONS` 里（组件 schema 里是这个集合的枚举，每个带含义） |

告诉模型的 Express 契约只讲 `createSurface` 和 `updateComponents`（#167）；写 data model 和删除 surface 的写法不再讲，但照样解析，写 data model 照样由 `noDataWrites` 拒绝。

## 例子：2015 年每月犯罪数

```
1  模型调用   queryFeatures({ layer: "crimes", description: "2015 年每月犯罪数", where: "Year = 2015",
                              groupBy: [{ field: "Date", part: "month" }], statistics: [{ type: "count", as: "count" }] })
2  定列       分组 {Date, month} → EXTRACT(MONTH FROM Date)，命名 Date_month
              columns = [ref, Date_month, count]          ← 此后固定
3  发给服务   groupByFieldsForStatistics: ["EXTRACT(MONTH FROM Date)"]，outStatisticFieldName: "count"
4  服务返回   { EXPR_1: 1, COUNT: 9 }, { EXPR_1: 2, COUNT: 7 } …       ← 命名对不上
5  按列读     EXPR_1 → Date_month（port，第 1 个表达式分组）；COUNT → count（session，只差大小写）
6  补全行     { ref: "r1/1", Date_month: 1, count: 9 } …              ← 每行条件另存，供 ref 解析
7  存为 r1    /results/r1 = { description, total: 12, shown: 12, rows: […], filter: "" }
8  回复模型   "Rows are at /results/r1/rows, each with: ref, Date_month, count." + 样本行
9  模型绘制   VegaChart 绑定 $/results/r1/rows，encoding x: Date_month, y: count
10 检查       写 field: "Count" → 拒绝（列名是 count）；绑定 /results/r2 → 拒绝（没有这个结果）
11 点击       柱子带 Event("setLayerFilter", { ref: $ref })，点三月 → "r1/3"
              → Host 取出该行条件 Year = 2015 AND EXTRACT(MONTH FROM Date) = 3 设为过滤器，不调用模型
```

告诉模型的列和检查所用的列是同一份，唯一来源是查询参数。模型能自由写的只有文字。
