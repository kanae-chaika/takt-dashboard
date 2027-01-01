# takt-dashboard

**English** | [日本語](README.ja.md)

A local web dashboard for watching [TAKT](https://github.com/nrslib/takt) runs in your browser.
It has no dependencies (Node.js standard library only).
This is an unofficial tool and is not affiliated with the TAKT project.

![Demo: open a run from the task list, then view the judge and the report](docs/demo.gif)

![Task list: tabs on the left (overview, one per manager, loose), the selected tab's tasks on the right](docs/screenshot-task-list.png)

![A completed run: plan → write_tests → implement → parallel reviews → fix → second round of reviews → final check (supervise)](docs/screenshot-completed.png)

![A failed run: after fixing the review findings and passing the second round of reviews, it failed at the final check (supervise)](docs/screenshot-failed.png)

## Try it in 5 minutes

Requires Node.js 20 or later and a repository where you use [TAKT](https://github.com/nrslib/takt).

```bash
npm install -g takt-dashboard   # 1. install
cd /path/to/your-repo            # 2. go to a repository where you use takt
takt-dashboard                   # 3. start
```

Open http://localhost:7331 in your browser to see that repository's tasks. If there are no tasks or runs yet, it shows "takt のタスクが見つかりません" (no takt tasks found). Click a task's row to open that run's details. See "Usage" for options and settings.

The UI text is Japanese only for now. This README quotes on-screen text as it appears and adds a translation.

## Features

- **Task list**: `/` shows every task and run found, as tabs on the left and a list with one task per row, including tasks that are still waiting. Click a row to open the run's details (`/?run=<run_dir>`); rows of tasks without a run yet cannot be clicked.
  - From a run's details, there are three ways back to the list.
    - The logo in the header: opens "全体".
    - The browser's back button: opens the tab (and filter) you had open before.
    - The "マネージャー" (manager) button in the "タスク" (task) panel: opens the tab of the task's manager with the "すべて" (all) filter (see "Back to the manager" below).
  - The tabs on the left are "全体" (overview), one tab per manager, and "バラ" (loose). A manager is the unit that works on takt goals: one per takt workspace, or one per repository for repositories that are not in a workspace. "バラ" holds the tasks and runs that do not belong to a goal; the tab is not shown when there are none. "全体" is opened first. You can also move between tabs with the up and down arrow keys.
  - Manager tabs and the "バラ" tab show the number of running tasks (yellow) and failed tasks (red). A count of 0 is not shown.
  - A long tab name is not wrapped; its middle is cut with "…" to fit on one line. The last 8 characters are always kept, so that repositories whose names share a long beginning and differ only at the end can be told apart.
    - The name is at most as wide as the tab column on a wide window, and at most 110px when the window is 720px wide or narrower. If the last 8 characters and "…" do not fit in 110px (for example, when they are full-width), the name is made just wide enough to show both. The counts are never cut.
    - Hover over a cut name, or select its tab with the Tab key, to see the full name in a tooltip just above it (or below it when there is no room above). Screen readers read the full name.
    - Drag the line at the right edge of the tab column to change its width (from the default 216px to 600px, up to half the window). You can also select the line with the Tab key and use the ← / → keys. Double-click it or press Enter to go back to the default. The width is saved in the browser. It cannot be changed when the window is 720px wide or narrower, where the tabs are placed at the top.
    - In the "全体" table, names are not cut but wrapped (so that the full name can be read on phones, where tooltips do not appear).
  - The selected tab is kept in the URL (`/?tab=loose`, `/?tab=workspace:<id>` or `/?tab=repo:<repository path>`), so the same tab opens after a reload or when you come back from a run's details with the browser's back button. If the tab in the URL is not found, "全体" is opened.
  - The "全体" tab shows a table at the top, under the heading "マネージャー" (managers), with one row for each manager and one for "バラ" (the heading is left out when there are no managers). Each row shows the counts of "実行中" (running), "失敗" (failed), "中断" (interrupted), "待機中" (waiting) and "完了" (completed); click a row to open that tab. Below it, under the heading "いま実行中" (running now), are all running tasks (the heading is not shown when there are none).
    - Below "いま実行中", the "失敗" (failed) and "中断" (interrupted) sections list the tasks counted under those names in the table. A section is hidden when its count is zero.
  - A manager tab lists each goal as a subheading with its tasks below. The subheading shows the goal's objective, its status (such as "進行中" (in progress) or "マージ待ち" (awaiting merge)), completed / total tasks, and a link to the PR. For a workspace manager it also shows the repository name.
  - A task's row shows its status, title and a note (waiting: when it was added; running: the current step and elapsed time; finished: start time and duration). The title is shown in full, without being cut, with the note at the right end of the row, its items separated by vertical lines (when the window is narrower than 1100px, the note is shown below the title). In the "全体" and "バラ" tabs, the note starts with the repository name.
    - In all three kinds of tabs, a failed row has the label "失敗" (failed), and a row that stopped partway, for example because its process died, has the label "中断" (interrupted, in purple). If the reason can be classified, its type, the step where it stopped (if recorded), and what to do next appear below the title, with the type in the same color as the status. What to do next is only a hint: tasks cannot be retried from this page (use takt).
    - For a task run by a remote worker, the note also shows the worker's name, e.g. "ワーカー cloud-1" (worker cloud-1). Nothing is added for tasks run on your own machine. The name is not shown for waiting tasks or for earlier runs of a retried task.
    - For a run resumed from a failed or interrupted run, the note ends with e.g. "失敗から再開" (resumed from a failure) or "中断から再開" (resumed from an interruption). Click it to open the details of the previous run.
  - Rows are ordered: running → waiting → finished (failed, interrupted and completed, mixed together). Within each of these, the newest comes first (by when it was added for waiting, started for running, and finished for the rest).
  - Manager tabs are ordered as follows: those with a running task first, then those with a goal that is not "完了" (completed), then those whose goals are all completed. Within each group, the manager whose newest goal was created most recently comes first.
  - At the top of a manager tab or the "バラ" tab, filter the tasks in that tab with "すべて" (all), "待機中" (waiting), "実行中" (running), "失敗" (failed), "中断" (interrupted) and "完了" (completed). The "全体" tab has no filter. "失敗" also includes `exceeded`, `pr_failed` and `aborted`. The counts are those of the tab, including folded items. Like the tabs and the "全体" table, they do not count earlier runs of a retried task. The chosen filter stays when you switch tabs and is kept in the URL (such as `/?tab=loose&filter=failed`). A filter in a URL without a tab (such as `/?filter=failed`) is ignored and "全体" is opened.
  - Inside a goal, only the 3 most recently completed tasks are shown; the rest are folded under "ほか N件を表示" (show N more). Running, failed, interrupted and waiting tasks are not folded. The "バラ" tab folds all completed tasks under "すべて表示（ほか N件）" (show all, N more). Of its failed and interrupted tasks, only those among the 20 most recently finished tasks (failed, interrupted and completed together) are shown; older ones are folded. When a filter is on, the 20 newest matching tasks are shown (20 per goal in a manager tab) and the rest are folded under "すべて表示（ほか N件）". Earlier runs of a retried task are folded too.
  - Finished goals (completed or aborted) are folded under "完了したゴール N件" (N completed goals), except those with a running task. The text is "中止したゴール N件" (N aborted goals) when all of them are aborted, and "完了・中止したゴール N件" (N completed or aborted goals) when there are both. It stays fixed at the bottom of the screen; click it to open it to about two thirds of the height of the screen and show the finished goals (they scroll inside it), and click it again to fold them.
  - "閉じる" (close) folds items opened with "ほか N件を表示" or "すべて表示（ほか N件）" again. Pressing any filter button, including the selected one, folds everything again.
  - "失敗" on the tabs and in the "全体" table, and "中断" in the table, count only tasks that are not folded, so that old failures you have already dealt with do not keep a red number on screen. Failed and interrupted tasks in folded finished goals, old ones in "バラ", and earlier runs of a retried task are not counted. The numbers do not change when you open folded items or use a filter. "実行中", "待機中" and "完了" include folded items.
  - A goal's objective is cut at 2 lines. When it is cut, click it to read the full text in a dialog, where you can also select and copy it. Close the dialog with Esc, the × button, or a click outside it.
  - When the window is 720px wide or narrower, the tabs move to the top in a row (wrapping when they do not fit).
  - Pick a run from the run drop-down in the header to open its details (the same drop-down as in the run's details). The list of runs is read when the page opens; reload the page to see runs that started after that.
  - Each entry in the drop-down shows the title (long titles are cut at 30 characters) and the start time.
  - Click "直近の run" (latest run) in the header to open the details of the running run, or of the most recently updated run if none is running. It looks again when clicked, so it also opens runs that started after the page was opened. It is not shown when there are no runs. It is also shown in the header of the run details, where clicking it switches to that run in place (it is not shown when started with `<run_dir>`).
  - When started with `<run_dir>`, the dashboard opens that run's details instead of the list. Clicking the logo then opens the same run's details, not the list, and the "マネージャー" (manager) button is not shown in the "タスク" (task) panel.
- **Timeline**: step starts and ends in time order. A parallel step is shown as a tree with one branch per child, listing the end times of execute / report / judge.
- **Judge results**: the judge result of each step and child (`approved` / `needs_fix` / the name of the matched rule) is shown on its row. Click it to open the judge's reason (the `reason` of the structured output).
- **Execution path**: a diagram of cards, ports and curves, similar to the execution path in the official Web UI. A parallel step is a frame with its children stacked inside; a retry after a `rate_limited` interruption shows two frames side by side.
  - When a child is run again inside the same frame after an error, its later attempts are placed to the right of the first attempt's card and joined to it by lines. The line from the previous box goes to the first attempt, and the line to the next box comes from the last attempt.
  - A card with a later attempt has a dashed red border and shows "error → リトライ" (error → retry). Click it to open that attempt's error (the same as the "エラー" (error) button in the timeline). When the last attempt also ends in an error, it has a solid red border and shows "error".
  - A card stopped by a rate limit (a normal step or a child of a parallel step) has a dashed yellow border and shows "rate_limited → リトライ" (rate_limited → retry). If no retry has started, it shows only "rate_limited".
  - Click a card with a judge result to open the judge's reason. Below it, "判定" (judge) and the names of that step's reports are listed; click a name to switch to that report in the same view, and "判定" to go back. The same list appears when you open a judge result from the timeline.
  - Click a card with no judge result but with reports to open its first report, with the names of that step's reports listed below.
- **Rate limits and retries**: when a step is interrupted by `rate_limited` and retried, the start row shows what happened, including the provider switch (`codex/gpt-5 → claude/sonnet`).
  - When a child of a parallel step ends execute with an error and takt runs that child again in the same iteration without interrupting the parent step, the timeline shows that error row in yellow as "⚠ execute → error → リトライ" (error → retry). The "エラー" (error) button and the start of the error message are still shown. In the execution path, the new attempt's card is placed to the right of the first attempt in the same frame.
- **Interrupted and failed runs**: a run whose process died and was left as `running` is detected as "中断" (interrupted), and the end row shows which step it stopped at. A failed run shows the reason (such as `rule_no_match`) and the judge's error log.
- **Time**: below the "ワークフロー" (workflow) row of the "タスク" (task) panel, a finished run shows "所要時間" (duration), e.g. "2時間9分（12/26 15:24 開始）" (2 h 9 min, started 12/26 15:24). A running run shows "経過時間" (elapsed time, down to the second) with its start time.
- **Step progress**: the "step" row of the "タスク" (task) panel shows the current step and how many steps this run has executed so far, e.g. "peer-review" and "11step経過" (11 steps so far). A completed run shows "11stepで完了" (completed in 11 steps). For a requeued task, steps executed by the earlier runs are not counted (the 4 in "· 4/51" in the timeline and the execution path may continue the numbering of the earlier run).
  - The bar below lists the workflow's steps in yaml order: green for steps passed, yellow for the current step, red (failed) or purple (interrupted) for the step where the run stopped. When the run goes back to an earlier step, the steps from there up to the furthest step reached are yellow.
  - A step that was passed over without running (such as `replan`, which only runs when things do not go well) is removed from the bar. It comes back if the run goes through it later. For a completed run, every step that never ran is removed. However, if the logs show none of the steps the run went through (for example, when there are no logs), no step is removed.
- **Run and task status**: the "run" row of the "タスク" (task) panel shows the run's status badge and, for a completed run, its final judge result. Only when the task's status in `tasks.yaml` differs from the run's status, a "タスク" (task) row is added below it with the task's status and the failure reason (the first line of `failure.error`).
  - Example: when the run is `completed` but the task failed during the wrap-up (commit, push, or creating the PR), the "タスク" row shows `failed` or `pr_failed` with the reason.
  - The "タスク" row is not shown when the two statuses are the same, or when `tasks.yaml` has no task for this run.
  - It is also not shown when you open an older run after the task was re-run in the same worktree (by then the task in `tasks.yaml` belongs to the newer run). For earlier runs of a retried remote worker task, the branch is not shown either.
- **Worker**: the "ワーカー" (worker) row of the "タスク" (task) panel shows "ローカル" (local) for a run on your own machine, and the worker's name for a run on a remote worker.
  - The row is not shown when the task in `tasks.yaml` has no `worker_name`. Tasks run with `takt run` or `takt watch` have none, even on your own machine.
  - It is also not shown for earlier runs of a retried task (by then `worker_name` belongs to the newer run).
- **Resumed runs**: for a run resumed (retried) from a failed or interrupted run, a line such as "↩ 失敗した run（12/30 21:09 開始）から再開" (resumed from the failed run started 12/30 21:09) is shown below the title in the "タスク" (task) panel. Click it to open the details of the previous run.
  - The text follows the status of the previous run: "失敗した" (failed), "中断した" (interrupted), "中止した" (aborted) or "完了した" (completed).
  - When the previous run is gone (for example, deleted), it shows "再開した run（前の run の記録は見つかりません）" (resumed run; no record of the previous run was found) without a link.
- **provider / model**: takt's events do not record the provider for parallel children, so the dashboard takes it from takt's usage_events log when there is one, and otherwise from `~/.takt/runtime.yaml` (or `config.yaml`) as of the run's start (see "Showing the right provider / model for past runs"). The result is saved per run, so changing the yaml later does not change how past runs are shown.
  - Like takt itself, it looks up `targets.steps` → `targets.tags` → `defaults`, in that order. A step's tags come from the step's `tags:` in the workflow yaml, and are also saved per run.
- **Reports**: the run's `reports/*.md` are listed with the step they belong to. Click one to read it. Reports open as a Markdown preview; the "プレビュー" (preview) / "元のテキスト" (original text) buttons switch between the preview and the raw text. If the preview has a table wider than the view, the view widens until the widest table fits (up to the width of the window).
- **Back to the manager**: for a run of a task that belongs to a goal, a button with the manager's icon and name is shown first among the rounded frames below the title of the "タスク" (task) panel.
  - Click it to open that manager's tab in the list with the "すべて" (all) filter. Managers are grouped the same way as the tabs of the list.
  - A long name is not cut but wrapped.
  - It is not shown for a run of a task that does not belong to a goal ("バラ"), for a run with no task in `tasks.yaml`, for a run that is not in the list (one kept where the dashboard does not look and opened with `?run=`), or when started with `<run_dir>`.
- **Links to the repository, Issue and PR**: the repository, Issue, PR and branch are shown in rounded frames below the title of the "タスク" (task) panel; all but the branch are links. The PR appears for a run where takt created a PR, and for a run that reviewed a PR (the task has `pr_number`, or the task text contains a number such as `PR #19`).
  - The Issue frame shows the task's `issue:` number first, followed by numbers written as `Issue #50` in the task text (duplicates are removed). A bare number such as `#50` is not treated as an Issue.
  - The link targets come from the PR URLs that takt writes: `pr_url` in `tasks.yaml` (only on tasks where it created a PR) and `pullRequest` in a goal's `goal.json` (PRs created by the manager). `.git/config` is not read.
  - Until the repository has at least one such PR URL, numbers are shown as plain text. Links to Issues, reviewed PRs and the repository are built only when the PR is on `github.com`.
- **Run details on a narrow window**: when the window is 720px wide or narrower, the panels ("タスク" (task), "タイムライン" (timeline), "実行経路" (execution path) and the rest) are stacked in one column.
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
| `--allow-host <hostname>` | Allow a hostname, to open the dashboard from another device such as your phone through a VPN relay. Several hostnames can be given, comma-separated (see "Viewing from your phone") |
| `<run_dir>` | Pin the run directory to show |

If you do not want to pass options every time, set them with environment variables (`TAKT_DASHBOARD_ROOTS` / `TAKT_DASHBOARD_PORT` / `TAKT_DASHBOARD_ALLOW_HOST`) or in the config file. The order of precedence is command line > environment variables > config file > defaults.

```yaml
# ~/.config/takt-dashboard/config.yaml
roots:
  - ~/dev
port: 7331
allow_host: <machine>.<tailnet>.ts.net   # several can be given, comma-separated or as a list like roots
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

## Viewing from your phone

You can open the dashboard from your phone while you are out, through a relay on a VPN that connects only your own devices. With [Tailscale](https://tailscale.com/), run these two commands on the machine that runs the dashboard (the first one keeps running, so use another terminal for the second).

```bash
takt-dashboard --allow-host <machine>.<tailnet>.ts.net
tailscale serve --bg 7331
```

Install Tailscale on your phone too, connect it to the same tailnet, and open `https://<machine>.<tailnet>.ts.net`. The machine running the dashboard must stay awake while you are viewing.

To relay on a port other than 443, include the port in the allowed hostname as well.

```bash
takt-dashboard --allow-host <machine>.<tailnet>.ts.net:8443
tailscale serve --bg --https=8443 7331
```

On your phone, open `https://<machine>.<tailnet>.ts.net:8443`, with the port.

- The dashboard responds only when the hostname (and port) you open in the browser exactly matches the one you allowed (case does not matter). Otherwise it shows `forbidden`. Wildcards such as `*` are not accepted.
- Separate several hostnames with commas. The `TAKT_DASHBOARD_ALLOW_HOST` environment variable and `allow_host` in the config file take the same format.
- The relay stays on after you stop the dashboard, and even after the machine restarts. When you are done, stop it with `tailscale serve --https=443 off` (`--https=8443` if you relayed on 8443).
- ⚠️ Do not relay with `tailscale funnel`. The dashboard has no authentication, so anyone on the internet could read your task names and reports.
- ⚠️ If you share your tailnet with other people, they may be able to see the dashboard too, depending on your access control settings. They can also open runs that are not in the list, by giving the path of the run directory in `?run=`.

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

- TAKT's Web UI and run log format are experimental features and change without notice. The dashboard is verified against the logs of real runs made with takt **0.74.0**, **0.75.0**, **0.76.1**, **0.77.0**, **0.78.0**, **0.79.0** and **0.82.0**. The format of goals was checked against the code of takt **0.79.0** and real files of takt **0.79.0** and **0.82.0**. The format of workspaces was checked against the code of takt **0.79.0**, but not yet against real files. Keeping up with future takt versions is not promised.
- Local run data lives in each worktree's `.takt/runs/`. Deleting a task in `takt list` removes its run from the dashboard too.
- Remote workers store run data in `.takt/runs/remote-<uuid>/` in the main repository. For a task without a `worktree_path` in `.takt/tasks.yaml`, the dashboard shows the task title and queue entry in the run details and the title in the run dropdown only when the task's `run_slug` matches the run's slug. Earlier runs of a retried task are shown as previous runs of the same task when they match by `source_run_slug` or by the instruction directory (`task_dir`). If such a run was left as running, the run details show "中断" (interrupted). The task list also shows "中断", with "途中で止まった" (stopped partway) as the reason when no more specific reason matches. This format was checked against real files of takt **0.83.0** (completed runs, and runs that stopped and were retried).
- A remote worker run that has no matching task in `.takt/tasks.yaml` and whose `meta.json` still says running is treated as stopped and shown as "中断" (interrupted). This applies only when at least one task could be read from `tasks.yaml`, or when its content is `tasks: []`. If `tasks.yaml` is missing, empty or unreadable, or so broken that no task can be read, the run stays as running. For any remote worker run without a task, including completed ones, the title comes from the first line of `task` in `meta.json` (or the run ID is shown if there is no usable title). That `meta.json` stays as running was checked against real files of takt **0.83.0**, and that takt removes tasks from `tasks.yaml` was checked against the code of takt **0.83.0** (both as recorded in Issue #106).
- The task list classifies failures from `meta.json` and `tasks.yaml` using the messages and statuses documented in Issue #101 from real records and the code of takt **0.83.0**. Rate-limit failures are recognized by the messages `Rate limit exceeded` (from the provider) and `hit a rate limit` (written by takt when there is no provider to fall back to), ignoring case.
- The worker that ran a task comes from `worker_name` in `.takt/tasks.yaml` (`builtin` is your own machine). This field was checked against the code of takt **0.83.0** and real files. That a task put back to waiting may keep its previous `worker_name` was checked only against the code of takt **0.83.0**, not yet against real files.
- The previous run of a resumed run comes from `source_run_slug` in the run's `meta.json`. For a remote worker run without it, it is the latest earlier run with the same instruction directory. This was checked against the code of takt **0.83.0** and real files.
- Local use only (it listens on `127.0.0.1` only). The one exception is a relay for a hostname you allowed with `--allow-host` or its equivalents (see "Viewing from your phone"). There is no authentication.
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
