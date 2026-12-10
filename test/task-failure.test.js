// 実行: node --test test/task-failure.test.js
// tasks.yaml のタスクの failure.error（failure: の下の error:）の 1行目を、/api/state の currentTask.failure_error で返すこと（Issue #52）。
// takt は後始末（コミット・push・PR の作成）で失敗したタスクに failure.error を書く。pr_failed の値は PR の本文まで含むので、1行目だけを返す。
// takt 0.79.0 の TaskFailureSchema は step・error・last_message・retryable を持ち、tasks.yaml は yaml ライブラリの stringify で書かれる
// （failure: は 4 スペース、その中のキーは 6 スペース、値の継続行は 8 スペース字下げ）。
// bin/takt-dashboard を子プロセスで起動し、/api/state の currentTask で確認する。HOME と cwd は一時ディレクトリにして、実環境の ~/.takt や ~/.config/takt-dashboard を読ませない
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDashboard, stopDashboard } from './helpers.js';

// tasks.yaml の worktree_path と root を文字列で比べるので、実パスにそろえる
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-test-')));
const HOME = path.join(ROOT, 'home');
const REPO = path.join(ROOT, 'repo'); // cwd。.takt/tasks.yaml だけを置き、worktree の run は worktree_path から辿らせる

const wtOf = (key) => path.join(ROOT, 'wt-' + key);
const slugOf = (key) => '20261210-100000-' + key;
const runOf = (key) => path.join(wtOf(key), '.takt', 'runs', slugOf(key));
// 1 タスク分の yaml。先頭は name（takt の stringify と同じく「  - 」の行）、続けて 4 スペース字下げのキー、最後に failure などの行をそのまま足す
const taskYaml = (key, status, extra) => [
  '  - name: task-' + key, '    status: ' + status, '    run_slug: ' + slugOf(key), '    worktree_path: ' + wtOf(key), ...extra,
].join('\n');

// 各タスク: [キー, タスクの status, failure などの行, 期待する failure_error]
const CASES = {
  // failure の直下の 1行の error
  'one-line': ['failed', [
    '    failure:',
    '      step: plan',
    '      error: Push to main repo failed after commit creation.',
  ], 'Push to main repo failed after commit creation.'],
  // failure の無いタスク。summary の本文に error: や failure: の字面があっても読まない
  'in-summary': ['completed', [
    '    summary: |-',
    '      error: in summary',
    '      failure:',
    '        error: nested',
  ], ''],
  // failure の error と、last_message の本文（8 スペース字下げ）にある error: の字面。本文の字面は読まない
  'last-message-after': ['failed', [
    '    failure:',
    '      step: implement',
    '      error: real',
    '      last_message: |-',
    '        error: fake',
  ], 'real'],
  // キーの順番が違っても（last_message が先でも）、本文の字面を error として読まない
  'last-message-before': ['failed', [
    '    failure:',
    '      last_message: |-',
    '        error: fake',
    '      error: real',
  ], 'real'],
  // 字下げの指定つきの | のブロック（|2-）: yaml の stringify は、値の 1行目が空白で始まるときにこの形で書く。1行目だけを返し、見出し（|2-）は含めない
  'literal-indent': ['pr_failed', [
    '    failure:',
    '      error: |2-',
    '         boom',
    '        Branch: private',
  ], 'boom'],
  // 指定の順が逆（|-2）でも同じ
  'literal-indent-reversed': ['pr_failed', [
    '    failure:',
    '      error: |-2',
    '         boom',
    '        Branch: private',
  ], 'boom'],
  // 字下げの指定つきの > のブロック（>2-）: 最初の段落を空白 1つでつなぐ
  'folded-indent': ['pr_failed', [
    '    failure:',
    '      error: >2-',
    '        first line',
    '        second line',
    '',
    '        Branch: private',
  ], 'first line second line'],
  // > のブロック: 最初の段落（空行の手前まで）を空白 1つでつなぐ。PR の本文（空行の後）は含めない
  'folded': ['pr_failed', [
    '    failure:',
    '      error: >',
    '        PR creation failed: Command failed: gh pr',
    '        create --title x --body ## Summary',
    '',
    '        本文',
  ], 'PR creation failed: Command failed: gh pr create --title x --body ## Summary'],
  // 2行に折り返された引用文字列: 閉じ引用符の行までつないで引用符を外す
  'quoted-folded': ['failed', [
    '    failure:',
    '      error: "Failed to push: unable to access the',
    '        remote repository"',
  ], 'Failed to push: unable to access the remote repository'],
  // 引用符なしで折り返された値（yaml の stringify が長い値を折り返す）: 継続行を空白 1つでつなぐ
  'plain-folded': ['failed', [
    '    failure:',
    '      error: Push failed because the remote',
    '        rejected the update',
  ], 'Push failed because the remote rejected the update'],
  // | のブロック: 1行目だけ。2行目（Branch:）は含めない
  'literal': ['pr_failed', [
    '    failure:',
    '      error: |',
    '        1行目の文',
    '        Branch: takt/1-x',
  ], '1行目の文'],
  // >- のブロック: 最初の段落だけ。空行の後の Commit: は含めない
  'folded-strip': ['pr_failed', [
    '    failure:',
    '      step: publish',
    '      error: >-',
    '        Workflow completed, but publishing failed.',
    '',
    '        Commit: abc123',
  ], 'Workflow completed, but publishing failed.'],
  // |- のブロックと、error の後に続くキー（retryable）。ブロックの 1行目だけを読み、次のキーを値にしない
  'literal-strip': ['failed', [
    '    failure:',
    '      error: |-',
    '        Step "plan" failed: boom',
    '        detail',
    '      retryable: false',
  ], 'Step "plan" failed: boom'],
  // 二重引用符の値の中の改行（\n）: 引用符を外した後の最初の改行まで
  'quoted-newline': ['pr_failed', [
    '    failure:',
    '      error: "PR creation failed\\nBranch: takt/1-x"',
  ], 'PR creation failed'],
  // 単一引用符の値: '' を ' に戻す
  'single-quoted': ['failed', [
    '    failure:',
    "      error: 'it''s failed'",
  ], "it's failed"],
  // failure の後に最上位のキーが続く。failure の範囲は 4 スペース字下げのキーの手前まで
  'after-failure': ['failed', [
    '    failure:',
    '      step: plan',
    '      error: before next key',
    '    completed_at: 2026-12-10T10:00:00.000Z',
  ], 'before next key'],
  // failure に error が無い（壊れた tasks.yaml）・failure の後のキーにある error: は読まない。例外にせず空文字
  'no-error': ['failed', [
    '    failure:',
    '      step: plan',
    '    summary: |-',
    '      error: not failure',
  ], ''],
  // failure の無いタスク
  'no-failure': ['completed', [], ''],
};

function writeRun(key) {
  const runDir = runOf(key);
  fs.mkdirSync(runDir, { recursive: true });
  // workflow は入れない（maxStepsFor が PATH 上の takt を探しに行かないように）。completed なので中断判定は走らない
  fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify({ status: 'completed', runSlug: slugOf(key), currentStep: 'plan', startTime: '2026-12-10T10:00:00.000Z', updatedAt: '2026-12-10T10:00:00.000Z' }));
}

// 先頭キーが failure のタスク（takt の stringify では name などが先に来るが、「  - 」の行のキーも 2 つ目以降と同じに読む方針に合わせる）
const FIRST_KEY = 'first-key';
const FIRST_KEY_TASK = [
  '  - failure:',
  '      error: first key failure',
  '    name: task-' + FIRST_KEY, '    status: failed', '    run_slug: ' + slugOf(FIRST_KEY), '    worktree_path: ' + wtOf(FIRST_KEY),
].join('\n');

const getState = async (query = '') => (await fetch(server.base + '/api/state' + query)).json();
const runParam = (runDir) => '?run=' + encodeURIComponent(runDir);

let server;

before(async () => {
  fs.mkdirSync(HOME, { recursive: true });
  fs.mkdirSync(path.join(REPO, '.takt'), { recursive: true });
  for (const key of [...Object.keys(CASES), FIRST_KEY]) writeRun(key);
  const yaml = ['tasks:', ...Object.entries(CASES).map(([key, [status, extra]]) => taskYaml(key, status, extra)), FIRST_KEY_TASK].join('\n') + '\n';
  fs.writeFileSync(path.join(REPO, '.takt', 'tasks.yaml'), yaml);
  server = await startDashboard({ cwd: REPO, home: HOME });
});

after(async () => {
  await stopDashboard(server);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

for (const [key, [status, , expected]] of Object.entries(CASES)) {
  test(`failure.error の 1行目を failure_error で返す（${key}）`, async () => {
    const t = (await getState(runParam(runOf(key)))).currentTask;
    assert.equal(t?.name, 'task-' + key, '対応するタスクが返る（前提）');
    assert.equal(t.status, status, 'タスクの状態は tasks.yaml の status のまま');
    assert.equal(t.failure_error, expected);
  });
}

test('failure.error の 2行目以降（Branch:・Commit:・PR の本文）は failure_error に含めない', async () => {
  for (const key of ['folded', 'literal', 'folded-strip', 'literal-strip', 'literal-indent', 'literal-indent-reversed', 'folded-indent', 'quoted-newline']) {
    const v = (await getState(runParam(runOf(key)))).currentTask?.failure_error;
    assert.ok(typeof v === 'string' && !v.includes('\n'), key + ': 改行を含まない: ' + JSON.stringify(v));
    for (const s of ['Branch:', 'Commit:', '本文', 'detail']) assert.ok(!v.includes(s), key + ': ' + s + ' を含まない: ' + JSON.stringify(v));
  }
});

test('ほかの値の本文にある error: の字面は failure_error にしない', async () => {
  for (const key of ['in-summary', 'last-message-after', 'last-message-before', 'no-error']) {
    const v = (await getState(runParam(runOf(key)))).currentTask?.failure_error;
    for (const s of ['in summary', 'nested', 'fake', 'not failure']) assert.ok(!v.includes(s), key + ': ' + s + ' を含まない: ' + JSON.stringify(v));
  }
});

test('改行が CRLF の tasks.yaml でも、failure.error を読む', async () => {
  const file = path.join(REPO, '.takt', 'tasks.yaml');
  const lf = fs.readFileSync(file, 'utf8');
  // tasks.yaml は要求ごとに読まれるので、このテストの間だけ CRLF に書き換える
  fs.writeFileSync(file, lf.replace(/\n/g, '\r\n'));
  try {
    for (const key of ['one-line', 'folded', 'literal']) {
      const t = (await getState(runParam(runOf(key)))).currentTask;
      assert.equal(t?.name, 'task-' + key, key + ': 対応するタスクが返る（前提）');
      assert.equal(t.failure_error, CASES[key][2], key);
    }
  } finally {
    fs.writeFileSync(file, lf);
  }
});

test('先頭キー（「  - 」の行）が failure のタスクも、failure.error を読む', async () => {
  const t = (await getState(runParam(runOf(FIRST_KEY)))).currentTask;
  assert.equal(t?.name, 'task-' + FIRST_KEY, '対応するタスクが返る（前提）');
  assert.equal(t.failure_error, 'first key failure');
});

test('failure_error を足しても、ほかのキー（summary・status など）の値は今までどおり読む', async () => {
  const t = (await getState(runParam(runOf('in-summary')))).currentTask;
  // summary は継続行を空白でつないだ値（parseTasks の field の既存の読み方）
  assert.deepEqual({ name: t?.name, status: t?.status, run_slug: t?.run_slug, worktree_path: t?.worktree_path, summary: t?.summary },
    { name: 'task-in-summary', status: 'completed', run_slug: slugOf('in-summary'), worktree_path: wtOf('in-summary'), summary: 'error: in summary failure:   error: nested' });
});
