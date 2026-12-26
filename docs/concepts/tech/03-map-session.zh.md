# Map session 与结果句柄

查询结果由 Host 存起来并命名（`r1`、`r2`…）；模型只看到名字和样本，之后用名字（句柄）指代这些要素，条件由 Host 解析和持有。

## 工具

| 工具 | 作用 | 动地图？ |
|---|---|---|
| `queryFeatures` | 要素查询或统计查询（`where`、`outFields`、`groupBy`、`statistics`、`top`、`spatial`、`base`、`ignoreFilter`）；结果存为句柄 | 默认高亮并缩放到结果 |
| `getFieldValues` | 一次调用里各字段（最多 8 个，可跨图层）的实际取值和数量 | 否 |
| `describeLayer` | 没有完整给出的图层：按名字或字段含义搜索字段；几个字段并列最佳时说出每一个（`bestFields`） | 否 |
| `zoomTo` | 缩放到句柄、行或要素 | 是 |
| `setLayerFilter` / `clearLayerFilter` | 设置或清除图层过滤器；之后的查询都在过滤器内 | 是 |
| `setLayerVisibility` | 显示或隐藏图层 | 是 |
| `findPlace` | 地理编码一个名字，得到地点 `p1`…（一个点） | 否 |

按钮里的 `zoomTo`、`setLayerFilter`、`clearLayerFilter`、`setLayerVisibility` 在点击时由 Host 直接执行（`session.act`），不经过模型。still session 不提供动地图的工具。

对话设的过滤器由 `MapSession.filters` 用 Host 的话说出（每个图层一条：按字段标签和值写的 where，加地点；不说 web map 自己的定义表达式），页面在地图上方中间画一次，每条带一个清除按钮，直接执行 `clearLayerFilter`（`MapFilters`，`AppPage.tsx`）。

## 字符串值：拒绝没有的，说出别的读法

- **拒绝没有的值**（`refuseUnheld`，#185）：模型的查询或过滤器，自己的 where 用 `=`、`IN`、`<>`、`!=`、`NOT IN` 拿字符串字段和一个图层（按 web map 的范围）里没有任何要素持有的值比较（`''` 除外），在发出前就被拒绝，什么都不问、不设过滤器；拒绝列出字段持有的值，只差大小写的排在前面，并说明排除一个没有的值等于什么都没排除。读取值失败、图层没有要素、或没有模型的重新查询（`still`：打开 saved surface、Run、刷新）照常运行；查到零个时回复列出没有的值和有的值。所以提示词里「写 where 前先 `getFieldValues`」那条规则去掉了（#185、#186）。
- **别的读法**（`neighboursOf`）：模型的查询或过滤器，对它比较的每个字符串值（`=`、`IN`），找字段里把它作为整词包含的其他值（`X` 旁的 `Y X`；不算 `X+` 这种另一个类别），在回答自己的范围（它的过滤器和地点，去掉这个比较）里用一个分组查询一起数，和主查询同时发。数得到的就先问用户：不出结果、不设过滤器，回复不带数目，`onQuestion` 把问题（`ReadingQuestion`）交给这一轮，这一轮结束。数不到、按这个字段分组、where 自己写明了别的读法（`= X AND <> Y`、`IN (X, Y)`）、在 OR 里或数失败的，都不问。一次对话里同一个比较只问一次，之后的结果记下它依据的问题（`answered`）。没有模型的重新查询不做；still session 不问，把问题记在结果上（`unasked`），由 builder 问作者。

## 结果与句柄

- **谁命名**：每次 `queryFeatures` 成功，结果库给它下一个编号（`results.ts` 的结果库，`handles.ts` 的 `resultId(results.length + 1)`）。每个 session 从 `r1` 重新开始。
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

### 句柄 → 条件（`handleOf` → `keptBy`，`session/named.ts`）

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
               回答下方的 Counted 块：Kept from an earlier question: “Crimes” where …（按字段标签写出 r3 的条件）
```

- `base` 不叠加图层当前的过滤器：`r3` 的条件里已经包含它运行时的过滤器（`onBase`）。
- 不存在的句柄、另一个图层的句柄、带地点的 base 再加第二个地点，都会被拒绝并列出现有的结果。

## 数了什么（`MapResult.counted`）

每个查询结果带一份 Host 的话写的记录（`Counted`，`results.ts`），由 `conditions.ts` 写成：

| 字段 | 内容 |
|---|---|
| `where` | 查询自己的条件，加上面板用户选的或输入的；数了全部要素时没有 |
| `by` | 分组查询按什么分组：字段的标签，日期加它的周期 |
| `filter` | 运行时所在的图层过滤器 |
| `place` | 地点：在什么附近或里面，或按哪个选择 |

字段用标签（别名，再是 pop-up 标签，都没有才用字段名），编码值用它的含义，日期按写下的写，不换时区；写不全的子句原样给出，不写一半。聊天回答下 Host 每个结果一行（`countedLines`，最多 4 个，其余给数目），例：`“Crimes”: Primary Type is “THEFT”, within 1 miles of …; inside the map's filter: …`、`“Schools”: every feature, counted per …`；下面跟 kept 的「Kept from an earlier question: …」（`keptLine`；saved surface 打开时的查询是「Kept from what the app showed」）。模型从不被告知这一块。

## 六条地图规则

都是提示词里的偏好；必须成立的部分由代码强制或让它可见。

| 规则 | 说什么 | 防止什么 | 代码做什么 |
|---|---|---|---|
| `highlight` | 查询已高亮并缩放，不要再 `zoomTo` 同一批要素 | 多一轮、多一次地图移动 | 不拒绝 |
| `filter` | 过滤器改变地图且一直生效；只在用户要在地图上看子集时设置；问被过滤掉的要素用 `ignoreFilter` | 为了数一下就悄悄改了地图；清掉用户的过滤器 | 回复说明「在过滤器内运行」或「忽略了过滤器」 |
| `spatial` | 按位置关联要素用 `spatial`；按区计数按图层里的区域字段分组 | 用名字猜位置；自己逐区计数 | 参数与拒绝在工具里 |
| `findPlace` | 图层里没有的地名用 `findPlace`，不能凭记忆；结果是点 | 编造坐标；把点当成面 | `spatial.place` 只接受找到的 `p1`… |
| `base` | 「这些」「其中」用句柄做 `base`；不要重打之前的 where | 重打的条件出错、漂移，或无法表达「这 5 个」 | 句柄由 Host 解析；重打的 where 也会被识别为保留条件 |
| `keepNone` | 不引用前文的新问题不继承之前的条件；不清楚就问 | 「一共多少逮捕」被悄悄加上 `Year = 2015` | `keptFrom` 算出保留了哪些条件，告诉模型，并由 Host 画在回答下方 |

`base` 让有意的继承变得精确，`keepNone` 让无意的继承变得可见。
