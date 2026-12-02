# Map session 与结果句柄

查询结果由 Host 存起来并命名（`r1`、`r2`…）；模型只看到名字和样本，之后用名字（句柄）指代这些要素，条件由 Host 解析和持有。

## 工具

| 工具 | 作用 | 动地图？ |
|---|---|---|
| `queryFeatures` | 要素查询或统计查询（`where`、`outFields`、`groupBy`、`statistics`、`top`、`spatial`、`base`、`ignoreFilter`、`groupByArea`）；结果存为句柄 | 默认高亮并缩放到结果 |
| `getFieldValues` | 一个字段的实际取值和数量（写 where 前确认大小写和编码） | 否 |
| `describeLayer` | 没有完整给出的图层：按名字或字段含义搜索字段 | 否 |
| `zoomTo` | 缩放到句柄、行或要素 | 是 |
| `setLayerFilter` / `clearLayerFilter` | 设置或清除图层过滤器；之后的查询都在过滤器内 | 是 |
| `setLayerVisibility` | 显示或隐藏图层 | 是 |
| `findPlace` | 地理编码一个名字，得到地点 `p1`…（一个点） | 否 |

按钮里的 `zoomTo`、`setLayerFilter`、`clearLayerFilter`、`setLayerVisibility` 在点击时由 Host 直接执行（`session.act`），不经过模型。still session 不提供动地图的工具。

## 结果与句柄

- **谁命名**：每次 `queryFeatures` 成功，结果库给它下一个编号（`results.ts`，`resultId(results.length + 1)`）。每个 session 从 `r1` 重新开始。
- **模型从哪里看到**：查询回复（`Result r3 — …`）、每轮地图状态（`Focus: r3 — …`、`Results earlier in this conversation`）、回复某个回答时的 `Selected map handles`。
- **结果永不改变**：在新的过滤器或视野下再问一次，就是一个新结果。

### 句柄与路径

| | 句柄 `r1`、`r1/3` | 路径 `/results/r1/rows/2/count` |
|---|---|---|
| 指向 | 地图上的一组要素 | 某个 surface 的 data model 里的值 |
| 属于 | session 的结果库 | 一个 surface 的 data model |
| 用在 | 工具参数（`base`、`spatial.ref`）、按钮动作（`{ref}`） | Express 绑定（`$…`） |
| 解析 | Host 解析成条件 `{ where, spatial? }` | 渲染器读值 |

当前代码中行句柄从 1 开始（`r1/3` 是第 3 行），路径从 0 开始，这是已知的差一错位；已决定改成 `r1/rows/<n>`（见[已决定的设计](../decided-design.zh.md)）。

### 句柄 → 条件（`handleOf` → `keptBy`，`session.ts`）

| 句柄 | 代表 | 条件 |
|---|---|---|
| 要素结果，保留了全部行 | 匹配到的全部要素 | 查询本身的 where + spatial |
| 要素结果，只保留部分（如前 5） | 只有这几个 | `FID IN (…)` |
| 统计结果 | 所有分组覆盖的要素 | 各行条件用 OR 连接 |
| 统计行 `r3/2` | 该分组统计到的要素 | 生成结果时存下的行条件 |
| 要素行 | 一个要素 | 目前没有行句柄，用图层 + `objectId` 指代 |

用法：`setLayerFilter` 设为过滤器；`zoomTo` 查询、高亮并缩放；`base` 与新查询的 where 用 AND 连接；`spatial.ref` 作为空间范围的来源。

### 例子：`base: "r3"`

```
第 1 轮  用户：2015 年犯罪最多的 5 个街区？
         模型：queryFeatures({ where: "Year = 2015", groupBy: ["Block"], statistics: [count], top: 5 })
         Host：Result r3 — 2015 犯罪最多的 5 个街区：5 groups …      ← Host 命名 r3
第 2 轮  用户：其中有多少逮捕？
         模型看到：Focus: r3 — 2015 犯罪最多的 5 个街区
         模型：queryFeatures({ base: "r3", where: "Arrest = 'Y'", statistics: [count] })
         Host：r3 → 5 行条件 OR 连接，AND 新 where
               回复 "It ran within result r3 rather than the layer's filter, so the condition was: …"
               回答下方：Kept from an earlier question: “2015 犯罪最多的 5 个街区”
```

- `base` 不叠加图层当前的过滤器：`r3` 的条件里已经包含它运行时的过滤器（`onBase`）。
- 不存在的句柄、另一个图层的句柄、带地点的 base 再加第二个地点，都会被拒绝并列出现有的结果。

## 六条地图规则

都是提示词里的偏好；必须成立的部分由代码强制或让它可见。

| 规则 | 说什么 | 防止什么 | 代码做什么 |
|---|---|---|---|
| `highlight` | 查询已高亮并缩放，不要再 `zoomTo` 同一批要素 | 多一轮、多一次地图移动 | 不拒绝 |
| `filter` | 过滤器改变地图且一直生效；只在用户要在地图上看子集时设置；问被过滤掉的要素用 `ignoreFilter` | 为了数一下就悄悄改了地图；清掉用户的过滤器 | 回复说明「在过滤器内运行」或「忽略了过滤器」 |
| `spatial` | 按位置关联要素用 `spatial` 或 `groupByArea` | 用名字猜位置；自己逐区计数 | 参数与拒绝在工具里 |
| `findPlace` | 图层里没有的地名用 `findPlace`，不能凭记忆；结果是点 | 编造坐标；把点当成面 | `spatial.place` 只接受找到的 `p1`… |
| `base` | 「这些」「其中」用句柄做 `base`；不要重打之前的 where | 重打的条件出错、漂移，或无法表达「这 5 个」 | 句柄由 Host 解析；重打的 where 也会被识别为保留条件 |
| `keepNone` | 不引用前文的新问题不继承之前的条件；不清楚就问 | 「一共多少逮捕」被悄悄加上 `Year = 2015` | `keptFrom` 算出保留了哪些条件，告诉模型，并由 Host 画在回答下方 |

`base` 让有意的继承变得精确，`keepNone` 让无意的继承变得可见。
