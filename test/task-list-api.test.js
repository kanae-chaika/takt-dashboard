// 実行: node --test test/task-list-api.test.js
// タスクの一覧の応答（/api/tasks。Issue #57）: マネージャー → ゴール → タスクの入れ子、マネージャーの分け方（ワークスペースごと・リポジトリごと）、
// ゴールのタスクとバラのタスクの分け方、状態ごとの件数、並び順、やり直したタスクの古い run、全件を返すこと、読むだけで書き込まないこと。
// goal.json・workspace.json が無い・読めない・形が違うとき、goal_id の項目が無い tasks.yaml のときも落ちないこと。
// テストごとに一時ディレクトリへ takt のファイルを置き、bin/takt-dashboard を子プロセスで起動して確認する（task-list-world.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createWorld, deadPid } from './task-list-world.js';

const uuid = (c) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`;
const day = (d, time = '00:00:00') => `2026-12-${String(d).padStart(2, '0')}T${time}.000Z`;

async function getTasks(w) {
  const res = await fetch(w.server.base + '/api/tasks');
  const text = await res.text();
  assert.equal(res.status, 200, '/api/tasks が 200 を返さない: ' + text);
  return JSON.parse(text);
}
const goalsOf = (body) => body.managers.flatMap((m) => m.goals);
const allTiles = (body) => [...goalsOf(body).flatMap((g) => g.tasks), ...body.loose];
// 状態の分類（group）ごとの件数
const countsOf = (body) => { const tiles = allTiles(body), n = (group) => tiles.filter((x) => x.group === group).length; return { all: tiles.length, pending: n('pending'), running: n('running'), failed: n('failed'), interrupted: n('interrupted'), completed: n('completed') }; };
const labels = (tiles) => tiles.map((x) => x.label);
const findGoal = (body, goalId) => { const hits = goalsOf(body).filter((g) => g.goalId === goalId); assert.equal(hits.length, 1, 'goalId ' + goalId + ' のゴールが 1つでない'); return hits[0]; };

test('/api/tasks の失敗行には種類と失敗 step だけを足し、現在の run に対応する YAML の理由原文は返さない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const goal = uuid('1');
  w.goal(repo, goal);
  const slug = '20261201-000000-merged';
  const runDir = w.run(repo, slug, { status: 'completed', currentStep: 'develop' });
  w.taskBlock(repo, [
    '  - goal_id: ' + goal, '    name: merged', '    status: failed', '    run_slug: ' + slug,
    '    failure:', '      step: plan', '      error: >2-',
    '        Rate limit', '        exceeded for /private/yaml-reason-only',
  ].join('\n'));
  await w.start();
  const { tasks: [tile] } = findGoal(await getTasks(w), goal);
  const { status, group, label, slug: tileSlug, repo: tileRepo, runDir: tileRunDir,
    isOldRun, workerName, resumedFrom, createdAt, startTime, updatedAt, step, endTime, ...failure } = tile;
  assert.deepEqual(
    [status, group, label, tileSlug, tileRepo, tileRunDir, isOldRun, workerName, resumedFrom, createdAt, startTime, updatedAt, step, endTime],
    ['failed', 'failed', 'merged', slug, 'alpha', runDir, false, null, null, null, day(1), day(1, '00:10:00'), 'develop', day(1, '00:10:00')],
  );
  for (const value of Object.values(tile)) {
    assert.doesNotMatch(JSON.stringify(value), /rate limit exceeded|yaml-reason-only/i);
  }
  assert.deepEqual(failure, { failureKind: 'rate_limit', failureStep: 'plan' });
});

test('検査のコマンドの失敗（kind が machine_check）は、出力に「rate limit exceeded」などが含まれていても、種類を付けずに失敗として返す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const reason = 'Command exited with code 1.\nAssertionError: rate limit exceeded';
  const failed = (slug, kind) => {
    w.run(repo, slug, { status: 'failed', reason, failure: { ...kind, step: 'verify', error: reason } });
    w.taskBlock(repo, ['  - name: ' + slug, '    status: failed', '    run_slug: ' + slug, '    failure:', '      step: verify', '      error: "rate limit exceeded"'].join('\n'));
  };
  failed('20261201-000000-check', { kind: 'machine_check' });
  failed('20261202-000000-provider', {});
  await w.start();
  const kinds = Object.fromEntries((await getTasks(w)).loose.map((x) => [x.slug, [x.group, x.failureKind, x.failureStep]]));
  assert.deepEqual(kinds, { '20261201-000000-check': ['failed', undefined, undefined], '20261202-000000-provider': ['failed', 'rate_limit', 'verify'] });
});

test('失敗の種類は、理由の前置き（Step "<step>" failed:）にある step の名前では見分けず、本文だけで見分ける', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const step = 'rule_no_match_tests';
  const failed = (slug, body) => w.run(repo, slug, { status: 'failed', reason: 'Step "' + step + '" failed: ' + body, failure: { step, error: body } });
  failed('20261201-000000-name', 'Query interrupted');
  failed('20261202-000000-body', 'rule_no_match');
  failed('20261203-000000-limit', 'Rate limit exceeded');
  for (const slug of ['20261201-000000-name', '20261202-000000-body', '20261203-000000-limit']) {
    w.taskBlock(repo, ['  - name: ' + slug, '    status: failed', '    run_slug: ' + slug].join('\n'));
  }
  await w.start();
  const kinds = Object.fromEntries((await getTasks(w)).loose.map((x) => [x.slug, x.failureKind]));
  assert.deepEqual(kinds, { '20261201-000000-name': undefined, '20261202-000000-body': 'rule_no_match', '20261203-000000-limit': 'rate_limit' });
});

// ---------- 入れ子 ----------

test('/api/tasks は、マネージャー → ゴール → タスクの入れ子（managers[].goals[].tasks[]）とバラのタスク（loose[]）を JSON で返し、各ゴールに goalId とリポジトリの絶対パス（repoDir）を入れる', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.goal(alpha, uuid('1'));
  w.pendingTask(alpha, { name: 'goal-task', goal_id: uuid('1') });
  w.pendingTask(alpha, { name: 'loose-task' });
  await w.start();
  const res = await fetch(w.server.base + '/api/tasks');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  const body = await res.json();
  assert.equal(body.managers.length, 1);
  assert.equal(body.managers[0].goals.length, 1);
  const goal = body.managers[0].goals[0];
  assert.equal(goal.goalId, uuid('1'));
  assert.equal(goal.repoDir, alpha);
  assert.ok(path.isAbsolute(goal.repoDir));
  assert.deepEqual(labels(goal.tasks), ['goal-task']);
  assert.deepEqual(labels(body.loose), ['loose-task']);
});

// ---------- マネージャーの分け方 ----------

const WS_ID = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
// alpha と beta は同じワークスペース、gamma はどのワークスペースにも入らない。どのリポジトリにもゴールが 1つある
function workspaceWorld(t, workspaceValue) {
  const w = createWorld(t);
  const repos = { alpha: w.repo('alpha'), beta: w.repo('beta'), gamma: w.repo('gamma') };
  w.goal(repos.alpha, uuid('1'));
  w.goal(repos.beta, uuid('2'));
  w.goal(repos.gamma, uuid('3'));
  w.workspace(WS_ID, workspaceValue === undefined ? { id: WS_ID, name: 'alpha + beta', repositoryDirectories: [repos.alpha, repos.beta] } : workspaceValue(repos));
  return { w, repos };
}

test('同じワークスペースに入る 2つのリポジトリのゴールは、ワークスペースの id をキー・name を名前にしたマネージャー 1つにまとまる', async (t) => {
  const { w, repos } = workspaceWorld(t);
  await w.start();
  const body = await getTasks(w);
  const ws = body.managers.filter((m) => m.key === WS_ID);
  assert.equal(ws.length, 1);
  assert.equal(ws[0].name, 'alpha + beta');
  assert.deepEqual(ws[0].goals.map((g) => [g.goalId, g.repoDir]).sort(), [[uuid('1'), repos.alpha], [uuid('2'), repos.beta]]);
  assert.equal(body.managers.some((m) => m.key === repos.alpha || m.key === repos.beta), false, 'ワークスペースのリポジトリが、リポジトリごとのマネージャーにもなっている');
});

test('どのワークスペースにも入らないリポジトリのゴールは、リポジトリの絶対パスをキー・リポジトリ名を名前にしたマネージャーになる', async (t) => {
  const { w, repos } = workspaceWorld(t);
  await w.start();
  const body = await getTasks(w);
  assert.equal(body.managers.length, 2);
  const own = body.managers.filter((m) => m.key === repos.gamma);
  assert.equal(own.length, 1);
  assert.equal(own[0].name, 'gamma');
  assert.deepEqual(own[0].goals.map((g) => g.goalId), [uuid('3')]);
});

const BROKEN_WORKSPACES = {
  'workspace.json が無い': () => null,
  'workspace.json が JSON でない': () => '{ "id": ',
  'repositoryDirectories が配列でない': (repos) => ({ id: WS_ID, name: 'alpha + beta', repositoryDirectories: repos.alpha }),
};
for (const [name, value] of Object.entries(BROKEN_WORKSPACES)) {
  test(`${name}ときは、落ちずに、リポジトリごとのマネージャーに分ける`, async (t) => {
    const { w, repos } = workspaceWorld(t, value);
    await w.start();
    const body = await getTasks(w);
    assert.deepEqual(body.managers.map((m) => [m.key, m.name]).sort(), [[repos.alpha, 'alpha'], [repos.beta, 'beta'], [repos.gamma, 'gamma']]);
  });
}

// ---------- ゴールのタスクとバラのタスク ----------

test('4スペース字下げの goal_id があるタスクは、そのゴールの tasks に入り、loose には入らない', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.goal(alpha, uuid('1'));
  w.taskBlock(alpha, `  - name: indented\n    goal_id: ${uuid('1')}\n    status: pending\n    created_at: ${day(1)}\n    started_at: null\n    completed_at: null\n    owner_pid: null`);
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(labels(findGoal(body, uuid('1')).tasks), ['indented']);
  assert.deepEqual(body.loose, []);
});

test('goal_id が先頭キー（「  - 」の行）のタスクと、引用符付きの goal_id のタスクも、それぞれのゴールの tasks に入る', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.goal(alpha, uuid('2'));
  w.goal(alpha, uuid('3'));
  w.taskBlock(alpha, `  - goal_id: ${uuid('2')}\n    name: first-key\n    status: pending\n    created_at: ${day(1)}\n    started_at: null\n    completed_at: null\n    owner_pid: null`);
  w.taskBlock(alpha, `  - name: quoted\n    goal_id: "${uuid('3')}"\n    status: pending\n    created_at: ${day(1)}\n    started_at: null\n    completed_at: null\n    owner_pid: null`);
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(labels(findGoal(body, uuid('2')).tasks), ['first-key']);
  assert.deepEqual(labels(findGoal(body, uuid('3')).tasks), ['quoted']);
  assert.deepEqual(body.loose, []);
});

test('複数行の値（summary・content）の続きの行に書かれた goal_id は読まず、そのタスクはバラのタスクになる', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.taskBlock(alpha, `  - name: in-summary\n    status: pending\n    summary: |-\n      見出し\n      goal_id: ${uuid('4')}\n    created_at: ${day(1)}\n    started_at: null\n    completed_at: null\n    owner_pid: null`);
  w.taskBlock(alpha, `  - name: in-content\n    status: pending\n    content: |\n      本文\n      goal_id: ${uuid('4')}\n    created_at: ${day(2)}\n    started_at: null\n    completed_at: null\n    owner_pid: null`);
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(body.managers, []);
  assert.equal(body.loose.length, 2);
});

test('goal_id の項目が無い tasks.yaml（ゴールの無いバージョンの takt）では、managers は空で、すべてのタスクがバラのタスクになる', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.pendingTask(alpha, { name: 'waiting' });
  w.startedTask(alpha, { name: 'done', runs: [{ slug: '20261201-000000-done' }] });
  w.startedTask(alpha, { name: 'failed', status: 'failed', runs: [{ slug: '20261201-000000-failed', status: 'failed' }] });
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(body.managers, []);
  assert.deepEqual(labels(body.loose).sort(), ['done', 'failed', 'waiting']);
});

test('tasks.yaml にエントリが無い run（リポジトリで直接実行した run・takt ui の run）は、runDir を持つバラのタスクとして 1枚ずつ入る', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  const direct = w.run(alpha, '20261201-000000-direct');
  const ui = w.uiRun('proj-1', alpha, '20261202-000000-from-ui', { task: '# UI から起動\n本文' });
  const { runDirs: [queued] } = w.startedTask(alpha, { name: 'queued', runs: [{ slug: '20261203-000000-queued' }] });
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(body.managers, []);
  assert.deepEqual(body.loose.map((x) => x.runDir).sort(), [direct, ui, queued].sort());
});

test('run が見つからない終わったタスクのタイルは、startTime に tasks.yaml の started_at、endTime に completed_at を入れる', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.task(alpha, { name: 'no-run', status: 'completed', created_at: day(1), started_at: day(6), completed_at: day(6, '00:10:00'), owner_pid: 'null' });
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(body.loose.map((x) => [x.label, x.runDir, x.startTime, x.endTime]), [['no-run', null, day(6), day(6, '00:10:00')]]);
});

// ---------- 壊れた goal.json・タスクの無いゴール ----------

test('goal.json が無い・JSON でない・オブジェクトでないゴールでも落ちず、そのゴールのタスクは goalId だけ分かる（objective の無い）ゴールに入る', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  const broken = { 'no-file': uuid('5'), 'not-json': uuid('6'), 'array': uuid('7') };
  w.goalFile(alpha, broken['not-json'], '{ "id": ');
  w.goalFile(alpha, broken.array, '[]');
  for (const [name, id] of Object.entries(broken)) w.pendingTask(alpha, { name, goal_id: id });
  await w.start();
  const body = await getTasks(w);
  for (const [name, id] of Object.entries(broken)) {
    const goal = findGoal(body, id);
    assert.equal(goal.repoDir, alpha, name);
    assert.ok(!goal.objective, name + ' に objective がある');
    assert.deepEqual(labels(goal.tasks), [name]);
  }
  assert.deepEqual(body.loose, []);
});

test('タスクがまだ無いゴールも、tasks が空のゴールとして返す', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.goal(alpha, uuid('1'), { objective: 'まだタスクが無い' });
  await w.start();
  const goal = findGoal(await getTasks(w), uuid('1'));
  assert.equal(goal.objective, 'まだタスクが無い');
  assert.deepEqual(goal.tasks, []);
});

// ---------- 並び順 ----------

test('タイルは、待機中（追加が新しい順）→ 実行中 → 終わったもの（失敗・中断・pr_failed と完了を分けず、終わった時刻が新しい順。同じなら開始が新しい順）で並ぶ。ゴールの tasks もバラのタスクも同じ', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const G = uuid('1');
  w.goal(repo, G);
  // tasks.yaml の並びは、期待する順とも開始の順とも違う
  // c-old は開始が一番古いが、終わったのは一番新しい。開始の時刻で並べると最後に来る
  w.startedTask(repo, { name: 'c-old', goal_id: G, runs: [{ slug: '20261208-000000-c-old', startTime: day(8), endTime: day(10, '08:00:00'), updatedAt: day(10, '08:00:00') }] });
  w.startedTask(repo, { name: 'f-failed', goal_id: G, status: 'failed', runs: [{ slug: '20261209-050000-f-failed', status: 'failed', startTime: day(9, '05:00:00'), endTime: day(9, '06:00:00'), updatedAt: day(9, '06:00:00') }] });
  w.pendingTask(repo, { name: 'p-old', goal_id: G, created_at: day(10, '01:00:00') });
  w.startedTask(repo, { name: 'c-new', goal_id: G, runs: [{ slug: '20261210-050000-c-new', startTime: day(10, '05:00:00'), endTime: day(10, '06:00:00'), updatedAt: day(10, '06:00:00') }] });
  w.startedTask(repo, { name: 'running', goal_id: G, status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-030000-running', status: 'running', startTime: day(10, '03:00:00') }] });
  w.pendingTask(repo, { name: 'p-new', goal_id: G, created_at: day(10, '02:00:00') });
  // pr_failed は tasks.yaml にだけある状態（run の meta.json は completed）
  w.startedTask(repo, { name: 'f-pr', goal_id: G, status: 'pr_failed', runs: [{ slug: '20261210-040000-f-pr', startTime: day(10, '04:00:00'), endTime: day(10, '07:00:00'), updatedAt: day(10, '07:00:00') }] });
  // f-failed と終わった時刻が同じ。開始が古いので f-failed の後
  w.startedTask(repo, { name: 'c-tie', goal_id: G, runs: [{ slug: '20261207-000000-c-tie', startTime: day(7), endTime: day(9, '06:00:00'), updatedAt: day(9, '06:00:00') }] });
  w.startedTask(repo, { name: 'l-done', runs: [{ slug: '20261210-060000-l-done', startTime: day(10, '06:00:00'), endTime: day(10, '06:30:00'), updatedAt: day(10, '06:30:00') }] });
  // 中断した run は meta.endTime が書かれないので、最後に書かれた時刻（updatedAt）で並ぶ
  w.startedTask(repo, { name: 'l-failed', status: 'failed', runs: [{ slug: '20261201-000000-l-failed', status: 'interrupted', startTime: day(1), updatedAt: day(11) }] });
  w.pendingTask(repo, { name: 'l-waiting' });
  await w.start();
  const body = await getTasks(w);
  const tasks = findGoal(body, G).tasks;
  assert.deepEqual(labels(tasks), ['p-new', 'p-old', 'running', 'c-old', 'f-pr', 'c-new', 'f-failed', 'c-tie']);
  assert.deepEqual(tasks.map((x) => x.status), ['pending', 'pending', 'running', 'completed', 'pr_failed', 'completed', 'failed', 'completed']);
  assert.deepEqual(labels(body.loose), ['l-waiting', 'l-failed', 'l-done']);
});

test('マネージャーは、実行中のタスクがあるものが先、その中では一番新しいゴールの createdAt が新しい順。ゴールも、実行中のタスクがあるものが先、その中では createdAt が新しい順', async (t) => {
  const w = createWorld(t);
  // 名前の順・見つかる順（r1, r2, r3）と、期待する順（r3, r1, r2）が違う
  const r1 = w.repo('r1'), r2 = w.repo('r2'), r3 = w.repo('r3');
  // r1: 古いゴール（id の順では先）と新しいゴール。マネージャーの順は新しいほう（12/08）で決まる
  w.goal(r1, uuid('1'), { createdAt: day(1) });
  w.goal(r1, uuid('2'), { createdAt: day(8) });
  w.goal(r2, uuid('3'), { createdAt: day(5) });
  // r3: 実行中のタスクがあるゴール（b）は、createdAt が一番古くても先頭
  w.goal(r3, uuid('a'), { createdAt: day(9) });
  w.goal(r3, uuid('b'), { createdAt: day(2) });
  w.goal(r3, uuid('c'), { createdAt: day(3) });
  w.startedTask(r3, { name: 'running', goal_id: uuid('b'), status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-000000-running', status: 'running', startTime: day(10) }] });
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(body.managers.map((m) => m.key), [r3, r1, r2]);
  assert.deepEqual(body.managers[0].goals.map((g) => g.goalId), [uuid('b'), uuid('a'), uuid('c')]);
  assert.deepEqual(body.managers[1].goals.map((g) => g.goalId), [uuid('2'), uuid('1')]);
});

test('ゴールが全部「完了」のマネージャーは、終わっていないゴールのあるマネージャーより下。実行中のタスクがあるマネージャーは、そのゴールが「完了」でもその上', async (t) => {
  const w = createWorld(t);
  // 期待する順: r3（進行中のゴールに実行中のタスク。ゴールが r6 より新しい） → r6（全部完了だが、実行中のタスクがある）
  //   → r2（マージ待ちのゴールあり。日付が r4 より新しい） → r4（進行中のゴールあり） → r5（状態の読めないゴールは終わっていない側） → r1（全部完了。ゴールは一番新しい）
  const r1 = w.repo('r1'), r2 = w.repo('r2'), r3 = w.repo('r3'), r4 = w.repo('r4'), r5 = w.repo('r5'), r6 = w.repo('r6');
  const running = (repo, name, goalId) => w.startedTask(repo, { name, goal_id: goalId, status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-000000-' + name, status: 'running', startTime: day(10) }] });
  w.goal(r1, uuid('1'), { createdAt: day(9), status: 'completed' });
  w.goal(r1, uuid('2'), { createdAt: day(8), status: 'completed' });
  w.goal(r2, uuid('3'), { createdAt: day(6), status: 'awaiting_merge' });
  w.goal(r2, uuid('4'), { createdAt: day(7), status: 'completed' });
  w.goal(r3, uuid('5'), { createdAt: day(3) });
  running(r3, 'running', uuid('5'));
  w.goal(r4, uuid('6'), { createdAt: day(5) });
  w.goalFile(r5, uuid('7'), '{');
  w.goal(r6, uuid('8'), { createdAt: day(2), status: 'completed' });
  running(r6, 'rerun', uuid('8'));
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(body.managers.map((m) => m.key), [r3, r6, r2, r4, r5, r1]);
});

// ---------- やり直したタスク ----------

test('やり直したタスクは、run_slug の run の状態と runDir を持つタイルになり、同じ worktree の古い run は isOldRun のタイルとして同じゴールに入る（タスクの数には数えない）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const G = uuid('1');
  w.goal(repo, G);
  const { runDirs: [oldRun, newRun] } = w.startedTask(repo, { name: 'retried', goal_id: G, runs: [
    { slug: '20261209-000000-retried', status: 'failed', startTime: day(9) },
    { slug: '20261210-000000-retried', status: 'completed', startTime: day(10) },
  ] });
  await w.start();
  const body = await getTasks(w);
  const goal = findGoal(body, G);
  const current = goal.tasks.filter((x) => x.runDir === newRun), old = goal.tasks.filter((x) => x.runDir === oldRun);
  assert.equal(goal.tasks.length, 2);
  assert.equal(current.length, 1);
  assert.equal(current[0].status, 'completed');
  assert.ok(!current[0].isOldRun);
  assert.equal(old.length, 1);
  assert.equal(old[0].status, 'failed');
  assert.equal(old[0].isOldRun, true);
  assert.equal(goal.taskCount, 1);
  assert.equal(goal.doneCount, 1);
  assert.deepEqual(body.loose, []);
});

// ---------- run は完了・タスクは失敗 ----------

test('run が completed でタスクが failed のタイルは failed になり、件数・ゴールの完了した数も失敗の扱いになる。runDir・開始・更新の時刻は run の値のまま。ゴールの tasks もバラのタスクも同じ', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const G = uuid('1');
  w.goal(repo, G);
  // 並びは終わった時刻の順（失敗と完了を分けない）。対象のタスクだけ終わった時刻（run の updatedAt）が新しい
  const add = (prefix, goal_id) => {
    w.startedTask(repo, { name: prefix + '-done', goal_id, runs: [{ slug: `20261208-000000-${prefix}-done`, startTime: day(8) }] });
    w.startedTask(repo, { name: prefix + '-run-failed', goal_id, status: 'failed', runs: [{ slug: `20261203-000000-${prefix}-run-failed`, status: 'failed', startTime: day(3) }] });
    return w.startedTask(repo, { name: prefix + '-task-failed', goal_id, status: 'failed', runs: [{ slug: `20261205-000000-${prefix}-task-failed`, status: 'completed', startTime: day(5), updatedAt: day(5, '00:10:00') }] }).runDirs[0];
  };
  const goalRunDir = add('g', G);
  const looseRunDir = add('l');
  await w.start();
  const body = await getTasks(w);
  const goal = findGoal(body, G);
  for (const [prefix, tiles, runDir] of [['g', goal.tasks, goalRunDir], ['l', body.loose, looseRunDir]]) {
    assert.deepEqual(tiles.map((x) => [x.label, x.status, x.group]), [
      [prefix + '-task-failed', 'failed', 'failed'],
      [prefix + '-done', 'completed', 'completed'],
      [prefix + '-run-failed', 'failed', 'failed'],
    ]);
    assert.deepEqual([tiles[0].runDir, tiles[0].startTime, tiles[0].updatedAt], [runDir, day(5), day(5, '00:10:00')]);
  }
  assert.equal(goal.taskCount, 3);
  assert.equal(goal.doneCount, 1);
  assert.deepEqual(countsOf(body), { all: 6, pending: 0, running: 0, failed: 4, interrupted: 0, completed: 2 });
});

test('タスクが failed でも、やり直す前の古い run のタイルは meta.json の completed のままで、完了に数える', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const G = uuid('1');
  w.goal(repo, G);
  const { runDirs: [oldRun, newRun] } = w.startedTask(repo, { name: 'retried', goal_id: G, status: 'failed', runs: [
    { slug: '20261209-000000-retried', status: 'completed', startTime: day(9) },
    { slug: '20261210-000000-retried', status: 'completed', startTime: day(10) },
  ] });
  await w.start();
  const body = await getTasks(w);
  const goal = findGoal(body, G);
  assert.deepEqual(goal.tasks.map((x) => [x.runDir, x.status, x.isOldRun]), [[newRun, 'failed', false], [oldRun, 'completed', true]]);
  assert.equal(goal.taskCount, 1);
  assert.equal(goal.doneCount, 0);
  assert.deepEqual(countsOf(body), { all: 2, pending: 0, running: 0, failed: 1, interrupted: 0, completed: 1 });
});

test('run が完了していなければ、タスクが failed でもタイルは run の状態（aborted・中断）のまま', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.startedTask(repo, { name: 'aborted', status: 'failed', runs: [{ slug: '20261201-000000-aborted', status: 'aborted' }] });
  // worktree の run は、タスクが実行中でなければ running を中断と読む
  w.startedTask(repo, { name: 'interrupted', status: 'failed', runs: [{ slug: '20261202-000000-interrupted', status: 'running' }] });
  // worktree_path の無いタスクの run も、タスクが実行中でなければ中断と読む
  w.run(repo, '20261203-000000-running', { status: 'running' });
  w.task(repo, { name: 'running', status: 'failed', run_slug: '20261203-000000-running', created_at: day(1), started_at: day(3), completed_at: day(3, '00:10:00'), owner_pid: 'null' });
  await w.start();
  const { loose } = await getTasks(w);
  assert.deepEqual(loose.map((x) => [x.label, x.status]).sort(), [['aborted', 'aborted'], ['interrupted', 'interrupted'], ['running', 'interrupted']]);
});

// ---------- 件数 ----------

test('状態の分類（group）は、completed のゴールの中のタイルと古い run にも付き、exceeded・pr_failed・aborted は失敗、中断は中断になる', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const dead = await deadPid();
  const DONE = uuid('1'), OPEN = uuid('2');
  // 画面ではたたまれる、completed のゴール: 完了 1
  w.goal(repo, DONE, { status: 'completed' });
  w.startedTask(repo, { name: 'in-done-goal', goal_id: DONE, runs: [{ slug: '20261201-000000-in-done-goal' }] });
  // 進行中のゴール: 待機中 1・実行中 1・失敗 2（run が見つからない exceeded と、やり直したタスクの古い run）・完了 1
  w.goal(repo, OPEN);
  w.pendingTask(repo, { name: 'waiting', goal_id: OPEN });
  w.startedTask(repo, { name: 'running', goal_id: OPEN, status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-000000-running', status: 'running' }] });
  w.task(repo, { goal_id: OPEN, name: 'exceeded', status: 'exceeded', created_at: day(1), started_at: day(2), completed_at: day(2, '00:10:00'), owner_pid: 'null' });
  w.startedTask(repo, { name: 'retried', goal_id: OPEN, runs: [{ slug: '20261209-000000-retried', status: 'failed' }, { slug: '20261210-000000-retried' }] });
  // バラ: 失敗 2（pr_failed・aborted の run）・中断 1（owner_pid が終了済み）・完了 2
  w.startedTask(repo, { name: 'pr-failed', status: 'pr_failed', runs: [{ slug: '20261203-000000-pr-failed' }] });
  w.run(repo, '20261204-000000-aborted', { status: 'aborted' });
  w.startedTask(repo, { name: 'interrupted', status: 'running', owner_pid: dead, runs: [{ slug: '20261205-000000-interrupted', status: 'running' }] });
  w.run(repo, '20261206-000000-direct');
  w.startedTask(repo, { name: 'loose-done', runs: [{ slug: '20261207-000000-loose-done' }] });
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(countsOf(body), { all: 11, pending: 1, running: 1, failed: 4, interrupted: 1, completed: 4 });
  // 件数だけでは、1件ずつの待機中と実行中が入れ替わっても分からない
  const statusesOf = (group) => allTiles(body).filter((x) => x.group === group).map((x) => x.status).sort();
  assert.deepEqual(statusesOf('pending'), ['pending']);
  assert.deepEqual(statusesOf('running'), ['running']);
  assert.deepEqual(statusesOf('failed'), ['aborted', 'exceeded', 'failed', 'pr_failed']);
  assert.deepEqual(statusesOf('interrupted'), ['interrupted']);
  assert.equal(allTiles(body).length, 11);
});

// ---------- 全件 ----------

test('run が 21件以上あっても、新しい 20件に絞らず、見つかったすべての run を返す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const runs = Array.from({ length: 25 }, (_, i) => w.run(repo, `202612${String(i + 1).padStart(2, '0')}-000000-run-${i + 1}`, { startTime: day(i + 1), updatedAt: day(i + 1, '00:10:00') }));
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(body.loose.map((x) => x.runDir).sort(), [...runs].sort());
  assert.equal(countsOf(body).all, 25);
  assert.equal(countsOf(body).completed, 25);
});

// ---------- 読むだけ ----------

test('/api/tasks は読むだけ: takt の設定ディレクトリ・リポジトリの .takt/・ダッシュボードのデータ置き場（routing/ の控え）のどこにもファイルを作らない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.workspace(WS_ID, { id: WS_ID, name: 'ws', repositoryDirectories: [repo] });
  w.goal(repo, uuid('1'));
  w.pendingTask(repo, { name: 'waiting', goal_id: uuid('1') });
  w.startedTask(repo, { name: 'running', goal_id: uuid('1'), status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-000000-running', status: 'running' }] });
  w.run(repo, '20261201-000000-direct');
  w.uiRun('proj-1', repo, '20261202-000000-from-ui');
  await w.start();
  const before = w.files();
  const body = await getTasks(w);
  await getTasks(w);
  assert.equal(countsOf(body).all, 4); // run を読んだ応答であること（空の応答なら書き込まないのは当然なので）
  assert.deepEqual(w.files(), before);
  assert.equal(fs.existsSync(path.join(w.home, '.config', 'takt-dashboard')), false);
});

// ---------- 実行中の行のいまの step ----------

// takt 0.79.0 の step_start。入れ子のワークフローでは、stack の 1つ目が最上位の step、2つ目が呼ばれた側の step になる
const nestedStart = (top, sub, iteration) => JSON.stringify({ type: 'step_start', step: sub, workflow: 'core', iteration, timestamp: day(10),
  stack: [{ workflow: 'devwf', step: top, kind: 'workflow_call' }, { workflow: 'core', step: sub, kind: 'agent' }] }) + '\n';
const logFile = (runDir, text, name = 'run.jsonl') => { fs.mkdirSync(path.join(runDir, 'logs'), { recursive: true }); fs.appendFileSync(path.join(runDir, 'logs', name), text); };
const stepOf = async (w) => (await getTasks(w)).loose[0].step;

test('実行中のタイルの step は、meta.currentStep（最上位の step の develop）ではなく、ログの最後の step_start の呼ばれた側の step になり、ログが書き足されると進む', async (t) => {
  const w = createWorld(t);
  const run = w.run(w.repo('alpha'), '20261210-000000-nested', { status: 'running', currentStep: 'develop' });
  await w.start();
  assert.equal(await stepOf(w), 'develop', 'ログがまだ無い run は meta.currentStep');
  logFile(run, nestedStart('develop', 'plan', 1));
  assert.equal(await stepOf(w), 'plan');
  // 書きかけの行（日本語の途中のバイトで切れることもある）は読まず、書き終わったら読む
  const line = Buffer.from(nestedStart('develop', '実装', 2)), cut = line.indexOf(Buffer.from('実')) + 1;
  logFile(run, line.subarray(0, cut));
  assert.equal(await stepOf(w), 'plan');
  logFile(run, line.subarray(cut));
  assert.equal(await stepOf(w), '実装');
  logFile(run, JSON.stringify({ type: 'phase_start', step: '実装', iteration: 2 }) + '\n壊れた step_start の行\n');
  assert.equal(await stepOf(w), '実装', 'step_start の無い書き足しでは変わらない');
  logFile(run, nestedStart('develop', 'review', 3), 'z-next.jsonl');
  assert.equal(await stepOf(w), 'review', 'ログが複数あるときは、名前の順で最後のもの');
});

test('ログが短く・同じ長さで書き直されたら、初めから読み直す', async (t) => {
  const w = createWorld(t);
  const run = w.run(w.repo('alpha'), '20261210-000000-rewrite', { status: 'running', currentStep: 'develop' });
  logFile(run, nestedStart('develop', 'plan', 1) + nestedStart('develop', 'review', 2));
  await w.start();
  assert.equal(await stepOf(w), 'review');
  const file = path.join(run, 'logs', 'run.jsonl');
  fs.writeFileSync(file, nestedStart('develop', 'plan', 1));
  assert.equal(await stepOf(w), 'plan');
  fs.writeFileSync(file, nestedStart('develop', 'test', 1));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000)); // 時刻の粗いファイルシステムでも、更新の時刻が変わるように
  assert.equal(await stepOf(w), 'test');
});

test('実行中のタイルの step は、run の詳細の stepName と同じになる（呼び出し先が引数の step は、詳細と同じく最上位の step の名前）。一覧だけでは控えを作らない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  fs.mkdirSync(path.join(repo, '.takt', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.takt', 'workflows', 'devwf.yaml'), 'name: devwf\nsteps:\n  - name: develop\n    kind: workflow_call\n    call: core\n  - name: fix\n    kind: workflow_call\n    call: { $param: fixer }\n');
  fs.writeFileSync(path.join(repo, '.takt', 'workflows', 'core.yaml'), 'name: core\nsteps:\n  - name: plan\n  - name: review\n');
  const run = w.run(repo, '20261210-000000-param', { status: 'running', workflow: 'devwf', currentStep: 'develop' });
  await w.start();
  for (const [top, sub, expected] of [['develop', 'review', 'review'], ['fix', 'x', 'fix']]) {
    logFile(run, nestedStart(top, sub, 1));
    assert.equal(await stepOf(w), expected);
  }
  assert.equal(fs.existsSync(path.join(w.home, '.config', 'takt-dashboard')), false);
  const detail = await (await fetch(w.server.base + '/api/state?run=' + encodeURIComponent(run))).json();
  assert.equal(detail.active.stepName, 'fix');
});

test('一覧で読んだ後に workflow の yaml が変わり、run の詳細が控えを作ったら、一覧も控えの区切りに合わせる', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha'), dir = path.join(repo, '.takt', 'workflows');
  fs.mkdirSync(dir, { recursive: true });
  const writeWorkflow = (call) => fs.writeFileSync(path.join(dir, 'devwf.yaml'), 'name: devwf\nsteps:\n  - name: develop\n    kind: workflow_call\n    call: ' + call + '\n');
  writeWorkflow('core');
  fs.writeFileSync(path.join(dir, 'core.yaml'), 'name: core\nsteps:\n  - name: plan\n  - name: review\n');
  const run = w.run(repo, '20261210-000000-late-snap', { status: 'running', workflow: 'devwf', currentStep: 'develop' });
  logFile(run, nestedStart('develop', 'review', 1));
  await w.start();
  assert.equal(await stepOf(w), 'review');
  writeWorkflow('{ $param: fixer }');
  const detail = await (await fetch(w.server.base + '/api/state?run=' + encodeURIComponent(run))).json();
  assert.equal(detail.active.stepName, 'develop');
  assert.equal(await stepOf(w), 'develop');
});

test('控えの stepSegments が壊れていても一覧は出て、その run の step は meta.currentStep になる', async (t) => {
  const w = createWorld(t);
  const run = w.run(w.repo('alpha'), '20261210-000000-broken-snap', { status: 'running', currentStep: 'develop' });
  logFile(run, nestedStart('develop', 'review', 1));
  const dir = path.join(w.home, '.config', 'takt-dashboard', 'routing');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, path.basename(run) + '.json'), JSON.stringify({ stepSegments: [null] }));
  await w.start();
  assert.equal(await stepOf(w), 'develop');
});

test('worktree の無いタスクの run は、owner_pid が生きていれば実行中、終了していれば中断になる', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  for (const [name, pid] of [['alive', process.pid], ['dead', await deadPid()]]) {
    w.run(repo, '20261203-000000-' + name, { status: 'running' });
    w.task(repo, { name, status: 'running', run_slug: '20261203-000000-' + name, created_at: day(1), started_at: day(3), completed_at: 'null', owner_pid: pid });
  }
  await w.start();
  const { loose } = await getTasks(w);
  assert.deepEqual(loose.map((x) => [x.label, x.status]).sort(), [['alive', 'running'], ['dead', 'interrupted']]);
});

test('リモートワーカーで実行中のタスク（owner_pid が null・run_slug が remote-…）は、中断ではなく実行中のタイルになる', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.task(repo, { name: 'remote', status: 'running', run_slug: 'remote-' + uuid('1'), created_at: day(1), started_at: day(3), completed_at: 'null', owner_pid: 'null' });
  await w.start();
  const body = await getTasks(w);
  assert.deepEqual(body.loose.map((x) => [x.label, x.status, x.runDir]), [['remote', 'running', null]]);
  assert.equal(countsOf(body).running, 1);
});

test('clone-meta の clonePath が文字列でなくても、一覧は出る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  fs.mkdirSync(path.join(repo, '.takt', 'clone-meta'));
  fs.writeFileSync(path.join(repo, '.takt', 'clone-meta', 'x.json'), JSON.stringify({ clonePath: 5 }));
  w.pendingTask(repo, { name: 'p' });
  await w.start();
  assert.deepEqual((await getTasks(w)).loose.map((x) => x.label), ['p']);
});

test('待機中に戻したタスク（run_slug・worktree_path が残る）は、run の無い待機中のタイルになり、前の run は古い run として 1枚ずつ入る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const { runDirs } = w.startedTask(repo, { name: 'requeued', status: 'pending', runs: [{ slug: '20261201-000000-a', status: 'failed' }] });
  await w.start();
  const { loose } = await (await fetch(w.server.base + '/api/tasks')).json();
  assert.deepEqual(loose.map((x) => [x.status, x.runDir, x.isOldRun]), [['pending', null, false], ['failed', runDirs[0], true]]);
});

test('終わったタスクと実行中のタスクが同じ worktree を使うとき、run の状態は run_slug の一致するタスクで決まる（一覧も run の詳細も）。実行を始めた直後で run_slug が無くても同じ', async (t) => {
  const dead = await deadPid();
  for (const [name, owner_pid, hasSlug, expected] of [['生きている', process.pid, true, 'running'], ['生きている・run_slug なし', process.pid, false, 'running'], ['終了済み', dead, true, 'interrupted']]) {
    const w = createWorld(t);
    const repo = w.repo('alpha');
    const { worktree } = w.startedTask(repo, { name: 'done', runs: [{ slug: '20261201-000000-done' }] });
    const runDir = w.run(worktree, '20261202-000000-next', { status: 'running', startTime: day(2) });
    w.task(repo, { name: 'next', status: 'running', run_slug: hasSlug ? '20261202-000000-next' : undefined, worktree_path: worktree, created_at: day(2), started_at: day(2), completed_at: 'null', owner_pid });
    await w.start();
    const body = await getTasks(w);
    assert.deepEqual(body.loose.map((x) => [x.label, x.status]), [['next', expected], ['done', 'completed']], name);
    const state = await (await fetch(w.server.base + '/api/state?run=' + encodeURIComponent(runDir))).json();
    assert.equal(state.active.meta.status, expected, name);
    if (hasSlug) assert.equal(state.currentTask.name, 'next', name);
    assert.equal(state.runs.find((r) => r.runDir === runDir).status, expected, name);
  }
});
