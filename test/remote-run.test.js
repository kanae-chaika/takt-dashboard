import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDetail, openList } from './open-page.js';
import { createWorld } from './task-list-world.js';

const REMOTE_A = 'remote-00000000-0000-4000-8000-000000000001';
const REMOTE_B = 'remote-00000000-0000-4000-8000-000000000002';

function remoteTask(world, repo, { slug, name, summary, status }) {
  const raw = `  - branch: takt/${slug}
    name: ${name}
    status: ${status}
    run_slug: ${slug}
    worker_name: cloud-1
    owner_pid: null
    summary: ${summary}`;
  world.taskBlock(repo, raw);
  return { slug, name, summary, raw };
}

async function getRunState(world, runDir) {
  const response = await fetch(world.server.base + '/api/state?run=' + encodeURIComponent(runDir));
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.active?.runDir, runDir);
  return state;
}

function assertRemoteTask(state, expected) {
  const task = state.currentTask;
  assert.ok(task, expected.slug + ' に対応するタスクがない');
  assert.equal(task.run_slug, expected.slug);
  assert.equal(task.name, expected.name);
  assert.equal(task.summary, expected.summary);
  assert.equal(task.raw.trimEnd(), expected.raw);
}

test('実行中のリモート run にタイトルとキューが出て、PID が null でも実行中のまま', async (t) => {
  const world = createWorld(t);
  const repo = world.repo('project');
  const runDir = world.run(repo, REMOTE_A, { status: 'running' });
  const task = remoteTask(world, repo, { slug: REMOTE_A, name: 'remote-task', summary: '実行中のリモートタスク', status: 'running' });
  await world.start();

  const state = await getRunState(world, runDir);
  const run = state.runs.find((r) => r.runDir === runDir);
  assert.equal(state.active.meta.status, 'running');
  assert.equal(run?.status, 'running');
  assertRemoteTask(state, task);
  assert.equal(state.currentTask.status, 'running');
  assert.equal(run.label, task.summary);
});

test('完了したリモート run にタイトルとキューが出る', async (t) => {
  const world = createWorld(t);
  const repo = world.repo('project');
  const runDir = world.run(repo, REMOTE_A, { status: 'completed' });
  const task = remoteTask(world, repo, { slug: REMOTE_A, name: 'remote-task', summary: '完了したリモートタスク', status: 'completed' });
  await world.start();

  const state = await getRunState(world, runDir);
  assertRemoteTask(state, task);
  assert.equal(state.runs.find((r) => r.runDir === runDir)?.label, task.summary);
});

test('同じリポジトリにあるリモート run は同名のタスクでも slug ごとにタイトルとキューが対応する', async (t) => {
  const world = createWorld(t);
  const repo = world.repo('project');
  const firstRun = world.run(repo, REMOTE_A);
  const secondRun = world.run(repo, REMOTE_B);
  const firstTask = remoteTask(world, repo, { slug: REMOTE_A, name: 'remote-task', summary: '最初のリモートタスク', status: 'completed' });
  const secondTask = remoteTask(world, repo, { slug: REMOTE_B, name: 'remote-task', summary: '次のリモートタスク', status: 'completed' });
  await world.start();

  for (const [runDir, task] of [[firstRun, firstTask], [secondRun, secondTask]]) {
    const state = await getRunState(world, runDir);
    assert.deepEqual(
      [firstRun, secondRun].map((dir) => state.runs.find((r) => r.runDir === dir)?.label),
      [firstTask.summary, secondTask.summary],
    );
    assertRemoteTask(state, task);
  }
});

for (const [condition, localTask] of [
  ['パスのない候補だけの場合', null],
  ['リポジトリ本体に完了済みの別タスクがある場合', { name: 'finished-local', status: 'completed', run_slug: '20261201-000000-local' }],
  ['リポジトリ本体に開始直後の別タスクがある場合', { name: 'starting-local', status: 'running', owner_pid: process.pid }],
]) {
  test(`一致する slug のないリモート run に別タスクを表示せず中断にする（${condition}）`, async (t) => {
    const world = createWorld(t);
    const repo = world.repo('project');
    const runDir = world.run(repo, REMOTE_B, { status: 'running' });
    remoteTask(world, repo, { slug: REMOTE_A, name: 'other-task', summary: '別のリモートタスク', status: 'completed' });
    world.task(repo, { name: 'starting-task', status: 'running', owner_pid: process.pid });
    if (localTask) world.task(repo, { ...localTask, worktree_path: repo });
    await world.start();

    const state = await getRunState(world, runDir);
    const run = state.runs.find((r) => r.runDir === runDir);
    assert.deepEqual(
      { task: state.currentTask, label: run?.label, activeStatus: state.active.meta.status, runStatus: run?.status },
      { task: null, label: null, activeStatus: 'interrupted', runStatus: 'interrupted' },
    );
  });
}

test('ローカル run は一致する worktree のタスクから従来の優先順でタイトルとキューを選ぶ', async (t) => {
  const world = createWorld(t);
  const repo = world.repo('project');
  const worktree = path.join(world.root, 'local-worktree');
  const exactSlug = '20261201-000000-exact';
  const exactRun = world.run(worktree, exactSlug, { status: 'running' });
  const startingRun = world.run(worktree, '20261201-000001-starting', { status: 'running' });
  const oldRun = world.run(worktree, '20261201-000002-old');
  world.task(repo, { name: 'other-worktree', status: 'completed', run_slug: exactSlug, worktree_path: path.join(world.root, 'other-worktree') });
  world.task(repo, { name: 'first-local', status: 'completed', run_slug: '20261201-000003-first', worktree_path: worktree });
  world.task(repo, { name: 'starting-local', status: 'running', owner_pid: process.pid, worktree_path: worktree });
  world.task(repo, { name: 'exact-local', status: 'running', run_slug: exactSlug, owner_pid: process.pid, worktree_path: worktree });
  await world.start();

  for (const [runDir, name] of [[exactRun, 'exact-local'], [startingRun, 'starting-local'], [oldRun, 'first-local']]) {
    const state = await getRunState(world, runDir);
    assert.equal(state.currentTask?.name, name, runDir);
    assert.equal(state.currentTask.worktree_path, worktree, runDir);
    assert.equal(state.runs.find((r) => r.runDir === runDir)?.label, name, runDir);
  }
});

// ---------- やり直したタスクの前の run（Issue #92） ----------
// takt はやり直すとタスクの run_slug を新しい run に書き換え、止まった run の meta.json は running のまま残す（takt 0.83.0 の実際のファイルで確認）

const REMOTE_C = 'remote-00000000-0000-4000-8000-000000000003';
const REMOTE_D = 'remote-00000000-0000-4000-8000-000000000004';
const at = (hour) => ({ startTime: `2026-12-01T0${hour}:00:00.000Z`, updatedAt: `2026-12-01T0${hour}:30:00.000Z` });
const retriedTask = (fields) => ({ name: 'retried', owner_pid: 'null', summary: 'やり直したタスク', ...fields });
// takt が run の meta.json の task に書く文の形（takt 0.83.0 の dist/features/tasks/taskRetryRunSelection.js の matchesTask が読む形）
const taskText = (dir) => `Task: やり直したタスク\nTask directory: ${dir}\n\nImplement using only the files in the task directory.`;

async function getJson(world, url) {
  const response = await fetch(world.server.base + url);
  assert.equal(response.status, 200);
  return response.json();
}
// 一覧の行を [run の slug, 状態, 前の run か, タイトル] にする
const rowsOf = (tiles) => tiles.map((x) => [x.slug, x.status, x.isOldRun, x.label]).sort((a, b) => a[0].localeCompare(b[0]));

test('やり直したリモートのタスクの前の run は、source_run_slug をたどって同じタスクの中断した run になり、「直近の run」で開かない', async (t) => {
  const world = createWorld(t);
  const repo = world.repo('project');
  const goalId = '11111111-1111-4111-8111-111111111111';
  world.goal(repo, goalId);
  const oldest = world.run(repo, REMOTE_A, { status: 'running', ...at(1) });
  const middle = world.run(repo, REMOTE_B, { status: 'running', ...at(2), source_run_slug: REMOTE_A, resume_mode: 'requeue' });
  const latest = world.run(repo, REMOTE_C, { ...at(3), source_run_slug: REMOTE_B, resume_mode: 'requeue' });
  world.task(repo, { goal_id: goalId, ...retriedTask({ status: 'completed', run_slug: REMOTE_C, source_run_slug: REMOTE_B, branch: 'takt/' + REMOTE_C }) });
  await world.start();

  const list = await getJson(world, '/api/tasks');
  assert.deepEqual(list.loose, []);
  assert.deepEqual(rowsOf(list.managers[0].goals[0].tasks), [
    [REMOTE_A, 'interrupted', true, 'やり直したタスク'],
    [REMOTE_B, 'interrupted', true, 'やり直したタスク'],
    [REMOTE_C, 'completed', false, 'やり直したタスク'],
  ]);
  assert.equal((await getJson(world, '/api/state')).active.runDir, latest);
  assert.equal((await getRunState(world, latest)).currentTask.branch, 'takt/' + REMOTE_C);
  for (const runDir of [oldest, middle]) {
    const state = await getRunState(world, runDir);
    const run = state.runs.find((r) => r.runDir === runDir);
    assert.deepEqual([state.active.meta.status, run.status, run.label, state.currentTask?.name], ['interrupted', 'interrupted', 'やり直したタスク', 'retried']);
    assert.ok(state.manager, '一覧でゴールに入る run なのに、マネージャーが無い');
    assert.equal(state.currentTask.branch, '', '前の run に、新しい run のブランチを出さない');
    // 照合にだけ使う項目は応答に出さない
    assert.ok(!('source_run_slug' in state.currentTask) && !('task_dir' in state.currentTask));
  }
});

for (const [condition, task, isRunning] of [
  ['やり直しが実行中', { status: 'running', run_slug: REMOTE_B, source_run_slug: REMOTE_A }, true],
  ['やり直しを待っている（run_slug が無い）', { status: 'pending', source_run_slug: REMOTE_A }, false],
  ['手元でやり直した直後（run_slug がまだ無い）', { status: 'running', source_run_slug: REMOTE_A, owner_pid: process.pid }, false],
]) {
  test(`前のリモートの run は中断になり、実行中のリモートの run は実行中のまま（${condition}）`, async (t) => {
    const world = createWorld(t);
    const repo = world.repo('project');
    const oldRun = world.run(repo, REMOTE_A, { status: 'running', ...at(2) });
    // 更新が前の run より古くても、実行中の run が「直近の run」になる
    const newRun = isRunning ? world.run(repo, REMOTE_B, { status: 'running', ...at(1), source_run_slug: REMOTE_A }) : null;
    world.task(repo, retriedTask(task));
    await world.start();

    const { loose } = await getJson(world, '/api/tasks');
    assert.deepEqual(loose.filter((x) => x.isOldRun).map((x) => [x.runDir, x.status, x.label]), [[oldRun, 'interrupted', 'やり直したタスク']]);
    assert.deepEqual(loose.filter((x) => !x.isOldRun).map((x) => [x.runDir, x.status]), [[newRun, task.status]]);
    assert.equal((await getRunState(world, oldRun)).active.meta.status, 'interrupted');
    if (newRun) {
      assert.equal((await getRunState(world, newRun)).active.meta.status, 'running');
      assert.equal((await getJson(world, '/api/state')).active.runDir, newRun);
    }
  });
}

test('source_run_slug が消えていても、指示書のディレクトリが同じリモートの run は同じタスクの前の run になる。別のタスクの run は結びつけず、中断にする', async (t) => {
  const world = createWorld(t);
  const repo = world.repo('project');
  world.run(repo, REMOTE_A, { status: 'running', task: taskText('20261201-000000-retried') });
  world.run(repo, REMOTE_B, { status: 'completed', task: taskText('20261201-000000-retried') });
  world.run(repo, REMOTE_C, { status: 'running', task: taskText('20261201-000000-other') });
  world.run(repo, REMOTE_D, { status: 'running', task: { broken: true } });
  world.task(repo, retriedTask({ status: 'completed', run_slug: REMOTE_B, task_dir: '.takt/tasks/20261201-000000-retried' }));
  await world.start();

  assert.deepEqual(rowsOf((await getJson(world, '/api/tasks')).loose), [
    [REMOTE_A, 'interrupted', true, 'やり直したタスク'],
    [REMOTE_B, 'completed', false, 'やり直したタスク'],
    [REMOTE_C, 'interrupted', false, 'やり直したタスク'],
    [REMOTE_D, 'interrupted', false, null],
  ]);
});

test('source_run_slug が循環していても・途中の run の記録が無くても・値の形が違っても、応答が返る', async (t) => {
  const world = createWorld(t);
  const repo = world.repo('project');
  // 循環: A → B → A
  world.run(repo, REMOTE_A, { status: 'running', source_run_slug: REMOTE_B });
  world.run(repo, REMOTE_B, { source_run_slug: REMOTE_A });
  world.task(repo, retriedTask({ status: 'completed', run_slug: REMOTE_B, source_run_slug: REMOTE_A }));
  // C の元の run は記録が無い。D の値は、文字列でない・runs の外を指す
  world.run(repo, REMOTE_C, { source_run_slug: 'remote-missing' });
  world.task(repo, { name: 'missing', status: 'completed', run_slug: REMOTE_C, source_run_slug: 'remote-missing' });
  world.run(repo, REMOTE_D, { source_run_slug: 5 });
  world.task(repo, { name: 'broken', status: 'completed', run_slug: REMOTE_D, source_run_slug: 'remote-/../../..' });
  await world.start();

  assert.deepEqual(rowsOf((await getJson(world, '/api/tasks')).loose), [
    [REMOTE_A, 'interrupted', true, 'やり直したタスク'],
    [REMOTE_B, 'completed', false, 'やり直したタスク'],
    [REMOTE_C, 'completed', false, 'missing'],
    [REMOTE_D, 'completed', false, 'broken'],
  ]);
  await getJson(world, '/api/state');
});

test('ローカルの run は、source_run_slug や指示書のディレクトリが一致しても、今までどおり結びつけない', async (t) => {
  const world = createWorld(t);
  const repo = world.repo('project');
  const slugs = ['20261201-000000-old', '20261201-000001-new'];
  world.run(repo, slugs[0], { status: 'running', task: taskText('20261201-000000-retried') });
  world.run(repo, slugs[1], { source_run_slug: slugs[0] });
  world.task(repo, retriedTask({ status: 'completed', run_slug: slugs[1], source_run_slug: slugs[0], task_dir: '.takt/tasks/20261201-000000-retried' }));
  await world.start();

  assert.deepEqual(rowsOf((await getJson(world, '/api/tasks')).loose), [
    [slugs[0], 'running', false, null],
    [slugs[1], 'completed', false, 'やり直したタスク'],
  ]);
});

// ---------- タスクがtasks.yamlから無くなったrun（Issue #106） ----------

const ORPHAN_TITLE = '#11・#16・#14 年間推移試算表の印刷';
const ORPHAN_TASK = `Task: # ${ORPHAN_TITLE}\nTask directory: 20261231-140714-x\n\nImplement using only the files in the task directory.`;
const OTHER_TASK = `tasks:\n  - name: other\n    status: completed\n    run_slug: ${REMOTE_D}\n    summary: 別のタスク\n`;
const tasksYaml = (repo) => path.join(repo, '.takt', 'tasks.yaml');
const bigText = (page) => page.app.querySelector('#tasksec .big').textContent;
const optionText = (page, runDir) => page.document.getElementById('runsel').querySelectorAll('option').find((o) => o.getAttribute('value') === runDir)?.textContent;
const rowTitle = (page) => page.app.querySelector('.trow .tt').textContent;

test('タスクが tasks.yaml に無いリモートの run は、一覧・詳細・プルダウンのどこでも中断になり、meta.task のタイトルが付く', async (t) => {
  const world = createWorld(t), repo = world.repo('project');
  const runDir = world.run(repo, REMOTE_A, { status: 'running', ...at(1), task: ORPHAN_TASK });
  fs.writeFileSync(tasksYaml(repo), OTHER_TASK);
  await world.start();

  const row = (await getJson(world, '/api/tasks')).loose.find((x) => x.runDir === runDir);
  assert.deepEqual([row.status, row.label], ['interrupted', ORPHAN_TITLE]);
  const state = await getRunState(world, runDir), run = state.runs.find((r) => r.runDir === runDir);
  assert.deepEqual([state.active.meta.status, state.active.label], ['interrupted', ORPHAN_TITLE]);
  assert.deepEqual([run.status, run.label], ['interrupted', ORPHAN_TITLE]);
  assert.equal(state.currentTask, null);

  assert.equal(rowTitle(await openList(world, '?tab=loose&filter=interrupted')), ORPHAN_TITLE);
});

test('開いている詳細の画面でも、タスクが tasks.yaml から消えると中断に変わり、経過時間が止まる', async (t) => {
  const world = createWorld(t), repo = world.repo('project');
  const runDir = world.run(repo, REMOTE_A, { status: 'running', ...at(1), task: ORPHAN_TASK });
  remoteTask(world, repo, { slug: REMOTE_A, name: 'remote-task', summary: '実行中のリモートタスク', status: 'running' });
  await world.start();

  const page = await openDetail(world, runDir), section = () => page.app.querySelector('#tasksec').textContent;
  assert.equal(bigText(page), '実行中のリモートタスク');
  assert.match(section(), /経過時間/);

  fs.writeFileSync(tasksYaml(repo), OTHER_TASK);
  await page.document.ctx.tick();
  assert.equal(bigText(page), ORPHAN_TITLE);
  assert.ok(page.app.querySelector('#tasksec .badge.b-interrupted'));
  assert.match(section(), /所要時間/);
  assert.doesNotMatch(section(), /経過時間/);
  // 最後の更新までの30分。開いた時刻までの時間にすると、開くたびに増える
  assert.match(page.document.getElementById('elapsed').textContent, /^30分/);
  assert.ok(optionText(page, runDir).includes('中断 ' + ORPHAN_TITLE));
});

for (const [condition, retried] of [
  ['source_run_slug がある', { source_run_slug: REMOTE_A }],
  ['source_run_slug が無く、指示書のディレクトリが同じ', {}],
]) {
  test(`タスクが tasks.yaml から無くなっても、止まってやり直したリモートの run は件数に入れない（${condition}）`, async (t) => {
    const world = createWorld(t), repo = world.repo('project');
    world.run(repo, REMOTE_A, { status: 'running', ...at(1), task: ORPHAN_TASK });
    world.run(repo, REMOTE_B, { status: 'completed', ...at(2), task: ORPHAN_TASK, ...retried });
    fs.writeFileSync(tasksYaml(repo), 'tasks: []\n');
    await world.start();

    assert.deepEqual(rowsOf((await getJson(world, '/api/tasks')).loose), [
      [REMOTE_A, 'interrupted', true, ORPHAN_TITLE],
      [REMOTE_B, 'completed', false, ORPHAN_TITLE],
    ]);
  });
}

test('タスクが tasks.yaml から無くなっても、手元で再開した元のリモートの run は件数に入れない', async (t) => {
  const world = createWorld(t), repo = world.repo('project'), localSlug = '20261201-000000-local';
  world.run(repo, REMOTE_A, { status: 'running', ...at(1), task: ORPHAN_TASK });
  world.run(repo, localSlug, { status: 'completed', ...at(2), source_run_slug: REMOTE_A });
  fs.writeFileSync(tasksYaml(repo), 'tasks: []\n');
  await world.start();

  const { loose } = await getJson(world, '/api/tasks');
  assert.deepEqual(rowsOf(loose).map(([slug, status, isOldRun]) => [slug, status, isOldRun]), [
    [localSlug, 'completed', false],
    [REMOTE_A, 'interrupted', true],
  ]);
});

for (const [condition, other] of [
  ['更新が古くても、実行中の run を開く', { hour: 1, status: 'running' }],
  ['実行中の run が無ければ、最後に更新された run を開く', { hour: 3, status: 'completed' }],
]) {
  test(`run を指定せずに開いたとき、タスクが無いリモートの run を先に選ばない（${condition}）`, async (t) => {
    const world = createWorld(t), repo = world.repo('project');
    world.run(repo, REMOTE_A, { status: 'running', ...at(2), task: ORPHAN_TASK });
    const expected = world.run(repo, REMOTE_B, { status: other.status, ...at(other.hour) });
    remoteTask(world, repo, { slug: REMOTE_B, name: 'remote-task', summary: 'タスクのある run', status: other.status });
    await world.start();

    assert.equal((await getJson(world, '/api/state')).active.runDir, expected);
  });
}

for (const [condition, text, remoteStatus] of [
  ['ファイルが無い', null, 'running'],
  ['空', '', 'running'],
  ['壊れている', '{{{ 壊れた内容\n', 'running'],
  ['字下げされた「tasks: []」があるだけで、タスクを読めない', 'tasks:\n    summary: |\n      tasks: []\n', 'running'],
  ['「tasks: []」の行の後ろに別の内容が続く', 'tasks: []\n{{{ 壊れた内容\n', 'running'],
  ['項目はあるが、壊れていてタスクとして読めない', 'tasks:\n  - {{{\n', 'running'],
  ['「tasks: []」', 'tasks: []\n', 'interrupted'],
  ['「tasks: []」の前後にコメントがある', '# メモ\ntasks: [] # タスクなし\n# 終わり\n', 'interrupted'],
  ['コメントの付いた「tasks: []」の後ろに別の内容が続く', 'tasks: [] # タスクなし\n{{{ 壊れた内容\n', 'running'],
  ['「tasks: []」がコメントの中にだけある', '# tasks: []\n', 'running'],
  ['ほかのタスクだけがある', OTHER_TASK, 'interrupted'],
]) {
  test(`tasks.yaml の中身で、リモートの run を${remoteStatus === 'running' ? '実行中のままにする' : '中断にする'}。ローカルの run は実行中のまま（${condition}）`, async (t) => {
    const world = createWorld(t), repo = world.repo('project'), localSlug = '20261201-000000-local';
    const remoteRun = world.run(repo, REMOTE_A, { status: 'running' });
    const localRun = world.run(repo, localSlug, { status: 'running' });
    if (text !== null) fs.writeFileSync(tasksYaml(repo), text);
    await world.start();

    const { loose } = await getJson(world, '/api/tasks');
    for (const [runDir, status] of [[remoteRun, remoteStatus], [localRun, 'running']]) {
      assert.equal(loose.find((x) => x.runDir === runDir)?.status, status, runDir);
      assert.equal((await getRunState(world, runDir)).active.meta.status, status, runDir);
    }
  });
}

test('tasks.yaml があるのに読めないときも、実行中の run が一覧に出て、完了した run の詳細が開ける', async (t) => {
  const world = createWorld(t), repo = world.repo('project');
  const remoteRun = world.run(repo, REMOTE_A, { status: 'running' });
  const localRun = world.run(repo, '20261201-000000-local', { status: 'running' });
  const doneRun = world.run(repo, REMOTE_B, { status: 'completed' });
  // 読む権限を外す方法は、rootとWindowsでは効かない。同じ名前のディレクトリなら、どの環境でも「あるのに読めない」になる
  fs.mkdirSync(tasksYaml(repo));
  await world.start();

  const { loose } = await getJson(world, '/api/tasks');
  const state = await getRunState(world, doneRun);
  assert.equal(state.active.meta.status, 'completed');
  for (const runDir of [remoteRun, localRun]) {
    assert.equal(loose.find((x) => x.runDir === runDir)?.status, 'running', runDir);
    assert.equal(state.runs.find((r) => r.runDir === runDir)?.status, 'running', runDir);
  }
});

test('完了したリモートの run にも、タスクが無ければ meta.task のタイトルが付く', async (t) => {
  const world = createWorld(t), repo = world.repo('project');
  const runDir = world.run(repo, REMOTE_A, { status: 'completed', task: 'Task: 完了したタスク\nTask directory: 20261201-000000-done\n\n本文' });
  fs.writeFileSync(tasksYaml(repo), OTHER_TASK);
  await world.start();

  const page = await openDetail(world, runDir);
  assert.equal(bigText(page), '完了したタスク');
  assert.ok(optionText(page, runDir).includes('完了したタスク'));
  assert.equal(rowTitle(await openList(world, '?tab=loose&filter=completed')), '完了したタスク');
});

for (const [condition, task] of [
  ['1行目が見出しだけ', 'Task: ## 目的\nTask directory: 20261201-000000-x\n\n本文'],
  ['文字列でない', { broken: true }],
  ['無い', undefined],
]) {
  test(`meta.task からタイトルを取れないリモートの run は、run の ID を出す（${condition}）`, async (t) => {
    const world = createWorld(t), repo = world.repo('project');
    const runDir = world.run(repo, REMOTE_A, { status: 'completed', task });
    fs.writeFileSync(tasksYaml(repo), OTHER_TASK);
    await world.start();

    const page = await openDetail(world, runDir);
    assert.equal(bigText(page), REMOTE_A);
    assert.ok(optionText(page, runDir).includes(REMOTE_A.slice(0, 30)));
    assert.equal(rowTitle(await openList(world, '?tab=loose&filter=completed')), REMOTE_A);
  });
}

test('?demo=1 では、meta.task から取ったタイトルの代わりに仮の名前を出す', async (t) => {
  const world = createWorld(t), repo = world.repo('project');
  const runDir = world.run(repo, REMOTE_A, { status: 'running', task: ORPHAN_TASK });
  fs.writeFileSync(tasksYaml(repo), OTHER_TASK);
  await world.start();

  const detail = await openDetail(world, runDir, '&demo=1'), list = await openList(world, '?tab=loose&filter=interrupted&demo=1');
  for (const text of [bigText(detail), optionText(detail, runDir), rowTitle(list)]) assert.match(text, /サンプルタスク/);
  for (const html of [detail.app.innerHTML, detail.document.getElementById('runsel').innerHTML, list.app.innerHTML]) assert.ok(!html.includes('年間推移試算表'));
});
