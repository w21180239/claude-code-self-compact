import type { EngineInterface, Register, Timer } from 'claude-code'

// ---- options ----

export type Lang = 'en' | 'zh'

export type Config = {
  language: Lang
  enabled: boolean
  /** Lines above P, the learned post-compact size, in thousand tokens. */
  quietGainK: number
  steerGainK: number
  quietAfterMin: number
  silentCompact: boolean
  releaseStopHooks: boolean
}

export const DEFAULTS: Config = {
  language: 'en',
  enabled: true,
  quietGainK: 70,
  steerGainK: 130,
  quietAfterMin: 3,
  silentCompact: true,
  releaseStopHooks: false,
}

const num = (v: unknown): number | undefined => {
  const n = Number(v)
  return v === undefined || v === null || v === '' || !Number.isFinite(n) ? undefined : n
}

const bool = (v: unknown, d: boolean): boolean => (d ? !(v === false || v === 'false' || v === '0') : v === true || v === 'true' || v === '1')

export function configFrom(options: Record<string, unknown> | undefined): Config {
  const o = options ?? {}
  return {
    language: o.language === 'zh' ? 'zh' : 'en',
    enabled: bool(o.enabled, DEFAULTS.enabled),
    quietGainK: num(o.quietGainK) ?? DEFAULTS.quietGainK,
    steerGainK: num(o.steerGainK) ?? DEFAULTS.steerGainK,
    quietAfterMin: Math.max(1, num(o.quietAfterMin) ?? DEFAULTS.quietAfterMin),
    silentCompact: bool(o.silentCompact, DEFAULTS.silentCompact),
    releaseStopHooks: bool(o.releaseStopHooks, DEFAULTS.releaseStopHooks),
  }
}

export const DEPRECATED_KEYS = [
  'minSavingK', 'nudgeStartPct', 'urgentPct', 'floorPct', 'floorCalls', 'nodeCalls', 'workCalls', 'urgentK', 'compactCostK', 'nudgeStepPct',
  'hotWindow', 'refInlineK', 'skillBudgetK', 'autoNodes', 'turnEndCheck', 'idleColdGate', 'idleCompact', 'idleCompactAfterMin', 'exitCompact',
] as const

/** Removed option keys that are still set; ignored. */
export function deprecatedKeys(options: Record<string, unknown> | undefined): string[] {
  const o = options ?? {}
  return DEPRECATED_KEYS.filter((key) => o[key] !== undefined)
}

// ---- UI strings ----

// Everything the user or the model reads. Add a language here and to `Lang`.
const EN = {
  gateNoUsage: 'Context usage is not available yet (before the first request); try again shortly.',
  gateBelow: (pct: number, used: string, needPct: number, need: string) =>
    `Context is ${pct}% (${used}), below the compaction threshold ${needPct}% (${need}): compacting now does not pay off, keep working.`,
  denySubagent: 'compact_now is only available to the main session, not to subagents.',
  denyNonInteractive: 'compact_now requires an interactive session or an Orca structured chat.',
  denyDisabled: 'compact_now is disabled (enabled=false or DISABLE_COMPACT=1).',
  denyBusy: 'A compaction is already running; keep working.',
  denyInvalid: (missing: string) => `The handoff has missing or invalid fields: ${missing}. Complete it and call again.`,
  confirmBelow: (pct: number, needPct: number) => `Context is ${pct}%, below the compaction line ${needPct}%: compacting now saves little. Compact anyway?`,
  confirmYes: 'Compact now',
  confirmNo: 'Keep working',
  denyDeclined: 'The user chose not to compact below the threshold; keep working.',
  denyAskFailed: (error: string) => `The confirmation dialog did not get an answer (${error}). Tell the user to type /compact to compact now.`,
  denyNoHome: 'Cannot find the home directory, so the handoff cannot be written.',
  denyWriteFailed: (err: string) => `Writing the handoff failed: ${err}`,
  statusQueued: (node: string) => `compact queued · ${node}`,
  statusCompacting: 'compacting…',
  queued: (pct: number) =>
    `Queued (context ${pct}%): the plugin compacts after this turn ends and then continues. End the turn now with one line and call no more tools.`,
  staleNote:
    '[self-compact] The queued compact_now expired (several tool calls followed, so the handoff no longer reflects the current state) and was dropped. ' +
    'To still compact, call compact_now again with the latest state.',
  toastFailed: (reason: string) => `Compaction not run: ${reason}`,
  noteFailed: (reason: string) =>
    `[self-compact] The queued compact_now could not run (${reason}) and was given up. To still compact, call it again with the latest state.`,
  toastDone: (before: string, after: string) => `compacted ${before}% → ${after}%`,
  steer: (pct: number) =>
    `[self-compact] Context ${pct}%. Call compact_now as soon as the current edit or command is complete, before starting the next step; work resumes at next by itself. ` +
    'You judge the moment: finish a step whose details a summary would lose (a debugging loop, a comparison with values just measured) first. Open questions, running background jobs and unsent drafts are not reasons to wait: write them verbatim in pending. The only reason to continue is a half-applied change, or a task that ends within a few calls.',
  stopReason: 'compact queued: ending this turn so it can run, then work continues automatically.',
  preamble:
    'This compaction was started by the model in the middle of a task. Write the summary from the handoff below: ' +
    'keep "Standing orders" verbatim, never paraphrase; list every "Pending" item with how it reports back; end the summary with "Next step". ' +
    'Copy exactly, never paraphrase: file paths with line numbers, function signatures and load-bearing code lines, error strings, numbers and IDs, the original request and how the goal changed since. ' +
    'Drop: logs whose result is already stated, repeated reads of the same file, the step-by-step path to a conclusion, and dead ends (keep the lesson of each in one line).',
  autoPreamble:
    'The model did not request this compaction, so there is no handoff. Write the summary so work can resume without the transcript: keep every instruction the user gave verbatim. ' +
    'Copy verbatim, never paraphrase: any question to the user that is still unanswered, with all its options; every unsent draft in full; every running background job with its id and how it reports back; file paths, commands, error strings, numbers and IDs. ' +
    'List the open items. End with "Next step": the work in progress, or who or what it waits for. When nothing is left to do, state plainly that the task is finished and the next turn waits for the user; do not invent follow-up work.',
  judge:
    'The session is quiet and its context is large. Decide whether this is a good point to compact it. You have no tools here; the user does not see this answer.\n' +
    'Ask one thing: would the next step go worse from a good summary plus the files on disk than from the full context?\n' +
    'COMPACT when a piece of work is closed, the task is finished, or the next step can start from a summary. These are not reasons to wait, a summary carries them verbatim: ' +
    'a question or draft waits for the user; a background job runs and its result can be read on its own; nothing or little is left to do (the next message still pays for the whole context).\n' +
    'WAIT when the next step needs detail that exists only in this context and a summary would lose: a debugging loop with a live hypothesis, a change applied halfway, ' +
    'a result about to be compared with many values just measured, a long text being revised turn by turn and not saved in a file.\n' +
    'First line: exactly COMPACT or WAIT, then ": " and the reason in one short sentence. ' +
    'After COMPACT, add up to 15 lines for the summarizer: where the work stands, the next step, and the details it must keep verbatim.',
  hJudge: 'Notes from the model for this summary',
  silentNote: '[self-compact] The context was compacted while the session was quiet.',
  prevHandoff: 'Carried over from the previous handoff of this session (check against the transcript; drop what is finished):',
  tail: (path: string) => `Full handoff written to: ${path} (readable after compaction)`,
  none: '(none)',
  hTitle: (node: string) => `# Node handoff: ${node}`,
  hObjective: 'Objective',
  hStanding: "Standing orders (user's words)",
  hDecisions: 'Decisions',
  hArtifacts: 'Artifacts',
  hPending: 'Pending',
  hDone: 'Done',
  hNext: 'Next step',
  hDropped: 'Dropped threads',
  hLanguage: 'Language rules',
  hLessons: 'Lessons from dead ends',
  hIntent: 'Original request',
  hRecent: 'Recent user messages',
  hLastAnswer: 'Last answer (verbatim)',
  langChatLabel: 'Chat: ',
  langSep: ' | ',
  langName: { zh: 'Chinese', en: 'English' },
  langInstruction: (chat: string | undefined) =>
    chat === undefined
      ? "The summary's first section is 'Language rules', copying each rule verbatim."
      : `Language: write the summary in ${chat}; its first section is 'Language rules', copying each outputs rule verbatim.`,
  langReinforce: (line: string) => `[self-compact] Language rules still apply: ${line}`,
  contMarker: '[self-compact] Node "',
  contHead: (node: string, before: number, after: string, path: string) => `[self-compact] Node "${node}" compacted (context ${before}% → ${after}). Handoff: ${path}`,
  contUnknown: 'unknown',
  contNext: (next: string) => `Next step: ${next}`,
  contNextFallback: 'compacted, continue with the latest user instruction',
  contStanding: "Standing orders (user's words):",
  contPending: 'Pending:',
  contClosing: 'Continue with the next step; reread the handoff for details.',
  contRecall: (sid: string, claudeDir: string) =>
    `The summary drops detail. When you need an exact error string, value, path or command from before compaction, grep the transcript ${claudeDir}/projects/*/${sid}.jsonl instead of guessing or redoing the work.`,
  description: `Compact your own context, then resume at \`next\`. The default is to compact: call this once the current edit or command is complete, before starting the next step. Open questions, running background jobs and unsent drafts are not reasons to wait: write them verbatim in pending. The only reason to continue is a half-applied change, or a task that ends within a few calls.

The call queues: the plugin compacts after the turn ends, then prompts you to continue. A small context is denied. After "Queued", end the turn with one line and call no more tools.`,
  node: 'Node type in one sentence, e.g. "plan written -> start implementation"',
  objective: 'Goal of the whole task',
  standing_orders: 'The user\'s "don\'t/must" rules, authorisations and preferences, verbatim; may be an empty array',
  decisions: 'Decisions made and why',
  artifacts: 'Artifact paths or links (spec, plan, MR, branch); may be an empty array',
  pending: 'Verbatim: questions waiting for the user with their options, unsent drafts, running background jobs with ids, and how each reports back; may be an empty array',
  done: 'What is done, briefly',
  next: 'The first concrete action after compaction',
  drop: 'Threads explicitly dropped (optional)',
  lessons: 'What failed and why, one line each, so it is not retried (optional)',
  language: 'Fill in the language rules this session actually uses, not global defaults: chat = the conversation language as the user set it, outputs = one rule per channel (code, commit, PR, spec, outgoing text) in the user\'s words.',
  user_requested: 'true only when the user\'s latest message explicitly asked to compact. Below the line the plugin then asks the user to confirm in a dialog instead of denying. Never set it on your own initiative.',
}

type Strings = typeof EN

const ZH: Strings = {
  gateNoUsage: '上下文用量暂不可用（首次请求之前），稍后再试。',
  gateBelow: (pct, used, needPct, need) =>
    `当前上下文 ${pct}%（${used}），低于压缩门槛 ${needPct}%（${need}）：现在压不划算，继续工作。`,
  denySubagent: 'compact_now 只能由主会话调用，subagent 不可用。',
  denyNonInteractive: '此非交互会话不支持 compact_now。请使用交互会话或 Orca 聊天。',
  denyDisabled: 'compact_now 已禁用（enabled=false 或 DISABLE_COMPACT=1）。',
  denyBusy: '已有一次压缩正在进行，继续工作。',
  denyInvalid: missing => `handoff 缺少或无效的字段：${missing}。补全后重新调用。`,
  confirmBelow: (pct, needPct) => `当前上下文 ${pct}%，低于压缩线 ${needPct}%：现在压缩省不了多少。仍要压缩吗？`,
  confirmYes: '现在压缩',
  confirmNo: '继续工作',
  denyDeclined: '用户选择不在门槛以下压缩，继续工作。',
  denyAskFailed: (error) => `确认框没有拿到回答（${error}）。请告诉用户直接输入 /compact 压缩。`,
  denyNoHome: '找不到用户主目录，无法写入交接单。',
  denyWriteFailed: err => `交接单写入失败：${err}`,
  statusQueued: node => `compact 已排队 · ${node}`,
  statusCompacting: 'compacting…',
  queued: pct => `已排队（上下文 ${pct}%）：本轮结束后自动压缩并续接。现在用一行话收尾本轮，不要再调用任何工具。`,
  staleNote:
    '[self-compact] 排队的 compact_now 已过期（之后又调用了多个工具，交接单不再反映当前状态），已丢弃。' +
    '若仍要压缩，请用最新状态重新调用 compact_now。',
  toastFailed: reason => `压缩未执行：${reason}`,
  noteFailed: reason =>
    `[self-compact] 排队的 compact_now 未能执行（${reason}），已放弃。若仍需压缩，请用最新状态重新调用。`,
  toastDone: (before, after) => `压缩 ${before}% → ${after}%`,
  steer: pct =>
    `[self-compact] 上下文 ${pct}%。当前这处编辑或这条命令一完成，就调用 compact_now，再开始下一步；压完会自动按 next 接着做。` +
    '时机由你判断：如果这一步要用到摘要会丢的细节（调试循环、和刚量出的数值对照），先把它做完。没答的问题、在跑的后台任务、没发的草稿都不是等待的理由：逐字写进 pending。只有改动做到一半，或任务再有几次调用就结束时，才继续。',
  stopReason: 'compact 已排队：先结束本轮以执行压缩，随后自动续接。',
  preamble:
    '这是模型在任务中途主动发起的压缩，请按下面的交接单写摘要：' +
    '「常驻指令」逐字保留，不要转述；「待处理」每一项都要列出，写明各自如何回报；摘要以「下一步」收尾。' +
    '以下内容原样照抄、不要转述：带行号的文件路径、函数签名和关键代码行、报错原文、数值和 ID、用户最初的需求及之后目标的变化。' +
    '可以丢掉：结论已写明的日志、同一文件的重复读取、得出结论的逐步过程、走不通的路（每条留一行教训）。',
  autoPreamble:
    '这次压缩不是模型发起的，没有交接单。请把摘要写到无需原始对话也能接着干：用户给过的每一条指令逐字保留。' +
    '以下内容逐字照抄、不要转述：还没得到用户回答的问题及其全部选项；没发出的草稿全文；在跑的每个后台任务，带 ID 和回报方式；文件路径、命令、报错原文、数值和 ID。' +
    '列出未完成事项。以「下一步」收尾：正在做什么，或在等谁、等什么。如果已经没有要做的事，就直说任务已完成、下一轮等用户发话，不要编造后续工作。',
  judge:
    '会话现在安静，上下文已经很大。请判断现在是不是压缩的合适节点。这里没有工具可用，用户看不到这条回答。\n' +
    '只问一件事：下一步如果只靠一份好的摘要加磁盘上的文件来做，会不会比带着完整上下文做得差？\n' +
    '一块工作已收尾、任务已完成，或下一步能从摘要开始时，回答 COMPACT。以下都不是等待的理由，摘要会逐字带上：' +
    '有问题或草稿在等用户；后台任务在跑，而它的结果可以单独看懂；没有或只剩一点工作（下一条消息仍要为整个上下文付费）。\n' +
    '下一步要用到只存在于当前上下文、摘要会丢的细节时，回答 WAIT：调试循环进行中、假设还没验证；改动只做到一半；' +
    '马上要拿结果和刚量出的一批数值逐项对照；一份长文本正逐轮修改，又没有存成文件。\n' +
    '第一行只写 COMPACT 或 WAIT，接 ": " 和一句话理由。' +
    '回答 COMPACT 时，再给写摘要的人最多 15 行：做到哪了、下一步是什么、哪些细节必须逐字保留。',
  hJudge: '模型给这份摘要的说明',
  silentNote: '[self-compact] 会话安静时压缩过上下文。',
  prevHandoff: '以下沿用本会话上一份交接单（请对照对话核实，已完成的可丢）：',
  tail: path => `完整交接单已写入：${path}（压缩后可回读）`,
  none: '（无）',
  hTitle: node => `# 节点交接：${node}`,
  hObjective: '目标',
  hStanding: '常驻指令（用户原话）',
  hDecisions: '已定决定',
  hArtifacts: '产物',
  hPending: '待处理',
  hDone: '已完成',
  hNext: '下一步',
  hDropped: '丢弃的支线',
  hLanguage: '语言约定',
  hLessons: '走不通的路及教训',
  hIntent: '用户最初的需求',
  hRecent: '用户最近原话',
  hLastAnswer: '最近一条回答（逐字）',
  langChatLabel: '对话：',
  langSep: '｜',
  langName: { zh: '中文', en: '英文' },
  langInstruction: chat =>
    chat === undefined
      ? '摘要的第一节是「语言约定」，各条规则原样照抄。'
      : `用「${chat}」写摘要；摘要的第一节是「语言约定」，outputs 各条规则原样照抄。`,
  langReinforce: line => `[self-compact] 语言约定仍然有效：${line}`,
  contMarker: '节点「',
  contHead: (node, before, after, path) => `节点「${node}」已压缩（上下文 ${before}% → ${after}）。交接单：${path}`,
  contUnknown: '未知',
  contNext: next => `下一步：${next}`,
  contNextFallback: '已压缩，按用户最新指令继续',
  contStanding: '常驻指令（用户原话）：',
  contPending: '待处理：',
  contClosing: '先按下一步继续；需要细节回读交接单。',
  contRecall: (sid, claudeDir) =>
    `摘要会丢细节。需要压缩前的报错原文、数值、路径或命令时，grep transcript ${claudeDir}/projects/*/${sid}.jsonl，不要猜，也不要重做。`,
  description: `压缩你自己的上下文，压完按 next 接着做。默认就是压：当前这处编辑或这条命令一完成，就调用，再开始下一步。没答的问题、在跑的后台任务、没发的草稿都不是等待的理由：逐字写进 pending。只有改动做到一半，或任务再有几次调用就结束时，才继续。

调用只排队：本轮结束后插件压缩，再发续接消息。上下文还小时会被拒绝。收到「已排队」后用一行话收尾本轮，不要再调用任何工具。`,
  node: '节点类型，一句话，如"plan 已落盘 → 开始实现"',
  objective: '整个任务的目标',
  standing_orders: '用户的"不要/必须"、授权、偏好，原话；可为空数组',
  decisions: '已定决定及原因',
  artifacts: '产物路径或链接（spec、plan、MR、分支）；可为空数组',
  pending: '逐字写：等用户回答的问题及选项、没发的草稿、在跑的后台任务（带 ID），各自如何回报；可为空数组',
  done: '已完成的事，简述',
  next: '压缩后的第一步具体动作',
  drop: '明确丢弃的支线（可选）',
  lessons: '试过不行的做法及原因，每条一行，免得重试（可选）',
  language: '填本会话实际在用的语言约定，不是全局默认：chat 写用户设定的对话语言，outputs 每个渠道（代码、commit、PR、spec、对外文字）一条，用用户的原话。',
  user_requested: '仅当用户最新一条消息明确要求压缩时填 true。低于压缩线时插件会弹选择题让用户确认，而不是直接拒绝。不要自己主动填。',
}

export const STRINGS: Record<Lang, Strings> = { en: EN, zh: ZH }

const S = (): Strings => STRINGS[state.cfg.language]

const k = (n: number): string => `${Math.round(n / 1000)}k`

// ---- lines ----

// limit: the engine's compaction window (autoCompactWindow), at most window; the base of every percent, as in /context.
export type Usage = { tokens?: number; window?: number; limit?: number }

/** Context fill, 0-100 with one decimal; undefined before the first request. */
export function pctOf(u: Usage): number | undefined {
  const base = u.limit || u.window
  if (u.tokens === undefined || !base) return undefined
  return Math.round((u.tokens / base) * 1000) / 10
}

/** floor: compact_now is refused below it. quiet: a silent compaction after a turn. steer: a line to the model during one. */
export type Lines = { floor: number; quiet: number; steer: number }

// A compaction frees at least this much, so no line trips again right after one.
const MIN_GAIN = 25_000
const FLOOR_GAIN = 35_000
const CAP_FRAC = 0.8

/** Quiet and steer are capped at 0.8 x limit; nothing is below P + 25k, and the floor never denies what steer asks for. */
export function linesFor(p: number, limit: number, cfg: Config): Lines {
  const line = (gainK: number): number => Math.max(p + MIN_GAIN, Math.min(p + gainK * 1_000, CAP_FRAC * limit))
  const steer = line(cfg.steerGainK)
  return { floor: Math.min(p + FLOOR_GAIN, steer), quiet: line(cfg.quietGainK), steer }
}

const REF_LIMIT = 1_000_000

const currentLines = (u: Usage): Lines =>
  linesFor(pickP(state.profile, state.cwd ?? '', state.sessionP, state.baseline), u.limit ?? u.window ?? REF_LIMIT, state.cfg)

export type GateResult = { ok: true; pct: number } | { ok: false; reason: string; pct?: number; needPct?: number }

/** compact_now's gate: at or above the floor. */
export function gate(u: Usage, line: number, lang: Lang): GateResult {
  const pct = pctOf(u)
  const base = u.limit || u.window
  if (pct === undefined || u.tokens === undefined || !base) return { ok: false, reason: STRINGS[lang].gateNoUsage }
  if (u.tokens >= line) return { ok: true, pct }
  const needPct = Math.round((line / base) * 1000) / 10
  return { ok: false, pct, needPct, reason: STRINGS[lang].gateBelow(pct, k(u.tokens), needPct, k(line)) }
}

// ---- handoff ----

/** Per-channel language rules: `chat` is the conversation language, each `outputs` entry one rule in the user's words. */
export type LangRules = { chat: string; outputs: string[] }

export type Handoff = {
  node: string
  objective: string
  standing_orders: string[]
  decisions: string[]
  artifacts: string[]
  pending: string[]
  done: string[]
  next: string
  drop?: string[]
  lessons?: string[]
  language?: LangRules
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText)

export type HandoffCheck = { ok: true; h: Handoff } | { ok: false; missing: string[] }

/** A malformed `language` counts as absent; it never blocks a compaction. */
function parseLanguage(v: unknown): LangRules | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const o = v as Record<string, unknown>
  if (typeof o.chat !== 'string' || !Array.isArray(o.outputs) || !o.outputs.every(x => typeof x === 'string')) return undefined
  return { chat: o.chat.trim(), outputs: (o.outputs as string[]).map(s => s.trim()).filter(s => s !== '') }
}

/** `standing_orders`, `artifacts` and `pending` may be empty arrays (a block can end with no file or link); every other field but `drop` and `lessons` is required. */
export function validateHandoff(x: unknown): HandoffCheck {
  const o = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>
  const missing: string[] = []
  for (const f of ['node', 'objective', 'next'] as const) if (!isText(o[f])) missing.push(f)
  for (const f of ['standing_orders', 'artifacts', 'pending'] as const) if (!isTexts(o[f])) missing.push(f)
  for (const f of ['decisions', 'done'] as const) {
    if (!isTexts(o[f]) || (o[f] as string[]).length === 0) missing.push(f)
  }
  for (const f of ['drop', 'lessons'] as const) if (o[f] !== undefined && !isTexts(o[f])) missing.push(f)
  if (missing.length > 0) return { ok: false, missing }
  const { node, objective, standing_orders, decisions, artifacts, pending, done, next } = o as Handoff
  const h: Handoff = { node, objective, standing_orders, decisions, artifacts, pending, done, next }
  if (o.drop !== undefined) h.drop = o.drop as string[]
  if (o.lessons !== undefined) h.lessons = o.lessons as string[]
  const language = parseLanguage(o.language)
  if (language !== undefined) h.language = language
  return { ok: true, h }
}

const bullets = (items: readonly string[]): string => items.map(s => `- ${s}`).join('\n')

// A fence longer than any backtick run inside, so the text stays verbatim.
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(m => m.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}\n${text}\n${fence}`
}

const hasLang = (l: LangRules | undefined): l is LangRules => l !== undefined && (l.chat !== '' || l.outputs.length > 0)

function langBullets(l: LangRules | undefined, lang: Lang): string[] {
  if (!hasLang(l)) return []
  return [...(l.chat !== '' ? [`${STRINGS[lang].langChatLabel}${l.chat}`] : []), ...l.outputs]
}

/** One line: the chat language, then each output rule; the first line of the resume message. */
export function langLine(l: LangRules | undefined, lang: Lang): string | undefined {
  const parts = langBullets(l, lang).map(s => s.replace(/\s+/g, ' '))
  return parts.length === 0 ? undefined : parts.join(STRINGS[lang].langSep)
}

export function renderHandoff(h: Handoff, userMsgs: readonly string[], lang: Lang = 'en', intent?: string): string {
  const t = STRINGS[lang]
  const sec = (title: string): string => `## ${title}`
  const out = [t.hTitle(h.node)]
  const rules = langBullets(h.language, lang)
  if (rules.length > 0) out.push(sec(t.hLanguage), bullets(rules))
  out.push(sec(t.hObjective), h.objective)
  // Skipped when the opening request is still among the recent messages.
  if (intent !== undefined && !userMsgs.includes(intent)) out.push(sec(t.hIntent), fenced(intent))
  out.push(sec(t.hStanding), h.standing_orders.length > 0 ? bullets(h.standing_orders) : t.none)
  if (h.decisions.length > 0) out.push(sec(t.hDecisions), bullets(h.decisions))
  if (h.artifacts.length > 0) out.push(sec(t.hArtifacts), bullets(h.artifacts))
  out.push(sec(t.hPending), h.pending.length > 0 ? bullets(h.pending) : t.none)
  if (h.done.length > 0) out.push(sec(t.hDone), bullets(h.done))
  out.push(sec(t.hNext), h.next)
  if (h.lessons && h.lessons.length > 0) out.push(sec(t.hLessons), bullets(h.lessons))
  if (h.drop && h.drop.length > 0) out.push(sec(t.hDropped), bullets(h.drop))
  if (userMsgs.length > 0) {
    out.push(sec(t.hRecent))
    userMsgs.forEach((m, i) => out.push(`### ${i + 1}`, fenced(m)))
  }
  return out.join('\n\n')
}

const NOT_REAL_USER = [
  '<command-',
  '<local-command',
  '<system-reminder',
  '<task-notification',
  'Caveat:',
  '[self-compact',
  '[Request interrupted',
  'This session is being continued',
  // Our own continuation prompt (see continuationText).
  ...Object.values(STRINGS).map(t => t.contMarker),
]

const startsInjected = (s: string): boolean => NOT_REAL_USER.some(p => s.trimStart().startsWith(p))

/** Text the person typed: not a tool notice, our own prompt, or the resume message (whose first line may be the language line). */
const isRealText = (text: string): boolean => {
  if (text.trim() === '' || startsInjected(text)) return false
  const i = text.indexOf('\n\n')
  return !(i > 0 && startsInjected(text.slice(i + 2)))
}

const isRealUser = (m: { role: string; text: string }): boolean => m.role === 'user' && isRealText(m.text)

/** The last `n` user messages typed by the person, oldest first. */
export function realUserMessages(msgs: readonly { role: string; text: string }[], n = 5): string[] {
  const real = msgs.filter(isRealUser).map(m => m.text)
  return n > 0 ? real.slice(-n) : []
}

export type ChatLang = 'zh' | 'en'

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g
export const CJK_RATIO = 0.3

/** 'zh' when CJK characters are at least CJK_RATIO of the non-space characters, else 'en'; undefined for empty text. */
export function dominantLang(text: string): ChatLang | undefined {
  const chars = text.replace(/\s/g, '')
  if (chars === '') return undefined
  return (chars.match(CJK)?.length ?? 0) / chars.length >= CJK_RATIO ? 'zh' : 'en'
}

/** Language of the person's last 5 typed messages; plugin-injected prompts do not count. */
export function detectChatLang(msgs: readonly string[]): ChatLang | undefined {
  return dominantLang(msgs.filter(isRealText).slice(-5).join(' '))
}

export type MergedLang = LangRules & { source: 'tool' | 'inherited' | 'detected' | 'none' }

/** Per sub-field the given value wins, then the previous one; `chat` finally falls back to the detected language's name. */
export function mergeLanguage(
  prev: LangRules | undefined,
  given: Partial<LangRules> | undefined,
  detected: ChatLang | undefined,
  lang: Lang = state.cfg.language,
): MergedLang {
  const gChat = given?.chat?.trim() ?? ''
  const gOut = given?.outputs ?? []
  const outputs = gOut.length > 0 ? gOut : (prev?.outputs ?? [])
  if (gChat !== '') return { chat: gChat, outputs, source: 'tool' }
  if (prev !== undefined && prev.chat !== '') return { chat: prev.chat, outputs, source: 'inherited' }
  if (detected !== undefined) return { chat: STRINGS[lang].langName[detected], outputs, source: 'detected' }
  return { chat: '', outputs, source: 'none' }
}

export const INTENT_CAP = 1_500

/** The first message the person typed, capped at INTENT_CAP: the task intent that later compactions would otherwise paraphrase away. */
export function firstUserMessage(msgs: readonly { role: string; text: string }[]): string | undefined {
  const m = msgs.find(isRealUser)
  if (m === undefined) return undefined
  return m.text.length > INTENT_CAP ? `${m.text.slice(0, INTENT_CAP)}\n[...]` : m.text
}

export const INSTRUCTIONS_CAP = 8_000

/** Compact instructions within INSTRUCTIONS_CAP: drops `done`, then the oldest user messages, then (last resort) `drop`, `lessons`, the original request, `decisions`, `artifacts`. standing_orders, pending, next and the language rules are never trimmed. */
export function buildInstructions(
  h: Handoff,
  userMsgs: readonly string[],
  handoffPath: string,
  lang: Lang = 'en',
  intent?: string,
): string {
  const t = STRINGS[lang]
  // Never trimmed: it is what keeps the rules alive through the summariser.
  const langInstruction = hasLang(h.language) ? `${t.langInstruction(h.language.chat === '' ? undefined : h.language.chat)}\n\n` : ''
  const build = (hh: Handoff, msgs: readonly string[], it: string | undefined): string =>
    `${t.preamble}\n\n${langInstruction}${renderHandoff(hh, msgs, lang, it)}\n\n${t.tail(handoffPath)}`
  let cur: Handoff = h
  let msgs = [...userMsgs]
  let it = intent
  const fits = (): boolean => build(cur, msgs, it).length <= INSTRUCTIONS_CAP
  if (!fits()) cur = { ...cur, done: [] }
  while (!fits() && msgs.length > 0) msgs = msgs.slice(1)
  if (!fits() && cur.drop) cur = { ...cur, drop: undefined }
  if (!fits() && cur.lessons) cur = { ...cur, lessons: undefined }
  if (!fits()) it = undefined
  while (!fits() && cur.decisions.length > 0) cur = { ...cur, decisions: cur.decisions.slice(0, -1) }
  while (!fits() && cur.artifacts.length > 0) cur = { ...cur, artifacts: cur.artifacts.slice(0, -1) }
  return build(cur, msgs, it)
}

export const LAST_ANSWER_CAP = 3_000

/** The last assistant text; past LAST_ANSWER_CAP the tail stays, where questions and drafts sit. */
export function lastAnswer(msgs: readonly { role: string; text: string }[]): string | undefined {
  const text = msgs.filter(m => m.role === 'assistant' && m.text.trim() !== '').at(-1)?.text
  return text !== undefined && text.length > LAST_ANSWER_CAP ? `[...]\n${text.slice(-LAST_ANSWER_CAP)}` : text
}

/**
 * Instructions for a compaction with no handoff: silent, or started outside the plugin. Within INSTRUCTIONS_CAP: the oldest
 * user messages go first, then the original request, then the pending tail.
 */
export function buildAutoInstructions(
  lang: Lang,
  o: { language?: LangRules; judged?: string; answer?: string; userMsgs?: readonly string[]; intent?: string; prev?: Pick<Handoff, 'standing_orders' | 'pending'> },
): string {
  const t = STRINGS[lang]
  const orders = o.prev?.standing_orders ?? []
  const build = (msgs: readonly string[], intent: string | undefined, pending: readonly string[]): string => {
    const out = [t.autoPreamble]
    if (hasLang(o.language)) out.push(t.langInstruction(o.language.chat === '' ? undefined : o.language.chat), bullets(langBullets(o.language, lang)))
    if (o.judged) out.push(`## ${t.hJudge}`, fenced(o.judged))
    if (o.answer !== undefined) out.push(`## ${t.hLastAnswer}`, fenced(o.answer))
    if (orders.length > 0 || pending.length > 0) out.push(t.prevHandoff)
    if (orders.length > 0) out.push(`## ${t.hStanding}`, bullets(orders))
    if (pending.length > 0) out.push(`## ${t.hPending}`, bullets(pending))
    if (intent !== undefined && !msgs.includes(intent)) out.push(`## ${t.hIntent}`, fenced(intent))
    if (msgs.length > 0) out.push(`## ${t.hRecent}`, ...msgs.map(fenced))
    return out.join('\n\n')
  }
  let msgs = o.userMsgs ?? []
  let intent = o.intent
  let pending = o.prev?.pending ?? []
  const over = (): boolean => build(msgs, intent, pending).length > INSTRUCTIONS_CAP
  while (over() && msgs.length > 0) msgs = msgs.slice(1)
  if (over()) intent = undefined
  while (over() && pending.length > 0) pending = pending.slice(0, -1)
  const text = build(msgs, intent, pending)
  return text.length > INSTRUCTIONS_CAP ? `${text.slice(0, INSTRUCTIONS_CAP - 6)}\n[...]` : text
}

export const JUDGE_CAP = 2_500

export type Verdict = { compact: boolean; reason: string; notes: string }

/** Reads the model's answer to `judge`; undefined when it names neither verdict. */
export function parseVerdict(text: string): Verdict | undefined {
  const [first = '', ...rest] = text.trim().split('\n')
  const m = /^[\s*`#]*(COMPACT|WAIT)\b[\s*`]*[:：]?[\s*`]*(.*)$/.exec(first)
  if (m === null) return undefined
  return { compact: m[1] === 'COMPACT', reason: (m[2] ?? '').trim(), notes: rest.join('\n').trim().slice(0, JUDGE_CAP) }
}

export type Continuation = {
  node: string
  beforePct: number
  afterPct?: number
  handoffPath: string
  next?: string
  standing_orders: string[]
  pending: string[]
  sessionId?: string
  claudeDir?: string
  language?: LangRules
}

const DEFAULT_CLAUDE_DIR = '~/.claude'

export function continuationText(p: Continuation, lang: Lang = 'en'): string {
  const t = STRINGS[lang]
  const after = p.afterPct === undefined ? t.contUnknown : `${p.afterPct}%`
  const rules = langLine(p.language, lang)
  const lines = [
    ...(rules !== undefined ? [rules] : []),
    t.contHead(p.node, p.beforePct, after, p.handoffPath),
    t.contNext(p.next ?? t.contNextFallback),
    `${t.contStanding}\n${p.standing_orders.length > 0 ? bullets(p.standing_orders) : t.none}`,
    `${t.contPending}\n${p.pending.length > 0 ? bullets(p.pending) : t.none}`,
    t.contClosing,
  ]
  // Models do not look back on their own; the pointer has to be explicit.
  if (p.sessionId) lines.push(t.contRecall(p.sessionId, p.claudeDir ?? DEFAULT_CLAUDE_DIR))
  return lines.join('\n\n')
}

// ---- state ----

export const TOOL = 'compact_now'
export const TOOL_FULL = 'mcp__self-compact__compact_now'
// A queued request goes stale once more than this many other tool calls follow it.
export const STALE_AFTER_CALLS = 3

type Pending = {
  h: Handoff
  instructions: string
  handoffPath: string
  sessionId: string
  requestedPct: number
  requestedTokens?: number
  /** The user confirmed it below the floor: only a shrink since then means something else compacted. */
  confirmed: boolean
  toolCallsSince: number
  nextValid: boolean
  langSource: string
}

/** Everything tied to one conversation. */
const freshConversation = () => ({
  sdkAttempt: undefined as { instructions: string; result?: Awaited<ReturnType<Dollar['session']['compact']>> } | undefined,
  pending: undefined as Pending | undefined,
  seq: 0,
  // P inputs: the first request's size, this session's latest sample, and whether the next main step is one (below pSampleMax when unconfirmed).
  baseline: undefined as number | undefined,
  sessionP: undefined as number | undefined,
  awaitingPSample: false,
  pSampleMax: undefined as number | undefined,
  /** Last main request's context, for when the engine cannot measure. */
  lastStepTokens: undefined as number | undefined,
  busy: false,
  compacting: false,
  /** A prompt or model request since the last compaction started: only then may a turn end arm the silent timer. */
  worked: false,
  timer: undefined as Timer | undefined,
  silentTimer: undefined as Timer | undefined,
  /** Context size when the model last answered WAIT. */
  waitedAt: undefined as number | undefined,
  retries: 0,
  // All retries failed: the next main turn end gets one last attempt.
  waitingNextTurn: false,
  finalTry: false,
  // Lines for Claude, carried by the next prompt or text tool result.
  notes: [] as string[],
  steer: undefined as string | undefined,
  lastSteered: undefined as number | undefined,
  // Stop-hook release: a Stop we forced, and whether that end failed to compact.
  forcing: false,
  lastEndForced: false,
  forceFailed: false,
  lang: undefined as LangRules | undefined,
  lastHandoff: undefined as Handoff | undefined,
  // Prompts and text tool results still owed the language line; whether the next prompt is owed the silent-compaction note.
  langTurns: 0,
  langToolResults: 0,
  silentNote: false,
})

export const state = {
  cfg: { ...DEFAULTS } as Config,
  interactive: false,
  orcaChat: false,
  cwd: undefined as string | undefined,
  /** Where Claude Code keeps transcripts; CLAUDE_CONFIG_DIR moves it. */
  claudeDir: DEFAULT_CLAUDE_DIR,
  profile: { byProject: {} } as Profile,
  /** Bumped by every reset, so work that outlives its conversation can tell. */
  epoch: 0,
  /** Bumped by every cancel of the silent timer, so an arm in flight gives up. */
  armSeq: 0,
  ...freshConversation(),
}

/** Runs at session.start and session.end: /clear, /resume and /branch fire no session.start. */
function resetConversation(): void {
  state.timer?.cancel()
  cancelSilent()
  Object.assign(state, freshConversation())
  state.epoch++
}

type Dollar = EngineInterface

/** The plugin may act in this session. */
const active = async ($: Dollar): Promise<boolean> =>
  state.cfg.enabled && (state.interactive || state.orcaChat) && (await $.env.get('DISABLE_COMPACT')) !== '1'

// ---- files ----

type LogLine = {
  node?: string
  pct?: number
  result: string
  reason?: string
  trigger?: string
  beforePct?: number
  afterPct?: number
  tokens?: number
  durationMs?: number
  pSample?: number
  p?: number
  langSource?: string
  injected?: boolean
  unconfirmed?: boolean
}

// $.fs has no append: each write is read-modify-write, so writers queue behind one another.
let logTail: Promise<void> = Promise.resolve()
const LOG_ROTATE_CHARS = 2_000_000

/** Appends one JSON line to ~/.claude/self-compact/log.jsonl; never throws. An unreadable log is left alone, never overwritten. */
function logLine($: Dollar, line: LogLine): Promise<void> {
  const run = async (): Promise<void> => {
    try {
      const home = await dataRoot($)
      if (home === undefined) return
      const path = `${home}/log.jsonl`
      let prev = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
      if (typeof prev !== 'string') return
      const row = { ts: new Date(await $.clock.now()).toISOString(), session: await $.session.id(), ...line }
      // $.fs rejects files over 4 MiB: keep the old log aside before it gets there.
      if (prev.length > LOG_ROTATE_CHARS) {
        await $.fs.write(`${home}/log.1.jsonl`, prev)
        prev = ''
      }
      await $.fs.write(path, `${prev}${JSON.stringify(row)}\n`)
    } catch {
      // Logging is best effort.
    }
  }
  logTail = logTail.then(run, run)
  return logTail
}

/** `<home>/.claude/self-compact`; undefined when no home directory is known. */
async function dataRoot($: Dollar): Promise<string | undefined> {
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
  return home === undefined || home === '' ? undefined : `${home.replace(/[\\/]$/, '')}/.claude/self-compact`
}

// ---- learned P ----

export type PEst = { p: number; n: number; out?: { dir: 1 | -1; samples: number[] } }
export type Profile = { global?: PEst; byProject: Record<string, PEst> }

// Empty session context when unmeasured.
export const DEFAULT_BASELINE = 65_000

const OUTLIER_FRAC = 0.5
const OUTLIER_RESET = 3

/** Folds one post-compact size into the estimate: EWMA 0.3, outliers at 0.1; three same-direction outliers re-seed it. */
export function learnP(est: PEst | undefined, sample: number): PEst {
  if (est === undefined) return { p: sample, n: 1 }
  const dev = sample - est.p
  if (Math.abs(dev) <= OUTLIER_FRAC * est.p) {
    return { p: Math.round(est.p + 0.3 * dev), n: est.n + 1 }
  }
  const dir: 1 | -1 = dev > 0 ? 1 : -1
  const samples = est.out?.dir === dir ? [...est.out.samples, sample] : [sample]
  if (samples.length >= OUTLIER_RESET) {
    return { p: Math.round(samples.reduce((a, b) => a + b, 0) / samples.length), n: samples.length }
  }
  return { p: Math.round(est.p + 0.1 * dev), n: est.n + 1, out: { dir, samples } }
}

const MIN_N = 3

/** Post-compact size to plan with: this session's sample, else the project's, else the global, else baseline + 25k. */
export function pickP(profile: Profile, cwd: string, sessionSample: number | undefined, baseline: number | undefined): number {
  if (sessionSample !== undefined) return sessionSample
  const proj = profile.byProject[cwd]
  if (proj !== undefined && proj.n >= MIN_N) return proj.p
  if (profile.global !== undefined && profile.global.n >= MIN_N) return profile.global.p
  return (baseline ?? DEFAULT_BASELINE) + 25_000
}

const validEst = (e: unknown): e is PEst =>
  typeof e === 'object' && e !== null && Number.isFinite((e as PEst).p) && (e as PEst).p > 0 && Number.isFinite((e as PEst).n)

export function parseProfile(text: string | undefined): Profile {
  const out: Profile = { byProject: {} }
  try {
    const o = JSON.parse(text ?? '') as Partial<Profile> | null
    if (validEst(o?.global)) out.global = o.global
    for (const [key, est] of Object.entries(o?.byProject ?? {})) if (key !== '__proto__' && validEst(est)) out.byProject[key] = est
  } catch {
    // Unreadable: start empty.
  }
  return out
}

/** The saved profile; an absent or unreadable file reads as empty. */
async function loadProfile($: Dollar): Promise<Profile> {
  try {
    const home = await dataRoot($)
    if (home === undefined) return { byProject: {} }
    const path = `${home}/profile.json`
    const text = (await $.fs.exists(path)) ? await $.fs.read(path) : undefined
    return parseProfile(typeof text === 'string' ? text : undefined)
  } catch {
    return { byProject: {} }
  }
}

/** Re-reads profile.json, applies `mutate`, writes it back; queued behind log writes, never throws. An unreadable file is left alone. */
export function saveProfile($: Dollar, mutate: (p: Profile) => void): Promise<void> {
  const run = async (): Promise<void> => {
    try {
      const home = await dataRoot($)
      if (home === undefined) return
      const path = `${home}/profile.json`
      const prev = (await $.fs.exists(path)) ? await $.fs.read(path) : undefined
      if (prev !== undefined && typeof prev !== 'string') return
      const profile = parseProfile(prev)
      mutate(profile)
      await $.fs.write(path, JSON.stringify(profile))
    } catch {
      // Learning is best effort.
    }
  }
  logTail = logTail.then(run, run)
  return logTail
}

/** The session's opening request, saved on first sight: after a compaction the transcript the engine returns no longer starts with it. */
async function sessionIntent($: Dollar, path: string, msgs: readonly { role: string; text: string }[]): Promise<string | undefined> {
  try {
    if (await $.fs.exists(path)) {
      const saved = await $.fs.read(path)
      if (typeof saved === 'string' && saved !== '') return saved
    }
    const first = firstUserMessage(msgs)
    if (first !== undefined) await $.fs.write(path, first)
    return first
  } catch {
    // The original request is a nice-to-have; never block the compaction on it.
    return undefined
  }
}

/** Folds the first main step after a compaction into the profile and the session's P. */
async function learnSample($: Dollar, total: number): Promise<void> {
  state.sessionP = total
  const cwd = state.cwd
  const fold = (p: Profile) => {
    p.global = learnP(p.global, total)
    if (cwd !== undefined) p.byProject[cwd] = learnP(p.byProject[cwd], total)
  }
  fold(state.profile)
  await saveProfile($, fold)
  await logLine($, { result: 'p-sample', pSample: total, p: pickP(state.profile, cwd ?? '', state.sessionP, state.baseline) })
}

// ---- readings ----

/** The last main step stands in when a provider answers with zero usage and the engine cannot measure. */
async function usageOf($: Dollar): Promise<Usage> {
  const { context } = await $.session.usage({ breakdown: 'summary' })
  const max = context.breakdown?.maxTokens
  const cap = typeof max === 'number' && max > 0 ? max : undefined
  const window = context.window || cap
  const limit = cap !== undefined && window ? Math.min(cap, window) : window
  return { tokens: context.tokens ?? state.lastStepTokens, window, limit }
}

async function messagesOf($: Dollar): Promise<readonly { role: string; text: string }[]> {
  const raw = await $.session.messages()
  return Array.isArray(raw) ? raw : []
}

async function autoInstructions($: Dollar, msgs: readonly { role: string; text: string }[], judged?: string): Promise<string> {
  const root = await dataRoot($)
  const intent = root === undefined ? firstUserMessage(msgs) : await sessionIntent($, `${root}/${await $.session.id()}/intent.md`, msgs)
  const userMsgs = realUserMessages(msgs)
  const merged = mergeLanguage(state.lang, undefined, detectChatLang(userMsgs))
  if (hasLang(merged)) state.lang = { chat: merged.chat, outputs: merged.outputs }
  // Mid-turn the last answer is an older turn's or a progress line.
  const answer = state.busy ? undefined : lastAnswer(msgs)
  return buildAutoInstructions(state.cfg.language, { language: state.lang, judged, answer, userMsgs, intent, prev: state.lastHandoff })
}

// ---- one compaction ----

const ABORTED = /abort|interrupt|cancel/i
const ERR_CAP = 200

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** What a finished compaction shrinks; a field is undefined when the engine cannot read it. */
async function sizeOf($: Dollar): Promise<{ count?: number; tokens?: number }> {
  const count = await messagesOf($).then(m => m.length || undefined).catch(() => undefined)
  const tokens = await $.session.usage().then(u => u.context.tokens || undefined).catch(() => undefined)
  return { count, tokens }
}

type SdkResult = { skip?: string; tokensAfter?: number; final?: boolean; unconfirmed?: boolean }

/**
 * Orca chats: one /compact command per call, as headless compaction runs as a slash-command turn. `final` marks an outcome a retry
 * cannot change: the command ran ("Not enough messages to compact."). Only a rejected command.run, where nothing ran, throws.
 */
async function compactInSDK($: Dollar, instructions: string): Promise<SdkResult> {
  const attempt: NonNullable<typeof state.sdkAttempt> = { instructions: instructions.trim() }
  state.sdkAttempt = attempt
  const was = await sizeOf($)
  try {
    await $.command.run({ command: 'compact', args: attempt.instructions })
    const r = attempt.result
    if (r !== undefined) return typeof r.skip === 'string' ? { skip: r.skip, final: true } : { tokensAfter: r.tokensAfter }
    // Another plugin can swallow session.compact before this mod sees it: a shorter transcript or a smaller context is the receipt.
    const is = await sizeOf($)
    if (was.count !== undefined && is.count !== undefined && is.count < was.count) return {}
    if (was.tokens !== undefined && is.tokens !== undefined && is.tokens < was.tokens - MIN_GAIN) return { tokensAfter: is.tokens }
    // No receipt, but the command ran: 42 of 42 such runs (0.13.1) had compacted.
    return { unconfirmed: true }
  } finally {
    if (state.sdkAttempt === attempt) state.sdkAttempt = undefined
  }
}

type Outcome = { failure?: string; final?: boolean; unconfirmed?: boolean; before?: number; after?: number; durationMs: number }

/** The one path to the engine, for a queued handoff and a silent compaction alike; the caller holds state.compacting. */
async function compactOnce($: Dollar, instructions: string, ctx: Usage): Promise<Outcome> {
  const epoch = state.epoch
  const started = await $.clock.now()
  const before = pctOf(ctx)
  cancelSilent()
  state.worked = false
  $.ui.status(S().statusCompacting)
  let r: SdkResult
  try {
    r = state.orcaChat ? await compactInSDK($, instructions) : await $.session.compact({ instructions })
  } catch (err) {
    r = { skip: errText(err) || 'rejected' }
  }
  const durationMs = (await $.clock.now()) - started
  if (epoch !== state.epoch) return { failure: 'conversation ended', final: true, durationMs }
  $.ui.status(undefined)
  if (r.skip !== undefined) return { failure: r.skip, final: r.final, before, durationMs }
  state.steer = undefined
  state.lastSteered = undefined
  state.waitedAt = undefined
  state.awaitingPSample = true
  state.pSampleMax = r.unconfirmed && ctx.tokens !== undefined ? ctx.tokens - MIN_GAIN : undefined
  // The old step total is stale; the result's count stands in until the next step.
  state.lastStepTokens = r.tokensAfter
  // The usage reading can lag; unconfirmed, it still shows the old context.
  const after = r.unconfirmed ? undefined : pctOf({ ...ctx, tokens: r.tokensAfter ?? (await $.session.usage()).context.tokens })
  $.ui.toast(S().toastDone(String(before ?? '?'), String(after ?? '?')))
  return { unconfirmed: r.unconfirmed || undefined, before, after, durationMs }
}

// Prompts and text tool results after a compaction that carry the language line.
export const LANG_REINFORCE_TURNS = 3
export const LANG_REINFORCE_RESULTS = 3

function reinforceLanguage(): void {
  state.langTurns = hasLang(state.lang) ? LANG_REINFORCE_TURNS : 0
  state.langToolResults = hasLang(state.lang) ? LANG_REINFORCE_RESULTS : 0
}

// ---- silent compaction ----

export const SILENT_RETRY_MS = 30_000
/** After a WAIT the model is asked again only once the context has grown by this much. */
export const REASK_GAIN = 10_000

function cancelSilent(): void {
  state.armSeq++
  state.silentTimer?.cancel()
  state.silentTimer = undefined
}

/** At a main turn end at or above the quiet line. */
async function armSilent($: Dollar): Promise<void> {
  cancelSilent()
  const seq = state.armSeq
  if (!state.cfg.silentCompact || !state.worked || state.pending !== undefined || state.compacting || !(await active($))) return
  const u = await usageOf($)
  if (u.tokens === undefined || seq !== state.armSeq || state.busy || u.tokens < currentLines(u).quiet) return
  if (state.waitedAt !== undefined && u.tokens < state.waitedAt + REASK_GAIN) return
  state.silentTimer = $.clock.after(state.cfg.quietAfterMin * 60_000, () => void runSilent($))
}

/**
 * Asks the model, in a fork the conversation never sees, whether this is a good point. Undefined: no verdict, so nothing is
 * compacted. No `effort`: another level can cost a cache write of the whole conversation.
 */
async function judge($: Dollar, tokens: number): Promise<Verdict | undefined> {
  const r = await $.model.fork({ prompt: S().judge })
  const v = r.isAnswered ? parseVerdict(r.text) : undefined
  if (v === undefined) await logLine($, { result: 'judge:failed', tokens, reason: r.isAnswered ? `no verdict: ${r.text.slice(0, ERR_CAP)}` : r.reason })
  else await logLine($, { result: v.compact ? 'judge:compact' : 'judge:wait', tokens, reason: v.reason })
  return v
}

/** Compacts at a point the model approved, with no prompt before or after. Open questions, drafts and background jobs ride in the instructions. */
async function runSilent($: Dollar, isRetry = false, notes?: string): Promise<void> {
  cancelSilent()
  const epoch = state.epoch
  const seq = state.armSeq
  // A prompt or a turn since then moves armSeq: the verdict is about an older state.
  const free = (): boolean => epoch === state.epoch && seq === state.armSeq && !state.busy && state.pending === undefined && !state.compacting
  let isOwner = false
  try {
    if (!free() || !(await active($))) return
    const u = await usageOf($)
    if (u.tokens === undefined || u.tokens < currentLines(u).quiet) return
    // A retry keeps the verdict.
    if (!isRetry) {
      const v = await judge($, u.tokens)
      if (!free() || v === undefined) return
      if (!v.compact) {
        state.waitedAt = u.tokens
        return
      }
      notes = v.notes
    }
    const instructions = await autoInstructions($, await messagesOf($), notes)
    if (!free()) return
    state.compacting = isOwner = true
    // Set before the run: a prompt typed meanwhile is read by the model after it.
    state.silentNote = true
    reinforceLanguage()
    const r = await compactOnce($, instructions, u)
    if (epoch !== state.epoch) return
    const row = { trigger: 'quiet', beforePct: r.before, afterPct: r.after, tokens: u.tokens, durationMs: r.durationMs }
    if (r.failure === undefined) {
      await logLine($, { result: 'silent', ...row, unconfirmed: r.unconfirmed })
      return
    }
    state.silentNote = false
    // Esc and a final outcome end it; a prompt or turn since then starts its own quiet period.
    if (!isRetry && r.final !== true && !ABORTED.test(r.failure) && !state.worked && !state.busy) {
      state.silentTimer = $.clock.after(SILENT_RETRY_MS, () => void runSilent($, true, notes))
    }
    await logLine($, { result: 'silent:failed', ...row, reason: r.failure })
  } catch (err) {
    state.silentNote = false
    await logLine($, { result: 'silent:failed', trigger: 'quiet', reason: errText(err) })
  } finally {
    if (isOwner && epoch === state.epoch) state.compacting = false
  }
}

// ---- compact_now ----

const str = { type: 'string' }
const strs = { type: 'array', items: { type: 'string' } }

function inputSchema(t: Strings) {
  return {
    type: 'object',
    properties: {
      node: { ...str, description: t.node },
      objective: { ...str, description: t.objective },
      standing_orders: { ...strs, description: t.standing_orders },
      decisions: { ...strs, description: t.decisions },
      artifacts: { ...strs, description: t.artifacts },
      pending: { ...strs, description: t.pending },
      done: { ...strs, description: t.done },
      next: { ...str, description: t.next },
      drop: { ...strs, description: t.drop },
      lessons: { ...strs, description: t.lessons },
      user_requested: { type: 'boolean', description: t.user_requested },
      language: { type: 'object', description: t.language, properties: { chat: str, outputs: strs }, required: ['chat', 'outputs'] },
    },
    required: ['node', 'objective', 'standing_orders', 'decisions', 'artifacts', 'pending', 'done', 'next', 'language'],
  }
}

type Confirm = 'yes' | { answer: string } | { error: string }

/** Below the floor on a user-requested call the user decides. A rejected ask (dismissed, no one to ask) is kept apart from a "no". */
async function confirmBelowFloor($: Dollar, pct: number, needPct: number): Promise<Confirm> {
  const t = S()
  try {
    const answer = await $.ui.ask(t.confirmBelow(pct, needPct), { options: [t.confirmYes, t.confirmNo], header: 'compact' })
    return answer === t.confirmYes ? 'yes' : { answer: String(answer).slice(0, ERR_CAP) }
  } catch (err) {
    return { error: errText(err).slice(0, ERR_CAP) || 'rejected' }
  }
}

async function handleCompact($: Dollar, input: Record<string, unknown>, isSub: boolean) {
  const node = typeof input.node === 'string' ? input.node : undefined
  let pct: number | undefined
  const deny = async (reason: string, tag: string, logged = reason) => {
    await logLine($, { node, pct, result: `denied:${tag}`, reason: logged })
    return { deny: reason }
  }
  if (isSub) return deny(S().denySubagent, 'subagent')
  if (!state.interactive && !state.orcaChat) return deny(S().denyNonInteractive, 'non-interactive')
  if (!(await active($))) return deny(S().denyDisabled, 'disabled')
  if (state.compacting) return deny(S().denyBusy, 'busy')
  const v = validateHandoff(input)
  if (!v.ok) return deny(S().denyInvalid(v.missing.join(', ')), 'invalid')
  const usage = await usageOf($)
  const g = gate(usage, currentLines(usage).floor, state.cfg.language)
  pct = g.pct
  if (!g.ok) {
    if (g.pct === undefined || g.needPct === undefined || input.user_requested !== true || !state.interactive) return deny(g.reason, 'gate')
    const c = await confirmBelowFloor($, g.pct, g.needPct)
    if (c !== 'yes') return 'error' in c ? deny(S().denyAskFailed(c.error), 'ask-failed') : deny(S().denyDeclined, 'declined', `answer: ${c.answer}`)
    await logLine($, { node, pct, result: 'gate:confirmed' })
  }

  const root = await dataRoot($)
  if (root === undefined) return deny(S().denyNoHome, 'no-home')
  const sid = await $.session.id()
  const n = state.seq + 1
  const path = `${root}/${sid}/handoff-${n}.md`
  const all = await messagesOf($)
  const msgs = realUserMessages(all)
  const intent = await sessionIntent($, `${root}/${sid}/intent.md`, all)
  const merged = mergeLanguage(state.lang, v.h.language, detectChatLang(msgs))
  const h: Handoff = { ...v.h, language: hasLang(merged) ? { chat: merged.chat, outputs: merged.outputs } : undefined }
  try {
    await $.fs.write(path, renderHandoff(h, msgs, state.cfg.language, intent))
  } catch (err) {
    return deny(S().denyWriteFailed(String(err)), 'write-failed')
  }
  if (state.compacting) return deny(S().denyBusy, 'busy')
  cancelSilent()
  const requestedPct = g.pct as number
  Object.assign(state, { seq: n, lang: h.language, lastHandoff: h, retries: 0, waitingNextTurn: false, finalTry: false })
  state.pending = {
    h,
    instructions: buildInstructions(h, msgs, path, state.cfg.language, intent),
    handoffPath: path,
    sessionId: sid,
    requestedPct,
    requestedTokens: usage.tokens,
    confirmed: !g.ok,
    toolCallsSince: 0,
    nextValid: true,
    langSource: merged.source,
  }
  $.ui.status(S().statusQueued(h.node))
  await logLine($, { node, pct, result: 'queued', langSource: merged.source })
  return { result: S().queued(requestedPct) }
}

export const IDLE_DEBOUNCE_MS = 1_500
export const RETRY_MS = 2_000
export const MAX_RETRIES = 5

function arm($: Dollar, ms: number): void {
  state.timer?.cancel()
  state.timer = $.clock.after(ms, () => void runQueued($))
}

/** Drops the queued request and clears the status line. */
async function dropPending($: Dollar, p: Pending, line: Omit<LogLine, 'node' | 'pct'>): Promise<void> {
  state.timer?.cancel()
  Object.assign(state, {
    pending: undefined, timer: undefined, waitingNextTurn: false, finalTry: false, lastEndForced: false, forceFailed: false, steer: undefined,
  })
  $.ui.status(undefined)
  await logLine($, { node: p.h.node, pct: p.requestedPct, ...line })
}

function sendContinuation($: Dollar, p: Pending, beforePct: number, afterPct: number | undefined): void {
  const { node, standing_orders, pending, language } = p.h
  const next = p.nextValid ? p.h.next : undefined
  const text = continuationText({ node, beforePct, afterPct, handoffPath: p.handoffPath, next, standing_orders, pending, sessionId: p.sessionId, claudeDir: state.claudeDir, language }, state.cfg.language)
  reinforceLanguage()
  // Not awaited: submit resolves only once the next turn starts.
  void Promise.resolve($.prompt.submit({ text })).catch(() => {})
}

/** Runs the queued compact_now between turns, then resumes the work. */
async function runQueued($: Dollar): Promise<void> {
  state.timer = undefined
  const p = state.pending
  if (p === undefined || state.compacting || state.busy) return
  const epoch = state.epoch
  state.compacting = true
  try {
    const ctx = await usageOf($)
    // Something else compacted first: the request is moot, the work still resumes.
    const moot =
      ctx.tokens !== undefined &&
      ctx.tokens < (p.confirmed ? (p.requestedTokens ?? 0) - MIN_GAIN : currentLines(ctx).floor)
    if (moot) {
      const now = pctOf(ctx)
      await dropPending($, p, { result: 'preempted', beforePct: p.requestedPct, afterPct: now })
      sendContinuation($, p, p.requestedPct, now)
      return
    }
    const r = await compactOnce($, p.instructions, ctx)
    if (state.pending !== p) return // dropped while compacting
    if (r.failure === undefined) {
      await dropPending($, p, { result: 'done', beforePct: r.before, afterPct: r.after, durationMs: r.durationMs, langSource: p.langSource, unconfirmed: r.unconfirmed })
      sendContinuation($, p, r.before ?? p.requestedPct, r.after)
      return
    }
    // Esc surfaces as an abort: the next step is the user's.
    if (ABORTED.test(r.failure)) return await dropPending($, p, { result: 'aborted', reason: r.failure })
    $.ui.status(S().statusQueued(p.h.node))
    if (state.lastEndForced) state.forceFailed = true
    if (r.final || state.finalTry) {
      await dropPending($, p, { result: 'failed', reason: r.failure })
      $.ui.toast(S().toastFailed(r.failure))
      state.notes.push(S().noteFailed(r.failure))
    } else if (state.retries < MAX_RETRIES) {
      state.retries++
      arm($, RETRY_MS)
    } else state.waitingNextTurn = true
  } catch (err) {
    await logLine($, { node: p.h.node, pct: p.requestedPct, result: 'error', reason: errText(err) })
  } finally {
    if (epoch === state.epoch) state.compacting = false
  }
}

// ---- lines for Claude ----

// The first request of a fresh session carries little more than the opening prompt; a resumed transcript would inflate the baseline.
export const BASELINE_MAX_MESSAGES = 3
export const STEER_STEP = 0.05

type StepUsage = { input_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }

/** Learns from a main request's size and, past the steer line, queues one line; again after each further 5% of the limit. */
async function onMainStep($: Dollar, u: StepUsage, messageCount: number): Promise<void> {
  const total = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
  // Zero or garbage usage measures nothing; keep the last reading.
  if (!Number.isFinite(total) || total <= 0) return
  state.lastStepTokens = total
  if (state.baseline === undefined && messageCount <= BASELINE_MAX_MESSAGES) state.baseline = total
  if (state.awaitingPSample) {
    const max = state.pSampleMax
    state.awaitingPSample = false
    state.pSampleMax = undefined
    if (max === undefined || total < max) await learnSample($, total)
  }
  if (state.pending !== undefined || state.compacting || !(await active($))) return
  const usage = { ...(await usageOf($)), tokens: total }
  const limit = usage.limit
  if (!limit) return
  if (total < currentLines(usage).steer) {
    state.lastSteered = undefined
    return
  }
  if (state.lastSteered !== undefined && total < state.lastSteered + STEER_STEP * limit) return
  state.lastSteered = total
  state.steer = S().steer(pctOf(usage) ?? 0)
}

/** Lines owed to Claude, oldest first; a steer line is stale once a compaction is queued or running. */
function takeNotes(): string[] {
  const out = state.notes.splice(0)
  if (state.steer !== undefined && state.pending === undefined && !state.compacting) out.push(state.steer)
  state.steer = undefined
  return out
}

/** The language line while it is still owed under `key`. */
function takeLangLine(key: 'langTurns' | 'langToolResults'): string[] {
  const line = state[key] > 0 ? langLine(state.lang, state.cfg.language) : undefined
  if (line === undefined) return []
  state[key]--
  return [S().langReinforce(line)]
}

// ---- hooks ----

export const register: Register = (on, options) => {
  const raw = options as Record<string, unknown> | undefined
  state.cfg = configFrom(raw)

  // The person: a terminal, Remote Control, or the host of an Orca chat.
  const isHuman = (kind: string | undefined): boolean => kind === 'composer' || kind === 'bridge' || (state.orcaChat && kind === 'sdk')

  on('session.start', async ($, e, next) => {
    resetConversation()
    state.interactive = e.isInteractive
    state.orcaChat =
      !e.isInteractive && (await $.env.get('ORCA_STRUCTURED_SESSION')) === '1' && Boolean(await $.env.get('ORCA_AGENT_SESSION_ID'))
    state.cwd = e.cwd
    state.claudeDir = (await $.env.get('CLAUDE_CONFIG_DIR'))?.replace(/[\\/]$/, '') || DEFAULT_CLAUDE_DIR
    state.profile = await loadProfile($)
    const stale = deprecatedKeys(raw)
    if (stale.length > 0) await logLine($, { result: 'deprecated', reason: stale.join(',') })
    await $.tool.register({ name: TOOL, description: S().description, inputSchema: inputSchema(S()), isDeferred: false })
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    const hadStatus = state.pending !== undefined || state.compacting
    resetConversation()
    if (hadStatus) $.ui.status(undefined)
    return next(e)
  })

  on('turn.start', async (_$, e, next) => {
    if (e.agentId === undefined) {
      state.busy = true
      cancelSilent()
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    // A request made while a compaction runs is the summarizer's.
    const isMain = e.agentId === undefined && !state.compacting
    if (isMain) state.worked = true
    const result = yield* next(e)
    if (isMain && result.usage) {
      try {
        await onMainStep($, result.usage, e.messageCount ?? 1)
      } catch {
        // Best effort; never break the turn.
      }
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    state.busy = false
    state.lastEndForced = state.forcing
    state.forcing = false
    if (!state.lastEndForced) state.forceFailed = false
    const p = state.pending
    if (p !== undefined && e.isAborted) await dropPending($, p, { result: 'aborted' })
    else if (p !== undefined && !state.compacting) {
      if (state.waitingNextTurn) {
        state.waitingNextTurn = false
        state.finalTry = true
      }
      arm($, IDLE_DEBOUNCE_MS)
    }
    try {
      await armSilent($)
    } catch {
      // Best effort.
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // Slash commands start no turn.
    if (e.command !== undefined) return next(e)
    const human = isHuman(e.origin?.kind)
    cancelSilent()
    state.worked = true
    if (!human) {
      const notes = takeNotes()
      return notes.length === 0 ? next(e) : next({ ...e, context: [...(e.context ?? []), ...notes] })
    }
    if (state.pending !== undefined) state.pending.nextValid = false
    const lines = takeNotes()
    if (state.silentNote) {
      state.silentNote = false
      lines.push(`${S().silentNote} ${S().contRecall(await $.session.id(), state.claudeDir)}`)
    }
    lines.push(...takeLangLine('langTurns'))
    return lines.length === 0 ? next(e) : next({ ...e, context: [...(e.context ?? []), ...lines] })
  })

  on('tool.call', async ($, e, next) => {
    const isSub = e.agentId !== undefined
    if (e.tool === TOOL_FULL) return handleCompact($, e as unknown as Record<string, unknown>, isSub)
    if (isSub) return next(e)
    const p = state.pending
    if (p !== undefined) p.toolCallsSince++
    const r = await next(e)
    const lines: string[] = []
    if (p !== undefined && state.pending === p && p.toolCallsSince > STALE_AFTER_CALLS) {
      await dropPending($, p, { result: 'stale' })
      lines.push(S().staleNote)
    }
    // Only plain text reliably carries a trailing line.
    if (r.deny === undefined && (typeof r.text === 'string' || typeof r.result === 'string')) lines.push(...takeLangLine('langToolResults'), ...takeNotes())
    return r.deny !== undefined || lines.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...lines] }
  })

  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const attempt = state.sdkAttempt
    // The engine may wrap the command's args, so containment matches too.
    if (attempt !== undefined && e.trigger !== 'auto' && (e.instructions ?? '').includes(attempt.instructions)) {
      attempt.result = await next(e)
      return attempt.result
    }
    let ev = e
    // Never skipped or delayed, at any size: only the instructions are added.
    if (e.trigger !== 'plugin' && state.cfg.enabled) {
      // Text typed after /compact stays.
      if ((e.instructions ?? '').trim() === '') {
        try {
          ev = { ...e, instructions: await autoInstructions($, e.messages ?? []) }
        } catch {
          // Best effort: the compaction runs without them.
        }
      }
      await logLine($, { result: 'external', trigger: e.trigger, injected: ev !== e })
    }
    // A precompute installs nothing.
    if (e.trigger === 'precompute') return next(ev)
    cancelSilent()
    const r = await next(ev)
    if (typeof r.skip !== 'string') {
      state.lastStepTokens = r.tokensAfter !== undefined && r.tokensAfter > 0 ? r.tokensAfter : undefined
      state.awaitingPSample = true
      state.worked = false
    }
    return r
  })

  // A blocking Stop hook (such as /goal) would keep the turn alive and the queued compaction waiting.
  if (state.cfg.releaseStopHooks) {
    on('classic.Stop', async (_$, e, next) => {
      const r = await next(e)
      if ((e as { agent_id?: string }).agent_id !== undefined) return r
      if (r.block === undefined || state.pending === undefined || state.forceFailed) return r
      state.forcing = true
      return { ...r, preventContinuation: true, stopReason: S().stopReason }
    })
  }
}
