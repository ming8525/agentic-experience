# Widget 与 source kernel

widget 是「怎么做」的记录：一组查询加一段 Express，再加名字和用途。它每次打开都由 Host 无模型地重做，只有在 builder 里生成时才用到模型。

## 组成（`definition/app-definition.ts`）

```ts
Widget = {
  key, title, purpose,                           // purpose：让模型和用户判断何时打开
  queries: { id: "r1", args: { /* queryFeatures 参数 */ } }[],
  ui: Express,
  follows?: ("filter" | "view")[],              // 何时重新查询
  icon?: WidgetIcon,                             // 来自 WIDGET_ICONS
}
```

## source kernel（`app-agent/src/source.ts`）

唯一能重新执行保存的查询、读取结果是怎么问的、重新编号查询、生成 `Widget` 的地方。

| 函数 | 作用 |
|---|---|
| `openSource` | 打开一个 source：按顺序重跑查询（`session.replay`），把查询编号映射到这次的结果，Express 通过 `send_ui` 的检查 |
| `captureWidget` | 从一次 `send_ui` 得到 `Widget`；拒绝只在今天成立的东西（`frozenProblems`） |
| `capturePanel` | 从一个打开的面板得到它的 source（查询 + Express），供 `change` 使用 |
| `deriveSource` | 按 `change` 推出新 source：被点名的查询按模型的调用重问，其余保留或由 kernel 重问 |
| `measureSource` / `measureOpened` | 度量结果：空、单值、大部分为空 |

`frozenProblems` 拒绝：文字里出现查询没问的数字、固定日期、按 id 指定的要素或行、对话中找到的地点。

## 打开 widget

- app 打开时按布局打开；对话中 answer agent 用 `send_ui {widget: key}` 打开；builder 的 Design view 也这样打开。都不调用模型。
- 打不开的 widget 被略过，用户和下一轮会被告知。
- widget 的查询不是任何人的问题：它自己的条件不算「保留自之前的问题」；按句柄引用它时说成「app 显示的」。

## widget agent（`app-agent/src/widget-agent.ts`）

- 由 builder 的 `draftWidget` 调用，每个 widget 一次；`revise` 时改写已有的 widget，保留 key。
- 自己的 still session（`createMapSession(…, { still: true })`），用完释放；只拿到 app definition、指令、schema 和地图状态。
- 一次 `send_ui` 带上 `queries[]`、`ui` 和 `widget {key, title, purpose, follows, icon}`；`accept` = `openSource` → `captureWidget` → 度量。
- 度量有标记时给一次建议（`advise`）：模型可以改了再发，也可以用一句话保留原样。仍有标记的 widget 让 builder 多一轮，之后交给作者（Try again / Remove）。
