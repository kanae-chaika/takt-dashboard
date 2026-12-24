// 実行: node --test test/run-manager.test.js
// run の詳細の応答（/api/state）の manager（Issue #82）: 表示中の run のタスクのマネージャー。run の詳細の「マネージャー」のボタンが、一覧のそのマネージャーのタブを開くのに使う。
// 一覧（/api/tasks）のマネージャーと同じ決め方（ワークスペースに入っているリポジトリはワークスペースごと、入っていないリポジトリはリポジトリごと）で、kind・key・name が一覧と一致すること。
// ゴールに含まれないタスクの run（バラのタスク・tasks.yaml にエントリの無い run・takt ui の run）では null であること。
// テストごとに一時ディレクトリへ takt のファイルを置き、bin/takt-dashboard を子プロセスで起動して確認する（task-list-world.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startDashboard } from './helpers.js';
import { createWorld } from './task-list-world.js';

const uuid = (c) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`;
const day = (d, time = '00:00:00') => `2026-12-${String(d).padStart(2, '0')}T${time}.000Z`;
const WS_ID = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const WS = 'alpha + beta';

async function getJson(w, u) {
  const res = await fetch(w.server.base + u);
  const text = await res.text();
  assert.equal(res.status, 200, u + ' が 200 を返さない: ' + text);
  return JSON.parse(text);
}
const stateOf = (w, runDir) => getJson(w, '/api/state?run=' + encodeURIComponent(runDir));
// 一覧のマネージャーのうち、画面のタブの値（kind と key）と名前だけ
const listManagers = async (w) => (await getJson(w, '/api/tasks')).managers.map(({ kind, key, name }) => ({ kind, key, name }));
// run の詳細の manager。表示中の run が、指定した run であることも確かめる（見つからずに別の run を返していないこと）
async function managerOf(w, runDir) {
  const body = await stateOf(w, runDir);
  assert.equal(body.active?.runDir, runDir, '指定した run を返していない');
  assert.ok(Object.hasOwn(body, 'manager'), '/api/state に manager が無い');
  return body.manager;
}

// ワークスペース（alpha + beta）に入っているリポジトリ alpha と、どのワークスペースにも入っていないリポジトリ gamma・delta。
// alpha: ゴールのタスク（完了）・やり直したゴールのタスク（前の run は失敗）・バラのタスク。gamma: ゴールのタスク・tasks.yaml にエントリの無い run。
// delta: goal.json の無い goal_id のタスク（一覧はゴールを goal_id の小見出しにしてマネージャーを作る）
function world(t) {
  const w = createWorld(t);
  const alpha = w.repo('alpha'), beta = w.repo('beta'), gamma = w.repo('gamma'), delta = w.repo('delta');
  w.workspace(WS_ID, { id: WS_ID, name: WS, repositoryDirectories: [alpha, beta] });
  w.goal(alpha, uuid('1'), { objective: 'alpha のゴール' });
  const aDone = w.startedTask(alpha, { name: 'a-done', summary: 'A 完了', goal_id: uuid('1'), runs: [{ slug: '20261210-000000-a-done', startTime: day(10) }] }).runDirs[0];
  const [aOld, aNew] = w.startedTask(alpha, { name: 'a-retried', summary: 'A やり直し', goal_id: uuid('1'), runs: [
    { slug: '20261211-000000-a-retried', status: 'failed', startTime: day(11), updatedAt: day(11, '00:10:00') },
    { slug: '20261212-000000-a-retried', startTime: day(12), updatedAt: day(12, '00:10:00') },
  ] }).runDirs;
  const looseDone = w.startedTask(alpha, { name: 'l-done', summary: 'バラ 完了', runs: [{ slug: '20261213-000000-l-done', startTime: day(13) }] }).runDirs[0];
  w.goal(gamma, uuid('2'), { objective: 'gamma のゴール' });
  const gDone = w.startedTask(gamma, { name: 'g-done', summary: 'G 完了', goal_id: uuid('2'), runs: [{ slug: '20261214-000000-g-done', startTime: day(14) }] }).runDirs[0];
  const direct = w.run(gamma, '20261215-000000-direct-run', { startTime: day(15) });
  const dDone = w.startedTask(delta, { name: 'd-done', summary: 'D 完了', goal_id: uuid('3'), runs: [{ slug: '20261216-000000-d-done', startTime: day(16) }] }).runDirs[0];
  const uiRun = w.uiRun('p1', alpha, '20261217-000000-ui-run', { startTime: day(17) });
  return { w, alpha, gamma, delta, runs: { aDone, aOld, aNew, looseDone, gDone, direct, dDone, uiRun } };
}

test('ワークスペースに入っているリポジトリのゴールのタスクの run では、manager は一覧と同じワークスペースのマネージャー（kind が workspace、key がワークスペースの id、name がワークスペースの名前）', async (t) => {
  const { w, runs } = world(t);
  await w.start();
  const expected = { kind: 'workspace', key: WS_ID, name: WS };
  assert.deepEqual(await managerOf(w, runs.aDone), expected);
  assert.ok((await listManagers(w)).some((m) => JSON.stringify(m) === JSON.stringify(expected)), '一覧に同じマネージャーが無い: ' + JSON.stringify(await listManagers(w)));
});

test('ワークスペースに入っていないリポジトリのゴールのタスクの run では、manager は一覧と同じリポジトリごとのマネージャー（kind が repo、key がリポジトリの絶対パス、name がディレクトリ名）', async (t) => {
  const { w, gamma, runs } = world(t);
  await w.start();
  const expected = { kind: 'repo', key: gamma, name: 'gamma' };
  assert.deepEqual(await managerOf(w, runs.gDone), expected);
  assert.ok((await listManagers(w)).some((m) => JSON.stringify(m) === JSON.stringify(expected)), '一覧に同じマネージャーが無い: ' + JSON.stringify(await listManagers(w)));
});

test('goal.json の無い goal_id のタスクの run でも、一覧がそのゴールを置くマネージャーを返す', async (t) => {
  const { w, delta, runs } = world(t);
  await w.start();
  const expected = { kind: 'repo', key: delta, name: 'delta' };
  assert.ok((await listManagers(w)).some((m) => JSON.stringify(m) === JSON.stringify(expected)), '一覧に delta のマネージャーが無い（fixture の誤り）: ' + JSON.stringify(await listManagers(w)));
  assert.deepEqual(await managerOf(w, runs.dDone), expected);
});

test('やり直したゴールのタスクの前の run でも、今の run と同じマネージャーを返す（前の run も一覧では同じゴールの中にたたまれる）', async (t) => {
  const { w, runs } = world(t);
  await w.start();
  const expected = { kind: 'workspace', key: WS_ID, name: WS };
  assert.deepEqual(await managerOf(w, runs.aNew), expected);
  assert.deepEqual(await managerOf(w, runs.aOld), expected);
});

test('ゴールに含まれないタスクの run（バラのタスク・tasks.yaml にエントリの無い run・takt ui の run）では、manager は null', async (t) => {
  const { w, runs } = world(t);
  await w.start();
  for (const [name, runDir] of [['バラのタスク', runs.looseDone], ['エントリの無い run', runs.direct], ['takt ui の run', runs.uiRun]]) {
    assert.equal(await managerOf(w, runDir), null, name);
  }
});

test('manager を足しても、currentTask のキーは変えない（manager は応答の最上位に置く）', async (t) => {
  const { w, runs } = world(t);
  await w.start();
  const body = await stateOf(w, runs.aDone);
  assert.ok(body.currentTask, 'currentTask が無い（fixture の誤り）');
  assert.equal(Object.hasOwn(body.currentTask, 'manager'), false);
  assert.equal(Object.hasOwn(body.currentTask, 'goal_id'), false);
});

// worktree の無いゴールのタスク（run がリポジトリの直下にあり、tasks.yaml に worktree_path が無い）。
// takt のゴールのマージのタスクはリポジトリの直下で動き、完了後に worktree_path を消す（takt 0.82.0 の dist/infra/task/taskLifecycleService.js）。一覧は run_slug でこの run をタスクに結び付ける
function repoRunWorld(t, { status = 'completed' } = {}) {
  const w = createWorld(t);
  const repo = w.repo('epsilon');
  w.goal(repo, uuid('4'), { objective: 'epsilon のゴール' });
  const slug = '20261218-000000-merge';
  const runDir = w.run(repo, slug, { startTime: day(18) });
  w.task(repo, { goal_id: uuid('4'), name: 'merge', status, run_slug: slug, summary: 'マージ', created_at: day(1), started_at: status === 'pending' ? 'null' : day(18), completed_at: status === 'pending' ? 'null' : day(18, '00:10:00'), owner_pid: 'null' });
  return { w, repo, runDir };
}

test('worktree の無いゴールのタスクのリポジトリ直下の run でも、manager は一覧がその run を入れるマネージャーと同じ', async (t) => {
  const { w, repo, runDir } = repoRunWorld(t);
  await w.start();
  const list = await getJson(w, '/api/tasks');
  const owner = list.managers.find((m) => m.goals.some((g) => g.tasks.some((x) => x.runDir === runDir)));
  assert.ok(owner, '一覧のマネージャーのゴールに run が無い（fixture の誤り）: ' + JSON.stringify(list.managers));
  assert.deepEqual({ kind: owner.kind, key: owner.key, name: owner.name }, { kind: 'repo', key: repo, name: 'epsilon' });
  assert.deepEqual(await managerOf(w, runDir), { kind: owner.kind, key: owner.key, name: owner.name });
});

test('待機中に戻したゴールのタスク（run_slug が残る）のリポジトリ直下の run は、一覧ではバラに入り、manager は null', async (t) => {
  const { w, runDir } = repoRunWorld(t, { status: 'pending' });
  await w.start();
  const list = await getJson(w, '/api/tasks');
  assert.ok(list.loose.some((x) => x.runDir === runDir), '一覧のバラに run が無い: ' + JSON.stringify(list.loose));
  assert.equal(await managerOf(w, runDir), null);
});

// 1つの worktree を、バラのタスクと、待機中に戻したゴールのタスク（run_slug が残る）が使うとき。一覧は、待機中のタスクに run を結び付けず、worktree の最初のタスクの前の run にする
test('同じ worktree にバラのタスクが先にあると、待機中に戻したゴールのタスクの run は、一覧ではバラに入り、manager は null', async (t) => {
  const w = createWorld(t), repo = w.repo('epsilon');
  w.goal(repo, uuid('4'), { objective: 'epsilon のゴール' });
  const { worktree, runDirs: [first] } = w.startedTask(repo, { name: 'loose', summary: 'バラ', runs: [{ slug: '20261218-000000-loose', startTime: day(18) }] });
  const slug = '20261219-000000-goal', runDir = w.run(worktree, slug, { startTime: day(19) });
  w.task(repo, { goal_id: uuid('4'), name: 'goal', status: 'pending', run_slug: slug, summary: 'ゴール', worktree_path: worktree, created_at: day(1), started_at: 'null', completed_at: 'null', owner_pid: 'null' });
  await w.start();
  const list = await getJson(w, '/api/tasks');
  assert.deepEqual([first, runDir].filter((r) => !list.loose.some((x) => x.runDir === r)), [], '一覧のバラに run が無い: ' + JSON.stringify(list.loose));
  assert.equal(await managerOf(w, runDir), null);
});

// run_slug の無い失敗のタスク。一覧は、同じ worktree の最新の run をこのタスクに結び付ける
test('同じ worktree のバラのタスクの後に、run_slug の無い失敗したゴールのタスクがあるとき、最新の run の manager は、一覧がその run を入れるマネージャーと同じ', async (t) => {
  const w = createWorld(t), repo = w.repo('epsilon');
  w.goal(repo, uuid('4'), { objective: 'epsilon のゴール' });
  const { worktree, runDirs: [first] } = w.startedTask(repo, { name: 'loose', summary: 'バラ', runs: [{ slug: '20261218-000000-loose', startTime: day(18) }] });
  const slug = '20261219-000000-goal', runDir = w.run(worktree, slug, { startTime: day(19) });
  const goalTask = { goal_id: uuid('4'), summary: 'ゴール', worktree_path: worktree, created_at: day(1), started_at: 'null', completed_at: 'null', owner_pid: 'null' };
  w.task(repo, { ...goalTask, name: 'failed', status: 'failed' });
  w.task(repo, { ...goalTask, name: 'goal', status: 'pending', run_slug: slug });
  await w.start();
  const list = await getJson(w, '/api/tasks');
  assert.ok(list.managers.some((m) => m.goals.some((g) => g.tasks.some((x) => x.runDir === runDir))), '一覧のゴールに run が無い（fixture の誤り）: ' + JSON.stringify(list));
  assert.deepEqual(await managerOf(w, runDir), { kind: 'repo', key: repo, name: 'epsilon' });
  assert.equal(await managerOf(w, first), null);
});

// README の案内どおり、一覧で探さない場所に写した run を ?run= で開くとき。tasks.yaml には同じ run_slug が残っている
test('一覧に出ない場所（リポジトリの中の、探さないディレクトリ）に写したゴールの run では、manager は null（タブを開いても、その run が無いため）', async (t) => {
  const { w, repo, runDir } = repoRunWorld(t);
  const saved = path.join(repo, 'saved', '.takt', 'runs', path.basename(runDir)), direct = path.join(repo, '.takt', 'archive', path.basename(runDir));
  for (const dir of [saved, direct]) fs.cpSync(runDir, dir, { recursive: true });
  await w.start();
  assert.equal((await managerOf(w, runDir))?.key, repo);
  for (const dir of [saved, direct]) assert.equal(await managerOf(w, dir), null, dir);
});

// ゴールのタスクの worktree_path がリポジトリそのものを指すとき。taskForRun は同じ worktree の別の run（やり直す前の run）にもタスクを返すが、
// リポジトリの直下には関係の無い run もあるので、一覧はタスクの run_slug の run だけをゴールに入れる
test('worktree_path がリポジトリの直下を指すゴールのタスクがあっても、関係の無い直下の run の manager は、一覧と同じく null', async (t) => {
  const { w, repo, runDir } = repoRunWorld(t);
  const other = w.run(repo, '20261219-000000-other', { startTime: day(19) });
  const yaml = path.join(repo, '.takt', 'tasks.yaml');
  const text = fs.readFileSync(yaml, 'utf8');
  fs.writeFileSync(yaml, text.replace(/^( *)run_slug:.*$/m, (line, indent) => line + '\n' + indent + 'worktree_path: ' + repo));
  assert.notEqual(fs.readFileSync(yaml, 'utf8'), text, 'worktree_path を足せていない（fixture の誤り）');
  await w.start();
  const list = await getJson(w, '/api/tasks');
  assert.ok(list.loose.some((x) => x.runDir === other), '一覧のバラに run が無い: ' + JSON.stringify(list.loose));
  assert.equal(await managerOf(w, other), null);
  assert.equal((await managerOf(w, runDir))?.key, repo);
});

test('候補（--roots）に無いリポジトリの、worktree の無いゴールのタスクの run では、manager は null（一覧にそのタブが無いため）', async (t) => {
  const { w, repo, runDir } = repoRunWorld(t);
  // 一覧で manager が付く内容（上のテスト）を、そのまま --roots の外へ写し、そちらの run を開く
  const outside = path.join(w.root, 'outside');
  fs.cpSync(path.join(repo, '.takt'), path.join(outside, '.takt'), { recursive: true });
  await w.start();
  assert.equal(await managerOf(w, path.join(outside, '.takt', 'runs', path.basename(runDir))), null);
});

test('--roots にシンボリックリンクのディレクトリを渡しても、リポジトリごとのマネージャーの key は一覧と同じ実パス', async (t) => {
  const { w, gamma, runs } = world(t);
  // Windows でも管理者の権限なしで作れるよう、ディレクトリのリンクは junction にする（macOS・Linux では type は無視される）
  const link = path.join(w.root, 'repos-link');
  fs.symlinkSync(path.join(w.root, 'repos'), link, 'junction');
  w.server = await startDashboard({ cwd: path.join(w.root, 'cwd'), home: w.home, args: ['--roots', link], env: { PATH: '' } });
  const manager = await managerOf(w, runs.gDone);
  assert.deepEqual(manager, { kind: 'repo', key: gamma, name: 'gamma' });
  assert.ok((await listManagers(w)).some((m) => JSON.stringify(m) === JSON.stringify(manager)), '一覧に同じマネージャーが無い: ' + JSON.stringify(await listManagers(w)));
});
