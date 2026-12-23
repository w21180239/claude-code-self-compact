> [!IMPORTANT]
> **This repository is no longer maintained.** It is now part of [CompactWise](https://github.com/w21180239/compact-wise), one plugin for Claude Code, DeepSeek Harness and Pi. See the [migration guide](https://github.com/w21180239/compact-wise/blob/main/docs/en/MIGRATION.md).

<div align="center">

<img src="./repo-assets/logo.svg" width="96" alt="self-compact logo">

# self-compact

**A Claude Code plugin that compacts long sessions at quiet moments, silently, and gives Claude a `compact_now` tool with a self-written handoff for the middle of a long task.**

[Quick start](#quick-start) · [When it compacts](#when-it-compacts) · [Configuration](#configuration) · [Docs](./docs/README.md) · English | [简体中文](./README.zh-cn.md)

[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg?style=flat)](#license)
[![CI](https://img.shields.io/github/actions/workflow/status/w21180239/claude-code-self-compact/ci.yml?branch=main&style=flat&label=CI)](https://github.com/w21180239/claude-code-self-compact/actions/workflows/ci.yml)
[![Stars](https://img.shields.io/github/stars/w21180239/claude-code-self-compact.svg?style=flat)](https://github.com/w21180239/claude-code-self-compact/stargazers)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-%E2%89%A5%202.1.287-D97757.svg?style=flat)](#requirements)

</div>

self-compact keeps the context small without interrupting you. When a session goes quiet with a large context, the plugin asks the model, out of sight, whether this is a good point, and compacts if it is: no continuation prompt, nothing for you to answer. In the middle of a long task it asks Claude to call `compact_now`; Claude writes the handoff, the plugin compacts after the turn and work resumes by itself.

## When it compacts

Everything is measured from P, the size your sessions have after a compaction, learned per project.

| Line | Default | What happens |
| --- | --- | --- |
| floor | P + 35k (fixed) | below it `compact_now` is denied |
| quiet | P + 70k | after `quietAfterMin` quiet minutes at a turn end: the model judges the moment, then silent compaction or wait |
| steer | P + 130k | during a turn: one line asks Claude to call `compact_now` at the next safe step; again after each further 5% |
| engine auto-compact | `autoCompactWindow` | backstop, with the plugin's instructions |

Quiet and steer are capped at 80% of the auto-compact limit, and no line is ever below P + 25k. With P = 90k on a 1M window: floor 125k, quiet 160k, steer 220k.

**Silent compaction.** One timer, armed at a turn end at or above the quiet line; a new prompt, a new turn or another compaction cancels it. When it fires, the model judges the moment in a fork of the conversation that you never see: would the next step suffer from a summary? A live debugging loop, a half-applied change or values only held in context mean wait, and it is asked again once the context has grown by 10k. Without a verdict nothing is compacted. Running background jobs, open questions and unsent drafts are no reason to wait: the summarizer is told to copy them verbatim, and it gets the model's notes on what to keep, Claude's last answer, your last 5 messages, your original request, the last handoff's standing orders and pending items, and your language rules. Your next prompt carries one line pointing at the transcript for exact details. A failure is retried once per quiet period and only logged.

**`compact_now`.** For the middle of a long task. The call queues; the plugin compacts after the turn and sends a continuation prompt. Below the floor it is denied, unless you asked for it and confirm in a dialog. Esc, a stale handoff (more than 3 further tool calls) or another compaction drops the request.

<p align="center"><img src="./repo-assets/flow.svg" alt="Flow: Claude calls compact_now and the request is queued; the turn ends; native compaction runs with the handoff as instructions; a continuation prompt resumes work" width="100%"></p>

**Compactions Claude Code starts.** They always run, at any size. The plugin only adds the instructions a silent compaction gets, also for a bare `/compact`. Text you type after `/compact` is kept.

### Idle compaction

Idle compaction is left to Claude Code (`idleCompaction`): after about an hour without activity it compacts a context above `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` (minimum 100000). It runs in the terminal, VS Code and the desktop app. Elsewhere, for example in Orca structured chats, the quiet line is what compacts.

## What the handoff keeps

`compact_now` takes `node`, `objective`, `standing_orders` (your rules, in your words), `decisions`, `artifacts`, `pending`, `done`, `next`, `language`, and optional `drop` and `lessons`. The plugin adds your original request and last 5 messages, writes `handoff-<n>.md` and sends it as the compact instructions. Standing orders and pending items come back verbatim in the continuation prompt.

`language` holds the chat language and one rule per output channel. The rules lead every summary, survive later compactions, and are repeated on the first 3 prompts and 3 text tool results after one.

## Why silent

Simulated estimates: a replay of 14 days of transcripts (1,502 sessions, 38,549 requests) at Opus 5.6 prices, where a cache read costs 0.05x the input price.

| Policy (simulated) | Cost | Requests above 200k |
| --- | --- | --- |
| 0.15.0 as it ran | $2,457 | 12% |
| same thresholds, asking the model and continuing more eagerly | about $2,560 | not reported |
| 0.16.0: compacts at quiet moments, no question, no continuation, idle left to Claude Code | $2,460 | about 6% |

The cost is level with 0.15.0; the gain is fewer very large requests and no questions about compacting. Two measurements explain why asking costs more. Every continuation writes about 77k tokens to cache at once ($0.6), and in an idle session that cache goes cold unused. Across 254 self-checks and 140 node nudges the model compacted 103 times and declined 193 times, nearly always because it was waiting for the user, a background job was running, or little work was left: mostly cases where a silent compaction is safe.

Since 0.17.0 the model judges each quiet moment before anything is compacted. The table does not include that: a judgement at 170k reads the context from cache (about $0.03) and writes a short answer. Of the 193 declines some were right, such as a debugging loop with a live hypothesis; 0.16.0 would have compacted those too.

An idle timer in the plugin would save an estimated $18 more over the 14 days in Orca chats, less than 1%, which does not justify a second idle mechanism.

## Requirements

- Claude Code 2.1.287 or later (plugin mods are on by default from that version). Developed on 2.1.322.
- Tuned on 1M-token windows. See [Limitations](#limitations).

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

Restart Claude Code or run `/reload-plugins`, then check it loaded. Ask Claude "what tools do you have for compaction?" and look for `mcp__self-compact__compact_now`. 

After that there is nothing to run.

## Configuration

Set the options through the plugin settings, or save them from a shell:

```bash
echo '{"quietGainK": "90"}' | claude plugin configure self-compact@claude-code-self-compact --values-stdin
```

Without `--values-stdin` the command only shows the options.

| Option | Default | Meaning |
| --- | --- | --- |
| `language` | en | `en` or `zh`: language of everything the plugin shows or tells Claude; any other value is `en` |
| `enabled` | true | false: `compact_now` is denied and the plugin does nothing else |
| `quietGainK` | 70 | quiet line, in thousand tokens above P (the learned size after a compaction) |
| `steerGainK` | 130 | steer line, in thousand tokens above P |
| `quietAfterMin` | 3 | minutes of quiet after a turn before a silent compaction at the quiet line; minimum 1 |
| `silentCompact` | true | false: no silent compaction; `compact_now`, the steer line and the added instructions stay |
| `releaseStopHooks` | false | true: a queued compaction ends a turn that another Stop hook (such as `/goal`) holds open; works only where user mods may hook Stop |

Options removed in 0.16.0 are ignored; the plugin logs one `deprecated` line at session start when it sees them. `DISABLE_COMPACT=1` in the environment also turns the plugin's compactions off.

## Data and privacy

Everything lives under `~/.claude/self-compact/`:

- `<session-id>/handoff-<n>.md` and `<session-id>/intent.md` (your first message, capped at 1,500 characters).
- `profile.json`: P per project (keyed by the cwd path) and globally.
- `log.jsonl` (rotated to `log.1.jsonl` at about 2 MB): one JSON line per event, with `result` one of `judge:compact`, `judge:wait`, `judge:failed`, `silent`, `silent:failed`, `queued`, `denied:<why>`, `gate:confirmed`, `done`, `preempted`, `aborted`, `stale`, `failed`, `error`, `external`, `p-sample`, `deprecated`. A `silent` row carries `trigger` (`quiet`), `beforePct`, `afterPct`, `tokens` and `durationMs`.

Nothing leaves your machine: no network calls, no dependencies. The judgement and the summary are written by Claude Code itself, with your session's model and account.

## Limitations

- Main session only, in interactive sessions and Orca structured chats. Subagents and ordinary `claude -p` runs are left alone.
- Mods cannot see keystrokes, so a silent compaction can start while you type. Your prompt is kept and runs after it.
- On a small window the lines crowd together near the limit, and auto-compact may fire first.
- A compaction takes 30-55 seconds.
- `/goal`-style Stop hooks can hold a queued `compact_now` until the next natural turn end, unless `releaseStopHooks` is on.

## How it compares

| | self-compact | Native auto-compact | `/compact` by hand | [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) | [planning-with-files](https://github.com/OthmanAdi/planning-with-files) | Handoff skills |
| --- | --- | --- | --- | --- | --- | --- |
| Who picks the moment | Claude, asked at quiet moments and mid-task | Claude Code, near the window limit | You | Whatever triggers compaction | n/a (re-injects after compaction) | You or Claude, by convention |
| Who writes the instructions | The plugin; Claude's structured handoff mid-task | None (default prompt) | You | None; replaces the summary | n/a | Claude, free-form file |
| Continues by itself | Yes, after `compact_now` | Native behavior | No | Native behavior | Re-reads plan files | Usually a manual new session |
| Needs an API key or network | No | No | No | Yes, an external scoring model | No | No |
| Enforced size gate | Yes | n/a | No | n/a | n/a | No |

How the others work, briefly. Native auto-compact summarizes when the window nears its limit. `/compact` runs the summarizer once with the instructions you give it. fast-jev-compaction replaces the compaction summary with the original messages minus tool calls and results that an external model scores as no longer needed. planning-with-files keeps plans and progress in files and re-injects them so context loss after compaction or `/clear` hurts less. Handoff skills write a summary file you can start a fresh session from. These approaches mostly address different parts of the problem and can be combined: for example, self-compact chooses when, and a plan file keeps long-lived state.

## FAQ and troubleshooting

**Claude says it has no compaction tool.** Run `/reload-plugins`, check that `self-compact` is enabled in `/plugin` and that `claude --version` is 2.1.287 or later.

**Did it compact?** A toast shows `A% → B%`, and the log has the rest (needs `jq`):

```bash
jq -c 'select(.result | test("^(judge|silent)"))' ~/.claude/self-compact/log.jsonl
```

**It compacts too early or too late.** Raise or lower `quietGainK` or `quietAfterMin`.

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
