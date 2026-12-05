# 思磨力看板

[English](README.md) | 简体中文

[![license MIT](https://img.shields.io/npm/l/dsh-kanban.svg)](LICENSE)

思磨力看板（**Smoothly Kanban**）是一个**外部** DeepSeek Harness 插件：跨会话、跨分支、持久化的**计划 / 待办看板**。

在 dsh（以及 Codex / Claude Code 等对话式 agent）里和模型聊多了计划、待办之后，最痛的问题是：**一旦中途去处理别的分支或开新会话，之前的计划和待办就"看不见了"**——它们还躺在长对话里，但你找不到、想不起来。

`dsh-kanban` 把计划和待办**沉淀到工作区根目录的一个 `KANBAN.json` 文件**（可进 git、可手动编辑、跨会话保留），并给你两个入口同时维护它：

- **模型入口**：4 个模型工具（`board_list` / `board_add` / `board_update` / `board_remove`），模型在对话中主动把计划步骤、待办记进看板；
- **Web 入口**：dsh Web GUI 侧边栏的**全局面板**区新增「思磨力看板」入口，中列渲染**三列看板页**（待办 / 进行中 / 已完成），支持搜索 + 状态/标签过滤、查看/编辑、勾选移动状态、归档读取/编辑、新增、删除。

同一个 `KANBAN.json` 由模型工具和 Web 页共享读写，所以**模型写进去的，页面能看到；你在页面勾掉的，模型下次也读得到**。

## 它新增了什么

### 模型主动维护（Host 端核心）

插件在系统提示词里注册了一段**看板使用指引**，让模型在对话中**主动**把计划/待办记进看板、随进度推进状态，而不是等用户要求：

- 用户提出多步骤计划或任务清单时 → 模型逐条 `board_add`（每步一张卡片）；
- 工作推进 → 模型 `board_update` 把对应卡片移到 `in_progress` / `done`；
- 换分支、开新会话 → 模型会先 `board_list` 恢复上下文（跨会话不丢）；
- 与 `todo_write` 的分工：`todo_write` 是**当前回合的临时任务表**，看板是**跨会话的持久记录**——需要用户之后还能看到的东西记看板。

> 实测（真实模型，用户只说"做个 Markdown 转 HTML 工具 + 制定计划"，未提看板）：
> 模型主动 `board_list` → `board_add` 记录 7 步计划 → 每完成一步 `board_update` 推进到 done。

### 工作原理与透明度

**模型"主动用看板"靠什么？** 两层机制，都发生在 dsh 的**系统提示词**里，对用户公开可见：

1. **看板使用指引**（`ctx.systemPrompt.section`）：一段固定指引，告诉模型"看板是什么、何时该记、和 todo_write 的分工"。随插件版本更新。
2. **会话开始自动注入**（`ctx.systemPrompt.context`）：每次装配提示词时，插件按当前会话工作区读 `KANBAN.json`，把**未完成项摘要**（todo + in_progress）**自动注入**到模型上下文——让模型一上来就看到看板，而不必记得去 `board_list`。无会话/无工作区/看板为空时注入为空（不贡献内容）。

**这个"自动注入"的利弊（公开透明）：**

| 维度 | 说明 |
|---|---|
| ✅ 利 | 模型**必然看到**当前工作区的待办，不用"记得去查"；跨会话连续性由系统保证，而不是靠模型自觉 |
| ⚠️ 成本 1 | 每次对话的请求都会带上看板摘要，**增加固定 token 开销**（看板越大开销越大） |
| ⚠️ 成本 2 | 看板内容变化会**改变请求前缀**，可能影响 **KV cache 复用**。为减小影响，**只注入未完成项**（todo + in_progress），不注入 done（done 频繁变化会加剧前缀抖动） |
| ⚠️ 取舍 | 这是"主动给" vs "被动查"的权衡——系统注入保证可见，代价是每次请求的额外负担 |

**模型怎么"用起来"的完整机制：**
1. **看板使用指引**（`ctx.systemPrompt.section`）：告诉模型"看板是什么、何时该记、和 todo_write 的分工"，以及**卡片完整度契约**——每张卡必须有 rationale（为什么，创建时写）；done 卡必须三字段（做了什么/为什么/放弃了什么）齐备。
2. **会话开始自动注入**（`ctx.systemPrompt.context`）：未完成项摘要自动进模型上下文（见上）；缺字段的卡会带 `(缺:…)` 标注，接手的会话看到就能补。
3. **收尾纪律**：指引明确要求——**每轮工作结束**，模型必须把完成项移到 done、把新后续加为 todo、更新 summaries，**不留 stale 的 in_progress**，让看板成为诚实的跨会话交接。
4. **用户侧可见性**：侧边栏全局面板区的「思磨力看板」入口图标带**未完成计数角标**（`/kanban/counts` 端点，工作区最近活跃优先，订阅工作区变更即时刷新）；看板页显示期间**每 15s 自动刷新**，模型/其他会话写入后自动更新。

**数据安全承诺**：插件**只写不删**看板/笔记文件（唯一例外：没有技能服务的旧 shell 上会复制一份 `~/.agents/skills/kanban-use/SKILL.md`，见下）；没有启动清理、定时清理、安装清理。卡片只能被显式 `board_remove` / Web 删除按钮移除（删除需二次确认）；超过 100 张的 done 卡片按**最旧优先归档**（移到 `.agents/notes/archive.json`），永不删除。所有看板数据都在你**工作区目录**内（可进 git、可手改）。

### 模型工具

| 工具 | 作用 |
|---|---|
| `board_list` | 读取当前工作区的看板。默认只返回**未完成卡**，每张卡都带**精确 id**、状态、标签与缺字段标记；`status` / `tag` / `includeDone` / `order` / `limit` 过滤与排序，`detail: true` 附带卡片正文。计数（以及存在时的归档数量/路径）始终描述整块看板。`board_update` / `board_remove` 前先读它拿真实 id；`board_add` 不需要先读。 |
| `board_add` | 新增一张卡片（title + **rationale/为什么 每张卡都应写**——只有标题是不完整卡，会被标注 ⚠️缺；有取舍决策时写 rejected/放弃了什么；summary/做了什么 完成时写；可带 description、status、tags）。 |
| `board_update` | 更新卡片（按 id，可改 status / title / summary / rationale / rejected / description / tags）。 |
| `board_remove` | 删除卡片（按 id）。 |
| `note_add` | 写一份 Agent Note（完整复刻 DSH 仓库纪律），存到 `.agents/notes/implemented/<class>/<date>-<topic>.md`。 |
| `note_list` | 列出当前工作区已有的 Agent Notes。 |

工具以**当前会话的工作目录（cwd）**为看板归属：同一个项目目录下所有会话共享同一份 `KANBAN.json`，这就是"跨会话、跨分支不丢"的关键。因为共享，每次写操作（实时看板与归档）都在 advisory `KANBAN.json.lock` 下进行（O_EXCL；最多等 10 秒、超时显式失败而不是覆盖；同宿主只有记录的 pid 已消失才接管；异宿主锁 120 秒无心跳才判 stale；释放只删自己持有的锁），并在每次提交（rename）前重读锁令牌：租约被别人接管的写者会中止并返回可重试错误，而不是覆盖更新的文档。这次复核是 **fence 而不是 CAS**——文件锁是 advisory 的，复核读与 rename 之间若恰好发生接管，旧写者仍会覆盖新提交（极小窗口，已知残余）。因此这里的保证是「复核之后不再有已知的丢失窗口」，**不是**「绝不覆盖」；在锁有效持有期间两个会话/agent 不会静默互相覆盖，崩溃的写者也不会永久卡住看板。

### Agent Note 规范（可编辑，避免重复造轮子 + 可同步）

`note_add` 产出的格式、分类、"非平凡变更"定义**复刻自 deepseek-harness 仓库**（不重复发明轮子）：

| 项 | 上游来源 |
|---|---|
| 笔记分类 | `scripts/agent-note-tree.ts` → `AGENT_NOTE_CLASSES` |
| 笔记格式 | `scripts/verify-agent-note-format.ts` |
| 非平凡变更定义 | `.agents/notes/README.md` → "When to write one"（根 `AGENTS.md` 只留一行指针） |

- **插件自带默认**（随版本更新）：`src/note-spec.ts` 固化默认分类、格式模板、非平凡定义，发布后开箱即用；
- **用户可覆盖**：Web 看板页的「Agent Note spec」区提供**三个输入框**，可粘贴 dsh 上游最新内容替换默认；覆盖存工作区 `.agents/notes/overrides.json`；
- **来源指引**：每个输入框下方明确标注对应 dsh 源码文件，用户知道去哪复制最新内容；
- **更新警告**：插件升级后若工作区有自定义覆盖且规范版本落后，页面明确提示"更新插件会把覆盖重置为插件默认，你自定义的内容会丢失"。用户可「保存覆盖」更新 acknowledgeSpecVersion，或「恢复默认」清空覆盖。

> 为何不能直接 import dsh：`verify-agent-note-format.ts` 是 dsh 仓库内脚本，不发布、不可安装、外部插件无法引用；规范只能以常量形式固化，靠"输入框覆盖 + 版本升级"同步。

#### 同步机制（开发期检查 + 发版）

- **来源锚定**：`src/note-spec.ts` 顶部注明复刻自 deepseek-harness（上游 commit `ddefc45fbc7f8e46dd73185e68295696d1297887`）；
- **开发期检查**：`pnpm check:spec`（`scripts/check-note-spec.mjs`）读取本机 dsh 源码的规范常量（`agent-note-tree.ts` 的分类、`verify-agent-note-format.ts` 的格式、`.agents/notes/README.md` 的笔记范围规则 + 根 `AGENTS.md` 指向它的那一行），与插件默认逐项对比——上游一改，跑一次就报差异，提示更新 `src/note-spec.ts` 并 bump `NOTE_SPEC_VERSION`；
- **发版同步**：作者更新默认常量后发布新版本；用户 `dsh plugin update dsh-kanban` 拿到新默认（若用户自行覆盖过，页面会按"更新警告"提示覆盖会被重置）。

`check:spec` 依赖本机 dsh 源码路径，是**开发期工具**（不随发布分发、不进用户 `test`）。

### `/kanban` 命令

`/kanban` 查看当前工作区看板；`/kanban done <card-id>` 快速把一张卡片标记为完成。

### Web 看板页（Client 端）

![Web 看板页：三列看板（待办 / 进行中 / 已完成）](https://raw.githubusercontent.com/karoc/dsh-kanban/main/docs/screenshots/board-page.png)

- 侧边栏**全局面板**区「思磨力看板」入口（`sidebar.panellist`），图标上带**未完成计数角标**（有 todo/in_progress 卡片时显示数字，>99 显示 "99+"）；
- 看板是**全局面板**（DSH 0.1.6 起的官方缝，内置「插件」页同款）：选中入口后中列换成看板（会话让位），页头「返回会话」切回（`ctx.layout.selectPanel(null)`）；不再有自绘按钮、全屏 overlay 与 z-index 抢占；
- 三列看板：**待办 / 进行中 / 已完成**，每列带卡片计数；
- **工作区选择器**：顶部可切换任意工作区（每个工作区有独立 KANBAN.json），默认跟随当前会话工作区；
- 每张卡片可：下拉改状态（含勾选完成）、**删除（需二次确认 Modal，防误删）**；卡片显示模型填写的"做了什么/为什么/放弃了什么"三字段，模型创建的卡片带"打开来源会话"按钮（跳到处理会话）；
- **两行截断预览**：卡片上三个"什么"字段每个最多显示两行，超出部分以 `...` 省略，卡片高度可控、扫读高效；描述同样两行截断（真实数据里最长一条 2,528 字符、单卡约 755px），全文在详情弹窗里；
- **按最近变更排序，而不是按建卡时间**：同一列内最近被改动的卡在最前面（`updatedAt` → `createdAt` → id）。已完成列过去按建卡时间读，在审计的 108 卡看板上把最近完成的卡压到第 20 行之后（有一张在第 99 行）；
- **搜索 + 状态/标签过滤**：搜索框匹配所有渲染字段（标题、描述、做了什么/为什么/放弃了什么、标签、id），空格分隔的多词为 AND；状态 chip 把看板收窄到单列（整宽）；卡片上的标签 chip 可点击按该标签过滤（此前纯装饰）。过滤生效时取消已完成列的分页窗口，搜索结果永远不会被「加载更多」藏起来；
- **已完成列分页**：只渲染最近完成的 20 张，其余每次「加载更多」展开 20 张（列头计数仍是全部匹配数），108 卡看板首屏快、最近完成永远在顶部；
- **详情弹窗**：点击卡片的标题 + 三个"什么"区域（含描述）打开详情 Modal，完整内容按区块排版（图标 + 标签 + 保留换行的全文），并附状态、标签、来源会话与创建/更新时间，阅读友好；同一弹窗有**编辑**模式，可改标题/描述/做了什么/为什么/放弃了什么/状态/标签，保存失败保留草稿、编辑时暂停轮询、保存/取消后焦点回到编辑按钮；**改状态换列时详情不关闭**（焦点回到编辑按钮）；页头的**归档**按钮打开归档卡修复面，空归档只播报一次（唯一挂载的 live region，不再额外插入一条）；常驻 polite live region 为空时视觉裁到 1px、**不用 `display:none`**，保证首次文案插入时它已在无障碍树中；
- 底部新增表单：标题 + 三个"什么"输入框（一行三列）；
- **静默自动刷新**：打开期间每 15s 静默刷新一次——按内容签名做 diff，内容未变时**完全不触碰卡片 DOM**，因此**不会打断阅读、不会丢失滚动位置**；标题下会显示"自动更新于 HH:mm:ss"表明刷新在运行；失败时保留当前视图、不闪错误。
- 页面通过 Host 端 `webServer` 注册的 `/kanban/api`、`/kanban/counts` 路由读写数据（GET 读、POST 增删改），不依赖 dsh 内置 RPC，官方升级不影响；
- Host 端也暴露**归档区**（超出 100 张而移入 `.agents/notes/archive.json` 的 done 卡）：`GET /kanban/archive?cwd=` 返回 `{ path, archived, count }`；`POST /kanban/archive` 可编辑**单张归档卡**的标题/描述/做了什么/为什么/放弃了什么/标签。`status`、`id`、`createdAt` 不可改，写入与实时看板共用 `KANBAN.json.lock` 并原子写；归档文件损坏时 fail loud、绝不覆盖，编辑也绝不删卡或移卡。
- `/kanban/*` 路由由**宿主自己的信任检查**把关：DSH ≤ 0.1.x 上插件询问 `Connection.requestRejection`（Host/Origin/浏览器认证）；DSH 0.2.x 移除了该方法后，由 `webServer` 在分发前按路由默认的 `auth: 'required'` 策略拦下未认证请求，并把已准入的 Peer 交给 handler；**既无围栏也无 Peer 时一律拒绝（401），不读板**。不可信请求在任何文件操作之前就得到 401/403，`cwd` 必须是已存在的绝对目录（路由不会创建目录），POST 必须是 `application/json`。模型工具不受影响——它们在已认证会话内运行。

### 数据文件

```
<工作区根>/KANBAN.json
```

```json
{
  "version": 1,
  "cards": [
    {
      "id": "card-xxxx",
      "title": "实现看板工具",
      "description": "…",
      "status": "todo",
      "tags": ["dsh"],
      "createdAt": 1234567890,
      "updatedAt": 1234567890
    }
  ]
}
```

文件结构有校验：缺文件视为空看板；结构损坏会明确报错而不是静默修复（防止手改坏数据被悄悄丢掉）。**时间戳容错（0.2.15 起）**：读取时接受字符串形式的时间戳（ISO 8601 等），自动归一化为 epoch 毫秒后再校验；写入始终是数字。除时间戳外的任何结构违规仍然 fail-closed。

## 安装

**前置要求：** 已安装带 `dsh` CLI 的 DeepSeek Harness，以及 [pnpm](https://pnpm.io)。这是一个可安装的 **bundle**——由 `dsh` 加载，不是当作库 import。

### 从本地开发目录安装（开发/自用）

```sh
dsh plugin --profile web add /home/karoc/dsh-kanban
```

（从目录包含本包的地方运行；`dsh plugin` 会 link 本包并把它追加到 `web` profile 的 `dsh.profile.bundles`。）

### 从 npm 安装（发布后）

```sh
dsh plugin --profile web add dsh-kanban
```

### 从 git 安装

```sh
dsh plugin --profile web add github:karoc/dsh-kanban#<sha>
```

git 安装会运行包的 `prepare` 脚本构建 bundle；pnpm ≥ 10 需要在 profile 的 `pnpm-workspace.yaml` 的 `allowBuilds` 里放行一次构建（把 pnpm 打印的包 key 填进去后重新 `add`）。

**安装后必须重启 `dsh web`** 才能加载 Host 工具与 Web 页面。

### 更新 / 卸载

```sh
dsh plugin --profile web update dsh-kanban
dsh plugin --profile web remove dsh-kanban   # 同时移除依赖和 bundle 层，重启后入口消失
```

## 使用

1. 安装并重启 `dsh web` 后，侧边栏「全局面板」区出现「思磨力看板」入口；
2. 和模型对话时让它用 `board_add` 记录计划步骤（例如"把 xxx 记进看板"），模型会写入当前工作区的 `KANBAN.json`；
3. 随时点侧边栏「思磨力看板」查看三列视图；勾选完成 / 改状态 / 新增 / 删除都可以在页面上直接做；点会话行或「返回会话」回到对话；
4. 换分支、开新会话后，看板数据依然在——它就是工作区里的一个文件。

## 卡片完整度与 kanban-use 技能

卡片是看板跨会话记忆的载体：下一个会话**不问你**，只看卡片。因此插件在模型能看到的每个表面都强制执行同一份完整度契约（规则统一在 `board-core.ts` 的 `missingCardFields`）：

- **每张卡必须有 `rationale`（为什么）**——为什么存在、为什么现在做。只有标题的卡是不完整卡，会在三处被标注：
  - **工具输出**（卡片行后 `⚠️缺:…`，有缺字段时还有汇总提示行）；
  - **会话开始注入**（开放项带 `(缺:…)`，恢复会话时模型可见、可补）；
  - **Web 看板页**（卡片字段下方黄色警告行「缺字段：…」，用户侧同样可见）。
- **`done` 卡片必须自解释**：`summary`（做了什么）+ `rationale`（为什么）+ `rejected`（放弃了什么）三字段齐备，完成的活才是诚实的交接。

**kanban-use 技能**（`skills/kanban-use/SKILL.md`）是这套纪律的深度手册——字段语义、好/坏卡片对比、创建 → 推进 → 收尾全流程、关闭检查清单与模板。系统提示引导会把模型指向它。**技能的投递分两条路**：

- **首选（DSH ≥ 0.1.6，`ctx.skills` 存在）**：host 半区把包内 `skills/kanban-use/SKILL.md` 直接注册进 shell 的技能注册表（`ctx.skills.register`，`source: 'runtime'`）。技能内容随插件同版本分发、不存在"旧副本"（`skill-version` 指纹只驱动复制兜底，不是插件版本号），也不会因为磁盘上某份 frontmatter 坏掉而静默消失；按 DSH 的优先级（项目 > runtime > 用户），`~/.agents/skills` 里的旧副本**不会**盖住它，而工作区里的 `.agents/skills`（或 `.dsh/skills`）副本仍然优先——这就是自定义覆盖的官方方式。
- **兜底（旧 shell，或 profile 没有技能服务）**：退回复制安装——技能随 npm 包分发（tarball 内含 `skills/kanban-use/SKILL.md` 与 `scripts/install-skill.mjs`），启动时检查 `~/.agents/skills/kanban-use/SKILL.md`，由 frontmatter 里的 `skill-version` 指纹驱动：缺失 → 复制；一致 → 不动；**同版本或更新版本但内容不同 → 保留你的本地版本**并提示；**更旧版本（或无指纹的旧副本）→ 覆盖同步**。

两条路都不需要用户做额外操作：「`dsh plugin add/update dsh-kanban` + 必需的重启」就够了。手动命令仍保留（仓库开发 / 强制同步）：

```sh
pnpm install:skill            # symlink skills/kanban-use → ~/.agents/skills/kanban-use
node scripts/install-skill.mjs --copy   # 实体复制/覆盖（装在包内时同样可跑）
```

技能**与本插件同一仓库维护**：开发/发布门禁（`pnpm check:cards` → `scripts/check-card-discipline.mjs`）保证技能里教的字段语义与工具名和插件 schema 一致；`scripts/audit-cards.mjs <workspace> [--fail]` 可审计任意工作区 `KANBAN.json` 的卡片完整度。

## 目录结构

```
cordis.patch.yml      # bundle 层：挂载本包（Host 工具 + client 半区）
package.json          # dsh.bundle（patch）+ dsh.client（web）+ exports["./client"]
tsdown.config.ts      # 自包含构建：node 半区 + 模块表客户端 bundle
src/board-core.ts     # KANBAN.json 领域：读写、校验、卡片 CRUD、
                      #   missingCardFields 完整度规则（全表面共享）
src/index.ts          # Host 半区：4 个模型工具 + /kanban/* webServer 路由
src/client/index.ts   # client apply：注册全局面板（侧边栏图标 + 'main' 占位）
src/client/BoardPage.tsx   # 三列看板页组件（含缺字段提示行）
src/client/board-view.ts   # 纯函数：排序 / 搜索 / 过滤 / 已完成列窗口（有单测）
src/client/KanbanSurface.tsx # 面板图标 + 'main' 面板包装
src/client/workspace-pick.ts # 当前会话 + 最近活跃工作区推导（纯函数，带单测）
src/client/board-counts.ts   # 图标角标背后的 /kanban/counts 轮询
src/client/locales.ts       # 中英文案
src/client/styles.ts        # --dsw-alias-* 设计令牌样式
src/skill-register.ts       # Host 半区：经 ctx.skills 投递技能（DSH ≥ 0.1.6）
src/skill-sync.ts           # Host 半区：无技能服务时的复制兜底
skills/kanban-use/SKILL.md  # kanban-use 技能（随 npm 包分发）
scripts/check-card-discipline.mjs # 开发门禁：引导/schema/技能对完整度口径一致
scripts/audit-cards.mjs          # KANBAN.json 完整度审计（[workspace] [--fail]）
scripts/install-skill.mjs        # 把技能 symlink/复制进 ~/.agents/skills（随包分发）
scripts/check-tokens.mjs         # 开发门禁：src 里每个 --dsw-alias-* 令牌都必须在已装 DSH 主题里有定义
scripts/check-client-wiring.mjs  # 开发门禁：面板 id/key 连线未被改坏
scripts/verify-skill-sync.mjs    # 复制兜底三态验证（并入 pnpm test）
scripts/verify-skill-runtime.mjs # 对真实 skill registry 验证 runtime 注册与优先级（并入 pnpm test）
docs/screenshots/board-page.png  # Web 看板页截图（README 配图）
```

## 为什么做成外部插件

dsh 官方更新的覆盖范围是仓库内的内置包；**外部 bundle 由 `dsh plugin` 装进用户 profile，官方升级不会触碰它**（与 `dsh-model-reasoning` 同一模式）。插件只用 dsh 对外稳定的能力面：模型工具注册（`ctx.tools`）、webServer 路由注册、系统提示位（`ctx.systemPrompt.section` / `.context`）、命令注册表（`ctx.commands`）、技能注册表（`ctx.skills`）、以及 Web 全局面板槽位（`sidebar.panellist` + `main`）——官方更新无法覆盖它。

## 已知限制（第一版）

- **只服务 dsh**：Codex / Claude Code 的待办汇聚留待后续（`KANBAN.json` 本身是普通文件，未来任何工具都能读）。
- **不做自动提取**：靠模型主动写入 + 页面手动维护，数据干净可控。
- **一个工作区一张看板**：单层卡片列表，计划用 tag 或卡片分组表达（不做多看板/嵌套列）。
- **JSON 优先**：机器可读写、diff 友好；`KANBAN.md` 渲染视图可后续加。

## 开发

```sh
pnpm install   # 构建依赖（tsdown, react）
pnpm bundle    # 产出 lib/index.js + lib/client.js
```

- `src/client/` 是浏览器插件；client bundle 保持 `@deepseek-ai/*` + `react` external（运行时从 loader 模块表解析），其余内联。
- UI 使用 `--dsw-alias-*` 设计令牌，命名空间 `kb-` 前缀避免冲突；`pnpm check:tokens` 会对已装 DSH 主题逐个校验（未知的 CSS 自定义属性**不会报错**，只会渲染成"什么都没有"）。
- 看板是 DSH 的**全局面板**：`sidebar.panellist` 画侧边栏行，keyed `main` 槽承载页面。`pnpm check:wiring` 钉住这条连线，真机脚本在浏览器里验证。

## 验证

```sh
pnpm test       # tsc --noEmit 类型检查 + 120 个单测（看板领域 45 / 工作区选择 13 /
                #   笔记命名 4 / 看板视图 13 / 卡片编辑 16 / 归档界面 26 / 编辑夹具 3）
                #   + 令牌漂移门禁（自带负向对照）
                #   + 面板连线门禁 + Host 工具冒烟 + 技能 runtime 注册（对真实 registry）
                #   + 41 条负向保证 + 18 个负向对照 + 发布门禁
pnpm typecheck  # 仅类型检查（tsc --noEmit）
pnpm verify     # 4 个 board 工具注册 + board_add 端到端落盘
pnpm accept     # 对运行中的 dsh web (http://127.0.0.1:3080) 做 GUI 验收：
                #   侧边栏全局面板行 → 中列渲染看板（不透明、行标记为选中）→ 新增/移动/删除
pnpm verify:edit-ui  # 对运行中的 dsh web 做详情/编辑验收，但写入自建的临时 fixture
                #   工作区（绝不写真实 KANBAN.json）
node scripts/capture-board-page.mjs  # 从真机 GUI 重拍 README 配图
                #   （只截看板面板，绝不包含侧边栏的会话列表）
```

自 DSH 0.1.2-alpha.2 起，Web GUI 用浏览器会话 cookie 保护首页
（"dsh web authentication required"）；真机 GUI 脚本会自行通过 `/?token=`
握手完成认证。用 `DSH_WEB_TOKEN` 传入 `dsh web` 启动时打印的 token，或把含
`?token=...` 的完整启动 URL 作为 `DSH_GUI_URL`；未开启认证的实例无需额外配置，
脚本原样运行。DSH 0.2.x 的未认证首页返回匿名 Remote 登录页 + HTTP 401（不再
包含该文案），共享 helper 同时按 401 判定。

自 DSH 0.1.3-alpha.1 起，composer 输入框由 `<textarea>` 改为 contenteditable
div；真机脚本的定位器同时匹配两者（`textarea, [contenteditable="true"]`），
同一套脚本在 0.1.2 与 0.1.3 上都能跑。

外部插件默认不做编译期类型检查（tsdown 只转译）；`tsc --noEmit` 在 `pnpm test`
里兜底，避免"用未导入的组件/图标导致运行时崩溃"这类问题（曾因漏导入
`IconCheckOutline16` 使看板页整体崩溃）。

自 DSH 0.1.7-alpha.1 起，图标名从尺寸后缀改为笔画权重（`*Regular` = 1 px、
`*Medium` = 1.3 px），旧尺寸后缀名已移除；看板改用 `*Regular` 变体，渲染尺寸
不变（尺寸仍由各自的 artwork 默认值承载）。**客户端半区自此要求 DSH ≥ 0.1.7**
（0.2.9 起）——0.1.2–0.1.6 用 0.2.8。该下限自 0.2.10 起同时声明为对
`@deepseek-ai/dsh-client-ui-slots` 的可选 peer 依赖，区间 `>=0.1.7-rc.1`
（预发布下限不可省：`>=0.1.7` 匹配不到 `0.1.7-rc.N` 运行时）。peer 闸门本身随
**DSH 0.1.7-rc.1** 出现：从该版本起 loader 会拿运行时版本校验每个
`@deepseek-ai/dsh*` peer，不兼容就跳过该 bundle 并打印
`dsh plugin allow-version` 的具体解法（`dsh plugin add` 直接拒绝安装）——今后插件
抬高的下限会被前置拦住，而不是等到渲染时才崩。早于该闸门的运行时（直到
0.1.7-alpha.2 为止，含全部 0.1.2–0.1.6）根本不校验 peer：本插件仍会加载，崩的是
客户端半区——这正是那些版本继续用 0.2.8 的原因。

`scripts/verify-model-board.mjs` 额外验证**真实模型调用**：向 GUI 会话发一条让模型用
`board_add`/`board_list` 的指令，确认卡片写入会话 cwd 的 `KANBAN.json`、并能在看板页读到
（模型侧写入 ↔ Web 侧可见的双向闭环）。

## 许可

[MIT](LICENSE)
