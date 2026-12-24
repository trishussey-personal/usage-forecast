# Usage Forecast

A Claude Code mod that shows three gauges: **context window**, **5-hour limit** and **weekly limit**. Each one is a row of boxes that fills as you use it, a percentage, and a color: green, yellow, red. It also projects where you'll land at the next reset, so you see trouble coming before it arrives.

```text
Context                    65% Watch
■■■■■■■■■■■■■□□□□□□□
130k / 200k                ▁▂▃▅▆
~3 turns until auto-compact

5-hour                        40% OK
■■■■■■■■□□□□□□□□□□□□
resets in 2h 0m · 4:42pm   ▁▁▂▃
On pace for ~67% at reset
~13%/h · ~15 turns left

Weekly                     72% Watch
■■■■■■■■■■■■■■□□□□□□
resets in 4d 0h · Thu 9:00am ▁▂▄
Runs out in 1d 4h, 2d 20h before reset
~24%/day

Weekly tight until Thu 9:00am · try lower effort (high)
```

And a one-line band above the prompt (terminal and desktop):

```text
Context ■■■■■■■□□□ 65%   5-hour ■■■■□□□□□□ 40%   Weekly ■■■■■■■□□□ 72%
```

In a narrow window the band shortens its names and boxes, then drops the boxes, to stay on one row:

```text
Ctx 65%  5h 40%  Wk 72%
```

## How it works

- **Where the numbers come from.** `$.session.usage()` and the `session.measure` event, the same figures the status line uses. Context is input tokens over the model's window. The 5-hour and weekly figures are what the last API reply reported.
- **Shared between sessions.** Each reply here stores the 5-hour and weekly figures it reported, and every open session on this machine picks them up within a minute. So a reply in one session refreshes the limit gauges in all of them. Context is always the session's own.
- **Colors.** The mod uses the theme colors `success`, `warning` and `error`, not fixed hex values. They follow your Claude Code theme, so they work in light and dark mode.
- **Words beside the colors.** Each gauge also says **OK**, **Watch** or **High**, so it reads without color.
- **Pace forecast.** A straight line, at the average speed over the part of the window that's gone. If that line hits 100% before the reset, the pane says when. The gauge also turns yellow, even under your threshold, once the line lands at 110% or more and either a quarter of the window has passed or half the limit is used, so a busy first half hour doesn't set it off. No forecast until 10% of the window has passed, because earlier guesses are noise.
- **Recent pace.** The last hour of the 5-hour window, or the last day of the weekly one, drawn as a second line. When it lands somewhere clearly different, the forecast gives both ends: `On pace for ~50–74% at reset`, `~67% at reset, or out in 1h 10m`, or `Runs out in 48m to 1h 20m`. A fast recent pace turns the gauge yellow only once half the limit is used, and a slow one never takes a warning back. It goes by this session's turns, up to the last 200, so in a new session the forecast stays one figure until there is some history. Idle time counts as no use, so the range can widen while you are away.
- **Burn rate.** The same lines as speeds: percent per hour for the 5-hour window, per day for the weekly one, with the recent one beside it when it differs (`~13%/h, lately ~25%/h`).
- **Turns left.** Average growth per turn since the last drop (a compaction, `/clear` or a reset). For context it counts toward the auto-compact line when auto-compact is on, since that is what you hit first; for the 5-hour and weekly windows, toward 100%, shown only up to 50 turns (beyond that, whole-point steps make it noise).
- **Sparklines.** The last dozen turns of each gauge, scaled to their own range (at least 5 points, so a one-point step draws small), and only as many bars as fit beside the countdown.
- **Reset times.** Each countdown also gives the clock time, in the time zone of the machine Claude Code runs on, with the day when it is more than 20 hours out.
- **Hint line.** At most one dim line at the bottom of the pane, only when there is something to say: a limit running tight (with the lever that would help, from your current model and effort, if there is one), context about to auto-compact, or room to spare before a reset under an hour away. The band never changes shape for it.
- **Toasts.** One toast when a gauge turns yellow and one when it turns red, once each per window. A gauge that improves, or flips back and forth, stays quiet. For context, a compaction or `/clear` starts over.
- **Old readings.** After 5 minutes without a reply in any session, the band dims the 5-hour and weekly gauges and marks them `~40%`, and the pane says how old the reading is. Figures from before the mod loaded are marked the same way until the next reply.

| Hook | What it does |
| --- | --- |
| `session.start` | First reading, `/gauges` command, opens the pane, starts a one-minute tick for countdowns and other sessions' figures |
| `command.run` | Answers `/gauges`, `/gauges reset` and `/gauges band` |
| `session.measure` | New reading after each turn, and whenever a limit moves a whole point, stored for your other sessions; a per-turn sample for the recent pace, turns left and sparklines |
| `turn.step` | Notes the main thread's model and effort for the hint line; changes nothing |
| `ui.render` `Pane` | The full gauges, on every surface (terminal, desktop, VS Code, mobile) |
| `ui.render` `AbovePrompt` | The compact band (terminal and desktop) |

## Install

At the prompt of a terminal session:

```text
/plugin install usage-forecast --marketplace trishussey-personal/usage-forecast
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```bash
claude plugin install usage-forecast --marketplace trishussey-personal/usage-forecast
```

In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `trishussey-personal/usage-forecast`, then **Add plugin**.

To try it from a clone without installing: `claude --plugin-dir ./usage-forecast`.

## Settings

All in `/config`, under the plugin:

| Setting | Default |
| --- | --- |
| Context: yellow at / red at | 60% / 80% |
| Limits: yellow at / red at | 70% / 90% |
| Show the context gauge | on |
| Show the 5-hour gauge | on |
| Show the weekly gauge | on |
| Box style | `boxes` (■□), or `blocks` (█░) if ■ looks off in your font |
| Clock | `12h` (4:42pm), or `24h` (16:42) |
| One-line band above the prompt | on |
| Toasts | on |

A gauge you turn off isn't drawn, doesn't toast and gives no hints of its own.

Thresholds are kept between 0 and 100, a value that isn't a number falls back to the default, and a yellow line set above red drops to red's.

## Commands

| Command | What it does |
| --- | --- |
| `/gauges` | Reopens the pane after you close it |
| `/gauges reset` | Clears the turn history (recent pace, turns left, sparklines) and the toast memory |
| `/gauges band` | Hides or shows the band for this session; the `/config` setting stays as it is |

## Limits

- **Limits only update when a Claude Code session with this mod talks to the API.** Sessions on this machine share their figures, but claude.ai chats, Cowork and other machines spend the same 5-hour and weekly windows unseen until the next reply here. After 5 minutes the band and the pane mark the reading as old.
- **Rate limits need a subscription.** On an API key there are no 5-hour or weekly figures; the context gauge still works.
- **The context percentage is of the full window.** Auto-compact fires before 100%, so Claude Code's own notice can read higher.
- **Not in Code Projects threads or on claude.ai.** Project threads run in the cloud, with no Claude Code screen to draw on and hooks turned off. Keep a local Claude Code session open instead: project threads spend the same 5-hour and weekly windows, so its gauges include them after its next reply.
- **A new session shows its limits after its first reply.** The mod can't see which account a session uses. So it takes another session's figure only for a limit this session has had reported, and only for the same window or, once that has ended, the next one. With two accounts on one machine, a gauge can briefly show the other account's window right after a reset, until the next reply. Each account's replies also replace the other's stored figures, so sharing works only now and then.

## Privacy

The mod makes no network calls, runs no shell commands, and reads none of your files. It uses the usage figures Claude Code already has, and the current model and effort for the hint. The mod itself sends nothing anywhere; Claude Code draws the gauges on whichever device you open the session on.

It keeps one thing on disk: the latest percentage, reset time and reading time of each limit, so your sessions can share them. Claude Code holds that in the plugin's own store, a small JSON file in its configuration folder. No prompts, project names or account details go in it. You can check: `claude plugin validate .` lists every call the mod makes (`$.store` is that file).

## Develop

```bash
claude plugin validate .
claude plugin test .
```

`tsconfig.json` extends `.claude-plugin/types/`, which Claude Code generates and git ignores. In a fresh clone your editor shows type errors until you load the mod once with `claude --plugin-dir .`.

On pull requests and pushes to `main`, `.github/workflows/check.yml` runs both commands. On pull requests it also fails if `hooks/` or `types/` changed without a higher `version` in `plugin.json`, or if `AGENTS.md` differs from `CLAUDE.md`.

The pure math lives in `hooks/gauge.ts`; the hooks and drawing in `hooks/register.tsx`.
