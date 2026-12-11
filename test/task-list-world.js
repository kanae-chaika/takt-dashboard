// テスト共通: タスクの一覧（/api/tasks と、/ のページ）のテスト用に、一時ディレクトリへ takt のファイルを置いてダッシュボードを起動する。
// 置くファイルの形は takt 0.79.0 のもの:
//   - <repo>/.takt/goals/<goal_id>/goal.json（dist/infra/goals/schema.js の GoalRecordObjectSchema・store.js）
//   - <HOME>/.takt/workspaces/<id>/workspace.json（dist/infra/config/global/workspaceRegistry.js の WorkspaceSchema。id は UUID でディレクトリ名と同じ）
//   - <repo>/.takt/tasks.yaml（先頭キーは「  - 」の行、残りは 4スペース字下げ。キーは schema の順で、goal_id があれば先頭に来る。dist/infra/task/taskExecutionSchemas.js）
// HOME と cwd は一時ディレクトリにして、実環境の ~/.takt や ~/.config/takt-dashboard を読ませない（起動は helpers.js の startDashboard）。
// リポジトリは <root>/repos/<名前> に置き、--roots に <root>/repos を渡す（その直下のディレクトリがリポジトリの候補になる）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDashboard, stopDashboard } from './helpers.js';

// 終了済みのプロセスの pid（起動して終了を待つ）。running のまま owner_pid が死んでいるタスク（中断）を作るのに使う
export async function deadPid() {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await new Promise((resolve) => child.once('exit', resolve));
  return child.pid;
}

const GOAL_SHA = 'a'.repeat(40);

// t はテストの文脈（node:test の TestContext）。テストが終わったらサーバーを止めて一時ディレクトリを消す
export function createWorld(t) {
  // tasks.yaml の worktree_path・workspace.json の repositoryDirectories と文字列で比べられるので、実パスにそろえる
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-test-')));
  const home = path.join(root, 'home'), cwd = path.join(root, 'cwd'), reposDir = path.join(root, 'repos'), worktreesDir = path.join(root, 'wt');
  for (const d of [home, cwd, reposDir, worktreesDir]) fs.mkdirSync(d, { recursive: true });
  const blocks = new Map(); // リポジトリ → tasks.yaml のタスクの塊
  let worktreeCount = 0;
  const w = { root, home, server: null };
  t.after(async () => { await stopDashboard(w.server); fs.rmSync(root, { recursive: true, force: true }); });

  w.repo = (name) => { const dir = path.join(reposDir, name); fs.mkdirSync(path.join(dir, '.takt'), { recursive: true }); return dir; };

  // run（<dir>/.takt/runs/<slug>/meta.json）。dir はリポジトリか worktree。workflow は入れない（run の詳細を開いたとき、PATH 上の takt を探しに行かないように）
  w.run = (dir, slug, meta = {}) => {
    const runDir = path.join(dir, '.takt', 'runs', slug);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify({ status: 'completed', runSlug: slug, currentStep: 'plan', startTime: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:10:00.000Z', ...meta }));
    return runDir;
  };
  // takt ui から起動した run（<HOME>/.takt/state/projects/<id>/runs/<slug>/meta.json。state.json の canonicalDirectory が本体リポジトリ）
  w.uiRun = (projectId, repo, slug, meta = {}) => {
    const projDir = path.join(home, '.takt', 'state', 'projects', projectId);
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'state.json'), JSON.stringify({ canonicalDirectory: repo }));
    const runDir = path.join(projDir, 'runs', slug);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify({ status: 'completed', runSlug: slug, currentStep: 'plan', startTime: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:10:00.000Z', ...meta }));
    return runDir;
  };

  // tasks.yaml にタスクを 1つ足す。text は「  - 」から始まる塊（先頭キーや複数行の値を、そのテストが書きたい形で書く）
  w.taskBlock = (repo, text) => {
    const list = blocks.get(repo) ?? [];
    blocks.set(repo, [...list, text]);
    fs.writeFileSync(path.join(repo, '.takt', 'tasks.yaml'), ['tasks:', ...blocks.get(repo)].join('\n') + '\n');
  };
  // fields のキーの順に書く（値が undefined のキーは書かない）
  w.task = (repo, fields) => {
    w.taskBlock(repo, Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v], i) => (i === 0 ? '  - ' : '    ') + k + ': ' + v).join('\n'));
  };
  // 待機中のタスク。takt は run_slug・worktree_path を書かず、started_at・completed_at・owner_pid を null で書く
  w.pendingTask = (repo, { name, goal_id, summary, created_at = '2026-12-01T00:00:00.000Z' }) => {
    w.task(repo, { goal_id, name, status: 'pending', summary, created_at, started_at: 'null', completed_at: 'null', owner_pid: 'null' });
  };
  // 実行したタスク。worktree を作り、runs（古い順。{ slug, …meta.json の値 }）を置く。run_slug は最後の run を指す（やり直したタスクは、古い run が同じ worktree に残る）。
  // 返すのは { worktree, runDirs }（runDirs は runs と同じ順）
  w.startedTask = (repo, { name, goal_id, summary, status = 'completed', created_at = '2026-12-01T00:00:00.000Z', owner_pid = 'null', pr_url, runs }) => {
    const worktree = path.join(worktreesDir, path.basename(repo) + '-' + (++worktreeCount));
    fs.mkdirSync(worktree, { recursive: true });
    const runDirs = runs.map(({ slug, ...meta }) => w.run(worktree, slug, meta));
    const last = runs.at(-1);
    w.task(repo, {
      goal_id, name, status, run_slug: last.slug, summary, worktree_path: worktree, created_at,
      started_at: last.startTime ?? '2026-12-01T00:00:00.000Z', completed_at: status === 'running' ? 'null' : (last.updatedAt ?? '2026-12-01T00:10:00.000Z'), owner_pid, pr_url,
    });
    return { worktree, runDirs };
  };

  // goal.json。patch で上書きする。status が created 以外のゴールは completion を持つ（schema の superRefine）
  w.goal = (repo, id, patch = {}) => {
    const status = patch.status ?? 'created';
    const completion = status === 'created' ? {} : { completion: {
      goalBranch: 'takt/goal', goalSha: GOAL_SHA, targetBranch: 'main', summary: '完了の要約',
      changeSummary: { filesChanged: 1, additions: 1, deletions: 0, files: [{ path: 'a.txt', additions: 1, deletions: 0 }], truncated: false, totalsTruncated: false },
      instructions: [], ...(status === 'completed' ? { targetSha: GOAL_SHA } : {}),
    } };
    w.goalFile(repo, id, JSON.stringify({
      creationOrigin: 'manager', questionRoute: 'human', id, createdAt: '2026-12-01T00:00:00.000Z',
      objective: 'ゴール ' + id, outOfScope: [], acceptanceCriteria: ['受け入れ条件'], constraints: [],
      mode: 'local', status: 'created', executionStatus: 'active', acceptanceCriteriaVersion: 1,
      branch: 'takt/goal', startBranch: 'main', integrationBranch: 'takt/goal', workLog: [], ...completion, ...patch,
    }, null, 2) + '\n');
  };
  // goal.json を text のまま書く（壊れたファイル用）。text が null ならディレクトリだけ作る
  w.goalFile = (repo, id, text) => {
    const dir = path.join(repo, '.takt', 'goals', id);
    fs.mkdirSync(dir, { recursive: true });
    if (text !== null) fs.writeFileSync(path.join(dir, 'goal.json'), text);
  };
  // workspace.json。value がオブジェクトなら JSON にし、文字列ならそのまま書く（壊れたファイル用）。null ならディレクトリだけ作る
  w.workspace = (id, value) => {
    const dir = path.join(home, '.takt', 'workspaces', id);
    fs.mkdirSync(dir, { recursive: true });
    if (value !== null) fs.writeFileSync(path.join(dir, 'workspace.json'), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
  };

  // args は追加の引数（<run_dir> で起動するテストだけ渡す）。PATH を空にして、手元にインストールされた takt 本体を読ませない
  w.start = async (args = []) => {
    w.server = await startDashboard({ cwd, home, args: ['--roots', reposDir, ...args], env: { PATH: '' } });
    return w.server;
  };
  // 一時ディレクトリの中のファイルの一覧（相対パスとサイズ）。ダッシュボードが書き込んでいないことを確かめるのに使う
  w.files = () => {
    const out = [];
    const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else out.push(path.relative(root, p) + ' ' + fs.statSync(p).size); } };
    walk(root);
    return out.sort();
  };
  return w;
}
