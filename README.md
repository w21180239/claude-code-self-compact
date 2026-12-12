<div align="center">

<img src="./repo-assets/logo.svg" width="96" alt="self-compact logo">

# self-compact

**A Claude Code plugin that lets Claude compact its own context at task milestones: agent-initiated `/compact` with self-written instructions, then auto-continue.**

[Quick start](#quick-start) · [When it compacts](#when-it-compacts) · [Cost model](#cost-model) · [Docs](./docs/README.md) · English | [简体中文](./README.zh-cn.md)

[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg?style=flat)](#license)
[![CI](https://img.shields.io/github/actions/workflow/status/w21180239/claude-code-self-compact/ci.yml?branch=main&style=flat&label=CI)](https://github.com/w21180239/claude-code-self-compact/actions/workflows/ci.yml)
[![Stars](https://img.shields.io/github/stars/w21180239/claude-code-self-compact.svg?style=flat)](https://github.com/w21180239/claude-code-self-compact/stargazers)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-%E2%89%A5%202.1.287-D97757.svg?style=flat)](#requirements)

</div>

self-compact gives Claude a `compact_now` tool. When Claude finishes a unit of work (a spec is written, a merge request is up, a task is handed to a background agent), it can request a compaction and write the handoff itself: your standing orders in your own words, the decisions and their reasons, what is still pending, and the first step after compaction. The plugin enforces the context thresholds (the break-even floor) and runs the compaction after the turn ends; once past them, Claude decides whether compacting is worth it. After compaction it sends a continuation prompt so work picks up without you typing anything.

## Why

Long sessions compact whether or not you plan for it. Auto-compact fires at an arbitrary moment, often mid-task, and the summarizer has to guess which parts of the conversation matter. A manual `/compact` with your own instructions works better, but only when you are there to pick the moment and write them.

This plugin moves that judgment to Claude, which knows where the task stands. It addresses two open feature requests: [anthropics/claude-code#19877](https://github.com/anthropics/claude-code/issues/19877) and [#96713](https://github.com/anthropics/claude-code/issues/96713) (let the model trigger compaction itself, at a good moment, instead of auto-compact firing at a random one).

The node and anti-node lists below were drawn from 214 manual compactions in the author's own history. Median context before compaction was 318k tokens on a 1M window, and about a third happened at 32-72% of the window in the middle of a task.

## How it works

<p align="center"><img src="./repo-assets/flow.svg" alt="Flow: Claude calls compact_now and the request is queued; the turn ends; native compaction runs with the handoff as instructions; a continuation prompt resumes work" width="100%"></p>

1. Claude judges it is at a node and calls `mcp__self-compact__compact_now(handoff)`.
2. The gate checks context size. Too small: the call is denied with the current percentage and the floor, unless the user asked for the compaction (`user_requested: true`): then the plugin asks the user in a choice dialog, and only "Compact now" lets it through. Otherwise the plugin writes `handoff-<n>.md`, queues the request and returns "scheduled". Claude ends the turn with one line. A call with `cold_next: true` (the next request comes after more than an hour, as at the end of the work day) is gated at the cold tier instead, and never asks the user.
3. After the main turn completes (not aborted), a 1.5 s debounce, then a re-check of usage and `$.session.compact({ instructions })` with Claude's handoff as the instructions. A skip or error retries every 2 s up to 5 times, then once more at the next turn end, then gives up with a toast and a note to Claude.
4. On success the plugin shows a toast (`A% -> B%`), logs the run and submits a continuation prompt: node, before and after, handoff path, `next`, standing orders and pending items verbatim.

Races are handled: a new prompt from you wins (compaction still runs, `next` is dropped), auto-compact running first drops the request, Esc drops it, and a handoff that goes stale after more than 3 further tool calls is dropped with a note to Claude. Details in [docs/en/DESIGN.md](./docs/en/DESIGN.md).

## Requirements

- Claude Code 2.1.287 or later (plugin mods are on by default from that version). Developed on 2.1.322.
- A 1M-token window is the target. See [Limitations](#limitations).

## Quick start

Inside Claude Code:

```text
/plugin marketplace add w21180239/claude-code-self-compact
/plugin install self-compact@claude-code-self-compact
```

Or from a shell:

```bash
claude plugin marketplace add w21180239/claude-code-self-compact
claude plugin install self-compact@claude-code-self-compact
```

Restart Claude Code or run `/reload-plugins`, then check it loaded. Ask Claude "what tools do you have for compaction?" and look for `mcp__self-compact__compact_now`. To test the gate early in a fresh session, ask Claude to call it: below the floor the call is denied with your current context percentage and the threshold.

After that there is nothing to run. Claude decides when to call the tool.

## When it compacts

Two layers. The plugin enforces a floor. Claude decides everything above it, guided by the tool description and by nudges.

The plugin derives every threshold from P, the learned post-compact size (see the [cost model](#cost-model)). It refuses a call below the floor, `max(C(floorCalls), floorPct x window)`, where `C(floorCalls)` is the size at which compacting pays back within 40 later calls. With P = 89k the floor is 135k; on a heavy setup it rises with P. Every tier is capped at the urgent size, `min(urgentK x 1k, 80% of the auto-compact limit)`, so a small window still opens the tool. Every tier is then raised to at least `P + 25k`, so a compaction always frees 25k or more and the context cannot re-trip a tier right after it.

| Context | Behavior |
| --- | --- |
| below the floor (`C(40)`) | denied by the plugin; a user-requested call asks the user to confirm |
| cold tier (`C(60)`) to the floor | passes only with `cold_next: true`, with no dialog |
| floor to node (`C(20)`) | big phase handoffs only (spec to plan, plan to implementation, MR up to review) |
| node (`C(20)`) and up | any clean node |
| node, then every 5% | nudge |
| urgent (350k or 80% of the auto-compact limit) and up | nudge wording escalates: compact at the next safe step |

Nudges ride on the next text tool result, or on the next prompt's context. They run in interactive sessions and Orca structured chats and are silent while a request is queued or compacting, in subagents and when disabled.

### Nodes and anti-nodes

Good nodes:

- A block of work ends (push or merge verified, tests green, PR opened or merged, message sent, todos complete), with no agents running.
- State was just written to disk (handoff file, memory, skill) and pushed.
- You change topic, or pick the work up again after a pause.
- A phase handoff: spec or plan written, next step named, merge request created.
- A subagent returned, or work was delegated and Claude is now waiting, with every running task and its reporting route listed in `pending`.
- Finished work is saved to disk and handed to you for review or sign-off (a rendered page, a draft file), with what you are asked to look at listed in `pending`.
- You say "compact", "continue" or "next".

Anti-nodes, where Claude is told not to compact:

- A question is waiting for your answer and that answer decides the next step, or an outgoing draft is waiting for you to say send.
- You just corrected something or gave a new rule or permission that is not yet in the handoff.
- Mid polling, retrying, editing or a debug loop.
- The API just returned an error, or Claude is waiting for you to log in or dismiss a dialog.
- A background agent's result arrived and has not been read.
- Nothing is left to do: the task is finished and reported, so the compaction would be paid for and never used.

The plugin checks one of these itself: if the last tool call was `AskUserQuestion`, the request is denied.

### Autonomous triggers

The tool description alone does not make Claude compact: in a live session it finished a phase and moved on. The plugin therefore adds three triggers, so you never have to mention compaction:

- **Node flag.** After a `git merge`, a `git tag`, a spec/plan/handoff file write, or a todo list with every item completed, one line is attached to that tool result when the gate is open. Weaker signals (`git push`, a PR/MR create, review or merge, a message sent through `gog`, `agent-slack` or `outlook`, `git commit`, tests passed, a new `.md` file, a background agent launch, a subagent returning) are flagged only 5 points above the floor. At most one flag per turn.
- **Turn-end self-check.** After a turn that ends, the plugin submits one short prompt when a node was flagged, when the turn did real work (two or more main-session tool calls) and the context is near the nudge start, or when the context passed the nudge start without a compaction. Passing the thresholds is only a necessary condition: Claude compacts only when the current block is closed, the next work does not depend on large raw text in the context, and enough work remains to repay a compaction; otherwise it answers `skip: <one-line reason>`, which the log keeps as `reason` on the `self-check:declined` row. Below the node tier the check is skipped while an agent the main loop spawned is still running, or when the answer ends with a question to you (3 weeks of logs: 187 of 291 checks were declined, mostly for those two reasons); `AskUserQuestion` always suppresses it. A check is limited to one per trigger per 5 points of growth and never repeats without new tool activity.
- **Block-start hint.** On every human prompt once the gate is open, a model-only line suggests compacting first when the message opens a new block of work (a different topic, or picking work up after a pause) and the previous block is closed.

`autoNodes` turns all three off; `turnEndCheck` turns off only the self-check. Compaction always resumes work: the continuation prompt is sent after every successful compaction, except the one before an exit.

**Compact on `/exit`.** `/exit` (or `/quit`) says you mean to come back to this session, so when the context is past the break-even line the plugin holds the exit, asks Claude to call `compact_now` with a handoff for the resume (unfinished work in `pending`, `next` says how to pick up), and runs `/exit` once the compaction ends. If Claude skips (it may weigh an earlier "do not compact" above a plugin's request) or the call is denied, the plugin compacts anyway with generic resume instructions, since the `/exit` itself is yours. `claude --resume` then starts from the small summary. Closing the window or Ctrl+C/Ctrl+D exits at once, untouched. A second `/exit` while it waits leaves now; Esc or typing a message cancels the exit. A failed compaction still exits. Log rows: `exit-check`, then `exit:compacting` or `exit:declined` + `exit:direct`, `exit:aborted`, `exit:cancelled`, `exit:forced`, `exit:failed`, and `exit`. `exitCompact` turns it off. Once 10 exits are on record, the line moves with how often exited sessions actually come back: it weighs the cold break-even `C(floorCalls + 20)` by that resume rate, so a session you always resume holds the exit from a smaller context and one you never resume leaves untouched. Before that it is the floor.

## What the handoff keeps

`compact_now` takes a structured handoff: `node`, `objective`, `standing_orders` (your rules and permissions, in your words), `decisions` (with reasons), `artifacts`, `pending` (each running task and how it reports), `done`, `next`, `language` (see below), and optional `drop` and `lessons` (what failed and why), `keep_skills` and `drop_skills` (skill names, see below). A call missing a required field is denied and the field is named.

The plugin renders it to `handoff-<n>.md`, adds your original request (saved once per session, so it survives repeated compactions) and your last 5 real messages (commands, system reminders and task notifications are filtered out), and sends the result as the compact instructions. A preamble tells the summarizer to keep standing orders verbatim, list every pending item and end on `next`, to copy paths with line numbers, error strings, values and signatures exactly, and to drop stale logs, repeated reads and dead ends (keeping their lesson). Instructions are capped at 8,000 characters; `done` is trimmed first, then your oldest messages. `standing_orders`, `pending`, `next`, the language rules and the hot-skill line are never trimmed.

**Compactions the plugin did not start.** An idle or automatic compaction (or a bare `/compact`) has no handoff behind it, so the plugin passes fallback instructions: a generic preamble, your language rules, the hot-skill line, your original request, and the standing orders and pending items of this session's last handoff, if there was one. Text you type after `/compact` is never replaced. The log records each as `external`, with `trigger` and `injected`.

**Idle compaction.** The engine's idle compaction fires about 54 minutes after the last answer, just before the 1-hour cache TTL, with trigger `auto`. In Orca structured chats it never fired in a week of transcripts (every `compact_boundary` was manual), so with `idleCompact` on (default) the plugin runs the idle path itself. Each main turn end arms a timer of `idleCompactAfterMin` minutes (default 50: before the TTL, with room for one model turn and the compaction); a new turn, a typed message or a message the plugin submits cancels it. When it expires, nothing is running or queued, the context is at or above the cold tier and no agent the main loop spawned is still running (a list that cannot be read counts as none, so the model decides), the plugin submits one idle-check prompt: the session has been idle for about N minutes, the cache is about to expire, the next request will most likely run cold. Claude applies the usual three criteria with one idle exception: a pending question to the user does not by itself keep the block open, so if the answer needs no large raw text from the context, it compacts and lists the question in `pending`. It calls `compact_now` with `cold_next: true`, or answers `skip: <one-line reason>`. There is at most one idle check per idle period: after a skip nothing more is submitted until a new turn starts. The log records `idle-check` (with `pct` and `idleMin`), then `self-check:compacted` or `self-check:declined` for the following turn. So that only one idle path runs, the plugin also skips a main-session `auto` compaction below the urgent tier (at most 50k under the limit, where the engine's own threshold sits) and logs `external` with `skipped: true` and `pct`; threshold auto-compact, `/compact`, `precompute`, plugin and subagent compactions pass, and a context size that cannot be read does not skip. `idleCompact=false` brings back the engine's own idle compaction.

**Idle compaction below the cold tier.** With `idleCompact` off, `idleColdGate` is the only idle setting. The engine's idle compaction fires about 54 minutes after the last answer, just before the 1-hour cache TTL, with trigger `auto`. Below the cold tier it costs more than it saves: the context after compaction is still about P, so the next request pays the rewrite either way. With `idleColdGate` on (default), the plugin skips a main-session `auto` compaction while the context is below the cold tier and logs `external` with `skipped: true` and `pct`. Threshold auto-compact sits far above the cold tier (the cold tier is capped at the urgent tier, at most 80% of the limit), so it is never skipped; `/compact`, `precompute`, plugin and subagent compactions pass too, and a context size that cannot be read does not skip. Set `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` near the cold tier (for example 135000 with P = 103k and F = 170k) so the engine does not even try below it; the plugin gate keeps tracking the learned P.

`language` carries your per-channel language rules: `chat` (the conversation language as you set it) and `outputs` (one rule per channel in your words, e.g. "code/commit/PR: English"). The field is required in the schema but a missing one never blocks a compaction. Per field, what the call gives wins, then the rules inherited from the previous compaction of this session, then (for `chat` only) the language detected from your last 5 real messages (Chinese when CJK characters are at least 30% of the non-space text, else English; the plugin's own prompts are ignored). The merged rules go first in `handoff-<n>.md` under "Language rules", the compact instructions tell the summarizer to write in the chat language and copy each rule verbatim as the summary's first section, and the first line of the continuation prompt is the rule line (`Chat: Chinese | code/commit/PR: English | ...`). For the first 3 real prompts and the first 3 text tool results after a compaction the plugin also appends that line to the context; plugin-submitted prompts and slash commands do not count. The rules are kept across compactions and dropped with the conversation.

**Skill working set.** After every compaction the engine re-injects the full body of each skill you invoked; mods cannot see or change that step (a managed login skips user mods' `prompt.attachment` and `skill.prompt` hooks), so the plugin leaves it alone. What a compaction loses is the skill's working set: the reference files read under the skill's dir (for example `references/voice.md`) and the step the work had reached. The plugin tracks, per skill loaded through the `Skill` tool in the main session, the last request that used it and the files it read under `/skills/<name>/` (Read, Grep, Glob, Edit, Write, or a path in a Bash command; at most 8, newest first; `SKILL.md` is use, not a ref). Paths are normalized first (`..`, `.`, `~`, relative paths; one that climbs out is ignored) and count only under a dir that holds a `SKILL.md`; when two loaded skills share a short name, the plugin segment in the path picks the owner, else the latest loaded. At compaction a skill is *hot* when it is in `keep_skills`, was used within the last `hotWindow` main requests, or its learned miss rate is at least 0.3 over 3 or more compactions; it is *done* when it is in `drop_skills` and not in `keep_skills`. The compact instructions then ask the summarizer to record, per hot skill, the step reached and what remains (a never-trimmed line). The resume message gets a "Skill working set" section after the language line and the next step: each hot skill as "still in use" with its refs, a ref of at most `refInlineK` thousand tokens inlined while the total stays within `skillBudgetK`, the rest listed by path to re-read when needed (an unreadable ref is listed too). A ref is sized with `$.fs.stat` before any read, so a larger file is never read; reading stops once the budget is spent, and a ref whose real path leaves the skill dir is listed, not read. The instruction line names at most 8 hot skills and counts the rest; each done skill gets one line saying it is finished and its re-injected instructions no longer apply. With no hot or done skill the section is omitted. Learning: a main-session Read of a listed ref within 30 requests after a compaction counts as a miss (`skill-ref-miss`) and raises the skill's `refMisses` in `profile.json`; a Read of an inlined ref only logs `skill-ref-reread`. Subagent calls are ignored throughout.

After compaction the same standing orders and pending items arrive again, verbatim, in the continuation prompt, so they do not depend on how the summarizer paraphrased them. Claude can also re-read the full handoff file, and the continuation tells it to grep the session transcript when it needs an exact detail from before compaction.

## Cost model

A compaction costs tokens and time: it generates a summary and re-caches what remains. It pays off when enough calls follow at the smaller size.

Assumptions: relative to the input price, cache read is 0.1x, 1-hour cache write 2x and output 5x. One compaction costs about `F + 0.1 x C` input-token equivalents, where `F` is `compactCostK` (default 170k, measured: the first request after a compaction writes about 77k to cache at 2x instead of reading it at 0.1x, plus a summary of about 5k output tokens at 5x) and `0.1 x C` is the cache read of the context being compacted. Not compacting costs `0.1 x (C - P)` more on every later call, where `C` is the current context and `P` is the post-compact size. Compacting at `C` pays back within `N` calls when `N x 0.1 x (C - P) >= F + 0.1 x C`, which gives `C(N) = (10 x F + N x P) / (N - 1)`.

| P (post-compact size) | C(15) | C(20) | C(40) | C(60) |
| --- | --- | --- | --- | --- |
| 65k | 191k | 158k | 110k | 95k |
| 89k | 217k | 183k | 135k | 119k |
| 120k | 250k | 216k | 167k | 151k |

**Cold tier.** When the next request is certain to be cache-cold (the 1-hour TTL has passed), not compacting means rewriting the whole context once at 2x cache write, the price of 20 cache reads. The break-even is then `C(floorCalls + 20)`: with P = 103k and F = 170k the floor `C(40)` is 149k and the cold tier `C(60)` is 134k. Only `compact_now` calls with `cold_next: true`, the idle check and the idle-compaction gate below use it.

Where P comes from: the first main step after each compaction is a real measurement of the post-compact size, stored in `~/.claude/self-compact/profile.json` as an exponentially weighted average (alpha 0.3) per project and globally. A sample more than 50% away from the average is an outlier and moves it less (alpha 0.1); three outliers in a row in the same direction reset the average to their mean. An estimate is trusted from 3 samples. Until then P falls back in order to this session's sample, the project's estimate, the global estimate, then the session baseline plus 25k (the baseline is 65k when unknown, so P = 90k). `afterPct` in `log.jsonl` is the size the compaction reported, which is the summary; `pSample` is the measured size of the first real request after it.

A heavy harness (large MCP or skill definitions) has a large P and compaction pays little. When `C(workCalls)` reaches `urgentK`, the plugin tells Claude once per session that the harness is heavy and suggests trimming MCP servers or skills. A compaction takes 30-55 seconds. These numbers are estimates; `log.jsonl` records the sizes so you can check them on your own sessions.

## Configuration

Set the options through the plugin settings (`userConfig` in `plugin.json`), for example with `claude plugin configure self-compact`.

| Option | Default | Meaning |
| --- | --- | --- |
| `language` | en | `en` or `zh`: language of the tool description, denials, toasts, nudges and continuation prompt; any other value falls back to `en` |
| `floorPct` | 0 | extra floor as a percent of the auto-compact limit; the floor is the larger of this and the `floorCalls` size |
| `floorCalls` | 40 | floor = the context where compacting pays back within this many later calls (see [cost model](#cost-model)); at least 2 |
| `nodeCalls` | 20 | node tier: any clean node is allowed from the size that pays back within this many calls |
| `workCalls` | 15 | work tier: the turn-end self-check treats a work block as a node from this payback size |
| `urgentK` | 350 | urgent tier in thousand tokens, capped at 80% of the auto-compact limit (`autoCompactWindow`, else the model window); every other tier is clamped to it (minimum 50), then raised to at least P + 25k |
| `compactCostK` | 170 | fixed cost of one compaction in thousand tokens (summary plus re-caching); minimum 1 |
| `nudgeStepPct` | 5 | gap between nudges |
| `hotWindow` | 20 | a skill used within this many main requests is hot at compaction (minimum 1) |
| `refInlineK` | 2 | a skill reference of at most this many thousand tokens (4 characters per token) is inlined into the resume message; 0 lists every ref by path |
| `skillBudgetK` | 6 | total thousand tokens of inlined skill references per compaction; 0 inlines nothing |
| `releaseStopHooks` | false | true: a queued compaction ends a turn that another Stop hook (such as /goal) holds open. Only works on personal (non-managed) setups; the built-in guard skips user mods' Stop hooks elsewhere (see FAQ) |
| `autoNodes` | true | Autonomous triggers: a one-line flag after node-like tool calls (push, merge, PR, tests green, message sent, spec/plan written, todos done), a turn-end self-check, and a hint on every human prompt once the gate is open. false turns all three off |
| `turnEndCheck` | true | The turn-end self-check only (needs `autoNodes`): after a node, a turn that did real work, or a long uncompacted stretch, one extra turn asks Claude whether to compact |
| `exitCompact` | true | Compact on `/exit`: past the break-even line, Claude writes a handoff and compacts, then the session exits, so a later resume starts small. Closing the window or Ctrl+C exits as usual |
| `idleColdGate` | true | Skip the engine's idle compaction (trigger `auto`, about 54 minutes after the last answer) while the context is below the cold tier, where compacting costs more than it saves. Other triggers and subagents are never skipped. Superseded while `idleCompact` is on |
| `idleCompact` | true | Idle check: after `idleCompactAfterMin` minutes without a turn, with the context at or above the cold tier, ask Claude whether to compact before the 1-hour cache expires. Replaces the engine's idle compaction: its main-session `auto` compactions below the urgent tier are skipped |
| `idleCompactAfterMin` | 50 | Idle minutes before the idle check. Keep it under 60, with room for one model turn and the compaction. Minimum 1 |
| `enabled` | true | false: the tool stays registered, every call is denied, no nudges |

The older `minSavingK`, `nudgeStartPct` and `urgentPct` are still accepted but ignored; the plugin writes one log line at session start when it sees them. Remove them from your settings.

`DISABLE_COMPACT=1` in the environment also denies every call. Handoff content (your standing orders, decisions) stays in whatever language you used; `language` only changes the plugin's own text.

## Data and privacy

Everything lives under `~/.claude/self-compact/`, never inside a repository:

- `<session-id>/handoff-<n>.md`: the rendered handoff plus your original request and last 5 real messages.
- `<session-id>/intent.md`: your first message in the session, capped at 1,500 characters.
- `profile.json`: the learned post-compact size P and, per skill, `skills: { <name>: { compactions, refMisses } }`; P is kept per project (keyed by the absolute cwd path) and globally, each with a sample count; and `exits: { n, resumed, recent }`, the exit compactions counted, how many of their sessions came back, and the latest 50 ids still waiting for a resume (a `--resume` of the same session id counts it); and `models: { <model id>: { window, limit } }`, the last window and compaction limit seen per model, which sizes the first tool description of a session.
- `log.jsonl` (rotated to `log.1.jsonl` at about 2 MB; an unreadable log is left untouched, never overwritten): one JSON line per request with `ts`, `session`, `node`, `pct` (usage at request), `result` (`queued`, `denied:<why>`, `gate:confirmed`, `done`, `preempted`, `aborted`, `stale`, `failed`, `error`, `p-sample`, `deprecated`, `tool-describe` (only when P changes), `external` (a compaction the plugin did not start; carries `trigger` and `injected`, plus `skipped` and `pct` when the idle gate skipped it), `idle-check` (carries `pct` and `idleMin`), `self-check:compacted`, `self-check:declined`, `lang-drift`, `skill-ref-miss`, `skill-ref-reread`), an optional `reason`, `langSource` (where the chat language came from: `tool`, `inherited`, `detected` or `none`; on `queued` and `done`), `expected`, `got` and `nth` (on `lang-drift`: the chat language class, the class of one of the first 3 assistant replies, and which one), `beforePct`, `afterPct`, `durationMs`, `pSample` (measured post-compact size) and `p` (the P in use). `done` and `preempted` rows may carry `skills` (`{ hot, done, inlinedK, listed }`: the hot and done skill names, thousand tokens inlined, number of refs listed by path); `skill-ref-miss` and `skill-ref-reread` carry `skill` and `path`.

Nothing leaves your machine. The plugin makes no network calls and has no dependencies. The compaction itself is Claude Code's own `$.session.compact`, so the summary is produced by the same model and account as the rest of your session. Handoff files contain your own words from the conversation; delete the folder whenever you like.

## Limitations

- Built for 1M-token windows. The post-compact ratio rule puts the floor at about 77% of a 200k window, so on small windows the tool is effectively closed and auto-compact does the work.
- With a large post-compact size on a small window, tiers can exceed 80% of the window (every tier stays at least P + 25k so a compaction always frees something); the engine's auto-compaction may then fire first.
- Main session only. Subagents are denied; keep them short and split them when they grow.
- Available in interactive sessions and Orca structured chats. Ordinary `claude -p` and scheduled one-shots are denied and get no nudges. Orca chats use the same context thresholds and skip the interactive confirmation dialog below the floor.
- No typing detection. Mods cannot see your draft or keystrokes, so the plugin runs only when no turn is active, waits 1.5 s after the turn ends, and the continuation prompt waits for idle. A compaction can still land while you are about to type.
- `/goal`-style Stop hooks can hold a queued compaction until the next natural turn end unless `releaseStopHooks` is on (personal setups only).
- Compaction uses the native summarizer and takes 30-55 seconds.

## How it compares

| | self-compact | Native auto-compact | `/compact` by hand | [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) | [planning-with-files](https://github.com/OthmanAdi/planning-with-files) | Handoff skills |
| --- | --- | --- | --- | --- | --- | --- |
| Who picks the moment | Claude, at a node, above a floor | Claude Code, near the window limit | You | Whatever triggers compaction | n/a (re-injects after compaction) | You or Claude, by convention |
| Who writes the instructions | Claude, structured handoff | None (default prompt) | You | None; replaces the summary | n/a | Claude, free-form file |
| Continues by itself | Yes, continuation prompt | Native behavior | No | Native behavior | Re-reads plan files | Usually a manual new session |
| Needs an API key or network | No | No | No | Yes, an external scoring model | No | No |
| Enforced size gate | Yes | n/a | No | n/a | n/a | No |

How the others work, briefly. Native auto-compact summarizes when the window nears its limit. `/compact` runs the summarizer once with the instructions you give it. fast-jev-compaction replaces the compaction summary with the original messages minus tool calls and results that an external model scores as no longer needed. planning-with-files keeps plans and progress in files and re-injects them so context loss after compaction or `/clear` hurts less. Handoff skills write a summary file you can start a fresh session from. These approaches mostly address different parts of the problem and can be combined: for example, self-compact chooses when, and a plan file keeps long-lived state.

## FAQ and troubleshooting

**Claude says it has no compaction tool.** Restart Claude Code or run `/reload-plugins`, then run `/plugin` and check that `self-compact` is enabled. Check `claude --version` is 2.1.287 or later. Ask "what tools do you have for compaction?" and look for `mcp__self-compact__compact_now`.

**Every call is denied.** Read the denial text, which names the reason. Common ones: context below the threshold (the message shows your percentage and the threshold; on a 200k window the threshold is about 77%), a subagent or non-interactive session, the plugin disabled (`enabled` is false or `DISABLE_COMPACT=1`), or the last tool call was `AskUserQuestion`.

**Claude called it and nothing compacted.** Look at the last lines of `~/.claude/self-compact/log.jsonl` (see below) and read the `result` field. `preempted` means auto-compact ran first, `aborted` means you pressed Esc, `stale` means Claude made more than 3 further tool calls after queueing, `failed` means the compaction was skipped or errored through all retries.

**It compacted at a bad moment.** Raise `floorPct`, or open an issue with the `log.jsonl` line and what Claude was doing; the node and anti-node lists are tuned from reports like that.

**How do I read `log.jsonl`?** One JSON object per line. For example:

```bash
tail -n 5 ~/.claude/self-compact/log.jsonl
jq -c 'select(.result == "done")' ~/.claude/self-compact/log.jsonl
```

Compare `beforePct` and `afterPct` with the [cost model](#cost-model) to see whether your floor is right.

**Every turn ends with "self-compact: its classic.Stop hook was skipped".** Where Claude Code's built-in guard `sec-default@builtin` (shown as `cc-plugin-sec-default`) loads, hooks a user's mod registers on `classic.<Event>` never run, and Claude Code warns at each turn end. The guard loads on any Team/Enterprise `/login` session and on machines with managed settings, and users cannot turn it off ([admin docs](https://code.claude.com/docs/en/plugins/mods/admin.md)). `releaseStopHooks` is off by default for this reason; the option only helps on personal (non-managed) setups, and leaving it off removes the warning.

**I want it off.** Set `enabled` to false, or export `DISABLE_COMPACT=1`. Auto-compact and `/compact` are unaffected.

## Uninstall

```bash
claude plugin uninstall self-compact@claude-code-self-compact
claude plugin marketplace remove claude-code-self-compact
```

The plugin changes no settings files. To delete its data, remove `~/.claude/self-compact/`.

## Development

The plugin lives in `plugins/self-compact/` (`hooks/register.ts`, `tests/self-compact.test.ts`). With the `claude` CLI installed:

```bash
claude plugin validate .
claude plugin validate plugins/self-compact
claude plugin test plugins/self-compact
```

CI runs the same commands on Ubuntu and macOS. See [CONTRIBUTING.md](./CONTRIBUTING.md) and [AGENTS.md](./AGENTS.md). Design notes: [docs/en/DESIGN.md](./docs/en/DESIGN.md). Changes: [docs/en/CHANGELOG.md](./docs/en/CHANGELOG.md).

## License

Dual-licensed under [MIT](./LICENSE-MIT) or [Apache-2.0](./LICENSE-APACHE), at your option.
