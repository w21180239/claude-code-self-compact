> [!IMPORTANT]
> **本仓库已停止维护。** 它已并入 [CompactWise](https://github.com/w21180239/compact-wise)，一个插件支持 Claude Code、DeepSeek Harness 和 Pi。迁移步骤见[迁移指南](https://github.com/w21180239/compact-wise/blob/main/docs/zh-cn/MIGRATION.md)。

<div align="center">

<img src="./repo-assets/logo.svg" width="96" alt="self-compact logo">

# self-compact

**一个 Claude Code 插件：在会话安静时静默压缩上下文；长任务中途，由 Claude 用 `compact_now` 自己写交接单再压。**

[快速开始](#快速开始) · [何时压缩](#何时压缩) · [配置](#配置) · [文档](./docs/README.md) · [English](./README.md) | 简体中文

[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg?style=flat)](#许可)
[![CI](https://img.shields.io/github/actions/workflow/status/w21180239/claude-code-self-compact/ci.yml?branch=main&style=flat&label=CI)](https://github.com/w21180239/claude-code-self-compact/actions/workflows/ci.yml)
[![Stars](https://img.shields.io/github/stars/w21180239/claude-code-self-compact.svg?style=flat)](https://github.com/w21180239/claude-code-self-compact/stargazers)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-%E2%89%A5%202.1.287-D97757.svg?style=flat)](#环境要求)

</div>

self-compact 让上下文保持在小尺寸，又不打扰你。会话安静下来而上下文已经很大时，插件在后台问模型现在是不是合适的节点，是就压缩：不发续接，你也不用回答任何问题。长任务中途，它让 Claude 调用 `compact_now`：Claude 写交接单，插件在本轮结束后压缩，然后自动接着干。

## 何时压缩

所有线都从 P 算起。P 是你的会话压缩后的大小，按项目学习得到。

| 线 | 默认 | 行为 |
| --- | --- | --- |
| 下限 | P + 35k（固定） | 低于此线拒绝 `compact_now` |
| quiet | P + 70k | 回合结束后安静 `quietAfterMin` 分钟，由模型判断时机，再静默压缩或继续等 |
| steer | P + 130k | 回合进行中附一行提示，要求 Claude 在下一个安全步骤调用 `compact_now`；每再涨 5% 提一次 |
| 引擎 auto-compact | `autoCompactWindow` | 兜底，带插件补的指令 |

quiet 和 steer 以 auto-compact 上限的 80% 封顶，任何线都不低于 P + 25k。1M 窗口、P = 90k 时：下限 125k，quiet 160k，steer 220k。

**静默压缩。** 只有一个计时器，回合结束且达到 quiet 线时启动；新的输入、新回合或另一次压缩都会取消它。到点后，模型在一个你看不到的对话分支里判断时机：下一步只靠摘要会不会做得差？调试循环进行中、改动做到一半、数值只存在于上下文里，就继续等，上下文再涨 10k 才重新问。没有得到判断就不压。后台任务在跑、有没答的问题、有没发的草稿都不是等待的理由：summarizer 会被要求逐字照抄这些内容，同时拿到模型写的保留要点、Claude 的最近一条回答、你最近 5 条消息、最初的需求、上一份交接单的常驻指令和待处理事项，以及语言约定。你的下一条输入会附一行 transcript 位置，方便查原文。失败时每个安静期最多重试一次，只记日志。

**`compact_now`。** 用于长任务中途。调用先排队，插件在本轮结束后压缩并发续接消息。低于下限时拒绝；如果是你要求压缩的，会弹框让你确认。Esc、交接单过期（之后又调用超过 3 次工具）或另一次压缩抢先，都会丢弃请求。

<p align="center"><img src="./repo-assets/flow.svg" alt="流程：Claude 调用 compact_now 请求入队；本轮结束；原生压缩以交接单为指令执行；续接消息让工作继续" width="100%"></p>

**Claude Code 发起的压缩。** 任何大小都放行。插件只补上与静默压缩相同的指令，不带文字的 `/compact` 也一样。你在 `/compact` 后输入的文字原样保留。

### 空闲压缩

空闲压缩交给 Claude Code 自带的 `idleCompaction`：约一小时没有活动后，上下文超过 `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`（最小 100000）就压缩。它在终端、VS Code 和桌面应用中生效；其他环境（如 Orca 结构化聊天）由 quiet 线负责压缩。

## 交接单保留什么

`compact_now` 接收 `node`、`objective`、`standing_orders`（你的规则，原话）、`decisions`、`artifacts`、`pending`、`done`、`next`、`language`，以及可选的 `drop` 和 `lessons`。插件加上你最初的需求和最近 5 条消息，写入 `handoff-<n>.md`，并作为压缩指令发出。常驻指令和待处理事项会在续接消息里逐字再出现一次。

`language` 写对话语言和每个输出渠道的规则。这些规则排在每份摘要最前面，跨多次压缩保留，并在压缩后的前 3 条输入和前 3 个文本工具结果里重复。

## 为什么静默

以下为模拟估算：回放 14 天 transcript（1,502 个会话、38,549 次请求），按 Opus 5.6 价格计，cache read 为 input 价格的 0.05 倍。

| 策略（模拟） | 费用 | 200k 以上请求占比 |
| --- | --- | --- |
| 0.15.0 实际运行 | $2,457 | 12% |
| 同样门槛，更积极地询问模型并续接 | 约 $2,560 | 未统计 |
| 0.16.0：安静时直接压缩，不询问、不续接，空闲压缩交给 Claude Code | $2,460 | 约 6% |

费用与 0.15.0 持平，好处是超大请求变少，也不再询问是否压缩。询问更贵的原因来自两点实测。每次续接会立刻把约 77k token 写进缓存（$0.6），空闲会话里这份缓存还没用上就冷了。254 次自检加 140 次节点提醒，模型压缩 103 次、拒绝 193 次，理由几乎都是在等用户、后台任务在跑或剩余工作不多，这些情况静默压缩大多安全。

从 0.17.0 起，每次静默压缩之前先由模型判断时机。上表不含这部分费用：170k 上下文的一次判断从缓存读取（约 $0.03），再写一段简短回答。193 次拒绝里也有判断正确的，例如假设还没验证的调试循环，0.16.0 会照压不误。

若插件保留空闲计时器，Orca 聊天 14 天约可再省 $18，不到 1%，不值得为此维护第二套空闲机制。

## 环境要求

- Claude Code 2.1.287 或更高（plugin mods 从该版本起默认开启），开发于 2.1.322。
- 按 1M token 窗口调校，见[已知限制](#已知限制)。

## 快速开始

在 Claude Code 里：

```text
/plugin marketplace add w21180239/claude-code-self-compact
/plugin install self-compact@claude-code-self-compact
```

或在 shell 里：

```bash
claude plugin marketplace add w21180239/claude-code-self-compact
claude plugin install self-compact@claude-code-self-compact
```

重启 Claude Code 或运行 `/reload-plugins`，然后确认已加载：问 Claude "你有哪些压缩相关的工具？"，应当看到 `mcp__self-compact__compact_now`。

之后无需任何操作。

## 配置

通过插件设置修改，或在 shell 里保存：

```bash
echo '{"quietGainK": "90"}' | claude plugin configure self-compact@claude-code-self-compact --values-stdin
```

不带 `--values-stdin` 时，该命令只显示选项。

| 选项 | 默认 | 含义 |
| --- | --- | --- |
| `language` | en | `en` 或 `zh`：插件显示和告诉 Claude 的一切文字所用语言；其他值按 `en` |
| `enabled` | true | false：拒绝 `compact_now`，插件其余功能全部停用 |
| `quietGainK` | 70 | quiet 线，P 之上的千 token 数（P 为学到的压后大小） |
| `steerGainK` | 130 | steer 线，P 之上的千 token 数 |
| `quietAfterMin` | 3 | 到 quiet 线后，回合结束安静多少分钟静默压缩；最小 1 |
| `silentCompact` | true | false：关闭静默压缩，保留 `compact_now`、steer 提示和补充指令 |
| `releaseStopHooks` | false | true：排队的压缩可以结束被其他 Stop hook（如 `/goal`）拖住的回合；仅在允许用户 mod 挂 Stop hook 的环境有效 |

0.16.0 移除的选项会被忽略；会话启动时如果发现它们，插件记一行 `deprecated` 日志。环境变量 `DISABLE_COMPACT=1` 同样会关闭插件的压缩。

## 数据与隐私

所有数据都在 `~/.claude/self-compact/` 下：

- `<session-id>/handoff-<n>.md` 和 `<session-id>/intent.md`（你的第一条消息，上限 1,500 字符）。
- `profile.json`：P，按项目（以 cwd 路径为键）和全局各一份。
- `log.jsonl`（约 2 MB 时轮转为 `log.1.jsonl`）：每个事件一行 JSON，`result` 取值为 `silent`、`silent:failed`、`queued`、`denied:<原因>`、`gate:confirmed`、`done`、`preempted`、`aborted`、`stale`、`failed`、`error`、`external`、`p-sample`、`deprecated`。`silent` 行带 `trigger`（`quiet`）、`beforePct`、`afterPct`、`tokens` 和 `durationMs`。

数据不会离开你的机器：没有网络请求，没有依赖。摘要由 Claude Code 自带的压缩生成，用的是你会话的模型和账号。

## 已知限制

- 只管主会话，支持交互会话和 Orca 结构化聊天。subagent 和普通 `claude -p` 不受影响。
- mod 看不到按键，静默压缩可能在你打字时开始。你的输入会保留，压完后执行。
- 小窗口下几条线会挤在上限附近，auto-compact 可能先触发。
- 一次压缩需要 30-55 秒。
- `/goal` 一类的 Stop hook 会把排队的 `compact_now` 拖到下一次自然的回合结束，除非打开 `releaseStopHooks`。

## 对比

| | self-compact | 原生 auto-compact | 手动 `/compact` | [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) | [planning-with-files](https://github.com/OthmanAdi/planning-with-files) | 交接类 skill |
| --- | --- | --- | --- | --- | --- | --- |
| 谁选时机 | 安静时由插件，任务中途由 Claude | Claude Code，接近窗口上限时 | 你 | 任何触发压缩的时刻 | 不适用（压缩后重新注入） | 你或 Claude，靠约定 |
| 谁写指令 | 插件；任务中途为 Claude 的结构化交接单 | 无（默认提示词） | 你 | 无；直接替换摘要 | 不适用 | Claude，自由格式文件 |
| 自动续接 | 是，`compact_now` 之后 | 原生行为 | 否 | 原生行为 | 重新读取 plan 文件 | 通常手动开新会话 |
| 需要 API key 或联网 | 否 | 否 | 否 | 是，外部打分模型 | 否 | 否 |
| 强制大小门槛 | 是 | 不适用 | 否 | 不适用 | 不适用 | 否 |

简要说明其他方案的做法。原生 auto-compact 在窗口接近上限时生成摘要。`/compact` 按你给的指令运行一次 summarizer。fast-jev-compaction 把压缩摘要替换成原始消息，仅去掉外部模型判定为不再需要的工具调用和结果。planning-with-files 把计划和进度存在文件里并重新注入，让压缩或 `/clear` 之后的损失更小。交接类 skill 写一份摘要文件，供你用新会话接着做。这些方案解决的是问题的不同部分，可以组合使用：比如 self-compact 决定什么时候压，plan 文件保存长期状态。

## 常见问题与排查

**Claude 说没有压缩工具。** 运行 `/reload-plugins`，在 `/plugin` 里确认 `self-compact` 已启用，并检查 `claude --version` 不低于 2.1.287。

**它压过了吗？** toast 会显示 `A% → B%`，细节在日志里（需要 `jq`）：

```bash
jq -c 'select(.result | test("^(judge|silent)"))' ~/.claude/self-compact/log.jsonl
```

**压得太早或太晚。** 调 `quietGainK` 或 `quietAfterMin`。

**每个回合结束都提示 "self-compact: its classic.Stop hook was skipped"。** 在加载 Claude Code 内置 guard `sec-default@builtin`（显示为 `cc-plugin-sec-default`）的环境中，用户 mod 注册在 `classic.<Event>` 上的 hook 不会运行，Claude Code 每个回合结束都会警告。任何 Team/Enterprise `/login` 会话以及带托管设置的机器都会加载该 guard，用户无法关闭（[管理员文档](https://code.claude.com/docs/en/plugins/mods/admin.md)）。因此 `releaseStopHooks` 默认关闭；该选项只在个人（非托管）环境有效，保持关闭即可消除警告。

**我想关掉它。** 把 `enabled` 设为 false，或 `export DISABLE_COMPACT=1`。auto-compact 和 `/compact` 不受影响。

## 卸载

```bash
claude plugin uninstall self-compact@claude-code-self-compact
claude plugin marketplace remove claude-code-self-compact
```

插件不修改任何设置文件。要删除它的数据，删掉 `~/.claude/self-compact/`。

## 开发

插件位于 `plugins/self-compact/`（`hooks/register.ts`、`tests/self-compact.test.ts`）。装好 `claude` CLI 后：

```bash
claude plugin validate .
claude plugin validate plugins/self-compact
claude plugin test plugins/self-compact
```

CI 在 Ubuntu 和 macOS 上运行同样的命令。见 [CONTRIBUTING.md](./CONTRIBUTING.md) 和 [AGENTS.md](./AGENTS.md)。设计说明：[docs/zh-cn/DESIGN.md](./docs/zh-cn/DESIGN.md)。变更记录：[docs/en/CHANGELOG.md](./docs/en/CHANGELOG.md)。

## 许可

以 [MIT](./LICENSE-MIT) 或 [Apache-2.0](./LICENSE-APACHE) 双许可发布，任选其一。
