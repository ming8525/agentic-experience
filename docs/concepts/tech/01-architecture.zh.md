# 架构

Host（我们的代码）持有数据、状态和规则；模型只决定调哪个工具、写什么 UI 和文字。必须成立的规则写在代码里，提示词只写偏好。

## 包与边界

| 包 | 职责 |
|---|---|
| `map` | 地图能力：`port.ts` 地图接口；`session.ts` 工具、点击动作、结果库、每轮的地图状态，由 `session/` 的各模块组成；`conditions.ts` 把 where 写成人话；`arcgis/` 是唯一使用 SDK 的地方 |
| `a2ui` | 官方 A2UI v1.0 的唯一入口：catalog、`send_ui`（Express 编译与检查）、surface、图表、Table、Filter |
| `app-agent` | app agent（`app-agent.ts`）和建在同一份代码上的 surface agent（`surface-agent.ts`）、提示词、共享 harness `surface-turn.ts`、surface kernel `surface-kernel.ts`、检查；试 surface 输入的 `surface-trial.ts`，读 surfaces 让用户做什么的 `surface-interactions.ts`；没有页面 |
| `runtime` | 运行中的 app：`chat-runner`、`surface-panels`、`saved-surfaces`、`design-view`、工作区 |
| `builder` | builder 页面与 builder agent（`writeApp`、`draftSurface` 等工具） |
| `definition` | app definition 的类型、校验（`parseDefinition`、`checkLayout`）、存储，导出成文件（`appFile`） |
| `chat` | transcript 与 `ChatView`，app 和 builder 共用 |
| `core` | 模型传输、tool loop（`createTurnAgent`）、用量统计 |
| `web` | 登录（PKCE，凭证只在 `sessionStorage`）、导航、web map 搜索 |

依赖方向（`tests/boundaries.test.ts`）：

```
builder ─→ runtime ─→ app-agent ─→ definition ─→ map, web ─→ core
builder ─→ app-agent（生成 saved surfaces）；app-agent ─→ a2ui, chat
```

- 只有 `map/src/arcgis/` 引用 `@arcgis/core`；只有 `a2ui` 引用 `@a2ui/*`。
- runtime 从不引用 builder；builder 只从 runtime 取 app 的页面。
- 只有 `surface-kernel.ts` 重新执行保存的查询、读取结果是怎么问的、重新编号查询、生成 `SavedSurface`。

## Host 与模型的分工

| 模型决定 | Host 决定 |
|---|---|
| 调哪个地图工具、用什么参数 | 结果的 id（`r1`…）、列、data model 的内容 |
| Express UI：组件树、标题、标签、一句解读 | 检查并拒绝不合格的 surface，说明原因让模型修复 |
| 放进聊天还是面板（`place`）、key、title | 句柄解析成的条件；点击动作直接执行 |
| 用句子回答 | 布局；打开 saved surface；选中标记与 Filter 状态；回答下「数了什么」（Counted）和面板下「保留了什么」；地图上方的过滤器说明 |
| | 拒绝图层里没有的字符串值；试 surface 的输入；读出 app 让用户做什么 |

## 核心原则（`AGENTS.md`）

1. **模型能跳过的规则不算规则。** 必须成立的事用拒绝、`send_ui` 检查或校验强制。
2. **通用，不针对某张地图。** `packages/map` 和模型读到的文字都不写具体图层、字段或值（`tests/no-map-names.test.ts`）。
3. **用服务自己的查询语言。** 统计、`EXTRACT`、空间关系交给服务算。
4. **app 只存「怎么做」。** 查询和 Express，不存显示过的数据；图层、字段、值运行时读取。
