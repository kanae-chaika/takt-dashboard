// 実行: node --test test/worker-name.test.js
// タスクを実行したワーカーの表示（Issue #95）: tasks.yaml の worker_name を、run の詳細の「タスク」の枠と、一覧のタスクの行に出す。
// 応答（/api/state の currentTask.worker_name・/api/tasks の行の workerName）と、描いた画面の両方で見る。
// 画面は、起動中のサーバーの / の <script> を node:vm で動かし、FakeDocument に描く。レイアウトは計算しないので、幅ごとの折り返しは確かめない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import { FakeDocument, cssEscape } from './fake-dom.js';
import { waitFor } from './helpers.js';
import { createWorld } from './task-list-world.js';

const REMOTE_A = 'remote-00000000-0000-4000-8000-000000000001';
const REMOTE_B = 'remote-00000000-0000-4000-8000-000000000002';
const GOAL_ID = '11111111-1111-4111-8111-111111111111';
const at = (hour) => ({ startTime: `2026-12-01T0${hour}:00:00.000Z`, updatedAt: `2026-12-01T0${hour}:30:00.000Z` });

// 手元で実行したタスク（worktree がある）。runs は古い順の { slug, …meta.json の値 }。run_slug は最後の run を指す。返すのは runs と同じ順の runDir
function localTask(w, repo, { name, runs, ...fields }) {
  const worktree = path.join(w.root, 'wt', name);
  const runDirs = runs.map(({ slug, ...meta }) => w.run(worktree, slug, meta));
  w.task(repo, { name, status: 'completed', run_slug: runs.at(-1).slug, summary: name, worktree_path: worktree, owner_pid: fields.status === 'running' ? process.pid : 'null', ...fields });
  return runDirs;
}
// リモートワーカーで実行したタスク（worktree_path が無く、run はリポジトリの直下）
function remoteTask(w, repo, { name, slug, meta, ...fields }) {
  const runDir = w.run(repo, slug, meta);
  w.task(repo, { name, status: 'completed', run_slug: slug, summary: name, owner_pid: 'null', ...fields });
  return runDir;
}

// ----- 応答 -----
async function getJson(w, url) {
  const res = await fetch(w.server.base + url);
  assert.equal(res.status, 200, url);
  return res.json();
}
// run の詳細の currentTask.worker_name。指定した run に、タスク name が対応していることも確かめる
async function stateWorker(w, runDir, name) {
  const state = await getJson(w, '/api/state?run=' + encodeURIComponent(runDir));
  assert.equal(state.active?.runDir, runDir);
  assert.equal(state.currentTask?.name, name, 'run に対応するタスクが違う（fixture の誤り）');
  return state.currentTask.worker_name;
}
const looseTiles = async (w) => (await getJson(w, '/api/tasks')).loose;

// ----- 画面 -----
async function openPage(w, search, sel) {
  const html = await (await fetch(w.server.base + '/')).text();
  const document = new FakeDocument(html.match(/<body>([\s\S]*?)<script>/)[1]);
  const ctx = {
    document, console, URLSearchParams, CSS: { escape: cssEscape },
    location: { search, pathname: '/' }, history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: (u) => fetch(w.server.base + u),
    setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout,
    innerWidth: 1400, innerHeight: 900, scrollY: 0, scrollTo() {}, addEventListener() {}, removeEventListener() {},
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  document.ctx = ctx;
  new vm.Script(html.match(/<script>([\s\S]*)<\/script>/)[1], { filename: 'takt-dashboard-browser.js' }).runInContext(ctx);
  const app = document.getElementById('app');
  await waitFor(() => app.querySelector(sel), search + ' の最初の描画');
  return { app, document };
}
const openDetail = (w, runDir, extra = '') => openPage(w, '?run=' + encodeURIComponent(runDir) + extra, '#tasksec');
const openList = (w, search = '') => openPage(w, search, '.trow');
// 「タスク」の枠の「ワーカー」の行の値の要素（行の数だけ）
const workerValues = (page) => page.app.querySelectorAll('#tasksec .row').filter((r) => r.querySelector('.k')?.textContent === 'ワーカー').map((r) => r.children[1]);
const workerTexts = (page) => workerValues(page).map((v) => v.textContent);
// タイトルが title の行の補足を、項目に分けたもの
function subOf(page, title) {
  const hits = page.app.querySelectorAll('.trow').filter((r) => r.querySelector('.tt').textContent === title);
  assert.equal(hits.length, 1, '「' + title + '」の行が 1つでない（' + hits.length + '）');
  return hits[0].querySelector('.ts').textContent.split(' · ');
}
// 実行した場所を表す項目
const placeParts = (sub) => sub.filter((x) => /ワーカー|手元|builtin|cloud|null/i.test(x));

// 「バラ」のタブは完了したタスクをたたむので、完了したタスクの行は、絞り込みを付けて開く
const LOOSE_DONE = '?tab=loose&filter=completed';

// ---------- 読み取り ----------
test('タスクのキーとして書かれた worker_name を読み、run の詳細と一覧の応答に出す', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  const remote = remoteTask(w, repo, { name: 'remote', slug: REMOTE_A, worker_name: 'cloud-1' });
  const [local] = localTask(w, repo, { name: 'local', worker_name: 'builtin', runs: [{ slug: '20261201-000000-local' }] });
  await w.start();

  assert.equal(await stateWorker(w, remote, 'remote'), 'cloud-1');
  assert.equal(await stateWorker(w, local, 'local'), 'builtin');
  assert.deepEqual(Object.fromEntries((await looseTiles(w)).map((x) => [x.label, x.workerName])), { remote: 'cloud-1', local: 'builtin' });
});

for (const [condition, fields] of [
  ['キーが無い', {}],
  ['値が null', { worker_name: 'null' }],
  ['値が ~（yaml の null の別の書き方）', { worker_name: '~' }],
  ['summary の中の文字にだけある', { summary: '|-\n      要約\n      worker_name: cloud-9' }],
]) {
  test(`worker_name の無いタスクでは、応答の値は空で、run の詳細に「ワーカー」の行を出さず、一覧の行に何も足さない（${condition}）`, async (t) => {
    const w = createWorld(t), repo = w.repo('project');
    const [run] = localTask(w, repo, { name: 'target', summary: '要約', ...fields, runs: [{ slug: '20261201-000000-target' }] });
    await w.start();

    assert.equal(await stateWorker(w, run, 'target'), '');
    const tiles = await looseTiles(w);
    assert.deepEqual(tiles.map((x) => [x.runDir, x.workerName]), [[run, null]]);
    assert.deepEqual(workerTexts(await openDetail(w, run)), []);
    assert.deepEqual(placeParts(subOf(await openList(w, LOOSE_DONE), tiles[0].label)), []);
  });
}

// takt は yaml の既定の設定で書くので、空白を含む長い名前は、引用符なしのまま 6スペース字下げの行に折り返される（takt 0.83.0 の dist/infra/task/store.js）
test('折り返して書かれた長い worker_name は、全体を空白 1つでつないで読み、run の詳細と一覧の行に出す。後続のキーは名前に入れない', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  const lines = ['Tokyo production build worker for customer delivery and release', 'validation on host 07'], name = lines.join(' ');
  const run = remoteTask(w, repo, { name: 'folded', slug: REMOTE_A, worker_name: lines.join('\n      '), branch: 'takt/folded' });
  await w.start();

  assert.equal(await stateWorker(w, run, 'folded'), name);
  assert.deepEqual((await looseTiles(w)).map((x) => x.workerName), [name]);
  assert.deepEqual(workerTexts(await openDetail(w, run)), [name]);
  assert.deepEqual(placeParts(subOf(await openList(w, LOOSE_DONE), 'folded')), ['ワーカー ' + name]);
});

// takt 0.83.0 が受け付ける長さ（128文字まで。dist/core/worker-pool/remoteProtocol.js）の名前で、takt の yaml が実際に 3行に書くもの
const FOLDED_3 = ['ccc ccc 本 ZZZZ 日日日日  0000000 ZZ 日 ZZZZ', '9'.repeat(45) + ' 000000000 YYYYYYY ZZZZZZZZ', 'cccc  aaaa'];
for (const [condition, written, name] of [
  ['3行に折り返された名前', FOLDED_3.join('\n      '), FOLDED_3.join(' ')],
  ['引用符付きの名前', '"colon: inside name"', 'colon: inside name'],
  ['後に別のキーが続く 1行の名前', 'cloud-1\n    branch: takt/next', 'cloud-1'],
]) {
  test(`worker_name の書かれ方が違っても、名前だけを全体まで読む（${condition}）`, async (t) => {
    const w = createWorld(t), repo = w.repo('project');
    const run = remoteTask(w, repo, { name: 'target', slug: REMOTE_A, worker_name: written });
    await w.start();
    assert.equal(await stateWorker(w, run, 'target'), name);
    assert.deepEqual((await looseTiles(w)).map((x) => x.workerName), [name]);
  });
}

// ---------- run の詳細 ----------
test('手元で実行したタスクの run の詳細では、「タスク」の枠の「ワーカー」の行に「手元のマシン」と出す', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  const [run] = localTask(w, repo, { name: 'local', worker_name: 'builtin', runs: [{ slug: '20261201-000000-local' }] });
  await w.start();
  assert.deepEqual(workerTexts(await openDetail(w, run)), ['手元のマシン']);
});

test('リモートワーカーで実行したタスクの run の詳細では、「ワーカー」の行に名前を出す（長い名前を折り返す既存のクラスを使う）', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  const run = remoteTask(w, repo, { name: 'remote', slug: REMOTE_A, worker_name: 'cloud-1' });
  await w.start();
  const page = await openDetail(w, run);
  assert.deepEqual(workerTexts(page), ['cloud-1']);
  assert.ok(workerValues(page)[0].matches('.taskv'), '折り返しの指定（.row .taskv）が効かない');
});

test('tasks.yaml にエントリの無い run の詳細には、「ワーカー」の行を出さない', async (t) => {
  const w = createWorld(t), run = w.run(w.repo('project'), '20261201-000000-direct');
  await w.start();
  assert.deepEqual(workerTexts(await openDetail(w, run)), []);
});

test('ワーカーの名前は、run の詳細でも一覧でも、HTML として解釈せずに文字のまま出す', async (t) => {
  const w = createWorld(t), repo = w.repo('project'), name = '<b>x</b>&amp;';
  const run = remoteTask(w, repo, { name: 'remote', slug: REMOTE_A, worker_name: name });
  await w.start();
  const detail = await openDetail(w, run);
  assert.deepEqual(workerTexts(detail), [name]);
  assert.equal(workerValues(detail)[0].querySelector('b'), null);
  const list = await openList(w, LOOSE_DONE);
  assert.ok(subOf(list, 'remote').includes('ワーカー ' + name), subOf(list, 'remote').join(' / '));
  assert.equal(list.app.querySelector('.trow b'), null);
});

// ---------- 一覧 ----------
test('手元とリモートワーカーのタスクが同時に動いているとき、「いま実行中」・マネージャーのタブ・「バラ」のタブのどの行でも、リモートワーカーのタスクにだけ名前を出す', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  w.goal(repo, GOAL_ID);
  const running = { status: 'running', ...at(1) };
  for (const [prefix, goal_id, slug] of [['goal', GOAL_ID, REMOTE_A], ['loose', undefined, REMOTE_B]]) {
    remoteTask(w, repo, { goal_id, name: prefix + '-remote', status: 'running', slug, worker_name: 'cloud-1', meta: running });
    localTask(w, repo, { goal_id, name: prefix + '-local', status: 'running', worker_name: 'builtin', runs: [{ slug: '20261201-000000-' + prefix + '-local', ...running }] });
    localTask(w, repo, { goal_id, name: prefix + '-none', status: 'running', runs: [{ slug: '20261201-000000-' + prefix + '-none', ...running }] });
  }
  await w.start();

  for (const [search, prefixes] of [['', ['goal', 'loose']], ['?tab=' + encodeURIComponent('repo:' + repo), ['goal']], ['?tab=loose', ['loose']]]) {
    const page = await openList(w, search);
    for (const prefix of prefixes) {
      const parts = ['remote', 'local', 'none'].map((kind) => placeParts(subOf(page, prefix + '-' + kind)));
      assert.deepEqual(parts, [['ワーカー cloud-1'], [], []], (search || '全体') + ' の ' + prefix);
    }
  }
});

test('run が見つからない終わったタスクの行にも、そのタスクのワーカーの名前を出す', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  w.task(repo, { name: 'lost', status: 'failed', run_slug: REMOTE_A, summary: 'lost', worker_name: 'cloud-1', owner_pid: 'null' });
  await w.start();
  assert.deepEqual((await looseTiles(w)).map((x) => [x.runDir, x.workerName]), [[null, 'cloud-1']]);
});

// ---------- 別の run のワーカー ----------
// takt はやり直すとタスクの worker_name と run_slug を新しい run のものに書き換えるので、前の run のワーカーは分からない
for (const [condition, makeRuns] of [
  ['リモート', (w, repo) => {
    const oldRun = w.run(repo, REMOTE_A, { status: 'failed', ...at(1) });
    return [oldRun, remoteTask(w, repo, { name: 'retried', slug: REMOTE_B, source_run_slug: REMOTE_A, worker_name: 'cloud-2', meta: { ...at(2), source_run_slug: REMOTE_A } })];
  }],
  ['同じ worktree', (w, repo) => localTask(w, repo, { name: 'retried', worker_name: 'cloud-2', runs: [{ slug: '20261201-000000-old', status: 'failed', ...at(1) }, { slug: '20261201-000001-new', ...at(2) }] })],
]) {
  test(`やり直したタスクの前の run には、一覧の行でも run の詳細でも、新しい run のワーカーの名前を出さない（${condition}）`, async (t) => {
    const w = createWorld(t), repo = w.repo('project');
    const [oldRun, newRun] = makeRuns(w, repo);
    await w.start();

    const tiles = (await looseTiles(w)).map((x) => [x.runDir, x.isOldRun, x.workerName]);
    assert.deepEqual(tiles.sort((a, b) => Number(b[1]) - Number(a[1])), [[oldRun, true, null], [newRun, false, 'cloud-2']]);
    assert.equal(await stateWorker(w, oldRun, 'retried'), '');
    assert.equal(await stateWorker(w, newRun, 'retried'), 'cloud-2');

    const oldPage = await openDetail(w, oldRun);
    assert.deepEqual(workerTexts(oldPage), []);
    assert.equal(oldPage.app.querySelector('#tasksec').textContent.includes('cloud-2'), false);
    assert.deepEqual(workerTexts(await openDetail(w, newRun)), ['cloud-2']);
  });
}

// takt 0.83.0 の dist/infra/task/taskRecordMutations.js の buildRetryTaskRecord は、リモートのタスクを待機中に戻すとき、run_slug を消して worker_name を残すことがある
test('待機中に戻したタスクに残った worker_name は、一覧の行にも、前の run の詳細にも出さない', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  const oldRun = w.run(repo, REMOTE_A, { status: 'failed', ...at(1) });
  w.task(repo, { name: 'waiting', status: 'pending', summary: 'waiting', source_run_slug: REMOTE_A, worker_name: 'cloud-1', owner_pid: 'null' });
  await w.start();
  const tiles = (await looseTiles(w)).map((x) => [x.runDir, x.workerName]);
  assert.deepEqual(tiles.sort((a, b) => Number(Boolean(a[0])) - Number(Boolean(b[0]))), [[null, null], [oldRun, null]]);
  assert.equal(await stateWorker(w, oldRun, 'waiting'), '');
});

test('実行を始めた直後で run_slug がまだ無い手元のタスクでは、実行中の run にだけワーカーを出し、同じ worktree の前の run には出さない', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  const [oldRun, newRun] = localTask(w, repo, { name: 'starting', status: 'running', run_slug: undefined, worker_name: 'builtin', runs: [{ slug: '20261201-000000-old', status: 'failed', ...at(1) }, { slug: '20261201-000001-new', status: 'running', ...at(2) }] });
  await w.start();
  assert.equal(await stateWorker(w, newRun, 'starting'), 'builtin');
  assert.equal(await stateWorker(w, oldRun, 'starting'), '');
  assert.deepEqual(Object.fromEntries((await looseTiles(w)).map((x) => [x.runDir, x.workerName])), { [newRun]: 'builtin', [oldRun]: null });
});

// プロセスが落ちた run の meta.json は running のまま残る。割り当てより前に始まった run は、running でも今回の run ではない
for (const [condition, hasNewRun] of [['新しい run がまだ無い', false], ['新しい run も実行中', true]]) {
  test(`実行を始めた直後のタスクのワーカーを、同じ worktree に running のまま残った前の run には出さない（${condition}）`, async (t) => {
    const w = createWorld(t), repo = w.repo('project');
    const runs = [{ slug: '20261201-000000-old', status: 'running', ...at(1) }, ...(hasNewRun ? [{ slug: '20261201-000001-new', status: 'running', ...at(2) }] : [])];
    const [oldRun, newRun] = localTask(w, repo, { name: 'starting', status: 'running', run_slug: undefined, worker_name: 'builtin', started_at: '2026-12-01T01:30:00.000Z', runs });
    await w.start();

    assert.equal(await stateWorker(w, oldRun, 'starting'), '');
    assert.deepEqual(workerTexts(await openDetail(w, oldRun)), []);
    assert.deepEqual(Object.fromEntries((await looseTiles(w)).map((x) => [x.runDir, x.workerName])), { [oldRun]: null, ...(hasNewRun ? { [newRun]: 'builtin' } : {}) });
    if (hasNewRun) {
      assert.equal(await stateWorker(w, newRun, 'starting'), 'builtin');
      assert.deepEqual(workerTexts(await openDetail(w, newRun)), ['手元のマシン']);
    }
  });
}

// ---------- ?demo=1 ----------
// 画面に出る文字と、属性（吹き出し・リンク先）を含む HTML
const screenOf = (page) => page.document.body.textContent + page.app.innerHTML;

test('?demo=1 の run の詳細では、「ワーカー」の行を残し、実際の名前は「タスクキュー」を含めてどこにも出さない', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  const run = remoteTask(w, repo, { name: 'remote', slug: REMOTE_A, worker_name: 'cloud-1' });
  await w.start();
  assert.ok(screenOf(await openDetail(w, run)).includes('cloud-1'), '?demo=1 なしの画面に実名が無い（集め方の誤り）');
  const page = await openDetail(w, run, '&demo=1');
  assert.equal(/cloud-1/i.test(screenOf(page)), false);
  const texts = workerTexts(page);
  assert.equal(texts.length, 1);
  assert.ok(texts[0].trim(), '仮の名前が空');
});

test('?demo=1 の一覧では、リモートワーカーの行に仮の名前を出し、実際の名前はどこにも出さない。手元のタスクの行には何も足さない', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  // ?demo=1 ではタイトルが置き換わるので、行は状態の印で見分ける
  remoteTask(w, repo, { name: 'remote', status: 'running', slug: REMOTE_A, worker_name: 'cloud-1', meta: { status: 'running' } });
  localTask(w, repo, { name: 'local', status: 'failed', worker_name: 'builtin', runs: [{ slug: '20261201-000000-local', status: 'failed' }] });
  await w.start();
  assert.ok(screenOf(await openList(w, '?tab=loose')).includes('cloud-1'), '?demo=1 なしの画面に実名が無い（集め方の誤り）');
  const page = await openList(w, '?tab=loose&demo=1');
  assert.equal(/cloud-1/i.test(screenOf(page)), false);
  const partsOf = (status) => {
    const hits = page.app.querySelectorAll('.trow').filter((r) => r.querySelector('.b-' + status));
    assert.equal(hits.length, 1, status + ' の行が 1つでない');
    return placeParts(hits[0].querySelector('.ts').textContent.split(' · '));
  };
  const remote = partsOf('running');
  assert.equal(remote.length, 1);
  assert.match(remote[0], /^ワーカー \S/);
  assert.deepEqual(partsOf('failed'), []);
});

test('?demo=1 の一覧では、ゴールに属するタスクの行（「いま実行中」・マネージャーのタブ）でも、実際のワーカーの名前を仮の名前にする', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  w.goal(repo, GOAL_ID);
  remoteTask(w, repo, { goal_id: GOAL_ID, name: 'remote', status: 'running', slug: REMOTE_A, worker_name: 'cloud-1', meta: { status: 'running' } });
  await w.start();
  // 「いま実行中」と、マネージャーのタブの、ただ 1つの行の場所の項目と、画面全体。?demo=1 ではタブの名前と URL の値が置き換わるので、タブは並び（全体・マネージャー）で選ぶ
  const visit = async (search) => {
    const page = await openList(w, search), seen = [];
    const collect = () => {
      const rows = page.app.querySelectorAll('.trow');
      assert.equal(rows.length, 1);
      seen.push({ parts: placeParts(rows[0].querySelector('.ts').textContent.split(' · ')), screen: screenOf(page) });
    };
    collect();
    page.app.querySelectorAll('.tab')[1].click();
    await waitFor(() => page.app.querySelectorAll('.tab')[1].getAttribute('aria-selected') === 'true' && page.app.querySelector('.goal .trow'), 'マネージャーのタブの表示');
    collect();
    return seen;
  };
  assert.deepEqual((await visit('')).map((x) => x.parts), [['ワーカー cloud-1'], ['ワーカー cloud-1']]);
  for (const { parts, screen } of await visit('?demo=1')) {
    assert.equal(/cloud-1/i.test(screen), false);
    assert.equal(parts.length, 1);
    assert.match(parts[0], /^ワーカー \S/);
  }
});
