#!/usr/bin/env node
/**
 * Render a print-first DSH usage report from metrics.json + insights.json.
 * No dependencies; all CSS and SVG are embedded for offline use.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(__dirname, '..');
const PAGE_COUNT = 7;

function usage() {
  return `用法: node render.mjs --metrics <metrics.json> --insights <insights.json> --out <dir> [--title "..."]

生成自包含的 report.html（A4 打印样式、内嵌 SVG 图表、无外部资源）。
  --metrics <file>    collect.mjs 产出的 metrics.json
  --insights <file>   AI 审计师产出的 insights.json
  --out <dir>         输出目录（默认与 metrics 同目录）
  --title <text>      覆盖报告标题
  --pdf               尝试用本机 Chrome/Chromium 打印 report.pdf；失败只警告
  -h, --help          显示帮助

不提供 insights.json 时仍可渲染数据骨架；AI 章节会显示“待审计”占位，鼓励补全 insights 后重渲染。
`;
}

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function nl2br(v) { return esc(v).replace(/\r?\n/g, '<br>'); }
function isStr(v) { return typeof v === 'string' && v.trim().length > 0; }
function arr(v) { return Array.isArray(v) ? v : []; }
function num(v, d = 0) { return Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
function compact(v) {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2)}亿`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return num(n);
}
function shortCompact(v) {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return num(n);
}
function money(v) {
  const n = Number(v) || 0;
  if (n === 0) return '¥0.00';
  if (Math.abs(n) < 0.01) return `¥${n.toFixed(4)}`;
  return '¥' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function moneyShort(v) {
  const n = Number(v) || 0;
  if (n >= 100) return `¥${n.toFixed(0)}`;
  if (n >= 10) return `¥${n.toFixed(1)}`;
  return `¥${n.toFixed(2)}`;
}
function pct(v, d = 1) { return `${((Number(v) || 0) * 100).toFixed(d)}%`; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, Number(v) || 0)); }
function shortDate(dateStr) {
  const [, m, d] = String(dateStr || '').split('-');
  return m && d ? `${Number(m)}/${Number(d)}` : String(dateStr || '');
}
function dotDate(dateStr) { return String(dateStr || '').replaceAll('-', '.'); }

const sessionById = new Map();
function sessionMapFromMetrics(metrics) {
  sessionById.clear();
  for (const s of arr(metrics.sessionSummaries)) sessionById.set(s.ref, s);
  return sessionById;
}
function refChips(refs, max = 6) {
  const list = arr(refs).filter(Boolean).map(String);
  if (!list.length) return '';
  const shown = list.slice(0, max).map((r) => {
    const s = sessionById.get(r);
    return `<span class="ref"${s ? ` title="${esc(s.title)}"` : ''}>${esc(r)}</span>`;
  }).join(' ');
  return `<span class="refs">${shown}${list.length > max ? ` <span class="ref-more">+${list.length - max}</span>` : ''}</span>`;
}

// Human labels for collector-side failure buckets. The counts behind them are
// raw log facts; the labels just save the auditor from decoding error codes.
const TURN_GROUP_LABELS = {
  context_overflow: '上下文超限', rate_limit: '限流 / 免费额度耗尽', upstream_404: '上游 404',
  upstream_5xx: '上游 5xx', stream_cut: '流中断', upstream_other: '上游错误', transport: '传输失败',
  auth: '鉴权失败', model_unavailable: '模型停用（410）', provider_config: '渠道配置错误',
  client_error: '客户端请求错误', max_tokens: '达到输出上限（max-tokens）', user_aborted: '用户手动中止',
  aborted_other: '中止（连接释放等）', blocked: '被拦截', other: '其他',
};
const TOOL_KIND_LABELS = {
  missing_required_argument: '缺必填参数', invalid_arguments: '参数无效', unknown_tool: '调用了不存在的工具名',
  unknown_mcp_tool: 'MCP 工具名写错', edit_context_mismatch: 'edit 定位文本不匹配 / 未变化', patch_error: 'patch 格式错误',
  invalid_escalation_args: '权限升级参数用错', model_lacks_image_input: '当前模型不支持图片输入',
  path_or_format_unreadable: '路径不存在或格式不可读', search_path_error: '搜索路径不可读', redirect_limit: '重定向受限',
  code_exception: '代码执行异常', code_timeout: '代码执行超时', app_or_permission: '应用 / 权限问题',
  memory_scope_rejected: 'memory 作用域未授权', tool_aborted: '工具调用被中止', tool_timeout: '工具超时',
  sandbox_denied: '沙箱拒绝访问', other: '其他',
};
const TURN_GROUP_ORDER = Object.keys(TURN_GROUP_LABELS);
const TOOL_KIND_ORDER = Object.keys(TOOL_KIND_LABELS);

function validateInsights(ins, metrics) {
  const errors = [];
  const warnings = [];
  if (!ins || typeof ins !== 'object' || Array.isArray(ins)) return ['insights.json 顶层必须是对象'];
  if (ins.version !== 1 && ins.version !== 2) errors.push('version 必须为 1（旧版固定结构）或 2（economics 自主结构）');
  if (!isStr(ins.headline)) errors.push('headline 必填（一句话结论）');
  if (!ins.verdict || typeof ins.verdict !== 'object') errors.push('verdict 必填');
  else {
    if (typeof ins.verdict.score !== 'number' || ins.verdict.score < 0 || ins.verdict.score > 100) errors.push('verdict.score 必须是 0–100 的数字');
    if (!isStr(ins.verdict.summary)) errors.push('verdict.summary 必填');
  }
  const validRefs = new Set(arr(metrics.sessionSummaries).map((s) => s.ref));
  function checkRefs(v, where) {
    if (v == null) return;
    if (!Array.isArray(v)) { errors.push(`${where} 必须是会话 ref 数组，如 ["S4"]`); return; }
    for (const r of v) {
      if (typeof r !== 'string' || !/^S\d+$/.test(r)) errors.push(`${where} 的 ref「${String(r)}」格式应为 S<数字>`);
      else if (!validRefs.has(r)) errors.push(`${where} 引用了不存在的会话 ${r}`);
    }
  }
  function needArray(v, where, min = 0) {
    if (!Array.isArray(v)) { errors.push(`${where} 必须是数组`); return []; }
    if (v.length < min) warnings.push(`${where} 建议至少 ${min} 条，目前 ${v.length} 条`);
    return v;
  }
  const themes = needArray(ins.themes, 'themes', 1);
  themes.forEach((t, i) => {
    if (!isStr(t?.name)) errors.push(`themes[${i}].name 必填`);
    if (typeof t?.share !== 'number') errors.push(`themes[${i}].share 必须是数字（百分数 0–100）`);
    checkRefs(t?.evidence, `themes[${i}].evidence`);
  });
  const tech = needArray(ins.techStack, 'techStack');
  tech.forEach((t, i) => { if (!isStr(t?.name)) errors.push(`techStack[${i}].name 必填`); });
  if (!ins.promptEvolution || typeof ins.promptEvolution !== 'object') errors.push('promptEvolution 必填');
  else if (!isStr(ins.promptEvolution.verdict)) errors.push('promptEvolution.verdict 必填');
  for (const key of ['openLoops', 'rework', 'promptLibrary', 'actions']) needArray(ins[key], key);
  arr(ins.openLoops).forEach((x, i) => {
    if (!isStr(x?.title)) errors.push(`openLoops[${i}].title 必填`);
    if (!isStr(x?.detail)) errors.push(`openLoops[${i}].detail 必填`);
    checkRefs(x?.evidence, `openLoops[${i}].evidence`);
  });
  arr(ins.rework).forEach((x, i) => {
    for (const k of ['issue', 'original', 'better']) if (!isStr(x?.[k])) errors.push(`rework[${i}].${k} 必填`);
    checkRefs(x?.evidence, `rework[${i}].evidence`);
  });
  arr(ins.promptLibrary).forEach((x, i) => {
    for (const k of ['name', 'when', 'template', 'why']) if (!isStr(x?.[k])) errors.push(`promptLibrary[${i}].${k} 必填`);
    checkRefs(x?.evidence, `promptLibrary[${i}].evidence`);
  });
  arr(ins.actions).forEach((x, i) => {
    for (const k of ['action', 'detail', 'impact']) if (!isStr(x?.[k])) errors.push(`actions[${i}].${k} 必填`);
  });
  // ---- Chapter 4: AI-authored structure --------------------------------------
  // v2 lives in `economics`: a context section + a list of practice findings.
  // Legacy v1 files (contextAudit + modelAudit/feedingAudit/outputAudit/cacheAudit)
  // are still accepted and upgraded to the same shape in memory (see adoptLegacy).
  const METRIC_TOKENS = new Set([
    'ctx.over15', 'ctx.over32', 'ctx.over64', 'ctx.peak',
    'cache.hit', 'cache.read', 'health.failedTools', 'health.turnErrors', 'health.headerChanges',
    'tools.write', 'tools.output', 'tools.edit', 'tools.ask', 'model.paid',
  ]);
  function checkMetricTokens(v, where) {
    if (v == null) return;
    if (!Array.isArray(v)) { errors.push(`${where} 必须是字符串数组，如 ["ctx.over64","cache.hit"]`); return; }
    if (v.length > 4) errors.push(`${where} 最多选 4 个指标（现 ${v.length} 个）`);
    v.forEach((t, i) => {
      if (typeof t !== 'string' || !METRIC_TOKENS.has(t)) errors.push(`${where}[${i}] 未知指标 token「${String(t)}」，可用：${[...METRIC_TOKENS].join(' / ')}`);
    });
  }
  function checkStats(v, where) {
    if (v == null) return;
    if (!Array.isArray(v)) { errors.push(`${where} 必须是数组`); return; }
    if (v.length > 4) errors.push(`${where} 最多 4 项（现 ${v.length} 项）`);
    v.forEach((s, i) => {
      if (!isStr(s?.value)) errors.push(`${where}[${i}].value 必填（醒目数字，如 “66.5%” 或 “¥0.83”）`);
      if (!isStr(s?.label)) errors.push(`${where}[${i}].label 必填（这数字是什么）`);
      if (s?.sub != null && typeof s.sub !== 'string') errors.push(`${where}[${i}].sub 必须是字符串`);
      if (s?.tone != null && !['safe', 'info', 'warn', 'crit'].includes(s.tone)) errors.push(`${where}[${i}].tone 只能是 safe / info / warn / crit`);
    });
  }
  const hasEcon = ins.economics !== undefined;
  const legacyKeys = ['contextAudit', 'modelAudit', 'feedingAudit', 'outputAudit', 'cacheAudit'];
  const hasLegacy = legacyKeys.some((k) => ins[k] !== undefined);
  if (ins.version === 2 && !hasEcon) errors.push('version 为 2 时必须提供 economics（第四章自主结构）');
  if (ins.version === 1 && hasEcon) warnings.push('version 为 1 但包含 economics；新文件请写 version: 2');
  if (hasEcon && hasLegacy) warnings.push('同时提供了 economics 与旧的 *Audit 字段；渲染只使用 economics，旧字段可删除');
  if (!hasEcon && !hasLegacy) errors.push('economics 必填（第四章：economics.context + economics.practices；旧的 contextAudit 写法仍兼容）');
  if (hasEcon) {
    const e = ins.economics;
    if (!e || typeof e !== 'object' || Array.isArray(e)) errors.push('economics 必须是对象');
    else {
      if (e.headline != null && !isStr(e.headline)) errors.push('economics.headline 若提供必须是非空字符串（第 5 页主标题）');
      if (e.note != null && !isStr(e.note)) errors.push('economics.note 若提供必须是非空字符串');
      const c = e.context;
      if (!c || typeof c !== 'object' || Array.isArray(c)) errors.push('economics.context 必填（第 4 页：本期的上下文观察）');
      else {
        if (!isStr(c.headline)) errors.push('economics.context.headline 必填（本页主标题，由你根据证据定）');
        if (c.intro != null && typeof c.intro !== 'string') errors.push('economics.context.intro 必须是字符串');
        if (c.note != null && typeof c.note !== 'string') errors.push('economics.context.note 必须是字符串');
        checkMetricTokens(c.metrics, 'economics.context.metrics');
        checkStats(c.stats, 'economics.context.stats');
        if (c.cuts != null && !Array.isArray(c.cuts)) errors.push('economics.context.cuts 必须是数组（没有值得写的切分点就省略或写 []）');
        if (arr(c.cuts).length > 4) errors.push(`economics.context.cuts 最多 4 条（现 ${c.cuts.length} 条）`);
        arr(c.cuts).forEach((x, i) => {
          const where = `economics.context.cuts[${i}]`;
          if (!x || typeof x !== 'object') { errors.push(`${where} 必须是对象`); return; }
          if (!isStr(x.node)) errors.push(`${where}.node 必填（具体节点，如“第 3 轮后 / 第 4 轮做 GUI 前”）`);
          if (!isStr(x.why)) errors.push(`${where}.why 必填（具体证据与判断）`);
          const prompt = x.newChatPrompt ?? x.prompt;
          if (x.kind != null && !['new-chat', 'reuse'].includes(x.kind)) errors.push(`${where}.kind 只能是 new-chat 或 reuse`);
          if (x.kind === 'reuse') { if (prompt != null && !isStr(prompt)) errors.push(`${where}.newChatPrompt 若提供必须是非空字符串`); }
          else if (!isStr(prompt)) errors.push(`${where}.newChatPrompt 必填（可独立粘贴的开场白；只写复用策略时设 kind:"reuse" 可省略）`);
          if (x.ref != null) checkRefs([x.ref], `${where}.ref`);
          if (x.title != null && !isStr(x.title)) errors.push(`${where}.title 若提供必须是非空字符串`);
        });
      }
      if (e.practices != null && !Array.isArray(e.practices)) errors.push('economics.practices 必须是数组（可以写 []）');
      if (arr(e.practices).length > 6) errors.push(`economics.practices 最多 6 项（现 ${e.practices.length} 项）`);
      const ids = new Set();
      arr(e.practices).forEach((p, i) => {
        const where = `economics.practices[${i}]`;
        if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push(`${where} 必须是对象`); return; }
        if (p.id != null) {
          if (!/^[a-z][a-z0-9-]{0,31}$/.test(String(p.id))) errors.push(`${where}.id 应为小写字母开头的短标识（如 model-routing）`);
          else if (ids.has(p.id)) errors.push(`${where}.id「${p.id}」重复`);
          if (typeof p.id === 'string') ids.add(p.id);
        }
        if (!isStr(p.headline)) errors.push(`${where}.headline 必填（这一项的判断，不要只写“正常 / 有问题”）`);
        if (p.intro != null && typeof p.intro !== 'string') errors.push(`${where}.intro 必须是字符串`);
        if (p.note != null && typeof p.note !== 'string') errors.push(`${where}.note 必须是字符串`);
        if (p.title != null && !isStr(p.title)) errors.push(`${where}.title 若提供必须是非空字符串（议题名，自拟）`);
        if (p.tag != null && !isStr(p.tag)) errors.push(`${where}.tag 若提供必须是非空字符串（短标签）`);
        if (p.action != null && !isStr(p.action)) errors.push(`${where}.action 若提供必须是非空字符串（一句“下个周期 →”）`);
        checkMetricTokens(p.metrics, `${where}.metrics`);
        checkStats(p.stats, `${where}.stats`);
        if (p.cases != null && !Array.isArray(p.cases)) errors.push(`${where}.cases 必须是数组`);
        if (arr(p.cases).length > 3) errors.push(`${where}.cases 最多 3 条（现 ${p.cases.length} 条）`);
        arr(p.cases).forEach((c, j) => {
          if (!isStr(c?.title)) errors.push(`${where}.cases[${j}].title 必填`);
          if (!isStr(c?.detail)) errors.push(`${where}.cases[${j}].detail 必填`);
          if (c?.ref != null) checkRefs([c.ref], `${where}.cases[${j}].ref`);
          if (c?.better != null && !isStr(c.better)) errors.push(`${where}.cases[${j}].better 若提供必须是非空字符串`);
        });
        if (p.actions != null && !Array.isArray(p.actions)) errors.push(`${where}.actions 必须是字符串数组`);
        if (arr(p.actions).length > 3) errors.push(`${where}.actions 最多 3 条（现 ${p.actions.length} 条）`);
        arr(p.actions).forEach((a, j) => { if (!isStr(a)) errors.push(`${where}.actions[${j}] 必须是非空字符串`); });
      });
    }
  }
  if (hasLegacy && !hasEcon) {
    const ca = ins.contextAudit;
    if (!ca || typeof ca !== 'object') errors.push('旧版写法缺少 contextAudit；新文件请改用 economics');
    else {
      for (const k of ['headline', 'diagnosis']) if (!isStr(ca[k])) errors.push(`contextAudit.${k} 必填`);
      if (ca.cutPoints != null && !Array.isArray(ca.cutPoints)) errors.push('contextAudit.cutPoints 必须是数组');
      arr(ca.cutPoints).forEach((x, i) => {
        if (!isStr(x?.node)) errors.push(`contextAudit.cutPoints[${i}].node 必填`);
        if (!isStr(x?.why)) errors.push(`contextAudit.cutPoints[${i}].why 必填`);
        if (!isStr(x?.newChatPrompt)) errors.push(`contextAudit.cutPoints[${i}].newChatPrompt 必填`);
        if (x?.ref != null) checkRefs([x.ref], `contextAudit.cutPoints[${i}].ref`);
      });
    }
    for (const key of ['modelAudit', 'feedingAudit', 'outputAudit', 'cacheAudit']) {
      const a = ins[key];
      if (a == null) continue;
      if (typeof a !== 'object' || Array.isArray(a)) { errors.push(`${key} 必须是对象`); continue; }
      if (!isStr(a.verdict)) errors.push(`${key}.verdict 必填`);
      if (a.cases != null && !Array.isArray(a.cases)) errors.push(`${key}.cases 必须是数组`);
      arr(a.cases).forEach((c, i) => {
        if (!isStr(c?.title)) errors.push(`${key}.cases[${i}].title 必填`);
        if (!isStr(c?.detail)) errors.push(`${key}.cases[${i}].detail 必填`);
        if (c?.ref != null) checkRefs([c.ref], `${key}.cases[${i}].ref`);
      });
      if (a.advice != null && !Array.isArray(a.advice)) errors.push(`${key}.advice 必须是字符串数组`);
    }
  }
  return { errors, warnings };
}

// v1 insights (contextAudit + four fixed *Audit slots) are upgraded in memory
// to the v2 `economics` view so one set of page templates serves both.
function adoptLegacy(ins, metrics) {
  if (!ins || ins.economics || !ins.contextAudit) return ins;
  const METRIC_TOKENS = ['ctx.over15', 'ctx.over32', 'ctx.over64', 'ctx.peak', 'cache.hit', 'cache.read', 'health.failedTools', 'health.turnErrors', 'health.headerChanges', 'tools.write', 'tools.output', 'tools.edit', 'tools.ask', 'model.paid'];
  const ca = ins.contextAudit || {};
  const context = {
    headline: ca.headline || '',
    intro: ca.diagnosis || '',
    metrics: METRIC_TOKENS,
    stats: [],
    cuts: arr(ca.cutPoints).slice(0, 4).map((x) => ({ ref: x.ref, node: x.node, why: x.why, newChatPrompt: x.newChatPrompt }),
      ),
  };
  const practices = [];
  for (const key of ['modelAudit', 'feedingAudit', 'outputAudit', 'cacheAudit']) {
    const a = ins[key];
    if (!a || typeof a !== 'object') continue;
    practices.push({
      id: key.replace(/Audit$/, ''),
      headline: a.verdict || '', intro: a.evidence || '', cases: arr(a.cases),
      actions: arr(a.advice), action: isStr(a.action) ? a.action : undefined,
      legacy: true,
    });
  }
  return { ...ins, economics: { legacy: true, context, practices } };
}

function fallbackInsights(metrics) {
  const c = metrics.context || {};
  const sess = arr(metrics.sessionSummaries);
  const h = metrics.health || {};
  const loops = [];
  for (const s of sess) {
    for (const t of arr(s.incompleteTodos).slice(0, 2)) loops.push({ title: t.content, detail: `来自「${s.title}」的未完成 todo（状态：${t.status}）。`, evidence: [s.ref] });
  }
  const langs = arr(metrics.tools?.languages).slice(0, 10).map((x) => ({ name: x.lang, weight: x.blocks, note: `${x.blocks} 个代码块` }));
  return {
    version: 1,
    headline: '数据已就绪，AI 审计待补全',
    verdict: { score: null, grade: '待评', summary: '当前是仅由 metrics.json 渲染的数据骨架。请让 AI 审计师阅读 evidence.md 后写出 insights.json 并重新渲染。' },
    timeNote: '',
    themes: [{ name: '待 AI 语义归类', share: 100, description: '尚未生成 insights.json。主题聚类、提问演进和闭环判断需要 AI 阅读实际提问后再填写。', evidence: [] }],
    techStack: langs,
    promptEvolution: { verdict: '待 AI 解读', early: '—', late: '—', advice: '—' },
    openLoops: loops.slice(0, 4),
    economics: {
      headline: '待 AI 审计：这一期最值得讲的习惯问题',
      note: '当前是仅由 metrics.json 渲染的数据骨架。章节标题、分节、取舍与建议由 AI 审计师读 evidence 后写 insights.json 的 economics 决定。',
      intro: '',
      context: {
        headline: '上下文观察：待 AI 解读',
        intro: '下面四项是脚本按固定阈值取出的体检事实，不是结论。',
        metrics: ['ctx.over15', 'ctx.over32', 'ctx.over64', 'ctx.peak'],
        stats: [],
        cuts: [],
      },
      practices: [
        { title: '异常信号（待 AI 归类）', headline: `工具失败 ${num(h.failedTools)} 次、非正常结束 ${num(h.turnErrors)} 次`, intro: '这些是原始计数，不是结论。请让 AI 审计师读 evidence.md 的异常语义分组，区分用户习惯、外部服务故障与调用参数错误后再定议题。', actions: ['运行 AI 审计步骤，把最值得改的一两件事写成 economics.practices'] },
      ],
    },
    rework: [],
    promptLibrary: [],
    actions: [{ action: '运行 AI 审计步骤', detail: '把 evidence.md 交给 AI，按 references/insights.schema.json 写出 insights.json，再重跑 render.mjs。', impact: '补齐语义聚类、截断时机、案例与 Prompt 资产。' }],
    handwritePrompts: ['本周最值得保留的一个工作习惯', '最该立刻停止的一个费钱动作', '下周一准备尝试的 Prompt 改写'],
  };
}

const CSS = String.raw`
:root{
  --paper:#f6f2e9; --card:#fffdf8; --ink:#1c2c25; --muted:#657168;
  --line:#d9d4c7; --line-soft:#e8e2d5; --green:#146b50; --green-2:#2c8367;
  --green-soft:#e6f0eb; --orange:#c77735; --orange-soft:#fbefe2;
  --red:#b64e39; --red-soft:#faece6; --blue:#31627c; --blue-soft:#e7f0f4;
  --serif:"Songti SC","STSong","Noto Serif CJK SC","Source Han Serif SC",serif;
  --sans:"Avenir Next","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  --mono:"SFMono-Regular","JetBrains Mono","Menlo","Consolas","PingFang SC",monospace;
  --pad:13mm;
}
*{box-sizing:border-box}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact;background:#c5cbc5}
body{margin:0;background:#c5cbc5;color:var(--ink);font:10.5px/1.62 var(--sans);font-variant-numeric:tabular-nums}
.sheet{position:relative;width:210mm;height:297mm;margin:8mm auto;padding:11mm var(--pad) 9mm;background:var(--paper);overflow:hidden;box-shadow:0 9px 30px rgba(21,38,30,.22);display:flex;flex-direction:column;break-after:page;page-break-after:always}
.sheet:last-child{break-after:auto;page-break-after:auto}
.sheet>*{flex-shrink:0}
.mast{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1.5px solid var(--ink);padding-bottom:5px;font-size:8px;letter-spacing:.13em;text-transform:uppercase;line-height:1.4}
.mast b{letter-spacing:.16em}
.mast .mast-r{text-align:right;color:var(--muted);letter-spacing:.08em}
.cover-grid{display:grid;grid-template-columns:1.6fr .92fr;gap:10mm;align-items:end;margin-top:8mm}
.kicker{font-size:9px;letter-spacing:.16em;color:var(--green);font-weight:700}
.cover h1{font-family:var(--serif);font-weight:600;font-size:44px;line-height:1.13;letter-spacing:-.025em;margin:7px 0 8px}
.cover h1 .hl{color:var(--green);font-style:italic}
.cover .lede{margin:0;max-width:92mm;color:var(--muted);font-size:11.5px;line-height:1.75}
.period-box{border-left:2.5px solid var(--green);padding:2px 0 2px 12px;min-height:74px}
.period-box .plabel{display:block;font-size:8px;letter-spacing:.12em;color:var(--muted);text-transform:uppercase}
.period-box strong{display:block;margin-top:4px;font:600 23px/1.35 var(--sans);letter-spacing:-.02em}
.period-box p{margin:3px 0 0;color:var(--muted);font-size:9.5px}
.period-box .issue{margin-top:11px;font-size:8px;letter-spacing:.1em;color:var(--green)}
.verdict{display:grid;grid-template-columns:74px 1fr;gap:13px;align-items:center;margin-top:7mm;padding:10px 12px;border:1px solid var(--line);border-left:3px solid var(--green);background:var(--card)}
.verdict-score{text-align:center;border-right:1px solid var(--line-soft);padding-right:8px}
.verdict-score .sn{display:block;font:600 34px/1 var(--sans);letter-spacing:-.04em;color:var(--green)}
.verdict-score .sd{display:block;font-size:8px;color:var(--muted);margin-top:2px}
.verdict-score .sl{display:block;font-size:8px;margin-top:5px;color:var(--muted)}
.verdict-main .vk{font-size:8px;letter-spacing:.12em;color:var(--orange);font-weight:700}
.verdict-main h2{font:600 17px/1.35 var(--sans);letter-spacing:-.01em;margin:2px 0 3px}
.verdict-main p{margin:0;color:var(--muted);font-size:10px;line-height:1.65}
.label-row{display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid var(--line);padding-bottom:4px;margin:8mm 0 7px;font-size:9px;letter-spacing:.08em;color:var(--green);font-weight:700}
.label-row span:last-child{color:var(--muted);font-size:7.5px;letter-spacing:.12em;font-weight:500}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.kpi{background:var(--card);border:1px solid var(--line);padding:8px 10px 7px;min-height:61px}
.kpi .kl{font-size:8px;letter-spacing:.05em;color:var(--muted);white-space:nowrap}
.kpi .kv{font:600 25px/1.3 var(--sans);letter-spacing:-.035em;margin-top:1px}
.kpi .ks{font-size:8px;color:var(--muted);margin-top:1px}
.money-grid{display:grid;grid-template-columns:1.55fr .95fr;gap:6px;margin-top:6px}
.cost-main{grid-row:span 2;background:var(--card);border:1px solid var(--line);padding:10px 12px}
.ct{display:flex;justify-content:space-between;align-items:center}
.ct .cl{font-size:8px;letter-spacing:.07em;color:var(--muted)}
.chip{display:inline-block;border:1px solid var(--line);border-radius:2px;padding:1px 5px;font-size:7.5px;color:var(--muted);background:#fbf9f3;vertical-align:middle}
.chip.green{color:var(--green);border-color:#c5ddd1;background:var(--green-soft)}
.chip.orange{color:var(--orange);border-color:#edcdae;background:var(--orange-soft)}
.ctotal{font:600 38px/1.25 var(--sans);letter-spacing:-.045em;margin-top:2px}
.cost-bar{display:flex;height:7px;background:#ece8dd;margin:6px 0 5px;overflow:hidden;border-radius:2px}
.cost-bar i{display:block;height:100%}
.legend{display:flex;gap:9px;flex-wrap:wrap;font-size:8px;line-height:1.5}
.legend i{display:inline-block;width:6px;height:6px;margin-right:3px;vertical-align:middle}
.legend b{font-weight:600}
.savedline{display:flex;justify-content:space-between;gap:6px;margin-top:7px;padding-top:5px;border-top:1px dashed var(--line);font-size:8px;color:var(--muted)}
.savedline b{color:var(--green);font-size:10px}
.cost-side{display:flex;flex-direction:column;gap:6px}
.mini-stat{flex:1;background:var(--card);border:1px solid var(--line);padding:7px 10px}
.mini-stat .ml{font-size:8px;color:var(--muted)}
.mini-stat .mv{font:600 20px/1.3 var(--sans);letter-spacing:-.03em}
.mini-stat .ms{font-size:7.5px;color:var(--muted)}
.duo{display:grid;grid-template-columns:1.02fr .98fr;gap:6px;margin-top:6px}
.panel{background:var(--card);border:1px solid var(--line);padding:9px 11px}
.panel .pk{font-size:8px;letter-spacing:.08em;color:var(--muted);text-transform:uppercase}
.panel .ph{font-size:11.5px;font-weight:600;margin:1px 0 4px}
.top-session{display:grid;grid-template-columns:30px 1fr auto;gap:8px;align-items:center}
.rank{font:600 25px/1 var(--sans);color:var(--orange);letter-spacing:-.03em}
.top-session .ts{font-size:10px;line-height:1.4;font-weight:600}
.top-session .tmeta{font-size:8px;color:var(--muted)}
.top-session .tmoney{text-align:right}
.top-session .tmoney b{display:block;font:600 22px/1 var(--sans);color:var(--orange);letter-spacing:-.03em}
.top-session .tmoney span{font-size:7.5px;color:var(--muted)}
.ratio-line{display:flex;align-items:baseline;gap:8px}
.ratio-big{font:600 30px/1 var(--sans);letter-spacing:-.04em;color:var(--green)}
.ratio-text{font-size:8px;color:var(--muted);line-height:1.5}
.ratio-track{display:flex;height:6px;margin:5px 0 4px;background:#eee7d9}
.ratio-track i{display:block;height:100%}
.minor-grid{display:grid;grid-template-columns:1.22fr .78fr;gap:6px;margin-top:6px}
.model-lines{display:grid;grid-template-columns:1fr auto;gap:1px 9px;font-size:8px}
.model-lines .nm{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.model-lines .vl{text-align:right;color:var(--muted)}
.cap-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;margin-top:5px}
.cap{border-left:2px solid #c9dcd3;padding-left:6px}
.cap b{display:block;font:600 15px/1.2 var(--sans);letter-spacing:-.02em}
.cap span{font-size:7.5px;color:var(--muted)}
.output-line{display:flex;gap:8px;align-items:baseline}
.output-line strong{font-size:24px;letter-spacing:-.03em}
.output-line span{font-size:8px;color:var(--muted)}
.lang-list{display:flex;gap:4px;flex-wrap:wrap;margin-top:6px}
.lang-tag{font-size:8px;padding:1px 5px;background:var(--green-soft);border:1px solid #cfe3d8;color:var(--green)}
.note{font-size:7.5px;line-height:1.55;color:var(--muted);margin-top:6px}
.note b{color:var(--ink);font-weight:600}
.folio-foot{display:flex;justify-content:space-between;border-top:1px solid var(--line);margin-top:auto;padding-top:5px;color:var(--muted);font-size:7.5px;letter-spacing:.05em;line-height:1.4}
.shead{display:flex;align-items:flex-end;gap:10px;border-bottom:1.5px solid var(--ink);padding-bottom:7px;margin-bottom:10px}
.shead .snum{font:italic 400 44px/.78 Georgia,"Times New Roman",serif;color:var(--green);letter-spacing:-.06em}
.shead .st{flex:1}
.shead .st .sl{font-size:8px;letter-spacing:.14em;color:var(--muted);text-transform:uppercase}
.shead .st h2{font:600 23px/1.22 var(--serif);letter-spacing:-.01em;margin:1px 0 2px}
.shead .st p{font-size:9px;color:var(--muted);margin:0;line-height:1.5}
.insight-note{display:grid;grid-template-columns:30px 1fr;gap:8px;border-left:3px solid var(--green);background:var(--green-soft);padding:7px 9px;margin-bottom:7px}
.insight-note .inq{font:italic 25px/1 Georgia,serif;color:var(--green)}
.insight-note .inb{font-size:9px;line-height:1.6}
.chart-card{padding-bottom:7px}
.card-head{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:1px}
.card-head .ch{font-size:11px;font-weight:600}
.card-head .cs{font-size:7.5px;color:var(--muted)}
.chart-legend{display:flex;justify-content:center;gap:15px;font-size:8px;color:var(--muted);margin-top:-2px}
.chart-legend .key{display:inline-block;width:9px;height:9px;vertical-align:-1px;margin-right:4px}
.chart-legend .bar{background:#b7d6c7;border:1px solid #91b9a6}
.chart-legend .line{height:2px;width:16px;background:var(--orange);vertical-align:3px}
.daily-svg{width:100%;height:auto;display:block}
.heat-card{padding-bottom:4px;margin-top:6px}
.hour-grid{display:grid;grid-template-columns:repeat(24,minmax(0,1fr));gap:2px;margin-top:5px}
.hour-cell{display:flex;flex-direction:column;align-items:stretch;text-align:center}
.hour-cell .hl{font-size:7px;color:var(--muted);line-height:1.3;padding-bottom:2px}
.hour-cell .hb{height:30px;display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:600;border-radius:1px}
.heat-meta{display:flex;justify-content:space-between;align-items:center;margin-top:5px;font-size:8px;color:var(--muted)}
.scale{display:flex;align-items:center;gap:4px}
.scale .grad{width:86px;height:5px;background:linear-gradient(90deg,#edf3ef,#146b50)}
.week-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px}
.week-card{padding:8px 11px}
.week-card .wk-head{display:flex;align-items:baseline;justify-content:space-between;border-bottom:1px solid var(--line-soft);padding-bottom:3px;margin-bottom:5px}
.week-card .wk-head b{font-size:11px}
.week-card .wk-head span{font-size:8px;color:var(--muted)}
.week-row{display:grid;grid-template-columns:52px 1fr 68px;gap:5px;align-items:center;font-size:8px;margin-top:4px}
.week-row .wr-label{color:var(--muted)}
.week-row .wr-bar{height:6px;background:#ece7dc;overflow:hidden}
.week-row .wr-bar i{display:block;height:100%;background:#8ebfad}
.week-row .wr-val{text-align:right;font-size:9px;font-weight:600}
.week-row.alt .wr-bar i{background:#d79a61}
.week-compare{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:6px;padding-top:5px;border-top:1px dashed var(--line);font-size:8px;color:var(--muted)}
.week-compare b{display:block;font:600 15px/1.2 var(--sans);color:var(--ink)}
.theme-bar-row{display:grid;grid-template-columns:122px 1fr 44px;gap:9px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line-soft)}
.theme-bar-row:last-child{border-bottom:0;padding-bottom:2px}
.theme-bar-row .th-name{font-size:10px;font-weight:600;line-height:1.35}
.theme-bar-row .th-desc{font-size:7.5px;color:var(--muted);line-height:1.4;margin-top:1px}
.theme-bar-row .th-bar{height:9px;background:#eee8da}
.theme-bar-row .th-bar i{display:block;height:100%;background:linear-gradient(90deg,#3d8c72,#8bc3ad)}
.theme-bar-row .th-num{font:600 17px/1 var(--sans);text-align:right;letter-spacing:-.02em}
.theme-bar-row .th-num small{font-size:8px;font-weight:500;color:var(--muted)}
.split{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px}
.stack-list{list-style:none;padding:0;margin:3px 0 0;display:grid;grid-template-columns:1fr;gap:1px 0;counter-reset:st}
.stack-list li{display:grid;grid-template-columns:18px 1fr auto;gap:4px;align-items:baseline;border-bottom:1px dotted var(--line);padding:2px 0;font-size:9px;counter-increment:st}
.stack-list li::before{content:counter(st,decimal-leading-zero);font-size:7px;color:var(--muted)}
.stack-list .st-n{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.stack-list .st-w{font-size:7px;color:var(--muted);white-space:nowrap}
.evo-stat{width:100%;border-collapse:collapse;margin:3px 0 5px;font-size:8px}
.evo-stat th,.evo-stat td{padding:2px 3px;border-bottom:1px solid var(--line-soft);text-align:right}
.evo-stat th:first-child,.evo-stat td:first-child{text-align:left;color:var(--muted)}
.evo-stat thead th{color:var(--muted);font-weight:500;font-size:7.5px}
.evo-stat td:last-child{color:var(--green);font-weight:600}
.small-copy{font-size:8.5px;line-height:1.65;color:var(--ink);margin:2px 0}
.loops{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:2px}
.loops .loop:last-child:nth-child(odd){grid-column:1 / -1}
.loop{border:1px solid var(--line);background:#fbf9f3;padding:6px 8px}
.loop .lh{display:flex;gap:6px;align-items:flex-start}
.loop .lh b{font-size:9px;font-weight:600;flex:1;line-height:1.45}
.status{font-size:7px;white-space:nowrap;border:1px solid #dfb59e;color:var(--red);padding:0 4px;background:var(--red-soft)}
.loop p{font-size:7.5px;line-height:1.5;color:var(--muted);margin:2px 0 0}
.loop .lnext{color:var(--green);margin-top:3px}
.section-gap{margin-top:6px}
/* ---- Chapter 4 (pages 4–5): AI-authored structure ------------------------- */
.econ-lede{border:1px solid var(--line);background:var(--card);border-left:3px solid var(--orange);padding:8px 11px;margin-bottom:7px}
.econ-lede .badge{display:block;font-size:7.5px;letter-spacing:.1em;color:var(--orange);font-weight:700;margin-bottom:2px}
.econ-lede h3{font:600 16px/1.4 var(--sans);margin:0 0 2px}
.econ-lede p{font-size:9px;line-height:1.65;margin:0;color:var(--muted);white-space:pre-line}
.stat-row{display:grid;gap:6px;margin-bottom:7px}
.stat-row.n1{grid-template-columns:1fr}
.stat-row.n2{grid-template-columns:repeat(2,1fr)}
.stat-row.n3{grid-template-columns:repeat(3,1fr)}
.stat-row.n4{grid-template-columns:repeat(4,1fr)}
.stat-tile{background:var(--card);border:1px solid var(--line);border-top:3px solid var(--green);padding:6px 10px 6px}
.stat-tile.safe{border-top-color:var(--green)}
.stat-tile.info{border-top-color:var(--blue)}
.stat-tile.warn{border-top-color:var(--orange)}
.stat-tile.crit{border-top-color:var(--red)}
.stat-tile.fact{border-top-color:var(--line)}
.stat-tile .st-l{font-size:7.5px;color:var(--muted);line-height:1.45}
.stat-tile .st-v{font:600 24px/1.28 var(--sans);letter-spacing:-.035em}
.stat-tile.n1 .st-v{font-size:20px;line-height:1.35;letter-spacing:-.02em}
.stat-tile .st-s{font-size:7.5px;color:var(--muted);line-height:1.45}
.metric-band{display:grid;grid-template-columns:repeat(4,1fr);gap:0;border:1px solid var(--line);background:#fbf9f3;margin-bottom:7px}
.metric-cell{padding:5px 9px;border-right:1px solid var(--line-soft);min-width:0;overflow:hidden}
.metric-cell:last-child{border-right:0}
.metric-cell .mc-l{font-size:7px;color:var(--muted);line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.metric-cell .mc-v{display:flex;align-items:baseline;gap:5px;white-space:nowrap;overflow:hidden}
.metric-cell .mc-v b{font:600 14px/1.35 var(--sans);letter-spacing:-.02em;flex:0 0 auto}
.metric-cell .mc-v small{font-size:7.2px;font-weight:500;color:var(--muted);letter-spacing:0;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ctx-cuts{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px}
.ctx-cuts.one{grid-template-columns:1fr}
.cut-card{border:1px solid var(--line);background:var(--card);padding:7px 9px;break-inside:avoid}
.cut-card .cut-head{display:flex;gap:6px;align-items:center;margin-bottom:2px;flex-wrap:wrap}
.cut-card .cut-head .cut-main{display:flex;gap:6px;align-items:center;flex:1 1 auto;min-width:0}
.cut-card .cut-node{font-size:9px;font-weight:600}
.cut-card .cut-why{font-size:8px;line-height:1.6;color:var(--muted);margin:0 0 4px;white-space:pre-line}
.cut-card .cut-new{font-size:8px;line-height:1.55;border-left:2px solid var(--green);background:#f2f7f3;padding:4px 7px;white-space:pre-wrap;color:var(--ink)}
.cut-card .cut-new.reuse{border-left-color:var(--orange);background:var(--orange-soft)}
.cut-card .cut-label{font-size:7px;letter-spacing:.07em;color:var(--green);font-weight:700;margin-bottom:2px}
.cut-card .cut-label.reuse{color:var(--orange)}
.method-line{font-size:7.2px;color:var(--muted);line-height:1.55;margin-top:5px;padding-top:4px;border-top:1px dashed var(--line)}
.method-line b{color:var(--ink);font-weight:600}
.pg-break{height:0;margin:6px 0 5px;border-top:1px dashed var(--line)}
.practice-grid{display:grid;gap:6px;align-items:stretch}
.practice-grid.cols2{grid-template-columns:1fr 1fr}
.practice-grid.cols3{grid-template-columns:repeat(3,1fr)}
.practice{border:1px solid var(--line);background:var(--card);padding:4px 9px 7px;display:flex;flex-direction:column;min-width:0;break-inside:avoid}
.practice .pr-top{display:flex;justify-content:space-between;align-items:baseline;gap:8px;padding-bottom:1px;margin-bottom:1px}
.practice .pr-k{font-size:7.5px;letter-spacing:.08em;color:var(--muted);text-transform:uppercase;white-space:nowrap}
.practice .pr-t{font-size:10.5px;font-weight:700;line-height:1.4;color:var(--green);margin:0 0 1px}
.practice.risk .pr-t{color:var(--orange)}
.practice.watch .pr-t{color:var(--blue)}
.practice .pr-core{font-size:9.8px;font-weight:600;line-height:1.42;margin:0 0 2px}
.practice .pr-intro{font-size:7.8px;line-height:1.56;color:var(--muted);margin:0;white-space:pre-line}
.practice .pr-figs{display:flex;flex-wrap:wrap;gap:1px 12px;margin:2px 0 0;padding:2px 0;border-top:1px dotted var(--line-soft)}
.practice .pr-fig{display:flex;align-items:baseline;gap:4px;min-width:0}
.practice .pr-fig b{font:600 11.5px/1.4 var(--sans);letter-spacing:-.02em}
.practice .pr-fig span{font-size:7.2px;color:var(--muted);line-height:1.45}
.practice .case{border-top:1px dotted var(--line);padding-top:2px;margin-top:2px}
.practice .case-t{font-size:7.8px;font-weight:600;line-height:1.45;color:var(--ink)}
.practice .case-d{font-size:7.7px;line-height:1.52;color:var(--muted);margin:0;white-space:pre-line}
.practice .case-b{font-size:7.2px;line-height:1.5;border-left:2px solid #a7c8b9;padding-left:5px;color:var(--ink);margin-top:1px;white-space:pre-line}
.practice .pr-actions{margin:3px 0 0;padding:0;list-style:none}
.practice .pr-actions li{position:relative;padding-left:10px;font-size:7.7px;line-height:1.52;margin:0}
.practice .pr-actions li::before{content:"→";position:absolute;left:0;top:0;color:var(--green);font-weight:700}
.practice .pr-next{margin-top:3px;padding:4px 7px;background:var(--green-soft);border-left:2px solid var(--green);font-size:7.8px;line-height:1.5;font-weight:500}
.practice.risk .pr-next{background:var(--orange-soft);border-left-color:var(--orange)}
.practice.watch .pr-next{background:var(--blue-soft);border-left-color:var(--blue)}
.practice .pr-next b{color:var(--green);font-weight:700}
.practice.risk .pr-next b{color:var(--orange)}
.practice.watch .pr-next b{color:var(--blue)}
.practice .pr-note{font-size:7px;color:var(--muted);line-height:1.48;margin-top:3px}
.arbitrage{display:grid;grid-template-columns:auto 1fr auto;gap:10px;align-items:center;margin-top:6px;background:var(--orange-soft);border:1px solid #ebd2b7;padding:6px 10px}
.arbitrage .ak{font-size:7.5px;letter-spacing:.08em;color:var(--orange);font-weight:700}
.arbitrage .ab{font-size:8.2px;line-height:1.5}
.arbitrage .am{font:600 22px/1 var(--sans);color:var(--orange);letter-spacing:-.03em;white-space:nowrap}
.arbitrage .am small{font-size:7px;font-weight:500;color:var(--muted);letter-spacing:0}
.subhead{display:flex;justify-content:space-between;align-items:baseline;margin:6px 0 4px}
.subhead h3{font-size:11px;margin:0}
.subhead span{font-size:7.5px;color:var(--muted)}
.rework-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.rework{border:1px solid var(--line);background:var(--card);padding:8px 10px}
.rework .rw-head{display:flex;align-items:flex-start;gap:5px;margin-bottom:3px}
.rework .rw-issue{font-size:9.5px;font-weight:600;line-height:1.45}
.rework .rw-label{font-size:7px;letter-spacing:.08em;font-weight:700;color:var(--muted);margin-top:4px}
.rework .rw-old{font-size:8px;line-height:1.55;background:#f4f0e7;border-left:2px solid #bdb5a4;padding:4px 6px;margin-top:1px}
.rework .rw-new{font-size:8px;line-height:1.55;background:var(--green-soft);border-left:2px solid var(--green);padding:4px 6px;margin-top:1px;white-space:pre-wrap}
.rework .rw-why{font-size:7.5px;color:var(--muted);line-height:1.5;margin-top:4px}
.prompt-lib{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.prompt-card{border:1px solid var(--line);background:var(--card);padding:8px 9px;display:flex;flex-direction:column}
.prompt-card .pc-n{font:italic 25px/1 Georgia,serif;color:var(--green)}
.prompt-card .pc-name{font-size:10px;font-weight:600;line-height:1.4;margin:2px 0}
.prompt-card .pc-when{font-size:7.5px;color:var(--muted);line-height:1.45;min-height:22px}
.prompt-card pre{font:8px/1.55 var(--mono),monospace;white-space:pre-wrap;word-break:break-word;background:#f3f0e6;border-left:2px solid #9ec5b3;padding:5px 6px;margin:4px 0;flex:1}
.prompt-card .pc-why{font-size:7.5px;line-height:1.5;color:var(--muted);margin-top:3px}
.final-grid{display:grid;grid-template-columns:.88fr 1.12fr;gap:7px;margin-bottom:7px}
.score-panel{border:1px solid var(--line);background:var(--card);padding:10px 11px;display:flex;gap:12px;align-items:center}
.score-ring{--p:0%;width:88px;height:88px;border-radius:50%;flex:0 0 auto;display:grid;place-items:center;background:conic-gradient(var(--green) var(--p),#e6e0d3 0)}
.score-ring .inner{width:68px;height:68px;border-radius:50%;background:var(--card);display:flex;flex-direction:column;align-items:center;justify-content:center}
.score-ring .big{font:600 28px/1 var(--sans);letter-spacing:-.04em;color:var(--green)}
.score-ring .den{font-size:7px;color:var(--muted);margin-top:2px}
.score-copy .sc-l{font-size:7.5px;letter-spacing:.09em;color:var(--muted)}
.score-copy h3{font:600 17px/1.25 var(--serif);margin:2px 0 3px}
.score-copy p{font-size:8.5px;line-height:1.65;color:var(--muted);margin:0}
.score-copy .grade{display:inline-block;background:var(--green-soft);border:1px solid #c9ddcf;color:var(--green);padding:0 4px;font-size:7.5px;margin-top:3px}
.actions-panel{border:1px solid var(--line);background:var(--card);padding:8px 11px}
.actions-panel .aph{font-size:10px;font-weight:600;margin:0 0 3px}
.action{display:grid;grid-template-columns:21px 1fr;gap:5px;border-top:1px solid var(--line-soft);padding:4px 0}
.action:first-of-type{border-top:0}
.action .an{font:italic 20px/1 Georgia,serif;color:var(--orange)}
.action .at{font-size:8.5px;font-weight:600;line-height:1.45}
.action .ad{font-size:7.5px;line-height:1.55;color:var(--muted);margin:1px 0 0}
.action .ai{font-size:7.5px;line-height:1.5;color:var(--green);margin:1px 0 0}
.handwrite{border:1px solid var(--ink);background:#fffdf8;padding:8px 11px 10px}
.handwrite .hwh{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px}
.handwrite .hwh h3{font:600 15px/1.25 var(--serif);margin:0}
.handwrite .hwh span{font-size:7.5px;color:var(--muted)}
.handwrite-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 15px}
.write-block{padding-top:2px}
.write-block .wb-l{font-size:8px;color:var(--muted);line-height:1.4;margin-bottom:3px}
.write-line{height:8.7mm;border-bottom:1px dashed #c9c2b4}
.method-notes{display:grid;grid-template-columns:1.25fr .75fr;gap:12px;font-size:7.2px;line-height:1.6;color:var(--muted);margin-top:6px}
.method-notes b{color:var(--ink)}
.tiny{font-size:7px;color:var(--muted)}
a{color:var(--green)}
@media print{
  @page{size:A4;margin:0}
  html,body{background:#fff}
  .sheet{margin:0;box-shadow:none;break-after:page;page-break-after:always}
  .sheet:last-child{break-after:auto;page-break-after:auto}
}
`;

function footer(metrics, page) {
  const { from, to, tz } = metrics.meta;
  return `<footer class="folio-foot"><span>DSH USAGE REPORT · ${esc(from)} — ${esc(to)} · ${esc(tz)}</span><span>${String(page).padStart(2, '0')} / ${String(PAGE_COUNT).padStart(2, '0')} · 由 dsh-usage-report 生成</span></footer>`;
}

function sectionHead(num, overline, title, sub) {
  return `<header class="shead">
    <div class="snum">${esc(num)}</div>
    <div class="st"><div class="sl">${esc(overline)}</div><h2>${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
  </header>`;
}

function scoreOrDash(ins) {
  const s = ins?.verdict?.score;
  return typeof s === 'number' ? String(Math.round(s)) : '—';
}

function niceCeil(v) {
  if (!Number.isFinite(v) || v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * p;
}

function dailyChart(metrics) {
  const data = arr(metrics.daily);
  if (!data.length) return '<div class="tiny">无每日数据</div>';
  const W = 760, H = 238, L = 42, R = 52, T = 24, B = 42;
  const pw = W - L - R, ph = H - T - B;
  const n = data.length;
  const maxTurns = Math.max(1, ...data.map((d) => d.humanTurns || 0));
  const turnStep = Math.max(1, Math.ceil(maxTurns / 4));
  const yMaxTurns = turnStep * 4;
  const maxCost = Math.max(0.0001, ...data.map((d) => d.cost || 0));
  const yMaxCost = niceCeil(maxCost * 1.06);
  const xAt = (i) => L + pw * (i + 0.5) / n;
  const yT = (v) => T + ph - (v / yMaxTurns) * ph;
  const yC = (v) => T + ph - (v / yMaxCost) * ph;
  const barW = Math.min(34, (pw / n) * 0.38);
  const peakIdx = data.reduce((best, d, i) => ((d.humanTurns || 0) > (data[best]?.humanTurns || 0) ? i : best), 0);

  let g = '';
  for (let i = 0; i <= 4; i++) {
    const y = T + (ph * i) / 4;
    const tv = yMaxTurns * (1 - i / 4);
    const cv = yMaxCost * (1 - i / 4);
    g += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="#dcd6c8" stroke-width="1" ${i < 4 ? 'stroke-dasharray="2 4"' : ''}/>`;
    g += `<text x="${L - 7}" y="${y + 3}" text-anchor="end" font-size="8" fill="#657168">${Number.isInteger(tv) ? tv : tv.toFixed(1)}</text>`;
    g += `<text x="${W - R + 7}" y="${y + 3}" font-size="8" fill="#657168">${cv >= 10 ? cv.toFixed(0) : cv.toFixed(1)}</text>`;
  }
  let bars = '';
  const points = [];
  for (let i = 0; i < n; i++) {
    const d = data[i];
    const x = xAt(i);
    const y = yT(d.humanTurns || 0);
    const h = Math.max((d.humanTurns || 0) ? 1.5 : 0, T + ph - y);
    const fill = i === peakIdx ? '#2a8065' : '#b7d6c7';
    bars += `<rect x="${x - barW / 2}" y="${y}" width="${barW}" height="${h}" rx="1.5" fill="${fill}"/>`;
    if ((d.humanTurns || 0) > 0) bars += `<text x="${x}" y="${Math.max(T + 8, y - 5)}" text-anchor="middle" font-size="9" font-weight="600" fill="#1c2c25">${d.humanTurns}</text>`;
    bars += `<text x="${x}" y="${H - 22}" text-anchor="middle" font-size="8.5" font-weight="600" fill="#1c2c25">${esc(shortDate(d.date))}</text>`;
    bars += `<text x="${x}" y="${H - 10}" text-anchor="middle" font-size="7.5" fill="#657168">${esc(String(d.weekdayLabel || '').replace('周', ''))}</text>`;
    points.push({ x, y: yC(d.cost || 0), cost: d.cost || 0, date: d.date });
  }
  const area = `M ${points[0].x} ${T + ph} ` + points.map((p) => `L ${p.x} ${p.y}`).join(' ') + ` L ${points[points.length - 1].x} ${T + ph} Z`;
  const line = points.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`).join(' ');
  let dots = '';
  for (const p of points) {
    dots += `<circle cx="${p.x}" cy="${p.y}" r="${p.cost > 0 ? 3.4 : 2}" fill="#c77735" stroke="#fffdf8" stroke-width="1.4"/>`;
    if (p.cost > 0) dots += `<text x="${p.x}" y="${Math.max(9, p.y - 9)}" text-anchor="middle" font-size="8.2" font-weight="600" fill="#9a5720">${moneyShort(p.cost)}</text>`;
  }
  const axes = `<text x="${L}" y="${T - 11}" font-size="7.5" fill="#657168">人轮 · 柱</text><text x="${W - R}" y="${T - 11}" text-anchor="end" font-size="7.5" fill="#657168">账本费用 ¥ · 线</text>`;
  return `<svg class="daily-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="每日对话轮次与账本费用双趋势图">
    <defs><linearGradient id="costArea" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#d79a61" stop-opacity=".22"/><stop offset="100%" stop-color="#d79a61" stop-opacity="0"/></linearGradient></defs>
    ${g}${axes}
    <path d="${area}" fill="url(#costArea)"/>
    <path d="${line}" fill="none" stroke="#c77735" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round"/>
    ${bars}${dots}
  </svg>`;
}

function heatColor(t) {
  const a = [237, 243, 237], b = [17, 103, 80];
  const q = clamp(t, 0, 1);
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * q)},${Math.round(a[1] + (b[1] - a[1]) * q)},${Math.round(a[2] + (b[2] - a[2]) * q)})`;
}

function hourlyHeat(metrics) {
  const vals = arr(metrics.hourly?.humanTurns);
  if (vals.length !== 24) return '<div class="tiny">无时段数据</div>';
  const max = Math.max(1, ...vals);
  const cells = vals.map((v, h) => {
    const t = v / max;
    const bg = v === 0 ? '#f1eee5' : heatColor(t);
    const fg = t > 0.56 ? '#ffffff' : '#1c2c25';
    return `<div class="hour-cell" aria-label="${String(h).padStart(2, '0')} 时 ${v} 轮"><span class="hl">${String(h).padStart(2, '0')}</span><span class="hb" style="background:${bg};color:${fg}">${v}</span></div>`;
  }).join('');
  const top = vals.map((v, h) => ({ v, h })).sort((a, b) => b.v - a.v).slice(0, 2);
  return `<div class="hour-grid">${cells}</div>
    <div class="heat-meta"><span>高峰：${top.map((x) => `${String(x.h).padStart(2, '0')}:00（${x.v} 轮）`).join(' · ')}</span><span class="scale">少 <span class="grad"></span> 多</span></div>`;
}

function weekPanel(m, title) {
  const maxTurn = Math.max(1, m.turnsPerDay || 0);
  const maxCost = Math.max(1, m.costPerDay || 0);
  const maxCalls = Math.max(1, m.callsPerDay || 0);
  const bar = (v, max) => `${clamp((v / max) * 100, 2, 100).toFixed(1)}%`;
  return `<div class="week-card panel">
    <div class="wk-head"><b>${esc(title)}</b><span>${m.days} 天 · 周内日均</span></div>
    <div class="week-row"><span class="wr-label">人轮 / 天</span><span class="wr-bar"><i style="width:${bar(m.turnsPerDay, maxTurn)}"></i></span><span class="wr-val">${num(m.turnsPerDay, 1)}</span></div>
    <div class="week-row alt"><span class="wr-label">费用 / 天</span><span class="wr-bar"><i style="width:${bar(m.costPerDay, maxCost)}"></i></span><span class="wr-val">${money(m.costPerDay)}</span></div>
    <div class="week-row"><span class="wr-label">调用 / 天</span><span class="wr-bar"><i style="width:${bar(m.callsPerDay, maxCalls)}"></i></span><span class="wr-val">${num(m.callsPerDay, 1)}</span></div>
    <div class="tiny" style="margin-top:4px">合计 ${num(m.humanTurns)} 轮 · ${money(m.cost)} · ${compact(m.tokens)} tokens</div>
  </div>`;
}

function sheet1(metrics, ins) {
  const m = metrics, t = m.totals, c = t.cost;
  const ledger = m.ledger || {};
  const score = scoreOrDash(ins);
  const top = t.topCostSession;
  const modelTop = arr(m.modelBreakdown).slice(0, 2);
  const ratioText = t.inputOutputRatio >= 50
    ? '重上下文型：用大量上下文换相对简短的回答。省钱的第一杠杆不是少问，而是少重复。'
    : t.inputOutputRatio >= 10
      ? '上下文偏重型：输入显著高于输出，长上下文对账单的影响大于回答长度。'
      : t.inputOutputRatio >= 2
        ? '相对均衡：输入与输出量级接近。'
        : '输出驱动型：短指令换较长回答，输出控制值得关注。';
  const tokBase = (t.promptTokens + t.outputTokens) || 1;
  const wCache = t.cacheReadTokens / tokBase * 100;
  const wFresh = (t.inputTokens + t.cacheWriteTokens) / tokBase * 100;
  const wOut = t.outputTokens / tokBase * 100;
  const pctIn = (t.promptTokens + t.outputTokens) ? t.promptTokens / (t.promptTokens + t.outputTokens) * 100 : 0;
  const pctOut = 100 - pctIn;
  return `<section class="sheet cover">
    <div class="mast"><b>DSH / USAGE REPORT</b><div class="mast-r">内部复盘 · NO. 01<br>${esc(m.meta.generatedLocal)} 生成</div></div>
    <div class="cover-grid">
      <div class="cover-copy">
        <div class="kicker">DEEPSEEK HARNESS · TOKEN ECONOMICS</div>
        <h1>你的 Token，<br><span class="hl">花在了哪里？</span></h1>
        <p class="lede">不只统计“用了多少”，还把每次调用按缓存命中、上下文长度与真实模型拆开看。这是一份可以打印、圈画、下一周期回来对照的使用审计。</p>
      </div>
      <aside class="period-box">
        <span class="plabel">统计窗口 / REPORTING PERIOD</span>
        <strong>${esc(dotDate(m.meta.from))}<br>— ${esc(dotDate(m.meta.to))}</strong>
        <p>${m.meta.days} 个自然日 · ${esc(m.meta.tz)}</p>
        <div class="issue">${m.totals.sessions} ACTIVE SESSIONS / ${m.totals.calls} MODEL CALLS</div>
      </aside>
    </div>
    <div class="verdict">
      <div class="verdict-score"><span class="sn">${esc(score)}</span><span class="sd">/ 100</span><span class="sl">Token 性价比</span></div>
      <div class="verdict-main">
        <div class="vk">AI 审计师 · 先给结论</div>
        <h2>${esc(ins.headline)}</h2>
        <p>${nl2br(ins.verdict?.summary || '')}</p>
      </div>
    </div>
    <div class="label-row"><span>01 · 核心数据与成本看板</span><span>SCALE / COST / OUTPUT</span></div>
    <div class="kpis">
      <div class="kpi"><div class="kl">总会话 Session</div><div class="kv">${num(t.sessions)}</div><div class="ks">期间有活动的会话</div></div>
      <div class="kpi"><div class="kl">对话轮次 User Turns</div><div class="kv">${num(t.conversationTurns)}</div><div class="ks">只计真人输入的消息</div></div>
      <div class="kpi"><div class="kl">输入 Input Tokens</div><div class="kv">${shortCompact(t.promptTokens)}</div><div class="ks">含缓存读取 ${compact(t.cacheReadTokens)}</div></div>
      <div class="kpi"><div class="kl">输出 Output Tokens</div><div class="kv">${shortCompact(t.outputTokens)}</div><div class="ks">思考过程亦在其中</div></div>
    </div>
    <div class="money-grid">
      <div class="cost-main">
        <div class="ct"><span class="cl">账本实际扣费 · cost-meter 记账</span><span class="chip green">账本覆盖 ${num(ledger.sessionsMatched || 0)}/${num(t.sessions)} 会话</span></div>
        <div class="ctotal">${money(c.total)}</div>
        <div class="cost-bar"><i style="width:${clamp(wCache,0,100)}%;background:#2b8065"></i><i style="width:${clamp(wFresh,0,100)}%;background:#7b9f8f"></i><i style="width:${clamp(wOut,0,100)}%;background:#c77735"></i></div>
        <div class="legend">
          <span><i style="background:#2b8065"></i>缓存读取 <b>${compact(t.cacheReadTokens)}</b> tokens · ${pct(wCache / 100)}</span>
          <span><i style="background:#7b9f8f"></i>新输入 <b>${compact(t.inputTokens + t.cacheWriteTokens)}</b> tokens · ${pct(wFresh / 100)}</span>
          <span><i style="background:#c77735"></i>输出 <b>${compact(t.outputTokens)}</b> tokens · ${pct(wOut / 100)}</span>
        </div>
        <div class="savedline"><span>金额取自本机 dsh-cost-meter 账本：主口径为 API 按量实际扣费；含 Plan 等值 ${money(c.withPlan)}。账本没有按 token 分项，这里只展示 token 构成。</span><span>命中率 ${pct(t.cacheHitRate)}</span></div>
      </div>
      <div class="cost-side">
        <div class="mini-stat"><div class="ml">平均单次会话成本</div><div class="mv">${money(t.avgCostPerSession)}</div><div class="ms">${num(t.sessions)} 个活跃会话 · 平均 ${num(t.conversationTurns / Math.max(1, t.sessions), 1)} 人轮</div></div>
        <div class="mini-stat"><div class="ml">平均每个人轮 / 模型调用</div><div class="mv">${money(t.avgCostPerTurn)} <span style="font-size:8px;color:var(--muted)">/ 轮</span></div><div class="ms">${money(t.avgCostPerCall)} / 模型调用</div></div>
      </div>
    </div>
    <div class="duo">
      <div class="panel">
        <div class="pk">TOP 1 · 最贵的一条对话</div>
        <div class="top-session" style="margin-top:2px">
          <div class="rank">01</div>
          <div><div class="ts">${esc(top?.title || '—')}</div><div class="tmeta">${esc(top?.ref || '—')} · ${num(top?.turns || 0)} 轮 · ${shortCompact(top?.tokens || 0)} tokens</div></div>
          <div class="tmoney"><b>${money(top?.cost || 0)}</b><span>占期间费用 ${pct((top?.cost || 0) / Math.max(0.0001, c.total))}</span></div>
        </div>
      </div>
      <div class="panel">
        <div class="pk">输入 / 输出 Token 比率</div>
        <div class="ratio-line"><span class="ratio-big">${num(t.inputOutputRatio, 1)}<span style="font-size:13px"> : 1</span></span><span class="ratio-text">${esc(ratioText)}</span></div>
        <div class="ratio-track"><i style="width:${pctIn.toFixed(1)}%;background:#2b8065"></i><i style="width:${pctOut.toFixed(1)}%;background:#c77735"></i></div>
        <div class="legend"><span><i style="background:#2b8065"></i>Input ${pct(pctIn / 100)}</span><span><i style="background:#c77735"></i>Output ${pct(pctOut / 100)}</span></div>
      </div>
    </div>
    <div class="minor-grid">
      <div class="panel">
        <div class="pk">MODEL & CAPABILITY</div>
        <div class="ph">模型与能力调用</div>
        <div class="model-lines">
          ${modelTop.map((x) => `<span class="nm">${esc(x.model)} <span class="tiny">(${pct(x.shareCalls)} 调用)</span></span><span class="vl">${x.ledgerMatched ? money(x.cost) : '账本无记录'}</span>`).join('') || '<span class="tiny">无模型数据</span>'}
        </div>
        <div class="cap-grid">
          <div class="cap"><b>${pct(m.thinking.share)}</b><span>思考型调用 · ${num(m.thinking.calls)} 次</span></div>
          <div class="cap"><b>${num(m.thinking.durationMs / 3600000, 1)}h</b><span>可测思考时长 · 均 ${num(m.thinking.avgDurationSec, 1)}s</span></div>
          <div class="cap"><b>${num(m.tools.webSearch)} + ${num(m.tools.webFetch)}</b><span>联网搜索 + 网页抓取</span></div>
        </div>
        <div class="tiny" style="margin-top:4px">思考 Token ${compact(m.thinking.reasoningTokens)}（已含在 Output）；附件 ${num(m.tools.attachments)} 个。官方已迭代到 V4 系列：报告按日志真实模型名展示，不虚构 V3/R1 标签。</div>
      </div>
      <div class="panel">
        <div class="pk">OUTPUT / CODE</div>
        <div class="ph">产出物统计</div>
        <div class="output-line"><strong>${num(m.tools.codeBlocks)}</strong><span>个代码块<br>共 ${num(m.tools.codeLines)} 行</span></div>
        <div class="lang-list">${arr(m.tools.topLanguages).map((x, i) => `<span class="lang-tag">${i + 1}. ${esc(x.lang)} · ${num(x.lines)} 行</span>`).join('') || '<span class="tiny">无代码块</span>'}</div>
        <div class="tiny" style="margin-top:5px">另：write ${num(m.tools.writeCalls)} 次 / ${num(m.tools.writeLines)} 行；edit ${num(m.tools.editCalls)} 次；patch ${num(m.tools.patchCalls)} 次。<br>工具调用总计 ${num(m.tools.toolCalls)} 次。</div>
      </div>
    </div>
    <div class="note"><b>账本口径：</b>金额来自本机 dsh-cost-meter 账本（${esc(ledger.path || '')}），是插件按上报用量与当时单价记下的扣费，不是价目表估算，也不是厂商发票。主数字为 API 按量实际扣费；含 Plan 等值 ${money(c.withPlan)}。本期账本覆盖 ${num(ledger.sessionsMatched || 0)}/${num(t.sessions)} 个会话、${num(ledger.daysCovered || 0)}/${num(ledger.dayCount || 0)} 天；账本同日期合计 ${money(ledger.rangeApiCny || 0)}，未纳入本报告的会话 ${money(ledger.outOfScopeApiCny || 0)}。模型成本在账本中单独记录，未匹配日志的账本模型见 metrics.ledger.models。</div>
    ${footer(m, 1)}
  </section>`;
}

function sheet2(metrics, ins) {
  const m = metrics;
  const days = arr(m.daily);
  const maxTurnsDay = days.reduce((a, d) => ((d.humanTurns || 0) > (a?.humanTurns ?? -1) ? d : a), null);
  const maxCostDay = days.reduce((a, d) => ((d.cost || 0) > (a?.cost ?? -1) ? d : a), null);
  const wd = m.weekday, we = m.weekend;
  const turnX = we.turnsPerDay ? wd.turnsPerDay / we.turnsPerDay : null;
  const costX = we.costPerDay ? wd.costPerDay / we.costPerDay : null;
  const h = arr(m.hourly?.humanTurns);
  const maxH = h.length ? Math.max(...h) : 0;
  const peaks = h.map((v, i) => ({ v, i })).filter((x) => x.v === maxH && maxH > 0).map((x) => `${String(x.i).padStart(2, '0')}:00`).join(' / ');
  return `<section class="sheet">
    ${sectionHead('02', 'TIME & RHYTHM', '时间分布与工作节律', '把“忙”拆成日期、时段与周内节奏：集中攻坚发生在哪一天，代价又落在哪一天。')}
    ${ins.timeNote ? `<div class="insight-note"><div class="inq">“</div><div class="inb"><b>审计师批注</b>　${nl2br(ins.timeNote)}</div></div>` : ''}
    <div class="panel chart-card">
      <div class="card-head"><span class="ch">每日活跃 & 成本双趋势</span><span class="cs">对话轮次＝人轮 · 费用来自 cost-meter 账本</span></div>
      ${dailyChart(m)}
      <div class="chart-legend"><span><i class="key bar"></i>每日对话轮次</span><span><i class="key line"></i>每日账本费用（¥）</span></div>
      <div class="week-compare" style="border-top:0;padding-top:3px;margin-top:0">
        <div><span>最忙的一天</span><b>${maxTurnsDay ? `${esc(maxTurnsDay.date)} · ${num(maxTurnsDay.humanTurns)} 轮` : '—'}</b><span>${maxTurnsDay ? `${num(maxTurnsDay.calls)} 次调用` : ''}</span></div>
        <div><span>最贵的一天</span><b>${maxCostDay ? `${esc(maxCostDay.date)} · ${money(maxCostDay.cost)}` : '—'}</b><span>${maxCostDay ? `${num(maxCostDay.tokens)} tokens` : ''}</span></div>
      </div>
    </div>
    <div class="panel heat-card">
      <div class="card-head"><span class="ch">24 小时专注力热力图</span><span class="cs">按提问发生时刻（${esc(m.meta.tz)}）· 单位：人轮</span></div>
      ${hourlyHeat(m)}
    </div>
    <div class="week-grid">
      ${weekPanel(wd, '工作日')}
      ${weekPanel(we, '周末')}
    </div>
    <div class="week-compare" style="margin-top:6px">
      <div><span>工作日 / 周末 · 日均人轮</span><b>${turnX == null ? '—' : `${num(turnX, 1)}×`}</b><span>工作日 ${num(wd.turnsPerDay, 1)} 轮/天 vs 周末 ${num(we.turnsPerDay, 1)} 轮/天</span></div>
      <div><span>工作日 / 周末 · 日均费用</span><b>${costX == null ? '—' : `${num(costX, 1)}×`}</b><span>工作日 ${money(wd.costPerDay)}/天 vs 周末 ${money(we.costPerDay)}/天</span></div>
    </div>
    ${footer(m, 2)}
  </section>`;
}

function sheet3(metrics, ins) {
  const m = metrics;
  const pe = m.promptEvolution || {};
  const early = pe.early || {}, late = pe.late || {};
  const evo = ins.promptEvolution || {};
  const themes = arr(ins.themes).slice(0, 5);
  const stack = arr(ins.techStack).slice(0, 10);
  const loops = arr(ins.openLoops).slice(0, 4);
  return `<section class="sheet">
    ${sectionHead('03', 'SEMANTIC LAYER', '主题聚类与开发演进', '数据告诉你花了多少；这一节由 AI 审计师回看真实提问，判断花得值不值。')}
    <div class="panel">
      <div class="card-head"><span class="ch">核心领域分布 · AI 任务归类</span><span class="cs">基于提问与项目上下文 · 比例为任务投入估计</span></div>
      ${themes.map((t) => `<div class="theme-bar-row">
        <div><div class="th-name">${esc(t.name)}</div><div class="th-desc">${esc(t.description || '')}</div></div>
        <div><div class="th-bar"><i style="width:${clamp(t.share, 0, 100)}%"></i></div><div style="margin-top:2px">${refChips(t.evidence, 5)}</div></div>
        <div class="th-num">${num(t.share, 0)}<small>%</small></div>
      </div>`).join('') || '<div class="tiny">尚无主题归类，请生成 insights.json。</div>'}
    </div>
    <div class="split">
      <div class="panel">
        <div class="pk">STACK / TOP 10</div>
        <div class="ph">高频技术栈</div>
        ${stack.length ? `<ol class="stack-list">${stack.map((s) => `<li><span class="st-n" title="${esc(s.name)}">${esc(s.name)}</span><span class="st-w">${esc(s.note || '')}</span></li>`).join('')}</ol>` : '<div class="tiny">尚无技术栈提取。</div>'}
        <div class="tiny" style="margin-top:4px">AI 从任务、项目与技术关键词中提取；不是模型调用排名。</div>
      </div>
      <div class="panel">
        <div class="pk">QUESTIONING DEPTH</div>
        <div class="ph">认知与提问深度演进</div>
        ${(early.turns || late.turns) ? `<table class="evo-stat">
          <thead><tr><th>观察项</th><th>前半段${pe.midpointDate ? `（至 ${esc(pe.midpointDate)}）` : ''}</th><th>后半段</th></tr></thead>
          <tbody>
            <tr><td>平均提问字数</td><td>${num(early.avgChars)} 字</td><td>${num(late.avgChars)} 字</td></tr>
            <tr><td>平均首请求上下文</td><td>${shortCompact(early.avgContextTokens)}</td><td>${shortCompact(late.avgContextTokens)}</td></tr>
            <tr><td>提问带代码围栏</td><td>${num(early.avgFences, 2)} 个</td><td>${num(late.avgFences, 2)} 个</td></tr>
            <tr><td>附件 / 提问</td><td>${num(early.avgAttachments, 2)} 个</td><td>${num(late.avgAttachments, 2)} 个</td></tr>
          </tbody>
        </table>` : ''}
        <div class="small-copy"><b>${esc(evo.verdict || '')}</b></div>
        <div class="small-copy">${evo.early ? `<b>前半段　</b>${nl2br(evo.early)}` : ''}</div>
        <div class="small-copy">${evo.late ? `<b>后半段　</b>${nl2br(evo.late)}` : ''}</div>
        ${evo.advice ? `<div class="tiny" style="margin-top:3px">${nl2br(evo.advice)}</div>` : ''}
      </div>
    </div>
    <div class="panel section-gap">
      <div class="card-head"><span class="ch">未闭环事项追踪</span><span class="cs">未完成 todo ${num(m.health.incompleteTodos)} · 失败工具 ${num(m.health.failedTools)} · 非正常结束 ${num(m.health.turnErrors)}</span></div>
      <div class="loops">${loops.map((x) => `<div class="loop">
        <div class="lh"><b>${esc(x.title)}</b><span class="status">${esc(x.status || '未闭环')}</span></div>
        <p>${esc(x.detail)}</p>
        ${x.next ? `<p class="lnext">下一步：${esc(x.next)}</p>` : ''}
        ${refChips(x.evidence, 4)}
      </div>`).join('') || '<div class="tiny">AI 审计师未发现可确认的未闭环事项；请结合失败工具与未完成 todo 复核。</div>'}</div>
    </div>
    ${footer(m, 3)}
  </section>`;
}

/* ---- Chapter 4 building blocks --------------------------------------------- */
function statTile(s, extraClass = '') {
  const tone = ['safe', 'info', 'warn', 'crit'].includes(s.tone) ? s.tone : 'fact';
  return `<div class="stat-tile ${tone}${extraClass ? ' ' + extraClass : ''}"><div class="st-l">${esc(s.label || '')}</div><div class="st-v">${esc(s.value || '')}</div>${isStr(s.sub) ? `<div class="st-s">${esc(s.sub)}</div>` : ''}</div>`;
}

// Fixed quantitative health record. Always rendered from metrics.json so the
// hard numbers cannot be dropped or rewritten; the AI chooses only which
// tokens to surface in the band and what they mean in the narrative.
const METRIC_DEFS = {
  'ctx.over15': (m) => {
    const c = m.context || {};
    const list = arr(c.over15List).map((x) => `${x.ref}×${x.turns}`).join(' / ');
    return { label: `超过 ${c.thresholds?.turns ?? 15} 轮的会话`, value: `${num(c.sessionsOver15)} 个`, sub: `占 ${pct(c.over15Share)} 会话${list ? ` · ${list}` : ''}` };
  },
  'ctx.over32': (m) => {
    const c = m.context || {};
    return { label: '单次请求 &gt; 32K', value: `${num(c.over32Calls)} 次`, sub: `${pct(c.over32ShareCalls)} 调用 · ${num(c.over32Sessions)} 会话` };
  },
  'ctx.over64': (m) => {
    const c = m.context || {};
    return { label: '单次请求 &gt; 64K', value: `${num(c.over64Calls)} 次`, sub: `${pct(c.over64ShareCalls)} 调用 · ${num(c.over64Sessions)} 会话` };
  },
  'ctx.peak': (m) => {
    const c = m.context || {};
    return { label: '单次上下文峰值', value: compact(c.peakPromptTokens), sub: `tokens · ${c.peakSession?.ref || '—'} ${c.peakSession?.title || '—'}` };
  },
  'cache.hit': (m) => {
    const t = m.totals || {};
    return { label: '缓存命中率', value: pct(t.cacheHitRate), sub: `cacheRead ${compact(t.cacheReadTokens)} / prompt ${compact(t.promptTokens)}` };
  },
  'cache.read': (m) => {
    const t = m.totals || {};
    return { label: '缓存读取 tokens', value: compact(t.cacheReadTokens), sub: `占输入 ${pct(t.promptTokens ? t.cacheReadTokens / t.promptTokens : 0)}` };
  },
  'health.failedTools': (m) => {
    const h = m.health || {};
    return { label: '工具失败', value: `${num(h.failedTools)} 次`, sub: `工具调用 ${num(m.tools?.toolCalls)} 次，失败率 ${pct(m.tools?.toolCalls ? h.failedTools / m.tools.toolCalls : 0)}` };
  },
  'health.turnErrors': (m) => {
    const h = m.health || {};
    const err = h.turnEndReasons?.error || 0;
    const ab = (h.turnEndReasons?.aborted || 0) + (h.turnEndReasons?.blocked || 0);
    const mx = h.turnEndReasons?.['max-tokens'] || 0;
    return { label: '非正常结束', value: `${num(h.turnErrors)} 次`, sub: `error ${num(err)} · aborted/blocked ${num(ab)} · max-tokens ${num(mx)}` };
  },
  'health.headerChanges': (m) => {
    const h = m.health || {};
    return { label: '请求头变更（前缀扰动信号）', value: `${num(h.headerChanges)} 次`, sub: `reasons: ${Object.entries(h.headerReasons || {}).map(([k, v]) => `${k} ${v}`).join(' · ') || '—'}` };
  },
  'tools.write': (m) => {
    const t = m.tools || {};
    return { label: '整文件写入 write', value: `${num(t.writeCalls)} 次`, sub: `${num(t.writeLines)} 行 · ${num(t.writeChars)} 字符 · edit ${num(t.editCalls)} / patch ${num(t.patchCalls)}` };
  },
  'tools.output': (m) => {
    const t = m.tools || {}, th = m.thinking || {};
    return { label: '模型输出 tokens', value: compact(m.totals?.outputTokens), sub: `其中可测思考 Token ${compact(th.reasoningTokens)}` };
  },
  'tools.edit': (m) => {
    const t = m.tools || {};
    return { label: '增量修改 edit / patch', value: `${num(t.editCalls)} / ${num(t.patchCalls)}`, sub: `对比整写 ${num(t.writeCalls)} 次` };
  },
  'tools.ask': (m) => {
    const t = m.tools || {};
    const pe = m.promptEvolution || {};
    const n = (pe.early?.turns || 0) + (pe.late?.turns || 0);
    const avgChars = n ? ((pe.early?.avgChars || 0) * (pe.early?.turns || 0) + (pe.late?.avgChars || 0) * (pe.late?.turns || 0)) / n : 0;
    return { label: '提问侧投入', value: `${num(m.totals?.conversationTurns)} 人轮`, sub: `提问均 ${num(avgChars, 0)} 字 · 附件 ${num(t.attachments)} 个 · 助手代码块 ${num(t.codeBlocks)} 个` };
  },
  'model.paid': (m) => {
    const l = m.ledger || {};
    const top = arr(l.models).filter((x) => (x.apiCny || 0) > 0).sort((a, b) => b.apiCny - a.apiCny).slice(0, 2).map((x) => `${x.model} ${money(x.apiCny)}`).join(' · ');
    return { label: '账本付费模型', value: money(m.totals?.cost?.api ?? 0), sub: top || '本期无付费模型' };
  },
};

function metricBand(tokens, metrics) {
  const list = arr(tokens).slice(0, 4);
  if (!list.length) return '';
  return `<div class="metric-band">${list.map((tk) => {
    const def = METRIC_DEFS[tk];
    if (!def) return '';
    const d = def(metrics);
    return `<div class="metric-cell"><div class="mc-l">${d.label}</div><div class="mc-v"><b>${d.value}</b><small>${d.sub}</small></div></div>`;
  }).join('')}</div>`;
}

// `lede` is the AI's page-opening judgment (optional); when absent the section
// header alone carries the title.
function econLede(lede, badge) {
  if (!lede || !isStr(lede.headline)) return '';
  return `<div class="econ-lede"><span class="badge">${esc(badge || 'AI 解读 · 本页判断')}</span><h3>${esc(lede.headline)}</h3>${isStr(lede.intro) ? `<p>${esc(lede.intro)}</p>` : ''}</div>`;
}

function statRow(stats) {
  const list = arr(stats).slice(0, 4);
  if (!list.length) return '';
  return `<div class="stat-row n${list.length}">${list.map((s) => statTile(s)).join('')}</div>`;
}

function cutCard(x) {
  const reuse = x.kind === 'reuse';
  const prompt = x.newChatPrompt;
  const refs = x.ref ? refChips([x.ref], 1) : '';
  return `<div class="cut-card">
    <div class="cut-head"><div class="cut-main">${refs}<span class="cut-node">${esc(x.node)}</span></div>${isStr(x.title) ? `<span class="chip">${esc(x.title)}</span>` : ''}${reuse ? '<span class="chip orange">不必新开 · 改法</span>' : ''}</div>
    <p class="cut-why">${esc(x.why)}</p>
    ${isStr(prompt) ? `<div class="cut-label${reuse ? ' reuse' : ''}">${reuse ? '在原会话里这样说 / 这样做' : '新会话开场白 · 可直接粘贴'}</div><div class="cut-new${reuse ? ' reuse' : ''}">${esc(prompt)}</div>` : ''}
  </div>`;
}

function sheet4(metrics, ins) {
  const c = metrics.context || {};
  const econ = ins.economics || {};
  const ctx = econ.context || {};
  const tokens = arr(ctx.metrics).length ? ctx.metrics : ['ctx.over15', 'ctx.over32', 'ctx.over64', 'ctx.peak'];
  const cuts = arr(ctx.cuts).slice(0, 4);
  const stats = arr(ctx.stats).slice(0, 4);
  // When the AI gives its own headline, put it in a prominent lede and keep the
  // section header neutral. Without one, the fixed section title carries it.
  const own = isStr(ctx.headline);
  const headTitle = own ? '上下文：先看事实' : '上下文体检';
  const headSub = own ? '固定阈值只是体检记录，不是判决；这一期的上下文说明了什么，由审计师读完证据后自己下结论。' : '';
  return `<section class="sheet">
    ${sectionHead('04', 'TOKEN ECONOMICS · I', headTitle, headSub)}
    ${metricBand(tokens, metrics)}
    ${own ? econLede({ headline: ctx.headline, intro: ctx.intro }, 'AI 解读 · 本页判断') : (isStr(ctx.intro) ? `<div class="econ-lede"><span class="badge">AI 解读</span><p>${esc(ctx.intro)}</p></div>` : '')}
    ${statRow(stats)}
    ${cuts.length ? `<div class="subhead" style="margin:2px 0 4px"><h3>审计师建议的处置</h3><span>每条依据具体到会话与节点；没有值得写的就不写</span></div>
    <div class="ctx-cuts${cuts.length === 1 ? ' one' : ''}">${cuts.map(cutCard).join('')}</div>` : ''}
    <div class="method-line"><b>口径</b>　&gt;32K（${num(c.thresholds?.k32 ?? 32768)}）/ &gt;64K（${num(c.thresholds?.k64 ?? 65536)}）指单次 assistant 请求的输入 Token 总量（含缓存读取），不是会话总量；&gt;${num(c.thresholds?.turns ?? 15)} 轮按该会话截至期末的全期人轮计算，跨期会话不会被洗白。上下文“长”不等于“浪费”，是否白付要看话题是否已切换、历史是否还在被用到。账本只记到会话 / 日 / 模型粒度，无法把费用拆到单轮或单次请求。${isStr(ctx.note) ? `<br>${esc(ctx.note)}` : ''}</div>
    ${footer(metrics, 4)}
  </section>`;
}

function practiceCard(p, idx) {
  const cases = arr(p.cases).slice(0, 3);
  const figs = arr(p.stats).slice(0, 4);
  const actions = arr(p.actions).slice(0, 3);
  return `<article class="practice" data-id="${esc(p.id || '')}">
    <div class="pr-top"><span class="pr-k">议题 ${String(idx + 1).padStart(2, '0')}</span>${p.tag ? `<span class="chip">${esc(p.tag)}</span>` : ''}</div>
    ${isStr(p.title) ? `<div class="pr-t">${esc(p.title)}</div>` : ''}
    <p class="pr-core">${esc(p.headline || '')}</p>
    ${isStr(p.intro) ? `<p class="pr-intro">${esc(p.intro)}</p>` : ''}
    ${figs.length ? `<div class="pr-figs">${figs.map((s) => `<div class="pr-fig"><b>${esc(s.value || '')}</b><span>${esc(s.label || '')}${isStr(s.sub) ? ` · ${esc(s.sub)}` : ''}</span></div>`).join('')}</div>` : ''}
    ${cases.map((c) => `<div class="case">
      <div class="case-t">${c.ref ? refChips([c.ref], 1) + ' ' : ''}${esc(c.title)}</div>
      <div class="case-d">${esc(c.detail)}</div>
      ${isStr(c.better) ? `<div class="case-b">${esc(c.better)}</div>` : ''}
    </div>`).join('')}
    ${actions.length ? `<ul class="pr-actions">${actions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
    ${isStr(p.action) ? `<div class="pr-next"><b>下个周期 → </b>${esc(p.action)}</div>` : ''}
    ${isStr(p.note) ? `<div class="pr-note">${esc(p.note)}</div>` : ''}
  </article>`;
}

// Choose a grid density from the amount of text the AI actually wrote, so a
// single deep finding gets the full page width while six short ones still fit.
function practiceWeight(p) {
  const len = (s) => (typeof s === 'string' ? s.length : 0);
  let w = len(p.headline) + len(p.intro) + len(p.title) * 2 + len(p.action);
  for (const c of arr(p.cases)) w += len(c.title) + len(c.detail) * 1.15 + len(c.better) * 1.15 + 60;
  for (const a of arr(p.actions)) w += len(a) + 20;
  for (const s of arr(p.stats)) w += 50;
  return w;
}

function practiceLayout(list) {
  const rows = [];
  let i = 0;
  while (i < list.length) {
    const left = list.length - i;
    const w = practiceWeight(list[i]);
    if (w >= 560) { rows.push([i, 1, 'full']); i += 1; }
    else if (left === 1) { rows.push([i, 1, 'full']); i += 1; }
    else if (w <= 190 && left >= 3 && practiceWeight(list[i + 1]) <= 190 && practiceWeight(list[i + 2]) <= 190) { rows.push([i, 3, 'cols3']); i += 3; }
    else { rows.push([i, 2, 'cols2']); i += 2; }
  }
  return rows;
}

function sheet5(metrics, ins) {
  const m = metrics, t = m.totals, lg = m.ledger || {};
  const econ = ins.economics || {};
  const practices = arr(econ.practices).slice(0, 6);
  const rows = practiceLayout(practices);
  const body = rows.map(([start, count, cls], r) => `${r === 2 && practices.length > 3 ? '<div class="pg-break"></div>' : ''}<div class="practice-grid ${cls}">${practices.slice(start, start + count).map((p, k) => practiceCard(p, start + k)).join('')}</div>`).join('');
  const none = `<div class="panel"><div class="pr-core" style="font-size:11px;margin-bottom:2px">本期没有足够证据值得单列的“漏水项”</div><div class="pr-intro" style="margin:0">审计师读过逐轮提问与工具记录后，认为其余习惯没有可支撑的独立议题。可对照第 04 页的上下文事实与第 03 页的协作记录自行复核。</div></div>`;
  return `<section class="sheet">
    ${sectionHead('04', 'TOKEN ECONOMICS · II', isStr(econ.headline) ? econ.headline : '使用习惯：逐项审计', isStr(econ.sub) ? econ.sub : '议题、数量与顺序由审计师根据本期证据决定：可以合并，可以只写一条，没有问题就不硬凑。')}
    ${isStr(econ.intro) ? `<div class="econ-lede"><span class="badge">AI 观察 · 本期总览</span><p>${esc(econ.intro)}</p></div>` : ''}
    ${body || none}
    <div class="arbitrage">
      <div class="ak">账本<br>对账</div>
      <div class="ab">日志识别 <b>${num(t.calls)}</b> 次 assistant 调用；cost-meter 账本同期记录 <b>${num(lg.ledgerCalls || 0)}</b> 次模型调用（差额 ${num(Math.max(0, (lg.ledgerCalls || 0) - t.calls))} 次，含日志外的搜索、标题等内部调用）。账本同日期合计 <b>${money(lg.rangeApiCny || 0)}</b>，其中 ${money(lg.outOfScopeApiCny || 0)} 属于未纳入本报告的会话；覆盖 <b>${num(lg.sessionsMatched || 0)}/${num(t.sessions)}</b> 个会话、<b>${num(lg.daysCovered || 0)}/${num(lg.dayCount || 0)}</b> 天。</div>
      <div class="am">${money(t.cost.total)}<small> API 按量扣费</small></div>
    </div>
    <div class="method-line"><b>口径</b>　议题与判断是 AI 审计师基于逐轮提问、工具调用与 usage 记录的归因，证据线索见 evidence.md 与 metrics.json；异常语义分组由脚本按错误码 / 文本规则聚合，只用于计数与定位。费用来自本机 dsh-cost-meter 账本（只有会话 / 日 / 模型粒度，不能拆到单轮或单次调用）。${econ.legacy ? '本文件为旧版结构，四项按原固定主题顺序展示。' : ''} ${isStr(econ.note) ? esc(econ.note) : ''}</div>
    ${footer(m, 5)}
  </section>`;
}

function sheet6(metrics, ins) {
  const m = metrics;
  const rework = arr(ins.rework).slice(0, 2);
  const lib = arr(ins.promptLibrary).slice(0, 3);
  return `<section class="sheet">
    ${sectionHead('05', 'COLLABORATION & PROMPTS', '人机协作与 Prompt 资产', '把返工当作行为税：一个问题问了三遍，省下的不只是时间，也是每一轮重新输入的上下文。')}
    <div class="subhead"><h3>低效拉扯复盘</h3><span>原话为节选；改写版可直接复用</span></div>
    <div class="rework-grid">
      ${rework.map((x) => `<div class="rework">
        <div class="rw-head">${refChips(x.evidence || [], 2)}<div class="rw-issue">${esc(x.issue)}</div></div>
        <div class="rw-label">当时说 · 原话节选</div><div class="rw-old">${esc(x.original)}</div>
        <div class="rw-label">一步到位版</div><div class="rw-new">${esc(x.better)}</div>
        ${x.why ? `<div class="rw-why">${esc(x.why)}</div>` : ''}
      </div>`).join('') || '<div class="panel tiny">insights.json 尚无低效拉扯复盘。</div>'}
    </div>
    <div class="subhead" style="margin-top:8px"><h3>高复用开发 Prompt 模板库</h3><span>专属模板 · 复制后替换 [方括号] 内容</span></div>
    <div class="prompt-lib">
      ${lib.map((x, i) => `<div class="prompt-card">
        <div class="pc-n">0${i + 1}</div>
        <div class="pc-name">${esc(x.name)}</div>
        <div class="pc-when">${esc(x.when)}</div>
        <pre>${esc(x.template)}</pre>
        <div class="pc-why">${esc(x.why)}</div>
        ${refChips(x.evidence || [], 3)}
      </div>`).join('') || '<div class="panel tiny">insights.json 尚无 Prompt 模板库。</div>'}
    </div>
    <div class="note" style="margin-top:8px"><b>使用原则：</b>每个模板都把「目标 · 约束 · 验收 · 输出格式」写死，减少来回澄清；新会话只带上你要改的局部片段和关键行号，不要把整份历史或整个源码包再次附上。</div>
    ${footer(m, 6)}
  </section>`;
}

function sheet7(metrics, ins) {
  const m = metrics;
  const t = m.totals;
  const lg = m.ledger || {};
  const v = ins.verdict || {};
  const score = typeof v.score === 'number' ? clamp(v.score, 0, 100) : 0;
  const actions = arr(ins.actions).slice(0, 3);
  const hw = arr(ins.handwritePrompts);
  const defaultPrompts = ['本周最值得保留的一个工作习惯', '最该立刻停止的一个费钱动作', '下周一准备尝试的 Prompt 改写', '这一周我最想记住的一次「差点放弃」', '如果重来，我会在哪一步新建对话', '再问 AI 之前，我先补上的一句上下文'];
  const prompts = [...hw, ...defaultPrompts].slice(0, 6);
  return `<section class="sheet">
    ${sectionHead('06', 'VERDICT & REFLECTION', '总评与下一周期', 'AI 的评分是起点，不是判决。把这一页打印出来，写下你自己的下一句。')}
    <div class="final-grid">
      <div class="score-panel">
        <div class="score-ring" style="--p:${score}%"><div class="inner"><span class="big">${score || '—'}</span><span class="den">/ 100</span></div></div>
        <div class="score-copy"><div class="sc-l">阶段效能 · TOKEN 性价比评分</div><h3>${esc(v.grade ? `${v.grade} · ` : '')}${esc(ins.headline)}</h3><p>${nl2br(v.summary || '')}</p><span class="grade">AI 审计师评分 · 满分 100</span></div>
      </div>
      <div class="actions-panel">
        <div class="aph">下阶段核心提效动作</div>
        ${actions.map((a, i) => `<div class="action"><div class="an">0${i + 1}</div><div><div class="at">${esc(a.action)}</div><div class="ad">${esc(a.detail)}</div><div class="ai">预期影响：${esc(a.impact)}</div></div></div>`).join('') || '<div class="tiny">暂无下一步动作。</div>'}
      </div>
    </div>
    <div class="handwrite">
      <div class="hwh"><h3>手写复盘留白 · 打印后填写</h3><span>不急着写满。先写一个真正会改的动作。</span></div>
      <div class="handwrite-grid">
        ${prompts.map((p) => `<div class="write-block"><div class="wb-l">${esc(p)}</div>${[0, 1, 2].map(() => '<div class="write-line"></div>').join('')}</div>`).join('')}
      </div>
    </div>
    <div class="method-notes">
      <div><b>口径与边界</b>　范围 ${esc(m.meta.from)} 至 ${esc(m.meta.to)}（${esc(m.meta.tz)}），${m.meta.days} 天；扫描 ${num(m.meta.filesScanned)} 个会话文件，${m.meta.sessionsExcluded ? `排除 ${num(m.meta.sessionsExcluded)} 个会话${m.meta.currentSessionSkipped ? '（含当前报告会话）' : ''}` : '未排除会话'}。金额来自本机 dsh-cost-meter 账本（主口径 API 按量实际扣费 apiCostCny）：本期账本覆盖 ${num(lg.sessionsMatched || 0)}/${num(t.sessions)} 个会话、${num(lg.daysCovered || 0)}/${num(lg.dayCount || 0)} 天，未匹配账本的会话按 ¥0 计；含 Plan 等值 ${money(t.cost.withPlan)}。Output 含未单独上报的思考 Token。输入 = input + cacheRead + cacheWrite。阈值：&gt;32,768 / &gt;65,536 token；长会话按全期人轮严格 &gt;15。思考耗时只统计 stream 中完整 reasoning 块；搜索只数工具调用，不含模型内置搜索（若 provider 未暴露）。</div>
      <div><b>账本来源</b><br>${esc(lg.path || '—')}（读取于 ${esc(lg.loadedAt || '—')}）<br><b>生成</b>　dsh-usage-report · ${esc(m.meta.generatedLocal)}<br>金额：CNY；数据：本机 session.v4.jsonl.zstd + cost-meter ledger。</div>
    </div>
    ${footer(m, 7)}
  </section>`;
}

function renderHtml(metrics, ins, titleOverride) {
  const title = titleOverride || `DSH 使用报告 · ${metrics.meta.from} — ${metrics.meta.to}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <style>${CSS}</style>
</head>
<body>
${sheet1(metrics, ins)}
${sheet2(metrics, ins)}
${sheet3(metrics, ins)}
${sheet4(metrics, ins)}
${sheet5(metrics, ins)}
${sheet6(metrics, ins)}
${sheet7(metrics, ins)}
</body>
</html>`;
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null;
}

function maybePdf(htmlPath, outDir, chrome) {
  if (!chrome) return { ok: false, reason: '未找到 Chrome/Chromium；可在浏览器里打开 report.html 后打印为 PDF。' };
  const pdfPath = path.join(outDir, 'report.pdf');
  const flag = `--print-to-pdf=${pdfPath}`;
  const r = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-pdf-header-footer', '--print-to-pdf-no-header', flag, `file://${htmlPath}`], { timeout: 90000 });
  return r.status === 0 && fs.existsSync(pdfPath) ? { ok: true, path: pdfPath } : { ok: false, reason: (r.stderr || r.stdout || '').toString().split('\n').slice(-3).join(' ') || 'Chrome 打印失败' };
}

function main() {
  let args;
  try {
    args = parseArgs({
      options: {
        metrics: { type: 'string' }, insights: { type: 'string' }, out: { type: 'string' },
        title: { type: 'string' }, pdf: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
    }).values;
  } catch (e) {
    console.error(e.message + '\n\n' + usage()); process.exit(2);
  }
  if (args.help) { console.log(usage()); return; }
  if (!args.metrics) { console.error('--metrics 必填\n\n' + usage()); process.exit(2); }
  const metricsPath = path.resolve(args.metrics);
  const metrics = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
  if (!metrics.meta || !metrics.totals) { console.error('metrics.json 不是 collect.mjs 的输出'); process.exit(2); }
  if (!metrics.health?.turnErrorList || !metrics.health?.toolFailureList) console.error('提示：metrics.json 由旧版 collect.mjs 生成，缺少异常语义分组；建议重新运行 collect.mjs。');
  const outDir = path.resolve(args.out || path.dirname(metricsPath));
  fs.mkdirSync(outDir, { recursive: true });
  sessionMapFromMetrics(metrics);

  let insights = null;
  let usedFallback = false;
  const insightsPath = args.insights ? path.resolve(args.insights) : null;
  if (insightsPath && fs.existsSync(insightsPath)) {
    try { insights = JSON.parse(fs.readFileSync(insightsPath, 'utf8')); }
    catch (e) { console.error(`insights.json 解析失败: ${e.message}`); process.exit(2); }
    const v = validateInsights(insights, metrics);
    const errs = Array.isArray(v) ? v : v.errors;
    if (errs.length) {
      console.error('insights.json 校验失败：\n' + errs.map((e) => ' - ' + e).join('\n'));
      console.error('\n请对照 references/insights.schema.json 修正后重试。');
      process.exit(2);
    }
    if (v.warnings?.length) console.error('提示：\n' + v.warnings.map((e) => ' - ' + e).join('\n'));
    insights = adoptLegacy(insights, metrics);
  } else {
    usedFallback = true;
    insights = fallbackInsights(metrics);
  }

  const html = renderHtml(metrics, insights, args.title);
  const htmlPath = path.join(outDir, 'report.html');
  fs.writeFileSync(htmlPath, html);
  console.log(`渲染完成 → ${htmlPath}`);
  if (usedFallback) console.log('提示：未提供 insights.json，本次是数据骨架；AI 章节显示待审计占位。');
  else console.log(`已用 insights：评分 ${typeof insights.verdict?.score === 'number' ? insights.verdict.score : '—'}/100 · ${insights.headline}`);

  if (args.pdf) {
    const r = maybePdf(htmlPath, outDir, findChrome());
    if (r.ok) console.log(`PDF → ${r.path}`);
    else console.error(`PDF 未生成：${r.reason}`);
  }
}

main();
