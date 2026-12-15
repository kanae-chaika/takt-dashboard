// 実行: node --test test/step-progress.test.js
// 「タスク」欄の step ごとの区切り（Issue #60）。/api/state の active に返す区切りと、いまの step を確認する。
// 応答の形: active.segments は区切りの [{ key, name, state }]（バーを出さないときは []。key は外す前の yaml の並びでの番目）。state は
//   done（通った）・run（いま）・pending（まだ）・err（失敗で止まった）・intr（中断で止まった）。
//   active.stepName はいまの step の名前、active.stepIndex はその区切りの番目（1 始まり。どの区切りにも当たらなければ null）。
//   一度も通っていない step は、一番先まで進んだ step より前なら区切りから外す。完了した run では後ろも外す（番目も外した後の並びで数える）。
//   active.stepCount は、この run で何個目の step か（積み直した run では、前の run の分を数えない。分からなければ null）。
// 区切りは workflow yaml の最上位の steps: から作り、呼び出しの step（kind: workflow_call で call: が名前）は呼ばれた側の steps: に置き換える（1段だけ）。
// いまの step は step_start の stack（takt 0.79.0。入れ子は 2つ目）から取る。
// bin/takt-dashboard を子プロセスで起動する。HOME と cwd は一時ディレクトリにし、PATH を空にして手元の takt 本体の builtins を読ませない
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startDashboard, stopDashboard } from './helpers.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-steps-')));
const HOME = path.join(ROOT, 'home');
const REPO = path.join(ROOT, 'repo');
const RUNS = path.join(REPO, '.takt', 'runs');
const HOME_WF = path.join(HOME, '.takt', 'workflows');
const REPO_WF = path.join(REPO, '.takt', 'workflows');
const SNAP_DIR = path.join(HOME, '.config', 'takt-dashboard', 'routing');
// 中断の run 用の worktree（tasks.yaml の owner_pid が終了済み）
const WT_INTR = path.join(ROOT, 'wt-intr');

// ---------- workflow yaml ----------
// 呼ぶ側は <root>/.takt/workflows/、呼ばれる側は ~/.takt/workflows/ に置く（呼ばれた側も workflowYamls と同じ探し方で読むことを確かめる）

// 名前で呼ぶ呼び出しの step だけを持つワークフロー
const CALLWF_YAML = `name: callwf
max_steps: 30
steps:
  - name: develop
    description: inner を呼ぶ
    kind: workflow_call
    call: inner
`;
// 名前で呼ぶ呼び出しの step と、引数で呼ぶ先が決まる呼び出しの step（takt の development-core の implement と同じ書き方）
const MIXWF_YAML = `name: mixwf
steps:
  - name: develop
    kind: workflow_call
    call: inner
  - name: fix
    kind: workflow_call
    call:
      $param: fix_workflow
`;
// 呼ばれる側。review は並列（子は区切りにしない）、implement はさらに deep を呼ぶ（2段目は辿らない）。
// plan の instruction は複数行の文字列で、その中の「- name: fake」は step ではない
const INNER_YAML = `name: inner
steps:
  - name: plan
    instruction: |
      計画する
      - name: fake
  - name: review
    parallel:
      - name: eye1
      - name: eye2
  - name: implement
    kind: workflow_call
    call: deep
`;
const DEEP_YAML = `name: deep
steps:
  - name: a
  - name: b
`;
// 進み具合の確認用。takt の maintenance → development-core と同じ形（最上位の develop が core を呼ぶ）
const DEVWF_YAML = `name: devwf
steps:
  - name: develop
    kind: workflow_call
    call: core
`;
const CORE_YAML = `name: core
steps:
  - name: plan
  - name: replan
  - name: write_tests
  - name: implement
  - name: peer-review
`;
// 呼び出しの無いワークフロー
const FLATWF_YAML = `name: flatwf
steps:
  - name: plan
  - name: implement
  - name: review
`;
// 配列の「- 」を親のキーと同じ字下げで書いた yaml（YAML では字下げを省ける）。並列の子も同じ書き方にする。最後のキーは steps: の後ろまで読めることの確認用
const NOINDENTWF_YAML = `name: noindentwf
steps:
- name: develop
  kind: workflow_call
  call: inner
- name: check
  parallel:
  - name: eye1
  - name: eye2
- name: finish
max_steps: 30
`;
// steps: の無い yaml・steps: が配列でない yaml
const NOSTEPSWF_YAML = 'name: nostepswf\nmax_steps: 3\n';
const SCALARSTEPSWF_YAML = 'name: scalarstepswf\nsteps: plan\n';
// 一度表示した後に書き換える yaml（ほかの run の表示に影響しないよう別のワークフローにする）。second の並列の子 kid は tags の控え（stepTags）を書かせるためのもの
const SNAPWF_YAML = `name: snapwf
steps:
  - name: first
  - name: second
    parallel:
      - name: kid
        tags: [review]
`;

// 既存のパーサー（loadRuntimeRouting）が読める形（test/tag-routing.test.js と同じ書き方）
const RUNTIME_YAML = `provider:
  defaults:
    profile: base
  profiles:
    base: { provider: claude, model: sonnet }
  targets:
    tags:
      review: { profile: base }
`;

// ---------- run ----------

const START = '2026-11-02T10:00:00.000Z';
const at = (sec) => new Date(Date.parse(START) + sec * 1000).toISOString();
// step_start。stack は [[workflow, step, kind], …]（省略すると stack の無い古い形式）
const stepStart = (step, workflow, iteration, stack) => {
  const e = { type: 'step_start', step, workflow, iteration, timestamp: at(iteration) };
  if (stack) e.stack = stack.map(([wf, st, kind]) => ({ workflow: wf, step: st, kind, occurrence: 1 }));
  return e;
};
// devwf の develop から core の step に入った step_start（takt 0.79.0 の maintenance の run と同じ stack の形）
const devStep = (step, iteration) => stepStart(step, 'core', iteration, [['devwf', 'develop', 'workflow_call'], ['core', step, 'agent']]);

function writeRun(runDir, meta, events) {
  fs.mkdirSync(path.join(runDir, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify({ runSlug: path.basename(runDir), startTime: START, updatedAt: at(100), ...meta }));
  fs.writeFileSync(path.join(runDir, 'logs', 'run.jsonl'), events.map((e) => JSON.stringify(e) + '\n').join(''));
}
function appendEvents(runDir, events) {
  fs.appendFileSync(path.join(runDir, 'logs', 'run.jsonl'), events.map((e) => JSON.stringify(e) + '\n').join(''));
}
const runPath = (slug) => path.join(RUNS, slug);

// 終了済みのプロセスの pid（起動して終了を待つ）
async function deadPid() {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await new Promise((resolve) => child.once('exit', resolve));
  return child.pid;
}

let server;
const getState = async (runDir, d = server) => {
  const res = await fetch(d.base + '/api/state?run=' + encodeURIComponent(runDir));
  assert.equal(res.status, 200);
  return (await res.json()).active;
};
const names = (active) => active.segments.map((s) => s.name);
const states = (active) => active.segments.map((s) => s.state);

before(async () => {
  fs.mkdirSync(HOME_WF, { recursive: true });
  fs.mkdirSync(REPO_WF, { recursive: true });
  fs.writeFileSync(path.join(REPO_WF, 'callwf.yaml'), CALLWF_YAML);
  fs.writeFileSync(path.join(REPO_WF, 'mixwf.yaml'), MIXWF_YAML);
  fs.writeFileSync(path.join(HOME_WF, 'inner.yaml'), INNER_YAML);
  fs.writeFileSync(path.join(HOME_WF, 'deep.yaml'), DEEP_YAML);
  fs.writeFileSync(path.join(HOME_WF, 'devwf.yaml'), DEVWF_YAML);
  fs.writeFileSync(path.join(HOME_WF, 'core.yaml'), CORE_YAML);
  fs.writeFileSync(path.join(HOME_WF, 'flatwf.yaml'), FLATWF_YAML);
  fs.writeFileSync(path.join(HOME_WF, 'noindentwf.yaml'), NOINDENTWF_YAML);
  fs.writeFileSync(path.join(HOME_WF, 'nostepswf.yaml'), NOSTEPSWF_YAML);
  fs.writeFileSync(path.join(HOME_WF, 'scalarstepswf.yaml'), SCALARSTEPSWF_YAML);
  fs.writeFileSync(path.join(HOME_WF, 'snapwf.yaml'), SNAPWF_YAML);
  // 並列の子の tags は runtime.yaml に targets.tags があるときだけ読まれ、控えの stepTags に書かれる（snapwf の kid 用）
  fs.writeFileSync(path.join(HOME, '.takt', 'runtime.yaml'), RUNTIME_YAML);
  // 中断の run: meta.json も tasks.yaml のタスクも running のまま、owner_pid は終了済み
  fs.mkdirSync(path.join(WT_INTR, '.takt'), { recursive: true });
  fs.writeFileSync(path.join(WT_INTR, '.takt', 'tasks.yaml'), ['tasks:', '  - name: t', '    status: running', '    owner_pid: ' + await deadPid(), '    run_slug: 20261102-100900-intr', '    worktree_path: ' + WT_INTR].join('\n') + '\n');
  server = await startDashboard({ cwd: REPO, home: HOME, env: { PATH: '', TAKT_DASHBOARD_ROOTS: '' } });
});

after(async () => {
  await stopDashboard(server);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ---------- 区切りの作り方 ----------

test('名前で呼ぶ呼び出しの step は、呼ばれた側（~/.takt/workflows/）の最上位の step に置き換わり、yaml の並び順に並ぶ', async () => {
  const run = runPath('20261102-100000-call');
  writeRun(run, { status: 'running', workflow: 'callwf', currentStep: 'develop', currentIteration: 1 }, [stepStart('plan', 'inner', 1, [['callwf', 'develop', 'workflow_call'], ['inner', 'plan', 'agent']])]);
  assert.deepEqual(names(await getState(run)), ['plan', 'review', 'implement']);
});

test('並列の子・引数で呼ぶ先が決まる呼び出し・2段目の呼び出し・複数行の文字列の中の「- name:」は、区切りを増やさない', async () => {
  const run = runPath('20261102-100100-mix');
  writeRun(run, { status: 'running', workflow: 'mixwf', currentStep: 'develop', currentIteration: 1 }, [stepStart('plan', 'inner', 1, [['mixwf', 'develop', 'workflow_call'], ['inner', 'plan', 'agent']])]);
  const a = await getState(run);
  // fix は call: が $param なので 1区切りのまま。eye1・eye2（並列の子）、a・b（2段目の deep の step）、fake（文字列の中）は区切りに無い
  assert.deepEqual(names(a), ['plan', 'review', 'implement', 'fix']);
});

test('steps: と同じ字下げで「- name:」を書いた yaml でも区切りを作る（並列の子は区切りにしない）', async () => {
  const run = runPath('20261102-102000-noindent');
  // 区切りを外さないよう、先頭の step（develop が呼ぶ inner の plan）にいる run で確かめる
  writeRun(run, { status: 'running', workflow: 'noindentwf', currentStep: 'develop', currentIteration: 1 }, [stepStart('plan', 'inner', 1, [['noindentwf', 'develop', 'workflow_call'], ['inner', 'plan', 'agent']])]);
  const a = await getState(run);
  assert.deepEqual(names(a), ['plan', 'review', 'implement', 'check', 'finish']);
  assert.equal(a.stepIndex, 1);
});

// ---------- 進行中の色・戻り・再前進 ----------

test('進行中の run: 通った step は done、まだ通っていない step は pending、いまの step は run。一番先より前で通っていない step は区切りから外す。戻ると戻った先から一番先までが run になり、また進むと通り過ぎた step から done に戻る', async () => {
  const run = runPath('20261102-100200-color');
  writeRun(run, { status: 'running', workflow: 'devwf', currentStep: 'develop', currentIteration: 1 }, [devStep('plan', 1)]);
  let a = await getState(run);
  // まだ一番先が plan なので、その先の replan は外さない
  assert.deepEqual(names(a), ['plan', 'replan', 'write_tests', 'implement', 'peer-review']);
  assert.deepEqual(states(a), ['run', 'pending', 'pending', 'pending', 'pending']);

  appendEvents(run, [devStep('write_tests', 2), devStep('implement', 3), devStep('peer-review', 4)]);
  a = await getState(run);
  // replan は通っていないまま一番先（peer-review）より前になったので、区切りから外す
  assert.deepEqual(names(a), ['plan', 'write_tests', 'implement', 'peer-review']);
  assert.deepEqual(states(a), ['done', 'done', 'done', 'run']);
  assert.equal(a.stepName, 'peer-review', 'meta.currentStep（develop）ではなく stack の 2つ目');
  assert.equal(a.stepIndex, 4, '外した後の並びでの番目');
  assert.deepEqual(a.segments.map((s) => s.key), [0, 2, 3, 4], 'key は外す前の yaml の並びでの番目');

  // peer-review から replan に戻った: 通ったので区切りに戻る
  appendEvents(run, [devStep('replan', 5)]);
  a = await getState(run);
  assert.deepEqual(names(a), ['plan', 'replan', 'write_tests', 'implement', 'peer-review']);
  assert.deepEqual(states(a), ['done', 'run', 'run', 'run', 'run']);
  assert.equal(a.stepName, 'replan');
  assert.equal(a.stepIndex, 2);

  // もう一度先へ進んだ: 通り過ぎた replan は done に戻り、write_tests〜peer-review は run のまま
  appendEvents(run, [devStep('write_tests', 6)]);
  a = await getState(run);
  assert.deepEqual(states(a), ['done', 'done', 'run', 'run', 'run']);
  assert.equal(a.stepIndex, 3);

  // 一番先（peer-review）まで戻ってきた
  appendEvents(run, [devStep('implement', 7), devStep('peer-review', 8)]);
  a = await getState(run);
  assert.deepEqual(states(a), ['done', 'done', 'done', 'done', 'run']);
  assert.equal(a.stepIndex, 5);
});

test('進行中の run が前の step に戻っても、一度も通っていない step は区切りに戻らない（戻った先から一番先までの run には、通った step だけが入る）', async () => {
  const run = runPath('20261102-100250-back');
  // takt 0.79.0 の development-core の write_tests は、rule で plan に戻ることがある
  writeRun(run, { status: 'running', workflow: 'devwf', currentStep: 'develop', currentIteration: 3 }, [devStep('plan', 1), devStep('write_tests', 2), devStep('plan', 3)]);
  const a = await getState(run);
  assert.deepEqual(names(a), ['plan', 'write_tests', 'implement', 'peer-review']);
  assert.deepEqual(states(a), ['run', 'run', 'pending', 'pending']);
  assert.equal(a.stepIndex, 1);
});

test('置き換えていない呼び出しの step（call: が引数）に入ったときは、stack の 1つ目の step で区切りを探す', async () => {
  const run = runPath('20261102-100300-param');
  writeRun(run, { status: 'running', workflow: 'mixwf', currentStep: 'fix', currentIteration: 2 }, [
    stepStart('plan', 'inner', 1, [['mixwf', 'develop', 'workflow_call'], ['inner', 'plan', 'agent']]),
    stepStart('x', 'fixer', 2, [['mixwf', 'fix', 'workflow_call'], ['fixer', 'x', 'agent']]),
  ]);
  const a = await getState(run);
  // 間の 2つは通っていないので外す
  assert.deepEqual(states(a), ['done', 'run']);
  assert.equal(a.stepIndex, 2);
});

// ---------- 終わった run の色 ----------

test('完了した run は、通った step が全部 done で、run の区切りが無い（通らなかった replan は外す）', async () => {
  const run = runPath('20261102-100400-done');
  writeRun(run, { status: 'completed', workflow: 'devwf', currentStep: 'develop', currentIteration: 4 }, [devStep('plan', 1), devStep('write_tests', 2), devStep('implement', 3), devStep('peer-review', 4)]);
  const a = await getState(run);
  assert.deepEqual(names(a), ['plan', 'write_tests', 'implement', 'peer-review']);
  assert.deepEqual(states(a), ['done', 'done', 'done', 'done']);
});

test('完了した run は、一番先まで進んだ step より後ろの通らなかった step も外す（takt 0.79.0 の mini-core の fix_both・supervise_fix のように、指摘が無ければ通らずに完了する step があるため）', async () => {
  const run = runPath('20261102-100450-done-early');
  writeRun(run, { status: 'completed', workflow: 'devwf', currentStep: 'develop', currentIteration: 3 }, [devStep('plan', 1), devStep('write_tests', 2), devStep('implement', 3)]);
  const a = await getState(run);
  assert.deepEqual(names(a), ['plan', 'write_tests', 'implement']);
  assert.deepEqual(states(a), ['done', 'done', 'done']);
});

test('失敗・中止で終わった run は、止まった step が err になり、ほかは完了と同じく通った step が done', async (t) => {
  for (const [status, slug] of [['failed', '20261102-100500-failed'], ['aborted', '20261102-100600-aborted']]) {
    await t.test(status, async () => {
      const run = runPath(slug);
      // 止まったのは最後の区切りではない implement
      writeRun(run, { status, workflow: 'devwf', currentStep: 'develop', currentIteration: 3 }, [devStep('plan', 1), devStep('write_tests', 2), devStep('implement', 3)]);
      // 止まった先（peer-review）は外さない
      assert.deepEqual(states(await getState(run)), ['done', 'done', 'err', 'pending']);
    });
  }
});

test('中断した run（running のまま、tasks.yaml の owner_pid が終了済み）は、止まった step が intr になる', async () => {
  const run = path.join(WT_INTR, '.takt', 'runs', '20261102-100900-intr');
  writeRun(run, { status: 'running', workflow: 'devwf', currentStep: 'develop', currentIteration: 2 }, [devStep('plan', 1), devStep('replan', 2)]);
  const a = await getState(run);
  assert.equal(a.meta.status, 'interrupted', '中断と判定されている（前提）');
  assert.deepEqual(states(a), ['done', 'intr', 'pending', 'pending', 'pending']);
});

// ---------- stack の無いログ ----------

test('stack の無い step_start は、step の名前で区切りを探す（呼ばれた側の step の名前でも当たる）', async (t) => {
  await t.test('呼び出しの無いワークフロー', async () => {
    const run = runPath('20261102-101000-nostack-flat');
    writeRun(run, { status: 'running', workflow: 'flatwf', currentStep: 'implement', currentIteration: 2 }, [stepStart('plan', 'flatwf', 1), stepStart('implement', 'flatwf', 2)]);
    const a = await getState(run);
    assert.deepEqual(states(a), ['done', 'run', 'pending']);
    assert.equal(a.stepName, 'implement');
    assert.equal(a.stepIndex, 2);
  });
  await t.test('呼ばれた側の step', async () => {
    const run = runPath('20261102-101100-nostack-call');
    writeRun(run, { status: 'running', workflow: 'devwf', currentStep: 'develop', currentIteration: 2 }, [stepStart('plan', 'core', 1), stepStart('write_tests', 'core', 2)]);
    const a = await getState(run);
    assert.deepEqual(states(a), ['done', 'run', 'pending', 'pending']);
    assert.equal(a.stepName, 'write_tests');
  });
});

test('stack の無い step_start の名前がどの区切りにも無ければ、どの区切りも pending で、いまの step の番目は null', async () => {
  const run = runPath('20261102-101200-nostack-miss');
  writeRun(run, { status: 'running', workflow: 'flatwf', currentStep: 'zzz', currentIteration: 1 }, [stepStart('zzz', 'flatwf', 1)]);
  const a = await getState(run);
  assert.deepEqual(states(a), ['pending', 'pending', 'pending']);
  assert.equal(a.stepName, 'zzz');
  assert.equal(a.stepIndex, null);
});

test('最後の step_start がどの区切りにも当たらなければ、1つ前の step を「いま」にしない（進行中は run の区切りなし、失敗は err の区切りなし。名前は当たらなかった step、番目は null）', async (t) => {
  // core に無い step（run の開始後に yaml の step の名前が変わった・step が増えた場合）
  const events = [devStep('plan', 1), devStep('write_tests', 2), devStep('hotfix', 3)];
  for (const [slug, status] of [['20261102-101300-miss-last-running', 'running'], ['20261102-101400-miss-last-failed', 'failed']]) {
    await t.test(status, async () => {
      const run = runPath(slug);
      writeRun(run, { status, workflow: 'devwf', currentStep: 'develop', currentIteration: 3 }, events);
      const a = await getState(run);
      assert.deepEqual(states(a), ['done', 'done', 'pending', 'pending']);
      assert.equal(a.stepName, 'hotfix');
      assert.equal(a.stepIndex, null);
    });
  }
});

// ---------- yaml から区切りを作れないとき ----------

test('yaml が見つからない・steps: が無い・steps: が配列でない・meta.json に workflow が無い run は、区切りが空で、いまの step の名前は返す（応答は 200）', async (t) => {
  const cases = [
    ['yaml が見つからない', '20261102-101300-missing', 'missingwf'],
    ['steps: が無い', '20261102-101400-nosteps', 'nostepswf'],
    ['steps: が配列でない', '20261102-101500-scalar', 'scalarstepswf'],
    ['workflow が無い', '20261102-101600-noworkflow', undefined],
  ];
  for (const [name, slug, workflow] of cases) {
    await t.test(name, async () => {
      const run = runPath(slug);
      writeRun(run, { status: 'running', workflow, currentStep: 'develop', currentIteration: 1 }, [stepStart('plan', 'core', 1, [['x', 'develop', 'workflow_call'], ['core', 'plan', 'agent']])]);
      const a = await getState(run);
      assert.deepEqual(a.segments, []);
      assert.equal(a.stepName, 'plan', 'stack の 2つ目');
      assert.equal(a.stepIndex, null);
    });
  }
});

test('区切りが無く step_start も無い run は、いまの step の名前に meta.json の currentStep を返す', async () => {
  const run = runPath('20261102-101700-noevents');
  writeRun(run, { status: 'running', workflow: 'missingwf', currentStep: 'develop', currentIteration: 1 }, []);
  const a = await getState(run);
  assert.deepEqual(a.segments, []);
  assert.equal(a.stepName, 'develop');
});

// ---------- この run で何個目の step か ----------

test('stepCount は、積み直していない run では currentIteration と同じ', async () => {
  const run = runPath('20261102-101700-count');
  writeRun(run, { status: 'running', workflow: 'devwf', currentStep: 'develop', currentIteration: 3 }, [devStep('plan', 1), devStep('write_tests', 2), devStep('implement', 3)]);
  assert.equal((await getState(run)).stepCount, 3);
  // ログの先頭の step_start が読めなくても、少なく数えない
  const broken = runPath('20261102-101705-count-broken');
  writeRun(broken, { status: 'running', workflow: 'devwf', currentStep: 'develop', currentIteration: 3 }, [devStep('implement', 3)]);
  assert.equal((await getState(broken)).stepCount, 3);
});

test('stepCount は、積み直した run では、前の run の分を除いて、この run で始まった step だけを数える（並列の子と、同じ iteration のリトライは数えない）', async (t) => {
  // takt 0.79.0 は、積み直した run の iteration を前の run の続きから始める
  const events = [{ type: 'workflow_start', workflowName: 'devwf' }, { type: 'workflow_call_start', step: 'develop' }, devStep('write_tests', 4), devStep('implement', 5), devStep('implement', 5),
    { type: 'phase_start', step: 'kid', iteration: 5, phaseName: 'execute', workflow: 'core', timestamp: at(5) }, devStep('peer-review', 6)];
  for (const status of ['running', 'completed', 'failed']) {
    await t.test(status, async () => {
      const run = runPath('20261102-101710-requeue-' + status);
      writeRun(run, { status, workflow: 'devwf', currentStep: 'develop', currentIteration: 6, source_run_slug: '20261102-101700-count', resume_mode: 'requeue' }, events);
      assert.equal((await getState(run)).stepCount, 3);
    });
  }
});

test('stepCount は、積み直した run のログの先頭が欠けていて、最初の step_start が分からなければ null（少なく数えない）', async () => {
  const start = { type: 'workflow_start', workflowName: 'devwf' };
  const phase = { type: 'phase_start', step: 'write_tests', iteration: 4, phaseName: 'execute', workflow: 'core', timestamp: at(4) };
  const rest = [devStep('implement', 5), devStep('peer-review', 6)];
  const get = async (slug, events) => { const run = runPath(slug); writeRun(run, { status: 'running', workflow: 'devwf', currentStep: 'develop', currentIteration: 6, resume_mode: 'requeue' }, events); return (await getState(run)).stepCount; };
  assert.equal(await get('20261102-101716-requeue-whole', [start, devStep('write_tests', 4), phase, ...rest]), 3);
  assert.equal(await get('20261102-101717-requeue-nostep', [start, phase, ...rest]), null, '最初の step_start だけが読めない');
  assert.equal(await get('20261102-101718-requeue-nohead', rest), null, 'ログの先頭がまとめて無い');
});

test('step_start が無い run の stepCount は、積み直した run なら null（前の run の分が分からない）、それ以外は currentIteration、currentIteration も無ければ null', async () => {
  const get = async (slug, meta) => { const run = runPath(slug); writeRun(run, { status: 'running', workflow: 'devwf', ...meta }, []); return (await getState(run)).stepCount; };
  assert.equal(await get('20261102-101720-nolog-requeue', { currentIteration: 6, resume_mode: 'requeue' }), null);
  assert.equal(await get('20261102-101730-nolog', { currentIteration: 6 }), 6);
  assert.equal(await get('20261102-101740-nostart', {}), null);
});

// ---------- run 開始時点の区切り ----------

test('一度表示した run は、その後 yaml の steps: を変えても区切りが変わらず（サーバーを起動し直しても）、区切りは tags と同じ routing の控えに入る', async () => {
  const slug = '20261102-101800-snap';
  const run = runPath(slug);
  // second の並列の子 kid は step_start を出さない（並列の子の行になり、tags の控えを書く）
  writeRun(run, { status: 'running', workflow: 'snapwf', currentStep: 'second', currentIteration: 2 }, [
    stepStart('first', 'snapwf', 1, [['snapwf', 'first', 'agent']]),
    stepStart('second', 'snapwf', 2, [['snapwf', 'second', 'parallel']]),
    { type: 'phase_start', step: 'kid', iteration: 2, phaseName: 'execute', workflow: 'snapwf', timestamp: at(3) },
  ]);
  assert.deepEqual(names(await getState(run)), ['first', 'second']);
  // 同じサーバー・同じ run のまま、yaml の steps: を書き換える
  fs.writeFileSync(path.join(HOME_WF, 'snapwf.yaml'), 'name: snapwf\nsteps:\n  - name: x\n  - name: y\n  - name: z\n');
  const a = await getState(run);
  assert.deepEqual(names(a), ['first', 'second']);
  assert.deepEqual(states(a), ['done', 'run']);
  // 控えは run ごとの 1ファイルのまま、tags の控えも残っている
  assert.deepEqual(fs.readdirSync(SNAP_DIR).filter((n) => n.startsWith(slug)), [slug + '.json']);
  const snap = JSON.parse(fs.readFileSync(path.join(SNAP_DIR, slug + '.json'), 'utf8'));
  assert.deepEqual(snap.stepTags.snapwf.kid, ['review']);
  // 起動し直したサーバー（同じ HOME）でも、控えの区切りを使う
  const again = await startDashboard({ cwd: REPO, home: HOME, env: { PATH: '', TAKT_DASHBOARD_ROOTS: '' } });
  try {
    assert.deepEqual(names(await getState(run, again)), ['first', 'second']);
  } finally {
    await stopDashboard(again);
  }
});
