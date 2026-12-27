# dsh-usage-report

把 DeepSeek Harness（DSH）的本地会话日志与 `dsh-cost-meter` 账本，变成一份 **7 页 A4、可直接打印的深度使用报告**。

它不只回答“用了多少 token、花了多少钱”，还会回看真实提问与工具调用记录，复盘任务主题、上下文开销、使用习惯、返工和可复用的 Prompt 资产。

## 报告内容

| 页 | 章节 | 内容 |
|---|---|---|
| 01 | 核心数据与成本看板 | 会话 / 人轮 / 调用规模、账本实际扣费、token 构成（缓存读取 / 新输入 / 输出）、均价、Top 1 会话、输入输出比、模型与能力调用、代码产出 |
| 02 | 时间分布与工作节律 | 每日对话轮次与费用双趋势、24 小时热力图、工作日与周末对比 |
| 03 | 主题聚类与开发演进 | AI 归类的任务领域、技术栈 Top 10、提问深度前后半段演进、未闭环事项 |
| 04 | 上下文体检与观察（TOKEN ECONOMICS · I） | >15 轮、>32K、>64K、峰值的量化记录，以及 AI 结合证据写出的判断；有具体节点时才给新会话开场白 |
| 05 | 使用习惯复盘（TOKEN ECONOMICS · II） | 议题、数量、顺序由 AI 读完当期证据后自主决定，可合并、只写一条或写“不用改” |
| 06 | 人机协作与 Prompt 资产 | 低效拉扯 / 返工复盘、专属 Prompt 模板库 |
| 07 | 总评与手写留白 | 评分、下阶段动作、可打印后手写的复盘问题 |

第 04、05 页同属第四章，因此 7 页共 6 个章节。

## 工作方式

```text
~/.dsh/sessions/**/session.v4.jsonl.zstd ─┐
                                         ├─ collect.mjs ──> metrics.json / evidence.json / evidence.md
~/.dsh/storages/cost-meter/ledger.json ──┘
                                                                      │
                                             AI 审计师阅读 evidence 后写 insights.json
                                                                      │
                                                                      ▼
                                            render.mjs ──> report.html（自包含）+ report.pdf
```

分工是硬边界：

- **`scripts/collect.mjs`**：只读本地文件、不联网，负责采集原始数据与指标，不编造归因。
- **AI 审计师**：阅读 `evidence.md` / `evidence.json` 后写出 `insights.json`，负责主题归类、上下文判断、议题结构与标题、归因与建议。
- **`scripts/render.mjs`**：校验 `insights.json` 并渲染固定 7 页 A4；自包含 HTML，内嵌 CSS 与 SVG，不依赖外网资源。

## 环境要求

- **Node.js**：本机以 v26.8.2 验证。脚本不使用任何 npm 依赖。
- **DSH 本机会话目录**：默认 `$DSH_HOME/sessions`（`DSH_HOME` 未设置时为 `~/.dsh/sessions`）。
- **dsh-cost-meter 账本**：默认 `$DSH_HOME/storages/cost-meter/ledger.json`；费用只读账本，不用价目表估算。
- **zstd CLI（可选）**：存在时优先调用；缺失时回退到 Node 内置 zstd 逐帧解压，旧版 Node 可能不支持该回退。
- **Chrome / Chromium / Edge（可选）**：仅生成 PDF 时需要；缺失时仍会生成可在浏览器打印的 `report.html`。

## 安装

把仓库放到 DSH 的 skills 目录：

```bash
git clone git@github.com:UCASRMTG5D/dsh-usage-report.git ~/.dsh/skills/dsh-usage-report
```

已存在时更新：

```bash
git -C ~/.dsh/skills/dsh-usage-report pull --ff-only
```

## 快速开始

以下命令里的 `node` 需为可用的 Node.js；若它不在当前 `PATH`，请替换为实际的 Node 可执行文件路径（例如本机为 `/opt/homebrew/bin/node`）。

### 1. 采集数据

```bash
SKILL="$HOME/.dsh/skills/dsh-usage-report"
OUT="$PWD/dsh-usage-report-2026-12-19_2026-12-25"
node "$SKILL/scripts/collect.mjs" \
  --from 2026-12-19 --to 2026-12-25 --tz Asia/Shanghai --out "$OUT"
```

- 不传 `--from` / `--to` 时，默认统计**本地时区最近 7 个完整自然日**（昨天往前 6 天，含首尾），不使用当天。
- 时区优先级：`--tz` → `REPORT_TZ` → 系统时区。
- 运行前请确认账本存在；缺失或损坏时脚本会以退出码 2 退出并提示路径。

### 2. 让 AI 审计师写 `insights.json`

把 `$OUT/evidence.md`（需要精确原话时用 `evidence.json`）和 `metrics.json` 交给 AI，让它按 [SKILL.md](SKILL.md) 与 [references/insights.schema.json](references/insights.schema.json) 生成 `$OUT/insights.json`（`version: 2`）。

没有 `insights.json` 时 `render.mjs` 只能渲染带“待审计”占位的数据骨架，**不算正式报告**。

> 隐私提示：`evidence.json` / `evidence.md` 包含原始提问与项目路径，分享或上传前请自行检查。`output/` 目录因包含真实会话数据已被 `.gitignore` 排除。

### 3. 渲染报告

```bash
node "$SKILL/scripts/render.mjs" \
  --metrics "$OUT/metrics.json" \
  --insights "$OUT/insights.json" \
  --out "$OUT" --pdf
```

产出 `$OUT/report.html`；本机找到 Chrome / Chromium / Edge 时同时产出 `$OUT/report.pdf`。若未自动生成 PDF，用浏览器打开 `report.html`，设置 A4、边距无、开启背景图形后打印为 PDF，或设置环境变量 `CHROME_PATH` 指向浏览器可执行文件后重跑。

## 命令行参考

### `scripts/collect.mjs`

| 参数 | 说明 |
|---|---|
| `--from YYYY-MM-DD` | 起始日（含）；省略时为 `to` 往前 6 天 |
| `--to YYYY-MM-DD` | 结束日（含）；省略时为报告时区的昨天 |
| `--tz <IANA 时区>` | 报告日界与时区，如 `Asia/Shanghai` |
| `--sessions-dir <dir>` | DSH 会话目录 |
| `--ledger <file>` | cost-meter 账本路径 |
| `--out <dir>` | 输出目录，默认 `./dsh-usage-report-<from>_<to>` |
| `--exclude-session <id>` | 排除一个会话，可重复 |
| `--include-current` | 不自动跳过当前生成报告的会话 |
| `--max-evidence-chars <n>` | `evidence.json` 中每条提问保留的最大字符数，默认 2000 |
| `-h`, `--help` | 显示帮助 |

说明：当环境变量 `DSH_SESSION_ID` 存在时，默认排除当前正在生成报告的会话；只有用户明确要求把当前会话计入时才使用 `--include-current`，并在口径中写明。

### `scripts/render.mjs`

| 参数 | 说明 |
|---|---|
| `--metrics <file>` | 必填，`collect.mjs` 产出的 `metrics.json` |
| `--insights <file>` | AI 写出的 `insights.json`；缺省时渲染数据骨架（仅用于预览） |
| `--out <dir>` | 输出目录，默认与 `metrics.json` 同目录 |
| `--title <text>` | 覆盖 HTML `<title>` |
| `--pdf` | 尝试调用本机 Chrome / Chromium / Edge 打印 `report.pdf`；失败只警告 |
| `-h`, `--help` | 显示帮助 |

`insights.json` 校验失败时脚本退出码为 2，并列出字段或 ref 错误；修正后重跑即可，无需重新采集。

## 产物说明

| 文件 | 生成者 | 说明 |
|---|---|---|
| `metrics.json` | `collect.mjs` | 机器可读指标：口径、总计、账本对账、模型明细、时间分布、Prompt 演进、上下文体检、健康度、会话摘要 |
| `evidence.json` | `collect.mjs` | 给 AI 审计师的证据：会话索引、每轮提问时间线、模型、工具失败、非正常结束、未完成 todo、重点写入等 |
| `evidence.md` | `collect.mjs` | 同一份证据的易读摘要与异常语义分组，便于直接阅读或交给 AI |
| `insights.json` | AI 审计师 | 语义分析与自主议题（schema v2），由 `render.mjs` 校验 |
| `report.html` | `render.mjs` | 自包含的 7 页 A4 报告，可直接在浏览器查看或打印 |
| `report.pdf` | `render.mjs --pdf` | 本机浏览器打印的 PDF（需要 Chrome / Chromium / Edge） |

仓库当前不包含上述生成产物；`output/` 目录仅在本机保留生成产物（例如 2026-12-19 至 2026-12-25 的样例），并被 `.gitignore` 排除。

## 口径速查

- **活跃会话**：范围内有 DSH 消息的会话。**人轮**：范围内 `user/message` 且 `source.kind=user` 的消息数（系统提醒、工具结果不算）。
- **费用**：金额来自本机 `dsh-cost-meter` 账本。主口径 `apiCostCny`（`totals.cost.total`）是 API 按量实际扣费；`costCny` 为含 Plan 等值的口径（`totals.cost.withPlan`）。账本按当时用量与单价记账，不是厂商发票。
- **账本粒度**：只有会话 / 日 / 模型粒度，不能把金额拆到单轮或单次请求；请不要在 `insights.json` 里写“这一轮花了 ¥X”。
- **对账**：`ledger.sessionsMatched` 为日志与账本匹配的会话数；`sessionsMissing` 为日志有、账本无的会话（费用按 ¥0 计）；`ledgerOnlySessions` 为账本有、日志无的会话；`ledger.outOfScopeApiCny` 为同日期账本中未纳入本报告的会话费用。
- **Token**：`input`（输入总量）= `inputTokens + cacheRead + cacheWrite`；`output` = `outputTokens`，已包含思考 Token（`reasoningTokens` 是其中子集，不再另加）。缓存命中率 = `cacheRead / promptTokens`。
- **上下文阈值**：`>32K` / `>64K` 指单次 assistant 请求的输入总量（含缓存读取）严格超过 32,768 / 65,536 token 的调用数，不是会话总量。`>15 轮` 按会话截至期末的全期人轮计算，跨期会话不会只按范围内轮数重算。
- **模型与能力**：模型名、思考型调用次数与耗时可测时长均来自日志真实记录，不把思考调用等同于某个特定模型；思考耗时只统计 stream 中完整 reasoning block 的时长，不是端到端延迟。
- **代码与工具**：代码块指助手文本中的围栏代码块；`write` / `edit` / `patch` 工具调用另计，不能直接当年终代码量。搜索只数工具调用，不含 provider 未暴露的模型内置搜索。
- **健康度**：`turnErrorList` / `toolFailureList` 是按错误码与报错文本规则做的启发式分组，只用于计数与定位；引用前应回看对应会话与原始样例，外部服务故障（限流、5xx、流中断、模型停用等）不应算成用户习惯问题。

## `insights.json`（v2）要点

新报告请写 `version: 2`，结构以 [references/insights.schema.json](references/insights.schema.json) 为准：

- 必填顶层字段：`version`、`headline`、`verdict`、`themes`、`techStack`、`promptEvolution`、`openLoops`、`economics`、`rework`、`promptLibrary`、`actions`。
- `economics.context.headline` 必填：这是第 04 页的主标题，由 AI 根据当期证据拟定。`context` 下可选 `intro`、`stats`、`cuts`、`metrics` 等。
- `economics.practices` 为 0–6 项自主议题，每项只强制 `headline`，其余（`title`、`tag`、`intro`、`stats`、`cases`、`actions`、`action`、`note` 等）按需填写；没有证据就不写或写“不用改”。第 04、05 页没有必须写满四个“漏水项”的固定槽位。
- 主要上限：`themes` 1–5、`techStack` ≤10、`openLoops` ≤4、`rework` ≤2、`promptLibrary` 2–3 个、`actions` 1–3、`practices` ≤6、`cuts` ≤4；每项 `stats` ≤4、`cases` ≤3、`actions` ≤3。
- 所有 `S<n>` 引用必须是当期存在的会话（`render.mjs` 会校验）；`S1` 是按账本费用降序排第一的会话，每份报告重新编号。`rework[].original` 必须是 `evidence` 中出现过的真实原话节选，不能改写或编造。
- 旧版 `version: 1`（`contextAudit` + `modelAudit` / `feedingAudit` / `outputAudit` / `cacheAudit`）仍可被 `render.mjs` 兼容渲染，但不再推荐用于新报告。

详细写法、好坏示例与自检步骤见 [SKILL.md](SKILL.md) 第 3 节。

## 目录结构

```text
dsh-usage-report/
├── SKILL.md                          # 技能说明：完整流程、口径、审计写法与维护约定
├── README.md                         # 本文件
├── scripts/
│   ├── collect.mjs                   # 只读本地日志与账本 → metrics / evidence
│   └── render.mjs                    # metrics + insights → 自包含 HTML / PDF
├── references/
│   └── insights.schema.json          # insights.json v2 的结构定义（兼容 v1）
└── output/                           # 生成产物（含真实数据，已被 git 忽略）
```

## 开发与维护

- 仅当改动脚本时才需要语法检查：

  ```bash
  node --check scripts/collect.mjs && node --check scripts/render.mjs
  ```

- `ledger.json` 由 `dsh-cost-meter` 插件维护，本技能只读，不要修改。补跑同一日期范围可刷新账本数据，但不要改写已交付的历史报告文件。
- 改完 `insights.json` 只需重跑 `render.mjs`，不必重新 `collect`；只有原始数据或账本变化时才重新采集。
- 页面是固定 7 张 A4（`@page A4; margin:0`，`.sheet` 固定高度且 `overflow:hidden`）。文案过长会被裁掉而不是自动续页；溢出时请压缩文字或减少条目，不要靠缩小字号硬塞。
- 版式在 `scripts/render.mjs` 的 CSS 与 `sheet1`–`sheet7` 中；第四章的自主化排版位于 `Chapter 4 building blocks` 区域。修改后请用样例与另一日期范围各回归一遍。
- `.gitignore` 排除了 `output/`（真实报告数据）、`交接文档-*.md`（内部工作笔记）以及系统垃圾文件。

## 排障

| 现象 | 处理 |
|---|---|
| 提示 `cost-meter 账本不存在` 或解析失败 | 确认已启用 `dsh-cost-meter` 插件、默认账本位于 `$DSH_HOME/storages/cost-meter/ledger.json`，或用 `--ledger` 指定其他副本；不要自己编造金额 |
| 提示会话目录不存在 | 检查 `$DSH_HOME/sessions` / `~/.dsh/sessions`，或用 `--sessions-dir` 指定 |
| 报告里没有当前会话 | 默认按 `DSH_SESSION_ID` 跳过当前生成报告的会话；确需计入时加 `--include-current` 并在口径中注明 |
| `PDF 未生成` | 设置 `CHROME_PATH` 指向 Chrome / Chromium / Edge，或用浏览器打开 `report.html` 手动打印（A4、边距无、背景图形开启） |
| 提示 metrics 缺少异常语义分组 | `metrics.json` 由旧版 `collect.mjs` 生成，重新采集后再审计 |
| `insights.json 校验失败` | 按报错修正字段或 `S<n>` 引用（对照 schema），再重跑 `render.mjs` |
| 解压 `.zstd` 失败 | 安装 `zstd` CLI，或使用支持 `zlib.zstdDecompressSync` 的较新 Node.js |
| 报告文字被裁切 | 固定页高不会自动续页，精简过长文案或减少条目后重新渲染 |
