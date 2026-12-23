# self-compact

**Compacts long Claude Code sessions silently at quiet moments, and gives Claude a `compact_now` tool with a self-written handoff for the middle of a long task.** English and Chinese UI.

## Install

```
/plugin marketplace add w21180239/claude-code-self-compact
/plugin install self-compact@claude-code-self-compact
```

Needs Claude Code 2.1.287 or later.

## When it compacts

P is the learned post-compact size.

| Line | Default | What happens |
| --- | --- | --- |
| floor | P + 35k (fixed) | below it `compact_now` is denied |
| quiet | P + 70k | after `quietAfterMin` quiet minutes at a turn end: the model judges the moment, then silent compaction or wait |
| steer | P + 130k | during a turn: one line asks Claude to call `compact_now` at the next safe step; again after each further 5% |
| engine auto-compact | `autoCompactWindow` | backstop, with the plugin's instructions |

Idle compaction is left to Claude Code (`idleCompaction`): after about an hour without activity it compacts a context above `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` (minimum 100000). It runs in the terminal, VS Code and the desktop app. Elsewhere, for example in Orca structured chats, the quiet line is what compacts.

A silent compaction sends no prompt. `compact_now` resumes the work by itself.

## Configuration

| Option | Default | Meaning |
| --- | --- | --- |
| `language` | en | `en` or `zh`: language of everything the plugin shows or tells Claude; any other value is `en` |
| `enabled` | true | false: `compact_now` is denied and the plugin does nothing else |
| `quietGainK` | 70 | quiet line, in thousand tokens above P (the learned size after a compaction) |
| `steerGainK` | 130 | steer line, in thousand tokens above P |
| `quietAfterMin` | 3 | minutes of quiet after a turn before a silent compaction at the quiet line; minimum 1 |
| `silentCompact` | true | false: no silent compaction; `compact_now`, the steer line and the added instructions stay |
| `releaseStopHooks` | false | true: a queued compaction ends a turn that another Stop hook (such as `/goal`) holds open; works only where user mods may hook Stop |

`DISABLE_COMPACT=1` in the environment also turns the plugin's compactions off.

## Data

Everything lives under `~/.claude/self-compact/`. No network calls, no dependencies.

## More

- [README](../../README.md)
- [Design](../../docs/en/DESIGN.md)
- Tests: `claude plugin test plugins/self-compact`
