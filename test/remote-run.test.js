import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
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
  test(`一致する slug のないリモート run に別タスクを表示せず実行中を保つ（${condition}）`, async (t) => {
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
      { task: null, label: null, activeStatus: 'running', runStatus: 'running' },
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
