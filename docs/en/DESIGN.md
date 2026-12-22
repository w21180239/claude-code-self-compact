# Design

## Problem

Long sessions get expensive and vague as the context grows. Auto-compact fires late and at an arbitrary moment; `/compact` by hand needs a person to pick the moment. Earlier versions asked the model at every likely boundary. It usually declined, and each compaction it accepted paid for a continuation prompt.

0.16.0 let the plugin decide alone. 0.17.0 splits the work: the plugin picks when to ask, the model judges whether the moment is right, and neither the question nor the answer enters the conversation. The plugin leaves `compact_now` for the middle of a long task.

## Evidence

Simulated estimates: a replay of 14 days of transcripts (1,502 sessions, 38,549 requests) at Opus 5.6 prices, where a cache read costs 0.05x the input price.

| Policy (simulated) | Cost | Requests above 200k |
| --- | --- | --- |
| 0.15.0 as it ran | $2,457 | 12% |
| same thresholds, asking the model and continuing more eagerly | about $2,560 | not reported |
| 0.16.0: compacts at quiet moments, no question, no continuation, idle left to Claude Code | $2,460 | about 6% |

The cost is level with 0.15.0; the gain is fewer very large requests and no questions about compacting. Two measurements explain why asking costs more. Every continuation writes about 77k tokens to cache at once ($0.6), and in an idle session that cache goes cold unused. Across 254 self-checks and 140 node nudges the model compacted 103 times and declined 193 times, nearly always because it was waiting for the user, a background job was running, or little work was left: mostly cases where a silent compaction is safe.

Since 0.17.0 the model judges each quiet moment before anything is compacted. The table does not include that: a judgement at 170k reads the context from cache (about $0.03) and writes a short answer. Of the 193 declines some were right, such as a debugging loop with a live hypothesis; 0.16.0 would have compacted those too.

An idle timer in the plugin would save an estimated $18 more over the 14 days in Orca chats, less than 1%, which does not justify a second idle mechanism.

## Lines

P is the learned post-compact size; limit is the engine's compaction window (`autoCompactWindow`, else the model window).

| Line | Default | What happens |
| --- | --- | --- |
| floor | P + 35k (fixed) | below it `compact_now` is denied |
| quiet | P + 70k | after `quietAfterMin` quiet minutes at a turn end: the model judges the moment, then silent compaction or wait |
| steer | P + 130k | during a turn: one line asks Claude to call `compact_now` at the next safe step; again after each further 5% |
| engine auto-compact | `autoCompactWindow` | backstop, with the plugin's instructions |

Quiet and steer are `max(P + 25k, min(P + gain, 0.8 x limit))`. The floor is P + 35k, or the steer line where a small limit puts that lower, so the plugin never denies the call it asked for. The 25k minimum means a compaction always frees something and no line trips again right after one.

**Learning P.** The first main request after a compaction measures P. `profile.json` keeps a moving average (alpha 0.3) per project and globally; a sample more than 50% off moves it by 0.1, and three such samples in one direction reset it. An estimate is trusted from 3 samples. Order: this session's sample, the project, the global value, then the session's first request + 25k (90k when unknown). A `precompute` compaction installs nothing, so it is no sample.

## Silent compaction

At a main turn end at or above the quiet line, `armSilent` starts one timer of `quietAfterMin` minutes. A prompt, a new turn or any compaction cancels it. When it fires, `runSilent` checks the size again, asks for a verdict and compacts on `COMPACT`.

- `judge` runs `$.model.fork`: the main thread's last request plus one question, served from its cache, with no tools and no trace in the transcript. Three minutes keeps it inside a 5-minute cache. It names no effort, since another level can cost a cache write of the whole conversation.
- The question names the reasons that were wrong in the past (a question or draft waiting, a job running, little left) and the ones that hold (a live debugging loop, a half-applied change, values or text held only in context). The lines after `COMPACT` go to the summarizer, up to 2,500 characters.
- `WAIT` compacts nothing; the model is asked again at a turn end once the context has grown by 10k. A failed or unreadable answer compacts nothing, and the next turn end asks again. A prompt or turn during the question voids the verdict.
- The instructions tell the summarizer to copy verbatim any unanswered question with its options, unsent drafts and background jobs with ids and how they report, and to say plainly when nothing is left to do.
- The instructions carry the language rules, the last answer (3,000 characters, the tail kept), the last handoff's standing orders and pending items, the original request and the last 5 user messages, within 8,000 characters. The oldest messages are trimmed first, then the request, then the pending tail.
- The next prompt from the person carries the transcript path and the language line.
- A failed compaction is logged and retried once after 30 s, without asking again. Esc is final.

## compact_now

For work that is still going. The handler checks the floor, writes `handoff-<n>.md` and queues; the engine refuses a compaction inside a running turn. 1.5 s after the turn ends the plugin compacts and submits a continuation with `next`, the standing orders and the pending items.

The tool description is static, so it never breaks the prompt cache. It and the steer line say the same thing: compact by default once the current edit or command is complete; questions, jobs and drafts go verbatim into `pending`; continue only for a half-applied change or a task about to end.

A user-requested call below the floor opens a confirmation dialog in interactive sessions.

## Compactions the plugin did not start

A compaction the engine starts is never skipped, blocked or delayed, at any size. When its instructions are empty it gets the same ones as a silent compaction, without the last answer when a turn is running. Subagent compactions pass through untouched.

Idle compaction is left to Claude Code (`idleCompaction`): after about an hour without activity it compacts a context above `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` (minimum 100000). It runs in the terminal, VS Code and the desktop app. Elsewhere, for example in Orca structured chats, the quiet line is what compacts.

## Races

| Situation | Behavior |
| --- | --- |
| A silent compaction and `compact_now` | Exclusive: a queued request blocks the silent path; a call during a silent compaction is denied |
| A prompt typed during a silent compaction | Kept by the engine and run after it; no continuation |
| A prompt typed while `compact_now` is queued | Compaction still runs; `next` is dropped |
| Another compaction ran first | The request is dropped, the continuation is still sent |
| Esc on the turn or the compaction | The request is dropped, no continuation |
| More than 3 other tool calls after queueing | Dropped as stale, and Claude is told |
| The queued compaction fails | Retry every 2 s, 5 times, once more at the next turn end, then a toast and a note |
| A Stop hook holds the turn open | With `releaseStopHooks`, the plugin ends the turn; after one failed forced end it waits for a natural one |
| `/clear`, `/resume` | All conversation state is reset; work in flight sees a new epoch and stops |

## Orca structured chats

Recognised by `ORCA_STRUCTURED_SESSION=1` and `ORCA_AGENT_SESSION_ID`. Both paths run `$.command.run({ command: 'compact' })`, and success is confirmed by the `session.compact` result, a shorter transcript or a context at least 25k smaller. With none of these the run counts as done and is logged `unconfirmed`.

The command runs as a turn of its own, so its end must not arm the timer again. A turn end arms it only after a prompt or a model request since the last compaction started, which also covers an unconfirmed run whose size still reads large.

## Language

All plugin text comes from `STRINGS` (`en`, `zh`). The conversation's own rules (`language: { chat, outputs }`) merge per field: the call, then the previous compaction, then the detected chat language. They lead the summary and the continuation, and one line repeats them on the first 3 prompts and 3 text tool results after a compaction.

## Data

`~/.claude/self-compact/`: handoffs, `intent.md`, `profile.json`, `log.jsonl`. Mods cannot import `node:fs`, so files go through `$.fs`. No network.

## Acknowledgements

The design takes ideas from earlier community work and copies no code: the gate-plus-judgment split, post-turn execution, re-check before compacting and Stop-hook release (self-compact by StevenLi-phoenix); fixed handoff sections, verbatim user wording and nudges on tool results (forward-compaction by rezzminator); asking once per threshold (polite-compaction by dtinth); keep and drop classes for the summary, protecting the opening request, and an explicit recall pointer (billion-context by ranxianglei). The implementation is a clean-room rewrite.
