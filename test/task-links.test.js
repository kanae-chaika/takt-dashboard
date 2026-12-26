// 実行: node --test test/task-links.test.js
// リポジトリ・Issue・PR のリンク（/api/state の repoUrl・currentTask.pr・currentTask.issues）。
// Issue は tasks.yaml の issue: の番号を先頭に、summary の「Issue #N」の番号を重複を除いて後ろに並べる。
// リポジトリの URL は .git/config を読まず、takt が書く PR の URL（tasks.yaml の pr_url と、ゴールの goal.json の pullRequest）から取る。
// bin/takt-dashboard を子プロセスで起動して確認する。HOME と cwd は一時ディレクトリにして、実環境の ~/.takt や ~/.config/takt-dashboard を読ませない
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDashboard, stopDashboard } from './helpers.js';
import { createWorld } from './task-list-world.js';

// tasks.yaml の worktree_path と root を文字列で比べるので、実パスにそろえる
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-test-')));
const HOME = path.join(ROOT, 'home');
const REPO = path.join(ROOT, 'repo'); // takt が PR を作ったことのあるリポジトリ
const BARE = path.join(ROOT, 'bare'); // どのタスクにも pr_url が無いリポジトリ
const OTHER = path.join(ROOT, 'other'); // pr_url が github.com 以外のものだけのリポジトリ

const REPO_URL = 'https://github.com/example/my-repo';
// 作成日時は名前の並びと逆にして、リポジトリの URL を「作成が一番新しいタスク」から取ることを確かめる（old → new の順に書く）
const TASKS = {
  // 改名前のリポジトリで作った PR。自分の PR のリンクはそのまま使うが、他のタスクのリポジトリの URL には使わない
  old: { repo: REPO, fields: { issue: 3, pr_url: 'https://github.com/example/old-name/pull/4', created_at: '2026-10-01T00:00:00.000Z' } },
  created: { repo: REPO, fields: { issue: 28, pr_url: REPO_URL + '/pull/30', created_at: '2026-11-01T00:00:00.000Z' } },
  running: { repo: REPO, fields: { issue: 31, created_at: '2026-11-02T00:00:00.000Z' } },
  review: { repo: REPO, fields: { summary: '"PR #19 をレビュー"', created_at: '2026-11-03T00:00:00.000Z' } },
  // takt の PR 用の経路で積んだタスク。summary に別の番号があっても pr_number を使う
  prnumber: { repo: REPO, fields: { source: 'pr_review', pr_number: 21, summary: '"PR #99 の続き"', created_at: '2026-11-04T00:00:00.000Z' } },
  plain: { repo: REPO, fields: { summary: 'ただのタスク', created_at: '2026-11-05T00:00:00.000Z' } },
  // 認証情報・query・hash の付いた URL は、origin とパスだけにして返す
  cred: { repo: REPO, fields: { pr_url: '"https://user:secret-token@github.com/example/my-repo/pull/7?x=1#frag"', created_at: '2026-09-01T00:00:00.000Z' } },
  // http(s) でない値は href にしない。PR の行も出さない
  script: { repo: REPO, fields: { pr_url: '"javascript:alert(1)//github.com/a/b/pull/1"', created_at: '2026-09-02T00:00:00.000Z' } },
  // http(s) でない pr_url があれば、pr_number や summary の「PR #N」があっても PR の行は出さない
  scriptNumber: { repo: REPO, fields: { pr_number: 21, pr_url: '"javascript:alert(1)//github.com/a/b/pull/1"', created_at: '2026-09-03T00:00:00.000Z' } },
  scriptSummary: { repo: REPO, fields: { summary: '"PR #19 をレビュー"', pr_url: '"javascript:alert(1)//github.com/a/b/pull/1"', created_at: '2026-09-04T00:00:00.000Z' } },
  // 同じ tasks.yaml に github.com の pr_url があっても、自分の pr_url が別のホストなら、そのリポジトリを Issue のリンクに使わない
  mixed: { repo: REPO, fields: { issue: 8, pr_url: 'https://gitlab.example.com/group/proj/-/merge_requests/12', created_at: '2026-09-05T00:00:00.000Z' } },
  bareReview: { repo: BARE, fields: { issue: 5, summary: '"PR #19 をレビュー"', created_at: '2026-11-03T00:00:00.000Z' } },
  gitlab: { repo: OTHER, fields: { issue: 8, pr_url: 'https://gitlab.example.com/group/proj/-/merge_requests/12', created_at: '2026-11-03T00:00:00.000Z' } },
  otherRunning: { repo: OTHER, fields: { issue: 9, created_at: '2026-11-04T00:00:00.000Z' } },
  // summary の「Issue #N」。どれも pr_url を書かない（「作成が一番新しいタスク」のリポジトリの URL を変えないため）
  multi: { repo: REPO, fields: { issue: 50, summary: '"Issue #50 と Issue #51 を、1本の PR で実装する"', created_at: '2026-11-06T00:00:00.000Z' } },
  dup: { repo: REPO, fields: { issue: 50, summary: '"Issue #50 を実装（issue #50 の続き）"', created_at: '2026-11-06T00:00:00.000Z' } },
  // issue: の番号を先頭にし、summary の番号は書かれた順に並べる（番号の大小で並べ替えない）
  order: { repo: REPO, fields: { issue: 60, summary: '"Issue #7 と Issue #59 を実装"', created_at: '2026-11-06T00:00:00.000Z' } },
  summaryOnly: { repo: REPO, fields: { summary: '"Issue #51 を実装"', created_at: '2026-11-06T00:00:00.000Z' } },
  // 「#N」だけ・「PR #N」・単語の途中やハイフンの後の「Issue」は Issue の番号として拾わない
  bareNumber: { repo: REPO, fields: { summary: '"#52 と PR #19 と MyIssue #53 と Re-issue #54 と non-issue #55 を見る"', created_at: '2026-11-06T00:00:00.000Z' } },
  // 正の安全な整数でない番号は拾わない（Number で丸められる桁数・0）
  hugeNumber: { repo: REPO, fields: { summary: '"Issue #9007199254740993 と Issue #0 と Issue #51 を実装"', created_at: '2026-11-06T00:00:00.000Z' } },
  bareIssues: { repo: BARE, fields: { issue: 5, summary: '"Issue #6 を実装"', created_at: '2026-11-04T00:00:00.000Z' } },
  otherIssues: { repo: OTHER, fields: { issue: 9, summary: '"Issue #10 を実装"', created_at: '2026-11-05T00:00:00.000Z' } },
};
const wtOf = (key) => path.join(ROOT, 'wt-' + key);
const slugOf = (key) => '20261103-100000-' + key.toLowerCase();
const runOf = (key) => path.join(wtOf(key), '.takt', 'runs', slugOf(key));

function writeRepo(repo) {
  fs.mkdirSync(path.join(repo, '.takt'), { recursive: true });
  const lines = ['tasks:'];
  for (const [key, t] of Object.entries(TASKS)) {
    if (t.repo !== repo) continue;
    fs.mkdirSync(runOf(key), { recursive: true });
    // workflow は入れない（maxStepsFor が PATH 上の takt を探しに行かないように）。completed なので中断判定は走らない
    fs.writeFileSync(path.join(runOf(key), 'meta.json'), JSON.stringify({ status: 'completed', runSlug: slugOf(key), currentStep: 'plan', startTime: '2026-11-03T10:00:00.000Z', updatedAt: '2026-11-03T10:00:00.000Z' }));
    const fields = { name: 'task-' + key, status: 'completed', summary: 'タスク ' + key, ...t.fields, worktree_path: wtOf(key) };
    Object.entries(fields).forEach(([k, v], i) => lines.push((i === 0 ? '  - ' : '    ') + k + ': ' + v));
  }
  fs.writeFileSync(path.join(repo, '.takt', 'tasks.yaml'), lines.join('\n') + '\n');
}

const servers = {};
const linksOf = async (key) => {
  const body = await (await fetch(servers[TASKS[key].repo].base + '/api/state?run=' + encodeURIComponent(runOf(key)))).json();
  assert.equal(body.active?.runDir, runOf(key));
  return { repoUrl: body.repoUrl, pr: body.currentTask?.pr, issues: body.currentTask?.issues };
};

before(async () => {
  fs.mkdirSync(HOME, { recursive: true });
  for (const repo of [REPO, BARE, OTHER]) { writeRepo(repo); servers[repo] = await startDashboard({ cwd: repo, home: HOME }); }
});

after(async () => {
  for (const s of Object.values(servers)) await stopDashboard(s);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('takt が PR を作ったタスクは、pr_url から PR の番号・リンクと、リポジトリ・Issue のリンクを返す', async () => {
  assert.deepEqual(await linksOf('created'), { repoUrl: REPO_URL, pr: { number: 30, url: REPO_URL + '/pull/30' }, issues: [{ number: 28, url: REPO_URL + '/issues/28' }] });
});

test('pr_url の無いタスクは、同じ tasks.yaml の作成が一番新しい pr_url からリポジトリの URL を取る', async () => {
  assert.deepEqual(await linksOf('running'), { repoUrl: REPO_URL, pr: null, issues: [{ number: 31, url: REPO_URL + '/issues/31' }] });
});

test('pr_url のあるタスクは、他のタスクより自分の pr_url のリポジトリを使う', async () => {
  const old = 'https://github.com/example/old-name';
  assert.deepEqual(await linksOf('old'), { repoUrl: old, pr: { number: 4, url: old + '/pull/4' }, issues: [{ number: 3, url: old + '/issues/3' }] });
});

test('レビューのタスクは、summary の「PR #N」から PR の番号とリンクを返す', async () => {
  assert.deepEqual(await linksOf('review'), { repoUrl: REPO_URL, pr: { number: 19, url: REPO_URL + '/pull/19' }, issues: [] });
});

test('pr_number のあるタスクは、summary の番号より pr_number を使う', async () => {
  assert.deepEqual((await linksOf('prnumber')).pr, { number: 21, url: REPO_URL + '/pull/21' });
});

test('PR も Issue も無いタスクは、リポジトリの URL だけを返す', async () => {
  assert.deepEqual(await linksOf('plain'), { repoUrl: REPO_URL, pr: null, issues: [] });
});

test('pr_url の認証情報・query・hash は落として返す', async () => {
  const links = await linksOf('cred');
  assert.deepEqual(links.pr, { number: 7, url: REPO_URL + '/pull/7' });
  assert.equal(links.repoUrl, REPO_URL);
});

test('http(s) でない pr_url はリンクにしない', async () => {
  assert.deepEqual(await linksOf('script'), { repoUrl: REPO_URL, pr: null, issues: [] });
});

test('http(s) でない pr_url のタスクは、pr_number や summary の「PR #N」があっても PR を返さない', async () => {
  assert.deepEqual(await linksOf('scriptNumber'), { repoUrl: REPO_URL, pr: null, issues: [] });
  assert.deepEqual(await linksOf('scriptSummary'), { repoUrl: REPO_URL, pr: null, issues: [] });
});

test('自分の pr_url が github.com 以外のタスクは、他のタスクの github.com のリポジトリを使わない', async () => {
  assert.deepEqual(await linksOf('mixed'), { repoUrl: null, pr: { number: 12, url: 'https://gitlab.example.com/group/proj/-/merge_requests/12' }, issues: [{ number: 8, url: null }] });
});

test('どのタスクにも pr_url が無いリポジトリは、番号だけを返し、リンクは返さない', async () => {
  assert.deepEqual(await linksOf('bareReview'), { repoUrl: null, pr: { number: 19, url: null }, issues: [{ number: 5, url: null }] });
});

test('github.com 以外の pr_url は PR のリンクだけに使い、リポジトリ・Issue の URL は組み立てない', async () => {
  assert.deepEqual(await linksOf('gitlab'), { repoUrl: null, pr: { number: 12, url: 'https://gitlab.example.com/group/proj/-/merge_requests/12' }, issues: [{ number: 8, url: null }] });
  assert.deepEqual(await linksOf('otherRunning'), { repoUrl: null, pr: null, issues: [{ number: 9, url: null }] });
});

test('pr_number のあるタスクは、summary に「Issue #N」が無ければ Issue を返さない', async () => {
  assert.deepEqual((await linksOf('prnumber')).issues, []);
});

test('issue: の番号の後ろに、summary の「Issue #N」の番号を並べ、どれも issue: と同じ決め方でリンクにする', async () => {
  assert.deepEqual(await linksOf('multi'), { repoUrl: REPO_URL, pr: null, issues: [{ number: 50, url: REPO_URL + '/issues/50' }, { number: 51, url: REPO_URL + '/issues/51' }] });
});

test('issue: と summary に同じ番号があっても、1つだけ返す', async () => {
  assert.deepEqual((await linksOf('dup')).issues, [{ number: 50, url: REPO_URL + '/issues/50' }]);
});

test('issue: の番号を先頭にし、summary の番号は書かれた順に並べる', async () => {
  assert.deepEqual((await linksOf('order')).issues, [60, 7, 59].map((n) => ({ number: n, url: REPO_URL + '/issues/' + n })));
});

test('issue: の無いタスクも、summary の「Issue #N」の番号を返す', async () => {
  assert.deepEqual(await linksOf('summaryOnly'), { repoUrl: REPO_URL, pr: null, issues: [{ number: 51, url: REPO_URL + '/issues/51' }] });
});

test('summary の「#N」だけの番号・「PR #N」・単語の途中やハイフンの後の「Issue #N」は、Issue として返さない', async () => {
  assert.deepEqual(await linksOf('bareNumber'), { repoUrl: REPO_URL, pr: { number: 19, url: REPO_URL + '/pull/19' }, issues: [] });
});

test('summary の「Issue #N」のうち、正の安全な整数でない番号は返さない', async () => {
  assert.deepEqual(await linksOf('hugeNumber'), { repoUrl: REPO_URL, pr: null, issues: [{ number: 51, url: REPO_URL + '/issues/51' }] });
});

test('リポジトリの URL が分からないときは、summary の「Issue #N」の番号もリンクにしない', async () => {
  assert.deepEqual(await linksOf('bareIssues'), { repoUrl: null, pr: null, issues: [{ number: 5, url: null }, { number: 6, url: null }] });
  assert.deepEqual(await linksOf('otherIssues'), { repoUrl: null, pr: null, issues: [{ number: 9, url: null }, { number: 10, url: null }] });
});

// ---------- ゴールの PR（マネージャーが作った PR は、goal.json の pullRequest にだけ入る） ----------

const goalId = (c) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`;
const goalPr = (repoName, number) => ({ pullRequest: { number, url: 'https://github.com/example/' + repoName + '/pull/' + number } });
// リポジトリ 1つに tasks（{ name, …startedTask の値 }）と goals（{ id の文字, …goal.json の値 }）を置いて起動し、最初のタスクの run のリンクを返す
async function linksWithGoals(t, { tasks, goals }) {
  const w = createWorld(t), repo = w.repo('alpha');
  const runs = tasks.map((task) => w.startedTask(repo, { runs: [{ slug: '20261210-000000-' + task.name }], ...task }).runDirs[0]);
  for (const { id, ...patch } of goals) w.goal(repo, goalId(id), patch);
  await w.start();
  const body = await (await fetch(w.server.base + '/api/state?run=' + encodeURIComponent(runs[0]))).json();
  assert.equal(body.active?.runDir, runs[0]);
  return { repo: body.repo, repoUrl: body.repoUrl, pr: body.currentTask?.pr, issues: body.currentTask?.issues };
}

test('どのタスクにも pr_url が無くても、ゴールに PR があれば、そこからリポジトリの URL を取って Issue もリンクにする', async (t) => {
  const url = 'https://github.com/example/goal-repo';
  assert.deepEqual(await linksWithGoals(t, { tasks: [{ name: 'a', goal_id: goalId('1'), summary: '"Issue #5 を実装"' }], goals: [{ id: '1', ...goalPr('goal-repo', 2) }, { id: '2' }] }),
    { repo: 'alpha', repoUrl: url, pr: null, issues: [{ number: 5, url: url + '/issues/5' }] });
});

test('タスクの pr_url とゴールの PR の両方があるときは、作成が一番新しいもののリポジトリを使う', async (t) => {
  const tasks = [{ name: 'a', summary: 'タスク', created_at: '2026-12-01T00:00:00.000Z' }, { name: 'b', summary: 'PR のあるタスク', created_at: '2026-12-05T00:00:00.000Z', pr_url: 'https://github.com/example/from-task/pull/1' }];
  for (const [createdAt, expected] of [['2026-12-04T00:00:00.000Z', 'from-task'], ['2026-12-06T00:00:00.000Z', 'from-goal']]) {
    const links = await linksWithGoals(t, { tasks, goals: [{ id: '1', createdAt, ...goalPr('from-goal', 2) }] });
    assert.equal(links.repoUrl, 'https://github.com/example/' + expected);
  }
});

test('自分の pr_url が github.com 以外のタスクは、ゴールの PR のリポジトリも使わない', async (t) => {
  const links = await linksWithGoals(t, { tasks: [{ name: 'a', summary: '"Issue #5 を実装"', pr_url: 'https://gitlab.example.com/group/proj/-/merge_requests/12' }], goals: [{ id: '1', ...goalPr('goal-repo', 2) }] });
  assert.equal(links.repoUrl, null);
  assert.deepEqual(links.issues, [{ number: 5, url: null }]);
});

test('pr_url の無いタスクは、自分のゴールの PR のリポジトリを、ほかのゴールより先に使う。それが github.com 以外なら、ほかのゴールの github.com のリポジトリも使わない', async (t) => {
  const tasks = [{ name: 'a', goal_id: goalId('1'), summary: '"Issue #5 を実装"' }];
  const other = { id: '2', createdAt: '2026-12-09T00:00:00.000Z', ...goalPr('other-repo', 3) };
  assert.equal((await linksWithGoals(t, { tasks, goals: [{ id: '1', ...goalPr('own-repo', 2) }, other] })).repoUrl, 'https://github.com/example/own-repo');
  const links = await linksWithGoals(t, { tasks, goals: [{ id: '1', pullRequest: { number: 2, url: 'https://gitlab.example.com/g/p/-/merge_requests/2' } }, other] });
  assert.equal(links.repoUrl, null);
  assert.deepEqual(links.issues, [{ number: 5, url: null }]);
});

test('ゴールの PR が github.com 以外・URL でない・ゴールが壊れているときは、リンクにせず番号を文字のまま返す', async (t) => {
  const w = createWorld(t), repo = w.repo('alpha');
  const { runDirs } = w.startedTask(repo, { name: 'a', summary: '"Issue #5 を実装"', runs: [{ slug: '20261210-000000-a' }] });
  w.goal(repo, goalId('1'), { pullRequest: { number: 1, url: 'https://gitlab.example.com/g/p/-/merge_requests/1' } });
  w.goal(repo, goalId('2'), { pullRequest: { number: 2, url: 'javascript:alert(1)//github.com/a/b/pull/2' } });
  w.goalFile(repo, goalId('3'), '{ broken');
  await w.start();
  const body = await (await fetch(w.server.base + '/api/state?run=' + encodeURIComponent(runDirs[0]))).json();
  assert.equal(body.repoUrl, null);
  assert.deepEqual(body.currentTask.issues, [{ number: 5, url: null }]);
});
