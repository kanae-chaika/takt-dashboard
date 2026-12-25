// 実行: node --test test/parallel-retry.test.js
// 並列の子がエラーの後に同じ iteration でやり直されたときの、run の詳細の「実行経路」とタイムラインの表示（Issue #78）。
// takt は並列の子の execute がエラーで終わると、親の step を中断せず、同じ iteration のまま execute からやり直す。
// サーバーはやり直しの試行の key を x#n@2・x#n@3 と分けて返す（test/timeline.test.js で確認済み）。ここでは画面の側を確かめる。
// bin/takt-dashboard を子プロセスで起動し、/ の HTML の <script> を node:vm と test/fake-dom.js の FakeDocument で動かす（test/a11y.test.js と同じ方法）。
// FakeDocument はレイアウトを計算しないので、カードの幅や列の位置そのものは見られない。並び（DOM の構造）と、線の両端のカードを確かめる。
// HOME と cwd は一時ディレクトリにして、実環境の ~/.takt や ~/.config/takt-dashboard を読ませない
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { startDashboard, stopDashboard, waitFor } from './helpers.js';
import { FakeDocument, FakeEvent, Listeners, cssEscape } from './fake-dom.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-test-')));
const HOME = path.join(ROOT, 'home');
const REPO = path.join(ROOT, 'repo');
const RUNS = path.join(REPO, '.takt', 'runs');
const at = (s) => '2026-11-05T01:00:' + String(s).padStart(2, '0') + '.000Z';
const FIRST_ERROR = 'arch-review の1回目のエラーです';
const SECOND_ERROR = 'arch-review の2回目のエラーです';

const judgeDone = (step, iteration, ts) => [
  { type: 'phase_judge_stage', step, iteration, stage: 1, method: 'structured_output', status: 'done', response: '{"reason":"問題なし"}', timestamp: ts },
  { type: 'phase_complete', step, iteration, phaseName: 'judge', status: 'done', content: 'approved', timestamp: ts },
];
// plan（通常の step）→ reviewers（並列。arch-review は 1回目・2回目がエラーで、3回目で通る。flow-review はやり直し無し）→ fix（通常の step）
const RETRY_EVENTS = [
  { type: 'step_start', step: 'plan', iteration: 1, provider: 'claude', model: 'sonnet', timestamp: at(1) },
  { type: 'phase_start', step: 'plan', iteration: 1, phaseName: 'execute', timestamp: at(1) },
  { type: 'phase_complete', step: 'plan', iteration: 1, phaseName: 'execute', status: 'done', timestamp: at(2) },
  { type: 'step_complete', step: 'plan', iteration: 1, status: 'done', timestamp: at(3) },
  { type: 'step_start', step: 'reviewers', iteration: 2, provider: 'claude', model: 'sonnet', timestamp: at(4) },
  { type: 'phase_start', step: 'arch-review', iteration: 2, phaseName: 'execute', timestamp: at(5) },
  { type: 'phase_complete', step: 'arch-review', iteration: 2, phaseName: 'execute', status: 'error', error: FIRST_ERROR, timestamp: at(6) },
  { type: 'phase_start', step: 'flow-review', iteration: 2, phaseName: 'execute', timestamp: at(7) },
  { type: 'phase_start', step: 'arch-review', iteration: 2, phaseName: 'execute', timestamp: at(8) },
  { type: 'phase_complete', step: 'arch-review', iteration: 2, phaseName: 'execute', status: 'error', error: SECOND_ERROR, timestamp: at(9) },
  { type: 'phase_start', step: 'arch-review', iteration: 2, phaseName: 'execute', timestamp: at(10) },
  { type: 'phase_complete', step: 'flow-review', iteration: 2, phaseName: 'execute', status: 'done', timestamp: at(11) },
  ...judgeDone('flow-review', 2, at(12)),
  { type: 'phase_complete', step: 'arch-review', iteration: 2, phaseName: 'execute', status: 'done', timestamp: at(13) },
  ...judgeDone('arch-review', 2, at(14)),
  { type: 'step_complete', step: 'reviewers', iteration: 2, status: 'done', timestamp: at(15) },
  { type: 'step_start', step: 'fix', iteration: 3, provider: 'claude', model: 'sonnet', timestamp: at(16) },
  { type: 'phase_start', step: 'fix', iteration: 3, phaseName: 'execute', timestamp: at(16) },
  { type: 'phase_complete', step: 'fix', iteration: 3, phaseName: 'execute', status: 'done', timestamp: at(17) },
  { type: 'step_complete', step: 'fix', iteration: 3, status: 'done', timestamp: at(18) },
];
// やり直した最後の試行もエラーで終わった run（arch-review は 1回目・2回目ともエラー）
const LAST_ERROR_EVENTS = [
  { type: 'step_start', step: 'reviewers', iteration: 1, provider: 'claude', model: 'sonnet', timestamp: at(1) },
  { type: 'phase_start', step: 'arch-review', iteration: 1, phaseName: 'execute', timestamp: at(2) },
  { type: 'phase_complete', step: 'arch-review', iteration: 1, phaseName: 'execute', status: 'error', error: FIRST_ERROR, timestamp: at(3) },
  { type: 'phase_start', step: 'flow-review', iteration: 1, phaseName: 'execute', timestamp: at(4) },
  { type: 'phase_start', step: 'arch-review', iteration: 1, phaseName: 'execute', timestamp: at(5) },
  { type: 'phase_complete', step: 'arch-review', iteration: 1, phaseName: 'execute', status: 'error', error: SECOND_ERROR, timestamp: at(6) },
  { type: 'phase_complete', step: 'flow-review', iteration: 1, phaseName: 'execute', status: 'done', timestamp: at(7) },
  ...judgeDone('flow-review', 1, at(8)),
  { type: 'step_complete', step: 'reviewers', iteration: 1, status: 'error', content: SECOND_ERROR, timestamp: at(9) },
];
// レート上限で親の step ごと中断し、同じ iteration でやり直した run。takt 0.74.0 の mock provider の run と同じ並び（親の step_start が同じ iteration で 2回出る。
// test/provider-switch.test.js の subRetryEvents と同じ）。サーバーは 2つ目の枠の arch-review にも @2 を付けるので、枠をまたいで「やり直し」と見なさないことを確かめる
const RATE_LIMIT_EVENTS = [
  { type: 'step_start', step: 'review', iteration: 1, provider: 'codex', model: 'gpt-5', timestamp: at(1) },
  { type: 'phase_start', step: 'arch-review', iteration: 1, phaseName: 'execute', timestamp: at(2) },
  { type: 'phase_complete', step: 'arch-review', iteration: 1, phaseName: 'execute', status: 'rate_limited', timestamp: at(2) },
  { type: 'step_complete', step: 'review', iteration: 1, status: 'rate_limited', timestamp: at(3) },
  { type: 'step_start', step: 'review', iteration: 1, provider: 'codex', model: 'gpt-5', timestamp: at(4) },
  { type: 'phase_start', step: 'arch-review', iteration: 1, phaseName: 'execute', timestamp: at(5) },
  { type: 'phase_complete', step: 'arch-review', iteration: 1, phaseName: 'execute', status: 'done', timestamp: at(5) },
  ...judgeDone('arch-review', 1, at(6)),
  { type: 'step_complete', step: 'review', iteration: 1, status: 'done', timestamp: at(7) },
];
// やり直しの無い並列の枠だけの run
const PLAIN_EVENTS = [
  { type: 'step_start', step: 'reviewers', iteration: 1, provider: 'claude', model: 'sonnet', timestamp: at(1) },
  { type: 'phase_start', step: 'arch-review', iteration: 1, phaseName: 'execute', timestamp: at(2) },
  { type: 'phase_start', step: 'flow-review', iteration: 1, phaseName: 'execute', timestamp: at(3) },
  { type: 'phase_complete', step: 'arch-review', iteration: 1, phaseName: 'execute', status: 'done', timestamp: at(4) },
  ...judgeDone('arch-review', 1, at(5)),
  { type: 'phase_complete', step: 'flow-review', iteration: 1, phaseName: 'execute', status: 'done', timestamp: at(6) },
  ...judgeDone('flow-review', 1, at(7)),
  { type: 'step_complete', step: 'reviewers', iteration: 1, status: 'done', timestamp: at(8) },
];

// 名前に @ を含む子どうし（takt の step の名前に @ の制限は無い）。security はやり直しで通り、quality はやり直し無し
const AT_NAME_EVENTS = [
  { type: 'step_start', step: 'reviewers', iteration: 1, provider: 'claude', model: 'sonnet', timestamp: at(1) },
  { type: 'phase_start', step: 'review@security', iteration: 1, phaseName: 'execute', timestamp: at(2) },
  { type: 'phase_complete', step: 'review@security', iteration: 1, phaseName: 'execute', status: 'error', error: FIRST_ERROR, timestamp: at(3) },
  { type: 'phase_start', step: 'review@quality', iteration: 1, phaseName: 'execute', timestamp: at(4) },
  { type: 'phase_start', step: 'review@security', iteration: 1, phaseName: 'execute', timestamp: at(5) },
  { type: 'phase_complete', step: 'review@quality', iteration: 1, phaseName: 'execute', status: 'done', timestamp: at(6) },
  ...judgeDone('review@quality', 1, at(7)),
  { type: 'phase_complete', step: 'review@security', iteration: 1, phaseName: 'execute', status: 'done', timestamp: at(8) },
  ...judgeDone('review@security', 1, at(9)),
  { type: 'step_complete', step: 'reviewers', iteration: 1, status: 'done', timestamp: at(10) },
];

// レート上限で止まり、やり直さずに終わった run（RATE_LIMIT_EVENTS の 1つ目の枠まで）
const LIMIT_ENDED_EVENTS = RATE_LIMIT_EVENTS.slice(0, 4);
// レート上限で止まった子の phase_complete がログに無い run
const LIMIT_NO_CHILD_EVENTS = RATE_LIMIT_EVENTS.filter((e) => !(e.type === 'phase_complete' && e.status === 'rate_limited'));
// 通常の step がレート上限で止まり、同じ iteration でやり直した後、次の step がレート上限で止まったまま終わった run
const STEP_LIMIT_EVENTS = [
  { type: 'step_start', step: 'plan', iteration: 1, provider: 'codex', model: 'gpt-5', timestamp: at(1) },
  { type: 'step_complete', step: 'plan', iteration: 1, status: 'rate_limited', timestamp: at(2) },
  { type: 'step_start', step: 'plan', iteration: 1, provider: 'claude', model: 'sonnet', timestamp: at(3) },
  { type: 'step_complete', step: 'plan', iteration: 1, status: 'done', timestamp: at(4) },
  { type: 'step_start', step: 'fix', iteration: 2, provider: 'codex', model: 'gpt-5', timestamp: at(5) },
  { type: 'step_complete', step: 'fix', iteration: 2, status: 'rate_limited', timestamp: at(6) },
];

const RUN_RETRY = path.join(RUNS, '20261105-100000-retry');
const RUN_LAST_ERROR = path.join(RUNS, '20261105-110000-last-error');
const RUN_RATE_LIMIT = path.join(RUNS, '20261105-120000-rate-limit');
const RUN_PLAIN = path.join(RUNS, '20261105-130000-plain');
const RUN_AT_NAME = path.join(RUNS, '20261105-140000-at-name');
const RUN_LIMIT_ENDED = path.join(RUNS, '20261105-150000-limit-ended');
const RUN_LIMIT_NO_CHILD = path.join(RUNS, '20261105-160000-limit-no-child');
const RUN_STEP_LIMIT = path.join(RUNS, '20261105-170000-step-limit');
const metaOf = (runDir, status, updatedAt = at(30)) => ({ status, runSlug: path.basename(runDir), workflow: 'default', currentIteration: 3, startTime: at(0), updatedAt });

function makeRun(runDir, status, events) {
  fs.mkdirSync(path.join(runDir, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify(metaOf(runDir, status)));
  fs.writeFileSync(path.join(runDir, 'logs', 'a.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
}

let server, SCRIPT, BODY;

before(async () => {
  fs.mkdirSync(HOME, { recursive: true });
  makeRun(RUN_RETRY, 'completed', RETRY_EVENTS);
  makeRun(RUN_LAST_ERROR, 'failed', LAST_ERROR_EVENTS);
  makeRun(RUN_RATE_LIMIT, 'completed', RATE_LIMIT_EVENTS);
  makeRun(RUN_PLAIN, 'completed', PLAIN_EVENTS);
  makeRun(RUN_AT_NAME, 'completed', AT_NAME_EVENTS);
  makeRun(RUN_LIMIT_ENDED, 'failed', LIMIT_ENDED_EVENTS);
  makeRun(RUN_LIMIT_NO_CHILD, 'completed', LIMIT_NO_CHILD_EVENTS);
  makeRun(RUN_STEP_LIMIT, 'failed', STEP_LIMIT_EVENTS);
  // PATH を空にして、手元にインストールされた takt 本体を読ませない
  server = await startDashboard({ cwd: REPO, home: HOME, env: { PATH: '', TAKT_DASHBOARD_ROOTS: '' } });
  const html = await (await fetch(server.base + '/')).text();
  SCRIPT = html.match(/<script>([\s\S]*)<\/script>/)[1];
  BODY = html.match(/<body>([\s\S]*?)<script>/)[1];
});

after(async () => {
  await stopDashboard(server);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ?run= で runDir の詳細を開いた 1枚のページ。onElement は、最初の描画より前に要素へ寸法を与えるテストだけ渡す
function loadPage(runDir, onElement = null) {
  const document = new FakeDocument(BODY);
  if (onElement) document.onElement = onElement;
  const ctx = {
    document, console, URLSearchParams, CSS: { escape: cssEscape },
    location: { search: '?run=' + encodeURIComponent(runDir), pathname: '/' }, history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: (u) => fetch(server.base + u),
    // 2秒ごとの tick はテストが rerender() で明示的に呼ぶ
    setInterval: () => 0, setTimeout,
    scrollY: 0, scrollTo() {}, listeners: new Listeners(), addEventListener(t, fn) { this.listeners.add(t, fn); },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  document.ctx = ctx;
  new vm.Script(SCRIPT, { filename: 'takt-dashboard-browser.js' }).runInContext(ctx);
  return { document, ctx, viewer: document.getElementById('viewer') };
}
async function renderedPage(runDir, onElement) {
  const page = loadPage(runDir, onElement);
  await waitFor(() => page.document.querySelector('#path .lane'), '最初の描画');
  return page;
}
// meta.json の updatedAt を変えて応答を変え、2秒ごとの再描画を 1回起こす
async function rerender(page, runDir, status, n) {
  fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify(metaOf(runDir, status, at(40 + n))));
  await page.ctx.tick();
}
// フォーカスしてキーを押す。<button> ではブラウザと同じく Enter / Space が click になる（test/a11y.test.js と同じ）
function press(page, el, key) {
  el.focus();
  const target = page.document.activeElement;
  const ev = new FakeEvent('keydown', { key });
  target.dispatchEvent(ev);
  if (!ev.defaultPrevented && target.localName === 'button' && (key === 'Enter' || key === ' ')) target.dispatchEvent(new FakeEvent('click'));
  return ev;
}
const title = (page) => page.document.getElementById('vtitle').textContent;
const vbody = (page) => page.document.getElementById('vbody').textContent;
const describe = (el) => el ? el.localName + (el.className ? '.' + el.className.trim().replace(/\s+/g, '.') : '') + JSON.stringify(el.dataset) + (el.isConnected ? '' : '（DOM から外れている）') : 'null';
const assertSameElement = (actual, expected, msg = '') => assert.ok(actual === expected, msg + ' 実際: ' + describe(actual) + ' 期待: ' + describe(expected));

// サーバーの timeline（タイムラインの「エラー」ボタンの data-ei はこの添字）
async function timelineOf(runDir) {
  return (await (await fetch(server.base + '/api/state?run=' + encodeURIComponent(runDir))).json()).timeline;
}
const errorRowIndex = (tl, key) => { const i = tl.findIndex((r) => r.kind === 'phase' && r.key === key && r.phase === 'execute' && r.status === 'error'); assert.ok(i >= 0, key + ' のエラー行がある（前提）'); return i; };
// 経路のカード。開けないカードには data-si が付かないので、名前と、同じ名前のカードの中での文書の順で見分ける
// （枠は開始順に並び、同じ子の試行は 1回目から順に並ぶので、文書の順 = 試行の順）
const nameOf = (el) => el.querySelector('.nm').textContent.split(' ')[0];
const cardsNamed = (page, name) => page.document.querySelectorAll('#path .node').filter((n) => nameOf(n) === name);
const card = (page, name, nth = 1) => { const el = cardsNamed(page, name)[nth - 1]; assert.ok(el, name + ' の ' + nth + '枚目のカードがある'); return el; };
// カードの名前と試行の番目（「arch-review 2」など）
const labelOf = (page, el) => nameOf(el) + ' ' + (cardsNamed(page, nameOf(el)).indexOf(el) + 1);
const cardLabel = (el) => el.querySelector('.sv').textContent.trim();
// タイムラインの行（エラーの行は「エラー」ボタンの data-ei で探す）
const errorRow = (page, ei) => { const b = page.document.querySelector('#tl button.judge[data-ei="' + ei + '"]'); assert.ok(b, 'data-ei=' + ei + ' の「エラー」ボタンがある'); return b.closest('tr'); };

const ARCH1 = 'arch-review#2', ARCH2 = 'arch-review#2@2', ARCH3 = 'arch-review#2@3', FLOW = 'flow-review#2';

test('前提: サーバーはやり直しの試行の key を arch-review#2・@2・@3 に分けて返す', async () => {
  const tl = await timelineOf(RUN_RETRY);
  assert.deepEqual(tl.filter((r) => r.kind === 'sub' && r.step === 'arch-review').map((r) => r.key), [ARCH1, ARCH2, ARCH3]);
  assert.deepEqual(tl.filter((r) => r.kind === 'sub' && r.step === 'flow-review').map((r) => r.key), [FLOW]);
});

// ---------- 実行経路: 並び ----------

test('やり直しのある枠では、同じ子の試行が 1回目・2回目・3回目の順に 1つの行（.tries）に並び、やり直しの無い子は自分の行の 1枚目になる', async () => {
  const page = await renderedPage(RUN_RETRY);
  const group = page.document.querySelector('#path .group');
  assert.ok(group, '並列の枠がある');
  assert.ok(group.classList.contains('has-retry'), '枠の class: ' + group.className);
  // 行の並びは 1回目の開始順（arch-review → flow-review）。カードの状態の文言で試行を見分ける
  const rows = group.querySelectorAll('.tries');
  assert.deepEqual(rows.map((row) => row.querySelectorAll('.node').map((n) => nameOf(n) + ':' + cardLabel(n))),
    [['arch-review:error → リトライ', 'arch-review:error → リトライ', 'arch-review:approved'], ['flow-review:approved']]);
  // カードはすべてどれかの行の中にあり、枠の直下に残ったカードは無い
  assert.equal(group.querySelectorAll('.node').length, 4);
  assert.equal(group.querySelectorAll('.group > .node').length, 0, '枠の直下にカードを残さない');
});

test('名前に @ を含む別の子を同じ子の試行とみなさず、やり直した子だけを横に並べる', async () => {
  const page = await renderedPage(RUN_AT_NAME);
  const rows = page.document.querySelectorAll('#path .tries').map((row) => row.querySelectorAll('.node').map((n) => nameOf(n) + ': ' + cardLabel(n)));
  assert.deepEqual(rows, [['review@security: error → リトライ', 'review@security: approved'], ['review@quality: approved']]);
  assert.match(card(page, 'review@security').getAttribute('aria-label'), /^review@security 1回目 /);
});

test('やり直しの無い枠は、今までどおり子のカードが枠の直下に縦に並び、横並びの行（.tries）も has-retry も無い', async () => {
  const page = await renderedPage(RUN_PLAIN);
  const group = page.document.querySelector('#path .group');
  assert.ok(group, '並列の枠がある');
  assert.equal(group.classList.contains('has-retry'), false, '枠の class: ' + group.className);
  assert.equal(group.querySelectorAll('.tries').length, 0);
  assert.deepEqual(group.querySelectorAll('.group > .node').map(nameOf), ['arch-review', 'flow-review'], '子のカード 2枚が枠の直下に開始順にある');
  assert.equal(group.getAttribute('style'), null, '枠に inline の style を付けない');
});

// ---------- 実行経路: カードの状態 ----------

test('後にやり直しがあるカード（1回目・2回目）は赤（st-err）の点線（retried）で「error → リトライ」、通った最後の試行は今までどおり判定のラベル', async () => {
  const page = await renderedPage(RUN_RETRY);
  assert.equal(cardsNamed(page, 'arch-review').length, 3, '前提: arch-review のカードは 3枚');
  for (const nth of [1, 2]) {
    const el = card(page, 'arch-review', nth);
    assert.ok(el.classList.contains('st-err') && el.classList.contains('retried'), nth + '回目の class: ' + el.className);
    assert.equal(cardLabel(el), 'error → リトライ', nth + '回目の状態の文言');
  }
  const last = card(page, 'arch-review', 3);
  assert.ok(last.classList.contains('st-done'), '3回目の class: ' + last.className);
  assert.equal(cardLabel(last), 'approved');
  const flow = card(page, 'flow-review');
  assert.ok(flow.classList.contains('st-done'), 'flow-review の class: ' + flow.className);
  assert.equal(cardLabel(flow), 'approved');
});

test('最後の試行がエラーで終わったときは、最後のカードは今までどおり赤（st-err）の「error」で、前の試行だけが「error → リトライ」', async () => {
  const page = await renderedPage(RUN_LAST_ERROR);
  const first = card(page, 'arch-review', 1);
  assert.ok(first.classList.contains('st-err') && first.classList.contains('retried'), '1回目の class: ' + first.className);
  assert.equal(cardLabel(first), 'error → リトライ');
  const last = card(page, 'arch-review', 2);
  assert.ok(last.classList.contains('st-err'), '2回目の class: ' + last.className);
  assert.equal(last.classList.contains('retried'), false, '最後の試行は点線にしない');
  assert.equal(cardLabel(last), 'error');
  assert.ok(last.querySelector('.sv .jl'), '文字も赤（.node.st-err .jl）で出す');
  assert.ok(page.document.querySelector('#path .group').classList.contains('st-err'), '枠の見出しの error も赤（.group.st-err .gl .jl）で出す');
});

test('レート上限で親の step ごと中断したときは今までどおり枠が 2つ並び、どちらの枠もやり直しの横並びにせず、「error → リトライ」も出さない', async () => {
  const tl = await timelineOf(RUN_RATE_LIMIT);
  assert.deepEqual(tl.filter((r) => r.kind === 'sub').map((r) => r.key), ['arch-review#1', 'arch-review#1@2'], '前提: 2つ目の枠の子にも @2 が付く');
  const page = await renderedPage(RUN_RATE_LIMIT);
  const groups = page.document.querySelectorAll('#path .group');
  assert.equal(groups.length, 2, '枠が 2つ');
  for (const g of groups) {
    assert.equal(g.classList.contains('has-retry'), false, '枠の class: ' + g.className);
    assert.equal(g.querySelectorAll('.tries').length, 0);
    assert.equal(g.querySelectorAll('.group > .node').length, 1, '子のカードは枠の直下に 1枚');
  }
  const first = card(page, 'arch-review', 1);
  assert.ok(groups[0].contains(first), '1回目のカードは 1つ目の枠にある');
  assert.equal(cardLabel(first), 'rate_limited → リトライ', '1つ目の枠の子に、止まってやり直したことを出す');
  assert.ok(first.querySelector('.sv .jl'), '黄色の文字（.jl）で出す');
  assert.ok(!groups[0].querySelector('.gl').textContent.includes('rate_limited'), '枠の見出しには出さない: ' + groups[0].querySelector('.gl').textContent);
  assert.equal(first.hasAttribute('tabindex'), false, 'エラーを開くカードにしない');
  for (const n of page.document.querySelectorAll('#path .node')) assert.ok(!cardLabel(n).includes('error → リトライ'), 'カードの文言: ' + cardLabel(n));
  for (const tr of page.document.querySelectorAll('#tl tr')) assert.ok(!tr.textContent.includes('error → リトライ'), 'タイムラインの行: ' + tr.textContent);
});

test('レート上限で止まった通常の step も、子と同じ黄色の「rate_limited → リトライ」にし、やり直しが無ければ「rate_limited」だけにする', async () => {
  const page = await renderedPage(RUN_STEP_LIMIT);
  const plan = card(page, 'plan', 1), fix = card(page, 'fix', 1);
  for (const el of [plan, fix]) { assert.ok(el.classList.contains('st-warn'), el.className); assert.ok(el.querySelector('.sv .jl'), '黄色の文字（.jl）で出す'); }
  assert.equal(cardLabel(plan), 'rate_limited → リトライ');
  assert.ok(card(page, 'plan', 2).classList.contains('st-done'), 'やり直した 2つ目の箱は完了');
  assert.equal(cardLabel(fix), 'rate_limited', 'やり直していない step に「→ リトライ」を付けない');
  // タイムラインの行も、カードと同じ条件で「→ リトライ」を付ける
  const rows = page.document.querySelectorAll('#tl tr.warn').map((tr) => tr.textContent).filter((s) => s.includes('rate_limited'));
  assert.equal(rows.length, 2, 'レート上限の行は 2つ: ' + rows.join(' | '));
  assert.ok(rows[0].includes('rate_limited → リトライ'), rows[0]);
  assert.ok(!rows[1].includes('リトライ'), rows[1]);
});

test('並列の子がレート上限で止まり、やり直さずに終わった run では、子のカードに「rate_limited」だけを出す', async () => {
  const page = await renderedPage(RUN_LIMIT_ENDED);
  assert.equal(cardLabel(card(page, 'arch-review', 1)), 'rate_limited');
  assert.ok(!page.document.querySelector('#path .gl').textContent.includes('rate_limited'));
});

test('どの子がレート上限で止まったかがログに無いときは、枠の見出しに出す', async () => {
  const page = await renderedPage(RUN_LIMIT_NO_CHILD);
  assert.ok(page.document.querySelector('#path .gl').textContent.includes('rate_limited → リトライ'), page.document.querySelector('#path .gl').textContent);
});

// ---------- 実行経路: カードからエラーを開く ----------

test('後にやり直しがあるカードは role="button" tabindex="0" でフォーカスでき、クリックでその試行のエラーを開く（タイムラインの「エラー」ボタンと同じ内容）', async (t) => {
  const tl = await timelineOf(RUN_RETRY);
  const cases = [
    { nth: 1, key: ARCH1, text: FIRST_ERROR, other: SECOND_ERROR },
    { nth: 2, key: ARCH2, text: SECOND_ERROR, other: FIRST_ERROR },
  ];
  for (const c of cases) {
    await t.test(c.nth + '回目', async () => {
      // タイムラインの「エラー」ボタンで開いた内容を、カードで開いた内容の期待値にする
      const ref = await renderedPage(RUN_RETRY);
      errorRow(ref, errorRowIndex(tl, c.key)).querySelector('button.judge[data-ei]').click();
      await waitFor(() => ref.viewer.open, 'タイムラインのボタンでモーダルが開く');
      const expected = { title: title(ref), body: vbody(ref) };
      assert.equal(expected.title, 'arch-review のエラー', '前提');

      const page = await renderedPage(RUN_RETRY);
      const el = card(page, 'arch-review', c.nth);
      assert.equal(el.getAttribute('role'), 'button');
      assert.equal(el.getAttribute('tabindex'), '0');
      el.click();
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      assert.equal(page.viewer.isModal, true);
      assert.deepEqual({ title: title(page), body: vbody(page) }, expected);
      assert.ok(vbody(page).includes(c.text), vbody(page));
      assert.ok(!vbody(page).includes(c.other), 'ほかの試行のエラーを出さない: ' + vbody(page));
    });
  }
});

test('後にやり直しがあるカードで Enter / Space を押すとエラーを開き、Space の既定動作（ページのスクロール）は止める', async (t) => {
  for (const key of ['Enter', ' ']) {
    await t.test(JSON.stringify(key), async () => {
      const page = await renderedPage(RUN_RETRY);
      const el = card(page, 'arch-review', 1);
      el.focus();
      assertSameElement(page.document.activeElement, el, 'フォーカスできる');
      const ev = press(page, el, key);
      assert.equal(ev.defaultPrevented, true);
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      assert.equal(title(page), 'arch-review のエラー');
      assert.ok(vbody(page).includes(FIRST_ERROR), vbody(page));
      assert.ok(!vbody(page).includes(SECOND_ERROR), vbody(page));
    });
  }
});

test('後にやり直しがあるカードには、何回目の試行かと provider / model を含む名前（aria-label）が付き、その名前で選んだカードが自分の試行のエラーを開く', async (t) => {
  const label = (nth) => 'arch-review ' + nth + '回目 claude error → リトライ（エラーの内容を表示）';
  const page = await renderedPage(RUN_RETRY);
  assert.deepEqual(cardsNamed(page, 'arch-review').map((el) => el.getAttribute('aria-label')), [label(1), label(2), null], '3回目（判定を開くカード）には付けない');
  const cases = [{ nth: 1, text: FIRST_ERROR, other: SECOND_ERROR }, { nth: 2, text: SECOND_ERROR, other: FIRST_ERROR }];
  for (const c of cases) {
    await t.test(c.nth + '回目', async () => {
      const p = await renderedPage(RUN_RETRY);
      const found = p.document.querySelectorAll('#path .node').filter((el) => el.getAttribute('aria-label') === label(c.nth));
      assert.equal(found.length, 1, '名前が一意');
      found[0].click();
      await waitFor(() => p.viewer.open, 'モーダルが開く');
      assert.ok(vbody(p).includes(c.text), vbody(p));
      assert.ok(!vbody(p).includes(c.other), 'ほかの試行のエラーを出さない: ' + vbody(p));
    });
  }
});

test('最後の試行のエラーのカードは、今までどおり開けない（role も tabindex も付けない）', async () => {
  const page = await renderedPage(RUN_LAST_ERROR);
  const last = card(page, 'arch-review', 2);
  assert.equal(last.hasAttribute('tabindex'), false);
  assert.equal(last.hasAttribute('role'), false);
  last.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(page.viewer.open, false);
});

// ---------- 実行経路: 線 ----------

// ポートの位置をカードごとに変える。描いた時点の #path の中のカードの順を k として、x は k × 100（prev）/ k × 100 + 50（next）、y は k × 10。
// svg の path（M x1 y1 C … x2 y2）の両端から、どのカードのどのポートを結んだかを読み戻す
function portRects(page) {
  return (el) => {
    if (el.localName !== 'span' || !el.classList.contains('port')) return;
    const isNext = el.classList.contains('next');
    el.getBoundingClientRect = () => {
      const k = page.document.querySelectorAll('#path .node').indexOf(el.parentElement);
      const x = k * 100 + (isNext ? 50 : 0), y = k * 10;
      return { left: x, top: y, right: x, bottom: y, width: 0, height: 0, x, y };
    };
  };
}
function edgesOf(page) {
  const nodes = page.document.querySelectorAll('#path .node');
  const d = page.document.querySelector('#path svg.edges').innerHTML;
  return [...d.matchAll(/d="M(\S+) (\S+) C\S+ \S+ \S+ \S+ (\S+) (\S+)"/g)].map(([, x1, y1, x2, y2]) => {
    const a = Number(y1) / 10, b = Number(y2) / 10;
    assert.equal(Number(x1), a * 100 + 50, '線の始点は next のポート');
    assert.equal(Number(x2), b * 100, '線の終点は prev のポート');
    return labelOf(page, nodes[a]) + ' → ' + labelOf(page, nodes[b]);
  }).sort();
}
// 最初の描画より前に寸法を与えるため、ページを作るときに onElement を渡す（page は作った後に決まるので、関数の中で参照する）
async function pageWithPorts(runDir) {
  let page;
  const on = (el) => portRects(page)(el);
  page = loadPage(runDir, on);
  await waitFor(() => page.document.querySelector('#path .lane'), '最初の描画');
  return page;
}

test('線は、前の箱から各子の 1回目、同じ子の試行どうし（1回目 → 2回目 → 3回目）、各子の最後の試行から次の箱をつなぎ、それ以外はつながない', async () => {
  const page = await pageWithPorts(RUN_RETRY);
  assert.deepEqual(edgesOf(page), [
    'plan 1 → arch-review 1',
    'plan 1 → flow-review 1',
    'arch-review 1 → arch-review 2',
    'arch-review 2 → arch-review 3',
    'arch-review 3 → fix 1',
    'flow-review 1 → fix 1',
  ].sort());
});

test('やり直しの無い枠の線は今までどおり（前の箱 → 各子、各子 → 次の箱）', async () => {
  // plan → reviewers（やり直し無し）→ fix の run。RUN_RETRY から arch-review の 1回目・2回目を外して作る
  const runDir = path.join(RUNS, '20261105-140000-plain-edges');
  const dropped = new Set([at(5), at(6), at(8), at(9)]);
  makeRun(runDir, 'completed', RETRY_EVENTS.filter((e) => !(e.step === 'arch-review' && dropped.has(e.timestamp))));
  const tl = await timelineOf(runDir);
  assert.deepEqual(tl.filter((r) => r.kind === 'sub').map((r) => r.key).sort(), ['arch-review#2', 'flow-review#2'], '前提: やり直しが無い');
  const page = await pageWithPorts(runDir);
  assert.deepEqual(edgesOf(page), [
    'plan 1 → arch-review 1',
    'plan 1 → flow-review 1',
    'arch-review 1 → fix 1',
    'flow-review 1 → fix 1',
  ].sort());
});

// ---------- execute が done で終わった後の走り直し ----------

// takt 0.79.0 の ParallelRunner は、子の execute が done でも出力が空なら同じ iteration で走り直す（ParallelRunner.js:719–726、:767）。
// サーバーは走り直しにも @2 を付けるが、エラーの後のやり直しではないので、赤い点線の「error → リトライ」にも横並びにもしない
const RUN_DONE_RERUN = path.join(RUNS, '20261105-160000-done-rerun');
const RUN_MIXED = path.join(RUNS, '20261105-170000-mixed');
const planEvents = RETRY_EVENTS.slice(0, 5);
const fixEvents = (s) => [
  { type: 'step_complete', step: 'reviewers', iteration: 2, status: 'done', timestamp: at(s) },
  { type: 'step_start', step: 'fix', iteration: 3, provider: 'claude', model: 'sonnet', timestamp: at(s + 1) },
  { type: 'phase_start', step: 'fix', iteration: 3, phaseName: 'execute', timestamp: at(s + 1) },
  { type: 'phase_complete', step: 'fix', iteration: 3, phaseName: 'execute', status: 'done', timestamp: at(s + 2) },
  { type: 'step_complete', step: 'fix', iteration: 3, status: 'done', timestamp: at(s + 3) },
];
// plan → reviewers（arch-review は execute が done で終わった後に走り直して通る。flow-review は走り直し無し）→ fix
const DONE_RERUN_EVENTS = [
  ...planEvents,
  { type: 'phase_start', step: 'arch-review', iteration: 2, phaseName: 'execute', timestamp: at(5) },
  { type: 'phase_complete', step: 'arch-review', iteration: 2, phaseName: 'execute', status: 'done', timestamp: at(6) },
  { type: 'phase_start', step: 'flow-review', iteration: 2, phaseName: 'execute', timestamp: at(7) },
  { type: 'phase_start', step: 'arch-review', iteration: 2, phaseName: 'execute', timestamp: at(8) },
  { type: 'phase_complete', step: 'flow-review', iteration: 2, phaseName: 'execute', status: 'done', timestamp: at(9) },
  ...judgeDone('flow-review', 2, at(10)),
  { type: 'phase_complete', step: 'arch-review', iteration: 2, phaseName: 'execute', status: 'done', timestamp: at(11) },
  ...judgeDone('arch-review', 2, at(12)),
  ...fixEvents(13),
];
// plan → reviewers（arch-review は 1回目がエラー → 2回目は done → 出力が空で 3回目に走り直して通る。flow-review は 3回目の開始より後に始まる）→ fix
const MIXED_EVENTS = [
  ...planEvents,
  { type: 'phase_start', step: 'arch-review', iteration: 2, phaseName: 'execute', timestamp: at(5) },
  { type: 'phase_complete', step: 'arch-review', iteration: 2, phaseName: 'execute', status: 'error', error: FIRST_ERROR, timestamp: at(6) },
  { type: 'phase_start', step: 'arch-review', iteration: 2, phaseName: 'execute', timestamp: at(7) },
  { type: 'phase_complete', step: 'arch-review', iteration: 2, phaseName: 'execute', status: 'done', timestamp: at(8) },
  { type: 'phase_start', step: 'arch-review', iteration: 2, phaseName: 'execute', timestamp: at(9) },
  { type: 'phase_complete', step: 'arch-review', iteration: 2, phaseName: 'execute', status: 'done', timestamp: at(10) },
  ...judgeDone('arch-review', 2, at(11)),
  { type: 'phase_start', step: 'flow-review', iteration: 2, phaseName: 'execute', timestamp: at(12) },
  { type: 'phase_complete', step: 'flow-review', iteration: 2, phaseName: 'execute', status: 'done', timestamp: at(13) },
  ...judgeDone('flow-review', 2, at(14)),
  ...fixEvents(15),
];

test('execute が done で終わった後の走り直しだけの枠は、今までどおり子のカードが枠の直下に縦に並び、前の試行を「error → リトライ」にしない', async () => {
  makeRun(RUN_DONE_RERUN, 'completed', DONE_RERUN_EVENTS);
  const tl = await timelineOf(RUN_DONE_RERUN);
  assert.deepEqual(tl.filter((r) => r.kind === 'sub').map((r) => r.key), [ARCH1, FLOW, ARCH2], '前提: 走り直しに @2 が付く');
  const page = await pageWithPorts(RUN_DONE_RERUN);
  const group = page.document.querySelector('#path .group');
  assert.equal(group.classList.contains('has-retry'), false, '枠の class: ' + group.className);
  assert.equal(group.querySelectorAll('.tries').length, 0);
  assert.equal(group.getAttribute('style'), null, '枠に inline の style を付けない');
  assert.deepEqual(group.querySelectorAll('.group > .node').map(nameOf), ['arch-review', 'flow-review', 'arch-review'], '子のカード 3枚が枠の直下に開始順にある');
  const first = card(page, 'arch-review', 1);
  assert.equal(first.classList.contains('retried'), false, '1回目の class: ' + first.className);
  assert.ok(!cardLabel(first).includes('リトライ'), '1回目の状態の文言: ' + cardLabel(first));
  assert.equal(first.classList.contains('has-e'), false);
  for (const a of ['role', 'tabindex', 'data-ei']) assert.equal(first.hasAttribute(a), false, '1回目に ' + a + ' を付けない');
  assert.deepEqual(edgesOf(page), [
    'plan 1 → arch-review 1',
    'plan 1 → arch-review 2',
    'plan 1 → flow-review 1',
    'arch-review 1 → fix 1',
    'arch-review 2 → fix 1',
    'flow-review 1 → fix 1',
  ].sort());
  const trs = page.document.querySelectorAll('#tl tr');
  for (const tr of trs) {
    assert.ok(!tr.textContent.includes('リトライ'), 'タイムラインの行: ' + tr.textContent);
    if (tr.classList.contains('phase')) assert.equal(tr.classList.contains('warn'), false, 'タイムラインの行: ' + tr.textContent);
  }
  // 走り直す前の試行も含めて、execute の終わりの行は「execute → done」のまま（タイムラインの行は timeline の順に 1行ずつ並ぶ）
  assert.equal(trs.length, tl.length, '前提: タイムラインの行は timeline と同じ数');
  for (const key of [ARCH1, ARCH2, FLOW]) {
    const i = tl.findIndex((r) => r.kind === 'phase' && r.key === key && r.phase === 'execute');
    assert.ok(i >= 0, key + ' の execute の行がある（前提）');
    const cells = trs[i].querySelectorAll('td');
    assert.ok(trs[i].classList.contains('phase'), key + ' の行の class: ' + trs[i].className);
    assert.equal(cells[2].textContent, 'execute → done', key + ' の行: ' + trs[i].textContent);
  }
});

test('エラーの後のやり直しが done で終わってから走り直したときは、エラーの試行とやり直しだけを横に並べ、走り直しは別の行の 1枚目にする', async () => {
  makeRun(RUN_MIXED, 'completed', MIXED_EVENTS);
  const tl = await timelineOf(RUN_MIXED);
  assert.deepEqual(tl.filter((r) => r.kind === 'sub').map((r) => r.key), [ARCH1, ARCH2, ARCH3, FLOW], '前提');
  const page = await pageWithPorts(RUN_MIXED);
  const group = page.document.querySelector('#path .group');
  assert.ok(group.classList.contains('has-retry'), '枠の class: ' + group.className);
  assert.deepEqual(group.querySelectorAll('.tries').map((row) => row.querySelectorAll('.node').map((n) => labelOf(page, n))),
    [['arch-review 1', 'arch-review 2'], ['arch-review 3'], ['flow-review 1']]);
  const first = card(page, 'arch-review', 1);
  assert.ok(first.classList.contains('st-err') && first.classList.contains('retried'), '1回目の class: ' + first.className);
  assert.equal(cardLabel(first), 'error → リトライ');
  const second = card(page, 'arch-review', 2);
  assert.equal(second.classList.contains('retried'), false, '2回目の class: ' + second.className);
  assert.equal(second.classList.contains('has-e'), false, '2回目の class: ' + second.className);
  assert.ok(!cardLabel(second).includes('リトライ'), '2回目の状態の文言: ' + cardLabel(second));
  assert.deepEqual(edgesOf(page), [
    'plan 1 → arch-review 1',
    'plan 1 → arch-review 3',
    'plan 1 → flow-review 1',
    'arch-review 1 → arch-review 2',
    'arch-review 2 → fix 1',
    'arch-review 3 → fix 1',
    'flow-review 1 → fix 1',
  ].sort());
  assert.deepEqual(page.document.querySelectorAll('#tl tr').filter((tr) => tr.textContent.includes('リトライ')).map((tr) => tr.querySelector('button.judge[data-ei]')?.dataset.ei),
    [String(errorRowIndex(tl, ARCH1))], 'リトライの行は 1回目のエラーの行だけ');
});

// ---------- タイムライン ----------

test('タイムラインの、後にやり直しがあるエラーの行は黄色（tr.warn）の「⚠ execute → error → リトライ」になり、「エラー」ボタンとエラーの先頭の文は残る', async () => {
  const tl = await timelineOf(RUN_RETRY);
  const page = await renderedPage(RUN_RETRY);
  for (const [key, text] of [[ARCH1, FIRST_ERROR], [ARCH2, SECOND_ERROR]]) {
    const ei = errorRowIndex(tl, key);
    const tr = errorRow(page, ei);
    assert.ok(tr.classList.contains('warn'), key + ' の行の class: ' + tr.className);
    const s = tr.textContent.replace(/\u00a0/g, ' ');
    assert.ok(s.includes('⚠'), s);
    assert.ok(s.includes('execute → error → リトライ'), s);
    assert.equal(tr.querySelector('button.judge[data-ei="' + ei + '"]').textContent, 'エラー');
    assert.equal(tr.querySelector('.err').textContent, text);
  }
});

test('タイムラインの、最後の試行のエラーの行は今までどおり「execute → error」で、黄色にもリトライにもしない', async () => {
  const tl = await timelineOf(RUN_LAST_ERROR);
  const page = await renderedPage(RUN_LAST_ERROR);
  const first = errorRow(page, errorRowIndex(tl, 'arch-review#1'));
  assert.ok(first.classList.contains('warn'), '前の試行は黄色（対になる前提）: ' + first.className);
  const last = errorRow(page, errorRowIndex(tl, 'arch-review#1@2'));
  assert.equal(last.classList.contains('warn'), false, last.className);
  const s = last.textContent.replace(/\u00a0/g, ' ');
  assert.ok(s.includes('execute → error'), s);
  assert.ok(!s.includes('リトライ'), s);
  assert.equal(last.querySelector('.err').textContent, SECOND_ERROR);
});

// ---------- 2秒ごとの描き直し ----------

test('後にやり直しがあるカードにフォーカスがあるときに再描画が走っても、作り直された同じ試行のカードにフォーカスが残る', async (t) => {
  let n = 0;
  for (const nth of [1, 2]) {
    await t.test(nth + '回目', async () => {
      const page = await renderedPage(RUN_RETRY);
      const el = card(page, 'arch-review', nth);
      el.focus();
      assertSameElement(page.document.activeElement, el, 'フォーカスした（前提）');
      await rerender(page, RUN_RETRY, 'completed', n++);
      assert.equal(el.isConnected, false, '再描画で作り直されている（前提）');
      assertSameElement(page.document.activeElement, card(page, 'arch-review', nth), '再描画後のフォーカス');
    });
  }
});

test('実行中に同じ子の次の試行が始まると、同じページの次の描き直しで、前の試行のカードとタイムラインの行が「error → リトライ」に変わる', async () => {
  // 同じページのまま、1回目のエラーまでのログ → 2回目の開始を書き足したログ、と進める
  const runDir = path.join(RUNS, '20261105-150000-running');
  const upTo = (s) => RETRY_EVENTS.filter((e) => e.timestamp <= at(s));
  makeRun(runDir, 'running', upTo(7));
  const page = await renderedPage(runDir);
  let tl = await timelineOf(runDir);
  const before = card(page, 'arch-review', 1);
  assert.ok(before.classList.contains('st-err'), 'やり直しが始まる前は赤の error: ' + before.className);
  assert.equal(cardLabel(before), 'error');
  assert.equal(errorRow(page, errorRowIndex(tl, ARCH1)).classList.contains('warn'), false);

  fs.writeFileSync(path.join(runDir, 'logs', 'a.jsonl'), upTo(8).map((e) => JSON.stringify(e)).join('\n') + '\n');
  await rerender(page, runDir, 'running', 20);
  tl = await timelineOf(runDir);
  assert.equal(cardsNamed(page, 'arch-review').length, 2, '2回目のカードが出た（前提）');
  const after = card(page, 'arch-review', 1);
  assert.ok(after.classList.contains('st-err') && after.classList.contains('retried'), after.className);
  assert.equal(cardLabel(after), 'error → リトライ');
  assert.ok(errorRow(page, errorRowIndex(tl, ARCH1)).classList.contains('warn'));
  assert.ok(page.document.querySelector('#path .group').classList.contains('has-retry'));
});
