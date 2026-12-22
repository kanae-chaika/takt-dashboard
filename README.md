# takt-dashboard

**English** | [日本語](README.ja.md)

A local web dashboard for watching [TAKT](https://github.com/nrslib/takt) runs in your browser.
It has no dependencies (Node.js standard library only).
This is an unofficial tool and is not affiliated with the TAKT project.

![Demo: open a run from the task list, then view the judge and the report](docs/demo.gif)

![Task list: the manager's tasks on the left, loose tasks on the right](docs/screenshot-task-list.png)

![A completed run: plan → write_tests → implement → parallel reviews → fix → second round of reviews → final check (supervise)](docs/screenshot-completed.png)

![A failed run: after fixing the review findings and passing the second round of reviews, it failed at the final check (supervise)](docs/screenshot-failed.png)

## Try it in 5 minutes

Requires Node.js 20 or later and a repository where you use [TAKT](https://github.com/nrslib/takt).

```bash
npm install -g takt-dashboard   # 1. install
cd /path/to/your-repo            # 2. go to a repository where you use takt
takt-dashboard                   # 3. start
```

Open http://localhost:7331 in your browser to see that repository's tasks. If there are no tasks or runs yet, it shows "takt のタスクが見つかりません" (no takt tasks found). Click a tile to open that run's details. See "Usage" for options and settings.

The UI text is Japanese only for now. This README quotes on-screen text as it appears and adds a translation.

## Features

- **Task list**: `/` shows every task and run found, as tiles, including tasks that are still waiting. Click a tile to open the run's details (`/?run=<run_dir>`); click the logo in the header to return to the list.
  - "マネージャーのタスク" (manager's tasks) on the left are the tasks that belong to takt goals, nested as manager → goal → task. There is one manager per takt workspace, or one per repository for repositories that are not in a workspace. "バラのタスク" (loose tasks) on the right are all other tasks and runs.
  - Click the "マネージャーのタスク" or "バラのタスク" heading to show only that column. The hidden column's heading and "両方を表示" (show both) stay next to it. Click the hidden column's heading to switch to that column; click "両方を表示" or the shown column's heading to show both again.
  - Tiles are ordered: waiting (newest added first) → running (newest started first) → finished (failed, interrupted and completed together, most recently finished first). The same order is used inside goals and for loose tasks.
  - Managers are ordered as follows: those with a running task first, then those with a goal that is not "完了" (completed), then those whose goals are all completed. Within each group, the manager whose newest goal was created most recently comes first.
  - Filter with "すべて" (all), "待機中" (waiting), "実行中" (running), "失敗" (failed) and "完了" (completed) in the header. "失敗" also includes interrupted runs and `exceeded`, `pr_failed` and `aborted`. The counts include folded items. The chosen filter is kept in the URL (such as `/?filter=failed`).
  - The same buttons appear in the header of a run's details. Clicking one opens the list with that filter. On the details page, the counts are taken when the page opens. They do not appear when started with `<run_dir>` (`/` then shows that run's details instead of the list).
  - When many tasks have finished, only the most recently finished are shown (3 per goal, 20 loose tasks). The rest are folded under "ほか N件を表示" (show N more) or "すべて表示（ほか N件）" (show all, N more). Finished goals (completed or aborted) are folded under "終了したゴール N件" (N finished goals), except those with a running task. When opened, they continue in the same row to the right of the unfinished goals, and the manager's frame widens to fit them (up to what the column can hold). Earlier runs of a retried task are folded too. "閉じる" (close) folds them again, and so does pressing any filter button, including the selected one.
  - Hover over a goal's objective or a tile's title, or select it with the Tab key, to see the full text in a tooltip placed over it. The tooltip is at most as tall as the window (16 lines for a goal's objective); for longer text, scroll inside the tooltip (with the up and down arrow keys if you selected it with Tab). Tiles without a run yet, such as waiting tasks, cannot be selected with Tab. Scrolling the page hides a tooltip shown by hovering until you move the cursor. A tooltip shown with Tab follows the selected item as you scroll, and closes when the item leaves the window. You can also select and copy the text in a goal's tooltip; while text in it is selected, the tooltip stays until you click elsewhere, move to another item with Tab or Shift+Tab, or press Esc. Press Esc to close the tooltip.
  - Pick a run from the run drop-down in the header to open its details (the same drop-down as in the run's details). The list of runs is read when the page opens; reload the page to see runs that started after that.
  - Each entry in the drop-down shows the title (long titles are cut at 30 characters) and the start time.
  - Click "直近の run" (latest run), to the right of the drop-down, to open the details of the running run, or of the most recently updated run if none is running. It looks again when clicked, so it also opens runs that started after the page was opened. It is not shown when there are no runs. It is also shown in the header of the run details, where clicking it switches to that run in place (it is not shown when started with `<run_dir>`).
  - When started with `<run_dir>`, the dashboard opens that run's details instead of the list. Clicking the logo then opens the same run's details, not the list.
- **Timeline**: step starts and ends in time order. A parallel step is shown as a tree with one branch per child, listing the end times of execute / report / judge.
- **Judge results**: the judge result of each step and child (`approved` / `needs_fix` / the name of the matched rule) is shown on its row. Click it to open the judge's reason (the `reason` of the structured output).
- **Execution path**: a diagram of cards, ports and curves, similar to the execution path in the official Web UI. A parallel step is a frame with its children stacked inside; a retry after a `rate_limited` interruption shows two frames side by side.
  - When a child is run again inside the same frame after an error, its later attempts are placed to the right of the first attempt's card and joined to it by lines. The line from the previous box goes to the first attempt, and the line to the next box comes from the last attempt.
  - A card with a later attempt shows "error → リトライ" (error → retry) in yellow. Click it to open that attempt's error (the same as the "エラー" (error) button in the timeline). When the last attempt also ends in an error, it is shown in red as "error", as before.
  - Click a card with a judge result to open the judge's reason. Below it, "判定" (judge) and the names of that step's reports are listed; click a name to switch to that report in the same view, and "判定" to go back. The same list appears when you open a judge result from the timeline.
  - Click a card with no judge result but with reports to open its first report, with the names of that step's reports listed below.
- **Rate limits and retries**: when a step is interrupted by `rate_limited` and retried, the start row shows what happened, including the provider switch (`codex/gpt-5 → claude/sonnet`).
  - When a child of a parallel step ends execute with an error and takt runs that child again in the same iteration without interrupting the parent step, the timeline shows that error row in yellow as "⚠ execute → error → リトライ" (error → retry). The "エラー" (error) button and the start of the error message are still shown. In the execution path, the new attempt's card is placed to the right of the first attempt in the same frame.
- **Interrupted and failed runs**: a run whose process died and was left as `running` is detected as "中断" (interrupted), and the end row shows which step it stopped at. A failed run shows the reason (such as `rule_no_match`) and the judge's error log.
- **Step progress**: the "step" row of the "タスク" (task) panel shows the current step and how many steps this run has executed so far, e.g. "peer-review · 11step経過" (11 steps so far). A completed run shows "11stepで完了" (completed in 11 steps). For a requeued task, steps executed by the earlier runs are not counted (the 4 in "· 4/51" in the timeline and the execution path may continue the numbering of the earlier run).
  - The bar below lists the workflow's steps in yaml order: green for steps passed, yellow for the current step, red (failed) or orange (interrupted) for the step where the run stopped. When the run goes back to an earlier step, the steps from there up to the furthest step reached are yellow.
  - A step that was passed over without running (such as `replan`, which only runs when things do not go well) is removed from the bar. It comes back if the run goes through it later. For a completed run, every step that never ran is removed. However, if the logs show none of the steps the run went through (for example, when there are no logs), no step is removed.
- **Run and task status**: the "run" row of the "タスク" (task) panel shows the run's status badge and, for a completed run, its final judge result. Only when the task's status in `tasks.yaml` differs from the run's status, a "タスク" (task) row is added below it with the task's status and the failure reason (the first line of `failure.error`).
  - Example: when the run is `completed` but the task failed during the wrap-up (commit, push, or creating the PR), the "タスク" row shows `failed` or `pr_failed` with the reason.
  - The "タスク" row is not shown when the two statuses are the same, or when `tasks.yaml` has no task for this run.
  - It is also not shown when you open an older run after the task was re-run in the same worktree (by then the task in `tasks.yaml` belongs to the newer run).
- **provider / model**: takt's events do not record the provider for parallel children, so the dashboard takes it from takt's usage_events log when there is one, and otherwise from `~/.takt/runtime.yaml` (or `config.yaml`) as of the run's start (see "Showing the right provider / model for past runs"). The result is saved per run, so changing the yaml later does not change how past runs are shown.
  - Like takt itself, it looks up `targets.steps` → `targets.tags` → `defaults`, in that order. A step's tags come from the step's `tags:` in the workflow yaml, and are also saved per run.
- **Reports**: the run's `reports/*.md` are listed with the step they belong to. Click one to read it. Reports open as a Markdown preview; the "プレビュー" (preview) / "元のテキスト" (original text) buttons switch between the preview and the raw text. If the preview has a table wider than the view, the view widens until the widest table fits (up to the width of the window).
- **Links to the repository, Issue and PR**: "リポジトリ" (repository), "Issue" and "PR" in the "タスク" (task) panel are links. The "PR" row appears for a run where takt created a PR, and for a run that reviewed a PR (the task has `pr_number`, or the task text contains a number such as `PR #19`).
  - The "Issue" row shows the task's `issue:` number first, followed by numbers written as `Issue #50` in the task text (duplicates are removed). A bare number such as `#50` is not treated as an Issue.
  - The link targets come from the `pr_url` that takt writes to `tasks.yaml` (only on tasks where it created a PR). `.git/config` is not read.
  - Until the repository's `tasks.yaml` has at least one `pr_url`, numbers are shown as plain text. Links to Issues, reviewed PRs and the repository are built only when the PR is on `github.com`.
- Runs from several repositories and worktrees are listed together. The page refreshes every 2 seconds.

## Usage

```bash
npm install -g takt-dashboard   # installs the takt-dashboard command (no dependencies)

cd /path/to/your-repo    # a repository where you use takt
takt-dashboard           # → http://localhost:7331
```

To install the development version (the `main` branch) instead of the published one, use `npm install -g github:kanae-chaika/takt-dashboard`.

Started inside a repository, the dashboard follows the worktrees takt created (from that repository's `.takt/clone-meta/` and `.takt/tasks.yaml`) and lists all their runs together. It also reads `~/.takt` (runs started from `takt ui`).

If you set takt's `TAKT_CONFIG_DIR` environment variable, the dashboard reads that directory instead of `~/.takt`, as takt does. Read every `~/.takt` in this README as that directory (`runtime.yaml` / `config.yaml` and their backups, `workflows/`, and runs started from `takt ui`). Set the same `TAKT_CONFIG_DIR` in the shell that starts the dashboard. Use an absolute path: takt and the dashboard each resolve a relative path from the directory they were started in, so they read different places when started from different directories.

| Option | Description |
|---|---|
| `--roots ~/dev,~/projects` | To watch several repositories at once. Give the directory that holds your repositories; the dashboard checks the repositories and worktrees directly under it for `.takt/runs`. Several directories can be given, comma-separated |
| `--port N` | Port (default 7331) |
| `<run_dir>` | Pin the run directory to show |

If you do not want to pass options every time, set them with environment variables (`TAKT_DASHBOARD_ROOTS` / `TAKT_DASHBOARD_PORT`) or in the config file. The order of precedence is command line > environment variables > config file > defaults.

```yaml
# ~/.config/takt-dashboard/config.yaml
roots:
  - ~/dev
port: 7331
```

## Directories the dashboard uses

The dashboard keeps its own data in `~/.config/takt-dashboard/`. It never writes into takt's `~/.takt/` (or the `TAKT_CONFIG_DIR` directory, if you set it).

| File | Contents |
|---|---|
| `config.yaml` | The settings above (optional) |
| `routing/<run slug>.json` | The provider assignments and the segments (the list of steps) of the bar under 「タスク」 ("Task") recorded for each run (generated automatically) |
| `takt-logo.svg` | Only if you want to replace the header logo (optional). Normally the logo bundled with takt (`docs/assets/takt-logo-dark.svg`) is used automatically |

## Viewing a run from another machine

Bring the run directory (`.takt/runs/<run>/`, with `logs/`, `meta.json` and `reports/`) over, as a zip for example, and open it as it is.

```bash
takt-dashboard /path/to/<run>          # show only this run
# to open it in the usual screen:  http://localhost:7331/?run=/path/to/<run>
```

- The paths inside `meta.json` are relative, so you can put the directory anywhere.
- `?run=` does not accept network paths such as `\\host\share\…` or `//host/share/…` (paths that start with two `\` or `/`). They are reported as "指定した run が見つかりません" (the specified run was not found). Copy such a run to a local disk, or pass it as `<run_dir>`. Runs that are already in the list (through `--roots`, for example) open even when their path is a network path.
- To show the provider / model of parallel children the same way as on the machine that ran it, bring that machine's `~/.config/takt-dashboard/routing/<run>.json` along and put it in the same place. That file holds what that machine resolved from its config (the config as of the run's start when config backups exist, otherwise the config at the time the file was written; "?" where the config does not determine it). Without the file, the values come from your local config. When the run's logs contain usage_events records, those take precedence in both cases.

## Showing the right provider / model for past runs

takt's run log (the events in `logs/*.jsonl`) does not record the provider / model of parallel children. The dashboard looks them up in this order.

1. If `logging.usage_events: true` is set in takt's config (`~/.takt/config.yaml`): each time a child finishes, the provider / model actually used is written to `logs/*-usage-events.jsonl`. The dashboard uses this first (it is off by default).
2. Otherwise (including children that are still running and have no record yet): it resolves them from the config files (`~/.takt/runtime.yaml` or `config.yaml`).

```yaml
# ~/.takt/config.yaml
logging:
  usage_events: true
```

When `runtime.yaml` uses any of the following, the provider / model actually used cannot be determined from the config, so the dashboard shows "?" (hover over it to see why). Enable `logging.usage_events` if you want the exact values.

- `ladder` (may be promoted to the next profile during the run) and `pool` (a router picks one at run time)
- `assignments` (named assignments; which one is used is chosen at run time)
- `targets.personas` (for steps that are not named in `targets.steps` / `targets.tags`)

When the values are resolved from the config, changing the config later would change how past runs are shown. To avoid this, when you change `~/.takt/runtime.yaml` or `config.yaml`, keep the file as it was before the change under a name like the following. The dashboard then picks the config that was in effect when the run started.

```
~/.takt/runtime.yaml.bak-20260301-change-review-model   # the contents before the change; the file's modification time = when it was replaced
~/.takt/config.yaml.bak.20260101-add-codex
```

- Any name that starts with `runtime.yaml.bak` / `config.yaml.bak` works; the rest is up to you.
- The result is saved in `~/.config/takt-dashboard/routing/<run slug>.json` and stays fixed from then on.
- Without a backup, the current config is used (hovering shows "設定…からの推定", estimated from the config).

## Relation to the official Web UI (`takt ui`)

takt's own Web UI (`takt ui`, `http://127.0.0.1:20525`) lists **only the runs started from that UI**. This dashboard lists **all** runs, including those run from the CLI (`takt run` / `takt watch`). Runs started from the UI are prefixed "UI:".

The dashboard is read-only. Creating tasks and actions such as PRs and merges are done in the official UI. The two use different ports, so you can run both at the same time.

## Caveats

- TAKT's Web UI and run log format are experimental features and change without notice. The dashboard is verified against the logs of real runs made with takt **0.74.0**, **0.75.0**, **0.76.1**, **0.77.0**, **0.78.0** and **0.79.0**. For the task list, the format of goals was checked against the code and real files of takt **0.79.0**. The format of workspaces was checked against the code of takt **0.79.0**, but not yet against real files. Keeping up with future takt versions is not promised.
- Run data lives in each worktree's `.takt/runs/`. Deleting a task in `takt list` removes its run from the dashboard too.
- Local use only (it binds to `localhost` only). There is no authentication.
- The UI is Japanese only. English is planned.

## Development (not needed for normal use)

Only if you want to modify the dashboard's own code, clone the repository and run `npm link` instead of `npm install -g`. The `takt-dashboard` command then points at your clone, and your changes take effect as they are. To just use the dashboard, `npm install -g` above is enough.

```bash
git clone https://github.com/kanae-chaika/takt-dashboard.git
cd takt-dashboard && npm link
npm install        # for the tests and ESLint (there are no runtime dependencies)
npm test
npm run lint
```

The development tooling (ESLint 10) needs Node.js 20.19 or later / 22.13 or later / 24 or later (21 and 23 are not supported; just using the dashboard works with 20 or later).

## License

MIT
