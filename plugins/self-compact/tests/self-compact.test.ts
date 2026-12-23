import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import {
  DEFAULTS,
  DEPRECATED_KEYS,
  INSTRUCTIONS_CAP,
  INTENT_CAP,
  LAST_ANSWER_CAP,
  STRINGS,
  TOOL_FULL,
  buildAutoInstructions,
  buildInstructions,
  configFrom,
  continuationText,
  deprecatedKeys,
  detectChatLang,
  firstUserMessage,
  gate,
  lastAnswer,
  learnP,
  linesFor,
  mergeLanguage,
  parseProfile,
  parseVerdict,
  pickP,
  realUserMessages,
  renderHandoff,
  saveProfile,
  validateHandoff,
} from '../hooks/register'
import type { Handoff, PEst } from '../hooks/register'


const ORCA_ENV = { ORCA_STRUCTURED_SESSION: '1', ORCA_AGENT_SESSION_ID: 'orca_session_id:sdk' }
const NON_ASCII = /[^\x00-\x7F]/

// ---- handoff, instructions, continuation ----

const HANDOFF: Handoff = {
  node: 'plan 已落盘 → 开始实现',
  objective: '实现 self-compact',
  standing_orders: ['不要 push', '代码注释只用英文'],
  decisions: ['用 $.fs.write 落盘：mod 不能 import node:fs'],
  artifacts: ['/tmp/plan.md'],
  pending: ['后台 agent A：完成后通知'],
  done: ['写完 spec'],
  next: '实现 Task 1',
}

test('validateHandoff: missing next and objective listed', () => {
  const { next: _n, objective: _o, ...rest } = HANDOFF
  const v = validateHandoff(rest)
  expect(v.ok).toBe(false)
  if (!v.ok) {
    expect(v.missing).toContain('next')
    expect(v.missing).toContain('objective')
  }
  expect(validateHandoff({ ...HANDOFF, next: '' }).ok).toBe(false)
  expect(validateHandoff(null).ok).toBe(false)
})

test('validateHandoff: empty pending, standing orders and artifacts ok; empty decisions or done not', () => {
  const v = validateHandoff({ ...HANDOFF, pending: [], standing_orders: [], artifacts: [] })
  expect(v.ok).toBe(true)
  for (const f of ['decisions', 'done']) {
    const bad = validateHandoff({ ...HANDOFF, [f]: [] })
    expect(!bad.ok && bad.missing).toEqual([f])
  }
  const noArtifacts = validateHandoff({ ...HANDOFF, artifacts: undefined })
  expect(!noArtifacts.ok && noArtifacts.missing).toEqual(['artifacts'])
})

test('realUserMessages: filters reminders and notifications, keeps last 5', () => {
  const msgs = [
    ...[1, 2, 3, 4, 5, 6].map(i => ({ role: 'user', text: `real ${i}` })),
    { role: 'assistant', text: 'assistant words' },
    { role: 'user', text: '<system-reminder>x</system-reminder>' },
    { role: 'user', text: '<task-notification>done</task-notification>' },
    { role: 'user', text: '<command-name>/foo</command-name>' },
    { role: 'user', text: '<local-command-stdout>y</local-command-stdout>' },
    { role: 'user', text: 'Caveat: the messages below' },
    { role: 'user', text: '[Request interrupted by user]' },
  ]
  expect(realUserMessages(msgs)).toEqual(['real 2', 'real 3', 'real 4', 'real 5', 'real 6'])
  expect(realUserMessages(msgs, 2)).toEqual(['real 5', 'real 6'])
})

test('renderHandoff: quotes user messages verbatim', () => {
  const msg = '第一行\n第二行 `code` ```fence```\n  缩进保留'
  const md = renderHandoff(HANDOFF, [msg, '另一条'], 'zh')
  expect(md).toContain(msg)
  expect(md).toContain('另一条')
  expect(md).toContain('## 用户最近原话')
  expect(md.indexOf('不要 push')).toBeLessThan(md.indexOf('## 用户最近原话'))
})

test('instructions: truncation priority', () => {
  const h: Handoff = { ...HANDOFF, done: ['DONE_MARKER ' + 'd'.repeat(20_000)] }
  const msgs = [1, 2, 3, 4, 5, 6].map(i => `USER_${i} ` + 'u'.repeat(2_000))
  const out = buildInstructions(h, msgs, '/x/handoff-1.md')
  expect(out.length <= 8_000).toBe(true)
  for (const s of h.standing_orders) expect(out).toContain(s)
  for (const p of h.pending) expect(out).toContain(p)
  expect(out).toContain(h.next)
  expect(out).not.toContain('DONE_MARKER')
  expect(out).toContain('/x/handoff-1.md')
  // Oldest user messages go before newer ones.
  expect(out).not.toContain('USER_1 ')
})

test('instructions: short input kept whole', () => {
  const out = buildInstructions(HANDOFF, ['hi'], '/x/handoff-1.md')
  expect(out).toContain('写完 spec')
  expect(out).toContain('hi')
})

test('continuationText: no next → fallback sentence', () => {
  const t = continuationText({
    node: 'N',
    beforePct: 31,
    afterPct: 9,
    handoffPath: '/x/h.md',
    standing_orders: ['不要 push'],
    pending: ['等 MR'],
  }, 'zh')
  expect(t).toContain('已压缩，按用户最新指令继续')
  expect(t).toContain('31% → 9%')
  expect(t).toContain('/x/h.md')
  expect(t).toContain('不要 push')
  expect(t).toContain('等 MR')
  const t2 = continuationText({ node: 'N', beforePct: 31, handoffPath: '/x/h.md', next: '做 X', standing_orders: [], pending: [] }, 'zh')
  expect(t2).toContain('做 X')
  expect(t2).not.toContain('已压缩，按用户最新指令继续')
})

test('continuationText: points at the transcript only when the session id is known', () => {
  const base = { node: 'N', beforePct: 31, handoffPath: '/x/h.md', standing_orders: [], pending: [] }
  expect(continuationText({ ...base, sessionId: 'abc' })).toContain('~/.claude/projects/*/abc.jsonl')
  expect(continuationText({ ...base, sessionId: 'abc' }, 'zh')).toContain('grep transcript ~/.claude/projects/*/abc.jsonl')
  expect(continuationText(base)).not.toContain('.jsonl')
})

test('validateHandoff: lessons optional, must be strings when given', () => {
  const v = validateHandoff({ ...HANDOFF, lessons: ['retry with --force broke the lock'] })
  expect(v.ok).toBe(true)
  if (v.ok) expect(v.h.lessons).toEqual(['retry with --force broke the lock'])
  const bad = validateHandoff({ ...HANDOFF, lessons: 'one string' })
  expect(bad.ok).toBe(false)
  if (!bad.ok) expect(bad.missing).toEqual(['lessons'])
})

test('firstUserMessage: skips non-user text and caps length', () => {
  const msgs = [
    { role: 'user', text: '<system-reminder>x</system-reminder>' },
    { role: 'assistant', text: 'hi' },
    { role: 'user', text: 'build the parser' },
    { role: 'user', text: 'later message' },
  ]
  expect(firstUserMessage(msgs)).toBe('build the parser')
  expect(firstUserMessage([{ role: 'assistant', text: 'x' }])).toBeUndefined()
  const long = firstUserMessage([{ role: 'user', text: 'a'.repeat(5_000) }]) as string
  expect(long.length).toBe(INTENT_CAP + '\n[...]'.length)
})

test('renderHandoff: original request and lessons get their own sections', () => {
  const h: Handoff = { ...HANDOFF, lessons: ['LESSON_X'] }
  const md = renderHandoff(h, ['recent'], 'en', 'ORIGINAL_ASK')
  expect(md).toContain('## Original request')
  expect(md).toContain('ORIGINAL_ASK')
  expect(md).toContain('## Lessons from dead ends')
  expect(md).toContain('- LESSON_X')
  // Not repeated when it is still one of the recent messages.
  expect(renderHandoff(HANDOFF, ['ORIGINAL_ASK'], 'en', 'ORIGINAL_ASK')).not.toContain('## Original request')
})

test('instructions: preamble asks for exact copies and lists what to drop', () => {
  for (const lang of ['en', 'zh'] as const) {
    const out = buildInstructions(HANDOFF, [], '/x/h.md', lang)
    expect(out).toContain(lang === 'en' ? 'file paths with line numbers' : '带行号的文件路径')
    expect(out).toContain(lang === 'en' ? 'dead ends' : '走不通的路')
  }
})

test('instructions: original request trimmed after lessons, before decisions', () => {
  const h: Handoff = { ...HANDOFF, lessons: ['LESSON_' + 'l'.repeat(3_000)], decisions: ['DECISION_KEEP'] }
  const intent = 'INTENT_' + 'i'.repeat(1_400)
  const pad = 'p'.repeat(8_000 - buildInstructions({ ...h, lessons: undefined }, [], '/x/h.md', 'en', intent).length - 200)
  const out = buildInstructions({ ...h, objective: h.objective + pad }, [], '/x/h.md', 'en', intent)
  expect(out.length <= 8_000).toBe(true)
  expect(out).not.toContain('LESSON_')
  expect(out).toContain('INTENT_')
  expect(out).toContain('DECISION_KEEP')
})


// ---- compact_now tool and queue ----
// The module under test is loaded fresh by the harness, so its state is read through
// effects (files, status line, tool results), never through an imported binding.

const testZh = (name: string, body: TestBody) => test(name, { options: { language: 'zh' } }, body)

type On = Parameters<TestBody>[1]
type Dollar = Parameters<TestBody>[0]

const ROOT = '/home/u/.claude/self-compact'

function engine(
  on: On,
  usageArg: { tokens?: number; window?: number } = { tokens: 200_000, window: 1_000_000 },
  env: Record<string, string> = {},
) {
  const clock = mock.clock(on, { now: Date.UTC(2026, 10, 12) })
  const usage = { ...usageArg }
  mock.env(on, { HOME: '/home/u', ...env })
  const files = new Map<string, string>()
  // The engine resolves a POSIX fixture path against the current drive on Windows.
  const key = (p: string) => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')
  const registered: { name: string; description: string; isDeferred?: boolean }[] = []
  const statuses: (string | undefined)[] = []
  const messages = [{ role: 'user', text: '请继续做 Task 3', toolUses: [] }]
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'sess1' }))
  const fail = { usage: false }
  on('session.usage', async () => {
    if (fail.usage) throw new Error('usage unsupported')
    return { value: { startedAt: 0, context: usage, rateLimits: [] } as never }
  })
  on('session.messages', () => ({ value: messages as never }))
  const agents: { id: string; status: string; parentId?: string }[] = []
  on('agent.list', () => ({ value: agents as never }))
  on('tool.register', (_, e) => {
    registered.push(e as never)
    return { value: { tool: TOOL_FULL } }
  })
  on('fs.write', (_, e) => {
    files.set(key(e.path), e.text)
    return { value: undefined }
  })
  const fsFlags = { failRead: false }
  on('fs.read', (_, e) => {
    if (fsFlags.failRead) return { deny: 'EIO' }
    return files.has(key(e.path)) ? { value: files.get(key(e.path)) as string } : { deny: 'ENOENT' }
  })
  on('fs.exists', (_, e) => ({ value: files.has(key(e.path)) }))
  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  // $.ui.ask arrives as an AskUserQuestion call: `answer` is the label chosen, null a dismissed dialog, undefined a plain result.
  const ask = { answer: undefined as string | null | undefined, calls: [] as unknown[] }
  on('tool.call', (_, e) => {
    if (e.tool !== 'AskUserQuestion' || ask.answer === undefined) return { result: 'ok' }
    ask.calls.push(e)
    if (ask.answer === null) throw new Error('dismissed')
    const qs = (e as unknown as { questions: { question: string }[] }).questions
    return { result: { questions: qs, answers: { [qs[0]!.question]: ask.answer } } }
  })
  // Scripted outcomes of session.compact, one per call; the last one repeats.
  const compactPlan: ('ok' | 'busy' | 'throw' | 'abort')[] = ['ok']
  const compactCalls: string[] = []
  const toasts: string[] = []
  const submits: { text: string; context?: readonly string[] }[] = []
  const wait = { compactMs: 0, afterTokens: 80_000, reportAfter: undefined as number | undefined }
  on('session.compact', async (_, e) => {
    compactCalls.push(e.instructions ?? '')
    const step = compactPlan.length > 1 ? (compactPlan.shift() as string) : compactPlan[0]
    if (wait.compactMs > 0) await clock.sleep(wait.compactMs)
    if (step === 'throw') throw new Error('turn running')
    if (step === 'abort') return { skip: 'compaction aborted by user' }
    if (step === 'busy') return { skip: 'busy' }
    usage.tokens = wait.afterTokens
    return { messages: [{ role: 'user', text: 'summary', toolUses: [] }], tokensAfter: wait.reportAfter }
  })
  // The model's verdict on a quiet moment, asked in a fork.
  const judge = { answer: 'COMPACT: the piece is closed' as string | undefined, ms: 0, prompts: [] as string[], efforts: [] as unknown[] }
  on('model.fork', async (_, e) => {
    judge.prompts.push(e.prompt)
    judge.efforts.push(e.effort)
    if (judge.ms > 0) await clock.sleep(judge.ms)
    return { value: (judge.answer === undefined ? { isAnswered: false, reason: 'nothing-to-fork' } : { isAnswered: true, text: judge.answer, usage: {} }) as never }
  })
  // What each model request reports as its context size, and what the user's Stop hooks answer.
  const step = { total: 65_000, index: 0 }
  const stopAnswer: { block?: string } = {}
  on('turn.step', async function* (_, e) {
    step.index++
    const usage = {
      input_tokens: 1_000,
      output_tokens: 10,
      cache_read_input_tokens: step.total - 1_000,
      cache_creation_input_tokens: 0,
      model: 'm',
    }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  on('classic.Stop', () => ({ ...stopAnswer }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    submits.push({ text: e.text, context: e.context })
    return { text: e.text, context: e.context }
  })
  const handoffs = () => [...files.keys()].filter(k => k.includes('/handoff-')).sort()
  const log = () =>
    (files.get(`${ROOT}/log.jsonl`) ?? '')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l) as { result: string; session: string; node?: string; pct?: number; reason?: string; beforePct?: number; afterPct?: number; durationMs?: number; trigger?: string; tokens?: number; unconfirmed?: boolean; injected?: boolean; pSample?: number; langSource?: string })
  return { judge, ask, clock, files, registered, statuses, handoffs, log, usage, compactPlan, compactCalls, toasts, submits, wait, step, stopAnswer, fsFlags, messages, fail, agents }
}

const start = ($: Dollar, isInteractive = true) =>
  $.session.start({ cwd: '/', surface: 'terminal', isInteractive } as never)

type Out = { deny?: string; result?: unknown; context?: string[] }

const call = ($: Dollar, input: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  $.tool.call({ tool: TOOL_FULL, ...input, ...extra } as never) as Promise<Out>

const bash = ($: Dollar) => $.tool.call({ tool: 'Bash', command: 'ls' } as never) as Promise<Out>

testZh('tool: registered undeferred on start', async ($, on) => {
  const w = engine(on)
  await start($)
  expect(w.registered.length).toBe(1)
  expect(w.registered[0]!.name).toBe('compact_now')
  expect(w.registered[0]!.isDeferred).toBe(false)
  expect(w.registered[0]!.description.length > 100).toBe(true)
})

testZh('tool: subagent call denied', async ($, on) => {
  const w = engine(on)
  await start($)
  const r = await call($, HANDOFF, { agentId: 'sub1' })
  expect(r.deny).toContain('主会话')
  expect(w.handoffs()).toEqual([])
  expect(w.log().at(-1)?.result).toBe('denied:subagent')
})

testZh('tool: non-interactive denied', async ($, on) => {
  const w = engine(on)
  await start($, false)
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('非交互')
  expect(w.handoffs()).toEqual([])
})

testZh('tool: a structured marker without an Orca session still denies headless calls', async ($, on) => {
  const w = engine(on, undefined, { ORCA_STRUCTURED_SESSION: '1' })
  await start($, false)
  expect((await call($, HANDOFF)).deny).toContain('非交互')
  expect(w.handoffs()).toEqual([])
})

testZh('tool: a structured Orca session applies the floor', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 }, {
    ORCA_STRUCTURED_SESSION: '1', ORCA_AGENT_SESSION_ID: 'orca_session_id:sdk',
  })
  w.ask.answer = '现在压缩'
  await start($, false)
  expect((await call($, HANDOFF, { user_requested: true })).deny).toContain('12%')
  expect(w.ask.calls).toHaveLength(0)
  expect(w.handoffs()).toEqual([])
})

testZh('tool: below floor denied with pct', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  await start($)
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('12%')
  expect(r.deny).toContain('12.5%')
  expect(w.handoffs()).toEqual([])
  expect(w.statuses).toEqual([])
  expect(w.log().at(-1)?.result).toBe('denied:gate')
})

testZh('tool: below floor, user-requested and confirmed, queues', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  w.ask.answer = '现在压缩'
  const asked = w.ask.calls
  await start($)
  const r = await call($, { ...HANDOFF, user_requested: true })
  expect(r.deny).toBeUndefined()
  expect(asked.length).toBe(1)
  expect(JSON.stringify(asked[0])).toContain('12%')
  expect(w.handoffs().length).toBe(1)
  expect(w.log().map(l => l.result)).toContain('gate:confirmed')
})

testZh('tool: below floor, user-requested but declined, denies', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  w.ask.answer = '继续工作'
  await start($)
  const r = await call($, { ...HANDOFF, user_requested: true })
  expect(r.deny).toContain('用户选择不')
  expect(w.handoffs()).toEqual([])
  expect(w.log().at(-1)?.result).toBe('denied:declined')
})

testZh('tool: below floor, a rejected dialog is ask-failed with its error, not a decline', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  w.ask.answer = null
  await start($)
  const r = await call($, { ...HANDOFF, user_requested: true })
  expect(r.deny).toContain('/compact')
  expect(r.deny).not.toContain('用户选择不')
  expect(w.handoffs()).toEqual([])
  const last = w.log().at(-1)
  expect(last?.result).toBe('denied:ask-failed')
  expect(last?.reason).toMatch(/确认框没有拿到回答（.+）/)
})

testZh('tool: below floor, a decline logs the answer it got', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  w.ask.answer = '改天再说'
  await start($)
  const r = await call($, { ...HANDOFF, user_requested: true })
  expect(r.deny).toContain('用户选择不')
  expect(w.log().at(-1)).toMatchObject({ result: 'denied:declined', reason: 'answer: 改天再说' })
})

testZh('tool: below floor without user_requested never asks', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  w.ask.answer = '现在压缩'
  const asked = w.ask.calls
  await start($)
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('12.5%')
  expect(asked.length).toBe(0)
})

testZh('tool: missing usage denies without throwing', async ($, on) => {
  engine(on, {})
  await start($)
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('不可用')
})

testZh('tool: last step total fills a missing engine reading', async ($, on) => {
  const w = engine(on, { window: 1_000_000 })
  await start($)
  await modelStep($, w, 65_000)
  await modelStep($, w, 200_000)
  // A provider answering with zero usage leaves the engine without a context reading.
  w.usage.tokens = undefined
  const r = await call($, HANDOFF)
  expect(r.deny).toBeUndefined()
  expect(String(r.result)).toContain('已排队')
})

testZh('tool: a step with zero usage keeps the last real reading', async ($, on) => {
  const w = engine(on, { window: 1_000_000 })
  await start($)
  await modelStep($, w, 65_000)
  await modelStep($, w, 200_000)
  // A failed or empty response can report all-zero usage; it says nothing about the context.
  await modelStep($, w, 0)
  w.usage.tokens = undefined
  const r = await call($, HANDOFF)
  expect(r.deny).toBeUndefined()
  expect(String(r.result)).toContain('已排队')
})

testZh('tool: a compaction the plugin did not run replaces the last step total', async ($, on) => {
  const w = engine(on, { window: 1_000_000 })
  await start($)
  await modelStep($, w, 65_000)
  await modelStep($, w, 400_000)
  w.wait.reportAfter = 80_000
  // Auto-compact or /compact: the engine still has no reading of its own afterwards.
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
  w.usage.tokens = undefined
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('8%')
})

const COMPACT_MSGS = [{ role: 'user', text: 'x', toolUses: [] }]

testZh('session.compact: typed instructions, plugin compactions and subagents are left alone', async ($, on) => {
  const w = engine(on, { window: 1_000_000 })
  await start($)
  await modelStep($, w, 65_000)
  await $.session.compact({ trigger: 'manual', instructions: 'keep the API notes', messages: COMPACT_MSGS } as never)
  expect(w.compactCalls[0]).toBe('keep the API notes')
  await $.session.compact({ trigger: 'plugin', messages: COMPACT_MSGS } as never)
  expect(w.compactCalls[1]).toBe('')
  await $.session.compact({ trigger: 'auto', agentId: 'sub1', messages: COMPACT_MSGS } as never)
  expect(w.compactCalls[2]).toBe('')
  // Only the main-session compactions the plugin did not start get an `external` row, injected or not.
  expect(w.log().filter(l => l.result === 'external').map(l => [l.trigger, l.injected])).toEqual([['manual', false]])
})

testZh('tool: a compaction without a reported size leaves no stale reading', async ($, on) => {
  const w = engine(on, { window: 1_000_000 })
  await start($)
  await modelStep($, w, 65_000)
  await modelStep($, w, 400_000)
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
  w.usage.tokens = undefined
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('不可用')
})

testZh('tool: last step total below the floor still denies', async ($, on) => {
  const w = engine(on, { window: 1_000_000 })
  await start($)
  await modelStep($, w, 65_000)
  w.usage.tokens = undefined
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('6.5')
})

testZh('tool: missing fields denied', async ($, on) => {
  const w = engine(on)
  await start($)
  const { next: _n, objective: _o, ...rest } = HANDOFF
  const r = await call($, rest)
  expect(r.deny).toContain('next')
  expect(r.deny).toContain('objective')
  expect(w.handoffs()).toEqual([])
})

testZh('tool: disabled by DISABLE_COMPACT', async ($, on) => {
  engine(on, undefined, { DISABLE_COMPACT: '1' })
  await start($)
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('禁用')
})

testZh('tool: valid call queues and writes handoff', async ($, on) => {
  const w = engine(on)
  await start($)
  const r = await call($, HANDOFF)
  expect(r.deny).toBeUndefined()
  expect(String(r.result)).toContain('已排队')
  const path = `${ROOT}/sess1/handoff-1.md`
  expect(w.handoffs()).toEqual([path])
  expect(w.files.get(path)).toContain('不要 push')
  expect(w.files.get(path)).toContain('请继续做 Task 3')
  expect(w.statuses.at(-1)).toBe('compact 已排队 · plan 已落盘 → 开始实现')
  const last = w.log().at(-1)
  expect(last?.result).toBe('queued')
  expect(last?.session).toBe('sess1')
  expect(last?.pct).toBe(20)
})

testZh('tool: original request is saved once and survives a compacted transcript', async ($, on) => {
  const w = engine(on)
  w.messages.unshift({ role: 'user', text: '最初的需求：做一个解析器', toolUses: [] })
  w.messages.push({ role: 'user', text: 'r1', toolUses: [] }, { role: 'user', text: 'r2', toolUses: [] })
  w.messages.push({ role: 'user', text: 'r3', toolUses: [] }, { role: 'user', text: 'r4', toolUses: [] })
  w.messages.push({ role: 'user', text: 'r5', toolUses: [] })
  await start($)
  await call($, HANDOFF)
  expect(w.files.get(`${ROOT}/sess1/intent.md`)).toBe('最初的需求：做一个解析器')
  expect(w.files.get(`${ROOT}/sess1/handoff-1.md`)).toContain('## 用户最初的需求')
  // After a compaction the engine's transcript starts with the summary.
  w.messages.splice(0, w.messages.length, { role: 'user', text: '压缩后的新消息', toolUses: [] })
  await bash($)
  await call($, { ...HANDOFF, node: '第二个节点' })
  expect(w.files.get(`${ROOT}/sess1/handoff-2.md`)).toContain('最初的需求：做一个解析器')
  expect(w.files.get(`${ROOT}/sess1/intent.md`)).toBe('最初的需求：做一个解析器')
})

testZh('second call replaces queued', async ($, on) => {
  const w = engine(on)
  await start($)
  await call($, HANDOFF)
  await bash($)
  await bash($)
  await call($, { ...HANDOFF, node: '第二个节点', next: '做 Y' })
  expect(w.handoffs()).toEqual([`${ROOT}/sess1/handoff-1.md`, `${ROOT}/sess1/handoff-2.md`])
  expect(w.statuses.at(-1)).toBe('compact 已排队 · 第二个节点')
  // The counter restarted with the replacement: three more calls do not expire it.
  for (let i = 0; i < 3; i++) expect((await bash($)).context).toBeUndefined()
  expect(w.log().filter(l => l.result === 'stale').length).toBe(0)
  expect((await bash($)).context?.join(' ')).toContain('compact_now')
  expect(w.log().filter(l => l.result === 'stale').length).toBe(1)
})

testZh('stale after 4 tool calls drops request', async ($, on) => {
  const w = engine(on)
  await start($)
  await call($, HANDOFF)
  for (let i = 0; i < 3; i++) expect((await bash($)).context).toBeUndefined()
  const fourth = await bash($)
  expect(fourth.context?.join(' ')).toContain('compact_now')
  expect(w.statuses.at(-1)).toBeUndefined()
  expect(w.log().at(-1)?.result).toBe('stale')
  // Dropped: further calls carry no note and log no second stale.
  expect((await bash($)).context).toBeUndefined()
  expect(w.log().filter(l => l.result === 'stale').length).toBe(1)
})

const turnStart = ($: Dollar, turnId: string) => $.turn.start({ text: 'x', turnId } as never)

const turnComplete = ($: Dollar, turnId: string, isAborted = false, answer = '') =>
  $.turn.complete({
    answer: answer,
    durationMs: 1,
    isAborted,
    turnId,
    reason: isAborted ? 'aborted' : 'answer',
  } as never)
const userPrompt = ($: Dollar, text: string) =>
  $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as never)

/** A queued request at 20%, its turn complete: the executor is armed (1_500 ms debounce). */
async function queued($: Dollar, on: On, usage?: { tokens?: number; window?: number }) {
  const w = engine(on, usage)
  await start($)
  await turnStart($, 't1')
  await call($, HANDOFF)
  await turnComplete($, 't1')
  return w
}

testZh('executor: compacts after turn and submits continuation with next', async ($, on) => {
  const w = await queued($, on)
  expect(w.compactCalls.length).toBe(0)
  await w.clock.advance(1_499)
  expect(w.compactCalls.length).toBe(0)
  await w.clock.advance(1)
  expect(w.compactCalls.length).toBe(1)
  expect(w.compactCalls[0]).toContain('不要 push')
  expect(w.compactCalls[0]).toContain('handoff-1.md')
  expect(w.statuses).toContain('compacting…')
  expect(w.statuses.at(-1)).toBeUndefined()
  expect(w.toasts).toEqual(['压缩 20% → 8%'])
  expect(w.submits.length).toBe(1)
  expect(w.submits[0]!.text).toContain('下一步：实现 Task 1')
  expect(w.submits[0]!.text).toContain('20% → 8%')
  expect(w.submits[0]!.text).toContain('不要 push')
  expect(w.submits[0]!.text).toContain('后台 agent A：完成后通知')
  expect(w.submits[0]!.text).toContain('~/.claude/projects/*/sess1.jsonl')
  // Nothing left queued: a later turn end does not compact again.
  await turnStart($, 't2')
  await turnComplete($, 't2')
  await w.clock.advance(10_000)
  expect(w.compactCalls.length).toBe(1)
})

testZh('executor: structured Orca compacts through the command before continuing', async ($, on) => {
  const w = engine(on, undefined, { ORCA_STRUCTURED_SESSION: '1', ORCA_AGENT_SESSION_ID: 'orca_session_id:sdk' })
  const commands: string[] = []
  on('command.run', async (_, e) => {
    commands.push(e.command)
    expect(w.submits).toHaveLength(0)
    await $.session.compact({ trigger: 'manual', instructions: e.args, messages: COMPACT_MSGS } as never)
    return {}
  })
  await start($, false)
  await turnStart($, 't1')
  expect((await call($, HANDOFF)).result).toContain('20%')
  await w.clock.advance(1_500)
  expect(commands).toEqual([])
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  expect(commands).toEqual(['compact'])
  expect(w.compactCalls[0]).toContain('不要 push')
  expect(w.compactCalls[0]).toContain('handoff-1.md')
  expect(w.submits).toHaveLength(1)
  expect(w.submits[0]?.text).toContain('下一步：实现 Task 1')
  expect(w.submits[0]?.text).toContain('20% → 8%')
  expect(w.log().at(-1)?.result).toBe('done')
})

/** A structured Orca chat whose queued compaction is due: `run` stands in for the engine's /compact command. */
async function orcaDue($: Dollar, on: On, run: (w: ReturnType<typeof engine>, args: string) => Promise<void> | void) {
  const w = engine(on, undefined, ORCA_ENV)
  w.messages.push({ role: 'assistant', text: 'a', toolUses: [] }, { role: 'user', text: 'b', toolUses: [] })
  const commands: string[] = []
  on('command.run', async (_, e) => {
    commands.push(e.args ?? '')
    await run(w, e.args ?? '')
    return {}
  })
  await start($, false)
  await turnStart($, 't1')
  await call($, HANDOFF)
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  return { ...w, commands }
}

testZh('executor: a structured Orca command with no receipt resumes once as unconfirmed, not retried', async ($, on) => {
  // 0.13.1 logged 42 such runs as failed and sent no continuation; every transcript showed the compaction.
  const w = await orcaDue($, on, () => {})
  expect(w.commands).toHaveLength(1)
  const row = w.log().at(-1)
  expect(row?.result).toBe('done')
  expect(row?.unconfirmed).toBe(true)
  expect(row?.afterPct).toBeUndefined()
  expect(w.submits).toHaveLength(1)
  await w.clock.advance(60_000)
  expect(w.commands).toHaveLength(1)
  expect(w.submits).toHaveLength(1)
})

testZh('executor: a structured Orca compaction with no hook result counts as done when the context shrank', async ($, on) => {
  const w = await orcaDue($, on, w => {
    w.usage.tokens = 60_000
  })
  const row = w.log().at(-1)
  expect(row?.result).toBe('done')
  expect(row?.unconfirmed).toBeUndefined()
  expect(row?.afterPct).toBe(6)
  expect(w.submits).toHaveLength(1)
})

testZh('executor: after an unconfirmed Orca compaction a step at the old size is not learned as P', async ($, on) => {
  const w = await orcaDue($, on, () => {})
  expect(w.log().at(-1)?.unconfirmed).toBe(true)
  await modelStep($, w, 200_000)
  expect(w.log().some(r => r.result === 'p-sample')).toBe(false)
})

testZh('executor: after an unconfirmed Orca compaction a small step is learned as P', async ($, on) => {
  const w = await orcaDue($, on, () => {})
  await modelStep($, w, 80_000)
  expect(w.log().find(r => r.result === 'p-sample')?.pSample).toBe(80_000)
})

testZh('session.compact: a wrapped manual /compact still reaches the Orca attempt', async ($, on) => {
  const w = await orcaDue($, on, async (w, args) => {
    // Usage and transcript stay put, so only the hook result can confirm it.
    w.wait.afterTokens = w.usage.tokens as number
    await $.session.compact({ trigger: 'manual', instructions: `Engine preface.\n${args}`, messages: COMPACT_MSGS } as never)
  })
  const row = w.log().at(-1)
  expect(row?.result).toBe('done')
  expect(row?.unconfirmed).toBeUndefined()
})

testZh('executor: a structured Orca compaction whose session.compact hook was swallowed counts as done when the transcript shrank', async ($, on) => {
  const w = await orcaDue($, on, w => {
    // The compaction ran, but the event never reached this mod.
    w.messages.splice(0, w.messages.length, { role: 'user', text: 'summary', toolUses: [] })
  })
  expect(w.commands).toHaveLength(1)
  expect(w.log().at(-1)?.result).toBe('done')
  expect(w.submits).toHaveLength(1)
  await w.clock.advance(60_000)
  expect(w.commands).toHaveLength(1)
  expect(w.submits).toHaveLength(1)
})

testZh('executor: a structured Orca "Not enough messages to compact." skip is final', async ($, on) => {
  const w = engine(on, undefined, ORCA_ENV)
  w.compactPlan.splice(0, 1, 'busy')
  const commands: string[] = []
  on('command.run', async (_, e) => {
    commands.push(e.args ?? '')
    await $.session.compact({ trigger: 'manual', instructions: e.args, messages: COMPACT_MSGS } as never)
    return {}
  })
  await start($, false)
  await turnStart($, 't1')
  await call($, HANDOFF)
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  expect(commands).toHaveLength(1)
  expect(w.log().at(-1)?.result).toBe('failed')
  await w.clock.advance(60_000)
  expect(commands).toHaveLength(1)
  expect(w.submits).toEqual([])
})

testZh('executor: a structured Orca command that rejects is retried', async ($, on) => {
  const w = engine(on, undefined, ORCA_ENV)
  let commands = 0
  on('command.run', async (_, e) => {
    commands++
    if (commands === 1) throw new Error('turn running')
    await $.session.compact({ trigger: 'manual', instructions: e.args, messages: COMPACT_MSGS } as never)
    return {}
  })
  await start($, false)
  await turnStart($, 't1')
  await call($, HANDOFF)
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  expect(commands).toBe(1)
  await w.clock.advance(2_000)
  expect(commands).toBe(2)
  expect(w.log().at(-1)?.result).toBe('done')
  expect(w.submits).toHaveLength(1)
  await w.clock.advance(60_000)
  expect(commands).toBe(2)
})

testZh('executor: not during a running turn', async ($, on) => {
  const w = await queued($, on)
  await w.clock.advance(1_000)
  await turnStart($, 't2')
  await w.clock.advance(5_000)
  expect(w.compactCalls.length).toBe(0)
  await turnComplete($, 't2')
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(1)
})

testZh('executor: retries 5 times then waits for next turn', async ($, on) => {
  const w = await queued($, on)
  w.compactPlan.splice(0, 1, 'busy')
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(1)
  for (let i = 2; i <= 6; i++) {
    await w.clock.advance(1_999)
    expect(w.compactCalls.length).toBe(i - 1)
    await w.clock.advance(1)
    expect(w.compactCalls.length).toBe(i)
  }
  // Initial try plus five retries; then it waits for the next main turn end.
  await w.clock.advance(60_000)
  expect(w.compactCalls.length).toBe(6)
  expect(w.toasts).toEqual([])
  w.compactPlan.splice(0, 1, 'ok')
  await turnStart($, 't2')
  await turnComplete($, 't2')
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(7)
  expect(w.submits.length).toBe(1)
  expect(w.toasts).toEqual(['压缩 20% → 8%'])
})

testZh('executor: gives up and toasts', async ($, on) => {
  const w = await queued($, on)
  w.compactPlan.splice(0, 1, 'busy')
  await w.clock.advance(1_500 + 5 * 2_000)
  expect(w.compactCalls.length).toBe(6)
  await turnStart($, 't2')
  await turnComplete($, 't2')
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(7)
  expect(w.toasts.length).toBe(1)
  expect(w.toasts[0]).toContain('压缩未执行')
  expect(w.toasts[0]).toContain('busy')
  expect(w.log().at(-1)?.result).toBe('failed')
  expect(w.statuses.at(-1)).toBeUndefined()
  expect(w.submits).toEqual([])
  // Given up: no more attempts, and the reason reaches Claude on the next prompt.
  await turnStart($, 't3')
  await turnComplete($, 't3')
  await w.clock.advance(30_000)
  expect(w.compactCalls.length).toBe(7)
  await userPrompt($, '继续')
  expect(w.submits.at(-1)?.context?.join(' ')).toContain('busy')
  await userPrompt($, '再来')
  expect(w.submits.at(-1)?.context?.join(' ') ?? '').not.toContain('busy')
})

testZh('executor: a thrown compact error is retried like a skip', async ($, on) => {
  const w = await queued($, on)
  w.compactPlan.splice(0, 1, 'throw', 'ok')
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(1)
  expect(w.submits).toEqual([])
  await w.clock.advance(2_000)
  expect(w.compactCalls.length).toBe(2)
  expect(w.submits.length).toBe(1)
  expect(w.log().at(-1)?.result).toBe('done')
})

testZh('executor: a confirmed request below the floor compacts, not preempted', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  w.ask.answer = '现在压缩'
  await start($)
  await turnStart($, 't1')
  await call($, { ...HANDOFF, user_requested: true })
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(1)
  expect(w.log().map(l => l.result)).not.toContain('preempted')
})

testZh('executor: a confirmed request is preempted once the context has shrunk', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  w.ask.answer = '现在压缩'
  await start($)
  await turnStart($, 't1')
  await call($, { ...HANDOFF, user_requested: true })
  await turnComplete($, 't1')
  w.usage.tokens = 60_000
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(0)
  expect(w.log().at(-1)?.result).toBe('preempted')
})

testZh('auto-compact preempts', async ($, on) => {
  const w = await queued($, on)
  w.usage.tokens = 90_000 // auto-compact ran between the request and the executor
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(0)
  expect(w.submits.length).toBe(1)
  expect(w.submits[0]!.text).toContain('9%')
  expect(w.submits[0]!.text).toContain('下一步：实现 Task 1')
  expect(w.statuses.at(-1)).toBeUndefined()
  expect(w.log().at(-1)?.result).toBe('preempted')
})

testZh('new user turn drops next', async ($, on) => {
  const w = await queued($, on)
  await userPrompt($, '换个方向：先看 CI')
  await turnStart($, 't2')
  await turnComplete($, 't2')
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(1)
  expect(w.submits.length).toBe(2) // the user's own prompt, then the continuation
  const cont = w.submits[1]!.text
  expect(cont).not.toContain('实现 Task 1')
  expect(cont).toContain('已压缩，按用户最新指令继续')
  expect(cont).toContain('不要 push')
})

testZh('aborted turn drops request', async ($, on) => {
  const w = engine(on)
  await start($)
  await turnStart($, 't1')
  await call($, HANDOFF)
  await turnComplete($, 't1', true)
  await w.clock.advance(30_000)
  expect(w.compactCalls.length).toBe(0)
  expect(w.submits).toEqual([])
  expect(w.statuses.at(-1)).toBeUndefined()
  expect(w.log().at(-1)?.result).toBe('aborted')
})

testZh('log line written on done', async ($, on) => {
  const w = await queued($, on)
  w.wait.compactMs = 40_000
  await w.clock.advance(1_500)
  await w.clock.advance(40_000)
  const row = w.log().at(-1)
  expect(row?.result).toBe('done')
  expect(row?.session).toBe('sess1')
  expect(row?.node).toBe('plan 已落盘 → 开始实现')
  expect(row?.pct).toBe(20)
  expect(row?.beforePct).toBe(20)
  expect(row?.afterPct).toBe(8)
  expect(row?.durationMs).toBe(40_000)
})

type W = ReturnType<typeof engine>

/** One main-loop model request that reports `total` context tokens (window 1M). */
async function modelStep($: Dollar, w: W, total: number, agentId?: string) {
  w.step.total = total
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'm', messageCount: 1, agentId } as never)
  for await (const _chunk of stream) {
    // drain
  }
  await stream.result
}

/** Stub text tool result: the context lines it carries. */
const ctxOf = async ($: Dollar) => ((await bash($)).context ?? []).join(' ')

const stop = ($: Dollar) => $.classic.Stop({ stop_hook_active: false } as never)

test('stop: queued compaction ends a blocked turn', { options: { language: 'zh', releaseStopHooks: true } }, async ($, on) => {
  const w = engine(on)
  await start($)
  w.stopAnswer.block = '继续完成 goal'
  // Nothing queued: another hook's block stands.
  const plain = await stop($)
  expect(plain.block).toBe('继续完成 goal')
  expect(plain.preventContinuation).toBeUndefined()
  await call($, HANDOFF)
  const forced = await stop($)
  expect(forced.preventContinuation).toBe(true)
  expect(forced.stopReason).toContain('compact')
  // Not blocked: nothing to release.
  delete w.stopAnswer.block
  expect((await stop($)).preventContinuation).toBeUndefined()
})

test('stop: no forcing loop after a failed forced end', { options: { language: 'zh', releaseStopHooks: true } }, async ($, on) => {
  const w = engine(on)
  await start($)
  w.stopAnswer.block = '继续完成 goal'
  w.compactPlan.splice(0, 1, 'busy')
  await turnStart($, 't1')
  await call($, HANDOFF)
  expect((await stop($)).preventContinuation).toBe(true)
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(1) // the forced end failed to compact
  // Still queued, but the next Stop is left alone.
  await turnStart($, 't2')
  expect((await stop($)).preventContinuation).toBeUndefined()
  // A natural turn end re-arms forcing.
  await turnComplete($, 't2')
  await turnStart($, 't3')
  expect((await stop($)).preventContinuation).toBe(true)
})

const sessionEnd = ($: Dollar, reason = 'clear') =>
  $.session.end({ reason, sessionId: 'sess1', resume: { id: 'sess1' } } as never)

testZh('session.end (/clear): a queued request and its timer do not leak into the next session', async ($, on) => {
  const w = await queued($, on)
  await sessionEnd($)
  expect(w.statuses.at(-1)).toBeUndefined()
  await w.clock.advance(30_000)
  expect(w.compactCalls.length).toBe(0)
  expect(w.submits).toEqual([])
  // A turn end in the new session does not revive the old request.
  await turnStart($, 't2')
  await turnComplete($, 't2')
  await w.clock.advance(30_000)
  expect(w.compactCalls.length).toBe(0)
})

testZh('baseline: a resumed transcript (many messages) does not become the baseline', async ($, on) => {
  const w = engine(on, { tokens: 160_000, window: 1_000_000 })
  await start($)
  w.step.total = 400_000
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'm', messageCount: 80 } as never)
  for await (const _chunk of stream) {
    // drain
  }
  await stream.result
  // With the 65k default the gate opens at 160k; a 400k baseline would have kept it shut.
  expect((await call($, HANDOFF)).deny).toBeUndefined()
})

testZh('log: concurrent writers keep every line', async ($, on) => {
  const w = engine(on)
  await start($)
  await Promise.all([call($, HANDOFF, { agentId: 'a' }), call($, HANDOFF, { agentId: 'b' }), call($, HANDOFF, { agentId: 'c' })])
  expect(w.log().filter(l => l.result.startsWith('denied')).length).toBe(3)
})

testZh('log: an unreadable existing log is never overwritten', async ($, on) => {
  const w = engine(on)
  await start($)
  w.files.set(`${ROOT}/log.jsonl`, 'KEEP\n')
  w.fsFlags.failRead = true
  await call($, HANDOFF, { agentId: 'a' })
  expect(w.files.get(`${ROOT}/log.jsonl`)).toBe('KEEP\n')
})

testZh('files: empty HOME falls back to USERPROFILE', async ($, on) => {
  const w = engine(on, undefined, { HOME: '', USERPROFILE: '/win/u' })
  await start($)
  await call($, HANDOFF)
  expect(w.handoffs()).toEqual(['/win/u/.claude/self-compact/sess1/handoff-1.md'])
})

testZh('executor: user Esc during compaction abandons the request without a continuation', async ($, on) => {
  const w = await queued($, on)
  w.compactPlan.splice(0, 1, 'abort')
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(1)
  await w.clock.advance(60_000)
  expect(w.compactCalls.length).toBe(1)
  expect(w.submits).toEqual([])
  expect(w.statuses.at(-1)).toBeUndefined()
  expect(w.log().at(-1)?.result).toBe('aborted')
  await turnStart($, 't2')
  await turnComplete($, 't2')
  await w.clock.advance(10_000)
  expect(w.compactCalls.length).toBe(1)
})

test('stop: a subagent Stop is never forced', { options: { language: 'zh', releaseStopHooks: true } }, async ($, on) => {
  const w = engine(on)
  await start($)
  w.stopAnswer.block = '继续'
  await call($, HANDOFF)
  const r = await $.classic.Stop({ stop_hook_active: false, agent_id: 'sub1' } as never)
  expect(r.preventContinuation).toBeUndefined()
})

testZh('executor: after-compact size comes from the compaction result when present', async ($, on) => {
  const w = await queued($, on)
  w.wait.reportAfter = 70_000
  w.wait.afterTokens = 200_000 // the usage reading still stale
  await w.clock.advance(1_500)
  expect(w.toasts).toEqual(['压缩 20% → 7%'])
  expect(w.submits[0]!.text).toContain('20% → 7%')
})

test('realUserMessages: skips our continuation and the compact summary', () => {
  const msgs = [
    { role: 'user', text: '真实消息' },
    { role: 'user', text: '节点「plan」已压缩（上下文 20% → 8%）。交接单：/x' },
    { role: 'user', text: '[self-compact] Node "plan" compacted (context 20% → 8%). Handoff: /x' },
    { role: 'user', text: 'This session is being continued from a previous conversation...' },
  ]
  expect(realUserMessages(msgs)).toEqual(['真实消息'])
})

test('configFrom: language accepts zh, anything else is en', () => {
  expect(configFrom(undefined).language).toBe('en')
  expect(configFrom({ language: 'zh' }).language).toBe('zh')
  expect(configFrom({ language: 'fr' }).language).toBe('en')
  expect(configFrom({ language: 5 }).language).toBe('en')
})

test('i18n: default language is English for deny, toast and continuation', async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  await start($)
  const denied = await call($, HANDOFF)
  expect(denied.deny).toContain('12%')
  expect(NON_ASCII.test(denied.deny ?? '')).toBe(false)
  expect((await call($, HANDOFF, { agentId: 's' })).deny).toContain('main session')
  w.usage.tokens = 200_000
  await turnStart($, 't1')
  const queuedRes = await call($, HANDOFF)
  expect(String(queuedRes.result)).toContain('Queued')
  expect(String(queuedRes.result)).toContain('call no more tools')
  expect(w.statuses.at(-1)).toBe('compact queued · plan 已落盘 → 开始实现')
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  expect(w.toasts).toEqual(['compacted 20% → 8%'])
  expect(w.submits.length).toBe(1)
  expect(w.submits[0]!.text).toContain('20% → 8%')
  expect(w.submits[0]!.text).toContain('Next step: 实现 Task 1')
  expect(w.submits[0]!.text).toContain('Standing orders (user\'s words)')
  expect(w.compactCalls[0]).toContain('## Standing orders (user\'s words)')
  expect(w.files.get(`${ROOT}/sess1/handoff-1.md`)).toContain('## Next step')
})

test('i18n: zh config keeps Chinese strings', { options: { language: 'zh' } }, async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  await start($)
  expect((await call($, HANDOFF)).deny).toContain('低于压缩门槛')
  w.usage.tokens = 200_000
  await turnStart($, 't1')
  expect(String((await call($, HANDOFF)).result)).toContain('已排队')
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  expect(w.toasts).toEqual(['压缩 20% → 8%'])
  expect(w.submits[0]!.text).toContain('下一步：实现 Task 1')
  expect(w.registered[0]!.description).toContain('默认就是压')
})

test('i18n: unknown language falls back to English', { options: { language: 'fr' } }, async ($, on) => {
  const w = engine(on, { tokens: 120_000, window: 1_000_000 })
  await start($)
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('below the compaction threshold')
  expect(w.registered[0]!.description).toContain('The default is to compact')
})

test('stop: releaseStopHooks=false registers no Stop release', { options: { language: 'zh', releaseStopHooks: false } }, async ($, on) => {
  const w = engine(on)
  await start($)
  w.stopAnswer.block = '继续完成 goal'
  await call($, HANDOFF)
  const r = await stop($)
  expect(r.block).toBe('继续完成 goal')
  expect(r.preventContinuation).toBeUndefined()
})

test('configFrom: releaseStopHooks defaults off, accepts true/"true"/"1"', () => {
  expect(configFrom(undefined).releaseStopHooks).toBe(false)
  expect(configFrom({ releaseStopHooks: true }).releaseStopHooks).toBe(true)
  expect(configFrom({ releaseStopHooks: 'true' }).releaseStopHooks).toBe(true)
  expect(configFrom({ releaseStopHooks: '1' }).releaseStopHooks).toBe(true)
  expect(configFrom({ releaseStopHooks: false }).releaseStopHooks).toBe(false)
})

testZh('continuation: always sent after a successful compaction', async ($, on) => {
  const w = await queued($, on)
  await w.clock.advance(1_500)
  expect(w.compactCalls.length).toBe(1)
  expect(w.submits.length).toBe(1)
  expect(w.submits[0]!.text).toContain('下一步：实现 Task 1')
  expect(w.log().at(-1)?.result).toBe('done')
})

testZh('continuation: an empty next is refused', async ($, on) => {
  const w = engine(on)
  await start($)
  const r = await call($, { ...HANDOFF, next: '' })
  expect(r.deny).toContain('next')
  expect(w.handoffs()).toEqual([])
})

test('learnP: first sample seeds, then EWMA 0.3', () => {
  const a = learnP(undefined, 80_000)
  expect(a).toEqual({ p: 80_000, n: 1 })
  expect(learnP(a, 90_000).p).toBe(83_000)
})

test('learnP: an outlier moves the estimate at 0.1', () => {
  expect(learnP({ p: 80_000, n: 5 }, 200_000).p).toBe(92_000)
})

test('learnP: three same-direction outliers reset', () => {
  let e: PEst = { p: 80_000, n: 9 }
  for (const s of [150_000, 160_000, 170_000]) e = learnP(e, s)
  expect(e.p).toBe(160_000)
  expect(e.n).toBe(3)
  expect(e.out).toBeUndefined()
})

test('learnP: a normal sample or a direction change clears the outlier run', () => {
  let e: PEst = learnP({ p: 80_000, n: 9 }, 150_000)
  e = learnP(e, 160_000)
  expect(e.out?.samples.length).toBe(2)
  expect(learnP(e, e.p).out).toBeUndefined()
  expect(learnP(e, 10_000).out).toEqual({ dir: -1, samples: [10_000] })
})

test('pickP: session sample > project n>=3 > global n>=3 > baseline+25k', () => {
  const prof = { global: { p: 70_000, n: 3 }, byProject: { '/a': { p: 90_000, n: 3 }, '/b': { p: 50_000, n: 2 } } }
  expect(pickP(prof, '/a', 99_000, 60_000)).toBe(99_000)
  expect(pickP(prof, '/a', undefined, 60_000)).toBe(90_000)
  expect(pickP(prof, '/b', undefined, 60_000)).toBe(70_000)
  expect(pickP({ byProject: {} }, '/b', undefined, undefined)).toBe(90_000)
  expect(pickP({ byProject: {} }, '/b', undefined, 60_000)).toBe(85_000)
})

// saveProfile only touches env and fs; shim them over the engine fixture.
const mod = (w: ReturnType<typeof engine>) =>
  ({
    env: { get: async (k: string) => (k === 'HOME' ? '/home/u' : undefined) },
    fs: {
      exists: async (p: string) => w.files.has(p),
      read: async (p: string) => { if (w.fsFlags.failRead) throw new Error('EIO'); return w.files.get(p) as string },
      write: async (p: string, t: string) => void w.files.set(p, t),
    },
  }) as never

testZh('profile: merge keeps other project', async ($, on) => {
  const w = engine(on)
  w.files.set(`${ROOT}/profile.json`, JSON.stringify({ byProject: { '/other': { p: 70_000, n: 4 } } }))
  await saveProfile(mod(w), (p) => {
    p.byProject['/proj'] = learnP(p.byProject['/proj'], 80_000)
  })
  const saved = JSON.parse(w.files.get(`${ROOT}/profile.json`) as string)
  expect(saved.byProject['/other']).toEqual({ p: 70_000, n: 4 })
  expect(saved.byProject['/proj']).toEqual({ p: 80_000, n: 1 })
})

testZh('profile: unreadable file is left alone and never throws', async ($, on) => {
  const w = engine(on)
  w.files.set(`${ROOT}/profile.json`, '{keep')
  w.fsFlags.failRead = true
  await saveProfile(mod(w), (p) => {
    p.global = { p: 1, n: 1 }
  })
  w.fsFlags.failRead = false
  expect(w.files.get(`${ROOT}/profile.json`)).toBe('{keep')
})

testZh('pSample: first main step after compaction is logged and learned', async ($, on) => {
  const w = engine(on)
  await start($)
  await modelStep($, w, 65_000)
  expect(w.log().some(l => l.result === 'p-sample')).toBe(false)
  await $.session.compact({ instructions: "x", messages: [{ role: 'user', text: 's', toolUses: [] }] } as never)
  await modelStep($, w, 80_000)
  const row = w.log().find(l => l.result === 'p-sample') as { pSample?: number; p?: number } | undefined
  expect(row?.pSample).toBe(80_000)
  expect(row?.p).toBe(80_000)
  const saved = JSON.parse(w.files.get(`${ROOT}/profile.json`) as string)
  expect(saved.global).toEqual({ p: 80_000, n: 1 })
  expect(saved.byProject['/']).toEqual({ p: 80_000, n: 1 })
  // Learned once: later steps add nothing.
  await modelStep($, w, 90_000)
  expect(w.log().filter(l => l.result === 'p-sample').length).toBe(1)
})

testZh('pSample: zero-usage and subagent steps ignored', async ($, on) => {
  const w = engine(on)
  await start($)
  await modelStep($, w, 65_000)
  await $.session.compact({ instructions: "x", messages: [{ role: 'user', text: 's', toolUses: [] }] } as never)
  await modelStep($, w, 70_000, 'sub1')
  await modelStep($, w, 0)
  expect(w.log().some(l => l.result === 'p-sample')).toBe(false)
  await modelStep($, w, 82_000)
  expect(w.log().filter(l => l.result === 'p-sample').length).toBe(1)
})

test('queue: percent is of autoCompactWindow, as /context shows it, when below the model window', async ($, on) => {
  const w = await queued($, on, { tokens: 257_000, window: 1_000_000, breakdown: { maxTokens: 500_000 } } as never)
  expect(w.log().find(l => l.result === 'queued')).toMatchObject({ pct: 51.4 })
})

testZh('tool: below floor on a 400k compaction window, percents are of 400k', async ($, on) => {
  const w = engine(on, { tokens: 110_000, window: 1_000_000, breakdown: { maxTokens: 400_000 } } as never)
  await start($)
  const r = await call($, HANDOFF)
  expect(r.deny).toContain('27.5%')
  expect(w.log().at(-1)).toMatchObject({ result: 'denied:gate', pct: 27.5 })
})

test('configFrom: deprecated keys logged once at start', { options: { minSavingK: 40, urgentPct: 30 } }, async ($, on) => {
  const w = engine(on)
  await start($)
  const rows = w.log().filter(l => l.result === 'deprecated')
  expect(rows.length).toBe(1)
  expect(rows[0]!.reason).toContain("minSavingK")
})

test('parseProfile: entries with non-finite p or n read as absent', () => {
  const text = '{"global":{"p":null,"n":3},"byProject":{"/a":{"p":"x","n":1},"/b":{"p":90000,"n":3},"/c":{"p":8e4}}}'
  expect(parseProfile(text)).toEqual({ byProject: { '/b': { p: 90_000, n: 3 } } })
})

test('parseProfile: a __proto__ project key does not touch the prototype', () => {
  const p = parseProfile('{"byProject":{"__proto__":{"p":90000,"n":3},"/b":{"p":80000,"n":3}}}')
  expect(Object.getPrototypeOf(p.byProject)).toBe(Object.prototype)
  expect((p.byProject as { p?: number }).p).toBeUndefined()
  expect(p.byProject['/b']).toEqual({ p: 80_000, n: 3 })
})

// ---- language rules ----

const LANG = { chat: 'Chinese, English terms/identifiers OK', outputs: ['code/commit/PR: English', 'personal spec: Chinese'] }
const LANG_ZH = { chat: '中文，可夹英文术语', outputs: ['代码/commit/PR：英文', 'personal spec：中文'] }

test('detectChatLang: zh, en and empty', () => {
  expect(detectChatLang(['请继续做 Task 3', '好的，先看测试'])).toBe('zh')
  expect(detectChatLang(['please continue with task 3'])).toBe('en')
  expect(detectChatLang([])).toBeUndefined()
  // 3 CJK of 10 non-space chars is exactly the 0.3 boundary.
  expect(detectChatLang(['abcdefg 中中中'])).toBe('zh')
  expect(detectChatLang(['abcdefgh 中中'])).toBe('en')
})

test('detectChatLang: plugin-injected prompts are ignored', () => {
  const injected = [
    '[self-compact] Node "x" compacted (context 20% → 8%). Handoff: /x',
    '节点「x」已压缩（上下文 20% → 8%）。交接单：/x',
    '对话：中文｜代码：英文\n\n节点「x」已压缩（上下文 20% → 8%）。交接单：/x',
    'Chat: Chinese | code: English\n\n[self-compact] Node "x" compacted (context 20% → 8%). Handoff: /x',
    '[self-compact self-check] The last turn showed a node signal',
    '[self-compact 自检] 上一轮出现了节点信号',
    '[self-compact] 上下文 30%，已过回本线',
  ]
  expect(detectChatLang([...injected, 'plain english message'])).toBe('en')
  expect(detectChatLang(injected)).toBeUndefined()
})

test('detectChatLang: only the last 5 real messages count', () => {
  const longZh = '这是一条很长的中文消息'.repeat(10)
  expect(detectChatLang([longZh, ...Array.from({ length: 5 }, () => 'ok')])).toBe('en')
  expect(detectChatLang([longZh, ...Array.from({ length: 4 }, () => 'ok')])).toBe('zh')
  expect(detectChatLang([...Array.from({ length: 2 }, () => 'english words here'), ...Array.from({ length: 5 }, () => '这是一条中文消息')])).toBe('zh')
})

test('mergeLanguage: given beats prev, per sub-field', () => {
  const prev = { chat: 'English', outputs: ['code: English'] }
  expect(mergeLanguage(prev, LANG, 'en', 'en')).toEqual({ ...LANG, source: 'tool' })
  // A partial given inherits the rest from prev.
  expect(mergeLanguage(prev, { chat: '', outputs: ['spec: Chinese'] }, 'en', 'en')).toEqual({
    chat: 'English',
    outputs: ['spec: Chinese'],
    source: 'inherited',
  })
  expect(mergeLanguage(prev, { chat: 'Chinese', outputs: [] }, 'en', 'en')).toEqual({
    chat: 'Chinese',
    outputs: ['code: English'],
    source: 'tool',
  })
})

test('mergeLanguage: prev, then detected in the current language, then none', () => {
  const prev = { chat: 'English', outputs: ['code: English'] }
  expect(mergeLanguage(prev, undefined, 'zh', 'en')).toEqual({ ...prev, source: 'inherited' })
  expect(mergeLanguage(undefined, undefined, 'zh', 'en')).toEqual({ chat: 'Chinese', outputs: [], source: 'detected' })
  expect(mergeLanguage(undefined, undefined, 'zh', 'zh')).toEqual({ chat: '中文', outputs: [], source: 'detected' })
  expect(mergeLanguage(undefined, undefined, 'en', 'zh')).toEqual({ chat: '英文', outputs: [], source: 'detected' })
  expect(mergeLanguage(undefined, { chat: '', outputs: ['code: English'] }, 'en', 'en')).toEqual({
    chat: 'English',
    outputs: ['code: English'],
    source: 'detected',
  })
  expect(mergeLanguage(undefined, undefined, undefined, 'en')).toEqual({ chat: '', outputs: [], source: 'none' })
})

test('validateHandoff: language is optional and malformed language is dropped', () => {
  const ok = validateHandoff({ ...HANDOFF, language: LANG })
  expect(ok.ok && ok.h.language).toEqual(LANG)
  const none = validateHandoff(HANDOFF)
  expect(none.ok && none.h.language).toBeUndefined()
  for (const bad of ['zh', 42, null, { chat: 5, outputs: [] }, { chat: 'x', outputs: 'y' }, { chat: 'x', outputs: [1] }, { outputs: ['a'] }]) {
    const v = validateHandoff({ ...HANDOFF, language: bad })
    expect(v.ok).toBe(true)
    expect(v.ok && v.h.language).toBeUndefined()
  }
})

test('renderHandoff: Language rules is the first section', () => {
  const en = renderHandoff({ ...HANDOFF, language: LANG }, [], 'en')
  expect(en.indexOf('## Language rules')).toBeGreaterThan(0)
  expect(en.indexOf('## Language rules')).toBeLessThan(en.indexOf('## Objective'))
  expect(en).toContain('code/commit/PR: English')
  expect(en).toContain(LANG.chat)
  const zh = renderHandoff({ ...HANDOFF, language: LANG_ZH }, [], 'zh')
  expect(zh.indexOf('## 语言约定')).toBeLessThan(zh.indexOf('## 目标'))
  expect(zh).toContain('personal spec：中文')
  expect(renderHandoff(HANDOFF, [], 'en')).not.toContain('Language rules')
})

test('instructions: summary language line is present and survives heavy trimming', () => {
  const h: Handoff = { ...HANDOFF, language: LANG, done: ['d'.repeat(20_000)], decisions: ['x'.repeat(9_000)], artifacts: ['y'.repeat(9_000)] }
  const msgs = [1, 2, 3].map(i => `USER_${i} ` + 'u'.repeat(3_000))
  const out = buildInstructions(h, msgs, '/x/handoff-1.md', 'en', 'I'.repeat(1_400))
  expect(out).toContain(`write the summary in ${LANG.chat}`)
  expect(out).toContain("first section is 'Language rules'")
  for (const r of LANG.outputs) expect(out).toContain(r)
  const zh = buildInstructions({ ...h, language: LANG_ZH }, msgs, '/x/handoff-1.md', 'zh')
  expect(zh).toContain(`用「${LANG_ZH.chat}」写摘要`)
  expect(zh).toContain('第一节是「语言约定」')
  expect(buildInstructions(HANDOFF, [], '/x/h.md', 'en')).not.toContain('Language rules')
})

test('continuationText: the language line comes first', () => {
  const base = { node: 'N', beforePct: 31, handoffPath: '/x/h.md', next: 'go', standing_orders: [], pending: [] }
  const en = continuationText({ ...base, language: LANG }, 'en')
  expect(en.split('\n')[0]).toBe('Chat: Chinese, English terms/identifiers OK | code/commit/PR: English | personal spec: Chinese')
  expect(en.indexOf('Next step')).toBeGreaterThan(0)
  const zh = continuationText({ ...base, language: LANG_ZH }, 'zh')
  expect(zh.split('\n')[0]).toBe('对话：中文，可夹英文术语｜代码/commit/PR：英文｜personal spec：中文')
  expect(continuationText(base, 'en').startsWith('[self-compact] Node')).toBe(true)
})

test('realUserMessages: the resume message with a language line is not a user message', () => {
  const resume = continuationText({ node: 'N', beforePct: 1, handoffPath: '/x', standing_orders: [], pending: [], language: LANG }, 'en')
  expect(realUserMessages([{ role: 'user', text: resume }, { role: 'user', text: 'hello' }])).toEqual(['hello'])
  expect(realUserMessages([{ role: 'user', text: '[self-compact self-check] x' }])).toEqual([])
})

const langHandoff = (language: unknown = LANG) => ({ ...HANDOFF, language })

async function compacted($: Dollar, on: On, language: unknown = LANG, usage?: { tokens?: number; window?: number }) {
  const w = engine(on, usage)
  await start($)
  await turnStart($, 't1')
  await call($, langHandoff(language))
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  return w
}

test('compact_now: schema requires language and describes it in both languages', async ($, on) => {
  const w = engine(on)
  await start($)
  const schema = (w.registered[0] as unknown as { inputSchema: { required: string[]; properties: Record<string, { description: string; properties?: object }> } }).inputSchema
  expect(schema.required).toContain('language')
  expect(schema.properties.language!.description).toBe(STRINGS.en.language)
  expect(Object.keys(schema.properties.language!.properties ?? {})).toEqual(['chat', 'outputs'])
  expect(STRINGS.zh.language).not.toBe(STRINGS.en.language)
})

test('compact_now: a missing language never blocks and falls back to the detected language', async ($, on) => {
  const w = engine(on)
  await start($)
  const r = await call($, HANDOFF)
  expect(r.deny).toBeUndefined()
  expect(w.log().at(-1)).toMatchObject({ result: 'queued', langSource: 'detected' })
  const file = w.files.get(`${ROOT}/sess1/handoff-1.md`) ?? ''
  expect(file).toContain('## Language rules')
  expect(file).toContain('Chat: Chinese')
})

test('compact_now: no messages and no language logs langSource none and omits the section', async ($, on) => {
  const w = engine(on)
  w.messages.length = 0
  await start($)
  await call($, HANDOFF)
  expect(w.log().at(-1)).toMatchObject({ result: 'queued', langSource: 'none' })
  expect(w.files.get(`${ROOT}/sess1/handoff-1.md`) ?? '').not.toContain('Language rules')
})

test('language: handoff file, instructions and resume line carry the rules', async ($, on) => {
  const w = await compacted($, on)
  expect(w.log().find(l => l.result === 'queued')).toMatchObject({ langSource: 'tool' })
  expect(w.log().find(l => l.result === 'done')).toMatchObject({ langSource: 'tool' })
  const file = w.files.get(`${ROOT}/sess1/handoff-1.md`) ?? ''
  expect(file.indexOf('## Language rules')).toBeLessThan(file.indexOf('## Objective'))
  expect(w.compactCalls[0]).toContain(`write the summary in ${LANG.chat}`)
  expect(w.compactCalls[0]).toContain('personal spec: Chinese')
  expect(w.submits[0]!.text.split('\n')[0]).toBe('Chat: Chinese, English terms/identifiers OK | code/commit/PR: English | personal spec: Chinese')
})

test('language: the resume line is Chinese under language=zh', { options: { language: 'zh' } }, async ($, on) => {
  const w = await compacted($, on, LANG_ZH)
  expect(w.submits[0]!.text.split('\n')[0]).toBe('对话：中文，可夹英文术语｜代码/commit/PR：英文｜personal spec：中文')
  expect(w.compactCalls[0]).toContain(`用「${LANG_ZH.chat}」写摘要`)
})

test('language: the first 3 real turns after a compaction get the rule line, the 4th and injected prompts do not', async ($, on) => {
  const w = await compacted($, on)
  const line = (): string => (w.submits.at(-1)?.context ?? []).join('\n')
  // The resume message and a background notification are not turns.
  await $.prompt.submit({ text: 'bg done', origin: { kind: 'task-notification' }, wait: false } as never)
  expect(line()).not.toContain('code/commit/PR: English')
  await $.prompt.submit({ text: '[self-compact self-check] x', origin: { kind: 'plugin', name: 'self-compact' }, wait: false } as never)
  expect(line()).not.toContain('code/commit/PR: English')
  await $.prompt.submit({ text: '/help', command: { name: 'help' }, origin: { kind: 'composer' }, wait: false } as never)
  expect(line()).not.toContain('code/commit/PR: English')
  for (let i = 1; i <= 3; i++) {
    await userPrompt($, `message ${i}`)
    expect(line()).toContain('code/commit/PR: English')
    expect(w.submits.at(-1)?.text).toBe(`message ${i}`)
  }
  await userPrompt($, 'message 4')
  expect(w.submits.at(-1)?.context ?? []).toEqual([])
})

test('language: no rule line before any compaction', async ($, on) => {
  const w = engine(on, { tokens: 50_000, window: 1_000_000 })
  await start($)
  await userPrompt($, 'hello')
  expect(w.submits.at(-1)?.context).toBeUndefined()
})

test('language: a second compaction without language inherits the first rules', async ($, on) => {
  const w = await compacted($, on)
  w.usage.tokens = 200_000
  await turnStart($, 't2')
  await call($, HANDOFF)
  await turnComplete($, 't2')
  await w.clock.advance(1_500)
  const queuedLines = w.log().filter(l => l.result === 'queued')
  expect(queuedLines.map(l => (l as { langSource?: string }).langSource)).toEqual(['tool', 'inherited'])
  expect(w.compactCalls[1]).toContain('personal spec: Chinese')
  expect(w.submits[1]!.text.split('\n')[0]).toContain('code/commit/PR: English')
  // A partial update changes only that sub-field.
  w.usage.tokens = 200_000
  await turnStart($, 't3')
  await call($, langHandoff({ chat: '', outputs: ['code: Rust'] }))
  await turnComplete($, 't3')
  await w.clock.advance(1_500)
  expect(w.submits[2]!.text.split('\n')[0]).toBe('Chat: Chinese, English terms/identifiers OK | code: Rust')
})

test('language: rules do not leak into a new conversation', async ($, on) => {
  const w = await compacted($, on)
  await $.session.end({ sessionId: 'sess1' } as never)
  await start($)
  await userPrompt($, 'hello')
  expect(w.submits.at(-1)?.context).toBeUndefined()
  w.usage.tokens = 200_000
  await call($, HANDOFF)
  expect(w.log().filter(l => l.result === 'queued').map(l => (l as { langSource?: string }).langSource)).toEqual(['tool', 'detected'])
})

test('language: the rule line rides the first 3 text tool results after a compaction', async ($, on) => {
  const w = await compacted($, on, LANG_ZH)
  await turnStart($, 't2')
  expect(w.log().length).toBeGreaterThan(0)
  for (let i = 0; i < 3; i++) expect(await ctxOf($)).toContain('Language rules still apply: Chat: 中文，可夹英文术语')
  expect(await ctxOf($)).not.toContain('Language rules still apply')
})

// ---- options and lines ----

test('configFrom: defaults, strings, booleans and floors', () => {
  expect(configFrom(undefined)).toEqual(DEFAULTS)
  expect(configFrom({ quietAfterMin: 0, quietGainK: '50', steerGainK: null })).toMatchObject({ quietAfterMin: 1, quietGainK: 50, steerGainK: 130 })
  expect(configFrom({ silentCompact: 'false', enabled: false })).toMatchObject({ silentCompact: false, enabled: false })
})

test('deprecatedKeys: every option removed in 0.16.0 is ignored and listed', () => {
  for (const key of ['floorCalls', 'urgentK', 'idleCompact', 'idleCompactAfterMin', 'autoNodes', 'exitCompact', 'minSavingK'] as const) expect(DEPRECATED_KEYS).toContain(key)
  expect(deprecatedKeys({ floorCalls: 40, quietGainK: 70 })).toEqual(['floorCalls'])
})

test('linesFor: gains over P, capped at 0.8 x limit, never below P + 25k', () => {
  expect(linesFor(90_000, 1_000_000, DEFAULTS)).toEqual({ floor: 125_000, quiet: 160_000, steer: 220_000 })
  expect(linesFor(90_000, 200_000, DEFAULTS)).toEqual({ floor: 125_000, quiet: 160_000, steer: 160_000 })
  expect(linesFor(150_000, 200_000, DEFAULTS)).toEqual({ floor: 175_000, quiet: 175_000, steer: 175_000 })
  expect(linesFor(90_000, 1_000_000, { ...DEFAULTS, quietGainK: 5 }).quiet).toBe(115_000)
})

test('gate: opens at the line, denies below it and without usage', () => {
  expect(gate({ tokens: 125_000, window: 1_000_000 }, 125_000, 'en')).toEqual({ ok: true, pct: 12.5 })
  expect(gate({ tokens: 124_000, window: 1_000_000 }, 125_000, 'en')).toMatchObject({ ok: false, pct: 12.4, needPct: 12.5 })
  expect(gate({}, 125_000, 'en').ok).toBe(false)
})

// ---- instructions for a compaction with no handoff ----

test('lastAnswer: the last assistant text, the tail kept past the cap', () => {
  expect(lastAnswer([{ role: 'assistant', text: 'a' }, { role: 'assistant', text: ' ' }, { role: 'user', text: 'u' }])).toBe('a')
  expect(lastAnswer([{ role: 'user', text: 'u' }])).toBeUndefined()
  const long = lastAnswer([{ role: 'assistant', text: 'HEAD' + 'x'.repeat(5_000) + 'A or B?' }]) as string
  expect(long.endsWith('A or B?')).toBe(true)
  expect(long).not.toContain('HEAD')
  expect(long.length).toBe(LAST_ANSWER_CAP + '[...]\n'.length)
})

test('buildAutoInstructions: asks for verbatim questions, drafts and jobs, and to say when nothing is left', () => {
  const en = STRINGS.en.autoPreamble
  for (const s of ['still unanswered, with all its options', 'unsent draft', 'background job with its id and how it reports back', 'nothing is left to do', 'do not invent']) expect(en).toContain(s)
  const zh = STRINGS.zh.autoPreamble
  for (const s of ['问题及其全部选项', '草稿全文', '后台任务，带 ID 和回报方式', '已经没有要做的事', '不要编造']) expect(zh).toContain(s)
  expect(buildAutoInstructions('en', {})).toBe(en)
})

test('buildAutoInstructions: carries every part, trims oldest messages, then the request, then pending', () => {
  const o = {
    language: { chat: 'Chinese', outputs: ['code: English'] },
    answer: 'Pick A or B?',
    userMsgs: ['old words', 'new words'],
    intent: 'ship the retro',
    prev: { standing_orders: ['no push'], pending: ['agent A reports back'] },
  }
  const text = buildAutoInstructions('en', o)
  for (const s of ['Chat: Chinese', 'code: English', 'Pick A or B?', 'old words', 'new words', 'ship the retro', '- no push', '- agent A reports back']) expect(text).toContain(s)
  const big = buildAutoInstructions('en', { ...o, answer: 'q'.repeat(3_000), userMsgs: ['OLD' + 'x'.repeat(4_000), 'NEW'] })
  expect(big.length).toBeLessThanOrEqual(INSTRUCTIONS_CAP)
  expect(big).not.toContain('OLD')
  expect(big).toContain('NEW')
  expect(big).toContain('ship the retro')
  const huge = buildAutoInstructions('en', { ...o, answer: 'q'.repeat(6_000), intent: 'INTENT' + 'i'.repeat(1_400) })
  expect(huge.length).toBeLessThanOrEqual(INSTRUCTIONS_CAP)
  expect(huge).not.toContain('INTENT')
  expect(huge).toContain('agent A reports back')
})

test('steer line and tool description: compact by default, blockers go to pending', () => {
  for (const s of [STRINGS.en.steer(30), STRINGS.en.description]) {
    expect(s).toContain('before starting the next step')
    expect(s).toContain('not reasons to wait: write them verbatim in pending')
    expect(s).toContain('half-applied change')
  }
  for (const s of [STRINGS.zh.steer(30), STRINGS.zh.description]) {
    expect(s).toContain('再开始下一步')
    expect(s).toContain('都不是等待的理由：逐字写进 pending')
  }
})

// ---- silent compaction ----
// P = 90k (baseline 65k + 25k): floor 125k, quiet 160k, steer 220k.

const MIN = 60_000

/** A session past its first request, so the baseline is 65k. */
async function session($: Dollar, on: On, env: Record<string, string> = {}, isInteractive = true) {
  const w = engine(on, { tokens: 65_000, window: 1_000_000 }, env)
  await start($, isInteractive)
  await modelStep($, w, 65_000)
  return w
}

/** One main turn that ends at `tokens` of context. */
async function turn($: Dollar, w: W, tokens: number, answer = 'done', isAborted = false) {
  await turnStart($, 't')
  w.usage.tokens = tokens
  await modelStep($, w, tokens)
  if (answer !== '') w.messages.push({ role: 'assistant', text: answer, toolUses: [] })
  await turnComplete($, 't', isAborted, answer)
}

const silentRows = (w: Pick<W, 'log'>) => w.log().filter(l => l.result.startsWith('silent'))

test('silent: at the quiet line, compacts after 3 minutes and submits nothing', async ($, on) => {
  const w = await session($, on)
  await turn($, w, 160_000)
  await w.clock.advance(3 * MIN - 1)
  expect(w.compactCalls).toEqual([])
  await w.clock.advance(1)
  expect(w.compactCalls.length).toBe(1)
  expect(w.submits).toEqual([])
  expect(silentRows(w)).toMatchObject([{ result: 'silent', trigger: 'quiet', beforePct: 16, afterPct: 8, tokens: 160_000 }])
  expect(typeof silentRows(w)[0]?.durationMs).toBe('number')
  expect(w.statuses.at(-1)).toBeUndefined()
})

test('silent: below the quiet line nothing runs, however long it stays idle', async ($, on) => {
  const w = await session($, on)
  await turn($, w, 159_000)
  await w.clock.advance(120 * MIN)
  expect(w.compactCalls).toEqual([])
})

test('silent: a prompt or a new turn cancels the timer', async ($, on) => {
  const w = await session($, on)
  await turn($, w, 200_000)
  await w.clock.advance(2 * MIN)
  await userPrompt($, 'one more thing')
  await w.clock.advance(60 * MIN)
  expect(w.compactCalls).toEqual([])
  await turn($, w, 200_000)
  await w.clock.advance(2 * MIN)
  await turnStart($, 't9')
  await w.clock.advance(60 * MIN)
  expect(w.compactCalls).toEqual([])
})

test('silent: a new conversation drops the timer', async ($, on) => {
  const w = await session($, on)
  await turn($, w, 200_000)
  await sessionEnd($)
  await w.clock.advance(60 * MIN)
  expect(w.compactCalls).toEqual([])
})

test('silent: a running agent, an open question and an Esc-ended turn do not block it; the question goes in verbatim', async ($, on) => {
  const w = await session($, on)
  w.agents.push({ id: 'a1', status: 'running' })
  await turn($, w, 200_000, 'Draft ready.\n\nSend it to A or to B?', true)
  await w.clock.advance(3 * MIN)
  expect(w.compactCalls.length).toBe(1)
  expect(w.compactCalls[0]).toContain('Draft ready.\n\nSend it to A or to B?')
  expect(w.compactCalls[0]).toContain('请继续做 Task 3')
  expect(w.compactCalls[0]).toContain('Chat: Chinese')
})

test('silent: the last handoff rides along', async ($, on) => {
  const w = await session($, on)
  await turnStart($, 't1')
  w.usage.tokens = 200_000
  await call($, HANDOFF)
  await turnComplete($, 't1')
  await w.clock.advance(1_500)
  await turn($, w, 80_000)
  await turn($, w, 300_000)
  await w.clock.advance(3 * MIN)
  expect(w.compactCalls.length).toBe(2)
  expect(w.compactCalls[1]).toContain('- 不要 push')
  expect(w.compactCalls[1]).toContain('- 后台 agent A：完成后通知')
})

test('silent: the next real prompt carries the transcript pointer and the language line, once', async ($, on) => {
  const w = await session($, on)
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  await userPrompt($, 'back')
  const first = (w.submits.at(-1)?.context ?? []).join('\n')
  expect(first).toContain('~/.claude/projects/*/sess1.jsonl')
  expect(first).toContain('Chat: Chinese')
  await userPrompt($, 'again')
  expect((w.submits.at(-1)?.context ?? []).join('\n')).not.toContain('.jsonl')
})

test('recall: the transcript pointer follows CLAUDE_CONFIG_DIR on both paths', async ($, on) => {
  const w = await session($, on, { CLAUDE_CONFIG_DIR: '/cfg/' })
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  await userPrompt($, 'back')
  expect((w.submits.at(-1)?.context ?? []).join('\n')).toContain('transcript /cfg/projects/*/sess1.jsonl')
  w.usage.tokens = 200_000
  await turnStart($, 't2')
  await call($, HANDOFF)
  await turnComplete($, 't2')
  await w.clock.advance(1_500)
  expect(w.submits.at(-1)!.text).toContain('transcript /cfg/projects/*/sess1.jsonl')
})

test('silent: a prompt typed while it runs goes through with the note, and no continuation follows', async ($, on) => {
  const w = await session($, on)
  w.wait.compactMs = 40_000
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  expect(w.compactCalls.length).toBe(1)
  await userPrompt($, 'typed meanwhile')
  await w.clock.advance(40_000)
  expect(w.submits.map(s => s.text)).toEqual(['typed meanwhile'])
  expect((w.submits[0]?.context ?? []).join('\n')).toContain('.jsonl')
  expect(silentRows(w)).toMatchObject([{ result: 'silent', durationMs: 40_000 }])
})

test('silent: compact_now is denied while it runs', async ($, on) => {
  const w = await session($, on)
  w.wait.compactMs = 40_000
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  expect((await call($, HANDOFF)).deny).toContain('already running')
  await w.clock.advance(40_000)
  expect(w.compactCalls.length).toBe(1)
  expect(w.submits).toEqual([])
})

test('silent: a queued compact_now runs alone and only its continuation follows', async ($, on) => {
  const w = await session($, on)
  await turnStart($, 't1')
  w.usage.tokens = 200_000
  await modelStep($, w, 200_000)
  await call($, HANDOFF)
  await turnComplete($, 't1')
  w.compactPlan.splice(0, 1, 'busy')
  // All retries fail: the request waits for the next turn end, and nothing silent runs meanwhile.
  await w.clock.advance(60 * MIN)
  expect(w.compactCalls.length).toBe(6)
  expect(silentRows(w)).toEqual([])
})

test('silent: a failure retries once, then stays quiet until the next turn', async ($, on) => {
  const w = await session($, on)
  w.compactPlan.splice(0, 1, 'busy')
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  expect(w.compactCalls.length).toBe(1)
  await w.clock.advance(120 * MIN)
  expect(w.compactCalls.length).toBe(2)
  expect(silentRows(w)).toMatchObject([{ result: 'silent:failed', trigger: 'quiet', reason: 'busy' }, { result: 'silent:failed', reason: 'busy' }])
  expect(w.submits).toEqual([])
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  expect(w.compactCalls.length).toBe(3)
})

test('parseVerdict: verdict, reason and notes; anything else is no verdict', () => {
  expect(parseVerdict('COMPACT: done\nState: x\nNext: y')).toEqual({ compact: true, reason: 'done', notes: 'State: x\nNext: y' })
  expect(parseVerdict('**WAIT**：假设还没验证')).toEqual({ compact: false, reason: '假设还没验证', notes: '' })
  for (const s of ['', 'I would COMPACT', 'COMPACTED: x', 'maybe']) expect(parseVerdict(s)).toBeUndefined()
})

test('judge prompt: past bad reasons are named as no reason to wait', () => {
  for (const s of ['waits for the user', 'background job runs', 'little is left', 'debugging loop', 'halfway', 'COMPACT or WAIT']) expect(STRINGS.en.judge).toContain(s)
  for (const s of ['在等用户', '后台任务在跑', '只剩一点工作', '调试循环', '只做到一半', 'COMPACT 或 WAIT']) expect(STRINGS.zh.judge).toContain(s)
})

test('judge: COMPACT hands its notes to the summary, at the session effort, and a retry does not ask again', async ($, on) => {
  const w = await session($, on)
  w.judge.answer = 'COMPACT: spec written\nNext: start Task 4'
  w.compactPlan.splice(0, 1, 'busy', 'ok')
  await turn($, w, 200_000)
  await w.clock.advance(10 * MIN)
  expect(w.judge.prompts).toEqual([STRINGS.en.judge])
  expect(w.judge.efforts).toEqual([undefined])
  expect(w.compactCalls.length).toBe(2)
  for (const c of w.compactCalls) expect(c).toContain('Next: start Task 4')
  expect(w.log().find(l => l.result === 'judge:compact')).toMatchObject({ reason: 'spec written', tokens: 200_000 })
  expect(w.submits).toEqual([])
})

test('judge: WAIT compacts nothing and is asked again only after 10k more', async ($, on) => {
  const w = await session($, on)
  w.judge.answer = 'WAIT: live hypothesis'
  await turn($, w, 200_000)
  await w.clock.advance(120 * MIN)
  await turn($, w, 209_000)
  await w.clock.advance(120 * MIN)
  expect(w.judge.prompts.length).toBe(1)
  expect(w.compactCalls).toEqual([])
  w.judge.answer = 'COMPACT: fixed'
  await turn($, w, 210_000)
  await w.clock.advance(3 * MIN)
  expect(w.judge.prompts.length).toBe(2)
  expect(w.compactCalls.length).toBe(1)
})

test('judge: no verdict, no compaction; the next turn end asks again', async ($, on) => {
  const w = await session($, on)
  w.judge.answer = undefined
  await turn($, w, 200_000)
  await w.clock.advance(120 * MIN)
  w.judge.answer = 'hmm'
  await turn($, w, 200_000)
  await w.clock.advance(120 * MIN)
  expect(w.compactCalls).toEqual([])
  expect(w.log().filter(l => l.result === 'judge:failed').map(l => l.reason)).toEqual(['nothing-to-fork', 'no verdict: hmm'])
})

test('judge: a turn that starts and ends while it thinks voids the verdict', async ($, on) => {
  const w = await session($, on)
  w.judge.ms = 60_000
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  expect(w.judge.prompts.length).toBe(1)
  await turn($, w, 201_000)
  await w.clock.advance(2 * MIN)
  expect(w.compactCalls).toEqual([])
  await w.clock.advance(2 * MIN)
  expect(w.judge.prompts.length).toBe(2)
  expect(w.compactCalls.length).toBe(1)
})

test('silent: Esc during it is final', async ($, on) => {
  const w = await session($, on)
  w.compactPlan.splice(0, 1, 'abort')
  await turn($, w, 200_000)
  await w.clock.advance(120 * MIN)
  expect(w.compactCalls.length).toBe(1)
  await userPrompt($, 'hi')
  expect((w.submits[0]?.context ?? []).join('\n')).not.toContain('.jsonl')
})

for (const [name, options, env] of [
  ['silentCompact=false', { silentCompact: false }, {}],
  ['enabled=false', { enabled: false }, {}],
  ['DISABLE_COMPACT=1', {}, { DISABLE_COMPACT: '1' }],
] as const) {
  test(`silent: off with ${name}`, { options }, async ($, on) => {
    const w = await session($, on, env)
    await turn($, w, 300_000)
    await w.clock.advance(120 * MIN)
    expect(w.compactCalls).toEqual([])
  })
}

test('silent: never in an ordinary -p run', async ($, on) => {
  const w = await session($, on, {}, false)
  await turn($, w, 300_000)
  await w.clock.advance(120 * MIN)
  expect(w.compactCalls).toEqual([])
})

/** An Orca chat whose /compact runs as a turn of its own, as the headless engine does; `compacts` is what the command does. */
async function orcaSession($: Dollar, on: On, compacts: (args: string, w: W) => Promise<unknown> | void) {
  const commands: string[] = []
  const box: { w?: W } = {}
  on('command.run', async (_, e) => {
    commands.push(e.command)
    await turnStart($, 'cmd')
    await compacts(e.args ?? '', box.w as W)
    await turnComplete($, 'cmd')
    return {}
  })
  const w = await session($, on, ORCA_ENV, false)
  box.w = w
  return { ...w, commands }
}

const viaHook = ($: Dollar) => (args: string) => $.session.compact({ trigger: 'manual', instructions: args, messages: COMPACT_MSGS } as never)

test('silent (Orca): runs /compact once, with no re-arm from its own turn', async ($, on) => {
  const w = await orcaSession($, on, viaHook($))
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  expect(w.commands).toEqual(['compact'])
  expect(silentRows(w)).toMatchObject([{ result: 'silent', trigger: 'quiet' }])
  await w.clock.advance(300 * MIN)
  expect(w.commands.length).toBe(1)
  expect(w.submits).toEqual([])
})

test('silent (Orca): an unconfirmed outcome that still reads large does not loop', async ($, on) => {
  const w = await orcaSession($, on, () => {})
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  expect(silentRows(w)).toMatchObject([{ result: 'silent', unconfirmed: true }])
  // A late end of the command's own turn changes nothing.
  await turnComplete($, 'cmd')
  await w.clock.advance(300 * MIN)
  expect(w.commands.length).toBe(1)
  // The next real turn arms it again.
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  expect(w.commands.length).toBe(2)
})

test('silent (Orca): the host\'s message counts as the person\'s', async ($, on) => {
  const w = await orcaSession($, on, viaHook($))
  await turn($, w, 200_000)
  await w.clock.advance(3 * MIN)
  await $.prompt.submit({ text: 'hi', origin: { kind: 'sdk' }, wait: false } as never)
  expect((w.submits[0]?.context ?? []).join('\n')).toContain('.jsonl')
})

// ---- compactions the plugin did not start ----

const auto = ($: Dollar, extra: Record<string, unknown> = {}) =>
  $.session.compact({ trigger: 'auto', messages: COMPACT_MSGS, ...extra } as never) as Promise<{ skip?: string }>

test('auto: an engine-started compaction at 100k goes through, with instructions', async ($, on) => {
  const w = await session($, on)
  w.usage.tokens = 100_000
  expect((await auto($)).skip).toBeUndefined()
  expect(w.compactCalls.length).toBe(1)
  expect(w.compactCalls[0]).toContain(STRINGS.en.autoPreamble)
  expect(w.log().at(-1)).toMatchObject({ result: 'external', trigger: 'auto', injected: true })
})

test('auto: runs when usage cannot be read, for subagents and for /compact', async ($, on) => {
  const w = await session($, on)
  expect((await auto($, { agentId: 'sub1' })).skip).toBeUndefined()
  expect((await auto($, { trigger: 'manual' })).skip).toBeUndefined()
  w.fail.usage = true
  expect((await auto($)).skip).toBeUndefined()
  expect(w.compactCalls.length).toBe(3)
})

test('auto: cancels the silent timer', async ($, on) => {
  const w = await session($, on)
  await turn($, w, 200_000)
  await auto($)
  w.usage.tokens = 200_000
  await w.clock.advance(60 * MIN)
  expect(w.compactCalls.length).toBe(1)
})

test('options: leftover keys of removed options are ignored without an error', { options: { idleCompact: true, idleCompactAfterMin: 1, exitCompact: true } }, async ($, on) => {
  const w = await session($, on)
  await turn($, w, 150_000)
  await w.clock.advance(120 * MIN)
  expect(w.compactCalls).toEqual([])
  expect(w.log().filter(l => l.result === 'deprecated').length).toBe(1)
})

test('auto: a precompute is no P sample', async ($, on) => {
  const w = await session($, on)
  await auto($, { trigger: 'precompute' })
  await modelStep($, w, 170_000)
  expect(w.log().some(l => l.result === 'p-sample')).toBe(false)
})

// ---- steer line ----

test('steer: one line at the steer line, again after each further 5%', async ($, on) => {
  const w = await session($, on)
  await turnStart($, 't1')
  await modelStep($, w, 219_000)
  expect(await ctxOf($)).toBe('')
  await modelStep($, w, 220_000)
  expect(await ctxOf($)).toBe(STRINGS.en.steer(22))
  await modelStep($, w, 269_000)
  expect(await ctxOf($)).toBe('')
  await modelStep($, w, 270_000)
  expect(await ctxOf($)).toBe(STRINGS.en.steer(27))
})

test('steer: starts over after a compaction, and is dropped once compact_now is queued', async ($, on) => {
  const w = await session($, on)
  await modelStep($, w, 230_000)
  expect(await ctxOf($)).toContain('23%')
  await modelStep($, w, 80_000)
  await modelStep($, w, 230_000)
  w.usage.tokens = 230_000
  await call($, HANDOFF)
  expect(await ctxOf($)).toBe('')
})

test('steer: works with silentCompact=false; subagent steps do not count', { options: { silentCompact: false } }, async ($, on) => {
  const w = await session($, on)
  await modelStep($, w, 300_000, 'sub1')
  expect(await ctxOf($)).toBe('')
  await modelStep($, w, 300_000)
  expect(await ctxOf($)).toContain('compact_now')
})
