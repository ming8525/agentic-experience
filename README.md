# Agentic Workspace

探索由 Agent 驱动的任务工作空间：围绕用户目标、数据与已有能力，在同一个环境中理解任务、补齐上下文、执行操作，并动态组织交互界面。

构建规则与使用规则分为两个页面，但仍是同一个内存工作区。使用者可以直接操作当前定义，不必先构建或发布应用。

## 核心概念

| 概念 | 职责 |
| --- | --- |
| 任务上下文 | 当前目标、用户需求、业务规则与约束，通过交互逐步明确 |
| 可用能力 | 平台实际提供的业务工具与 UI 组件，按需选择和组合 |
| 业务状态 | 权威数据、操作进度与已确认结果，由 Host 维护 |
| 交互视图 | 当前任务需要的列表、表单、摘要等界面，可随交互调整 |

基本交互循环：

```text
提出任务 → 理解上下文 → 呈现有用的视图
                ↑              ↓
          更新任务与视图 ← 用户操作与业务执行
```

任务澄清和配置是这个循环的一部分，不是强制的前置应用构建阶段。可重复使用的工作方式将来可以保存为工作空间或模板；独立应用发布不是当前前提。

## 项目边界

本项目是独立实验仓库，不是 `agentic-ui-experience` monorepo 的一个应用 workspace。

- UI 层通过 `@agentic-ui-experience/ui-core`、`ui-runtime`、`ui-react` 的公开 API 接入。
- 使用发布包或打包制品，不通过源码路径别名、深层内部导入或跨仓库源文件引用连接旧项目。
- 不依赖旧仓库的 `apps/*` 实现、场景注册、聊天状态或认证流程。
- 模型访问层由本仓库维护。可以按需复制 `openai-agent` 的通用部分，但需检查许可证、记录来源并清理原 workspace 耦合；当前尚未复制。
- UI packages 负责 UI 契约、状态处理与渲染，不替代本项目的业务数据、权限与工具执行逻辑。
- 不因为一个任务而重新定义 UI 协议或生成可执行组件代码。

当前消费 npm registry 发布的三个 ui-* 包，版本均固定为 `0.0.1-beta.8`，不再使用旧 `vendor/` tgz。这个仓库只做 demo 与分阶段验证，不维护制品来源或漏洞修复评估文档。

## 运行原则

- 多场景支持建立在明确的组件与业务能力边界上，不等于可以执行任意操作。
- 复用已有数据契约；只有业务需要时才引入新的字段或规则，不为每次回答生成完整应用 schema。
- 界面变化、业务规则变化与数据写入是不同的行为，分别应用适当的验证与确认。
- Host 是业务状态与操作结果的权威来源。生成按钮或收到 UI Action，不代表业务已经执行成功。
- 数据缺失、能力不足与执行失败必须明确呈现，不能用模拟反馈伪装真实结果。
- 凭据不得进入前端构建产物、生成配置或版本控制。

## 当前状态

### 第二阶段当前切片：构建 Schema / 使用 Schema

定义生成、记录对话、Schema 面板，以及 Portal 登录与内置模型连接均已获用户报告的本地验证成功。这次把已有的两种交互分成两个路由，而不是新增一套 Agent 或保存逻辑。根 demo 继续使用真实 `deepagents/browser` 与 ArcGIS Responses 适配器，不按场景名选择模板。

| 页面 | 入口 | 操作 |
| --- | --- | --- |
| 构建 Schema | `/builder` | 需求对话、候选审阅与确认启用、当前/候选 Schema、手工示例和 JSON 编辑器 |
| 使用 Schema | `/app` | 按当前规则对话准备记录、确认填入原表单、手工编辑、原保存按钮与 Host 记录/回执 |

根路径 `/` 与未知应用路径会替换到 `/builder`。使用页可直接操作默认示例，不必先生成定义；启用新定义后仍留在构建页，点击“使用 Schema”进入使用页。

**页内切换使用顶部导航。** 两页共用当前标签页的授权、定义、对话和业务状态，往返不清空未发送文本、待确认候选、JSON 编辑内容、Schema 展开状态、手工草稿或记录。在途生成可以在另一页完成，但不会自动启用定义、填表或保存。只有原有连接变化、定义替换、手工编辑等操作才按各自规则使候选失效。

**刷新和新标签页不同于页内导航：**它们创建全新的内存工作区，恢复默认示例且未登录，不恢复自定义定义、候选或记录。路由地址不是已发布定义的分享链接；本轮没有增加存储、发布或跨标签同步。

各个结果分别确认：

| 结果 | 判据 | 不代表什么 |
| --- | --- | --- |
| 定义候选有效 | 本地完整校验通过，显示字段、规则、组件与只读 JSON | 尚未启用，也没有写入记录 |
| 定义已启用 | 用户点击“确认并启用”，再确认清空旧记录和草稿 | 没有自动保存业务数据 |
| 记录候选有效 | 字段值满足当前规则，完整映射为原表单可提交的数据 | 尚未填表；模型文字不是用户确认 |
| 已填入表单 | 用户点击“确认填入表单”，原子替换整个未提交草稿 | **尚未保存**；不合并手工草稿、不改变记录或提交 nonce |
| 记录已保存 | 用户点击原保存按钮，Host 校验、实际追加记录并返回回执 | 模型的成功描述不能替代此结果 |

**怎样理解动态 Schema：**

```text
需求对话 → 生成/修改完整定义 → 本地校验 → 待确认候选
                                          ↓ 确认启用
                               当前定义 → 表单与校验规则
                                          ↓
记录对话 → 候选字段值 → 确认填入原表单 → 原保存按钮 → Host 记录/回执
```

- **数据规则 `dataSchema` 会变**：例如增加交接备注、调整必填项或保存条件枚举，但只能使用当前支持的字段类型与约束。`required` 要求属性存在，非空需 `minLength`。
- **组件子集 `componentRefs` 和 UI 声明 `uiMessages` 会变**：模型选择已有组件，声明实例、布局和数据绑定。底层 TextField、ChoicePicker 等**组件类型 Schema 不会生成或修改**，也不生成可执行组件代码。
- 需求对话延续最近完整校验的生成定义作参考；手工载入的当前定义不会自动成为模型输入，“开始新需求”会清参考。初始夹具只是示例，不是模型按场景名选择的固定模板。
- **记录对话、填表与保存不改 Schema**。候选通过校验也不等于生效；必须确认启用，才会更换当前规则与表单。

构建页需求对话下方的 **“Schema 实时查看”** 面板可展开/收起。左栏显示当前已启用定义，右栏显示尚未启用的候选；都可查看数据规则 JSON、组件子集及折叠的 UI 组件结构。生成新候选时左栏保持不变，确认启用后才切换；停止、失败或重置会撤下失效候选。

这里的“实时”是跟随本地有效状态更新，不是展示未校验的生成片段；展开/收起不调用模型。面板只读，不包含初始化草稿或实时业务值。底部编辑器中的 JSON 只有校验并确认载入后才生效，不能把未载入编辑当作当前 Schema。

**运行根 demo**（Node `^20.19.0 || >=22.12.0`）：

```sh
npm ci
npm run dev
# http://127.0.0.1:5174/builder — 构建 Schema
# http://127.0.0.1:5174/app     — 使用 Schema

npm test
npm run typecheck
npm run build
npm run preview
# 生产构建： http://127.0.0.1:4174/builder 或 /app
```

只监听 `127.0.0.1`，端口占用时报错，不自动换端口；Ctrl+C 关闭。不需要 `.env`。页面加载、路由切换、切换模型、查看 Schema、手工定义、确认填表和保存记录都不调用模型；只有主动“发送需求”或“发送记录描述”才加载并调用对应 Agent。登录仅在点击登录按钮时发起。

Vite 开发与 preview 服务提供这两个路由的直接访问与刷新入口。若以后放到其他静态宿主，需要将应用页面路径回退到 `index.html`，但优先正常提供静态资源和独立的 `/oauth-callback.html`；不能把 OAuth callback 替换成主应用。

**模型连接：**

1. 在共享的“模型连接”选择 **GPT-6 Astra**（默认）或 **GPT-6 Sol**，不再填写 baseURL、model ID 或 token。
2. 确认 **Portal URL**，默认 `https://devext.arcgis.com`。可输入 HTTPS Portal 根地址或其 `/sharing/rest` 地址；修改 Portal 不会自动改变模型服务地址，也不保证该 Portal 支持当前公开 client ID 或模型权限。
3. 点击 **“登录 ArcGIS”**，在弹窗完成应用授权。主页面不跳转，当前草稿与记录保留。已有 ArcGIS Online 网页登录不等于此 devext 应用已获授权；不要把密码、验证码或 token 发到聊天。
4. 登录有效后才可发送两种对话。切换模型会清除两种对话和候选，但保留同一 Portal 的有效授权、当前定义、手工草稿和记录。修改 Portal、断开或凭据到期会清除本应用授权与对话候选；刷新也不会恢复登录。

**真实环境前提：**公开 OAuth client ID 为 `HpuiPucqx1hl0T0P`，需在目标 Portal 已注册实际使用的 callback：开发为 `http://127.0.0.1:5174/oauth-callback.html`，preview 为 `http://127.0.0.1:4174/oauth-callback.html`。本仓库不会自动创建或修改注册。Portal 还需支持 PKCE S256 与浏览器 token exchange/CORS；注册缺失、弹窗被拦截或服务不兼容时明确失败，不退回手填 token、代理或持久化登录。

内置 profiles 集中在 `src/connection-config.ts`：`gpt-6-astra` / `gpt-6-sol`，直连地址分别为 `https://aimodelsdev.arcgis.com/gpt-6-astra/openai/v1` / `https://aimodelsdev.arcgis.com/gpt-6-sol/openai/v1`。**用户已报告当前连接改造验证成功；开发会话未独立复验真实服务，也不据此断言两个模型、其他 Portal 或 Origin 都已通过。**参考应用的 `localhost:4141` 服务没有移植进来。更换环境后仍需核实实际部署、权限和 OAuth 注册，不能用真实 token 试探猜测地址。

**连接有效后的业务验收：**

1. 在 **“构建 Schema”** 页使用已确认的样品交接定义。如果刷新后已丢失，可载入之前保存的定义 JSON，或在“需求对话”重新描述：“记录样品交接，样品编号和接收人必填且非空，保存条件从常温、冷藏、冷冻中选择，交接备注可空。”展开 Schema 面板审阅，再确认启用。**启用会清空旧记录与草稿，不做迁移。**
2. 点击顶部 **“使用 Schema”** 导航，检查当前定义已生效，再在“对话填写记录”发送：“样品 S-042，接收人林工，交接备注为空。”回答缺失字段的追问，例如“保存条件是冷藏”；检查候选逐字段值及只读 JSON。候选出现时，原表单和已保存记录必须不变。
3. 在同一业务对话中发送“把冷藏改成常温”，审阅更新后的完整候选。点击“确认填入表单”：原控件显示这些值、记录数不变，提示**尚未保存**。
4. 核对或修改原表单，再点击其中的原保存按钮。此时记录数才增加，Host 读回实际字符串值并显示真实回执；业务对话和旧候选资格清除。
5. 再生成一个候选，手工改原表单一个值，检查候选失效；改回原值也不能复活。也可试停止后立即重发、切换模型或断开连接。后两项清除两种候选，但不清手工草稿或已保存记录。点击“开始新记录”只清业务对话/候选，不清表单或记录。

**发送范围与连接：**

- 定义对话发送需求、已完成的定义对话和最近校验定义。
- 业务对话只发送当前数据规则、字段标签与实际控件类型、选项 label/value、组件子集、定义 id/version，以及业务文本/已完成业务对话/最近完整校验的候选值。参考候选只是已校验数据，不携带用户批准；标签和选项本身也会发送，请勿放入不应上传的内容。
- 两种上下文和工具权限分离；不自动上传当前手工表单、初始草稿、静态 Text、已保存记录、回执、Host/runtime 或本地身份/提交控制信息。
- access token 仅存在私有运行时内存与单轮调用闭包，不进入聊天、源码、env、日志或浏览器持久化存储；不保存 refresh token，也不自动续期。断开连接不等于退出整个 Portal SSO。停止丢弃未完成轮次，不能保证远端未执行或未计费。

模型请求固定为 `POST {baseURL}/responses`、`x-Esri-Authorization: Bearer <token>`，使用原生 fetch、`stream:false`、`store:false`、`parallel_tool_calls:false` 和 encrypted reasoning replay；不使用 Chat Completions、代理或自动 HTTP 重试。服务需允许根页面实际 Origin（开发 `http://127.0.0.1:5174`，preview `http://127.0.0.1:4174`）、POST/OPTIONS、Content-Type 和 x-Esri-Authorization。无效凭据与权限不足分开处理：401/498/499 等明确凭据拒绝要求重新登录，403 不自动注销。当前 Portal/模型连接已获用户报告的本地验证成功；本轮路由开发只做合成 HTTP 回归，未调用真实模型。

**保留的手工入口：**设备检查（ChoicePicker）、访谈记录（Divider）共用原 Host、子集 Catalog 和公开 renderer；也可编辑 JSON 后校验载入。无需配置模型即可手工保存。无效定义或取消切换保留当前实例；任何手工载入尝试（包括非法 JSON）都会结束两种生成并撤销候选资格。

最小契约与边界：

- 定义仍为 `id / version / dataSchema / componentRefs / uiMessages`，手工示例见 [`fixtures/scenarios.ts`](fixtures/scenarios.ts)。数据仅限 1–12 个扁平 string 字段、字符串 enum、minLength、required、additionalProperties:false；不生成可执行代码。
- 可选组件为 Column、Row、Text、TextField、ChoicePicker、Button、Divider；每个实例建立真正子集与 strict runtime，UI functions 为空，最多 48 个组件。生成的静态 Text 限显式 h1–h5/caption 纯文本变体；对话与记录候选作为普通文本展示，不执行 HTML/Markdown。没有修改包的富文本策略。
- `/draft` 是未提交草稿，`/view` 是 Host 投影；输入不能绑定 `/view`。这是消费者校验，不是包提供的路径 ACL。唯一业务操作仍是 `record.create`，沿原 renderer → onAction → Host 保存，不新增第二条提交路径；保留幂等、真实回执和投影失败后的单独重建。
- 业务候选只接收 `propose_record_draft({ values: { ... } })`。每个文本控件都要有显式字符串，即使属性可选；不自动补空、trim、转换类型或合并手工数据。可选单选的省略与显式空字符串选项不同。完整校验前不保留部分候选；值最多 8,000 code units、record 最多 32 KiB。
- 填入前再次核对当前实例、提交 nonce、草稿 revision/baseline。真实手工编辑（包括改后改回）、保存、重建视图、切换定义或销毁使旧轮次/候选失效；取消之外也有迟到结果检查。事务明确拒绝时可保留仍有效的候选，已采用后的异常不能冒充回滚或重复填入。
- Agent 只能提案，不能确认、填表或写记录。真实 SDK graph 的模型绑定和工具派发分别只允许 `propose_definition` 或 `propose_record_draft`；默认文件/task/execute/todo 能力不可用。关闭 offload，固定版本按名称替换 SummarizationMiddleware；SDK 升级需重跑隔离测试，不能把 `tools:[]` 当作禁用所有默认能力。
- 每轮独立 graph/AbortController 和 SDK 内存 backend，不配置持久化。每种对话最多 6 轮、24 KiB 文本历史，每轮最多 4 次模型调用、3 次提案和 1 个成功候选。取消、失败、越权、超限或不完整结束都不发布候选；不自动截断/摘要，原始 Responses replay 不跨用户轮次保留。
- 当前 token 出现在请求内容或响应文本、元数据、解析后的工具参数中时拒绝整轮，不脱敏后继续接受候选。首尾空白 token 在发送前拒绝；不声称能检测任意编码或碎片化秘密。

**2026-10-19 双路由实际验证：**

以下自动化结果已在本轮开发会话实际执行；真实服务的用户验收记录单独列出，不以合成 HTTP 代替真实模型复验。

| 检查 | 结果 |
| --- | --- |
| 根 `npm test` | **555/555 通过**；新增 15 个路由测试，保留 Portal 规范化、PKCE 生命周期、连接失效与确认期间过期回归 |
| 根 typecheck / build | **通过**；包含独立 OAuth callback 构建入口，保留既有构建警告 |
| 公开 runtime 浏览器门槛 | **6 组通过**；真实控件 ABA、原子填入、事务替换后订阅、拒绝保留、原保存与失效 |
| 手工生产浏览器回归 | **14 组通过**；跨页审阅 Schema、编辑表单与保存，无模型/业务 fetch、外部请求或 console error/warning |
| 定义对话生产浏览器 + HTTP fixtures | **19 组通过，36 次拦截的模型请求**；原生确认弹窗保持到授权过期，接受和取消两条路径均撤销候选、保留业务状态；未登录仍可手工载入 |
| 业务对话生产浏览器 + HTTP fixtures | **11 组通过，42 次拦截的模型请求**；真实 fetch → 适配器 → SDK → 候选 → 显式填表 → 原保存 → Host 读回，跨页查看 Schema 不撤销有效候选 |
| Portal / 模型连接专项浏览器回归 | **8 组通过，31 次拦截的模型请求**；12 次合成授权尝试、8 次 token exchange、9 次真实本地 callback 导航；覆盖模型切换、取消、超时、到期、迟到授权/401、最新 record controller、403 不注销、窄屏键盘与刷新失效 |
| 双路由专项浏览器回归 | **8 组通过，36 次拦截的模型请求**；深链与路径归一、History 前进/后退、真实 DOM 分离、输入/展开/授权/候选/草稿/回执保留、离页完成、取消重试与旧实例隔离、renderer 重挂后填表和单次保存、跨页 OAuth、刷新及原生新标签行为 |
| 开发服务路由入口 | **两条路由直达与刷新通过**；生产 preview 的深链与刷新同时由路由专项覆盖 |
| Schema 实时查看面板 | **已纳入手工、定义、记录及路由回归**：完整候选与当前定义分离、确认后切换、失效候选撤下、记录操作不改 Schema、键盘折叠与跨页展开状态保持、刷新不持久化；不展示初始/实时业务值 |
| 上一切片根页面真实 ArcGIS / 实际 LLM | **用户报告本地验收通过**；开发会话未独立复验真实服务 |
| 真实业务对话与 Schema 面板 | **用户已报告本地验收通过** |
| Portal 登录与内置模型连接 | **用户已报告本地验证成功**；开发会话未独立复验真实服务，不扩展到所有模型、Portal 或 Origin |

本轮六套浏览器检查合计 **66 组通过**。业务浏览器检查使用陌生定义和非固定 surface/submitter，覆盖澄清、未填入候选继续修改、非法提案修正、精确 replay/call_id、手工并发编辑/保存、取消立即重试、连接/手工切换隔离、私有草稿与记录不上传，以及纯文本资源边界。路由回归通过真实导航卸载/重挂页面；生成中的输入保持只读，后台完成只产生候选，停止或换实例后的旧完成不能清空新文本。已查看两页桌面和 390px 截图，检查键盘、标题焦点与 reduced-motion。没有 pageerror 或非预期外部请求；定义与业务两套 HTTP 脚本的 401 负例**各产生 1 条预期 HTTP console error**，连接专项的 401/403 负例**共产生 2 条预期 HTTP console error**，不计作意外错误。

浏览器脚本**不包含在 `npm test` 中**：

- 启动生产 preview 后，用 Playwright MCP `browser_run_code_unsafe({ filename: "tests/routes-browser-check.mjs" })` 运行双路由专项；继续运行 [`tests/browser-check.mjs`](tests/browser-check.mjs)、[`tests/stage2-browser-check.mjs`](tests/stage2-browser-check.mjs)、[`tests/record-browser-check.mjs`](tests/record-browser-check.mjs) 和 [`tests/connection-browser-check.mjs`](tests/connection-browser-check.mjs)。`filename` 也可使用脚本绝对路径；截图在 `.playwright-mcp/`。
- 公开 runtime 门槛运行 [`tests/runtime-browser-check.mjs`](tests/runtime-browser-check.mjs)，需要开发服务 `127.0.0.1:5174`；`tests/runtime-gate.html` 是独立测试入口，不被生产 App 导入。
- 模型、连接与路由脚本使用独立浏览器 context、合成 OAuth code/token、真实本地回调 HTML，以及被精确拦截的 authorize、token exchange 和 Responses；不复用用户 SSO、不读取 storageState，不包含真实模型请求或生产 mock 模式。尚未配置浏览器 CI。

仍保留的提示：主应用与共享 Agent graph chunk 超过 500 kB，SDK 的 node:crypto、node:fs/promises、node:path、util 被外部化；只有 process.platform 常量替换和裸 path alias，没有扩大 Node shim。安装 SDK 时 audit 报 3 low、1 moderate、**4 high**；本轮未重新 audit 或强制修补，也不把未开放相应工具当作漏洞已修复。

**这不是完整第二阶段。** 已实现受当前定义约束的业务候选和用户确认填表；尚未开放 Agent 自主修改当前 UI/Schema、直接写记录或调用业务工具，也未实现新复合 Component Schema、业务后端、持久化、更新/删除或迁移。独立 SDK spike 保持原样，本次未重跑。

### 已完成的独立 SDK spike

`spikes/deepagents-browser/` 是 Vite + 原生 TypeScript 的独立 SDK 验证，支持 **mock** 和 **ArcGIS Responses API** 两种模式。模型访问代码已实现；2026-10-13 用户在本地使用当前 ArcGIS 服务配置与 **`gpt-6-astra`** 实测通过完整工具回合。该结果仅适用于本次配置，不代表其他服务、模型或 Origin 均兼容。

这不是完整任务工作空间或 MVP。没有业务后端、模型代理、OAuth 登录、业务实现或 ui-* 集成；当前 Host 只是浏览器内受控的工具执行与结果校验层。

### 安装与运行

在仓库根目录执行（验证环境：Node 22.23.2、npm 10.9.8；Vite 要求 Node `^20.19.0 || >=22.12.0`）：

```sh
npm --prefix spikes/deepagents-browser ci
npm --prefix spikes/deepagents-browser run dev
# http://127.0.0.1:5173/，仅监听本机；Ctrl+C 关闭

npm --prefix spikes/deepagents-browser test
npm --prefix spikes/deepagents-browser run typecheck
npm --prefix spikes/deepagents-browser run build
npm --prefix spikes/deepagents-browser run preview
# http://127.0.0.1:4173/，实际构建产物；Ctrl+C 关闭
```

端口使用 `--strictPort`，占用时会报错而不自动换端口。不需要 `.env`，不要把凭据放入 `VITE_*` 构建变量。

### 页面使用

- **Mock（默认）**：不需要配置，不发送模型网络请求。点击运行后，确定性模型请求真实文件工具写入、读回，最后返回文本；保留模拟模型错误的开关。
- **ArcGIS · Responses API**：在本地页面填写模型 API **baseURL**、org 中实际的 **model ID** 和**短期 ArcGIS token**，然后点击运行。baseURL 不是 Portal/OAuth 地址，也不包含 `/responses`；token 填原始值，不添加 `Bearer ` 前缀。没有猜测的默认服务地址或模型 ID。
- 页面加载只导入 SDK；每次点击才创建独立模型、agent、文件状态与 AbortController。运行期间配置锁定；取消后可立即重试，旧回合不能覆盖结果或解锁新回合。取消不能保证服务端尚未执行或未计费。
- 任意配置变更清除旧结果；baseURL 变更清除 token，切回 mock 也清除 token。每轮使用配置与 token 的内存快照，不支持中途换 token、自动续期或断点继续。

只填写自己信任且有权使用的模型服务地址：token 会发送到所填地址，URL 校验不是可信域名白名单。正常服务仅允许 HTTPS；loopback HTTP 仅供本地测试。拒绝 URL 用户名/密码、query、fragment 和误填的完整推理 endpoint。

凭据不进入模型消息、工具 schema、可序列化模型配置、日志、env bundle 或 localStorage/sessionStorage。密码框仅遮蔽显示，不是对本机用户或浏览器扩展的保密边界。页面不展示原始错误正文、graph 状态或内部推理数据，并脱敏成功响应中完全匹配当前 token 的回显。不要把真实 token 发到聊天或提交到仓库。

### 固定 Responses 契约

[`arcgis-responses-model.ts`](spikes/deepagents-browser/src/arcgis-responses-model.ts) 使用公开 `BaseChatModel` 和浏览器原生 `fetch`；[`responses-protocol.ts`](spikes/deepagents-browser/src/responses-protocol.ts) 处理 JSON 协议。没有另一套 Agent Runner，也没有供应商 SDK。

```text
POST {baseURL}/responses
Content-Type: application/json
x-Esri-Authorization: Bearer <运行时短期 token>
```

- 固定 `stream: false`、`store: false`、`parallel_tool_calls: false`、`include: ["reasoning.encrypted_content"]`。不使用 `previous_response_id`、conversation、item_reference 或 Chat Completions 回退。
- 请求使用 `input` 和扁平的 Responses 函数工具定义，显式 `strict: false`。通过公开 schema **输入**转换保留 `read_file` 可选的 offset/limit；不可变工具 binding 不修改原工具或共享模型配置。
- `function_call.call_id → AIMessage.tool_calls[].id → ToolMessage.tool_call_id → function_call_output.call_id`；不误用 output item 的 `id` 或整个 response 的 `id`。
- 文本从 `output` 中 assistant message 的 `output_text` 块提取，不依赖 SDK convenience 属性 `response.output_text`。完整有序的 output 保存在该轮消息的 `response_metadata.responsesReplay`，下一轮逐字段重放一次；reasoning 不解密、不展示，不使用模型实例级累计历史。
- 仅支持文本与自定义函数工具。非法参数、缺失/重复 call_id、孤立工具结果、缺少必要的 encrypted reasoning、多个并行调用、未支持类型、模型拒绝、失败或不完整响应均明确失败，不冒充完成。
- 每次请求读取本轮 token 闭包；不发送普通 Authorization 或 cookies，不跟随重定向，不自动重试。401/403/498/499 等认证错误使用安全摘要；DeepAgents 多层包装错误时，仅沿有界 cause 链识别本项目的安全错误类型。

服务端需允许页面的实际 Origin（例如 `http://127.0.0.1:4173`）、POST/OPTIONS、Content-Type 和 x-Esri-Authorization。当前配置的用户本地实测结果见下方；更换 org、服务、模型或 Origin 后，仍需分别确认上述 Responses 字段、stateless reasoning 与 token audience/权限的兼容性。不会用代理后端或 API 回退掩盖不兼容。

### 真实 graph 与成功判据

- 真实导入 `createDeepAgent`、`createFilesystemMiddleware`、`StateBackend` 自 **`deepagents/browser`**，通过 `agent.invoke` 执行，递归上限 20。mock 只按固定序列产生 `AIMessage.tool_calls`，不会直接执行工具或修改文件。
- `StateBackend` 是 SDK 的**内存虚拟文件系统**，不是 HTTP 后端，也不访问用户磁盘。没有 store/checkpointer 或持久化；每个运行实例只调用一次。
- 模型只看到 `read_file`、`write_file`。派发层再次检查工具名与固定路径 `/browser-proof.txt`；不开放 `execute`、`task`、shell、eval 或任意 JS。浏览器限制不替代外部服务权限。
- 按 call ID 关联工具请求和实际 `ToolMessage`，要求正确内容写入成功、写入完成后再读回匹配、最终文件内容精确匹配，并以无待执行工具调用的非空 AI 文本结束。仅派发尝试、模型自称成功、只写不读或内容错误均不通过。
- mock 严格要求 3 次模型调用、2 次工具调用和 6 条消息；ArcGIS 模式不固定调用次数，仍受 graph 上限约束。证据只展示已核验的工具结果、最终文本和验证文件，不转储整个内部状态。

当前验证内容为 `Hello from the real DeepAgents browser graph.`。这段固定文本仅用于 SDK spike，不是未来工作空间按业务场景硬编码的架构。

### 实际依赖与公开 API

- 直接依赖固定为 `deepagents@1.14.2`、`@langchain/core@1.2.17`、`langchain@1.5.16`、`path-browserify@1.0.1`；开发依赖 `vite@8.3.4`、`typescript@7.0.2`、`tsx@4.23.15`。
- lockfile 固定的 SDK peer runtime：`@langchain/langgraph@1.5.0`、`@langchain/langgraph-checkpoint@1.2.0`、`@langchain/langgraph-sdk@1.12.4`、`langsmith@0.9.0`。安装这些包不表示启用了网络服务或 tracing。
- `tsx` 只用于 Node 内置 test runner；协议测试使用真实 LangChain 消息，graph 测试使用真实 DeepAgents 与文件工具。没有新增业务运行时依赖或更多 shim。

### 已验证与尚未验证

2026-10-13 的验证分层如下，不能互相替代：

| 层级 | 结果 |
| --- | --- |
| Node 协议、模型适配与 graph 回归 | **67/67 通过**；含 call_id、schema、完整 replay、四次模型回合、状态隔离、工具越界、错误与取消 |
| TypeScript / 生产构建 | **通过**；保留下面列出的构建警告 |
| 真实 Chromium 生产页面 | **19 组检查通过**；使用合成 token 和被拦截的 HTTP fixtures |
| 真实 ArcGIS / 实际 LLM / 当前 Origin 的浏览器直连 | **用户本地实测通过**；`gpt-6-astra` 完成工具回合，未由开发会话独立复验 |

用户于 2026-10-13 提供的本地执行证据显示：3 次模型调用、6 条消息；`write_file` 成功后执行 `read_file`，两个独立 call ID 正确关联工具结果，读回内容与最终 `files["/browser-proof.txt"].content` 均精确匹配验证文本。最终模型返回非空文本。此记录不包含服务地址、token 或原始网络响应，不据此扩大到其他模型、Origin、流式或未开放功能的兼容性结论。

浏览器检查使用 Playwright MCP 与 Chromium **155.0.8059.40**，覆盖：

1. SDK 加载无模型请求；mock 连续成功、预期错误与恢复，mock 回合模型 HTTP 请求和 console error/warning 均为 0。
2. 真实 `fetch → Responses 适配器 → DeepAgents graph → 文件工具`，call_id 与 item id 不同，reasoning/output 逐字段按序回传且不重复，不同运行无旧历史。
3. 配置校验；401、HTTP 200 认证错误、非法 JSON/参数、不完整响应、缺失 reasoning、未授权工具与虚假成功描述都未通过。错误响应带合成 token 也不泄露。
4. 配置变更清除结果、改地址清除 token；取消后立即重试，旧成功/错误不能覆盖或解锁仍运行的新回合；成功响应中的 token 回显被遮蔽。
5. 共 **31 次被拦截的 fixture 请求**，没有真实服务请求或非预期外部请求；pageerror 与非预期 console error/warning 均为 0。401 负例产生 **1 条预期浏览器 HTTP console error**，没有隐藏为“全部 console 为 0”。
6. 生产页 `process`、`Buffer`、`require` 均为 `undefined`，localStorage/sessionStorage 为空；已查看桌面与 390px 窄屏截图，无横向溢出。

可复用的浏览器检查逻辑位于 [`tests/browser-check.mjs`](spikes/deepagents-browser/tests/browser-check.mjs)，接收外部 Playwright `Browser`。本次将它与 fixtures 组装为自包含函数交给 MCP 执行，未给应用增加 Playwright 依赖。`npm test` **不包含**这些浏览器检查；本仓库尚未配置浏览器 CI。HTTP fixtures 是测试手段，不是页面的第三种产品模式。

### 保留的兼容性与依赖限制

**这不是未经适配的原生浏览器兼容性通过，也不代表已经适合生产上线。**

- 原始 `deepagents/browser` 经 `micromatch → picomatch` 在导入时访问 `process.platform`，直接报 `process is not defined`。`vite.config.ts` 仅把该常量替换为 `"browser"`，并将裸 `path` 映射为 MIT 的 `path-browserify`；不映射 `process.env`，不注入机器环境或秘密。Vite 开发页可能创建仅供 define 使用的平台对象，不是 Node runtime。
- 零参数 `new StateBackend()` 在已测浏览器的 `write_file` 中报 `Cannot read properties of undefined (reading 'configurable')`。spike 使用仍公开支持、但**已 deprecated** 的 `(runtime) => new StateBackend(runtime)`；升级 SDK 后需重新验证。
- build 仍警告 `node:crypto`、`node:fs/promises`、`node:path`、`util` 被外部化，以及约 838 kB / 569 kB 的两个 chunk 大于 500 kB。未隐藏警告或继续扩大 shim；这里只验证受限文本路径，不保证未开放功能可用。
- 安装依赖后的审计仍报 **4 high**，来自 `braces@3.0.3` 栈耗尽问题及其 `micromatch` / `fast-glob` / `deepagents` 依赖链，见 [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)。未开放 glob/grep 不等于修复漏洞；没有执行建议降级到 `deepagents@0.0.2` 的 `audit fix --force`。
- 没有 OAuth、自动续期、streaming、多模态、Responses 内置工具、服务端会话、业务持久化、sandbox、ui-* 集成或通用工作流平台。

复现未经平台/path 兼容处理的失败（先关闭普通 dev server，不要同时运行两种 dev 模式）：

```sh
npm --prefix spikes/deepagents-browser run dev -- --mode baseline --force
# http://127.0.0.1:5173/：SDK 加载失败，运行按钮禁用
# 关闭后再运行普通 dev 即恢复兼容模式
npm --prefix spikes/deepagents-browser audit
```

来源与许可：ArcGIS 协议与鉴权参考相邻仓库 `agentic-ui-experience/packages/openai-agent`，本项目独立实现薄层，**未复制其私有 wrapper 或旧 apps 代码**。已核对 [官方 npm 包与 browser 入口](https://www.npmjs.com/package/deepagents)、[DeepAgents 官方 README](https://github.com/langchain-ai/deepagentsjs#runtime-entrypoints)、[模型配置文档](https://docs.langchain.com/oss/javascript/deepagents/customization#model)、[Esri 认证 header 文档](https://developers.arcgis.com/documentation/security-and-authentication/reference/http-authorization-headers/)。DeepAgents、LangChain runtime、path-browserify 为 MIT；其余已检查依赖包含 ISC、Apache-2.0、BSD-3-Clause 和构建用 Lightning CSS MPL-2.0。Vite 生成 `dist/.vite/license.md`，分发构建产物时应保留第三方许可。
