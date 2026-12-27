---
name: dsh-usage-report
description: 生成指定日期范围内的 DeepSeek Harness 使用报告：读取本地 session 日志与 dsh-cost-meter 账本，产出用量/真实扣费/时间分布数据，由 AI 审计师做语义复盘，最后渲染成 7 页 A4 可打印 HTML/PDF（含图表、上下文体检与由 AI 自主选题的使用习惯复盘、Prompt 模板与手写复盘区）。当用户说“DSH 使用报告”“用量报告”“消耗报告”“token 成本报告”“对话复盘”“usage report”“看看这个月用了多少 token”“生成周报/月报”或指定日期范围要求分析 DSH 会话时使用。不用于查询其他产品、云账单或实时账户余额。
---

# DSH 使用报告

把本机 `~/.dsh/sessions/**/session.v4.jsonl.zstd` 与 `dsh-cost-meter` 账本记录变成一份可直接打印的深度复盘。报告默认 7 页 A4，结构与用户需求一一对应：

1. **核心数据与成本看板**：规模、账本实际扣费、token 构成（缓存读取/新输入/输出）、均价、Top 1 会话、输入输出比、模型与能力调用、代码产出。
2. **时间节律**：每日对话/费用双趋势、24 小时热力图、工作日与周末对比。
3. **主题与演进**：任务领域占比、技术栈 Top 10、提问深度前后半段演进、未闭环事项。
4. **上下文体检与观察**（TOKEN ECONOMICS · I）：>15 轮、>32K、>64K、峰值的固定量化记录 + AI 自己写的本页判断；需要时再给具体会话的切分点与开场白。
5. **使用习惯复盘**（TOKEN ECONOMICS · II）：**议题由 AI 自主决定**——小标题、数量、顺序、取舍都来自当期证据。模型选型、代码投喂、整文件重写、缓存前缀、工具调用卫生、异常归因等只是候选素材，不是必选槽位；可以合并、只写一条、写“不用改”，没有问题就不硬凑。
6. **Prompt 资产**：返工改写、2–3 个专属模板。
7. **总评与手写留白**：评分、下阶段动作、6 个留白问题。

**分工是硬边界：脚本只负责数和版式；主题归类、上下文判断、议题结构与标题、归因与建议必须由你读了 evidence 后写 `insights.json`。** 第 4–5 页的框架不是模板填空：先读完逐轮证据，再决定这一期值得讲什么、分几节、每节叫什么。只渲染数据骨架不算完成任务。

## 0. 不变量

- **金额来自本机 `dsh-cost-meter` 账本（`$DSH_HOME/storages/cost-meter/ledger.json`），主口径是 API 按量实际扣费 `apiCostCny`，同时给出含 Plan 等值的 `costCny`。** 账本只有会话/日/模型粒度，不能把金额拆到单轮或单次请求。不要用价目表估算代替账本；账本缺失时脚本会报错，按第 2 节排查。
- 只读本地 `session.v4.jsonl.zstd`；脚本不联网。原始提问会进入 evidence，共享或上传报告前提醒用户检查隐私。
- 默认跳过当前生成报告的会话（环境变量 `DSH_SESSION_ID`）。`--include-current` 仅用于用户明确要求把当前会话也算进去；要把排除情况写进口径。
- 所有结论引用当期 `S<n>` 会话。`S1` 是按账本费用降序排第一的会话，不是固定会话 id；每份报告重新编号。`render.mjs` 会检查 ref 是否存在，但检查不了你的归因是否虚构。
- 用户说的“DeepSeek-V3 vs R1”是产品需求；**日志里是什么模型就写什么模型**。展示真实模型名、思考型调用次数与思考耗时，不要硬造 V3/R1 占比或把思考调用都叫 R1。
- 上下文“长”不等于“浪费”。只有在话题切换、交接落盘、需求换阶段等节点才建议新开会话；不要机械按 token 数一刀切。
- 篇幅要短。七个 sheet 高度固定；超出的内容会被裁掉而不是自动续页。

## 1. 确认范围与输出目录

- 未指定日期：默认**本地时区最近 7 个完整自然日**（昨天往前 6 天，含首尾）。不要用今天作为结束日，除非用户明确要含今天，并标明当天不完整。
- 指定“上周/本月/最近 7 天”等模糊表述：换算成 `YYYY-MM-DD`，说明解释（如“按完整自然日，取 12-19 至 12-25”）；只有影响结果时才反问。
- 时区：`--tz` 优先，其次 `REPORT_TZ`，再其次系统时区。跨时区用户要明确；默认示例用 `Asia/Shanghai`。
- 报告写入用户可找到的目录。建议 `OUT="$PWD/dsh-usage-report-<from>_<to>"`，所有产物都在里面。
- 开始前检查 `$DSH_HOME/sessions`（默认 `~/.dsh/sessions`）存在；不在时用 `--sessions-dir` 或在报错中说明期望目录。

## 2. 采集数据

```bash
SKILL="$HOME/.dsh/skills/dsh-usage-report"
OUT="$PWD/dsh-usage-report-2026-12-19_2026-12-25"
node "$SKILL/scripts/collect.mjs" \
  --from 2026-12-19 --to 2026-12-25 --tz Asia/Shanghai --out "$OUT"
```

常用参数：`--sessions-dir <dir>`、`--ledger <file>`（默认 `$DSH_HOME/storages/cost-meter/ledger.json`，`DSH_HOME` 未设时为 `~/.dsh`）、`--exclude-session <id>`（可重复）、`--include-current`、`--max-evidence-chars <n>`（默认 2000，每条提问的 evidence 截断长度）、`--help`。

产出：
- `metrics.json`：口径、总计、`ledger` 对账（覆盖、缺失/仅账本会话、账本模型）、模型明细、时间分布、prompt 演进、上下文体检、健康度、会话摘要。
- `evidence.json`：`sessions[].turnDetails` 全部提问时间线、模型、工具失败、未完成 todo、重点写入、header 变更等；`ref`/`id`/`title`/`cwd` 对应关系。
- `evidence.md`：同一份证据的易读版：各节摘要 + 重点会话逐轮提问 + 全部会话首条提问 + 复算口径。

健康度里有两组新增的**异常语义分组**（`metrics.health.turnErrorList` / `toolFailureList`，以及每会话的 `turnErrorKinds` / `toolFailureKinds`、每轮的 `completedGroup` / `completedCode`），用来把 40 次“非正常结束”和上百次“工具失败”从一串原始计数变成可以分账的类别：

- `turnErrorList`：按语义组汇总 `turn/end` 的非正常结束，如 `context_overflow`（真正与上下文相关）、`rate_limit`（免费额度 / 限流）、`upstream_404` / `upstream_5xx` / `upstream_other` / `stream_cut`（上游与服务侧）、`auth`、`model_unavailable`（410 停用）、`max_tokens`、`user_aborted` / `aborted_other`、`blocked`、`client_error`、`transport`、`provider_config`、`other`。每组带次数、涉及的会话、错误码明细与样例消息。
- `toolFailureList`：按失败类别汇总被标记失败的工具结果，如 `missing_required_argument`、`unknown_tool`（常是把 bash 写成 shell）、`unknown_mcp_tool`、`edit_context_mismatch`、`patch_error`、`invalid_escalation_args`、`path_or_format_unreadable`、`search_path_error`、`redirect_limit`、`code_exception`、`code_timeout`、`app_or_permission`、`model_lacks_image_input`、`memory_scope_rejected`、`tool_aborted`、`other`。每类带次数、涉及工具与会话、样例。

这两组是**脚本按错误码 / 报错文本规则做的启发式归类**，只用于计数与定位线索：引用某组数字前回看对应会话与样例；不要把外部服务故障（限流、404/5xx、流中断、模型停用）算成用户的习惯问题。日志没有“用户手动重试 / 切换模型”这类事件，别编造。若 `metrics.json` 来自旧版 collect（没有这两组字段），重跑一次 collect 或只做定性描述，不要编分布数字。

运行环境：Node.js（本机 v26 验证；若 `zstd` CLI 缺失则走 Node zstd API 回退，旧版 Node 可能不支持）。PDF 还需 Chrome/Chromium 或 Edge；否则在浏览器里打印 `report.html`。脚本不依赖 npm 包。

采集后用脚本打印的账本覆盖和 `meta` 值核对：`readErrors` 是否为空、`ledger.sessionsMatched`/`sessionsMissing`/`sessionsLedgerOnly`、`ledger.daysCovered`/`dayCount`、`meta.currentSessionSkipped` 是否正确。如有 `readErrors`，在报告口径中明确；如有 `missingSessions` 或 `ledgerOnlySessions`，要在报告里点明账本覆盖范围，不要静默忽略。

### 账本来源（运行前检查）

`collect.mjs` 默认读取 `$DSH_HOME/storages/cost-meter/ledger.json`（`DSH_HOME` 未设时为 `~/.dsh`）。这是 DSH 的 `dsh-cost-meter` 插件账本：按上报用量与当时单价记账，`days[].apiCostCny` 是 API 按量扣费，`days[].costCny` 是含 Plan 等值的金额。它不是厂商发票，也不是价目表估算。

- 账本缺失或 JSON 损坏：`collect.mjs` 会退出 2 并提示路径。先确认 `dsh-cost-meter` 插件已启用、`~/.dsh/storages/cost-meter/ledger.json` 存在；可用 `--ledger` 指向其它副本。不要自己编造金额，也不要退回价目表估算。
- 账本按自然日汇总，日期键为 `YYYY-MM-DD`。报告范围外的会话只计入 `ledger.outOfScopeApiCny`，不混进 totals。
- 账本粒度只有会话 / 日 / 模型：`sessionSummaries[].cost`、`modelBreakdown[].cost`、`daily[].cost` 都是记账金额，不存在单轮成本；insights 里不要写“这一轮花了 ¥X”，也不要按 token 拆费用。
- `ledger.sessionsMissing` 是日志里有、账本里没有的会话（费用按 ¥0 计）；`ledger.ledgerOnlySessions` 是账本有、日志没有的会话（在 `ledger.ledgerOnlySessions` 单列）。`ledger.ledgerCalls` 可能高于日志识别到的 assistant 调用数——多出的是搜索、标题生成等内部调用，`ledger.models` 可见；第 1 页和第 7 页会展示这组对账。

### 口径速查

- 活跃会话 = 范围内有 DSH 消息的会话；人轮 = `user/message` 且 `source.kind=user` 的消息数（系统提醒、工具结果不算）。
- 金额：`totals.cost.total` = 纳入报告会话的 `apiCostCny` 合计；`withPlan` = 对应 `costCny` 合计；`ledger.rangeApiCny` = 账本同日期全部会话合计，可大于 `total`（差额是 `outOfScope`）。`modelBreakdown[].cost` 是模型粒度的账本费用；`ledgerMatched=false` 的模型在报告里显示“账本无记录”。`totals.avgCostPerCall` 按 `totals.calls` 均摊，`avgCostPerTurn` 按人轮均摊。
- `input` = `inputTokens + cacheRead + cacheWrite`；`output` = `outputTokens`，含思考 Token（reasoning 是 output 的子集，不另加）；`cacheHitRate` = cacheRead / prompt token。
- `>32K`/`>64K` = 单次 assistant 请求的输入总量（含缓存读取）严格超过 32,768 / 65,536 token 的调用数；`>15 轮` 按会话截至期末的全期人轮数严格大于 15，跨期间会话不“洗白”。
- 模型占比看 `modelBreakdown`；思考型调用看 `thinking` / `reasoningCalls`；`reasoningDurationMs` 只计 stream 中完整 reasoning block 的时长，是思考流耗时，不是端到端延迟。
- 搜索 = `web_search` 等工具调用；网页抓取另计 `web_fetch`；不含 provider 未暴露的模型内置搜索。附件 = 用户消息上的附件数量。
- 代码 = 助手 text block 里的 ``` / ~~~ 围栏代码块；`write`/`edit`/`patch` 工具调用另算。`writeLines`/`writeChars` 是写入工具参数行数与字符数，不能直接当年终代码量。
- `health.headerChanges` 是 event 原因为 `change` 的次数（前缀扰动信号）；`failedTools` 是工具结果标记失败/报错；`turnErrors` 是非正常 turn 结束；`incompleteTodos` 是最后一次 todo 快照里的未完成项。缓存也可能因 TTL/客户端重写失效，不要只凭 hit rate 下结论。

## 3. AI 审计：写 `insights.json`

先读 `$OUT/metrics.json`（至少 `meta`、`totals`、`ledger`、`context`、`promptEvolution`、`modelBreakdown`、`health`），再读 `$OUT/evidence.md` 的逐轮提问和重点会话。要引用原话时从 `evidence.json` 的 `turnDetails[].text` 取**精确子串**；很长时可用 `--max-evidence-chars` 重采而不是猜。数据读取优先级：结论用 metrics 的数，因果与具体节点用 evidence 的文本。

`insights.json` 的结构以 `references/insights.schema.json` 为准，新报告写 `version: 2`。先写 JSON，再让 `render.mjs` 校验。页面上限：主题 ≤5、技术栈 ≤10、未闭环 ≤4、上下文 `economics.context.cuts` ≤4、上下文 `stats` ≤4、习惯议题 `economics.practices` ≤6（每项 `stats` ≤4、`cases` ≤3、`actions` ≤3）、返工 ≤2、Prompt 模板 ≤3、总评动作 ≤3；超出的字段会被截断。

> **v1 旧文件仍能渲染**：带 `contextAudit` + `modelAudit/feedingAudit/outputAudit/cacheAudit` 的 `version: 1` 文件会被 `render.mjs` 自动按旧四项固定主题转成新排版（不报错），但那是兼容路径，不要在新报告里用。

### 3.1 必须交付的字段与写法

- `headline`：一句话结论（封面和末页都会出现）。
- `verdict.score`：0–100；`summary` 写 2–3 句评分依据（省在哪、漏在哪、先改什么）。`grade` 可选。不要用“表现优秀”这类无依据评价。
- `timeNote`：可选；解释峰谷、工作日/周末或最忙/最贵日，引用真实日期与数值。
- `themes`（1–5）：核心领域。把当期的会话/人轮归到主领域，**share 合计 100**；在 `description` 说明计法（例如“按 83 人轮归类”）。给出 1–3 个代表性 `evidence` ref。不要只复述 title，应写出任务对象和推进结果。样本参考：驱动与扫描 41%、下载工具 31%、模型与 API 22%、系统清理 6%（合计 100%）。
- `techStack`（≤10）：结合任务、项目名、工具调用提取真正反复出现的栈或技术对象；`name` 写全（如 `Swift / SwiftUI`），`note` 可写一行角色。不要拿模型名充数。
- `promptEvolution`：必须读 `metrics.promptEvolution` 的早/晚半段（`midpointDate`、avgChars、avgContextTokens、avgFences、avgAttachments）再写 `verdict`，并用具体提问举例；`early`/`late`/`advice` 可选。
- `openLoops`（≤4）：从失败工具、非正常结束、未完成 todo 中**语义核验**后挑真正未闭环的事项。区分“确定未完成”与“日志只到一半、可能只是没记收尾”；用 `status` 写“待验证/待确认/待核对”。`detail` 写事实和证据，`next` 写最小验证动作。
- `rework`（≤2）：找需求反复、同句重发、指代失效、目标混杂的拉扯；`original` 必须是 `evidence` 中真实出现的短引语（可节选），`better` 写成一步到位的可执行 Prompt，`why` 可选解释返工机制，`evidence` 放 ref。
- `promptLibrary`（2–3）：从高信号提问与返工教训提炼专属模板，必须有 `name`、适用时机 `when`、带 `[占位符]` 的 `template`、`why`（为什么省 token/少返工）、`evidence`。模板里写清目标、约束、验收、输出格式；不是通用“请帮我看看”。
- `actions`（1–3）：下阶段核心动作，必须含 `action`（短标题）、`detail`（具体做到什么程度）、`impact`（量化/可验收）。不要写无法验证的“提高意识”。
- `handwritePrompts`：可选 6 条 A4 留白区的引导问题；不写会补默认。

### 3.1.1 第四章（第 4–5 页）：`economics` —— 你读完证据后自己搭框架

**唯一硬要求**是第 4 页的 `economics.context.headline`（本页主标题）。其余一切由你决定：第 5 页主标题与副标题（`headline` / `sub`）、开头总览（`intro`）、议题数量（`practices` 0–6，按重要性排序）、每个议题的名字（`title`）、标签（`tag`）、判断（`headline`）、正文（`intro`）、强调数字（`stats`）、案例（`cases`）、动作（`actions` / `action`）、注记（`note`）。第 4 页的 `intro`、`stats`、`cuts`、`note` 和 `metrics` 同样全部可选。**只有证据撑得住的才写；不成立的议题不要写，更不要为了凑满四张卡把它包装成问题。**

写法与边界：

1. **先分类再定议题。** 读完逐轮时间线、工具失败分组、探索性数字（付费集中在哪些会话、失败由谁造成、哪些看似问题其实健康），把素材分成“值得优先处理 / 值得提一次 / 确认没问题不用改（放心项）/ 不是用户习惯问题（外部故障、产品侧）”。外部服务错误只用于解释账单与异常分布，不算用户习惯议题；但如果某类外部错误是用户选择造成的（如明知免费额度不稳仍把整段工作放在免费路由），可以写，并给出具体证据。
2. **议题是你的发现，不是旧模板的目录。** 旧版固定要求“模型选型错配 / 代码投喂 / 整文件重写 / 缓存前缀”四张卡，即使一切正常也被迫写成“漏水”。v2 里这些只是你检查过的素材：可能合并进一个议题（例如“付费集中在少数长循环”同时讲路由与循环长度），可能写成“放心项”，也可能完全不出现。也不想看到把旧标题改个说法后原样填回四张卡。
3. **标题与判断要具体到本期。** 好：“账单集中在少数长循环，工具调用比模型更该修”“不是聊得久，是单轮工具循环把上下文滚到 200K–300K”“125 次工具失败，103 次的调用本身不完整”“缓存 94.7% 与增量输出都不是本期漏洞”。坏：“上下文分析”“模型审计”“存在问题”“需要提高意识”。`headline` 看数字结论，`intro` 用 1–3 句给出机制与口径。
4. **数字只用能回溯的。** 金额只用账本 `cost` / `apiCny`（会话 / 日 / 模型粒度），不要造单轮或单次费用，不要用价目表反推可省金额；token 与调用数用 `metrics`；错误与失败分类用 `health.turnErrorList` / `toolFailureList`，引用前回看样例；引原话用 `turnDetails[].text` 的精确子串。`stats[].value` 是短字符串（“66.5%”“¥0.83”“5 个会话 · 7 次”），`label` 说它是什么，`sub` 给口径或来源。
5. **别把“没发现问题”写成问题。** 若缓存命中高、付费用的是低价模型、已有文件多用 edit/patch，就把这些写进放宽项或干脆不写，并明说“不是本期的主要矛盾”。思考型调用不要硬算成 R1，也不要把 `reasoningTokens` 的小计当成全部思考成本（很多模型上报为 0）。
6. **第 4 页 `economics.context`**：固定四项体检（>15 轮、>32K、>64K、峰值）仍由脚本按 `metrics.context` 渲染在顶部，这份记录删不掉；`metrics` 可改选最多 4 个你更想强调的硬指标 token（`ctx.over15/over32/over64/peak`、`cache.hit/read`、`health.failedTools/turnErrors/headerChanges`、`tools.write/output/edit/ask`、`model.paid`），值始终由脚本取数。你要写的是判断：这些数字该被怎样理解，“长上下文有没有被浪费”。`stats` 是 1–4 个你从证据中提炼的关键数字卡。
7. **`cuts` 是机会不是义务**：0–4 条，只在有具体节点值得说时写。`kind` 默认 `new-chat`，需要 `ref`（强烈建议）、`node`（“第 N 轮后 / 下一次做什么之前”）、`why`（token / 调用 / 话题切换证据）、`newChatPrompt`（可独立粘贴：目标、已知事实、范围 / 行号、验收、禁止重走的路）；若结论是“不必新开，但要换做法”，用 `kind: "reuse"`，`newChatPrompt` 写成在原会话里该怎么说 / 怎么做，例如“单轮调用到 80 次就停下汇报”。没有值得写的新切分点就省略或写 `[]`，页面不会留下“尚无建议”的占位。
8. **版面**：脚本按你写的体量自动排成整行、两栏或三栏，并约在第 3 个议题前尝试分栏断页；但仍是两张固定高度的 A4，超出会被裁掉。第 5 页实际容量约 6,000 字（含数字、案例、注记），经验值：3 个议题每个 2 个案例 + 3 个数字卡刚好满页；要么 2 个深议题，要么 4–6 个短议题。渲染后用第 5 节的溢出测量确认，超了先删字，不要缩字号。

`economics` 字段速查（详见 schema）：

| 字段 | 位置 | 必填 | 说明 |
|---|---|---|---|
| `economics.headline` / `.sub` / `.intro` / `.note` | 第 5 页页眉与底部 | 否 | 自主拟定的主标题、副标题、开场总览、口径注记 |
| `economics.context.headline` | 第 4 页醒目判断 | **是** | 本页主标题；页面固定眉题仍为“上下文：先看事实” |
| `economics.context.intro` | 第 4 页 | 否 | 本页判断正文 |
| `economics.context.metrics[]` | 第 4 页顶部指标条 | 否 | 从固定 token 列表选 ≤4 个；省略=四项上下文体检 |
| `economics.context.stats[]{value,label,sub,tone}` | 第 4 页数字卡 | 否 | 1–4 项；tone：safe/info/warn/crit |
| `economics.context.cuts[]{ref,kind,title,node,why,newChatPrompt}` | 第 4 页处置建议 | 否 | ≤4 条；`kind` 默认 new-chat，reuse 可省略 newChatPrompt |
| `economics.practices[]{id,tag,title,headline,intro,stats,cases,actions,action,note,metrics}` | 第 5 页议题 | 每项 `headline` | 0–6 项，按重要性排序；`id` 与 `metrics` 只是数据层标识，页面不单独显示 |

**好 / 坏对照（第四章）**

- 坏：把模型选型、代码投喂、整文件重写、缓存四项原样各开一卡，即使模型只有 Flash、附件为 0、已大量使用 edit，也写“本次没有问题”；读者得到的是模板而不是判断。
- 好：只写三件——① 77% 的付费来自 4 个会话，都是同一个 Flash 在单轮里连跑 50–254 次调用（把路由与循环长度合并讲，案例给 S1 第 4 轮 254 次、S2 单轮 134 次）；② 125 次工具失败里 103 次是缺必填参数、写错工具名或路径不可读（给 S19、S27 案例与“发出前自查”的动作）；③ 放心项：缓存 94.7%、edit/patch 多于整写、无可降级的高价模型，并说明什么不用动。
- 坏：`contextAudit` 式三段话只复述“>32K 96%、>64K 66.5%”，不回答这是否浪费、该怎么改。好：指出“>15 轮只筛出 S19 一个；真正超限的是 5 个只有 1–2 人的短会话，S15 一条消息 122 次调用到 300,554，S12 为接替爆掉的 S11 而开却自己冲到 326,159”，再给 2–3 个有节点、有铺垫、可直接粘贴的开场白。
- 坏：`newChatPrompt: "继续之前的工作"`。好：写明目标、已知事实、要改的文件 / 行号、验收标准、禁止重走的排查路径，以及何时停下写交接。

### 3.2 审计步骤（按顺序做，避免凭封面数字编故事）

1. **建索引**：用 `metrics.sessionSummaries` 和 `sessions[].firstDay/lastDay` 列会话；读 `evidence.md` 的全部逐轮提问。先给每个 S 编号标一个主任务。
2. **先找钱和上下文**：按 cost/context 排 Top 5，读它们的逐轮时间线：有没有话题切换、交接、重复提示、未闭环 todo、上下文超限报错。
3. **成本与模型核对**：`modelBreakdown`、`thinking`、`ledger` 三者一起看；金额以账本 `cost` 为准（CNY），不要自算单价。`ledger.models` 里未出现在日志的模型（例如搜索/标题调用）和 `ledgerOnlySessions` 要如实说明。
4. **找具体证据**：文案里的数字、会话编号、原话都可回溯；无法确认是“日志缺失”还是“确实未完成”时写“待核对”，不要下绝对判断。
5. **搭第四章框架**：把上面分类结果落成 `economics`。先把每项发现的判断写成一句话，再决定它值不值得成为议题、该叫什么名字、要哪几个数字和一个案例；最后才填 `context` 与 `practices`。检查每个数字都能在 metrics / evidence 找到，每条“建议”都指向一个具体节点或具体动作。
6. **写并自检**：写完全部字段，再对账：主题 share 合计 100；ref 都为当期存在；不要出现“R1 占比”等没有日志证据的结论；`score` 和 `summary` 自洽；章节标题 / 议题里没有“待 AI”“待补全”之类占位。
7. **样例**：`output/2026-12-19_2026-12-25/insights.json` 是 v2 已验证的写法参考（三议题：付费集中 / 工具卫生 / 放心项），但它描述的是那一周的会话，不可复制数字和结论到别的日期。

## 4. 渲染

```bash
node "$SKILL/scripts/render.mjs" \
  --metrics "$OUT/metrics.json" \
  --insights "$OUT/insights.json" \
  --out "$OUT" --pdf
```

- 必须给 `--metrics`；`--insights` 指向已写 JSON；`--out` 默认同 metrics 目录。`--title "..."` 可覆盖 HTML title。`--pdf` 尝试本机 Chrome/Chromium/Edge 的 headless 打印，失败只在 stderr 警告；此时用浏览器打开 `report.html`，A4、边距无、背景图形开启，打印为 PDF。不要安装重依赖或启动服务器。
- 正式报告不要用“无 insights”的 fallback（页面会出现“AI 审计待补全”）。它只用于先看数据骨架。`render.mjs` 校验失败会列出字段与 ref 错误并退出 2；照 `insights.schema.json` 改。同时给了 `economics` 与旧 `*Audit` 字段时只渲染 `economics` 并给出提示；`version: 1` 的旧文件走兼容升级，不报错。
- 输出都是自包含：`report.html` 内嵌 CSS 与 SVG，不依赖外网字体/图片；改完 insights 后仅重跑 render，不要重新 collect（除非数据或账本变了）。
- 页面是 7 张固定 A4（`@page A4; margin:0`，`.sheet` 固定高度且 `overflow:hidden`）。文案过长会被裁掉而不是自动续页；宁删字，不要缩字号到不可读。文字排版目标：一页一个主题，数字优先，少用形容词。
- **第四章版面测量**（写完 `economics` 必做）：把 `report.html` 复制到临时文件，在 `</body>` 前注入一段脚本，遍历每个 `.sheet` 的直接子元素（跳过 `.folio-foot`）取 `getBoundingClientRect().bottom` 最大值，与页脚 `top` 比较；把结果写进 `<pre id="layout-report">`，用本机 Chrome `--headless=new --disable-gpu --virtual-time-budget=4000 --dump-dom file://…` 跑出并读取。`free`（页脚顶 − 内容底）≥ 0 表示未溢出；第 4、5 页建议至少留 15px 余量（渲染抗锯齿差异）。溢出了就压缩 `intro` / 删案例 / 减少议题，而不是改 CSS 字号。改完 `render.mjs` 或 insights 后都重测一次；`report.pdf` 用 PDF 阅读器或 Quartz/`qlmanage` 转图逐页检查第 4、5 页。

## 5. 交付前检查

1. `node --check scripts/collect.mjs && node --check scripts/render.mjs`（只有改脚本时才需要）。
2. 用 `json.tool` 或 Node 解析 `metrics.json`、`insights.json`；render 退出码为 0。`report.html` 不应含“待 AI 审计/待补全”占位（除非明确只交数据骨架）。
3. 核对报告首尾：日期、时区、7 天，扫描文件数、排除会话数、账本覆盖（`ledger.sessionsMatched`/`dayCount`）、账本路径与生成时间。若 `sessionsMissing` 或 `ledgerOnlySessions` 非空，要在审计/交付里点明，不能隐藏。
4. 如果生成了 PDF：应为 **7 页**，逐页检查没有文字被截、卡片悬空或留白异常；可用系统预览/截图或 `qlmanage` 查看。若没有检查工具，至少对 HTML 做一遍 browser 打印预览并把这点如实说明。
5. 验收 JSON 的 ref 均存在、主题 share 合计 100、各项不超上限、原话为真实节选；不要只检查“能渲染”。
6. 交付时给出最重要的 1–2 个文件链接（`report.pdf`/`report.html`），一句话概括核心结论与口径限制。调用 `present` 只用于用户确实需要单独打开的最终文件（HTML/PDF），不要因为脚本存在就 present 整个文件夹。

## 6. 目录与维护

```
dsh-usage-report/
├── SKILL.md
├── scripts/
│   ├── collect.mjs      # 只读本地日志 → metrics/evidence
│   └── render.mjs       # metrics + insights → 自包含 HTML/PDF
├── references/
│   └── insights.schema.json
└── output/              # 已验证样例（2026-12-19 至 2026-12-25）
```

- 账本 `ledger.json` 由 `dsh-cost-meter` 插件维护，本 skill 只读，不要修改；账本格式变化时按 `metrics.ledger` 的字段适配 `loadLedger` 并回归。补跑同一日期范围可刷新账本数据，不要改历史报告文件。
- 模型/渠道名：`ledger.models[].model` 是去掉 provider 前缀后的模型名。新模型出现时无需维护价格表；看 `ledger.models`（含 `loggedCalls` vs `ledgerCalls`）确认是否在账本中，以及在 `modelBreakdown` 里的费用。
- 版式调整：改 `render.mjs` 的 `CSS` / `sheetN`（第四章在“Chapter 4 building blocks”区：`METRIC_DEFS`、`metricBand`、`statRow`、`cutCard`、`sheet4`、`practiceCard`、`practiceLayout`、`sheet5`），不可改变指标口径。修改后用样例回归，再跑一份不同的日期验证（日期和 S ref 会变化）。`practiceLayout` 按每项估算字数决定整行 / 两栏 / 三栏，并在约第 3 项前插入 `pg-break` 虚线提示分栏；它只是排版启发式，不改变你写的顺序与内容。
- 常用自检命令：`node scripts/collect.mjs --help`、`node scripts/render.mjs --help`；在没有 insights 时 render 会生成数据骨架，不是正式交付。
