# Design

## Problem

Long Claude Code sessions compact whether you plan for it or not. Auto-compact fires at an arbitrary moment, often in the middle of a unit of work, and the summarizer has to guess which parts of the conversation matter. A manual `/compact` is better because a person picks the moment and writes the instructions, but it needs the person.

The design question is whether Claude can do the person's part: notice a good moment, write the instructions, and carry on afterwards. self-compact answers with a tool, a gate and a continuation prompt. It is a response to the feature requests [anthropics/claude-code#19877](https://github.com/anthropics/claude-code/issues/19877) and [#96713](https://github.com/anthropics/claude-code/issues/96713).

The node and anti-node lists below come from 214 manual compactions in one maintainer's own history (1M window, median 318k tokens before compaction). About a third of them happened at 32-72% of the window in the middle of a task, forced by context that had grown too big to ignore, with the task nowhere near a boundary. Claude is meant to catch that case earlier and at a cleaner point.

## Goals and non-goals

Goals:

1. Claude requests a compaction through a tool and writes the instructions itself.
2. The plugin reports real context usage, enforces a floor and nudges Claude to look for a node.
3. The compaction runs after the current turn, and Claude gets its next step back without the user pushing.
4. Standing orders, decisions with reasons, pending delegations and the user's recent wording survive.
5. Every request is logged so the thresholds can be tuned.

Non-goals:

- Replacing the summarizer or rewriting history. The plugin uses native compaction with instructions Claude wrote.
- Subagents. They stay short and are split when they grow; only the main session may compact.
- Other agent CLIs, external triggers, or cross-session compaction.

Failure modes that count as the plugin being wrong: more total tokens spent (compacting too early or too often), lower task quality (compacting at an anti-node, or a handoff that drops a rule), interrupting the user, and a session that stalls after compaction.

## Flow

```text
Claude judges it is at a node
  -> mcp__self-compact__compact_now(handoff)
       gate fails: return a denial with the current percentage and the floor
       gate passes: write handoff-<n>.md, queue the request, return "scheduled"
main turn completes (not aborted)
  -> 1.5 s debounce, re-read usage, still above the floor
  -> $.session.compact({ instructions })
       skipped or error: retry every 2 s, 5 times, once more at the next main turn end, then give up
       done: log, toast, $.prompt.submit(continuation)
```

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Queued: compact_now passes the gate
    Idle --> Idle: compact_now denied (logged)
    Queued --> Idle: Esc, stale handoff, or auto-compact ran first
    Queued --> Waiting: main turn completes
    Waiting --> Compacting: 1.5 s debounce, usage still above floor
    Compacting --> Waiting: skip or error, retry (max 5, then next turn end)
    Compacting --> Idle: done, continuation prompt submitted
    Waiting --> Idle: gave up, toast and note to Claude
```

One request is kept per session. A new `compact_now` replaces the queued one.

All per-conversation state (queue, baseline, counters, pending notes) is reset at `session.start` and again at `session.end`, because `/clear`, `/resume` and `/branch` fire no `session.start`.

## Gate

The plugin refuses the call when `tokens < floor`. Every tier is derived from P, the learned post-compact size, and the payback formula in the cost model below:

- floor = `max(C(floorCalls), floorPct x window)`, with `floorCalls` 40 and `floorPct` 0 by default
- cold = `C(floorCalls + 20)`, the floor for a next request that is certain to be cache-cold (see Cost model)
- node = `C(nodeCalls)`, `nodeCalls` 20
- work = `C(workCalls)`, `workCalls` 15
- urgent = `min(urgentK x 1k, 0.8 x limit)`, `urgentK` 350; limit is the engine's auto-compact point (`autoCompactWindow`, else the window). Every percent shown is of limit, as in /context and the status line; floorPct is of limit too

Floor, node and work are each capped at urgent, so on a small window the tiers collapse toward the urgent size and the tool still opens. After capping, every tier is raised to at least `P + 25k` (`MIN_GAIN_K`), so a compaction always frees 25k or more and the context cannot re-trip a tier right after it. Below the floor the call is denied, unless it carries `user_requested: true` (the user asked for the compaction): then `$.ui.ask` shows the user a two-option dialog, and only "Compact now" passes (logged `gate:confirmed`; any other answer is `denied:declined` with the answer logged; a rejected ask (dismissed, no one to ask, a hook in the way) is `denied:ask-failed` with its error, and the model is told to suggest `/compact`); from floor to node only a major phase handoff passes; from node any clean node passes; from urgent the nudge says to compact at the next safe step. A call with `cold_next: true` (the next request comes after more than an hour) is gated at `cold` instead of `floor`: it passes from the cold tier up with no dialog, so an unattended session never blocks, and below it the call is denied with a reason that names the cold tier (`user_requested` does not turn that denial into a dialog). Logged as `cold: true` on the `queued` and `denied:*` rows.

`tokens` comes from the engine's reading of the session's context (`$.session.usage()`), which is the usage on the newest assistant message. The Anthropic API sends the input counts in the stream's opening `message_start` event. Some Anthropic-compatible gateways send zeros there and the real counts only in the closing `message_delta`; OpenCode Go serving DeepSeek does this. The engine writes the corrected usage back when `message_delta` arrives, so the transcript and later turns are right, but a tool call made while the response is still streaming reads the zero snapshot and the engine reports no tokens. The gate then falls back to the total of the last main-loop request's usage, which the plugin reads on every `turn.step` anyway. That total trails the live context by one request (its output and tool results), so the fallback errs toward denying. A step reporting all-zero usage leaves the fallback unchanged. Any main-session compaction (the plugin's, auto-compact or `/compact`) replaces it with the compaction's reported size, or clears it when there is none, and session boundaries clear it, so a stale pre-compaction size never passes the gate.

### Cost model

Relative to the input price: cache read 0.1x, 1-hour cache write 2x, output 5x. One compaction costs about `F + 0.1 x C` input-token equivalents, where `F` is `compactCostK` (default 170k, measured: the first request after a compaction writes about 77k to cache at 2x instead of reading it at 0.1x, plus a summary of about 5k output tokens at 5x) and `0.1 x C` is the cache read of the context being compacted. Not compacting costs `0.1 x (C - P)` more on every later call, with `C` the current context and `P` the post-compact size. Compacting pays back within `N` calls when `N x 0.1 x (C - P) >= F + 0.1 x C`:

`C(N) = (10 x F + N x P) / (N - 1)`

| P | C(15) | C(20) | C(40) | C(60) |
| --- | --- | --- | --- | --- |
| 65k | 191k | 158k | 110k | 95k |
| 89k | 217k | 183k | 135k | 119k |
| 120k | 250k | 216k | 167k | 151k |

**Cold tier.** When the next request is certain to be cache-cold (the 1-hour TTL has passed: end of the work day, or an exit followed by a late resume), not compacting means rewriting the whole context once at the 2x cache-write price, which equals `2 / 0.1 = 20` cache reads. The break-even is then `C(floorCalls + 20)`: with P = 103k and F = 170k, the floor `C(40)` is 149k and the cold tier `C(60)` is 134k. `compact_now` takes it on `cold_next: true` (see Gate), and the idle check and the idle-compaction gate use it (see Compactions the plugin did not start).

**Learning P.** The first main step after each compaction measures the real post-compact size (`pSample` in `log.jsonl`; `afterPct` is the summary size the compaction reported, not the size of the next request). `profile.json` under `~/.claude/self-compact/` keeps an exponentially weighted average (alpha 0.3) per project and globally. A sample more than 50% off the average is an outlier and moves it with alpha 0.1; three consecutive outliers in the same direction reset the average to their mean (n = 3). An estimate is trusted at n >= 3. Fallback order: this session's sample, the project estimate, the global estimate, then session baseline + 25k (baseline 65k when unknown, so 90k). The tool is registered once; a `tool.describe` hook renders its description with the tiers in tokens for the current P, and each learned sample invalidates the cached description. The engine sends the new text at the next compaction, so the description lags a learned P by one compaction and the prompt cache is kept (no `breakPromptCache`). The window the tiers and every percent are measured against is the compaction window, as in `/context` (per-model `autoCompactWindow`, for example 400k on a 1M model). It is known from the first render: `session.start` reads usage once, raced against 300 ms and with errors swallowed, before registering the tool (the describe hook itself never reads usage). When that read is not in time, the last `{ window, limit }` seen for the model id (`models` in `profile.json`, refreshed whenever a step reads a different pair) stands in, and only a model never seen falls back to a 1M reference window. A step that later reads a different window or limit (a `/model` switch, a settings change) invalidates the description once, like a learned P.

**Heavy harness.** When `C(workCalls)` is at least `urgentK` before clamping, a large harness (MCP, skills) makes compaction pay little. The plugin tells Claude once per session and suggests trimming MCP servers or skills.

A compaction takes 30-55 seconds on the measured setup. The model is an estimate; `log.jsonl` records the sizes so you can check it against your own sessions.

## Tiers

| Context | Behavior |
| --- | --- |
| below the floor `C(floorCalls)` | denied by the plugin; a user-requested call asks the user to confirm |
| cold tier `C(floorCalls + 20)` to the floor | passes only with `cold_next: true`, with no dialog |
| floor to node `C(nodeCalls)` | big phase handoffs only, with a clearly long next phase |
| node and up | any clean node |
| node and up, then every `nudgeStepPct` | nudges |
| urgent and up | nudge wording escalates: compact at the next safe step |

The tiers are in the tool description, so Claude sees them on every turn. Only the floor is enforced mechanically. Nudges start at `max(node, floor)`, so a nudge never appears below the floor.

## Nodes and anti-nodes

Good nodes, by frequency in the 214-compaction history:

1. A block of work ends: last tool was a commit-and-push check, merge confirmation, tests passing, sent message or ticket update; there is a completion summary; no agents are running. A main turn with two or more tool calls counts even without one of those tool signals, because that is the shape of most blocks in the history.
2. State was just written to disk (handoff file, memory, skill) and pushed.
3. Topic change: the user asks for something unrelated, or picks the work up after a pause.
4. Phase handoff: spec or plan written, next step named, merge request created.
5. A subagent returned, or work was delegated and now waiting, provided the handoff's `pending` lists each running task and how it reports back.
6. Finished work is saved to disk and handed to the user for review or sign-off, with what the user is asked to look at listed in `pending`.
7. The user says to compact, continue or move on.

Anti-nodes, where compacting loses the most:

- A question is waiting for the user's answer and that answer decides the next step.
- An outgoing draft is waiting for the user to say send.
- The user just corrected something or granted a permission that is not yet in the handoff.
- Mid polling, retrying, editing, or a debug loop.
- The API just returned an error.
- Waiting on a manual login or a dialog.
- A background agent's result arrived but has not been read.
- Nothing is left to do: the task is finished and reported.

The last one comes from the plugin's own log: 41 of 67 turn-end self-checks were declined because the worker had already reported and had no work left.

The plugin checks one anti-node mechanically: the last tool call was `AskUserQuestion`. The rest is Claude's judgment, guided by the tool description.

## Handoff

`compact_now` takes `node`, `objective`, `standing_orders` (the user's rules in their own words), `decisions` (with reasons), `artifacts`, `pending` (each running task and how it reports), `done`, `next`, and optional `drop` and `lessons` (what failed and why, so it is not retried). A call missing a required field is denied and the missing field is named.

The plugin renders the handoff as markdown, adds the session's original request and the user's last five real messages (commands, system reminders and task notifications are filtered out), writes `handoff-<n>.md`, and sends it as the compact instructions after a fixed preamble. The preamble tells the summarizer to keep standing orders verbatim, list every pending item and end with `next`. It also names what to copy exactly (file paths with line numbers, signatures and load-bearing code lines, error strings, numbers and IDs, the original request and how the goal changed) and what to drop (logs whose result is already stated, repeated reads, the step-by-step path to a conclusion, dead ends reduced to their lesson).

The original request is the first real user message, capped at 1,500 characters and saved to `<session-id>/intent.md` on the first `compact_now`. Later calls read the saved copy, because after a compaction the transcript the engine returns starts with the summary, and each generation of summary would paraphrase the intent a little further. It is left out when it is still one of the last five messages.

Instructions are capped at 8,000 characters. Trimming order: `done`, then the oldest user messages, then `drop`, `lessons`, the original request, `decisions` and `artifacts` (from the end). `standing_orders`, `pending`, `next`, the language rules and the hot-skill line are never trimmed.

**Compactions the plugin did not start.** In three weeks of logs 112 of 391 main-session compactions were idle or automatic and carried no instructions, so the summarizer had no handoff to follow. For a main-session `session.compact` whose trigger is not `plugin` (auto, manual, `precompute`) and whose `instructions` are empty, the plugin supplies fallback instructions: a generic preamble (not requested at a node; keep user instructions verbatim; list open items, background tasks and unanswered questions; copy paths, commands, errors and IDs exactly; end with "Next step"), the language rules, the hot-skill line, the saved original request, and, when this session queued a handoff before, that handoff's `standing_orders` and `pending` verbatim. The same 8,000-character cap applies (the request goes first, then the tail of `pending`). Text typed after `/compact` is never replaced, and subagent compactions pass through. Every such compaction logs `external` with its `trigger` and whether instructions were `injected`.

**Idle compaction.** The engine's idle compaction fires about 54 minutes after the last answer, just before the 1-hour cache TTL, with trigger `auto`. In Orca structured chats it never fired in a week of transcripts (every `compact_boundary` was manual), so with `idleCompact` on (default) the plugin runs the idle path itself. Each main turn end arms a timer of `idleCompactAfterMin` minutes (default 50: before the TTL, with room for one model turn and the compaction); a new turn, a typed message or a message the plugin submits cancels it. When it expires, nothing is running or queued, the context is at or above the cold tier and no agent the main loop spawned is still running (a list that cannot be read counts as none, so the model decides), the plugin submits one idle-check prompt: the session has been idle for about N minutes, the cache is about to expire, the next request will most likely run cold. Claude applies the usual three criteria with one idle exception: a pending question to the user does not by itself keep the block open, so if the answer needs no large raw text from the context, it compacts and lists the question in `pending`. It calls `compact_now` with `cold_next: true`, or answers `skip: <one-line reason>`. There is at most one idle check per idle period: after a skip nothing more is submitted until a new turn starts. The log records `idle-check` (with `pct` and `idleMin`), then `self-check:compacted` or `self-check:declined` for the following turn. So that only one idle path runs, the plugin also skips a main-session `auto` compaction below the urgent tier (at most 50k under the limit, where the engine's own threshold sits) and logs `external` with `skipped: true` and `pct`; threshold auto-compact, `/compact`, `precompute`, plugin and subagent compactions pass, and a context size that cannot be read does not skip. `idleCompact=false` brings back the engine's own idle compaction.

**Idle compaction below the cold tier.** It stays as the setting for `idleCompact=false`: one function, `engineIdleSkip`, holds both bounds (urgent with `idleCompact`, cold without), so there is a single skip path. The engine's idle compaction fires about 54 minutes after the last answer, just before the 1-hour cache TTL, with trigger `auto`. Below the cold tier it costs more than it saves: the context after compaction is still about P, so the next request pays the rewrite either way. With `idleColdGate` on (default), the plugin skips a main-session `auto` compaction while the context is below the cold tier and logs `external` with `skipped: true` and `pct`. Threshold auto-compact sits far above the cold tier (the cold tier is capped at the urgent tier, at most 80% of the limit), so it is never skipped; `/compact`, `precompute`, plugin and subagent compactions pass too, and a context size that cannot be read does not skip. Set `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` near the cold tier (for example 135000 with P = 103k and F = 170k) so the engine does not even try below it; the plugin gate keeps tracking the learned P.

## Language rules

A user who chats in one language and wants code, commits, PRs, specs and outgoing text in others loses that split at compaction: the summary is written in English and the rule is one bullet among many. `compact_now` therefore takes a `language` field, `{ chat, outputs[] }`, required in the schema and optional in validation (a malformed value counts as absent, a missing one never blocks).

`mergeLanguage(prev, given, detected)` resolves it per sub-field: a non-empty given value wins, then the previous compaction's, and `chat` finally falls back to `detectChatLang` over the last 5 real user messages (CJK characters >= 30% of the non-space text is `zh`, else `en`; empty input is undefined), rendered as the language's name in the configured UI language. `source` records where `chat` came from (`tool`, `inherited`, `detected`, `none`) and is logged as `langSource` on `queued` and `done`. Plugin-submitted prompts (resume message, self-check, nudges) are excluded from detection and from the "recent messages" list; the resume message is recognised even with the language line in front of it. The merged rules live in session state and survive every compaction; `resetConversation` clears them with the other per-conversation state (new session, `/clear`, `/resume`).

Four carriers keep the rules alive: the handoff file (first section, "Language rules"); the compact instructions (a line telling the summarizer to write in the chat language with that section first and each output rule copied verbatim, never trimmed by the 8,000-character cap); the first line of the continuation prompt; and one short rule line in the context of the first 3 real user prompts after a compaction (composer or bridge origin, not commands, not plugin prompts) and of the first 3 text tool results (real drift shows a few minutes in, as English narration over English tool output).

Drift check: after a compaction each of the first 3 non-empty main assistant answers (`turn.complete.answer`, the final visible text of the turn) is classified with the same CJK rule, after `stripQuoted` removes fenced code blocks, blockquote lines, inline code spans and URLs (46% of early rows were Chinese prose around a quoted English draft or code). When the class differs from the chat language's (the first of Chinese or English named in the chat rule) one `lang-drift` row with `expected`, `got` and `nth` (which answer, 1 to 3) is logged, once per compaction. A tool-only turn has an empty answer and is skipped until text appears.

## Skill working set

After a compaction the engine re-injects the full body of every invoked skill itself (an `invoked_skills` attachment, no truncation seen). Mods cannot see or change it: a managed login skips user mods' `prompt.attachment` and `skill.prompt` hooks. The plugin therefore does not rewrite that re-injection and uses only `tool.call`. What a compaction loses is a skill's working set: the reference files read under the skill dir and where in the procedure the work stood. Re-reads after a compaction concentrate on those refs.

**Tracking.** Session state per skill name (the name as given to `Skill`; the short name, the part after the last colon, matches paths). A main-session `Skill` call records the name and the current main request index (`state.reqs`, incremented on each main `turn.step`). A main-session Read, Grep, Glob, Edit or Write path, or a path-like token in a Bash command, containing `/skills/<short>/` sets `lastUse`; unless it is the dir's `SKILL.md` or a directory, it moves to the front of `refs` (at most 8, deduplicated). The path is first normalized lexically (`normalizePath`: `.`, `..`, `//`, `~` and relative paths resolved against home and cwd; one that still climbs out is dropped). It counts only when the prefix up to `/skills/<short>/` holds a `SKILL.md`: a `$.fs.stat` probe off the call path (queued so order holds; a failed stat marks the prefix as not a skill). Two loaded skills with one short name: the plugin segment of the name in the path decides, else the latest loaded. Bash tokens lose trailing punctuation and `:<line>[:<col>]` suffixes first. Calls with an `agentId` are ignored. State survives compactions and is cleared by `resetConversation`.

**Tiering** (`tierSkills`). `keep_skills` makes a skill hot. Otherwise `drop_skills` makes it done: the model saying a skill is finished outranks a recent last use. Otherwise it is hot when `nowReq - lastUse <= hotWindow`, or when its prior `refMisses / compactions >= 0.3` with `compactions >= 3`. Everything else gets nothing. `keep_skills` and `drop_skills` are optional string arrays (names or short names); a malformed value counts as absent.

**Carriers.** The compact instructions get one never-trimmed line naming the hot skills and asking the summarizer to record, per skill, the step reached and what remains. The resume message gets the "Skill working set" section after the language line and `next` (`renderSkillSection`): per hot skill `<name>: still in use` and its refs, each inlined through `$.fs` when its size is at most `refInlineK` thousand tokens (4 characters per token) and the running total stays within `skillBudgetK`, otherwise listed by path (a failed read also lists). Sizing uses `$.fs.stat` before any read, so a file over `refInlineK` is never read; refs are read sequentially in recency order and reading stops once the budget is used. A ref is read only when its `realPath` still lies inside the skill dir's own real root and contains `/skills/<short>/`; otherwise it is listed. The instruction line names at most 8 hot skills (`+N more`); per done skill one finished line. No hot or done skill omits the section.

**Learning.** Each compaction (ours or auto/manual) adds one to `compactions` for every loaded skill in `profile.json` (`skills: { <name>: { compactions, refMisses } }`, written like P). Within 30 main requests after it, a main Read of a ref that was not inlined adds one to `refMisses` (once per ref) and logs `skill-ref-miss`; a Read of an inlined ref logs `skill-ref-reread`. `done` and `preempted` rows carry `skills: { hot, done, inlinedK, listed }`.

## Races

| Situation | Behavior |
| --- | --- |
| The user types a new prompt while a request is queued | Compaction still runs after that turn. `next` is dropped and the continuation says only that the context was compacted. |
| Auto-compact ran first | The request is dropped, the continuation is still sent. |
| Esc on the turn, or during the compaction | The request is dropped, no continuation. Esc during the compaction is recognised by its abort, interrupt or cancel error text. |
| More than 3 other tool calls after queueing | The handoff is stale: dropped, and Claude is told to call again with current state. |
| A blocking Stop hook such as `/goal` keeps the turn open | The plugin ends the turn so the queued compaction can run. After one failed forced end it stops forcing until a natural turn end. Releasing is off by default because Claude Code's built-in guard (`cc-plugin-sec-default`) skips user mods' Stop hooks on Team/Enterprise logins and managed machines; `releaseStopHooks` helps only on personal setups. |
| The compact call is skipped or throws | Retry every 2 s up to 5 times, once more at the next main turn end, then give up with a toast and a note delivered to Claude on its next tool result or prompt. |
| Subagent, ordinary `-p`, or scheduled one-shot | Denied, no nudges. |

Orca structured chats are identified by `ORCA_STRUCTURED_SESSION=1` and a nonempty `ORCA_AGENT_SESSION_ID`. They use the same token gate and queue, with interactive confirmation available only in the TUI. The SDK engine runs compaction inside a command turn, so the executor uses `$.command.run({ command: 'compact', args: instructions })`. The matching main-session `session.compact` result supplies the token count and confirms success before `$.prompt.submit` sends the continuation. The hook matches a non-`auto` main-session `session.compact` whose instructions contain the handoff, since the engine may wrap the command's args. If an earlier plugin swallowed the event, a transcript shorter than before the command, or a context at least 25k smaller, confirms success instead. A command that ran to completion with none of these receipts is logged `done` with `unconfirmed: true` and the continuation is still sent once: in 0.13.1 all 42 such runs had in fact compacted, and treating them as failures left the chat waiting with no continuation. After an unconfirmed run the next P sample is learned only if it is at least 25k below the size before the command. A skip the hook reports, such as "Not enough messages to compact.", gives up, and no command that ran is retried, so one request submits `/compact` once. Only a rejected `$.command.run`, where nothing ran, takes the retry path.

`compact_now` does not await the compaction. Calling compact from inside a running turn is refused by the engine, so the handler only checks the gate, writes the file, queues, and returns.

## Why the native summarizer

Two ways to shrink context exist: ask the built-in summarizer to do it with better instructions, or replace the history yourself with a summary written elsewhere. self-compact takes the first.

- The native path keeps everything Claude Code already does around compaction: re-injected files, hooks, session bookkeeping.
- Claude's handoff goes in as instructions, so the summary is written by a model that sees the whole conversation.
- No API key, no second model, no network call.

The cost is time: 30-55 seconds per compaction. If that becomes the limiting factor, replacing the history is the next step to evaluate; it is out of scope for 0.1.

Post-compact context is carried by the continuation prompt (standing orders and pending items verbatim). Its last line points at the session transcript (`~/.claude/projects/*/<session-id>.jsonl`) and tells Claude to grep it for an exact error string, value, path or command instead of guessing or redoing the work. The pointer has to be explicit: billion-context's pilot found models restored compressed content only when told to. The plugin never reads the transcript itself. A `SessionStart` injection with `source: compact` was considered and left out: the continuation already carries both, and a second copy only adds tokens.

## Nudges

Each main-session step reads usage. Once usage passes the nudge start (`max(node, floor)`), and then after every further `nudgeStepPct`, one line with the current percentage is attached to the next text tool result, or to the next prompt's context if no text result comes first. Crossing the urgent size escalates immediately. Nudges run in interactive sessions and Orca structured chats, and stay silent while a request is queued or compacting, inside subagents and when the plugin is disabled. A missed nudge is acceptable: auto-compact is still the backstop above the urgent size.

## Autonomous triggers

A live test showed that the tool description alone never triggers a compaction: Claude finished phase one of a two-phase task and carried on. The user's requirement is that they never mention compaction, so the plugin supplies the trigger and Claude keeps the judgment. All three triggers sit behind `autoNodes`, share the normal gate, and require an interactive main session or Orca structured chat with the plugin enabled and no queued or running compaction.

**Node signals.** `detectNode(tool, input, result)` is a pure function over a finished main-session, non-error tool call. Strong: `git merge`, `git tag`, a write to a `specs/` or `plans/` markdown file or to a file named `HANDOFF*`/`handoff*`, a todo list whose items are all completed. Weak: `git push`, PR/MR create, review, comment, close or merge, `gh issue comment`/`close`, an outbound message through `gog`, `agent-slack`, `slack` or `outlook` (`send`, `reply`, `post`) (the self-check declined 45 of 60 pushes, 42 of 58 PR actions and 33 of 40 sent messages, so they need the node tier), `git commit`, a passing test command (`npm/pnpm/yarn/bun test`, `pytest`, `go test`, `cargo test`, `dotnet test`, `mvn`, `gradle`, `make test`/`check`), a new `.md` file, a background agent launch, a foreground subagent returning.

**Mid-turn flag.** When the gate passes, nothing is pending, and the signal is strong, or weak with the context at or above the node tier, one line rides that tool's text result (the next prompt context otherwise). It names the node, states the context percentage and tells Claude to call `compact_now` before the turn ends if the phase is closed and no answer is awaited. One flag per turn.

**Turn-end self-check.** The fallback that makes the loop automatic. On a main `turn.complete` (not aborted, interactive, gate open, nothing pending) the plugin checks, in order, for a node signal this turn, for a turn that did real work (`WORK_TURN_MIN_CALLS = 2` main-session tool calls) with the context at or above the work tier `C(workCalls)`, or for a context at or above the node tier with no compaction. A strong node signal needs the floor, a weak one the node tier. `AskUserQuestion` always suppresses the check. Below the node tier two more cases do, without spending the check step: an agent the main loop spawned is still `running` or `pending` in `$.agent.list()`, and the turn's final answer ends with a question to the user (the last non-empty paragraph, fenced code removed, contains `?` or `？`). Three weeks of logs showed 187 of 291 checks declined, 39% because agents or CI were still running and 27% because the model had just asked the user a plain-text question. At or above the node tier neither suppresses, since a context that large is worth compacting at the next quiet point. A check is limited to one per trigger per 5 points of growth and never follows another check without tool activity in between. After the usual 1.5 s debounce and idle, the plugin submits one prompt: call `compact_now` if the phase is closed (`next` then states how to handle the user's latest message, or gives a one-line recap, when nothing continues by itself), otherwise answer `skip: <one-line reason>`. The thresholds are a necessary condition only: past them the model compacts only when all three hold: (1) the current block is closed, (2) the next work does not depend on large raw text in the context (a diff being compared line by line, a long file just read), (3) enough work remains to repay a compaction. The urgent nudge keeps only criterion 1 as a veto. The log records `self-check`, then `self-check:compacted` or `self-check:declined` for the following turn; a declined row carries the skip `reason` (text after `skip:`, cut to 200 characters; a bare "skip" has none). `turnEndCheck=false` disables only this trigger.

**Block-start hint.** On any human prompt (composer or bridge) with the gate open and nothing pending, a model-only line suggests calling `compact_now` first when the message opens a new block of work (a different topic, or picking the work up after a pause) and the previous block is closed, with `next` carrying the gist of the new request. Gating this on a topic change alone missed the pause case: the history is full of `/compact` typed right after a block ended and before the next instruction.

Every successful compaction ends with the continuation prompt, whether it was requested at a phase end or in mid-conversation, so work always resumes; the one exception is the compaction before an exit.

**Exit compaction.** `/exit` is the person saying the session will be resumed; closing the window is the opposite, and it ends with SIGHUP (`session.end` reason `other`). `session.end` has a 1.5 s budget for every hook, too short for a compaction, so the plugin acts one step earlier: a `command.run` hook on `exit` (aliases resolved, so `/quit` too) from the composer or bridge, with the session idle, nothing pending and the gate open, answers in the command's place (no exit) and, from a timer, submits an exit check that asks for `compact_now` with a handoff for the resume. The compaction runs as usual; where a continuation would follow, a timer runs `$.command.run({ command: 'exit' })` instead (the call rejects inside a hook the turn waits on), and the plugin's own `/exit` passes through. The check states plainly that a skip still compacts: in a live run the model ranked an earlier "do not compact now" above a plugin message that claimed to speak for the user, and rightly so, so the plugin does not argue. A declined or denied check, or a failed submit, makes the plugin call `$.session.compact` itself, after the 1.5 s debounce, with generic resume instructions (`exitInstructions`, plus the language line) and exit: the `/exit` is the user's own act, like typing `/compact`. A give-up (no next turn to wait for, so the retries end it) and a failed fallback exit too; Esc on the check or the compaction, or a typed message, cancel; a second `/exit` leaves at once. Ctrl+C and Ctrl+D end the session without a command, so they exit untouched. `exitCompact=false` disables it. The exit gate weighs the cold break-even by how often exited sessions come back: threshold `C(max(2, round(r x (floorCalls + 20))))`, r the learned resume rate. `profile.json` keeps `exits: { n, resumed, recent }`: an exit compaction that completes counts the session once (`n`) and pushes its id onto `recent` (latest 50); a `session.start` whose session id is in `recent` (`--resume` keeps the id) adds one to `resumed` and removes the id. r is `resumed / n` from 10 exits on; before that the gate is the floor, so behaviour does not change until data exists. During the exit check, `compact_now` is gated at the same tier.

## Data

`~/.claude/self-compact/<session-id>/handoff-<n>.md`, `~/.claude/self-compact/<session-id>/intent.md`, `~/.claude/self-compact/profile.json` and `~/.claude/self-compact/log.jsonl`. `profile.json` holds the learned post-compact size P per project (keyed by absolute cwd path) and globally. It also holds `exits`, the exit-resume statistics described under Exit compaction, and `skills`, per skill name the compactions it was loaded through and its ref misses. `log.jsonl` rows may carry `pSample` and `p`, and `result` also takes `p-sample`, `deprecated` and `tool-describe`. Mods cannot import `node:fs`, so files go through the engine's `$.fs`. Nothing leaves the machine and the plugin makes no network calls.

Past about 2 MB, `log.jsonl` is moved to `log.1.jsonl` and a new file starts. A log that cannot be read is left untouched rather than overwritten.

`log.jsonl` has one JSON line per request: `ts`, `session`, `node`, `pct` (usage at request), `result` (`queued`, `denied:<why>`, `gate:confirmed`, `done`, `preempted`, `aborted`, `stale`, `failed`, `error`, `p-sample`, `deprecated`, `tool-describe` (only when P changes), `external` (a compaction the plugin did not start; carries `trigger` and `injected`, plus `skipped` and `pct` when the idle gate skipped it), `idle-check` (carries `pct` and `idleMin`), `self-check`, `self-check:compacted`, `self-check:declined`, `lang-drift`, `skill-ref-miss`, `skill-ref-reread`), an optional `reason` (on `self-check:declined`, the model's skip reason, at most 200 characters), optional `pSample` and `p`, `langSource` (`queued`, `done`), `expected` and `got` (`lang-drift`), `beforePct`, `afterPct` and `durationMs`.

## Language

Everything the user or the model reads comes from one table in `register.ts`, keyed by the `language` option: `en` (default) or `zh`; any other value is `en`. That covers the tool description and its field descriptions, denial reasons, the scheduled result, the stale note, nudges, status line, toasts, failure note, the compact-instruction preamble, the handoff section headings and the continuation prompt. User-supplied handoff content is never translated.

## Acknowledgements

The design takes ideas from earlier community work and copies no code: the gate-plus-judgment split, post-turn execution, re-check before compacting and Stop-hook release (self-compact by StevenLi-phoenix); fixed handoff sections, verbatim user wording and nudges on tool results (forward-compaction by rezzminator); asking once per threshold (polite-compaction by dtinth); keep and drop classes for the summary, protecting the opening request, and an explicit recall pointer (billion-context by ranxianglei). The implementation is a clean-room rewrite.
