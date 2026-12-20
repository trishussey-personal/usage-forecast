# CLAUDE.md

Project-level instructions for Claude Code, loaded at the start of every session in this folder. Four sections, four jobs: a compressed map of the workspace, the conventions Claude follows here, what Claude can already do here, and a log of what has been tried.

## Workspace map

A Claude Code mod (plugin) that draws three usage gauges: context window, 5-hour limit and weekly limit. Each gauge has filling boxes, a percentage, a green/yellow/red color, and a forecast of where usage will be at the next reset. It is TypeScript/TSX run by Claude Code's mod runtime, with no `package.json` and no build step.

- `.claude-plugin/plugin.json` — manifest, version, and `userConfig` settings (thresholds, gauges shown, glyphs, clock, band, alerts). `marketplace.json` sets this repo up as its own marketplace; `icon.png` is the listing icon.
- `hooks/hooks.json` — loads `hooks/register.tsx`.
- `hooks/register.tsx` — the hooks (`session.start`, `command.run` for `/gauges`, `session.measure`, `turn.step`, `ui.render` Pane and AbovePrompt) and the stored atoms. Change an atom's `shape` tag whenever its stored fields change.
- `hooks/gauge.ts` — the pure math: levels, pace, turns left, boxes, durations, which toasts to show, the band's layout, which session's limit figures are newest.
- `hooks/register.test.tsx` — tests, run with `claude plugin test .`.
- `types/index.d.ts` — the plugin's public types. `.claude-plugin/types/` is generated and ignored by git.
- `.github/workflows/check.yml` — validate and tests on PRs and pushes to `main`; on PRs also a version bump when `hooks/` or `types/` change, `AGENTS.md` equal to `CLAUDE.md`.
- `README.md` — the user-facing docs, including the settings table.

Fixed locations:
- `active/` — everything generated: scratch scripts, exports, intermediate output. Subfolders per task. Short-lived files go in `active/.tmp/`.
- `.claude/` — project-local skills, agents, and settings.
- `AGENTS.md` — same content as this file, for non-Claude agents.

## Preferences & conventions

- Never write to the project root. Generated files, one-off scripts, and scratch output go in `active/` or a subfolder of it.
- Run commands yourself rather than handing them back to be pasted. The only exception is a command that needs credentials only the user holds.
- This mod uses no secrets, network, shell or `$.fs`; the one thing it keeps on disk is the limit figures in `$.store`. Keep it that way: the README's Privacy section promises it.
- Before installing a package you have not used in this project before, confirm it exists, is the intended package (not a near-miss name), and has a real history.
- After finishing any development pass, spawn a fresh QA reviewer with no project context (`tickety-boo:qa-reviewer`) before reporting done. Fix its blockers and should-fix items and re-run it; stop when only nits remain or after three rounds, and report anything still open.
- When you make a mistake, append one dated line to **Lab notes** below describing what not to try next time, written for a future instance of you.
- Whenever this file changes, `AGENTS.md` must match it (symlink, or re-sync). In a Claude Code plugin repo (`.claude-plugin/plugin.json` exists), keep it a plain copy, not a symlink: the plugin directory validator skips symlinks.
- Before calling a change done, run `claude plugin validate .` and `claude plugin test .`.
- When you add or change a setting in `plugin.json` `userConfig`, update the Settings table in `README.md` too.
- When the user sees behavior the code no longer has, compare ~/.claude/plugins/cache/usage-forecast/usage-forecast/<version>/ with the repo before touching any code. The usual cause is an installed copy saved under an unchanged version number.
- Before using a status line JSON field, capture one real input and read it rather than guessing field names. Delete the capture afterwards.

## Capabilities

- `claude plugin validate .` / `claude plugin test .` — validate the manifest and run the tests.
- `claude --plugin-dir .` — load the mod from this clone without installing it.
- Default autonomy: for a well-scoped task, plan it, build it, validate it, and report back. Do not check in mid-task on implementation details that do not change the request's scope.

## Lab notes: what not to do

- 2026-10-25: Bump `version` in plugin.json with every change meant to reach installs. The cost-line removal shipped under the same 0.2.0, so installs kept the old copy saved for that version.
- 2026-10-25: Don't run `claude plugin marketplace update` / `claude plugin update` from Bash: the sandbox denies writes to ~/.claude/plugins. Hand the user both commands instead.
- 2026-10-25: Auto mode blocks `git branch -d` and `git push --delete`, even for branches merged into main. Give the user the delete commands instead.
- 2026-10-25: When parsing a `userConfig` value, accept only a real number or a non-blank numeric string. `Number()` turns `'  '`, `false` and `[50]` into numbers, so a plain `Number(x)` with a NaN check let a blank setting through as 0.
- 2026-10-26: "Settings below the prompt box" meant the user's status line (`~/.claude/statusline.sh`, wired in `~/.claude/settings.json`), not this plugin. The plugin's band sits above the prompt and its settings are in `/config`.
- 2026-10-26: To capture the JSON a status line script receives, write it to `$HOME/.claude/statusline-input.json`. `/private/tmp/claude` and `~/.claude/debug` don't exist, so writes there fail silently. The capture appears after a tool call or two, and deleting it needs the sandbox off. Fields seen: `effort.level`, `session_name`, `workspace.repo`, `fast_mode`, `prompt_cache`, `rate_limits.*.resets_at`, `cost.*`, `context_window.used_percentage`.
- 2026-12-19: Don't pass `$` to a function defined inside `register`: the module is refused ("$ is followed nowhere else"). Helpers that take `$` must be declared at the top of the file, with settings passed in as an argument.
- 2026-12-19: In tests, `$` has no `$.state`. To seed a stored value, answer `on('state.get', { key }, …)` with `{ value: { value: { shape, value }, version } }`. `$.command.run` needs `args` spelled out, and a `turn.step` stand-in must return the same `turnId` and `index`.
- 2026-12-19: A test that checks widths beside a reset time must not rely on this Mac's time zone: `12:00pm` is wider than `5:00am`, so one passed here and failed on GitHub (UTC). Setting `TZ` for `claude plugin test` changes nothing here; loop over reset hours instead.
- 2026-12-19: When checking a stored time against now, read the clock after the store, not before: another session can write in between, and its newer figure then looks like the future and gets dropped.
