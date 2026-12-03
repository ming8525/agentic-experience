# Builder

作者选一张地图，和 builder 对话，把 app 写出来：先读数据、定计划，再按计划生成 app，之后一部分一部分地改。每轮的修改可以撤销，Save 是唯一的确认。

## 流程

1. **选地图**：从作者的地图卡片里选一张。不调用模型。
2. **读数据，出主意**：builder 先读地图的数据；可以给出几个 app 方向让作者选（idea 卡片），或提问（question 卡片）。
3. **计划**：builder 提出计划（plan 卡片）：app 的用途、starters、要做的 surfaces，每个 surface 写明它依据的字段，字段的实际取值由 app 从数据里读出画在下面，不由模型写。
4. **编辑计划**：作者直接在卡片上去掉或加回 surface、改写 starters，不需要模型；下一轮 builder 会被告知改了什么。
5. **Build this**：作者点这个按钮，builder 才按这份计划写出整个 app。一个计划里没做成的 surface，会让相关的 intent 和 starters 先搁置，app 告诉作者原因。
6. **生成 surfaces**：每个 surface 由 app 自己的助手单独生成，并行进行；build 卡片每个 surface 一行，显示进度和结果。
7. **之后的修改**：改 intent、改某个 surface、重新排布。每轮的所有修改是一个 change，有不需要模型的 Undo。
8. **Save**：保存 app。

## Design 与 Live

| | Design | Live |
|---|---|---|
| 是什么 | app 保存后打开时的样子 | 从头运行一次 app，可以对话 |
| 作者能做 | 手动排布 surfaces，排布会被保存 | 像用户一样试用 |
| 是否进入草稿 | 是 | 否；除非作者明确引用某个回答 |

## Surface 的质量提示

surface 生成后会检查它的数据：查不到东西、所有行只有一个值、大部分为空。这只是**建议**，不是拒绝（今天数据少不代表以后也少）。仍有问题的 surface 在 build 卡片上标出，作者可以 **Try again** 或 **Remove**。

## 限制

- app 打开时最多显示 `MAX_OPEN_SURFACES` 个 surface，其余按需打开。
- surface 不能包含只在今天成立的东西：查询没问的数字、固定日期、按 id 指定的要素、对话中找到的地点。
