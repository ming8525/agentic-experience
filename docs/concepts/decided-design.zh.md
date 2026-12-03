# 已决定的设计（尚未实现）

**这一页是设计决定，不是当前代码。** 其中统一的 Surface 和命名已于 2026-12-03 实现（只改结构和命名，行为不变）；「widget」一词在产品里也不再保留，改称 surface（保存下来的叫 saved surface）。 当前代码见技术各页；两者的差距见[待评估问题](open-issues.zh.md)。决定于 2026-12-01/02 的设计评审。

## 产品层面的决定

| 决定 | 内容 |
|---|---|
| 聊天是日志 | 聊天里的 surface 是静态切片，从不重新计算，也不显示实时状态。可以有按钮或 Filter，但点击是单向的：聊天 → 地图 / 工作区，状态变化作为一条 note 写进日志 |
| 工作区是状态 | 每个面板都随地图更新 |
| 不互相转移 | 取消把聊天回答 pin 到工作区；关闭或被替换的面板不回到聊天；「提升」等出现具体需求再做 |
| 关闭的面板可再打开 | 用户关闭的面板留在会话里（保存配方，不保存数据），可由模型按 key 或无模型的 `@key` 重新打开，按当时的地图重新计算。被模型替换的面板不保留。前提是先有手动移除面板的方式 |
| `ask` 携带句柄 | 旧回答里的「定位它们」指向那个回答的结果，而不是当前焦点 |
| widget = 保存下来的面板 | 「widget」仍是产品用语；技术上它是通过持久化关卡的 live surface |
| 窄屏 | 窄屏也有工作区（聊天可收起），之后单独处理 |

## 技术层面的决定

### 统一的 Surface

聊天回答、工作区面板、保存的 widget 是同一种东西：一份配方，区别只在 `mode`。

```ts
Surface = {
  data: [{ id: "r1", query: { /* 图层查询参数 */ } }],   // 每项用键表明数据种类，以后新增是并列的键
  ui: Express,
  watch?: ("layerFilter" | "view")[],                    // 取代 follows 和 place.refreshOn
  mode: "slice" | "live",
}
// 绘制出来：{ surfaceId, messages, results }，data model 即 /results/<id> 处的结果
```

| mode | 绘制位置 | 规则 | 何时重新计算 |
|---|---|---|---|
| `slice` | 聊天 | ① 数据只来自查询；文字自由 | 从不 |
| `live` | 工作区 | ① + 可由查询复现 + ② 文字不冻结数据 + `key`、`title` | `watch` 触发、模型修改、重新打开 |

两条规则：① 数据只来自查询（所有 surface，模型从不写 data model）；② 文字不冻结数据（仅 live：数据重算后，文字不能与新数据矛盾）。

### 持久化是模型输出之外的关卡

保存进 app、跨会话重开，是对 live surface 的额外检查：自包含（依赖的查询一并带上，重新编号 `r1…rn`）、`purpose`、`icon`、与地图图层和组件目录一致。不通过就拒绝，或交给 widget agent 改写。

### 冻结检查按原因分两组

| 原因 | 检查项 | 何时检查 |
|---|---|---|
| 重新计算：数据换了，这些还是旧的 | 文字里出现查询没问的数字；按钮里写死句柄或要素 id 而不是绑定 `$ref`；按行位置绑定配字面标签 | live 的 `send_ui`，以及保留 Express 的 `change` |
| 持久化：换个对话、换一天 | 找到的地点；固定日期；`base`/`spatial.ref` 用某一行的句柄；`base` 用只保留部分行的要素结果 | 持久化关卡 |

同一会话内结果不变，所以第二组只在持久化时检查。

### 句柄

- 语法：`r1`、`r1/rows/<n>`，行号从 0 开始，与路径一致；句柄就是路径去掉 `/results/` 的尾部。
- 每一行都有 `ref` 列存着自己的句柄，要素行也一样；按钮和 `base` 一律用 `{ref: $ref}`。
- 路径里的 `r1` 是 surface 的槽名；刷新后槽里装的可能是 `r9`，行里的 `ref` 是 `r9/rows/<n>`。
- Host 把句柄解析成一个条件 `{ where, spatial? }`：要素结果保留全部行时是查询条件，否则 `<oid> IN (…)`；统计行是存下的行条件；整个统计结果是各行条件 OR（地点不同则拒绝）。

### 列映射

每个声明的列（`outFields` 和 `groupBy` 的字段、统计量、计算列）一条规则：先原名，再忽略大小写，再按顺序匹配 `EXPR_n`；仍找不到就拒绝这次查询，而不是画成空白。

### Agent

app 只有一个 agent，两种 run，共用 harness：

```
answer run  — 对话上下文，live session → 一个 surface（slice 或 live）
author run  — definition + 指令，still session → live surface + key/title/purpose/icon，过持久化关卡
              （由 builder 的 draftWidget 调用；以后运行时「存成 widget」被关卡拒绝时也调用）
```

即今天的 widget agent 不再是独立概念，而是 app agent 的 author run。

### 命名

| 现在 | 决定 |
|---|---|
| `queries` | `data`，每项 `{ id, query }` |
| `follows`、`place.refreshOn` | `watch` |
| `"filter"` | `"layerFilter"` |
| `Answer`、`WorkspacePanel`、`Widget`、`Source`、`HeldSource`、`OpenedSurface` | 统一到 Surface |
