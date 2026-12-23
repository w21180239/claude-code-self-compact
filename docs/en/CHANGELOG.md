# Changelog

## 0.17.1 - 2026-12-23

- Fixed: the transcript pointer after a compaction follows `CLAUDE_CONFIG_DIR`; it always named `~/.claude`.
- Fixed: the README's `claude plugin configure` command needs the full plugin id and `--values-stdin`.

## 0.17.0 - 2026-12-22

- Changed: the model judges the moment before a silent compaction. After the quiet minutes the plugin asks it in a fork of the conversation (`$.model.fork`), which reads the cached context and leaves no trace in the transcript. The question names the past wrong reasons to wait (a question or draft waiting for the user, a background job, little work left) and the ones that hold (a live debugging loop, a half-applied change, values or text held only in context).
- Added: on `COMPACT` the model's notes on what to keep go into the summary instructions. On `WAIT` nothing is compacted and it is asked again once the context has grown by 10k. Without a verdict nothing is compacted.
- Changed: the steer line tells Claude to finish a step whose details a summary would lose before it calls `compact_now`.
- Added: log rows `judge:compact`, `judge:wait` and `judge:failed`, with the reason.

## 0.16.0 - 2026-12-22

- Changed: the plugin decides when to compact. A session at or above the quiet line (P + 70k) after a turn is compacted after 3 quiet minutes, with no prompt before or after. Open questions, unsent drafts and running background jobs are copied verbatim into the summary. Log rows `silent` and `silent:failed`. In a simulated replay of 14 days this design cost the same as 0.15.0 ($2,460 against $2,457) and took requests above 200k from 12% to about 6%.
- Changed: during a turn, one line from the steer line (P + 130k) on, repeated every 5%, asks Claude to call `compact_now`. `compact_now` is denied below P + 35k.
- Changed: a compaction Claude Code starts is never skipped. It only gets the plugin's instructions, which now also carry the last answer and the last 5 user messages.
- Changed: the tool description is short and static. `compact_now` is no longer denied after `AskUserQuestion`. `enabled=false` turns every plugin behaviour off, added instructions included.
- Added: options `quietGainK`, `steerGainK`, `quietAfterMin`, `silentCompact`.
- Removed: the idle check and the compaction on `/exit`. Idle compaction is left to Claude Code (`idleCompaction`, `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`, minimum 100000), which runs in the terminal, VS Code and the desktop app; elsewhere the quiet line is what compacts.
- Removed: node detection and nudges, the turn-end self-check, the block-start hint, the payback tiers, `cold_next`, the skill working set (`keep_skills`, `drop_skills`), `lang-drift` logging and exit resume-rate learning.
- Removed options, ignored and listed once in the log when still set: `floorPct`, `floorCalls`, `nodeCalls`, `workCalls`, `urgentK`, `compactCostK`, `nudgeStepPct`, `hotWindow`, `refInlineK`, `skillBudgetK`, `autoNodes`, `turnEndCheck`, `idleColdGate`, `idleCompact`, `idleCompactAfterMin`, `exitCompact`.
- Fixed: a `precompute` compaction, which installs nothing, no longer feeds the learned P.
- Fixed: messages in Orca structured chats count as the person's, so the language line and a changed `next` apply there too.

## 0.15.0 - 2026-12-12

- Added: an idle compaction check run by the plugin. In Orca structured chats the engine's idle compaction never fired (7 idle gaps over an hour in one chat, 0 `auto` compactions), so the idle gate of 0.12.0 never had anything to gate. Each main turn end now arms a timer of `idleCompactAfterMin` minutes (default 50, before the 1-hour cache TTL). A new turn, a typed message or a plugin-submitted message cancels it. On expiry, with no turn running, nothing pending or compacting, the context at or above the cold tier and no main-loop agent running, the plugin submits one idle-check prompt (English and Chinese) that asks for `compact_now` with `cold_next: true` or `skip: <reason>`. Idle relaxes criterion 1: a question waiting for the user's reply does not by itself keep the block open when the answer needs no large raw text; the question goes in `pending`. At most one check per idle period; a skip is final until the next real turn. Log row `idle-check` with `pct` and `idleMin`; the answer is logged as `self-check:compacted` or `self-check:declined`.
- Added: options `idleCompact` (default true) and `idleCompactAfterMin` (default 50, minimum 1).
- Changed: with `idleCompact` on, a main-session `auto` compaction below the urgent tier (at most 50k under the limit) is skipped, so the engine and the plugin do not both run an idle compaction; threshold auto-compact still runs. With `idleCompact` off, `idleColdGate` behaves as in 0.12.0 (skip below the cold tier). One function holds both bounds.

## 0.14.0 - 2026-12-11

- Changed: defaults recalibrated on 14 days of transcripts (422 main sessions, 208 `compact_now` calls). `compactCostK` 105 -> 170: the first request after a compaction writes a median 77k to cache at 2x instead of reading it, plus a summary of about 5k output tokens. `floorCalls` 20 -> 40, `nodeCalls` 10 -> 20, `workCalls` 8 -> 15: after a plugin compaction the session ran a median 127 more main calls (p25 70), so payback over more calls is the realistic horizon. At the measured median P = 89k the tiers move from cold 118k / floor 149k / node 216k / work 252k to cold 119k / floor 135k / node 183k / work 217k; urgent stays 350k. Before, 8,694 main calls (23% of all cache reads) ran at 204k or more, and the median compaction was queued at 219k.
- Added: anti-node "nothing left to do" in the tool description. 41 of 67 turn-end self-checks were declined because the worker had already reported.
- Fixed: in Orca structured chats a compaction that ran was reported as "/compact finished without a compaction result" (42 of 43 requests since 0.13.1, every one visible in the transcript), so no continuation was sent and the model was told it failed. The `session.compact` match now accepts wrapped instructions, a context at least 25k smaller is a receipt too, and a command that ran with no receipt resumes once, logged `done` with `unconfirmed: true`. The next P sample after an unconfirmed run is learned only if it is at least 25k below the size before the command.

## 0.13.1 - 2026-12-07

- Fixed: in Orca structured chats one `compact_now` could submit `/compact` several times. When another plugin swallowed the `session.compact` event before this mod saw it, a successful compaction had no result, was treated as a failure and was retried; each retry answered "Not enough messages to compact." and the queued request survived. A command that ran to completion is now final: a shorter transcript counts as success (the continuation is sent once), any other outcome, including a skip such as "Not enough messages to compact.", gives up with no retry. Only a rejected command, where nothing ran, is retried.

## 0.13.0 - 2026-12-05

- Added: `compact_now` in Orca structured chats uses Claude Code's native `/compact` command with the handoff instructions, then submits the continuation after the engine reports successful compaction. The same context thresholds apply, and below-floor calls in chat are denied without a confirmation dialog. Ordinary print and scheduled one-shot sessions remain ineligible.

## 0.12.0 - 2026-12-04

- Added: an idle-compaction gate. The engine's idle compaction fires about 54 minutes after the last answer, just before the 1-hour cache TTL, with trigger `auto`. Below the cold tier the context after compaction is still about P, so it costs more than it saves. A main-session `auto` compaction below the cold tier is now skipped (`{ skip }`), and the `external` log row carries `skipped: true` and `pct`. Threshold auto-compact sits far above the cold tier, so it is never skipped; `manual`, `precompute`, `plugin` and subagent compactions pass, and a context size that cannot be read does not skip.
- Added: option `idleColdGate` (default true) turns the gate off.
- Docs: set `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` near the cold tier (for example 135000 with P = 103k and F = 105k) so the engine does not try below it; the plugin gate keeps tracking the learned P.

## 0.11.1 - 2026-12-04

- Added: a cold tier, `C(floorCalls + 20)`. When the next request is certain to be cache-cold (the 1-hour TTL has passed), not compacting rewrites the whole context once at 2x cache write, the price of 20 cache reads, so the break-even moves from `C(20)` to `C(40)`: with P = 103k and F = 105k, 164k becomes 133k.
- Added: `compact_now` input `cold_next` (boolean). With `true` (the next request comes after more than an hour: end of the work day, stepping away) the gate passes from the cold tier up with no confirmation dialog, so an unattended session never blocks; below it the call is denied with a reason that names the cold tier. The `queued` and `denied:*` log rows carry `cold: true`. The tool description names the cold floor in one clause.
- Added: the `/exit` gate learns how often exited sessions come back. `profile.json` keeps `exits: { n, resumed, recent }`; an exit compaction counts the session once and a `session.start` with a remembered session id counts a resume. From 10 exits on, the exit threshold is `C(max(2, round(r x (floorCalls + 20))))` with r = resumed / n, and `compact_now` during the exit check is gated at the same tier. Before 10 exits the exit threshold is the floor, as in 0.11.0.

## 0.11.0 - 2026-12-04

- Added: fallback instructions for compactions the plugin did not start. A main-session `session.compact` that is not `plugin` and has empty instructions (112 of 391 in three weeks of logs: idle or auto) now carries a generic preamble, the language rules, the hot-skill line, the original request and the last handoff's standing orders and pending, within the 8,000-character cap. Typed `/compact <text>` and subagents are untouched. Log row `external` with `trigger` and `injected`.
- Changed: the turn-end self-check skips, without spending its step, while an agent the main loop spawned is running or pending, or when the final answer ends with a question to the user, below the node tier (187 of 291 checks were declined: 39% for running agents or CI, 27% for a plain-text question).
- Changed: `git push`, PR/MR actions and outgoing messages are weak node signals and need the node tier (the self-check declined 45 of 60 pushes, 42 of 58 PR actions, 33 of 40 sent messages). `git merge`, `git tag`, spec/plan, handoff and todos-done stay strong.
- Changed: `tool-describe` is logged only when P changes (994 of 2677 log lines were repeats).
- Changed: language drift ignores fenced code, blockquotes, inline code and URLs (about 46% of drift rows were quoted English), checks the first 3 post-compaction answers (`nth` in the row, still one row per compaction) and attaches the language line to the first 3 text tool results too.
- Fixed: the first `compact_now` description of a session rendered percents against the 1M reference window, so with `autoCompactWindow` set it disagreed with `/context` (for example 16% where `/context` shows 41%). `session.start` now reads usage once (300 ms race) before registering the tool, `profile.json` keeps the last window and limit per model id (`models`) as the fallback, and a step that reads a different limit invalidates the description.

## 0.10.2 - 2026-12-04

- Fixed: a user-confirmed compaction below the floor never ran. The executor re-checked the gate, found the context still below the floor and logged the request as `preempted` (auto-compact got there first). A confirmed request now counts as preempted only when the context has shrunk by at least 25k since the request.

## 0.10.1 - 2026-12-04

- Fixed: a user-requested compaction below the floor reported "the user chose not to compact" when the confirmation dialog never got an answer. `$.ui.ask` rejects when the dialog is dismissed, when no one can be asked, or when another plugin's `AskUserQuestion` hook gets in the way; that path is now `denied:ask-failed` with the error in the log, and the denial tells Claude to suggest `/compact`. `denied:declined` stays for an actual answer, which the log row now carries.
- Fixed: percents were of the model window (1M) while `/context` and the status line measure against the compaction window (`autoCompactWindow`, e.g. 400k), so 125k showed as 12.5% where the user saw 31%. Every percent, the nudge step and `floorPct` now use the compaction window. Tier sizes in tokens are unchanged.

## 0.10.0 - 2026-11-30

- Added: a user-requested compaction can pass below the floor. `compact_now` takes an optional `user_requested` boolean, set only when the user's latest message asked to compact. Below the floor such a call opens a choice dialog (`$.ui.ask`: "Compact now" / "Keep working") instead of a denial; "Compact now" queues it as usual (log row `gate:confirmed`), anything else, a dismissed dialog included, denies it (`denied:declined`). Calls without the flag are gated as before.

## 0.9.2 - 2026-11-29

- Fixed: `/exit` could still leave uncompacted. With an earlier "do not compact now", the model also declined the 0.9.1 check, reading its "overrides" line as the plugin speaking for the user. The check no longer argues: it says a skip still compacts. On a skip, a denied call or a failed submit, the plugin calls `$.session.compact` itself with generic resume instructions, then exits. Log rows `exit:direct`, `exit:failed`.

## 0.9.1 - 2026-11-29

- Fixed: the exit check lost to an earlier "do not compact now" from the user: Claude declined and the session exited uncompacted. The check now states that `/exit` is the user's latest instruction and overrides it, with material meant for later questions carried in the handoff.

## 0.9.0 - 2026-11-29

- Removed: step-away compaction, the option `stepAwayCompact` and the env var `SELF_COMPACT_STEPAWAY_MS`. Claude Code compacts idle 200k+ sessions before the cache expires on its own (`idleCompaction`), so the timer duplicated it.
- Added: compaction on `/exit`. `/exit` (or `/quit`) past the break-even line holds the exit, asks Claude for `compact_now` with no skip, and exits once the compaction ends, with no continuation, so a later `claude --resume` starts small. Closing the window and Ctrl+C/Ctrl+D exit untouched. A second `/exit` leaves at once; Esc or a typed message cancels; a declined check or a failed compaction still exits. Option `exitCompact` (true). Log rows `exit-check`, `exit:compacting`, `exit:declined`, `exit:aborted`, `exit:cancelled`, `exit:forced`, `exit`.
- Fixed: `compact_now` denied a handoff with an empty `artifacts` array; a block that produced no file or link can now compact. `decisions` and `done` stay required.

## 0.8.0 - 2026-11-28

- Added: step-away compaction. When a main turn ends with the context at or above the node tier, a timer fires the self-check with a step-away text shortly before the prompt cache expires (10 minutes before a 1h cache, 90 seconds before a 5m one), counted from the last main request's start. A typed prompt, a new turn or a session end cancels it; it fires once per idle stretch and never while a compaction is pending, after `AskUserQuestion` or with an unknown cache lifetime. The cache lifetime comes from the step's cache-write usage, else from a subscription with open rate-limit windows (1h). Log rows `step-away`, `step-away:compacted`, `step-away:declined`.
- Added: option `stepAwayCompact` (true; needs `autoNodes`) and the debugging env var `SELF_COMPACT_STEPAWAY_MS`, which replaces the computed delay.

## 0.7.1 - 2026-11-24

- Fixed: with `autoCompactWindow` set below the model window, every percent (queue, denial, nudges, tool description, log) was of the auto-compact limit, so it read about twice the status line (49.7% vs 26% at 500k on 1M). Percent is now of the model window; the limit only caps the urgent tier.

## 0.7.0 - 2026-11-18

- Added: the skill working set. The engine re-injects every invoked skill's body after a compaction and mods cannot reach that step, so the plugin leaves it alone and keeps what a compaction loses: the reference files a skill read under its dir and the step its procedure had reached. Main-session `Skill` loads and Read, Grep, Glob, Edit, Write or Bash paths under `/skills/<name>/` are tracked per skill (refs: at most 8, newest first; `SKILL.md` is use, not a ref); subagent calls are ignored.
- Added: optional `compact_now` fields `keep_skills` and `drop_skills` (string arrays; malformed values are ignored). At compaction a skill is hot when kept, used within `hotWindow` main requests, or its learned miss rate is at least 0.3 over 3 or more compactions; done when dropped and not kept.
- Added: for hot skills a never-trimmed line in the compact instructions (record the step reached and what remains) and a "Skill working set" section in the resume message after the language line and next step: refs of at most `refInlineK` thousand tokens inlined within `skillBudgetK`, the rest listed by path; done skills get a finished line.
- Added: learning. A main Read of a listed ref within 30 main requests after a compaction is a miss (`skill-ref-miss`), a Read of an inlined ref logs `skill-ref-reread`; `profile.json` gains `skills: { <name>: { compactions, refMisses } }`. `done` and `preempted` rows carry `skills: { hot, done, inlinedK, listed }`.
- Added: options `hotWindow` (20), `refInlineK` (2), `skillBudgetK` (6).

## 0.6.0 - 2026-11-18

- Added: `compact_now` takes a required `language` field, `{ chat, outputs[] }`: the conversation language and one verbatim rule per output channel. A missing or malformed value never blocks a compaction. Per field the given value wins, then the rules inherited from the previous compaction, then (for `chat`) the language detected from the last 5 real user messages (CJK >= 30% of non-space characters is Chinese).
- Added: the rules ride four carriers: a first "Language rules" section in the handoff file, a never-trimmed line in the compact instructions telling the summarizer to write in the chat language and copy each rule verbatim, the first line of the continuation prompt, and a short rule line appended to the first 3 real user prompts after a compaction.
- Added: `log.jsonl` rows `queued` and `done` carry `langSource` (`tool`, `inherited`, `detected`, `none`); `lang-drift` (with `expected` and `got`) is logged once when the first assistant reply after a compaction is in the other language.
- Fixed: the self-check prompts and nudges the plugin submits no longer count as user messages in the handoff's recent messages.

## 0.5.0 - 2026-11-18

- Changed: every threshold derives from P, the learned post-compact size. The floor is `max(C(floorCalls), floorPct x window)`; the node, work and urgent tiers follow, with `C(N) = (10 x F + N x P) / (N - 1)` and `F` = `compactCostK`. Each tier is capped at `urgent = min(urgentK x 1k, 0.8 x window)`.
- Added: P learning. The first main step after each compaction is a measured sample, folded into an exponentially weighted average per project and globally in `~/.claude/self-compact/profile.json`, with outlier handling; fallback is the session sample, project, global, then baseline + 25k. `log.jsonl` gains `pSample`.
- Added: one-time per-session heavy-harness hint when compaction pays little (`C(workCalls)` at or above `urgentK`).
- Added: options `floorCalls`, `nodeCalls`, `workCalls`, `urgentK`, `compactCostK`. `floorPct` now defaults to 0.
- Deprecated: `minSavingK`, `nudgeStartPct` and `urgentPct` are accepted, ignored and logged once at session start.
- Added: every tier is at least `P + 25k`, applied after the urgent cap, so a compaction always frees 25k or more and the context cannot re-trip a tier right after it.
- Changed: the `compact_now` description is rendered by a `tool.describe` hook and refreshed at the next compaction (one compaction behind P, prompt cache kept); the tool is registered once.

## 0.4.0 - 2026-11-14

- Added: the compact-instruction preamble names what the summarizer must copy exactly (file paths with line numbers, signatures and load-bearing code lines, error strings, numbers and IDs, the original request and how the goal changed) and what it may drop (logs whose result is stated, repeated reads, the step-by-step path to a conclusion, dead ends reduced to their lesson).
- Added: an optional `lessons` handoff field for what failed and why, rendered as its own section and trimmed after `drop`.
- Added: the session's original request rides every handoff. It is saved to `<session-id>/intent.md` on the first `compact_now` (first real user message, capped at 1,500 characters) and reused afterwards, since after a compaction the transcript starts with the summary. Trimmed after `lessons`, before `decisions`.
- Added: the continuation prompt ends with a pointer to the session transcript (`~/.claude/projects/*/<session-id>.jsonl`) and tells Claude to grep it for exact details instead of guessing or redoing work. The plugin does not read the transcript.
- Why: billion-context's paper reports models only restore compressed content when told to, and LangWatch measured agents re-reading context and drawing more user corrections in the steps after a compaction.

## 0.3.3 - 2026-11-13

- Changed: finished work saved to disk and handed over for review now counts as a closed block, so the agent compacts there and lists the review in `pending`. Anti-nodes narrow to a question whose answer decides the next step and an outgoing draft waiting for send.

## 0.3.2 - 2026-11-13

- Fixed: a main-loop step reporting all-zero usage overwrote the context fallback with 0, so `compact_now` was denied as "0% (0k)" and the nudge state reset. Such a step now leaves the last reading in place.
- Fixed: auto-compact and `/compact` left the pre-compaction step total in the fallback until the next request, so on a provider without an engine reading the gate could pass on a context that had just shrunk. The plugin now hooks `session.compact` and replaces the fallback with the compaction's reported size, or clears it.
- Docs: the gate section names the cause. The engine reads context from the newest assistant message; OpenCode Go serving DeepSeek sends zeros in `message_start` and the real usage only in `message_delta`, so a tool call made mid-stream sees no tokens.

## 0.3.1 - 2026-11-13

- Fixed: `compact_now` was denied with "Context usage is not available yet" for the whole session on providers that answer with zero usage. The engine then reports no context tokens, so the gate had nothing to read. It now falls back to the total of the last main-loop request's usage, which the plugin already reads on every step; the fallback is cleared at session boundaries and after a compaction. Seen with DeepSeek through an Anthropic-compatible endpoint.
- Fixed: on a resumed session, where the first request carries more than 3 messages, the baseline stays unknown and `floorTokens` produced `NaN`, which silenced or misplaced the nudges. It now falls back to 65k there, as the gate already did.
- Fixed: the tests' file mocks keyed raw engine paths, so every assertion on a written file or log line failed on Windows.

## 0.3.0 - 2026-11-13

- Changed: the gate's second rule is now an absolute saving. `minSavingK` (default 40k) replaces `maxPostRatio`: `need = max(floorPct x window, baseline + 20k + minSavingK x 1k)`. With a 65k baseline the floor is 125k, or 12.5% of a 1M window and 62.5% of a 200k one; 0.2.0 demanded 77% there, which shut the tool on small windows.
- Changed: defaults `floorPct` 10 (was 15), `nudgeStartPct` 20 (was 30), `urgentPct` 35 (was 40). The 83 compactions in the author's history have a median of 262k tokens (26% of a 1M window) and a 10th percentile of 149k, so the old nudge line and floor fired later than the user's own habit.
- Added: node signals `git merge`, `gh pr review`/`comment`/`close`, `gh issue comment`/`close`, outbound sends through `gog`, `agent-slack`, `slack` or `outlook` (strong), passing test commands, and a foreground subagent returning (weak).
- Added: a work-block self-check. A main turn with two or more tool calls is treated as a block of work even without a git or PR signal, so the turn-end check no longer depends on the node detector. It fires from `nudgeStartPct - 5` and says "the last turn finished a block of work".
- Changed: a turn ending with a question no longer suppresses the self-check. Completion summaries often end that way, and the history shows compactions at exactly those points; `AskUserQuestion` still suppresses it.
- Changed: the block-start hint replaces the topic-switch hint and fires on every human prompt once the gate is open, wording the new block as either a new topic or picking work up after a pause. The context had to be 5 points above the floor before.
- Why: the user's own compaction history is dominated by manual `/compact` typed right after a block ended, at 15-40% of a 1M window. The 0.2.0 triggers waited for a git/PR node or 30% fill, so most of those moments passed without a call.

## 0.2.0 - 2026-11-12

- Added: node detection (`detectNode`): `git push`, PR/MR create or merge, `git tag`, spec/plan/handoff writes and all-completed todo lists are strong signals; `git commit`, a new `.md` file and a background agent launch are weak ones. A one-line flag rides the tool result when the gate is open.
- Added: turn-end self-check. After a flagged node without a `compact_now` call, or a long uncompacted stretch, the plugin submits one short prompt asking Claude to compact or answer "skip". It skips turns that end with a question, limits itself to one check per node kind per 5 points of growth, and logs `self-check`, `self-check:compacted` and `self-check:declined`.
- Added: topic-switch hint. A human prompt at least 5 points above the floor carries a model-only line suggesting compaction first when the request is unrelated.
- Added: `autoNodes` (all three triggers) and `turnEndCheck` (self-check only) options, both default on.
- Changed: the tool description builds its tiers from `floorPct`, `nudgeStartPct` and `urgentPct`; node nudge, self-check and topic-switch texts state that the size gate already passed and that compaction does not stop the task.
- Why: a live test showed that the tool description alone never triggers compaction; Claude finished a phase and moved on. The plugin now supplies the trigger so the user never has to mention compaction.

## 0.1.2 - 2026-11-12

- Changed: `releaseStopHooks` defaults to off. Where Claude Code's built-in guard (`cc-plugin-sec-default`) loads (Team/Enterprise logins, machines with managed settings), user mods' `classic.Stop` hooks never run and Claude Code warned at every turn end. The option still works on personal setups.

## 0.1.1 - 2026-11-12

- Added: `releaseStopHooks` option (default true). Set false to skip the `classic.Stop` release when another plugin's Stop hook runs first and Claude Code warns that this hook was skipped.
- Verified: first interactive end-to-end run, queue -> compact 9.5% -> 1.7% in 17 s -> continuation -> next phase.

## 0.1.0 - 2026-11-12

First public release.

- `compact_now` tool: Claude requests a compaction at a task milestone with a structured handoff (objective, standing orders, decisions, artifacts, pending work, `next`).
- Size gate enforced by the plugin: a percent floor plus an estimated post-compact size limit, with the 15/20/30/40 tiers described to Claude.
- Compaction runs after the turn ends, with the handoff as the compact instructions, then a continuation prompt resumes work.
- Race handling: new user prompt, auto-compact running first, Esc, stale handoff, blocking Stop hooks, retries.
- Context-size nudges at 30% and every 5% after, escalating at 40%.
- Handoff files and `log.jsonl` under `~/.claude/self-compact/`.
- Settings through `userConfig`; `DISABLE_COMPACT=1` denies every call.
- English and Chinese UI: the `language` option (`en` default, `zh`) selects every string the user or Claude reads: tool description, denials, toasts, nudges, continuation prompt and handoff headings. Any other value falls back to English.
- Review hardening: all conversation state resets at `session.end` (/clear, /resume and /branch fire no `session.start`); the post-compact baseline is read only from a request with at most 3 messages; `log.jsonl` rotates to `log.1.jsonl` at about 2 MB and an unreadable log is never overwritten; Esc during the compaction itself is recognised and drops the request.
- Changed: thresholds are a necessary condition only. Nudges, self-checks and the topic-switch hint now ask the model to compact only when the block is closed, the next work does not need large raw text in context, and enough work remains; a self-check reply is `skip: <reason>` and `self-check:declined` logs the `reason` (200 characters).
