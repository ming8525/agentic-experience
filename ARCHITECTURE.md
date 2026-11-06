# 架构综述(供评审)

这份文档是给**没有读过代码的评审者**看的:核心目标、当前实现的核心逻辑、关键判断及其理由、以及我自己知道的薄弱处。不含细节实现,文件路径只用于定位。

---

## 1. 目标

验证一个命题:

```
builder  → 对话 → 一份被收窄的服务契约  =  一个 app
end-user → 跟这个 app 对话 → app 用「生成的界面」回答
```

**一个 app 不是一个用户界面,而是一个「范围」(scope)。** 具体界面在运行时按轮生成,受该范围约束。

反过来说,这套设计拒绝的是:在构建期冻结一棵组件树,运行时只往里填值。那条路走过并已删除(`git show develop:src/ui-bridge.ts`)。

当前状态:end-user 这一半已经跑通并且是生成的(真实模型、浏览器、两个示例 app);builder 这一半代码已完成、测试覆盖,但**从未对真实模型跑过**。

---

## 2. 三个核心概念

### capability(能力)—— 唯一的原子单元

一个 capability = 这份构建**真的能做的一件事**,声明写在实现旁边(`src/*/\*-capabilities.json` 与同目录的实现成对)。

声明包含全部**可强制**的内容:

| 字段 | 作用 |
| --- | --- |
| `input` | 参数名与类型;按钮 action 的 context 必须用这些 key |
| `effect` (`read`/`write`) | 决定是否需要确认闸门 |
| `confirm` | 写操作只能由用户动作触发;agent 永远不能自我确认 |
| `idempotent` | 同 nonce 重放时返回首次结果,不重复执行 |
| `output` | 结果写到哪个路径、有哪些字段 —— 生成的界面只能绑定这些 |
| `seed` | 该结果隐含的「可编辑草稿」(宿主播种、用户编辑) |
| `identity`(字段级) | 不需要给用户核对的 id,豁免「所见即所提交」 |
| `requires` | 前置条件(如「地图上已有点」「用户已选中」) |
| `provides` | 跑完它会建立哪些前置条件(**仅用于提示词推导,不是闸门**) |

两个关键判断:

- **capability 不是服务端点,也不必远程。** 浏览器里一张有状态的地图,与一个 HTTP 后端是同等意义上的 provider。决定「是不是 capability」的是**谁在运行时实现它、谁负责重新校验与重算**,与代码跑在哪台机器无关。
- **地图是一个 capability,不是一个「携带数据的组件」。** 几千个要素进不了模型上下文也不应该进:地图通过声明的方法回答问题、接受操作,生成的界面只绑定 provider 写进数据模型的那一小块投影。若某天 catalog 里出现「地图组件」,它的职责只能是**渲染**(拿 handle 画),绝不能通过 A2UI 消息搬运要素数组。

对「产物是副作用」的能力(地图平移、图层出现),`output` 是这件事的**摘要**(`/result/view`:聚焦了哪个点、现在中心在哪),不是事情本身。一个什么都不写的能力会让生成的界面无法报告自己的效果。

### provider(提供者)—— 归属与负责人

`{ "provider": "place-map", "capabilities": [...] }`。作用只有两个:命名空间(两个 provider 不许同名,因为**方法名同时是 action 名**,撞名会让一次点击的路由变得不确定)、以及「谁负责重算和拒绝」。

本仓库有三种形态迥异的 provider,刻意如此:内存后端(`food-ordering-host`)、浏览器里的有状态地图(`place-map`)、未连接即不可用的设备(测试夹具 `badge-scanner`)。

### scope(范围)—— 就是 app

七个字段,全文如下(真实文件):

```jsonc
{
  "id": "place-finder",
  "version": "0.1.0",
  "catalogId": "https://.../scopes/place-finder/catalog.json",  // 区别于 basic catalog,界面必须显式选入
  "componentNames": ["Text","Row","Column","List","Card","Divider","Button","CheckBox","TextField"],
  "functionNames": ["formatString","formatNumber","pluralize","required"],
  "intent": "…生成先验,不可强制…",
  "methods": [ { "capability": "findPlaces" }, { "capability": "saveRoute", "description": "可选的重新措辞" } ]
}
```

没有组件树、没有页面、没有路由、没有状态机。

**scope 只挑选,不声明。** 一切可强制的内容(参数、读写、确认、写入路径、草稿形状)都来自 capability。scope 可以**重新措辞**(措辞只被提示词读取,是先验),但不能改变形状。加载时除 `description` 外全部从 registry 取回。

代价:scope 单看不自解释 —— `{"capability":"getMenu"}` 离开 registry 毫无信息。这是对的:只有 registry 知道 `getMenu` 是什么。

收益:**一份生成的 scope 只可能犯四种错**,每种都有可操作的拒绝信息(列出可选项或指名要加什么):

1. 选了没人提供的能力;
2. 选了 catalog 没有的组件/函数;
3. 选了某能力却没选建立其前置条件的能力(`focusPlace` 缺 `findPlaces`);
4. 组件子集画不出所选能力声明的数据形状(`assertScopeCanRender`)。

`version` 与 `catalogId` **刻意不交给模型**:catalogId 是不能与别的 app 相撞的 URL,让模型发明它等于把「界面声称了错误 catalog」这类故障提前到设计期;version 由模型编造说不出任何真话。两者由 app 盖章 / 从 id 推导。

---

## 3. 整体结构

```
┌─ 构建期声明(与实现成对,scope 改不动)──────────────────────────────────────┐
│  food-capabilities.json      place-capabilities.json      (+ 未来的 provider) │
│        ↓ readCapability(写必须 confirm;output⊆/result;seed⊆/draft;JSON Pointer)│
│                     createCapabilityRegistry → ALL_CAPABILITIES               │
└───────────────────────────────────────────────────────────────────────────────┘
        │ 作为「输入」进系统提示词(每轮都发)        │ 作为「可选项」被挑
        ▼                                          ▼
┌─ Builder ─────────────────────────────┐   ┌─ scope = app(数据)───────────┐
│ 系统提示词 = 职责 + 提交协议 +        │   │ 七个字段,见上                 │
│              能力目录 + 画具 + 设计指南│   │                               │
│ 唯一工具 send_app_scope               │──▶│ parseAppScope                 │
│   schema 的枚举由 registry 推导       │   │ + assertScopeCanRender        │
│   handler 才是闸门(可修复的拒绝)      │   │ + 前置条件可达性检查           │
│ **工具不强制调用** → 允许反问          │   └───────────────────────────────┘
│ skills:只注入名称+描述,正文按需读     │                 │
└───────────────────────────────────────┘                 │ 同一个数组驱动三条路径
                                                          │
        ┌─────────────────────────────────────────────────┼──────────────────┐
        ▼                                                 ▼                  ▼
  createHostFor(scope.methods)                  createScopedCatalog   buildSurfaceSystemPrompt
  按 provider 分组 → createCompositeHost(路由)    收窄渲染器+工具schema   只告知这些方法
        │
        │  唯一的闸门,六道检查,顺序固定:
        │  ① 在本 app 的 scope 内?   ② 真的有实现?   ③ 写操作是否由用户动作触发?
        │  ④ 前置条件是否成立?       ⑤ 参数是否合法?  ⑥ nonce 是否重放?
        │  通过后:实现**从自己的记录重算结果**,提交上来的名称与价格只当显示副本丢弃
        ▼
┌─ Runner(三个页面共用一份 useAppRunner)──────────────────────────────────┐
│  run(name,args) → host.invoke → **先灌 Host 的 /result /draft,再灌组件**  │
│  两种模式:手写 turn(参考答案) | surface-agent 生成(send_ui_to_client)    │
│  onAction:action.name 就是能力名,查表路由,处理函数里没有任何业务分支     │
└──────────────────────────────────────────────────────────────────────────┘
        ▲                                        ▲
        │ A2UI 动作                              │ 既不是 A2UI 动作、registry 里也没有
   生成的界面(只能绑定 /result /draft)       地图 pin 点击 → selectPlace
```

---

## 4. 已强制 vs 仅为偏好

**只有两条是强制的**(其余标注为偏好;假装成保证的偏好比没有规则更糟):

1. **边界在 capability,不在界面。** 宿主重新校验每次调用、拒绝无用户动作的写操作、**从自己的记录重算结果**。生成的界面可以是错的、绑错的、甚至恶意的,但改不了被收取的金额。安全性只住在这里。
2. **永不生成可执行代码。** agent 只发 A2UI 消息,绝不发 HTML/JSX/CSS/JS 或组件实现。由严格 catalog 校验强制。

主要偏好:每轮整屏替换(A2UI 自身的模型);优先绑定而非转写(理由是成本,不是安全);两个数据区(`/result` 宿主写、只读;`/draft` 宿主播种、用户编辑);所见即所提交(id 豁免)。

另有一条偏好:一轮之内先灌 Host 的写入、再灌组件。**这条曾被错误地提升为「正确性要求」**(2026-10-29),依据是一次测到「节点创建后永久看不到后续写入」的实测。2026-10-30 查明那是安装树的产物:`@a2ui/web_core` 是一个**未声明的依赖**,只能通过 npm 的扁平提升解析到 `node_modules/@a2ui/web_core`,而 `ui-runtime` 解析的是 pnpm store 里的另一份拷贝,两份各自加载了自己的 `@preact/signals-core`(磁盘上两个不同文件;顶层 103 个 npm 扁平真实目录与 15 个 pnpm 符号链接并存)。两个 signals 实例看不到彼此的写入。现在 `@a2ui/web_core` 已按 `ui-runtime` 所钉的版本声明为直接依赖,**反应式更新正常**,该条回落为偏好(避免空壳一闪)。

教训与渲染器无关:**在两个包管理器都写过的树上做的实测,不算实测。**

---

## 5. 两个 agent,唯一的差别

两者同构:`deepagents/browser`、单一工具、schema 即契约 / handler 即闸门、轮内 3 次修复预算、拒绝信息写给模型读(不是给开发者看的日志)。共享代码在 `src/agent/tool-loop.ts`。

**唯一差别:surface agent 强制调用工具,builder 不强制。**

- 一轮没有界面就是失败的一轮 → 必须强制,并在拿到界面后**解除**强制(否则模型永远不能用文本结尾,会跑到递归上限)。
- builder 的一轮「反问用户这个 app 干什么用」常常是正确的一轮 → 不能强制。用户侧有一个 "Build it now" 作为逃生门,只对那一次调用强制,且**不能让坏 app 变得可接受**(仍过同一个闸门)。

对话历史保存在调用方、每轮重发:没有 checkpointer 时 `deepagents` 每次 `invoke` 都是无状态的;而且该传输层本就不回放推理内容,没有值得保留的隐藏状态。

### 提示词架构:一条规则住在哪,由一个问题决定

**模型不读它会怎样?**

| 住在 | 放什么 | 理由 |
| --- | --- | --- |
| **代码** —— schema 枚举、`parseAppScope`、`assertScopeCanRender`、闸门 | 一切可强制的 | 模型能跳过的规则不是规则 |
| **系统提示词**(每轮都发) | 职责、提交协议、**能力目录** | 目录是**输入**,没读过就无法设计 |
| **skill**(按需读取) | 参考资料:某个 provider 该怎么用 | 长、情境化、且应由实现者随代码附带 |

skill 是三者中最弱的一级:`deepagents` 只把名称与描述注入提示词,正文留在 `read_file` 后面。所以**用 skill 表达的约束只是建议** —— 对「优先更窄的 app」合适,对「写操作必须声明 confirm」则完全错误。有测试断言正文**不在**提示词里(否则它只是被提示词内联的文件,不是 skill)。

目前唯一的 skill 是 `place-guidance.md`,与地图的能力声明放在同一目录。这是把「声明权归实现者」的那条线延伸到建议:实现某能力的人才知道该怎么用它,而 builder 的提示词不该硬编码任何关于地图的知识。

---

## 6. 一致性套件:抽象是否成立的检验处

`tests/support/capability-conformance.ts` 只陈述「对**任何** provider 都成立的事」,整份文件不提餐厅、地图或徽章。`tests/capability-conformance.test.ts` 把它跑在四个案例上:内存后端、有状态的客户端地图、未连接即不可用的设备、以及**两个 provider 合用一个复合宿主**。

写两个 provider、发现共同部分、把那个交集称作接口 —— 这是最容易自欺的做法。所以规则写在接口一侧、跑在所有 provider 上;新形态的 provider 意味着加一个案例,而不是放宽接口。

其中两条不属于共享闸门,因而额外对着一个**故意写错的 provider** 跑:provider 只写它声明过的路径;**到达模型的东西小于到达屏幕的东西**。一个什么都通不过不了的一致性套件读起来像覆盖率,实际是同义反复。

---

## 7. 我已知的薄弱处 / 接缝

诚实列出,便于评审聚焦:

- **builder 从未对真实模型跑过。** 所有 builder 相关测试都用脚本化模型。真实模型是否会写出好 scope,目前没有任何证据。
- **provider 注册是硬编码的映射**(provider 名 → 工厂函数)。真正的 SDK 应是 `registerProvider({ name, declarations, createHost })`;现在加一个 provider 要改两处。
- **provider 自带的「非 A2UI 渲染」没有通用插槽。** 地图面板是 `PlaceSpike` 里手写的。因此 builder 生成的 app 即使选了地图能力,跑起来也看不到地图,只有生成的面板。这是最明显的不对称。
- **没有 dispatcher。** 即「读一句用户的话、挑能力、定实参」那一步。因此生成的 app 的第一轮必须由按钮发起(每个参数全为 string 的 read 能力一个按钮)。写操作刻意不给按钮:控制台按钮也是用户动作,会**满足确认闸门却完全绕过「所见即所提交」**。
- **`assertScopeCanRender` 的一条规则明知过宽**:`/draft` 里一个只用于展示的字符串,与一个要用户输入的字符串,在声明里无法区分,因此一律要求 `TextField`。诚实的替代方案是「干脆不设这条规则」,那会放过「播种了一份自己编辑不了的草稿」。
- **`intent` 不可校验**,这是构造性的。提示词约束它能写什么,没有任何东西验证它。宁可直说,也不加一个证明不了任何事的检查。
- **包体 ~3.05 MB(gzip ~858 kB)**。两半共用 `deepagents` harness 的代价;代码分割是预期的解法。
- **只许 npm,而破坏它的命令是 `pnpm dev`。** pnpm 12 在 `pnpm run <script>` 之前会先装一遍
  (`verifyDepsBeforeRun`),所以一条谁都不会当成安装的命令就足以写出 `pnpm-lock.yaml` 和
  `node_modules/.pnpm`,盖在 npm 的树上。一周内坏了三次;前两次被记成「误跑了 `pnpm install`」,
  这个错误的归因正是 `pnpm run` 十天没人去看的原因。最后一次发生在**一次真实模型运行当中**,
  服务它的 `.pnpm` store 在随后的 `npm ci` 里已被解除链接。现在只有一道闸:`package.json` 里的
  `packageManager`——此机 `pnpm` 是 corepack shim,corepack 会在 pnpm 执行任何动作之前拒掉
  **所有**子命令(`dev` / `add` / `install` / `update` 均已实测)。`tests/lockfile.test.ts`
  是最后一道探测。曾加过第二道 `preinstall` 闸,已撤:`preinstall` 的语义是「安装本项目依赖之前」,
  因此 `pnpm add <pkg>` 根本不触发它——**`npm install <pkg>` 和 `npm ci` 同样不触发**,
  可见这是钩子的既定范围,不是 pnpm 的缺陷。一道覆盖面更小、却让人误以为 `add` 和 `ci` 也被管住的
  闸,比没有这道闸更糟。
- 浏览器端没有 CI,所有浏览器结果都是手工 / Playwright 驱动的一次性记录。
- ArcGIS 传输层**不回放推理内容**(服务端按请求在多后端间负载均衡且无会话亲和,ZDR 加密推理 blob 绑定在签发它的实例上,回放等于抛硬币)。代价是模型在工具轮之间丢失思维链;工具结果文本承载下一轮所需信息。

---

## 8. 希望评审回答的问题

1. **「app = scope」这个抽象是否站得住?** 具体地说:七个字段是否少了某个**不可从 capability 推导**的东西(例如:谁能用、怎么开场、多个 provider 之间的顺序约束)?
2. **收窄由同一个数组驱动三条路径(闸门/渲染器/提示词)**,这个「不可能告诉模型一套、按另一套判它」的论证是否有漏洞?
3. **`provides` 不作为闸门**是否正确?理由是:前置条件可能完全由 registry 之外建立(「选中」来自点 pin),所以把它变成硬检查会错误地拒掉合法的 scope。是否存在更好的表达?
4. **builder 不强制调用工具**是否正确?代价是 builder 可能永远不提交;收益是可以反问。是否有第三条路?
5. **「一条规则住在代码 / 系统提示词 / skill」的三分法**是否足够?尤其:把 provider 自带建议做成 skill(即「模型可能根本不读」)是否可接受?
6. **安全性只住在 capability 闸门**这一条是否过于集中?目前的论证是:界面不是代码,只能发出一个 action 名和一份 context,宿主重新校验并重算。
7. 哪一个「薄弱处」应当最先修 —— 在 builder 对真实模型跑通之前,还是之后?
