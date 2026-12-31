// 実行: node --test test/task-list-page.test.js
// タスクの一覧のページ（/。Issue #57・#82）: URL ごとに開くページ、ヘッダーの並び、左のタブ（全体・マネージャーごと・バラ）と数、「全体」の表と「いま実行中」、
// ゴールの小見出しとタスクの行、たたみ方、タブの中の絞り込みと件数、失敗の件数の数え方、URL のタブ、
// 2秒ごとの再描画でタブ・絞り込み・開いた状態・フォーカス・スクロール位置が消えないこと、?demo=1 で実名が残らないこと、
// run の詳細の「タスク」の枠から、そのタスクのマネージャーのタブへ戻る「マネージャー」のボタン、左のタブの長い名前の出し方（真ん中の省略・吹き出し・読み上げ）。
// テストごとに一時ディレクトリへ takt のファイルを置いて bin/takt-dashboard を起動し（task-list-world.js）、/ の HTML の <script> を node:vm で動かす。
// document は fake-dom.js の FakeDocument。一覧のデータは起動中のサーバーから取り、再描画のテストは、置いたファイルを書き換えてから 2秒ごとの処理（setInterval に渡された関数）を呼ぶ。
// 画面の要素は次のクラスで探す（実装はこのクラスを付ける）:
//   .tab  左のタブ 1つ（role="tab"。選んでいるタブは aria-selected="true"）   .sum  「全体」の表（マネージャー・バラが 1つずつの <button>。名前は .sumn、件数は .sv）
//   .trow  タスクの 1行（run がある行は <a href="/?run=…">）   .goal  ゴールの小見出しとその下の行のまとまり   .go  ゴールの目的   .badge  状態の印
//   #app .filters  タブの中の絞り込み（<button>）   #tasksec a.chip  run の詳細の「マネージャー」のボタン（<a href="/?tab=…">）
// タブの名前・行のタイトル・カードの名前は、それだけを文字に持つ要素に入れる（数や補足とつながった文字からは探さない）。
// たたみの行（「ほか N件を表示」など）は文言で探す。
// レイアウトは計算しないので、線・色・折り返し・720px 以下の配置は確かめない（「マネージャー」のボタン・左のタブの名前・「全体」の表の名前の折り返しと幅は、app.css の指定の文字を見る）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { FakeDocument, FakeEvent, cssEscape } from './fake-dom.js';
import { waitFor } from './helpers.js';
import { createWorld, deadPid } from './task-list-world.js';

const uuid = (c) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`;
const day = (d, time = '00:00:00') => `2026-12-${String(d).padStart(2, '0')}T${time}.000Z`;
const WS_ID = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
// 画面はブラウザのタイムゾーンで日時を出す（MM/DD HH:mm）
const localAt = (iso) => { const d = new Date(iso), p = (n) => String(n).padStart(2, '0'); return p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); };

// / の HTML を読み込んだ 1枚のページ。search は URL の ? 以降（'?run=…'・'?tab=…'・'?demo=1'）。
// failFetch(u) が true を返す取得は失敗させる（ページの script が最初に取るものから効くよう、script を動かす前に渡す。後から page.failFetch を差し替えてもよい）
async function openPage(w, search = '', { failFetch = () => false, storage = { getItem: () => null, setItem() {}, removeItem() {} } } = {}) {
  const html = await (await fetch(w.server.base + '/')).text();
  const document = new FakeDocument(html.match(/<body>([\s\S]*?)<script>/)[1]);
  const page = { document, fetched: [], urls: [], intervals: [], scrolls: [], onScroll: [], scroll: () => page.onScroll.forEach((fn) => fn()), onBlur: [], blur: () => page.onBlur.forEach((fn) => fn()), onResize: [], resize: () => page.onResize.forEach((fn) => fn()), failFetch };
  const ctx = {
    document, console, URLSearchParams, CSS: { escape: cssEscape },
    location: { search, pathname: '/' }, history: { replaceState: (a, b, u) => { page.urls.push(u); } },
    localStorage: storage,
    fetch: (u) => { page.fetched.push(u); return page.failFetch(u) ? Promise.reject(new Error('取得の失敗（テスト）')) : fetch(w.server.base + u); },
    // 2秒ごとの処理は、テストが page.intervals の関数を呼んで進める
    setInterval: (fn) => { page.intervals.push(fn); return page.intervals.length; }, clearInterval() {}, setTimeout, clearTimeout,
    innerWidth: 1400, innerHeight: 900, scrollY: 0, scrollTo: (...a) => { page.scrolls.push(a); }, addEventListener: (type, fn) => { if (type === 'scroll') page.onScroll.push(fn); if (type === 'blur') page.onBlur.push(fn); if (type === 'resize') page.onResize.push(fn); }, removeEventListener() {},
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  document.ctx = ctx;
  page.ctx = ctx;
  page.app = document.getElementById('app');
  new vm.Script(html.match(/<script>([\s\S]*)<\/script>/)[1], { filename: 'takt-dashboard-browser.js' }).runInContext(ctx);
  return page;
}
// 一覧のページを開き、最初の描画（タブが出る）を待つ
async function openList(w, search = '') {
  const page = await openPage(w, search);
  await waitFor(() => page.app.querySelector('.tab'), '一覧の最初の描画');
  return page;
}
// 2秒ごとの処理を 1回進め、cond が成り立つ（描き直された）のを待つ
async function tick(page, cond, what) {
  for (const fn of page.intervals) fn();
  await waitFor(cond, what);
}
// 応答が変わるようにファイルを書き換えた後に呼ぶ。2秒ごとの処理を進め、sel の要素が作り直されるのを待つ
async function redrawn(page, sel, what) {
  const before = page.app.querySelector(sel);
  assert.ok(before, '描き直しの前に ' + sel + ' が出ていない');
  await tick(page, () => { const now = page.app.querySelector(sel); return now && now !== before; }, what);
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const textOf = (el) => norm(el.textContent);
// 要素の境目に空白を入れた文字。textContent は境目に何も入れないので、<a>#12</a><span>1 / 3</span> は「#121 / 3」になり、隣の要素の数字とつながる
const spacedText = (el) => norm(el.nodes.map((n) => typeof n === 'string' ? n : spacedText(n)).join(' '));
// el の文字に what（文字列か正規表現）があるか。要素の分け方に左右されないよう、境目に空白を入れない文字と入れた文字の両方で見る
const has = (el, what) => [textOf(el), spacedText(el)].some((x) => typeof what === 'string' ? x.includes(what) : what.test(x));
// JS で hidden を変えるまでは属性のまま（FakeDocument はプロパティと属性をつながない）
const isHidden = (el) => typeof el.hidden === 'boolean' ? el.hidden : el.hasAttribute('hidden');
const isShown = (el) => { for (let n = el; n; n = n.parentElement) if (isHidden(n)) return false; return true; };
const shown = (root, sel) => root.querySelectorAll(sel).filter(isShown);
// el か、その中の要素の文字が name と同じ（名前・タイトルは、それだけを文字に持つ要素にある。「run-1」で「run-10」を拾わないよう、部分一致では探さない）
const nameIs = (el, name) => textOf(el) === name || el.descendants().some((x) => textOf(x) === name);
// known のうち el の名前になっているもの
const labelOf = (el, known) => known.find((l) => nameIs(el, l)) ?? '(不明: ' + textOf(el) + ')';

// ----- タスクの行 -----
const rows = (root) => shown(root, '.trow');
const rowsTitled = (root, label) => rows(root).filter((x) => nameIs(x, label));
const rowTitled = (root, label) => { const hits = rowsTitled(root, label); assert.equal(hits.length, 1, '「' + label + '」の行が 1つでない（' + hits.length + '）'); return hits[0]; };
// known のうち、出ている行のタイトル（出ている順）
const shownLabels = (root, known) => rows(root).map((x) => labelOf(x, known));
// 行が開く run の runDir。リンクでなければ null
function runOfRow(row) {
  const a = row.localName === 'a' ? row : row.querySelector('a');
  if (!a || !a.hasAttribute('href')) return null;
  const href = a.getAttribute('href');
  assert.ok(href.startsWith('/?'), '行のリンク先が /?run=… でない: ' + href);
  return new URLSearchParams(href.slice(1)).get('run');
}
const rowOfRun = (root, runDir) => rows(root).find((x) => runOfRow(x) === runDir) ?? null;

// ----- ゴール -----
const goalFrames = (root) => shown(root, '.goal');
const isGoalOf = (g, objective) => g.querySelectorAll('.go').some((x) => x.textContent === objective);
const goalFrame = (root, objective) => { const hits = goalFrames(root).filter((g) => isGoalOf(g, objective)); assert.equal(hits.length, 1, '目的「' + objective + '」のゴールが 1つでない（' + hits.length + '）'); return hits[0]; };
// known のうち、出ているゴールの目的（出ている順）
const shownGoals = (root, known) => goalFrames(root).map((g) => known.find((o) => isGoalOf(g, o)) ?? '(不明なゴール: ' + textOf(g) + ')');
// ゴールの小見出しの印（行の中の状態の印は除く）。[文言, class]
const goalBadges = (frame) => frame.querySelectorAll('.badge').filter((b) => !b.closest('.trow')).map((b) => [textOf(b), b.getAttribute('class')]);

// ----- 文言で探す・押す -----
// 文言が text と同じ、出ている要素のうち一番内側のもの（押す対象）。無ければ null
const byText = (root, text) => root.descendants().filter((x) => isShown(x) && textOf(x) === text).at(-1) ?? null;
// 文言が re に合う、出ているボタン
const buttonsLike = (root, re) => shown(root, 'button').filter((b) => re.test(textOf(b)));
function press(root, text) {
  const el = byText(root, text);
  assert.ok(el, '「' + text + '」が出ていない');
  el.click();
}
const activeOf = (page) => page.document.activeElement;
function focusAndPress(page, root, text) {
  const el = byText(root, text);
  assert.ok(el, '「' + text + '」が出ていない');
  el.focus();
  assert.equal(activeOf(page), el, '「' + text + '」にフォーカスできない');
  el.click();
}
const MORE_IN_GOAL = /^ほか \d+件を表示$/, DONE_GOALS = /したゴール \d+件$/;

// ----- 左のタブ -----
const ALL = '全体', LOOSE = 'バラ';
const tabs = (page) => shown(page.app, '.tab');
const tabNamed = (page, name) => { const hits = tabs(page).filter((x) => nameIs(x, name)); assert.equal(hits.length, 1, '「' + name + '」のタブが 1つでない（' + hits.length + '）'); return hits[0]; };
const tabNames = (page, known) => tabs(page).map((x) => labelOf(x, known));
// 選んでいるタブの名前（1つのはず）
const selectedTabs = (page, known) => tabs(page).filter((x) => x.getAttribute('aria-selected') === 'true').map((x) => labelOf(x, known));
const isTabSelected = (page, name) => tabNamed(page, name).getAttribute('aria-selected') === 'true';
// el の中で文字が name と同じ、一番内側の要素（長い名前は、省略する前半と残す末尾のように、複数の要素に分けて描かれることがある）
const nameElOf = (el, name) => [el, ...el.descendants()].filter((x) => textOf(x) === name).at(-1) ?? null;
// skip の要素を除いた文字（要素の境目に空白を入れる）
const textWithout = (el, skip) => el === skip ? '' : norm(el.nodes.map((n) => typeof n === 'string' ? n : textWithout(n, skip)).join(' '));
// タブに出ている数（名前の要素の中の文字は除く）
const tabNumbers = (page, name) => { const tab = tabNamed(page, name); return [...textWithout(tab, nameElOf(tab, name)).matchAll(/\d+/g)].map((m) => Number(m[0])); };
// 読み上げられる名前（aria-label があればそれ、無ければ中の文字。ボタンの中の span の文字は、境目に空白を入れずにつながって読まれる）
const spokenName = (el) => el.getAttribute('aria-label') ?? textOf(el);
async function openTab(page, name) {
  tabNamed(page, name).click();
  await waitFor(() => isTabSelected(page, name), '「' + name + '」のタブの表示');
}
// 一覧を開いて、name のタブを選ぶ
async function openListAt(w, name, search = '') {
  const page = await openList(w, search);
  await openTab(page, name);
  return page;
}
// history.replaceState に渡された URL の、パスとタブ・絞り込み
function urlState(u) {
  assert.equal(typeof u, 'string', 'URL を書いていない');
  const q = u.indexOf('?'), params = new URLSearchParams(q < 0 ? '' : u.slice(q));
  return { path: q < 0 ? u : u.slice(0, q), tab: params.get('tab'), filter: params.get('filter') };
}

// ----- 「全体」の表 -----
const SUM_COLS = ['実行中', '失敗', '中断', '待機中', '完了'];
// [名前, { 実行中, 失敗, 中断, 待機中, 完了 }] をカードの順に返す。0件は、数字でなければ 0 と読む（「–」でも空でも）
function sumRows(page) {
  return shown(page.app, '.sum button').map((b) => {
    const cells = b.querySelectorAll('.sv').map((x) => x.children.map(textOf));
    assert.deepEqual(cells.map(([k]) => k), SUM_COLS, 'カードの件数の並び');
    return [textOf(b.querySelector('.sumn')), Object.fromEntries(cells.map(([k, v]) => [k, /^\d+$/.test(v) ? Number(v) : 0]))];
  });
}
const sumButton = (page, name) => { const hits = shown(page.app, '.sum button').filter((b) => nameIs(b, name)); assert.equal(hits.length, 1, '「' + name + '」のカードが 1つでない（' + hits.length + '）'); return hits[0]; };

// ----- タブの中の絞り込み（文言は「失敗 4」のように、状態の名前と件数）。出ていなければ null -----
const FILTERS = ['すべて', '待機中', '実行中', '失敗', '中断', '完了'];
const filterButton = (page, label) => shown(page.app, '.filters button').find((b) => new RegExp('^' + label + '\\D*\\d+$').test(textOf(b))) ?? null;
const filterCount = (page, label) => { const b = filterButton(page, label); return b ? Number(textOf(b).match(/(\d+)$/)[1]) : null; };
const filterCounts = (page) => Object.fromEntries(FILTERS.map((l) => [l, filterCount(page, l)]));
const pressedFilters = (page) => FILTERS.filter((l) => filterButton(page, l)?.getAttribute('aria-pressed') === 'true');

// ヘッダーの子の並び（ロゴは 'logo'、ほかは id）
const headerOrder = (page) => page.document.querySelector('header').children.map((c) => c.localName === 'h1' ? 'logo' : c.id);

// ---------- 標準の一覧 ----------
// ワークスペース（alpha + beta）のマネージャーと、どのワークスペースにも入らない gamma のマネージャー、バラのタスク。
// タスクは 11件。alpha + beta: 待機中 1・実行中 1・失敗 1・完了 2（うち 1件は completed のゴールの中）。gamma: 失敗 1（pr_failed）。バラ: 待機中 1・失敗 1（エントリの無い failed の run）・中断 1・完了 2
const OBJ = { ga: 'ログイン画面を作り直す', gb: 'API を分ける', gbDone: '終わった目的', gg: '検索を速くする' };
const PR_URL = 'https://github.com/example/alpha/pull/12';
const DONE_START = day(10, '05:02:00'), DONE_END = day(10, '05:20:00'); // 所要 18分
const WS = 'alpha + beta';
async function standardWorld(t) {
  const w = createWorld(t);
  const alpha = w.repo('alpha'), beta = w.repo('beta'), gamma = w.repo('gamma');
  w.workspace(WS_ID, { id: WS_ID, name: WS, repositoryDirectories: [alpha, beta] });
  const GA = uuid('1'), GB = uuid('2'), GB_DONE = uuid('3'), GG = uuid('4');
  w.goal(alpha, GA, { objective: OBJ.ga, createdAt: day(5), pullRequest: { number: 12, url: PR_URL } });
  w.pendingTask(alpha, { name: 'a-waiting', summary: 'A 待機', goal_id: GA, created_at: day(11) });
  w.startedTask(alpha, { name: 'a-running', summary: 'A 実行', goal_id: GA, status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-050000-a-running', status: 'running', currentStep: 'implement', startTime: day(10, '05:00:00') }] });
  const aDone = w.startedTask(alpha, { name: 'a-done', summary: 'A 完了', goal_id: GA, runs: [{ slug: '20261210-050200-a-done', startTime: DONE_START, updatedAt: DONE_END }] }).runDirs[0];
  w.goal(beta, GB, { objective: OBJ.gb, status: 'awaiting_merge', executionStatus: 'paused', createdAt: day(4) });
  w.startedTask(beta, { name: 'b-failed', summary: 'B 失敗', goal_id: GB, status: 'failed', runs: [{ slug: '20261209-000000-b-failed', status: 'failed', startTime: day(9) }] });
  w.goal(beta, GB_DONE, { objective: OBJ.gbDone, status: 'completed', createdAt: day(1) });
  w.startedTask(beta, { name: 'b-done', summary: 'B 済', goal_id: GB_DONE, runs: [{ slug: '20261202-000000-b-done', startTime: day(2) }] });
  w.goal(gamma, GG, { objective: OBJ.gg, createdAt: day(3) });
  w.startedTask(gamma, { name: 'g-pr', summary: 'G pr', goal_id: GG, status: 'pr_failed', runs: [{ slug: '20261208-000000-g-pr', startTime: day(8) }] });
  w.pendingTask(alpha, { name: 'l-waiting', summary: 'バラ 待機', created_at: day(11) });
  const looseDone = w.startedTask(alpha, { name: 'l-done', summary: 'バラ 完了', runs: [{ slug: '20261210-050200-l-done', startTime: DONE_START, updatedAt: DONE_END }] }).runDirs[0];
  w.startedTask(alpha, { name: 'l-interrupted', summary: 'バラ 中断', status: 'running', owner_pid: await deadPid(), runs: [{ slug: '20261207-000000-l-interrupted', status: 'running', startTime: day(7) }] });
  // tasks.yaml にはあるが、run が見つからないタスク
  w.task(alpha, { name: 'l-no-run', status: 'completed', summary: 'バラ run なし', created_at: day(1), started_at: day(6), completed_at: day(6, '00:10:00'), owner_pid: 'null' });
  // tasks.yaml にエントリが無い run。タイトルは、いまの run の一覧と同じく、slug から日時を外したもの
  const direct = w.run(gamma, '20261209-010000-direct-run', { status: 'failed', startTime: day(9, '01:00:00') });
  await w.start();
  return { w, alpha, beta, gamma, runs: { aDone, looseDone, direct } };
}
const TABS = [ALL, WS, 'gamma', LOOSE];
const LABELS = ['A 待機', 'A 実行', 'A 完了', 'B 失敗', 'B 済', 'G pr', 'バラ 待機', 'バラ 完了', 'バラ 中断', 'バラ run なし', 'direct-run'];
const STANDARD_SUM = [[WS, { '実行中': 1, '失敗': 1, '中断': 0, '待機中': 1, '完了': 2 }], ['gamma', { '実行中': 0, '失敗': 1, '中断': 0, '待機中': 0, '完了': 0 }], [LOOSE, { '実行中': 0, '失敗': 1, '中断': 1, '待機中': 1, '完了': 2 }]];

// ---------- URL ----------

test('/ を ?run= なしで開くと、/api/tasks を取ってタスクの一覧を描く（/api/state は run のプルダウンのために開いたときに 1回だけ取り、2秒ごとには取らない。run の詳細は描かない）', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  assert.ok(page.fetched.some((u) => u.startsWith('/api/tasks')), '/api/tasks を取っていない: ' + page.fetched.join(' '));
  await waitFor(() => isShown(page.document.getElementById('runsel')), 'run のプルダウンの表示');
  const tasksCount = page.fetched.filter((u) => u.startsWith('/api/tasks')).length;
  await tick(page, () => page.fetched.filter((u) => u.startsWith('/api/tasks')).length > tasksCount, '2秒ごとの取得');
  assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/state')), ['/api/state']);
  assert.ok(tabs(page).length > 0);
  assert.equal(page.document.getElementById('tl'), null);
});

test('行のリンク先（/?run=<runDir>）を開くと、今と同じく、その run の詳細を /api/state から描く（一覧は描かず、/api/tasks も取らない）', async (t) => {
  const { w, runs } = await standardWorld(t);
  const list = await openListAt(w, WS);
  const a = rowTitled(list.app, 'A 完了');
  assert.equal(runOfRow(a), runs.aDone);
  const href = (a.localName === 'a' ? a : a.querySelector('a')).getAttribute('href');
  const page = await openPage(w, href.slice(1));
  await waitFor(() => page.document.querySelector('#tl table'), 'run の詳細の描画');
  assert.ok(page.fetched.some((u) => u.startsWith('/api/state?run=' + encodeURIComponent(runs.aDone))), page.fetched.join(' '));
  await tick(page, () => page.fetched.filter((u) => u.startsWith('/api/state')).length >= 2, '2秒ごとの取得');
  assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/tasks')), []);
  assert.deepEqual(rows(page.app), []);
  assert.deepEqual(tabs(page), []);
  assert.ok(has(page.app, 'A 完了'), 'タスク欄にその run のタスク名が出ていない');
});

test('?run= の run が見つからないときは、代わりに出した run を URL にも書く（/ はタスクの一覧なので）', async (t) => {
  const w = createWorld(t);
  const runDir = w.run(w.repo('alpha'), '20261201-000000-a');
  await w.start();
  const page = await openPage(w, '?run=' + encodeURIComponent(path.join(w.root, 'gone')));
  await waitFor(() => page.document.getElementById('upd').innerHTML.includes('指定した run が見つかりません'), '見つからない旨の表示');
  assert.equal(page.urls.at(-1), '?run=' + encodeURIComponent(runDir));
});

test('ヘッダーのロゴのリンクは、title が「タスクの一覧に戻る」で、リンク先は / のまま', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  const logo = page.document.querySelector('header h1 a');
  assert.equal(logo.getAttribute('title'), 'タスクの一覧に戻る');
  assert.equal(logo.getAttribute('href'), '/');
});

// ---------- ヘッダー ----------

test('一覧のヘッダーは、左からロゴ・「直近の run」・run のドロップダウン・「最終更新」の順で、絞り込みのボタンを置かない', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  await waitFor(() => isShown(page.document.getElementById('runsel')), 'run のドロップダウンの表示');
  assert.deepEqual(headerOrder(page), ['logo', 'latest', 'runsel', 'upd']);
  assert.equal(isShown(page.document.getElementById('latest')), true);
  assert.ok(has(page.document.getElementById('upd'), /最終更新/), textOf(page.document.getElementById('upd')));
  // ヘッダーのボタンは「直近の run」だけ（隠した絞り込みも残さない）
  assert.deepEqual(page.document.querySelector('header').querySelectorAll('button').map((b) => b.id), ['latest']);
});

test('run の詳細のヘッダーも、一覧と同じ並びで、絞り込みのボタンを置かない。run のドロップダウンと「直近の run」は出す', async (t) => {
  const { w, runs } = await standardWorld(t);
  const page = await openPage(w, '?run=' + encodeURIComponent(runs.aDone));
  await waitFor(() => page.document.querySelector('#tl table'), 'run の詳細の描画');
  await waitFor(() => isShown(page.document.getElementById('latest')), '「直近の run」の表示');
  assert.deepEqual(headerOrder(page), ['logo', 'latest', 'runsel', 'upd']);
  assert.equal(isShown(page.document.getElementById('runsel')), true);
  assert.deepEqual(page.document.querySelector('header').querySelectorAll('button').map((b) => b.id), ['latest']);
});

// run のプルダウンの選択肢（value と文字）。先頭は「run を選ぶ」
const runOptionsOf = (page) => [...page.document.getElementById('runsel').innerHTML.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((m) => [m[1].replace(/&amp;/g, '&'), m[2]]);

test('一覧の run のドロップダウンは、先頭が「run を選ぶ」で、run の詳細と同じく新しい 20件を並べる。run を選ぶと、その run の詳細のページ（/?run=<runDir>）へ移る', async (t) => {
  const { w, runs } = await standardWorld(t);
  const page = await openList(w);
  await waitFor(() => isShown(page.document.getElementById('runsel')), 'run のドロップダウンの表示');
  const opts = runOptionsOf(page);
  assert.deepEqual(opts[0], ['', 'run を選ぶ']);
  assert.equal(opts.length, 1 + 8, opts.map(([, text]) => text).join(' / '));
  // value は添字（runDir はパスなので、?demo=1 の画面に残さない）
  const hits = opts.filter(([, text]) => text.includes('A 完了'));
  assert.equal(hits.length, 1, opts.map(([, text]) => text).join(' / '));
  page.ctx.selectRun(hits[0][0]);
  assert.equal(page.ctx.location.href, '/?run=' + encodeURIComponent(runs.aDone));
  // 移る前に選択を戻す（戻るボタンでページがそのまま戻ったとき、同じ run を選び直せるように）
  assert.equal(page.document.getElementById('runsel').value, '');
});

test('run のドロップダウンの選択肢は、タイトルを 30字で切って「…」を付け、開始日時を残し、step は出さない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const long = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめも';
  w.startedTask(repo, { name: 'long', summary: long, runs: [{ slug: '20261201-000000-long', startTime: day(1), currentStep: 'supervise' }] });
  w.startedTask(repo, { name: 'short', summary: '短いタイトル', runs: [{ slug: '20261202-000000-short', startTime: day(2), currentStep: 'supervise' }] });
  await w.start();
  const page = await openList(w);
  await waitFor(() => isShown(page.document.getElementById('runsel')), 'run のドロップダウンの表示');
  const texts = runOptionsOf(page).slice(1).map(([, text]) => text).sort();
  assert.deepEqual(texts, ['✅ ' + [...long].slice(0, 30).join('') + '…  (' + localAt(day(1)) + ')', '✅ 短いタイトル  (' + localAt(day(2)) + ')'].sort());
});

test('一覧の run のドロップダウンで「もっと見る」を選ぶと、/api/state?all=1 を 1回取って全件に差し替える（一覧のページのまま）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const all = Array.from({ length: 22 }, (_, i) => w.run(repo, `202612${String(i + 1).padStart(2, '0')}-000000-r${i + 1}`, { startTime: day(i + 1) }));
  await w.start();
  const page = await openList(w);
  await waitFor(() => isShown(page.document.getElementById('runsel')), 'run のドロップダウンの表示');
  assert.deepEqual(runOptionsOf(page).at(-1), ['__more__', '… もっと見る（残り 2件）']);
  page.ctx.selectRun('__more__');
  await waitFor(() => runOptionsOf(page).length === 1 + all.length, '全件の表示');
  assert.deepEqual(runOptionsOf(page).slice(1).map(([, text]) => text.match(/r\d+/)[0]).sort(), all.map((d) => path.basename(d).replace(/^.*-/, '')).sort());
  assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/state')), ['/api/state', '/api/state?all=1']);
  assert.equal(page.ctx.location.href, undefined);
});

test('一覧の run のドロップダウンは、開いたときの取得に失敗しても、2秒ごとの処理で取り直して出す。「もっと見る」の取得に失敗したら、選び直せるように戻す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  Array.from({ length: 22 }, (_, i) => w.run(repo, `202612${String(i + 1).padStart(2, '0')}-000000-r${i + 1}`, { startTime: day(i + 1) }));
  await w.start();
  let isStateDown = true;
  const page = await openPage(w, '', { failFetch: (u) => isStateDown && u.startsWith('/api/state') });
  await waitFor(() => page.app.querySelector('.tab'), '一覧の最初の描画');
  assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/state')), ['/api/state']);
  assert.equal(isShown(page.document.getElementById('runsel')), false);
  isStateDown = false;
  await tick(page, () => isShown(page.document.getElementById('runsel')), '取り直したプルダウンの表示');
  // 「もっと見る」の取得に失敗したら、全件に切り替えず、選択を戻す
  isStateDown = true;
  page.ctx.selectRun('__more__');
  await waitFor(() => page.document.getElementById('runsel').value === '', '選択を戻す');
  assert.equal(runOptionsOf(page).length, 1 + 20 + 1);
  isStateDown = false;
  page.ctx.selectRun('__more__');
  await waitFor(() => runOptionsOf(page).length === 1 + 22, '全件の表示');
});

test('一覧の「直近の run」は、run があるときだけ出す。押すと /api/state を取り直し、そのときの直近の run（最後に更新された run）の詳細のページ（/?run=<runDir>）へ移る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.run(repo, '20261201-000000-old', { startTime: day(1), updatedAt: day(1, '00:10:00') });
  await w.start();
  const page = await openList(w);
  const latest = page.document.getElementById('latest');
  await waitFor(() => isShown(latest), '「直近の run」の表示');
  assert.equal(textOf(latest), '直近の run');
  // ページを開いた後に更新された run を開く（プルダウンを取ったときの run ではなく、押したときに取り直す）
  const newer = w.run(repo, '20261202-000000-new', { startTime: day(2), updatedAt: day(2, '00:10:00') });
  latest.click();
  await waitFor(() => page.ctx.location.href, '詳細のページへの移動');
  assert.equal(page.ctx.location.href, '/?run=' + encodeURIComponent(newer));
  assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/state')), ['/api/state', '/api/state']);
});

test('run の詳細の「直近の run」は、押すと /api/state を取り直し、そのときの直近の run にその場で切り替えて URL にも書く。取れなければ理由を出し、2秒ごとの再描画でも消さず、ほかの run を選ぶと消す。押した後に選んだ run は、遅れて届いた応答で上書きしない。取れなかった理由は、表示中の run の取り直しを待たずに出し、ほかの run を選ぶか押し直したら、応答を待たずに消す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const old = w.run(repo, '20261201-000000-old', { startTime: day(1), updatedAt: day(1, '00:10:00') });
  await w.start();
  const page = await openPage(w, '?run=' + encodeURIComponent(old));
  const latest = page.document.getElementById('latest'), upd = page.document.getElementById('upd');
  await waitFor(() => isShown(latest), '「直近の run」の表示');
  // ページを開いた後に更新された run に切り替える
  const newer = w.run(repo, '20261202-000000-new', { startTime: day(2), updatedAt: day(2, '00:10:00') });
  latest.click();
  await waitFor(() => page.urls.at(-1) === '?run=' + encodeURIComponent(newer), 'URL の書き換え');
  assert.equal(page.ctx.location.href, undefined, 'ページは移らない');
  await waitFor(() => page.fetched.includes('/api/state?run=' + encodeURIComponent(newer)), '切り替えた run の取得');
  // 取れなければ理由を出し、2秒ごとの再描画でも消さない
  page.failFetch = (u) => u === '/api/state';
  latest.click();
  await waitFor(() => has(upd, '直近の run を取得できません'), '取得の失敗の表示');
  page.failFetch = () => false;
  await Promise.all(page.intervals.map((fn) => fn()));
  assert.ok(has(upd, '直近の run を取得できません') && has(upd, '最終更新'), textOf(upd));
  page.ctx.selectRun(old);
  await waitFor(() => !has(upd, '直近の run を取得できません') && has(upd, '最終更新'), 'ほかの run を選んだ後の表示');
  // 押した後、応答が届く前にほかの run を選んだら、遅れて届いた応答では切り替えない
  let release, held;
  const gate = new Promise((r) => { release = r; });
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => { if (u !== '/api/state') return realFetch(u); page.fetched.push(u); return (held = gate.then(() => fetch(w.server.base + u))); };
  latest.click();
  page.ctx.selectRun(old);
  release();
  await held;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(page.urls.at(-1), '?run=' + encodeURIComponent(old));
  // 取れなかった理由は、表示中の run の取り直し（応答が遅いもの）を待たずに出す
  page.ctx.fetch = (u) => u === '/api/state' ? Promise.reject(new Error('取得の失敗（テスト）')) : u.startsWith('/api/state?') ? new Promise(() => {}) : realFetch(u);
  latest.click();
  await waitFor(() => has(upd, '直近の run を取得できません') && has(upd, '最終更新'), '取得の失敗の即時の表示');
  // ほかの run を選んだら、その run の取得（応答が遅いもの）を待たずに理由を消す
  page.ctx.selectRun(old);
  assert.ok(!has(upd, '直近の run を取得できません') && has(upd, '最終更新'), textOf(upd));
  // 押し直したら、前に押した分の理由は応答を待たずに消す
  latest.click();
  await waitFor(() => has(upd, '直近の run を取得できません'), '2回目の取得の失敗の表示');
  page.ctx.fetch = (u) => u.startsWith('/api/state') ? new Promise(() => {}) : realFetch(u);
  latest.click();
  assert.ok(!has(upd, '直近の run を取得できません') && has(upd, '最終更新'), textOf(upd));
  page.ctx.fetch = realFetch;
});

test('<run_dir> を指定して起動したときは、「直近の run」を出さない', async (t) => {
  const w = createWorld(t);
  const run = w.run(w.repo('alpha'), '20261201-000000-old', { startTime: day(1) });
  await w.start([run]);
  const page = await openPage(w);
  await waitFor(() => page.document.querySelector('#tl table'), 'run の詳細の描画');
  assert.equal(isShown(page.document.getElementById('latest')), false);
});

test('一覧の「直近の run」は、run が 1つも無いときは出さない。押したときに /api/state を取れないか、run が無くなっていれば、移らずに理由を出し、2秒ごとの再描画でも消さない', async (t) => {
  const empty = createWorld(t);
  empty.pendingTask(empty.repo('alpha'), { name: 'waiting', summary: '待機', created_at: day(1) });
  await empty.start();
  const emptyPage = await openList(empty);
  // run の一覧を取り終えると、run が無くてもプルダウンの中身（「run を選ぶ」）を書く
  await waitFor(() => emptyPage.document.getElementById('runsel').innerHTML.includes('run を選ぶ'), 'run の一覧の取得');
  assert.equal(isShown(emptyPage.document.getElementById('latest')), false);

  const w = createWorld(t);
  const run = w.run(w.repo('alpha'), '20261201-000000-old', { startTime: day(1) });
  await w.start();
  const page = await openList(w);
  const latest = page.document.getElementById('latest');
  await waitFor(() => isShown(latest), '「直近の run」の表示');
  page.failFetch = (u) => u.startsWith('/api/state');
  latest.click();
  const upd = page.document.getElementById('upd');
  await waitFor(() => has(upd, '直近の run を取得できません'), '取得の失敗の表示');
  assert.equal(page.ctx.location.href, undefined);
  // 一覧の 2秒ごとの処理（/api/tasks は取れる）を終わりまで待っても消さない（押したときに「最終更新」も書くので、文言では終わりを待てない）
  await Promise.all(page.intervals.map((fn) => fn()));
  assert.ok(has(upd, '直近の run を取得できません'), textOf(upd));
  // 一覧の取得に失敗しているあいだも、取得の失敗と一緒に出す
  page.failFetch = () => true;
  await Promise.all(page.intervals.map((fn) => fn()));
  assert.ok(has(upd, '直近の run を取得できません') && has(upd, 'サーバーから取得できません'), textOf(upd));
  // その後に押して失敗しても、一覧の取得の失敗を消さず、取り直していない時刻の「最終更新」も出さない
  latest.click();
  await waitFor(() => page.fetched.filter((u) => u.startsWith('/api/state')).length === 3, '押し直した分の取得');
  await new Promise((r) => setImmediate(r));
  assert.ok(has(upd, '直近の run を取得できません') && has(upd, 'サーバーから取得できません'), textOf(upd));
  assert.ok(!has(upd, '最終更新'), textOf(upd));
  page.failFetch = (u) => u.startsWith('/api/state');
  // 続けて押し、先に押した分の失敗が届いてから後に押した分の成功が届いたら、後に押した分で移る
  let releaseSecond;
  const secondHeld = new Promise((r) => { releaseSecond = r; });
  let stateCalls = 0;
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => {
    if (!u.startsWith('/api/state')) return realFetch(u);
    page.fetched.push(u);
    return ++stateCalls === 1 ? Promise.reject(new Error('取得の失敗（テスト）')) : secondHeld.then(() => fetch(w.server.base + u));
  };
  latest.click();
  latest.click();
  await new Promise((r) => setImmediate(r)); // 先に押した分の失敗を届ける
  releaseSecond();
  await waitFor(() => page.ctx.location.href, '後に押した分での移動');
  assert.equal(page.ctx.location.href, '/?run=' + encodeURIComponent(run));
  page.ctx.fetch = realFetch;
  page.ctx.location.href = undefined;
  // 押した後に run が消されていたら、移らずに見つからないと出す
  page.failFetch = () => false;
  fs.rmSync(run, { recursive: true, force: true });
  latest.click();
  await waitFor(() => has(upd, '直近の run が見つかりません'), 'run が無いことの表示');
  assert.ok(!has(upd, '直近の run を取得できません'), textOf(upd));
  assert.equal(page.ctx.location.href, undefined);
});

// ---------- 左のタブ ----------

test('左のタブは「全体」・マネージャーごと（応答の順）・「バラ」の順に並び、初めは「全体」を選んでいる。マネージャーとバラのタブには実行中と失敗の数を出し、0件の数と「全体」の数は出さない', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  assert.deepEqual(tabNames(page, TABS), TABS);
  assert.deepEqual(selectedTabs(page, TABS), [ALL]);
  assert.deepEqual(tabs(page).map((x) => x.getAttribute('role')), TABS.map(() => 'tab'));
  assert.deepEqual(tabNumbers(page, ALL), []);
  assert.deepEqual(tabNumbers(page, WS), [1, 1]); // 実行中 1・失敗 1
  assert.deepEqual(tabNumbers(page, 'gamma'), [1]); // 失敗 1 だけ（実行中は 0件）
  assert.deepEqual(tabNumbers(page, LOOSE), [1]); // 失敗 1 だけ（中断の数は出さない）
});

test('タブを押すと、そのタブだけを選んで、その中身を出す', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  await openTab(page, 'gamma');
  assert.deepEqual(selectedTabs(page, TABS), ['gamma']);
  assert.deepEqual(shownGoals(page.app, Object.values(OBJ)), [OBJ.gg]);
  assert.deepEqual(shownLabels(page.app, LABELS), ['G pr']);
  await openTab(page, LOOSE);
  assert.deepEqual(selectedTabs(page, TABS), [LOOSE]);
  assert.deepEqual(goalFrames(page.app), []);
  assert.deepEqual(shownLabels(page.app, LABELS), ['バラ 待機', 'direct-run', 'バラ 中断']);
  await openTab(page, ALL);
  assert.deepEqual(selectedTabs(page, TABS), [ALL]);
  assert.equal(sumRows(page).length, 3);
});

test('タブにフォーカスして下の矢印キーを押すと、次のタブを選んでフォーカスも移り、上の矢印キーで戻る（ページはスクロールさせない）', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  const key = (k) => { const e = new FakeEvent('keydown', { key: k }); activeOf(page).dispatchEvent(e); return e.defaultPrevented; };
  tabNamed(page, ALL).focus();
  assert.equal(key('ArrowDown'), true, '矢印キーの既定の動作（スクロール）を止めていない');
  await waitFor(() => isTabSelected(page, WS), '次のタブの表示');
  assert.equal(activeOf(page), tabNamed(page, WS));
  assert.deepEqual(shownGoals(page.app, Object.values(OBJ)), [OBJ.ga, OBJ.gb]);
  key('ArrowDown');
  await waitFor(() => isTabSelected(page, 'gamma'), '2つ先のタブの表示');
  assert.equal(activeOf(page), tabNamed(page, 'gamma'));
  assert.equal(key('ArrowUp'), true);
  await waitFor(() => isTabSelected(page, WS), '前のタブの表示');
  assert.equal(activeOf(page), tabNamed(page, WS));
  assert.deepEqual(selectedTabs(page, TABS), [WS]);
});

test('修飾キー付きの上下の矢印キーでは、タブを移らず、ブラウザの動作（Cmd+↓ でページの末尾へ、など）を止めない', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  tabNamed(page, ALL).focus();
  for (const mod of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) {
    const e = new FakeEvent('keydown', { key: 'ArrowDown', [mod]: true });
    activeOf(page).dispatchEvent(e);
    assert.equal(Boolean(e.defaultPrevented), false, mod + ': ブラウザの動作を止めた');
    assert.deepEqual(selectedTabs(page, TABS), [ALL], mod + ': タブを移った');
  }
});

test('別のタブに移ると先頭から見せる（カード・タブ・矢印キー）。選んでいるタブを押し直したとき・絞り込みを押したときは、スクロール位置を保つ', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  const topAfter = (act) => { page.ctx.scrollY = 321; page.scrolls.length = 0; act(); const last = page.scrolls.at(-1); assert.ok(last, 'scrollTo を呼んでいない'); return last[1]; };
  assert.equal(topAfter(() => sumButton(page, 'gamma').click()), 0, 'カード');
  assert.equal(topAfter(() => tabNamed(page, WS).click()), 0, 'タブ');
  tabNamed(page, WS).focus();
  assert.equal(topAfter(() => activeOf(page).dispatchEvent(new FakeEvent('keydown', { key: 'ArrowDown' }))), 0, '矢印キー');
  assert.deepEqual(selectedTabs(page, TABS), ['gamma']);
  assert.equal(topAfter(() => tabNamed(page, 'gamma').click()), 321, '選んでいるタブの押し直し');
  assert.equal(topAfter(() => page.app.querySelector('button[data-filter="completed"]').click()), 321, '絞り込み');
});

test('?demo=1 では、ヘッダーのロゴで一覧に戻っても ?demo=1 が残る（一覧でも run の詳細でも）。付けていなければ / のまま', async (t) => {
  const { w } = await standardWorld(t);
  const run = runOfRow(rows((await openListAt(w, 'gamma')).app).find((x) => runOfRow(x)));
  const logo = async (search) => (await openPage(w, search)).document.querySelector('header h1 a').getAttribute('href');
  assert.equal(await logo('?demo=1'), '/?demo=1');
  assert.equal(await logo('?run=' + encodeURIComponent(run) + '&demo=1'), '/?demo=1');
  assert.equal(await logo(''), '/');
  assert.equal(await logo('?run=' + encodeURIComponent(run)), '/');
});

// ---------- 左のタブの長い名前 ----------
// 長い名前は、折り返さずに真ん中を「…」で省略して 1行に収め、末尾の 8文字は必ず残す。全文は吹き出しで出し、読み上げる名前も全文にする。件数は省略しない。
// 「全体」の表では省略せずに折り返す。レイアウトは計算しないので、幅（広い幅ではタブの列、720px 以下では 110px）と「…」の前後のすき間は、app.css の指定の文字で見る

// 先頭が同じで末尾だけが違う、リポジトリごとのマネージャー 2つ。api-server には実行中のタスクがあり（タブに件数が出る）、web-client は待機中だけ（件数が出ない）
const LONG_PREFIX = 'sample-shared-prefix-repository-name-for-the-company-';
const LONG_API = LONG_PREFIX + 'api-server', LONG_WEB = LONG_PREFIX + 'web-client';
async function longNameWorld(t) {
  const w = createWorld(t);
  const api = w.repo(LONG_API), web = w.repo(LONG_WEB);
  w.goal(api, uuid('1'), { objective: 'api のゴール' });
  w.startedTask(api, { name: 'api-running', summary: 'API 実行', goal_id: uuid('1'), status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-000000-api-running', status: 'running', currentStep: 'implement', startTime: day(10) }] });
  w.goal(web, uuid('2'), { objective: 'web のゴール' });
  w.pendingTask(web, { name: 'web-waiting', summary: 'Web 待機', goal_id: uuid('2') });
  await w.start();
  return w;
}
// 一覧を開く。省略するかを要素の幅で決める作りでも省略されるよう、描いた要素はすべて、中身が幅からはみ出している寸法にする
async function openOverflowingList(w, search = '') {
  const page = await openPage(w, search);
  page.document.onElement = (el) => Object.assign(el, { scrollWidth: 1000, clientWidth: 100, offsetWidth: 100 });
  await waitFor(() => page.app.querySelector('.tab'), '一覧の最初の描画');
  return page;
}
// 読み上げる名前が name から始まるタブ（全文で読み上げるので、名前で 1つに決まる）
const tabSpoken = (page, name) => { const hits = tabs(page).filter((x) => spokenName(x).startsWith(name)); assert.equal(hits.length, 1, '読み上げる名前が「' + name + '」で始まるタブが 1つでない（' + hits.length + '）: ' + tabs(page).map(spokenName).join(' / ')); return hits[0]; };
// 文字を持つ、一番内側の要素（カーソルを置く所）
const textLeaf = (el) => el.descendants().find((x) => !x.children.length && textOf(x)) ?? el;
// app.css の指定の一覧（{ sel, body, media }。media は囲んでいる @media の条件。コメントは除く）
function cssRules() {
  const css = fs.readFileSync(new URL('../bin/ui/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [], stack = [];
  let buf = '';
  for (const ch of css) {
    if (ch === '{') { stack.push(buf.trim()); buf = ''; }
    else if (ch === '}') { const sel = stack.pop(); if (!sel.startsWith('@')) out.push({ sel, body: buf.trim(), media: stack.filter((s) => s.startsWith('@')).join(' ') }); buf = ''; }
    else buf += ch;
  }
  return out;
}
test('「全体」の表は、画面が狭いときと、左のタブを広げて表の場所が狭いときに、同じ詰めた配置にする', () => {
  const rules = cssRules(), compact = (at) => rules.filter((r) => r.media.startsWith(at) && /^\.(sum|svs)( |$)/.test(r.sel)).map((r) => [r.sel, r.body]);
  assert.equal(compact('@media (max-width:900px)').length, 3);
  assert.deepEqual(compact('@container'), compact('@media (max-width:900px)'));
  assert.ok(rules.some((r) => r.sel === '.all' && /container-type:\s*inline-size/.test(r.body)));
});
// 左のタブ（.tab。.tabs・.tabc は除く）とその中の要素の指定
const isTabSel = (sel) => sel.split(',').some((s) => /\.tab(?![\w-])/.test(s));

test('左のタブの長い名前は、読み上げる名前を全文にし、件数は省略せずに出す', async (t) => {
  const w = await longNameWorld(t);
  const page = await openOverflowingList(w);
  const api = tabSpoken(page, LONG_API), web = tabSpoken(page, LONG_WEB);
  assert.ok(/実行中\D*1(?!\d)/.test(spokenName(api)), '件数が読み上げる名前に無い: ' + spokenName(api));
  assert.equal(spokenName(web), LONG_WEB);
  // 件数は、名前とは別の要素に省略せずに出す
  assert.deepEqual(api.querySelectorAll('.tc').map(textOf), ['1']);
  assert.deepEqual(web.querySelectorAll('.tc'), []);
});

test('左のタブの長い名前は、全文を吹き出しで出す（?demo=1 では置き換えた名前を出す）', async (t) => {
  const w = await longNameWorld(t);
  const page = await openOverflowingList(w);
  const tip = page.document.getElementById('tip');
  let x = 10;
  const over = (el) => el.dispatchEvent(new FakeEvent('mouseover', { clientX: x++, clientY: 10 }));
  for (const name of [LONG_API, LONG_WEB]) {
    over(textLeaf(tabSpoken(page, name)));
    assert.equal(tip.hidden, false, name + ': 吹き出しが出ていない');
    assert.equal(tip.textContent, name);
    over(page.app);
    await waitFor(() => tip.hidden !== false, name + ': 吹き出しの無い所へ出た後に消える');
  }
  const demo = await openOverflowingList(w, '?demo=1');
  const demoTip = demo.document.getElementById('tip');
  over(textLeaf(tabs(demo)[1]));
  assert.equal(demoTip.hidden, false, '?demo=1: 吹き出しが出ていない');
  const text = demoTip.textContent;
  assert.equal(text.includes('sample-shared-prefix') || text.includes('api-server') || text.includes('web-client'), false, '?demo=1 の吹き出しに実名: ' + text);
  assert.ok(spokenName(tabs(demo)[1]).startsWith(text), '?demo=1 の吹き出し「' + text + '」が、読み上げる名前「' + spokenName(tabs(demo)[1]) + '」と違う');
});

test('左のタブの長い名前は、真ん中を「…」で省略しても、末尾の 8文字は省略しない要素に残す（先頭が同じリポジトリを見分けるため）', async (t) => {
  const w = await longNameWorld(t);
  const page = await openOverflowingList(w);
  for (const name of [LONG_API, LONG_WEB]) {
    const tab = tabSpoken(page, name), tail = name.slice(-8);
    // CSS で省略する作りなら、末尾の 8文字を持つ要素がある。文字を「…」に置き換える作りなら、名前の文字が「…」を含み、末尾の 8文字で終わる
    const nameText = textWithout(tab, null).replace(/\s*\d+\s*$/, '');
    const hasTailEl = tab.descendants().some((x) => !x.children.length && textOf(x) === tail);
    const isCutInText = nameText.includes('…') && nameText.endsWith(tail);
    assert.ok(hasTailEl || isCutInText, name + ': 末尾の 8文字「' + tail + '」が残る形で描いていない: ' + spacedText(tab));
  }
});

test('左のタブの名前の指定は、折り返さず 1行に収め、720px 以下では名前の幅を 110px までにする。「全体」の表の名前は省略せずに折り返す', () => {
  const rules = cssRules();
  const tabRules = rules.filter((r) => isTabSel(r.sel));
  const show = (rs) => rs.map((r) => (r.media ? r.media + ' ' : '') + r.sel + ' { ' + r.body + ' }').join(' / ');
  assert.ok(tabRules.length, 'app.css に .tab の指定が無い');
  assert.deepEqual(tabRules.filter((r) => /overflow-wrap\s*:\s*(anywhere|break-word)|word-break\s*:\s*break-(all|word)/.test(r.body)).map((r) => r.sel), [], '左のタブの名前を折り返す指定が残っている: ' + show(tabRules));
  // 折り返さない指定は nowrap か pre（pre は名前の中の空白も残す）。pre-wrap・pre-line は折り返すので当たらない
  assert.ok(tabRules.some((r) => !r.media && /white-space\s*:\s*(?:nowrap|pre)\s*(?:;|$)/.test(r.body)), '左のタブの名前を 1行に収める指定が無い: ' + show(tabRules));
  const narrow = tabRules.filter((r) => /max-width\s*:\s*720px/.test(r.media));
  assert.ok(narrow.some((r) => /(?:^|;)\s*(?:max-)?width\s*:\s*110px/.test(r.body)), '720px 以下で名前の幅を 110px までにする指定が無い: ' + show(narrow));
  // 「全体」の表の名前（.sumn）は、折り返す指定のまま、1行に収めて切る指定を足さない
  const sumRules = rules.filter((r) => /\.sumn\b/.test(r.sel));
  assert.ok(sumRules.some((r) => /overflow-wrap\s*:\s*anywhere/.test(r.body)), '「全体」の表の名前を折り返す指定が無い: ' + show(sumRules));
  for (const r of sumRules) assert.doesNotMatch(r.body, /white-space\s*:\s*nowrap|text-overflow\s*:\s*ellipsis/, r.sel);
});

test('「全体」の表では、長い名前を省略せず、全文を名前のボタンの文字にする', async (t) => {
  const w = await longNameWorld(t);
  const page = await openOverflowingList(w);
  const names = shown(page.app, '.sum .sumn').map(textOf);
  assert.deepEqual(names.filter((n) => n.startsWith(LONG_PREFIX)).sort(), [LONG_API, LONG_WEB]);
  for (const n of names) assert.equal(n.includes('…'), false, n);
});

// 一覧を開く。名前が cutNames にあるタブの中の要素だけ、中身が幅からはみ出している寸法にする（ほかのタブは名前が入る）。
// 寸法は読むたびに cutNames を見るので、テストの途中で cutNames を変えると、次に測ったとき（描き直し・幅の変更）から名前が入るようになる
async function openSizedList(w, cutNames) {
  const page = await openPage(w);
  page.document.onElement = (el) => Object.defineProperties(el, {
    scrollWidth: { configurable: true, get: () => cutNames.has(el.closest('.tab')?.dataset.tip) ? 1000 : 100 },
    clientWidth: { configurable: true, value: 100 }, offsetWidth: { configurable: true, value: 100 },
  });
  await waitFor(() => page.app.querySelector('.tab'), '一覧の最初の描画');
  return page;
}
// Tab キーで el へ移る（吹き出しを出す操作）。上下の矢印キーは、フォーカスのある要素に送る
const tabKeyTo = (page, el) => { page.document.activeElement.dispatchEvent(new FakeEvent('keydown', { key: 'Tab' })); el.focus(); el.dispatchEvent(new FakeEvent('focusin')); el.dispatchEvent(new FakeEvent('keyup', { key: 'Tab' })); };
const arrowKey = (page, k) => page.document.activeElement.dispatchEvent(new FakeEvent('keydown', { key: k }));
const tipText = (page) => { const tip = page.document.getElementById('tip'); return tip.hidden === false ? tip.textContent : null; };
// 応答が変わるようにタスクを 1つ足し、描き直されるのを待つ
async function redrawLongNames(w, page, name) {
  w.pendingTask(path.join(w.root, 'repos', LONG_WEB), { name, summary: name, goal_id: uuid('2') });
  await redrawn(page, '.tab', 'タスクを足した後の描き直し');
}

test('Tab キーで出した左のタブの吹き出しは、上下の矢印キーで隣のタブへ移ると、移った先の名前に替わる（名前が入るタブでは消える）。描き直しても同じ', async (t) => {
  const w = await longNameWorld(t);
  const page = await openSizedList(w, new Set([LONG_API, LONG_WEB]));
  const names = tabs(page).map((x) => x.dataset.tip);
  // 隣り合う長い名前のタブ 2つ（「全体」の次から）
  assert.deepEqual(names.slice(1, 3).sort(), [LONG_API, LONG_WEB].sort(), 'タブの並びが想定と違う（fixture の誤り）: ' + names.join(' / '));
  tabKeyTo(page, tabs(page)[1]);
  assert.equal(tipText(page), names[1], 'Tab キーで選んだタブの全文が出ていない');
  arrowKey(page, 'ArrowDown');
  assert.equal(page.document.activeElement.dataset.tip, names[2], '矢印キーで隣のタブへ移っていない');
  assert.equal(tipText(page), names[2], '移った先のタブの全文になっていない（前のタブの名前が残っている）');
  await redrawLongNames(w, page, 'redraw-1');
  assert.equal(tipText(page), names[2], '描き直した後に、フォーカスのあるタブの全文になっていない');
  arrowKey(page, 'ArrowUp'); arrowKey(page, 'ArrowUp');
  assert.equal(page.document.activeElement.dataset.tip, '全体', '「全体」へ移っていない');
  assert.equal(tipText(page), null, '名前が入る「全体」へ移っても、吹き出しが残っている');
  await redrawLongNames(w, page, 'redraw-2');
  assert.equal(tipText(page), null, '描き直した後に、名前が入るタブの吹き出しが出た');
});

test('名前が入る「全体」から矢印キーで長い名前のタブへ移ったときも、全文を吹き出しで出す', async (t) => {
  const page = await openSizedList(await longNameWorld(t), new Set([LONG_API, LONG_WEB]));
  tabKeyTo(page, tabs(page)[0]);
  assert.equal(tipText(page), null, '名前が入る「全体」で吹き出しが出ている');
  arrowKey(page, 'ArrowDown');
  assert.equal(tipText(page), page.document.activeElement.dataset.tip);
  arrowKey(page, 'ArrowUp');
  assert.equal(tipText(page), null, '「全体」へ戻っても吹き出しが残っている');
});

test('Tab キーで出した左のタブの吹き出しは、幅が変わってもそのタブの名前が切れたままなら残り、名前が入るようになったら消える', async (t) => {
  const w = await longNameWorld(t);
  const cut = new Set([LONG_API, LONG_WEB]);
  const page = await openSizedList(w, cut);
  tabKeyTo(page, tabSpoken(page, LONG_API));
  assert.equal(tipText(page), LONG_API);
  page.resize();
  assert.equal(tipText(page), LONG_API, '名前が切れたままなのに、幅の変更で吹き出しが消えた');
  cut.delete(LONG_API);
  page.resize();
  assert.equal(tipText(page), null, '幅の変更で名前が入るようになったのに、吹き出しが残っている');
});

test('Tab キーで出した左のタブの吹き出しは、描き直してもそのタブの名前が切れたままなら残り、名前が入るようになったら消える', async (t) => {
  const w = await longNameWorld(t);
  const cut = new Set([LONG_API, LONG_WEB]);
  const page = await openSizedList(w, cut);
  tabKeyTo(page, tabSpoken(page, LONG_API));
  await redrawLongNames(w, page, 'redraw-1');
  assert.equal(tipText(page), LONG_API, '名前が切れたままなのに、描き直しで吹き出しが消えた');
  cut.delete(LONG_API);
  await redrawLongNames(w, page, 'redraw-2');
  assert.equal(tipText(page), null, '描き直しで名前が入るようになったのに、吹き出しが残っている');
});

// ----- 720px 以下で、末尾の 8文字と「…」が 110px に入らない名前（Issue #82 の「名前の幅の上限」の例外） -----
// 文字は 14px なので、末尾の 8文字が全角だと約 112px になり、それだけで 110px を超える（前半が幅 0 まで縮み、「…」が見えなくなる）。
// そのときだけ、名前（.tn）に data-wide を付け、720px 以下の CSS で 110px の上限を外す（入るときは 110px のまま）。
// レイアウトは計算しないので、.tn・.th・.tt の幅は、文字の幅（全角 14px・半角 7px。「…」は全角）と app.css の指定（.tt は縮めない。.th は残りの幅まで縮む。
// .tn は layout.cap まで。data-wide があれば上限なし）をまねて与える。layout.cap は、テストの途中で変えると次に測ったとき（描き直し・幅の変更）から効く
const NAME_WIDE_TAIL = LONG_PREFIX + '日本語の名前一覧'; // 末尾の 8文字が全角: 112px（「…」を足すと 126px）
const NAME_MIXED_TAIL = LONG_PREFIX + 'abcd名前一覧'; // 末尾に全角を含むが、「…」を足しても 98px で 110px に入る
const NAME_SHORT = 'short-repo'; // 70px で、切らずに入る
const textWidth = (s) => Array.from(s).reduce((n, c) => n + (c.codePointAt(0) > 0xff ? 14 : 7), 0);
async function narrowNameWorld(t) {
  const w = createWorld(t);
  [NAME_WIDE_TAIL, NAME_MIXED_TAIL, LONG_API, NAME_SHORT].forEach((name, i) => {
    const repo = w.repo(name), goalId = uuid(String(i + 1));
    w.goal(repo, goalId, { objective: name + ' のゴール' });
    w.pendingTask(repo, { name: 'waiting-' + i, summary: '待機 ' + i, goal_id: goalId });
  });
  await w.start();
  return w;
}
async function openNarrowList(w, layout) {
  const page = await openPage(w);
  const tnOf = (el) => el.closest('.tn');
  const isWide = (el) => tnOf(el).hasAttribute('data-wide');
  const ttWidth = (el) => textWidth(tnOf(el).querySelector('.tt').textContent);
  page.document.onElement = (el) => {
    const own = () => textWidth(el.textContent);
    if (el.classList.contains('th')) Object.defineProperties(el, {
      scrollWidth: { configurable: true, get: own },
      clientWidth: { configurable: true, get: () => isWide(el) ? own() : Math.max(0, Math.min(own(), layout.cap - ttWidth(el))) },
    });
    else if (el.classList.contains('tt')) Object.defineProperties(el, { scrollWidth: { configurable: true, get: own }, clientWidth: { configurable: true, get: own } });
    else if (el.classList.contains('tn')) Object.defineProperties(el, { scrollWidth: { configurable: true, get: own }, clientWidth: { configurable: true, get: () => isWide(el) ? own() : Math.min(own(), layout.cap) } });
  };
  await waitFor(() => page.app.querySelector('.tab'), '一覧の最初の描画');
  return page;
}
// タブの名前の描き方。headShown は前半（.th）の見えている幅、headFull は前半の文字の幅（headShown が headFull より狭ければ、「…」が欠けている）
function tabNameLayout(tab) {
  const tn = tab.querySelector('.tn'), th = tn.querySelector('.th'), tt = tn.querySelector('.tt');
  return { head: th.textContent, tail: tt.textContent, headShown: th.clientWidth, headFull: th.scrollWidth, width: tn.clientWidth, isWide: tn.hasAttribute('data-wide'), isCut: th.hasAttribute('data-cut') };
}
// 「…」と末尾の 8文字が見える形で描いている
function assertCutShown(name, got) {
  assert.ok(got.head.endsWith('…'), name + ': 前半が「…」で終わっていない: ' + JSON.stringify(got));
  assert.ok(got.headShown >= got.headFull, name + ': 前半の幅が文字の幅より狭く、「…」が欠けている: ' + JSON.stringify(got));
  assert.equal(got.tail, Array.from(name).slice(-8).join(''), name + ': 末尾の 8文字が残っていない');
  assert.equal(got.isCut, true, name + ': 切ったのに data-cut が無い（吹き出しが出ない）');
}

test('720px 以下で、末尾の 8文字と「…」が 110px に入らない名前（末尾が全角）は、110px を超えて「…」と末尾の 8文字を出す。幅は「…」と末尾の分だけにする', async (t) => {
  const w = await narrowNameWorld(t);
  const page = await openNarrowList(w, { cap: 110 });
  const got = tabNameLayout(tabSpoken(page, NAME_WIDE_TAIL));
  assertCutShown(NAME_WIDE_TAIL, got);
  assert.equal(got.isWide, true, '「…」が 110px に入らないのに、上限を外す data-wide が付いていない: ' + JSON.stringify(got));
  // 上限を外しても、前半は「…」だけにする（前半の文字まで出して広げすぎない）
  assert.equal(got.head, '…', '上限を外したときに、前半の文字まで出している: ' + JSON.stringify(got));
  assert.equal(got.width, textWidth('…' + got.tail));
  // 読み上げる名前は全文のまま
  assert.equal(spokenName(tabSpoken(page, NAME_WIDE_TAIL)), NAME_WIDE_TAIL);
});

test('720px 以下で、「…」と末尾の 8文字が 110px に入る名前（末尾に全角を含むものと英数字のもの）は、110px の上限のまま「…」を出す。入る名前は切らない', async (t) => {
  const w = await narrowNameWorld(t);
  const page = await openNarrowList(w, { cap: 110 });
  for (const name of [NAME_MIXED_TAIL, LONG_API]) {
    const got = tabNameLayout(tabSpoken(page, name));
    assertCutShown(name, got);
    assert.equal(got.isWide, false, name + ': 「…」と末尾が 110px に入るのに、上限を外す data-wide が付いている: ' + JSON.stringify(got));
    assert.ok(got.width <= 110, name + ': 110px を超えている: ' + JSON.stringify(got));
  }
  const short = tabNameLayout(tabSpoken(page, NAME_SHORT));
  assert.equal(short.head + short.tail, NAME_SHORT);
  assert.equal(short.isWide, false, '入る名前に data-wide が付いている');
  assert.equal(short.isCut, false, '入る名前に data-cut が付いている');
});

test('上限を外した左のタブは、幅の変更・描き直しで「…」と末尾が入るようになったら上限を戻し、また入らなくなったら外す（同じタブの要素で測り直す）', async (t) => {
  const w = await narrowNameWorld(t);
  const layout = { cap: 110 };
  const page = await openNarrowList(w, layout);
  const tab = tabSpoken(page, NAME_WIDE_TAIL);
  assert.equal(tabNameLayout(tab).isWide, true, '最初の描画で data-wide が付いていない');
  // 幅の変更: 要素は作り直さないので、前の判定（data-wide）を外してから測り直す必要がある
  layout.cap = 1000;
  page.resize();
  assert.equal(tabSpoken(page, NAME_WIDE_TAIL), tab, '幅の変更でタブの要素が作り直された（fixture の誤り）');
  const fitted = tabNameLayout(tab);
  assert.equal(fitted.isWide, false, '幅の変更で名前が入るようになったのに、data-wide が残っている: ' + JSON.stringify(fitted));
  assert.equal(fitted.isCut, false);
  assert.equal(fitted.head + fitted.tail, NAME_WIDE_TAIL);
  layout.cap = 110;
  page.resize();
  const narrowed = tabNameLayout(tab);
  assertCutShown(NAME_WIDE_TAIL, narrowed);
  assert.equal(narrowed.isWide, true, '幅の変更で「…」が入らなくなったのに、data-wide が付いていない: ' + JSON.stringify(narrowed));
  // 描き直し: 応答が変わるようにタスクを足す
  const addTask = (name) => w.pendingTask(path.join(w.root, 'repos', LONG_API), { name, summary: name, goal_id: uuid('3') });
  layout.cap = 1000;
  addTask('redraw-1');
  await redrawn(page, '.tab', 'タスクを足した後の描き直し');
  assert.equal(tabNameLayout(tabSpoken(page, NAME_WIDE_TAIL)).isWide, false, '描き直しで名前が入るようになったのに、data-wide が付いている');
  layout.cap = 110;
  addTask('redraw-2');
  await redrawn(page, '.tab', 'タスクを足した後の描き直し');
  const redrawnLayout = tabNameLayout(tabSpoken(page, NAME_WIDE_TAIL));
  assertCutShown(NAME_WIDE_TAIL, redrawnLayout);
  assert.equal(redrawnLayout.isWide, true, '描き直しで「…」が入らなくなったのに、data-wide が付いていない');
});

test('左のタブの名前の上限を外す指定（.tn[data-wide] の max-width:none）は、720px 以下の @media の中にだけあり、色・文字の大きさは指定しない', () => {
  const tabRules = cssRules().filter((r) => isTabSel(r.sel));
  const wide = tabRules.filter((r) => /\.tn\[data-wide\]/.test(r.sel));
  const show = (rs) => rs.map((r) => (r.media ? r.media + ' ' : '') + r.sel + ' { ' + r.body + ' }').join(' / ');
  assert.ok(wide.some((r) => /max-width\s*:\s*720px/.test(r.media) && /(?:^|;)\s*max-width\s*:\s*none/.test(r.body)), '720px 以下で上限を外す指定が無い: ' + show(tabRules));
  assert.deepEqual(wide.filter((r) => !/max-width\s*:\s*720px/.test(r.media)).map((r) => r.sel), [], '広い幅にも上限を外す指定がある（広い幅の動きが変わる）: ' + show(wide));
  for (const r of wide) assert.doesNotMatch(r.body, /color|font/, '上限を外す指定で色・文字の大きさを変えている: ' + show([r]));
});

// ---------- URL のタブ ----------

test('タブを選ぶと URL の ?tab= に入り（マネージャーは repo:<リポジトリの絶対パス> か workspace:<id>、バラは loose、全体は / ）、その URL で開き直すと同じタブを開く', async (t) => {
  const { w, gamma } = await standardWorld(t);
  const page = await openList(w);
  for (const [name, tab] of [['gamma', 'repo:' + gamma], [WS, 'workspace:' + WS_ID], [LOOSE, 'loose']]) {
    await openTab(page, name);
    const written = page.urls.at(-1);
    assert.deepEqual(urlState(written), { path: '/', tab, filter: null }, name);
    const reopened = await openList(w, written.slice(1));
    assert.deepEqual(selectedTabs(reopened, TABS), [name]);
  }
  await openTab(page, ALL);
  assert.equal(page.urls.at(-1), '/');
  // gamma の URL で開き直すと、ゴールの小見出しまで出る
  const gammaPage = await openList(w, '?tab=' + encodeURIComponent('repo:' + gamma));
  assert.deepEqual(shownGoals(gammaPage.app, Object.values(OBJ)), [OBJ.gg]);
  assert.deepEqual(shownLabels(gammaPage.app, LABELS), ['G pr']);
});

test('名前が loose のリポジトリのマネージャーは、URL でも「バラ」のタブと取り違えない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('loose');
  w.goal(repo, uuid('1'), { objective: 'loose のゴール' });
  w.pendingTask(repo, { name: 'g-waiting', summary: 'ゴールの待機', goal_id: uuid('1') });
  w.pendingTask(repo, { name: 'l-waiting', summary: 'バラの待機' });
  await w.start();
  const NAMES = [ALL, 'loose', LOOSE], KNOWN = ['ゴールの待機', 'バラの待機'];
  const page = await openList(w, '?tab=loose');
  assert.deepEqual(tabNames(page, NAMES), NAMES);
  assert.deepEqual(selectedTabs(page, NAMES), [LOOSE]);
  assert.deepEqual(shownLabels(page.app, KNOWN), ['バラの待機']);
  // マネージャーのほうを選ぶと、別の値が URL に入り、その URL ではマネージャーのタブが開く
  await openTab(page, 'loose');
  const written = page.urls.at(-1);
  assert.equal(urlState(written).tab, 'repo:' + repo);
  const reopened = await openList(w, written.slice(1));
  assert.deepEqual(selectedTabs(reopened, NAMES), ['loose']);
  assert.deepEqual(shownLabels(reopened.app, KNOWN), ['ゴールの待機']);
});

test('URL のマネージャーが見つからないときと、URL に絞り込みだけがあってタブが無いときは、「全体」を開いて絞り込みを無視し、URL を / に書き直す', async (t) => {
  const w = createWorld(t);
  const gamma = w.repo('gamma');
  w.goal(gamma, uuid('1'), { objective: 'gamma のゴール' });
  w.startedTask(gamma, { name: 'g-failed', summary: 'ゴールの失敗', goal_id: uuid('1'), status: 'failed', runs: [{ slug: '20261209-000000-g-failed', status: 'failed', startTime: day(9) }] });
  w.pendingTask(gamma, { name: 'g-waiting', summary: 'ゴールの待機', goal_id: uuid('1') });
  await w.start();
  const NAMES = [ALL, 'gamma'];
  for (const search of ['?tab=' + encodeURIComponent('repo:/no/such'), '?filter=failed']) {
    const page = await openList(w, search);
    assert.deepEqual(selectedTabs(page, NAMES), [ALL], search);
    assert.deepEqual(shown(page.app, '.filters'), [], search);
    assert.deepEqual(sumRows(page).map(([name]) => name), ['gamma'], search);
    assert.deepEqual(urlState(page.urls.at(-1)), { path: '/', tab: null, filter: null }, search);
    // 無視した絞り込みは、マネージャーのタブへ移っても効かない
    await openTab(page, 'gamma');
    assert.deepEqual(pressedFilters(page), ['すべて'], search);
    assert.deepEqual(shownLabels(page.app, ['ゴールの失敗', 'ゴールの待機']), ['ゴールの待機', 'ゴールの失敗'], search);
  }
});

// ---------- 全体 ----------

test('「全体」の上は、マネージャーとバラを 1つずつカードにし、「実行中」「失敗」「中断」「待機中」「完了」に件数を出す。カードを押すと、そのタブを開いて URL にも書く', async (t) => {
  const { w, gamma } = await standardWorld(t);
  const page = await openList(w);
  assert.deepEqual(sumRows(page), STANDARD_SUM);
  sumButton(page, 'gamma').click();
  await waitFor(() => isTabSelected(page, 'gamma'), '「gamma」のタブの表示');
  assert.deepEqual(selectedTabs(page, TABS), ['gamma']);
  assert.deepEqual(shownGoals(page.app, Object.values(OBJ)), [OBJ.gg]);
  assert.equal(urlState(page.urls.at(-1)).tab, 'repo:' + gamma);
  await openTab(page, ALL);
  sumButton(page, LOOSE).click();
  await waitFor(() => isTabSelected(page, LOOSE), '「バラ」のタブの表示');
  assert.deepEqual(shownLabels(page.app, LABELS), ['バラ 待機', 'direct-run', 'バラ 中断']);
});

test('「全体」の下は、見出し「いま実行中」と、全部のマネージャーとバラの実行中のタスクの行（補足の先頭にリポジトリ名）。絞り込みのボタンは置かない', async (t) => {
  const w = createWorld(t);
  const m1 = w.repo('m1'), m2 = w.repo('m2'), other = w.repo('other');
  const running = (repo, name, summary, goal_id, d) => w.startedTask(repo, { name, summary, goal_id, status: 'running', owner_pid: process.pid, runs: [{ slug: `202612${String(d).padStart(2, '0')}-000000-${name}`, status: 'running', currentStep: 'implement', startTime: day(d) }] }).runDirs[0];
  w.goal(m1, uuid('1'), { objective: 'm1 のゴール' });
  const r1 = running(m1, 'm1-run', 'm1 の実行', uuid('1'), 10);
  w.pendingTask(m1, { name: 'm1-wait', summary: 'm1 の待機', goal_id: uuid('1') });
  w.goal(m2, uuid('2'), { objective: 'm2 のゴール' });
  running(m2, 'm2-run', 'm2 の実行', uuid('2'), 11);
  running(other, 'loose-run', 'バラの実行', undefined, 12);
  w.startedTask(other, { name: 'loose-done', summary: 'バラの完了', runs: [{ slug: '20261201-000000-loose-done' }] });
  await w.start();
  const KNOWN = ['m1 の実行', 'm1 の待機', 'm2 の実行', 'バラの実行', 'バラの完了'];
  const page = await openList(w);
  assert.ok(byText(page.app, 'いま実行中'), '見出し「いま実行中」が出ていない');
  // 開始の新しい順（12日 → 11日 → 10日）。マネージャーとバラの実行中をまとめて並べ直している
  assert.deepEqual(shownLabels(page.app, KNOWN), ['バラの実行', 'm2 の実行', 'm1 の実行']);
  assert.ok(has(rowTitled(page.app, 'm1 の実行'), /m1\s*implement\s*\d+分経過/), textOf(rowTitled(page.app, 'm1 の実行')));
  assert.ok(has(rowTitled(page.app, 'バラの実行'), /other\s*implement/), textOf(rowTitled(page.app, 'バラの実行')));
  assert.equal(runOfRow(rowTitled(page.app, 'm1 の実行')), r1);
  // 見出しと行は、カードより下にある
  const order = page.app.descendants();
  assert.ok(order.indexOf(shown(page.app, '.sum')[0]) < order.indexOf(byText(page.app, 'いま実行中')), '「いま実行中」がカードより上にある');
  assert.deepEqual(shown(page.app, '.filters'), []);
});

test('「全体」で実行中と失敗の件数が 0件なら、それぞれの見出しを出さない', async (t) => {
  const w = createWorld(t);
  const m1 = w.repo('m1');
  w.goal(m1, uuid('1'), { objective: 'm1 のゴール' });
  w.pendingTask(m1, { name: 'm1-wait', summary: 'm1 の待機', goal_id: uuid('1') });
  w.startedTask(m1, { name: 'loose-done', summary: 'バラの完了', runs: [
    { slug: '20261201-000000-loose-failed', status: 'failed' },
    { slug: '20261202-000000-loose-done', startTime: day(2) },
  ] });
  await w.start();
  const page = await openList(w);
  assert.deepEqual(sumRows(page).map(([name]) => name), ['m1', LOOSE]);
  assert.equal(byText(page.app, 'いま実行中'), null);
  assert.ok(!shown(page.app, 'h2').some((h) => textOf(h) === '失敗'));
  assert.deepEqual(rows(page.app), []);
});

// ---------- タスクの行 ----------

test('行は、待機中・実行中・完了の状態とタイトルを出し、失敗行の状態は「失敗」にそろえ、中断だけは「中断」と出す', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openListAt(w, WS);
  const badge = (label) => textOf(rowTitled(page.app, label).querySelector('.badge'));
  assert.deepEqual(Object.fromEntries(['A 待機', 'A 実行', 'A 完了', 'B 失敗'].map((l) => [l, badge(l)])), { 'A 待機': '待機中', 'A 実行': '実行中', 'A 完了': '完了', 'B 失敗': '失敗' });
  await openTab(page, 'gamma');
  assert.equal(badge('G pr'), '失敗');
  await openTab(page, LOOSE);
  assert.equal(badge('バラ 中断'), '中断');
  assert.ok(rowTitled(page.app, 'バラ 中断').querySelector('.badge').classList.contains('b-interrupted'));
  // tasks.yaml にエントリが無い run のタイトルは、slug から日時を外したもの
  assert.equal(badge('direct-run'), '失敗');
});

function assertFailureReason(row, expected, status = '失敗') {
  assert.ok(row, '対象の失敗行がない');
  const badge = row.querySelector('.badge');
  assert.equal(textOf(badge), status);
  assert.ok(badge.classList.contains(status === '中断' ? 'b-interrupted' : 'b-failed'));
  const title = row.querySelector('.tt');
  const sub = row.querySelector('.ts');
  assert.equal(sub.parentElement, row, '補足は独立した列に置く');
  const compact = (s) => s.replace(/\s+/g, '');
  if (!expected) {
    assert.equal(compact(row.textContent), compact(badge.textContent + title.textContent + sub.textContent));
    return;
  }
  const contents = row.descendants();
  const reason = contents.find((el) => compact(el.textContent) === compact(expected));
  assert.ok(reason, '失敗理由「' + expected + '」がない: ' + spacedText(row));
  assert.ok(contents.indexOf(title) < contents.indexOf(reason) && contents.indexOf(reason) < contents.indexOf(sub));
  const icon = reason.querySelector('svg');
  assert.ok(icon, '理由行に印がない');
  assert.equal(icon.getAttribute('viewbox'), '0 0 16 16');
  assert.equal(icon.getAttribute('aria-hidden'), 'true');
}

test('失敗の種類は指定順で判定し、一覧に種類・止まった step・次にすることを出す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const rate = 'Rate limit exceeded', credit = 'Credit balance is too low';
  const transition = 'Workflow aborted by step transition', timeout = 'Part timeout after 3000ms';
  const config = 'Configuration error', signal = 'Workflow interrupted by external AbortSignal';
  const cases = [
    ['回数上限', { status: 'exceeded', reason: rate }, 'step 数の上限 → 続けるかを決める'],
    ['PR', { status: 'pr_failed', reason: rate }, 'PR の作成に失敗 → push と PR を確かめる'],
    ['使用量', { status: 'aborted', reason: credit, failure: { error: rate, step: 'plan' } }, '使用量の上限（plan） → 待ってからやり直す'],
    ['切り替え先なし', { reason: 'Step "plan" hit a rate limit and no fallback provider is configured', failure: { step: 'plan' } }, '使用量の上限（plan） → 待ってからやり直す'],
    ['小文字', { reason: 'Copilot rate limit exceeded' }, '使用量の上限 → 待ってからやり直す'],
    ['残高', { reason: transition + ': ' + credit }, 'API の残高不足 → 入金するか、サブスクに切り替える'],
    ['遷移', { reason: 'rule_no_match: ' + transition }, 'ワークフローの判断で中止 → レポートを見る'],
    ['判定', { reason: timeout + ': rule_no_match' }, '判定できなかった → 判定のログを見る'],
    ['時間', { reason: config + ': ' + timeout }, '時間切れ → やり直す'],
    ['設定', { reason: signal + ': ' + config }, '設定のエラー → 設定を直す'],
    ['未導入', { reason: 'is not installed: sample CLI', failure: { step: ['plan'] } }, '設定のエラー → 設定を直す'],
    ['外部通知', { reason: signal }, '外から止めた → 必要ならやり直す'],
    ['停止状態', { status: 'aborted' }, '外から止めた → 必要ならやり直す'],
    ['中断状態', { status: 'running', owner_pid: await deadPid() }, '途中で止まった → やり直す', '中断'],
  ];
  for (const [index, [name, input]] of cases.entries()) {
    const { status = 'failed', owner_pid, ...meta } = input;
    w.startedTask(repo, { name: 'task-' + index, summary: name, status, owner_pid, runs: [
      { slug: '20261201-000000-task-' + index, status: ['aborted', 'running', 'failed'].includes(status) ? status : 'completed',
        currentStep: 'develop', ...meta },
    ] });
  }
  await w.start();
  const page = await openList(w);
  for (const [name, , expected, badge] of cases) assertFailureReason(rowTitled(page.app, name), expected, badge);
});

test('tasks.yaml の failure 直下の error と step が一覧の失敗理由に出る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.taskBlock(repo, [
    '  - failure:', '      step: plan', '      error: "Rate limit exceeded"',
    '    name: direct-failure', '    status: failed',
  ].join('\r\n'));
  w.taskBlock(repo, [
    '  - name: literal-failure', '    status: failed', '    failure:',
    "      step: 'write_tests'", '      error: |-2',
    '        Provider failed.', '        Credit balance is too low',
  ].join('\n'));
  await w.start();
  const page = await openList(w);
  assertFailureReason(rowTitled(page.app, 'direct-failure'), '使用量の上限（plan） → 待ってからやり直す');
  assertFailureReason(rowTitled(page.app, 'literal-failure'), 'API の残高不足（write_tests） → 入金するか、サブスクに切り替える');
});

test('takt が二重引用符で書いた失敗理由の継続行・色コード・改行を一覧で判定する', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  // takt 0.83.0 の yaml 2.9.1 の出力。行末の「\ 」は空白を残し、直後の空行は改行になる。
  const color = '"\\e[31mclaude\\e[0m is not installed: it\'s \\"missing\\""';
  const errors = [
    ['fold', ['"Configuration error: can\'t read', '        \\"/Users/someone/' + 'a'.repeat(54) + '\\',
      '        ' + 'a'.repeat(66) + '/conf\\', '        ig.yaml\\""'].join('\n')],
    ['color', color],
    ['space', '"Rate limit\\ \n\n        exceeded; Configuration error: it\'s \\"missing\\"\\e[0m"'],
  ];
  for (const [name, error] of errors) {
    w.taskBlock(repo, ['  - name: ' + name, '    status: failed', '    failure:', '      error: ' + error].join('\n'));
  }
  const runs = [
    ['quoted', color, '"plan"', 'configuration', 'plan'],
    ['broken-step', color, '"plan', 'configuration', null],
    ['broken-error', color.slice(0, -1), '"plan"', undefined, undefined],
    ['broken-escape', '"Configuration error\\xZZ"', '"plan"', undefined, undefined],
    ['trailing-text', '"Configuration error" extra', '"plan"', undefined, undefined],
  ];
  for (const [name, error, step] of runs) {
    const slug = '20261201-000000-' + name;
    w.run(repo, slug, { status: 'failed' });
    w.taskBlock(repo, ['  - name: ' + name, '    status: failed', '    run_slug: ' + slug,
      '    failure:', '      step: ' + step, '      error: ' + error].join('\n'));
  }
  await w.start();
  const { loose } = await (await fetch(w.server.base + '/api/tasks')).json();
  const page = await openList(w);
  for (const [name] of errors) {
    const tile = loose.find((x) => x.label === name);
    assert.equal(tile.runDir, null);
    assert.equal(tile.failureKind, 'configuration', name);
    assertFailureReason(rowTitled(page.app, name), '設定のエラー → 設定を直す');
  }
  for (const [name, , , kind, step] of runs) {
    const tile = loose.find((x) => x.label === name);
    assert.equal(tile.slug, '20261201-000000-' + name);
    assert.equal(tile.failureKind, kind, name);
    assert.equal(tile.failureStep, step, name);
    assertFailureReason(rowTitled(page.app, name), kind ? (step ? '設定のエラー（plan） → 設定を直す' : '設定のエラー → 設定を直す') : null);
  }
});

test('未知・欠損・不正な失敗理由や YAML の別の値の本文では、左に「失敗」だけを出す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.taskBlock(repo, [
    '  - name: unknown-yaml', '    status: failed', '    summary: |', '      本文に理由があるタスク',
    '      error: Rate limit exceeded', '    failure:', '      error: unknown',
    '      last_message: |', '        error: Rate limit exceeded',
  ].join('\n'));
  w.taskBlock(repo, ['  - name: broken-yaml', '    status: failed', '    failure:', '      error: "Rate limit exceeded'].join('\n'));
  w.taskBlock(repo, ['  - name: array-yaml', '    status: failed', '    failure:', '      error: ["Rate limit exceeded"]'].join('\n'));
  for (const [name, meta] of [
    ['unknown-record', { reason: 'rate limited by an unknown provider' }],
    ['missing-record', {}],
    ['malformed-record', { reason: ['Rate limit exceeded'], failure: { error: ['Credit balance is too low'], step: ['plan'] } }],
  ]) w.run(repo, '20261201-000000-' + name, { status: 'failed', ...meta });
  await w.start();
  const page = await openList(w);
  for (const name of ['本文に理由があるタスク error: Rate limit exceeded', 'broken-yaml', 'array-yaml', 'unknown-record', 'missing-record', 'malformed-record']) {
    assertFailureReason(rowTitled(page.app, name), null);
  }
});

test('失敗の種類・長い step・次の行動は折り返し、色は行の状態に合わせる（失敗は赤、中断は紫。app.css）', () => {
  const rules = cssRules();
  const body = (selector) => rules.find((rule) => rule.sel === selector)?.body ?? '';
  assert.match(body('.trow .failure-reason'), /flex-wrap:\s*wrap/);
  assert.match(body('.trow .failure-reason'), /font-size:\s*12\.5px/);
  assert.match(body('.trow .failure-reason'), /color:\s*var\(--err\)/);
  assert.match(body('.trow .failure-kind'), /overflow-wrap:\s*anywhere/);
  for (const selector of ['.trow .failure-reason.interrupted', '.b-interrupted', '.sv .n-interrupted']) assert.match(body(selector), /color:\s*var\(--intr\)/, selector);
  // 長い案内（残高不足など）が、幅 320px で枠からはみ出さないように
  assert.doesNotMatch(body('.trow .failure-action'), /white-space:\s*nowrap/);
  assert.match(body('.trow .failure-action'), /color:\s*var\(--dim\)/);
});

test('全体・マネージャー・バラで同じ失敗理由を出し、たたみを開いた前の run は自身の理由を出す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const goal = uuid('1');
  w.goal(repo, goal);
  const { runDirs: [oldRun, currentRun] } = w.startedTask(repo, { name: 'retried', goal_id: goal, status: 'failed', runs: [
    { slug: '20261201-000000-retried', status: 'failed', reason: 'Configuration error', failure: { step: 'setup' } },
    { slug: '20261202-000000-retried', status: 'failed', reason: 'Rate limit exceeded', failure: { step: 'plan' } },
  ] });
  const { runDirs: [completedRun] } = w.startedTask(repo, { name: 'done', goal_id: goal, runs: [
    { slug: '20261202-000000-done', reason: 'Rate limit exceeded', failure: { step: 'prior' } },
  ] });
  const looseRun = w.run(repo, '20261203-000000-loose', { status: 'failed', reason: 'Part timeout after 3000ms' });
  await w.start();
  const page = await openList(w);
  const currentReason = '使用量の上限（plan） → 待ってからやり直す';
  const looseReason = '時間切れ → やり直す';
  assertFailureReason(rowOfRun(page.app, currentRun), currentReason);
  assertFailureReason(rowOfRun(page.app, looseRun), looseReason);
  assert.equal(rowOfRun(page.app, oldRun), null);
  await openTab(page, 'alpha');
  assertFailureReason(rowOfRun(page.app, currentRun), currentReason);
  const completed = rowOfRun(page.app, completedRun);
  assert.equal(textOf(completed.querySelector('.badge')), '完了');
  assert.ok(!has(completed, /使用量の上限|待ってからやり直す|prior/));
  press(page.app, 'ほか 1件を表示');
  await waitFor(() => rowOfRun(page.app, oldRun), 'やり直す前の run の表示');
  assertFailureReason(rowOfRun(page.app, oldRun), '設定のエラー（setup） → 設定を直す');
  await openTab(page, LOOSE);
  assertFailureReason(rowOfRun(page.app, looseRun), looseReason);
});

test('行の補足は、待機中が追加した日時、実行中がいまの step と経過時間、終わったものが開始日時と所要時間。バラの行は先頭にリポジトリ名を付け、マネージャーのタブの行には付けない', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openListAt(w, WS);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const doneSub = esc(localAt(DONE_START)) + '\\s*18分';
  assert.ok(has(rowTitled(page.app, 'A 待機'), localAt(day(11)) + ' に追加'), textOf(rowTitled(page.app, 'A 待機')));
  assert.ok(has(rowTitled(page.app, 'A 実行'), /implement\s*\d+分経過/), textOf(rowTitled(page.app, 'A 実行')));
  assert.ok(has(rowTitled(page.app, 'A 完了'), new RegExp(doneSub)), textOf(rowTitled(page.app, 'A 完了')));
  for (const l of ['A 待機', 'A 実行', 'A 完了']) assert.equal(has(rowTitled(page.app, l), 'alpha'), false, l + ' の行にリポジトリ名が出ている');
  await openTab(page, LOOSE);
  assert.ok(has(rowTitled(page.app, 'バラ 待機'), new RegExp('alpha.*' + esc(localAt(day(11))) + ' に追加')), textOf(rowTitled(page.app, 'バラ 待機')));
  press(page.app, 'すべて表示（ほか 2件）');
  await waitFor(() => rowsTitled(page.app, 'バラ 完了').length === 1, 'たたんだ分の表示');
  assert.ok(has(rowTitled(page.app, 'バラ 完了'), new RegExp('alpha.*' + doneSub)), textOf(rowTitled(page.app, 'バラ 完了')));
});

test('run がある行は /?run=<runDir> へのリンクで、待機中の行と run が見つからない行はリンクにしない', async (t) => {
  const { w, runs } = await standardWorld(t);
  const page = await openListAt(w, WS);
  assert.equal(runOfRow(rowTitled(page.app, 'A 完了')), runs.aDone);
  assert.equal(runOfRow(rowTitled(page.app, 'A 待機')), null);
  await openTab(page, LOOSE);
  press(page.app, 'すべて表示（ほか 2件）');
  await waitFor(() => rows(page.app).length === 5, 'たたんだ分の表示');
  assert.equal(runOfRow(rowTitled(page.app, 'バラ 完了')), runs.looseDone);
  assert.equal(runOfRow(rowTitled(page.app, 'direct-run')), runs.direct);
  assert.equal(runOfRow(rowTitled(page.app, 'バラ 待機')), null);
  assert.equal(runOfRow(rowTitled(page.app, 'バラ run なし')), null);
});

test('長いタイトルは、切らずに全文を行の文字として出す（吹き出しには回さない）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const long = 'とても長いタイトル'.repeat(20);
  w.goal(repo, uuid('1'), { objective: '目的' });
  w.pendingTask(repo, { name: 'long-goal', summary: long + ' ゴール', goal_id: uuid('1') });
  w.pendingTask(repo, { name: 'long-loose', summary: long + ' バラ' });
  await w.start();
  const page = await openListAt(w, 'alpha');
  for (const [tab, label] of [['alpha', long + ' ゴール'], [LOOSE, long + ' バラ']]) {
    await openTab(page, tab);
    const row = rowTitled(page.app, label);
    assert.deepEqual([row, ...row.descendants()].filter((x) => x.hasAttribute('data-tip')), [], tab);
  }
});

// ---------- マネージャー ----------

test('マネージャーのタブは、ゴールを小見出しにしてタスクの行を並べる。小見出しは、目的・状態（進行中・マージ待ち）・「完了した数 / タスクの数」・PR の番号のリンクを出し、リポジトリ名はワークスペースのときだけ出す', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openListAt(w, WS);
  // completed のゴールは出さない
  assert.deepEqual(shownGoals(page.app, Object.values(OBJ)), [OBJ.ga, OBJ.gb]);
  const ga = goalFrame(page.app, OBJ.ga);
  assert.ok(has(ga, '進行中'));
  assert.ok(has(ga, 'alpha'));
  assert.ok(has(ga, /(?<![\d/])1\s*\/\s*3(?![\d/])/), textOf(ga));
  const pr = ga.querySelectorAll('a').filter((a) => a.getAttribute('href') === PR_URL);
  assert.equal(pr.length, 1);
  assert.equal(textOf(pr[0]), '#12');
  const gb = goalFrame(page.app, OBJ.gb);
  assert.ok(has(gb, 'マージ待ち'));
  assert.ok(has(gb, 'beta'));
  assert.ok(has(gb, /(?<![\d/])0\s*\/\s*1(?![\d/])/), textOf(gb));
  assert.deepEqual(shownLabels(gb, LABELS), ['B 失敗']);
  // ワークスペースに入っていないリポジトリのマネージャーでは、小見出しにリポジトリ名を出さない
  await openTab(page, 'gamma');
  const gg = goalFrame(page.app, OBJ.gg);
  assert.ok(has(gg, '進行中'));
  assert.equal(has(gg, 'gamma'), false, textOf(gg));
});

test('ゴールの中の行は、実行中 → 待機中 → 終わったものの順に並ぶ', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openListAt(w, WS);
  assert.deepEqual(shownLabels(goalFrame(page.app, OBJ.ga), LABELS), ['A 実行', 'A 待機', 'A 完了']);
});

test('executionStatus が paused のゴールは「一時停止」を出し、active のゴールは「一時停止」も「中止」も出さない', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openListAt(w, WS);
  const flags = (objective) => ['一時停止', '中止'].filter((s) => has(goalFrame(page.app, objective), s));
  assert.deepEqual(flags(OBJ.gb), ['一時停止']);
  assert.deepEqual(flags(OBJ.ga), []);
});

// 中止したゴール（executionStatus が aborted）。takt 0.79.0 の isGoalFinished（dist/infra/goals/activity.js）は、status が completed か executionStatus が aborted のゴールを終わったゴールとする。
// 1つのリポジトリに、マージ待ちで中止・進行中で中止・進行中・マージ待ちで一時停止・完了のゴールを 1つずつ置く
const ABORT_OBJ = { mergeAborted: 'マージ待ちで中止', createdAborted: '進行中で中止', active: '進行中のまま', paused: '一時停止のまま', completed: '完了したゴール' };
function abortedGoals(w, repo) {
  w.goal(repo, uuid('1'), { objective: ABORT_OBJ.mergeAborted, status: 'awaiting_merge', executionStatus: 'aborted' });
  w.goal(repo, uuid('2'), { objective: ABORT_OBJ.createdAborted, executionStatus: 'aborted' });
  w.goal(repo, uuid('3'), { objective: ABORT_OBJ.active });
  w.goal(repo, uuid('4'), { objective: ABORT_OBJ.paused, status: 'awaiting_merge', executionStatus: 'paused' });
  w.goal(repo, uuid('5'), { objective: ABORT_OBJ.completed, status: 'completed' });
}
const abortObjectives = (page) => shownGoals(page.app, Object.values(ABORT_OBJ)).sort();

test('終わったゴールをたたむ行の文言は、完了だけなら「完了したゴール N件」、完了と中止なら「完了・中止したゴール N件」、中止だけなら「中止したゴール N件」。一時停止のゴールはたたまない', async (t) => {
  const w = createWorld(t);
  const both = w.repo('m-both'), done = w.repo('m-done'), aborted = w.repo('m-aborted');
  abortedGoals(w, both);
  w.goal(done, uuid('6'), { objective: '進行中 D' });
  for (const n of ['7', '8']) w.goal(done, uuid(n), { objective: '完了 D' + n, status: 'completed' });
  w.goal(aborted, uuid('9'), { objective: '進行中 A' });
  w.goal(aborted, uuid('a'), { objective: '中止 A', status: 'awaiting_merge', executionStatus: 'aborted' });
  await w.start();
  const page = await openListAt(w, 'm-both');
  const foldTexts = () => buttonsLike(page.app, DONE_GOALS).map(textOf);
  assert.deepEqual(foldTexts(), ['完了・中止したゴール 3件']);
  assert.deepEqual(abortObjectives(page), [ABORT_OBJ.active, ABORT_OBJ.paused].sort());
  press(page.app, '完了・中止したゴール 3件');
  await waitFor(() => goalFrames(page.app).length === 5, '終わったゴールの表示');
  assert.deepEqual(abortObjectives(page), Object.values(ABORT_OBJ).sort());
  await openTab(page, 'm-done');
  assert.deepEqual(foldTexts(), ['完了したゴール 2件']);
  await openTab(page, 'm-aborted');
  assert.deepEqual(foldTexts(), ['中止したゴール 1件']);
});

test('中止したゴールでも、実行中のタスクが残っているあいだはたたまない（takt の中止は実行中のタスクを止めないため）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('m1');
  const G = uuid('1');
  w.goal(repo, G, { objective: ABORT_OBJ.mergeAborted, status: 'awaiting_merge', executionStatus: 'aborted' });
  w.startedTask(repo, { name: 'ab-running', summary: '中止後も実行中', goal_id: G, status: 'running', owner_pid: process.pid, runs: [{ slug: '20261212-000000-ab-running', status: 'running', currentStep: 'implement', startTime: day(12) }] });
  await w.start();
  const page = await openListAt(w, 'm1');
  assert.deepEqual(abortObjectives(page), [ABORT_OBJ.mergeAborted]);
  assert.deepEqual(buttonsLike(page.app, DONE_GOALS), [], '終わったゴールをたたむ行を出さない');
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.mergeAborted)), [['中止', 'badge g-aborted']]);
});

test('中止したゴールの小見出しの印は「中止」（class は g-aborted）だけで、status の印は出さない。一時停止のゴールは status の印と「一時停止」の両方を出す', async (t) => {
  const w = createWorld(t);
  abortedGoals(w, w.repo('m1'));
  await w.start();
  const page = await openListAt(w, 'm1');
  press(page.app, '完了・中止したゴール 3件');
  await waitFor(() => goalFrames(page.app).length === 5, '終わったゴールの表示');
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.mergeAborted)), [['中止', 'badge g-aborted']]);
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.createdAborted)), [['中止', 'badge g-aborted']]);
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.paused)), [['マージ待ち', 'badge g-awaiting_merge'], ['一時停止', 'badge g-paused']]);
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.active)), [['進行中', 'badge g-created']]);
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.completed)), [['完了', 'badge g-completed']]);
});

test('goal.json が無いゴールは goal_id を小見出しにし、pullRequest の URL が http(s) でないゴールは PR をリンクにしない', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  const NO_FILE = uuid('5'), BAD_PR = uuid('6');
  w.pendingTask(alpha, { name: 'orphan', summary: '孤立', goal_id: NO_FILE });
  w.goal(alpha, BAD_PR, { objective: 'URL が変', pullRequest: { number: 7, url: 'javascript:alert(1)' } });
  w.pendingTask(alpha, { name: 'bad-pr', summary: 'PR が変', goal_id: BAD_PR });
  await w.start();
  const page = await openListAt(w, 'alpha');
  assert.deepEqual(shownLabels(goalFrame(page.app, NO_FILE), ['孤立', 'PR が変']), ['孤立']);
  assert.deepEqual(shownLabels(goalFrame(page.app, 'URL が変'), ['孤立', 'PR が変']), ['PR が変']);
  assert.deepEqual(page.app.querySelectorAll('a').map((a) => a.getAttribute('href') ?? '').filter((h) => !/^(\/\?|https?:\/\/)/.test(h)), []);
});

// ---------- たたみ方 ----------

// ゴール 1つに、待機中 1・実行中 1・失敗 2・完了 5。
// 完了は、終わった時刻が新しい順に F1・F5・F3・F2・F6（F1 は開始が一番古い）。失敗は F4（新しい）と F7（終わったタスクの中で一番古い）。
// F5 はやり直したタスクで、前の run（失敗）の開始・終わった時刻は F4 より新しい
const FOLD_OBJ = 'たたむゴール';
const FOLD_LABELS = ['F 待機', 'F 実行', 'F1 完了', 'F2 完了', 'F3 完了', 'F4 失敗', 'F5 完了', 'F6 完了', 'F7 失敗'];
function foldWorld(t) {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const G = uuid('1');
  w.goal(repo, G, { objective: FOLD_OBJ });
  const done = (name, summary, start, end) => w.startedTask(repo, { name, summary, goal_id: G, runs: [{ slug: `${start.slice(0, 10).replace(/-/g, '')}-000000-${name}`, startTime: start, endTime: end, updatedAt: end }] });
  const failed = (name, summary, start, end) => w.startedTask(repo, { name, summary, goal_id: G, status: 'failed', runs: [{ slug: `${start.slice(0, 10).replace(/-/g, '')}-000000-${name}`, status: 'failed', startTime: start, endTime: end, updatedAt: end }] });
  done('f1', 'F1 完了', day(6), day(11, '03:00:00'));
  done('f2', 'F2 完了', day(7), day(8));
  done('f3', 'F3 完了', day(8), day(9));
  failed('f4', 'F4 失敗', day(9), day(10, '08:00:00'));
  const [oldRun, newRun] = w.startedTask(repo, { name: 'f5', summary: 'F5 完了', goal_id: G, runs: [
    { slug: '20261210-090000-f5', status: 'failed', startTime: day(10, '09:00:00'), endTime: day(10, '09:30:00'), updatedAt: day(10, '09:30:00') },
    { slug: '20261210-100000-f5', startTime: day(10, '10:00:00'), endTime: day(10, '10:30:00'), updatedAt: day(10, '10:30:00') },
  ] }).runDirs;
  done('f6', 'F6 完了', day(5), day(7));
  failed('f7', 'F7 失敗', day(1), day(2));
  w.pendingTask(repo, { name: 'f-waiting', summary: 'F 待機', goal_id: G });
  w.startedTask(repo, { name: 'f-running', summary: 'F 実行', goal_id: G, status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-110000-f-running', status: 'running', startTime: day(10, '11:00:00') }] });
  return { w, oldRun, newRun };
}

test('ゴールの中は、実行中・失敗・待機中をすべて出し、完了は終わった時刻が新しい 3件だけ出して、残りと前の run を「ほか N件を表示」にたたむ。古い失敗もたたまない。押すと出る', async (t) => {
  const { w, oldRun, newRun } = foldWorld(t);
  await w.start();
  const page = await openListAt(w, 'alpha');
  const frame = () => goalFrame(page.app, FOLD_OBJ);
  // 失敗と完了は混ぜて、終わった時刻の新しい順。F1 は開始が一番古いが、終わったのが一番新しいので先頭
  assert.deepEqual(shownLabels(frame(), FOLD_LABELS), ['F 実行', 'F 待機', 'F1 完了', 'F5 完了', 'F4 失敗', 'F3 完了', 'F7 失敗']);
  // やり直したタスクの行は新しい run を開く。前の run の行は、開始・終わった時刻が F4 より新しくても最初は出ない
  assert.equal(runOfRow(rowTitled(frame(), 'F5 完了')), newRun);
  assert.equal(rowOfRun(page.app, oldRun), null);
  // 前の run は「完了した数 / タスクの数」に数えない
  assert.ok(has(frame(), /(?<![\d/])5\s*\/\s*9(?![\d/])/), textOf(frame()));
  press(frame(), 'ほか 3件を表示');
  await waitFor(() => rows(frame()).length === 10, 'たたんだ分の表示');
  assert.ok(rowOfRun(frame(), oldRun), '前の run の行が出ていない');
  assert.equal(rowsTitled(frame(), 'F2 完了').length, 1);
  assert.equal(rowsTitled(frame(), 'F6 完了').length, 1);
});

test('終わった時刻の無い失敗（run が見つからない中断など）は、開始した時刻の位置に並ぶ', async (t) => {
  const w = createWorld(t), repo = w.repo('alpha');
  for (const d of [5, 9]) w.startedTask(repo, { name: 'done-' + d, summary: '完了 ' + d, goal_id: uuid('1'), runs: [{ slug: `2026120${d}-000000-done-${d}`, startTime: day(d), updatedAt: day(d, '00:10:00') }] });
  w.task(repo, { name: 'lost', summary: '中断', goal_id: uuid('1'), status: 'running', created_at: day(7), started_at: day(7), completed_at: 'null', owner_pid: 'null' });
  await w.start();
  const page = await openListAt(w, 'alpha');
  assert.deepEqual(shownLabels(page.app, ['完了 5', '完了 9', '中断']), ['完了 9', '中断', '完了 5']);
});

// tasks.yaml にエントリが無い完了の run を 25件（run-1 が一番古い）
const looseRuns = (w, repo) => Array.from({ length: 25 }, (_, i) => w.run(repo, `202612${String(i + 1).padStart(2, '0')}-000000-run-${i + 1}`, { startTime: day(i + 1), updatedAt: day(i + 1, '00:10:00') }));
const RUN_LABELS = Array.from({ length: 25 }, (_, i) => 'run-' + (i + 1));
// バラに、完了 25件・失敗 2件・待機中 1件・実行中 1件。終わったタスクを終わった時刻の新しい順に数えると、run-25〜run-7 の 19件の次に
// new-failed（20位。新しい 20件に入る境目）、old-failed（21位。入らない境目）が来る
const LOOSE_FOLD_LABELS = ['バラの実行', 'new-failed', 'old-failed', 'バラの待機', ...RUN_LABELS];
function looseFold(w, repo) {
  const done = looseRuns(w, repo);
  const oldFailed = w.run(repo, '20261206-060000-old-failed', { status: 'failed', startTime: day(6, '06:00:00'), updatedAt: day(6, '06:10:00') });
  const newFailed = w.run(repo, '20261206-120000-new-failed', { status: 'failed', startTime: day(6, '12:00:00'), updatedAt: day(6, '12:10:00') });
  w.pendingTask(repo, { name: 'l-waiting', summary: 'バラの待機' });
  w.startedTask(repo, { name: 'l-running', summary: 'バラの実行', status: 'running', owner_pid: process.pid, runs: [{ slug: '20261227-000000-l-running', status: 'running', currentStep: 'implement', startTime: day(27) }] });
  return { done, oldFailed, newFailed };
}

test('バラのタブは、実行中・失敗・待機中を出し、完了はすべて「すべて表示（ほか N件）」にたたむ。失敗は、終わったタスクを新しい順に数えて 20件に入るものだけを出す。押すと全部が、実行中 → 待機中 → 終わったもの（失敗と完了を混ぜて新しい順）で出る', async (t) => {
  const w = createWorld(t);
  const { done, oldFailed } = looseFold(w, w.repo('alpha'));
  await w.start();
  const page = await openListAt(w, LOOSE);
  assert.deepEqual(shownLabels(page.app, LOOSE_FOLD_LABELS), ['バラの実行', 'バラの待機', 'new-failed']);
  assert.equal(rowOfRun(page.app, oldFailed), null);
  press(page.app, 'すべて表示（ほか 26件）');
  await waitFor(() => rows(page.app).length === 29, 'たたんだ分の表示');
  assert.deepEqual(shownLabels(page.app, LOOSE_FOLD_LABELS), ['バラの実行', 'バラの待機', ...[...RUN_LABELS].reverse().slice(0, 19), 'new-failed', 'old-failed', ...[...RUN_LABELS].reverse().slice(19)]);
  assert.deepEqual(done.filter((r) => !rowOfRun(page.app, r)), []);
});

// m1: マージ待ちのゴールと completed のゴール。m2: completed のゴールだけ（hasM2Open なら進行中のゴールも）
const DONE_OBJ = { m1Open: 'm1 のマージ待ち', m1Done: 'm1 の終わったゴール', m2Open: 'm2 の進行中', m2Done: 'm2 の終わったゴール' };
function doneGoalWorld(t, { hasM2Open }) {
  const w = createWorld(t);
  const m1 = w.repo('m1'), m2 = w.repo('m2');
  w.goal(m1, uuid('1'), { objective: DONE_OBJ.m1Open, status: 'awaiting_merge', createdAt: day(5) });
  w.goal(m1, uuid('2'), { objective: DONE_OBJ.m1Done, status: 'completed', createdAt: day(5) });
  w.startedTask(m1, { name: 'm1-done', summary: 'm1 の完了', goal_id: uuid('2'), runs: [{ slug: '20261201-000000-m1-done' }] });
  w.goal(m2, uuid('3'), { objective: DONE_OBJ.m2Done, status: 'completed', createdAt: day(1) });
  if (hasM2Open) w.goal(m2, uuid('4'), { objective: DONE_OBJ.m2Open, createdAt: day(1) });
  return { w, m1, m2 };
}
const doneObjectives = (page) => shownGoals(page.app, Object.values(DONE_OBJ));

test('completed のゴールは出さず、「完了したゴール N件」の行を出す。マージ待ちのゴールはたたまない。押すと、そのマネージャーの終わったゴールが、同じ位置に残るその行の下に出て、もう一度押すと閉じる', async (t) => {
  const { w } = doneGoalWorld(t, { hasM2Open: false });
  await w.start();
  const page = await openListAt(w, 'm1');
  assert.deepEqual(doneObjectives(page), [DONE_OBJ.m1Open]);
  press(page.app, '完了したゴール 1件');
  await waitFor(() => goalFrames(page.app).length === 2, '終わったゴールの表示');
  assert.deepEqual(doneObjectives(page), [DONE_OBJ.m1Open, DONE_OBJ.m1Done]);
  assert.equal(rowsTitled(page.app, 'm1 の完了').length, 1);
  // 開くボタンは、終わっていないゴールと終わったゴールの間に残る。並びの下に「閉じる」は出さない
  const doneButton = byText(page.app, '完了したゴール 1件'), order = page.app.descendants();
  assert.equal(doneButton.getAttribute('aria-expanded'), 'true');
  assert.ok(order.indexOf(goalFrame(page.app, DONE_OBJ.m1Open)) < order.indexOf(doneButton) && order.indexOf(doneButton) < order.indexOf(goalFrame(page.app, DONE_OBJ.m1Done)), 'ボタンの位置が違う');
  assert.equal(byText(page.app, '閉じる'), null);
  // ゴールがすべて completed のマネージャーは、「完了したゴール N件」だけになる。m1 で開いても、m2 は開かない
  await openTab(page, 'm2');
  assert.deepEqual(doneObjectives(page), []);
  assert.ok(byText(page.app, '完了したゴール 1件'));
  await openTab(page, 'm1');
  press(page.app, '完了したゴール 1件');
  await waitFor(() => goalFrames(page.app).length === 1, '閉じた後の表示');
  assert.equal(byText(page.app, '完了したゴール 1件').getAttribute('aria-expanded'), 'false');
});

test('「完了」のゴールでも、実行中のタスクがあればたたまず、ほかのゴールと並べて出す。絞り込みで実行中のタスクが隠れるときはたたむ', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('m1');
  w.goal(repo, uuid('1'), { objective: '完了だが動いている', createdAt: day(2), status: 'completed' });
  w.startedTask(repo, { name: 'rerun', goal_id: uuid('1'), status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-000000-rerun', status: 'running', startTime: day(10) }] });
  w.startedTask(repo, { name: 'first', goal_id: uuid('1'), status: 'completed', runs: [{ slug: '20261209-000000-first', status: 'completed', startTime: day(9) }] });
  w.goal(repo, uuid('2'), { objective: '完了して止まっている', createdAt: day(1), status: 'completed' });
  w.startedTask(repo, { name: 'second', goal_id: uuid('2'), status: 'completed', runs: [{ slug: '20261208-000000-second', status: 'completed', startTime: day(8) }] });
  // やり直したタスクの前の run が running のまま残っている。同じ worktree で、run_slug がまだ無い別のタスクが実行中なので、中断とは読まれない。
  // running の run が 2つあると、片方はその別のタスクの run になり、もう片方はこのタスクの前の run になる。前の run の行はたたまれて見えないので、実行中には数えない
  w.goal(repo, uuid('3'), { objective: '前の run だけ running', createdAt: day(0), status: 'completed' });
  const { worktree } = w.startedTask(repo, { name: 'retried', goal_id: uuid('3'), status: 'completed', runs: [
    { slug: '20261205-000000-retried', status: 'running', startTime: day(5) },
    { slug: '20261206-000000-retried', status: 'running', startTime: day(6) },
    { slug: '20261207-000000-retried', status: 'completed', startTime: day(7) },
  ] });
  w.task(repo, { name: 'sharing', status: 'running', worktree_path: worktree, created_at: day(7), started_at: day(7), completed_at: 'null', owner_pid: process.pid });
  await w.start();
  const KNOWN = ['完了だが動いている', '完了して止まっている', '前の run だけ running'];
  const page = await openListAt(w, 'm1');
  assert.deepEqual(shownGoals(page.app, KNOWN), ['完了だが動いている']);
  assert.ok(byText(page.app, '完了したゴール 2件'));
  filterButton(page, '実行中').click();
  await waitFor(() => pressedFilters(page).join() === '実行中', '「実行中」の絞り込み');
  assert.deepEqual(shownGoals(page.app, KNOWN), ['完了だが動いている']);
  // 「完了」の絞り込みでは実行中の行が隠れるので、ほかの「完了」のゴールと同じくたたむ
  filterButton(page, '完了').click();
  await waitFor(() => pressedFilters(page).join() === '完了', '「完了」の絞り込み');
  assert.deepEqual(goalFrames(page.app), []);
  assert.ok(byText(page.app, '完了したゴール 3件'));
});

// ---------- 失敗の件数 ----------

// マネージャー m1: 終わっていないゴール（実行中 2・失敗 1・待機中 1・完了 6。完了のうち 1件はやり直したタスクで、前の run は失敗）と、completed のゴール（失敗 1・完了 1）。
// バラ: looseFold（実行中 1・失敗 2（終わったタスクの新しい順で 20位と 21位。21位は新しい 20件に入らない）・待機中 1・完了 25）
function failedCountWorld(t) {
  const w = createWorld(t);
  const repo = w.repo('m1');
  const OPEN = uuid('1'), DONE = uuid('2');
  w.goal(repo, OPEN, { objective: '終わっていないゴール' });
  for (const n of [1, 2]) w.startedTask(repo, { name: 'o-run' + n, summary: 'O 実行 ' + n, goal_id: OPEN, status: 'running', owner_pid: process.pid, runs: [{ slug: `2026122${n}-000000-o-run${n}`, status: 'running', startTime: day(20 + n) }] });
  w.startedTask(repo, { name: 'o-failed', summary: 'O 失敗', goal_id: OPEN, status: 'failed', runs: [{ slug: '20261215-000000-o-failed', status: 'failed', startTime: day(15), updatedAt: day(15, '00:10:00') }] });
  w.pendingTask(repo, { name: 'o-waiting', summary: 'O 待機', goal_id: OPEN });
  for (const n of [1, 2, 3, 4, 5]) w.startedTask(repo, { name: 'o-done' + n, summary: 'O 完了 ' + n, goal_id: OPEN, runs: [{ slug: `2026120${n}-000000-o-done${n}`, startTime: day(n), updatedAt: day(n, '00:10:00') }] });
  w.startedTask(repo, { name: 'o-retried', summary: 'O やり直し', goal_id: OPEN, runs: [
    { slug: '20261216-000000-o-retried', status: 'failed', startTime: day(16), updatedAt: day(16, '00:10:00') },
    { slug: '20261217-000000-o-retried', startTime: day(17), updatedAt: day(17, '00:10:00') },
  ] });
  w.goal(repo, DONE, { objective: '終わったゴール', status: 'completed' });
  w.startedTask(repo, { name: 'd-failed', summary: 'D 失敗', goal_id: DONE, status: 'failed', runs: [{ slug: '20261203-000000-d-failed', status: 'failed', startTime: day(3) }] });
  w.startedTask(repo, { name: 'd-done', summary: 'D 完了', goal_id: DONE, runs: [{ slug: '20261204-000000-d-done', startTime: day(4) }] });
  looseFold(w, repo);
  return w;
}
const FAILED_COUNT_SUM = [['m1', { '実行中': 2, '失敗': 1, '中断': 0, '待機中': 1, '完了': 7 }], [LOOSE, { '実行中': 1, '失敗': 1, '中断': 0, '待機中': 1, '完了': 25 }]];

test('タブと「全体」の表の「失敗」は、たたんでいない失敗だけを数える（終わったゴールの失敗・バラの古い失敗・やり直したタスクの前の run は数えない）。「実行中」「待機中」「完了」は、たたんだ分も数える。タブの数は、読み上げでも実行中・失敗のどちらの件数か分かる', async (t) => {
  const w = failedCountWorld(t);
  await w.start();
  const page = await openList(w);
  assert.deepEqual(sumRows(page), FAILED_COUNT_SUM);
  assert.deepEqual(tabNumbers(page, 'm1').sort(), [1, 2]);
  assert.deepEqual(tabNumbers(page, LOOSE), [1, 1]);
  const m1 = spokenName(tabNamed(page, 'm1'));
  assert.ok(m1.includes('m1') && /実行中\D*2(?!\d)/.test(m1) && /失敗\D*1(?!\d)/.test(m1), 'm1 のタブの読み上げ: ' + m1);
  // 0件の数と「全体」のタブには、件数の名前も出さない
  const all = spokenName(tabNamed(page, ALL));
  assert.ok(all.includes(ALL) && !/実行中|失敗|\d/.test(all), '「全体」のタブの読み上げ: ' + all);
});

test('「全体」の失敗欄を「いま実行中」の下に置き、表が数えた行だけを並べる', async (t) => {
  const w = failedCountWorld(t);
  await w.start();
  const page = await openList(w);
  const headings = shown(page.app, 'h2');
  assert.deepEqual(headings.slice(-2).map(textOf), ['いま実行中', '失敗'], '中断が 0件のときは、中断の見出しを出さない');
  const order = page.app.descendants();
  const failedRows = rows(page.app).filter((row) => order.indexOf(row) > order.indexOf(headings.at(-1)));
  const expected = ['O 失敗', 'new-failed'];
  assert.deepEqual(failedRows.map((row) => labelOf(row, expected)).sort(), [...expected].sort());
  assert.equal(failedRows.length, sumRows(page).reduce((sum, [, counts]) => sum + counts['失敗'], 0));
});

test('「中断」は「失敗」と分けて、表・絞り込み・「失敗」の下の欄に出す', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  const headings = shown(page.app, 'h2');
  assert.deepEqual(headings.slice(-3).map(textOf), ['いま実行中', '失敗', '中断']);
  const order = page.app.descendants();
  const under = (heading) => rows(page.app).filter((row) => order.indexOf(row) > order.indexOf(heading));
  assert.deepEqual(under(headings.at(-1)).map((row) => labelOf(row, LABELS)), ['バラ 中断']);
  assert.equal(under(headings.at(-2)).length - 1, sumRows(page).reduce((sum, [, counts]) => sum + counts['失敗'], 0));
  await openTab(page, LOOSE);
  filterButton(page, '中断').click();
  await waitFor(() => pressedFilters(page).join() === '中断', '「中断」の絞り込み');
  assert.deepEqual(shownLabels(page.app, LABELS), ['バラ 中断']);
  assert.deepEqual(urlState(page.urls.at(-1)), { path: '/', tab: 'loose', filter: 'interrupted' });
});

test('バラの中断は、失敗と同じく、終わったタスクの新しい 20件に入るものだけを出して数える', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha'), dead = await deadPid();
  const stopped = (name, d) => w.startedTask(repo, { name, summary: name, status: 'running', owner_pid: dead, runs: [{ slug: '20261201-000000-' + name, status: 'running', startTime: day(d), updatedAt: day(d, '00:10:00') }] });
  stopped('古い中断', 1);
  for (let n = 1; n <= 19; n++) w.run(repo, '20261202-0000' + String(n).padStart(2, '0') + '-done', { startTime: day(2), updatedAt: day(2, '00:10:00') });
  stopped('新しい中断', 3);
  await w.start();
  const page = await openList(w);
  assert.deepEqual(sumRows(page), [[LOOSE, { '実行中': 0, '失敗': 0, '中断': 1, '待機中': 0, '完了': 19 }]]);
  assert.deepEqual(shownLabels(page.app, ['古い中断', '新しい中断']), ['新しい中断']);
  await openTab(page, LOOSE);
  assert.deepEqual(shownLabels(page.app, ['古い中断', '新しい中断']), ['新しい中断']);
  assert.equal(filterCount(page, '中断'), 2);
});

test('失敗の件数は、たたみを開いても、絞り込んでも変わらない', async (t) => {
  const w = failedCountWorld(t);
  await w.start();
  const page = await openListAt(w, 'm1');
  const numbers = () => [tabNumbers(page, 'm1').sort(), tabNumbers(page, LOOSE)];
  const expected = [[1, 2], [1, 1]];
  assert.deepEqual(numbers(), expected);
  buttonsLike(page.app, MORE_IN_GOAL)[0].click();
  press(page.app, '完了したゴール 1件');
  await waitFor(() => rowsTitled(page.app, 'D 失敗').length === 1, '終わったゴールの表示');
  assert.deepEqual(numbers(), expected, 'たたみを開いた後');
  filterButton(page, '失敗').click();
  await waitFor(() => pressedFilters(page).join() === '失敗', '「失敗」の絞り込み');
  assert.deepEqual(numbers(), expected, '絞り込んだ後');
  // 選んだ絞り込みはバラのタブでも「失敗」のままなので、「すべて」に戻してから、たたんだ分（完了 25件と古い失敗 1件）を開く
  await openTab(page, LOOSE);
  filterButton(page, 'すべて').click();
  await waitFor(() => pressedFilters(page).join() === 'すべて', '「すべて」の絞り込み');
  press(page.app, 'すべて表示（ほか 26件）');
  await waitFor(() => rowsTitled(page.app, 'old-failed').length === 1, 'バラのたたんだ分の表示');
  assert.deepEqual(numbers(), expected, 'バラのたたみを開いた後');
  await openTab(page, ALL);
  assert.deepEqual(sumRows(page), FAILED_COUNT_SUM);
});

// ---------- 絞り込み ----------

test('絞り込み「すべて」「待機中」「実行中」「失敗」「中断」「完了」は、マネージャーのタブとバラのタブの中身の一番上に出し、件数はそのタブの中の数（たたんだ分も含む）にする。「全体」とヘッダーには置かない', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  assert.deepEqual(shown(page.app, '.filters'), []);
  await openTab(page, WS);
  // 完了の 2件のうち 1件は completed のゴールの中で、最初は出ていない
  assert.deepEqual(filterCounts(page), { 'すべて': 5, '待機中': 1, '実行中': 1, '失敗': 1, '中断': 0, '完了': 2 });
  assert.deepEqual(pressedFilters(page), ['すべて']);
  const box = shown(page.app, '.filters');
  assert.equal(box.length, 1);
  assert.equal(box[0].getAttribute('role'), 'group');
  assert.equal(box[0].getAttribute('aria-label'), '状態で絞り込む');
  const order = page.app.descendants();
  assert.ok(order.indexOf(box[0]) < order.findIndex((x) => x.matches('.goal, .trow')), '絞り込みがゴール・行より下にある');
  await openTab(page, 'gamma');
  assert.deepEqual(filterCounts(page), { 'すべて': 1, '待機中': 0, '実行中': 0, '失敗': 1, '中断': 0, '完了': 0 });
  await openTab(page, LOOSE);
  assert.deepEqual(filterCounts(page), { 'すべて': 5, '待機中': 1, '実行中': 0, '失敗': 1, '中断': 1, '完了': 2 });
  assert.deepEqual(page.document.querySelector('header').querySelectorAll('button').map((b) => b.id), ['latest']);
});

test('絞り込みを選ぶと、開いているタブの中の、その状態の行だけを出して URL の ?filter= にも書き、「すべて」で元に戻る。マネージャーとバラの間でタブを切り替えても、選んだ絞り込みは変わらない。「全体」には効かない', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openListAt(w, WS);
  filterButton(page, '失敗').click();
  await waitFor(() => pressedFilters(page).join() === '失敗', '「失敗」の絞り込み');
  assert.deepEqual(shownLabels(page.app, LABELS), ['B 失敗']);
  // 該当するタスクが無いゴールは出さない
  assert.deepEqual(shownGoals(page.app, Object.values(OBJ)), [OBJ.gb]);
  assert.deepEqual(urlState(page.urls.at(-1)), { path: '/', tab: 'workspace:' + WS_ID, filter: 'failed' });
  await openTab(page, 'gamma');
  assert.deepEqual(pressedFilters(page), ['失敗']);
  assert.deepEqual(shownLabels(page.app, LABELS), ['G pr']);
  await openTab(page, LOOSE);
  assert.deepEqual(pressedFilters(page), ['失敗']);
  assert.deepEqual(shownLabels(page.app, LABELS), ['direct-run']);
  assert.deepEqual(urlState(page.urls.at(-1)), { path: '/', tab: 'loose', filter: 'failed' });
  // 「全体」の表と各欄は、選んだ絞り込みにかかわらず同じ
  await openTab(page, ALL);
  assert.deepEqual(sumRows(page), STANDARD_SUM);
  const [running, ...failed] = shownLabels(page.app, LABELS);
  assert.equal(running, 'A 実行');
  assert.deepEqual(failed.sort(), ['B 失敗', 'G pr', 'direct-run', 'バラ 中断'].sort());
  await openTab(page, WS);
  filterButton(page, 'すべて').click();
  await waitFor(() => pressedFilters(page).join() === 'すべて', '「すべて」の絞り込み');
  assert.deepEqual(shownLabels(page.app, LABELS), ['A 実行', 'A 待機', 'A 完了', 'B 失敗']);
  assert.deepEqual(urlState(page.urls.at(-1)), { path: '/', tab: 'workspace:' + WS_ID, filter: null });
});

test('一覧を ?tab= と ?filter= 付きで開くと、そのタブをその絞り込みで描く', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w, '?tab=loose&filter=failed');
  assert.deepEqual(selectedTabs(page, TABS), [LOOSE]);
  assert.deepEqual(pressedFilters(page), ['失敗']);
  assert.deepEqual(shownLabels(page.app, LABELS), ['direct-run']);
});

test('マネージャーのタブの絞り込みの件数には、やり直したタスクの前の run を入れない（タブと「全体」の表と同じ数え方）。前の run は、今と同じく、たたんだ中から開ける', async (t) => {
  const w = failedCountWorld(t);
  await w.start();
  const page = await openListAt(w, 'm1');
  // O やり直し の前の run（失敗）を数えない。タスクは 12件で、失敗は O 失敗 と D 失敗（終わったゴールの中）の 2件
  assert.deepEqual(filterCounts(page), { 'すべて': 12, '待機中': 1, '実行中': 2, '失敗': 2, '中断': 0, '完了': 7 });
  filterButton(page, '失敗').click();
  await waitFor(() => pressedFilters(page).join() === '失敗', '「失敗」の絞り込み');
  const KNOWN = ['O 失敗', 'O やり直し', 'D 失敗'];
  assert.deepEqual(shownLabels(page.app, KNOWN), ['O 失敗']);
  // 前の run の行は消さず、たたんだ中に残す
  press(page.app, 'すべて表示（ほか 1件）');
  await waitFor(() => rowsTitled(page.app, 'O やり直し').length === 1, 'たたんだ前の run の表示');
  assert.ok(has(rowTitled(page.app, 'O やり直し'), '失敗'), '開いた行が前の run（失敗）でない: ' + textOf(rowTitled(page.app, 'O やり直し')));
  assert.deepEqual(filterCounts(page), { 'すべて': 12, '待機中': 1, '実行中': 2, '失敗': 2, '中断': 0, '完了': 7 }, 'たたみを開いた後');
});

test('バラのタブの絞り込みの件数にも、やり直したタスクの前の run を入れない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.startedTask(repo, { name: 'l-retried', summary: 'バラのやり直し', runs: [
    { slug: '20261201-000000-l-retried', status: 'failed', startTime: day(1), updatedAt: day(1, '00:10:00') },
    { slug: '20261202-000000-l-retried', startTime: day(2), updatedAt: day(2, '00:10:00') },
  ] });
  w.pendingTask(repo, { name: 'l-waiting', summary: 'バラの待機' });
  await w.start();
  const page = await openListAt(w, LOOSE);
  assert.deepEqual(filterCounts(page), { 'すべて': 2, '待機中': 1, '実行中': 0, '失敗': 0, '中断': 0, '完了': 1 });
  // タブの数も、前の run の失敗を数えない（今と同じ）
  assert.deepEqual(tabNumbers(page, LOOSE), []);
  // 前の run は、完了と一緒にたたんだ中にある
  press(page.app, 'すべて表示（ほか 2件）');
  await waitFor(() => rowsTitled(page.app, 'バラのやり直し').length === 2, 'たたんだ分の表示');
});

test('絞り込んだときに 21件以上あるタスクは、新しい 20件を出して、残りを「すべて表示（ほか N件）」にたたむ。押すと出る', async (t) => {
  const w = createWorld(t);
  const { done } = looseFold(w, w.repo('alpha'));
  await w.start();
  const page = await openListAt(w, LOOSE);
  assert.deepEqual(filterCounts(page), { 'すべて': 29, '待機中': 1, '実行中': 1, '失敗': 2, '中断': 0, '完了': 25 });
  filterButton(page, '完了').click();
  await waitFor(() => rows(page.app).length === 20, '「完了」の絞り込み');
  assert.deepEqual(done.filter((r) => !rowOfRun(page.app, r)), done.slice(0, 5), '出ていないのは、古い 5件のはず');
  press(page.app, 'すべて表示（ほか 5件）');
  await waitFor(() => rows(page.app).length === 25, 'たたんだ分の表示');
  // 20件以下の絞り込みは、古い失敗も含めて全部出す
  filterButton(page, '失敗').click();
  await waitFor(() => pressedFilters(page).join() === '失敗', '「失敗」の絞り込み');
  assert.deepEqual(shownLabels(page.app, LOOSE_FOLD_LABELS), ['new-failed', 'old-failed']);
});

// ---------- 左のタブの吹き出しの動き ----------
// 出す中身（切れた名前の全文）と、Tab キー・矢印キー・幅の変更との関係は「左のタブの長い名前」で見る

// 要素の位置を、rectOf が返す [left, top] にする（描き直しで作り直された要素にも効くよう、要素の共通の関数を差し替える）
function placeAt(t, page, rectOf) {
  const proto = Object.getPrototypeOf(page.app), orig = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function () { const at = rectOf(this); return at ? { left: at[0], top: at[1], right: at[0] + 200, bottom: at[1] + 20, width: 200, height: 20 } : orig.call(this); };
  t.after(() => { proto.getBoundingClientRect = orig; });
}
// 長い名前のタブが 2つある一覧。at は名前の位置（途中で変えられる）
async function openTipPage(t) {
  const w = await longNameWorld(t);
  const page = await openSizedList(w, new Set([LONG_API, LONG_WEB]));
  const at = { left: 40, top: 300 };
  placeAt(t, page, (el) => el.matches('.tn') ? [at.left, at.top] : null);
  const tip = page.document.getElementById('tip'), tab = (name = LONG_API) => tabSpoken(page, name);
  const over = (el, x) => el.dispatchEvent(new FakeEvent('mouseover', { clientX: x, clientY: 10 }));
  return { w, page, tip, at, tab, over };
}

test('左のタブの吹き出しは、タブの外へ出ると少し待って消え、ページの外へ出るとすぐ消える。スクロールでタブが動いたら消え、動いていなければ残る', async (t) => {
  const { page, tip, at, tab, over } = await openTipPage(t);
  over(tab(), 10);
  assert.equal(tipText(page), LONG_API);
  over(page.app, 11);
  assert.equal(tip.hidden, false, 'タブから出てすぐに消えた');
  await waitFor(() => tip.hidden, 'タブから出た後に消える');
  over(tab(), 12);
  page.app.dispatchEvent(new FakeEvent('mouseout', { relatedTarget: null }));
  assert.equal(tip.hidden, true, 'ページの外へ出ても残った');
  over(tab(), 13);
  page.scroll();
  assert.equal(tip.hidden, false, 'タブが動いていないのに消えた');
  at.top = 100;
  page.scroll();
  assert.equal(tip.hidden, true, 'タブが動いても元の位置に残った');
});

test('Tab キーで出した左のタブの吹き出しは、スクロール・幅の変更でタブに付いていき、画面の外へ出たら消える', async (t) => {
  const { page, tip, at, tab } = await openTipPage(t);
  // 吹き出しは名前の 3px 上に出る（高さは計算しないので 0）
  tabKeyTo(page, tab());
  assert.deepEqual([tip.style.left, tip.style.top], ['40px', '297px']);
  at.top = 120;
  page.scroll();
  assert.equal(tip.style.top, '117px');
  Object.assign(at, { left: 16, top: 159 });
  page.resize();
  assert.deepEqual([tip.style.left, tip.style.top], ['16px', '156px']);
  at.top = -50;
  page.scroll();
  assert.equal(tip.hidden, true, 'タブが画面の外へ出ても残った');
});

test('左のタブの吹き出しは、名前の少し上に出し、三角で名前の真ん中を指す。右端では左へずらし、上に入らないときは下に出す', async (t) => {
  const { page, tip, at, tab, over } = await openTipPage(t);
  tip.offsetWidth = 300; tip.offsetHeight = 37;
  page.ctx.innerWidth = 1000; page.ctx.innerHeight = 700;
  let x = 10;
  const showAt = (left, top) => { Object.assign(at, { left, top }); page.app.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' })); over(tab(), x++); return [tip.style.left, tip.style.top, tip.style['--tip-x'], tip.hasAttribute('data-below')]; };
  assert.deepEqual(showAt(400, 300), ['400px', (300 - 3 - 37) + 'px', '100px', false]);
  assert.deepEqual(showAt(800, 680), ['692px', (680 - 3 - 37) + 'px', (800 + 100 - 692) + 'px', false]);
  assert.deepEqual(showAt(4, 2), ['8px', (2 + 20 + 3) + 'px', '96px', true]);
  assert.deepEqual(showAt(400, 300).at(-1), false, '上に戻しても data-below が残っている');
  // 上にも下にも入らないときは、画面の中に収める（三角は出さない）
  page.ctx.innerHeight = 140; tip.offsetHeight = 77;
  assert.equal(showAt(400, 80)[1], (140 - 77 - 8) + 'px');
  assert.equal(tip.hasAttribute('data-over'), true);
  page.ctx.innerHeight = 700;
  showAt(400, 300);
  assert.equal(tip.hasAttribute('data-over'), false, '入るようになっても data-over が残っている');
});

test('左のタブの吹き出しは、Esc・Tab で吹き出しの無い所へ移る・Tab でページの外へ抜けると閉じ、カーソルを動かすまで出し直さない', async (t) => {
  const { page, tip, tab, over } = await openTipPage(t);
  let x = 10;
  const closings = {
    'Esc': () => page.app.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' })),
    'Tab で「全体」へ': () => tabKeyTo(page, tabNamed(page, ALL)),
    'Tab でページの外へ': () => { page.document.activeElement.dispatchEvent(new FakeEvent('keydown', { key: 'Tab' })); page.blur(); },
  };
  for (const [how, close] of Object.entries(closings)) {
    over(tab(), ++x);
    assert.equal(tip.hidden, false, how);
    close();
    assert.equal(tip.hidden, true, how + ': 閉じない');
    over(tab(), x);
    assert.equal(tip.hidden, true, how + ': カーソルを動かしていないのに出た');
    over(tab(), ++x);
    assert.equal(tip.hidden, false, how + ': カーソルを動かしても出ない');
  }
  // Tab 以外（ほかのアプリへの切り替えなど）でページの外へ移ったときは残す
  page.blur();
  assert.equal(tip.hidden, false);
});

test('左のタブの吹き出しを出したまま描き直されたら、カーソルの下に同じ名前のタブがあれば出したまま、なければ消す', async (t) => {
  const { w, page, tip, tab, over } = await openTipPage(t);
  let under = LONG_API;
  page.document.elementFromPoint = () => tab(under);
  over(tab(), 10);
  await redrawLongNames(w, page, 'redraw-1');
  assert.equal(tipText(page), LONG_API);
  under = LONG_WEB;
  await redrawLongNames(w, page, 'redraw-2');
  assert.equal(tip.hidden, true);
});

// ---------- ゴールの目的 ----------
// 2行で切る。切れているときだけ、押すと全文の表示窓（判定・レポートと同じ #viewer）を開く。吹き出しは出さない

const LONG_OBJECTIVE = '長いゴールの目的の1行目\n' + Array.from({ length: 30 }, (_, i) => '- 項目' + (i + 1)).join('\n');
// リポジトリ alpha に、長い目的と短い目的のゴールを置いて開く。cut にある目的だけ、2行に入りきらない寸法にする（途中で変えられる）
async function openGoalPage(t) {
  const w = createWorld(t), cut = new Set([LONG_OBJECTIVE]);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: LONG_OBJECTIVE });
  w.goal(repo, uuid('2'), { objective: '短い目的', createdAt: day(1) });
  await w.start();
  const page = await openPage(w, '?tab=' + encodeURIComponent('repo:' + fs.realpathSync(repo)));
  page.document.onElement = (el) => Object.defineProperties(el, {
    scrollHeight: { configurable: true, get: () => el.matches('.got') && cut.has(el.textContent) ? 200 : 44 }, clientHeight: { configurable: true, value: 44 },
  });
  await waitFor(() => page.app.querySelector('.go'), 'ゴールの表示');
  const go = (objective) => goalFrame(page.app, objective).querySelector('.go'), viewer = page.document.getElementById('viewer');
  let n = 0;
  const redraw = async (what) => { w.run(repo, `202612${String(11 + n++).padStart(2, '0')}-000000-added`, { startTime: day(11 + n) }); await redrawn(page, '.go', what); };
  return { page, go, viewer, cut, redraw };
}

test('2行に入りきらないゴールの目的を押すと、改行を残した全文を表示窓で出す。開いているあいだに描き直されても残り、閉じると同じゴールの目的へフォーカスが戻る', async (t) => {
  const { page, go, viewer, redraw } = await openGoalPage(t);
  go(LONG_OBJECTIVE).focus();
  go(LONG_OBJECTIVE).click();
  assert.equal(viewer.open, true, '表示窓が開かない');
  assert.equal(page.document.getElementById('vtitle').textContent, 'ゴールの目的');
  assert.equal(page.document.getElementById('vbody').textContent, LONG_OBJECTIVE);
  assert.equal(page.document.getElementById('vbody').style.overflowWrap, 'anywhere', '空白の無い長い URL が折り返されない');
  assert.equal(page.document.getElementById('vbody').hidden, false);
  assert.equal(page.document.getElementById('vsteps').hidden, true);
  await redraw('開いているあいだの描き直し');
  assert.equal(viewer.open, true);
  viewer.close();
  await waitFor(() => activeOf(page) === go(LONG_OBJECTIVE), '描き直した後の、同じゴールの目的へのフォーカス');
});

test('ゴールの目的は、2行に入りきらないときだけ押せる。幅が変わって入るようになったら押せなくなる。カーソルを置いても、Tab で選んでも、吹き出しは出ない', async (t) => {
  const { page, go, cut } = await openGoalPage(t);
  assert.equal(go(LONG_OBJECTIVE).hasAttribute('disabled'), false);
  assert.equal(go('短い目的').hasAttribute('disabled'), true);
  go(LONG_OBJECTIVE).dispatchEvent(new FakeEvent('mouseover', { clientX: 10, clientY: 10 }));
  assert.equal(tipText(page), null);
  tabKeyTo(page, go(LONG_OBJECTIVE));
  assert.equal(tipText(page), null);
  cut.delete(LONG_OBJECTIVE);
  page.resize();
  assert.equal(go(LONG_OBJECTIVE).hasAttribute('disabled'), true);
});

test('フォーカスしているゴールの目的が、2行に収まって押せなくなったら、フォーカスは同じゴールに移る（幅が変わったとき・描き直したとき）', async (t) => {
  const { page, go, cut, redraw } = await openGoalPage(t);
  const frame = () => goalFrame(page.app, LONG_OBJECTIVE);
  go(LONG_OBJECTIVE).focus();
  assert.ok(activeOf(page) === go(LONG_OBJECTIVE), '目的にフォーカスできていない（fixture の誤り）');
  cut.delete(LONG_OBJECTIVE);
  page.resize();
  assert.ok(activeOf(page) === frame(), '幅が変わったときに、同じゴールに移っていない');
  cut.add(LONG_OBJECTIVE);
  page.resize();
  go(LONG_OBJECTIVE).focus();
  cut.delete(LONG_OBJECTIVE);
  await redraw('2行に収まった後の描き直し');
  assert.equal(go(LONG_OBJECTIVE).hasAttribute('disabled'), true);
  assert.ok(activeOf(page) === frame(), '描き直したときに、同じゴールに移っていない');
});

test('ゴールの目的の表示窓を開いているあいだに、目的が2行に収まって押せなくなったら、閉じた後のフォーカスは同じゴールに移る', async (t) => {
  const { page, go, viewer, cut } = await openGoalPage(t);
  go(LONG_OBJECTIVE).focus();
  go(LONG_OBJECTIVE).click();
  assert.equal(viewer.open, true, '表示窓が開かない');
  cut.delete(LONG_OBJECTIVE);
  page.resize();
  viewer.close();
  await waitFor(() => activeOf(page) === goalFrame(page.app, LONG_OBJECTIVE), '閉じた後の、同じゴールへのフォーカス');
});

test('ゴールの目的は 2行で切る（app.css）', () => {
  const got = cssRules().find((x) => x.sel === '.got');
  assert.match(got?.body ?? '', /-webkit-line-clamp:\s*2\b/);
});

// ---------- 2秒ごとの再描画 ----------

test('タブを選んだ後に応答が変わって描き直されても、同じページで、選んだタブ・タブのフォーカス・スクロール位置が残り、タブの数は新しい応答の数になる', async (t) => {
  const { w, gamma } = await standardWorld(t);
  const page = await openList(w);
  tabNamed(page, 'gamma').focus();
  await openTab(page, 'gamma');
  assert.equal(activeOf(page), tabNamed(page, 'gamma'));
  assert.deepEqual(tabNumbers(page, LOOSE), [1]);
  page.ctx.scrollY = 321;
  page.scrolls.length = 0;
  w.run(gamma, '20261211-010000-new-failed', { status: 'failed', startTime: day(11, '01:00:00') });
  await tick(page, () => tabNumbers(page, LOOSE).join() === '2', '応答が変わった後の描き直し');
  assert.deepEqual(selectedTabs(page, TABS), ['gamma']);
  assert.deepEqual(shownGoals(page.app, Object.values(OBJ)), [OBJ.gg]);
  assert.equal(activeOf(page), tabNamed(page, 'gamma'));
  const last = page.scrolls.at(-1);
  assert.ok(last, '描き直しの後に scrollTo を呼んでいない');
  assert.equal(typeof last[0] === 'object' ? last[0].top : last[1], 321);
});

test('「全体」の表にフォーカスがあるときに応答が変わって描き直されても、フォーカスは同じ行に残る', async (t) => {
  const { w, gamma } = await standardWorld(t);
  const page = await openList(w);
  sumButton(page, 'gamma').focus();
  assert.equal(activeOf(page), sumButton(page, 'gamma'));
  w.run(gamma, '20261211-010000-new-failed', { status: 'failed', startTime: day(11, '01:00:00') });
  await tick(page, () => sumRows(page).find(([name]) => name === LOOSE)[1]['失敗'] === 2, '応答が変わった後の描き直し');
  assert.equal(activeOf(page), sumButton(page, 'gamma'));
  assert.deepEqual(selectedTabs(page, TABS), [ALL]);
});

test('絞り込みを選んだ後に応答が変わって描き直されても、絞り込みは選んだまま（増えた行も絞り込まれ、件数も増える）', async (t) => {
  const { w, gamma } = await standardWorld(t);
  const page = await openListAt(w, LOOSE);
  filterButton(page, '失敗').click();
  await waitFor(() => rows(page.app).length === 1, '「失敗」の絞り込み');
  const newFailed = w.run(gamma, '20261211-010000-new-failed', { status: 'failed', startTime: day(11, '01:00:00') });
  const newDone = w.run(gamma, '20261211-020000-new-done', { startTime: day(11, '02:00:00') });
  await tick(page, () => filterCount(page, '完了') === 3, '応答が変わった後の描き直し');
  assert.equal(filterCount(page, '失敗'), 2);
  assert.deepEqual(pressedFilters(page), ['失敗']);
  assert.ok(rowOfRun(page.app, newFailed), '増えた失敗の行が出ていない');
  assert.equal(rowOfRun(page.app, newDone), null);
  assert.deepEqual(shownLabels(page.app, [...LABELS, 'new-failed']).sort(), ['direct-run', 'new-failed'].sort());
});

// 完了のタスクが 4件のゴール（「ほか 1件を表示」が出る）。tag はタスクと run の名前を分けるための接頭辞
function foldedGoal(w, repo, id, tag, patch) {
  w.goal(repo, id, patch);
  for (let i = 1; i <= 4; i++) w.startedTask(repo, { name: tag + i, goal_id: id, runs: [{ slug: `2026120${i}-000000-${tag}${i}`, startTime: day(i) }] });
}

test('「ほか N件を表示」を開いたゴールは、描き直しでゴールの順番が入れ替わっても開いたままで、別のゴールは開かない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const A = uuid('a'), B = uuid('b');
  foldedGoal(w, repo, A, 'a', { objective: 'ゴール A', createdAt: day(5) });
  foldedGoal(w, repo, B, 'b', { objective: 'ゴール B', createdAt: day(1) });
  await w.start();
  const page = await openListAt(w, 'alpha');
  const order = () => shownGoals(page.app, ['ゴール A', 'ゴール B']);
  assert.deepEqual(order(), ['ゴール A', 'ゴール B']);
  press(goalFrame(page.app, 'ゴール A'), 'ほか 1件を表示');
  await waitFor(() => rows(goalFrame(page.app, 'ゴール A')).length === 4, 'たたんだ分の表示');
  assert.equal(rows(goalFrame(page.app, 'ゴール B')).length, 3);
  w.goal(repo, B, { objective: 'ゴール B', createdAt: day(9) }); // B のほうが新しくなり、A より前に並ぶ
  await tick(page, () => order()[0] === 'ゴール B', 'ゴールの順番が入れ替わった描き直し');
  assert.equal(rows(goalFrame(page.app, 'ゴール A')).length, 4);
  assert.equal(rows(goalFrame(page.app, 'ゴール B')).length, 3);
});

// 同じ goal_id のゴールを持つ 2つのリポジトリを、1つのワークスペース（1つのタブ）に入れる
function sameGoalIdWorld(t) {
  const w = createWorld(t);
  const x = w.repo('xrepo'), y = w.repo('yrepo');
  w.workspace(WS_ID, { id: WS_ID, name: 'x + y', repositoryDirectories: [x, y] });
  const SAME = uuid('5');
  foldedGoal(w, x, SAME, 'x', { objective: 'X の目的' });
  foldedGoal(w, y, SAME, 'y', { objective: 'Y の目的' });
  return { w, x };
}

test('同じ goal_id のゴールが別のリポジトリにあっても、開いたほうだけが開き、描き直しの後もそのまま', async (t) => {
  const { w, x } = sameGoalIdWorld(t);
  await w.start();
  const page = await openListAt(w, 'x + y');
  press(goalFrame(page.app, 'X の目的'), 'ほか 1件を表示');
  await waitFor(() => rows(goalFrame(page.app, 'X の目的')).length === 4, 'たたんだ分の表示');
  assert.equal(rows(goalFrame(page.app, 'Y の目的')).length, 3);
  w.run(x, '20261211-000000-added', { startTime: day(11) });
  await redrawn(page, '.goal', '応答が変わった後の描き直し');
  assert.equal(rows(goalFrame(page.app, 'X の目的')).length, 4);
  assert.equal(rows(goalFrame(page.app, 'Y の目的')).length, 3);
});

test('「完了したゴール N件」を開いたマネージャーは、描き直しでマネージャーの順番が入れ替わっても、ほかのタブへ行って戻っても開いたままで、別のマネージャーは開かない', async (t) => {
  const { w, m2 } = doneGoalWorld(t, { hasM2Open: true });
  await w.start();
  const NAMES = [ALL, 'm1', 'm2'];
  const page = await openListAt(w, 'm1');
  assert.deepEqual(tabNames(page, NAMES), [ALL, 'm1', 'm2']);
  press(page.app, '完了したゴール 1件');
  await waitFor(() => goalFrames(page.app).length === 2, '終わったゴールの表示');
  w.goal(m2, uuid('4'), { objective: DONE_OBJ.m2Open, createdAt: day(9) }); // m2 のゴールのほうが新しくなり、m1 より前に並ぶ
  await tick(page, () => tabNames(page, NAMES).join() === [ALL, 'm2', 'm1'].join(), 'マネージャーの順番が入れ替わった描き直し');
  assert.deepEqual(selectedTabs(page, NAMES), ['m1']);
  assert.deepEqual(doneObjectives(page), [DONE_OBJ.m1Open, DONE_OBJ.m1Done]);
  await openTab(page, 'm2');
  assert.deepEqual(doneObjectives(page), [DONE_OBJ.m2Open]);
  await openTab(page, 'm1');
  assert.deepEqual(doneObjectives(page), [DONE_OBJ.m1Open, DONE_OBJ.m1Done]);
});

test('開いた「完了したゴール」の並びは中だけでスクロールし、描き直しても位置を保つ。別のタブには位置を引き継がない', async (t) => {
  const { w, m2 } = doneGoalWorld(t, { hasM2Open: false });
  await w.start();
  const page = await openListAt(w, 'm1');
  press(page.app, '完了したゴール 1件');
  await waitFor(() => page.app.querySelector('.mdl'), '終わったゴールの並び');
  assert.equal(byText(page.app, '進行中のゴールはありません'), null);
  page.app.querySelector('.mdl').scrollTop = 120;
  w.goal(m2, uuid('4'), { objective: DONE_OBJ.m2Open, createdAt: day(9) });
  await tick(page, () => tabNames(page, [ALL, 'm1', 'm2']).join() === [ALL, 'm2', 'm1'].join(), '描き直し');
  assert.equal(page.app.querySelector('.mdl').scrollTop, 120);
  await openTab(page, 'm2');
  press(page.app, '完了したゴール 1件');
  await waitFor(() => page.app.querySelector('.mdl'), 'm2 の終わったゴールの並び');
  await openTab(page, 'm1');
  assert.equal(page.app.querySelector('.mdl').scrollTop, 0);
});

test('終わったゴールしか無いマネージャーは、帯の上に「進行中のゴールはありません」を出す', async (t) => {
  const { w } = doneGoalWorld(t, { hasM2Open: false });
  await w.start();
  const page = await openListAt(w, 'm2');
  assert.ok(byText(page.app, '進行中のゴールはありません'));
  assert.ok(byText(page.app, '完了したゴール 1件'));
});

test('「すべて表示（ほか N件）」を開いた後に応答が変わって描き直されても、バラのタスクはすべて出たまま', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  looseRuns(w, repo);
  await w.start();
  const page = await openListAt(w, LOOSE);
  press(page.app, 'すべて表示（ほか 25件）');
  await waitFor(() => rows(page.app).length === 25, 'たたんだ分の表示');
  const added = w.run(repo, '20261226-000000-run-26', { startTime: day(26), updatedAt: day(26, '00:10:00') });
  await tick(page, () => rowOfRun(page.app, added), '応答が変わった後の描き直し');
  assert.equal(rows(page.app).length, 26);
});

// ---------- 開いたものを閉じる ----------

test('「すべて表示（ほか N件）」「ほか N件を表示」を開くと「閉じる」が出て、押すとたたんだ状態に戻り、フォーカスは開くボタンに移る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  foldedGoal(w, repo, uuid('1'), 'g', { objective: '目的' });
  looseRuns(w, repo);
  await w.start();
  const page = await openListAt(w, 'alpha');
  const frame = () => goalFrame(page.app, '目的');
  assert.equal(byText(page.app, '閉じる'), null, '開く前から「閉じる」が出ている');
  press(frame(), 'ほか 1件を表示');
  assert.equal(rows(frame()).length, 4);
  focusAndPress(page, frame(), '閉じる');
  assert.equal(rows(frame()).length, 3);
  assert.equal(activeOf(page), byText(frame(), 'ほか 1件を表示'));
  await openTab(page, LOOSE);
  assert.equal(byText(page.app, '閉じる'), null, '開く前から「閉じる」が出ている');
  press(page.app, 'すべて表示（ほか 25件）');
  assert.equal(rows(page.app).length, 25);
  focusAndPress(page, page.app, '閉じる');
  assert.equal(rows(page.app).length, 0);
  assert.equal(activeOf(page), byText(page.app, 'すべて表示（ほか 25件）'));
});

// ---------- 絞り込みを変えたとき ----------

test('「すべて表示（ほか N件）」を開いた後に絞り込みを押すと、たたんだ状態に戻る（別の絞り込みへ移っても、選んでいる絞り込みを押し直しても）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  looseRuns(w, repo);
  await w.start();
  const page = await openListAt(w, LOOSE);
  // 完了 25件は、「すべて」では全部たたまれ、「完了」では新しい 20件が出る
  const FOLDED = { 'すべて': [0, 'すべて表示（ほか 25件）'], '完了': [20, 'すべて表示（ほか 5件）'] };
  for (const [from, to] of [['完了', 'すべて'], ['すべて', '完了']]) {
    filterButton(page, from).click();
    press(page.app, FOLDED[from][1]);
    await waitFor(() => rows(page.app).length === 25, from + ' のたたんだ分の表示');
    filterButton(page, from).click();
    assert.equal(rows(page.app).length, FOLDED[from][0], from + ' の押し直し');
    press(page.app, FOLDED[from][1]);
    await waitFor(() => rows(page.app).length === 25, from + ' のたたんだ分をもう一度表示');
    filterButton(page, to).click();
    assert.equal(rows(page.app).length, FOLDED[to][0], from + ' → ' + to);
    assert.ok(byText(page.app, FOLDED[to][1]));
  }
});

test('「ほか N件を表示」「完了したゴール N件」を開いた後に絞り込みを押すと、たたんだ状態に戻る（別の絞り込みへ移っても、選んでいる「すべて」を押し直しても）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: '進行中のゴール', createdAt: day(5) });
  w.goal(repo, uuid('2'), { objective: '終わったゴール', status: 'completed', createdAt: day(5) });
  for (let i = 1; i <= 5; i++) w.startedTask(repo, { name: 'open-' + i, summary: '進行中の完了 ' + i, goal_id: uuid('1'), runs: [{ slug: '2026120' + i + '-000000-open-' + i }] });
  w.startedTask(repo, { name: 'done-1', summary: '終わったゴールの完了', goal_id: uuid('2'), runs: [{ slug: '20261206-000000-done-1' }] });
  await w.start();
  const page = await openListAt(w, 'alpha');
  press(page.app, 'ほか 2件を表示');
  press(page.app, '完了したゴール 1件');
  await waitFor(() => rows(page.app).length === 6, 'たたんだ分の表示');
  filterButton(page, '完了').click();
  assert.equal(rowsTitled(page.app, '終わったゴールの完了').length, 0, '別の絞り込みへ移った後');
  assert.ok(byText(page.app, '完了したゴール 1件'));
  filterButton(page, 'すべて').click();
  assert.equal(rows(page.app).length, 3);
  press(page.app, 'ほか 2件を表示');
  press(page.app, '完了したゴール 1件');
  await waitFor(() => rows(page.app).length === 6, '「すべて」のたたんだ分の表示');
  filterButton(page, 'すべて').click();
  assert.equal(rows(page.app).length, 3);
  assert.ok(byText(page.app, 'ほか 2件を表示'));
  assert.equal(rowsTitled(page.app, '終わったゴールの完了').length, 0);
});

// ---------- フォーカス ----------
// 「ほか N件を表示」「すべて表示（ほか N件）」は、開くと描かれなくなる。押した後のフォーカスが body に落ちず、開いたまとまりへ移ること

test('「ほか N件を表示」をフォーカスして押すと、フォーカスは開いたゴールに移る（同じ goal_id の別のリポジトリのゴールには移らない）', async (t) => {
  const { w } = sameGoalIdWorld(t);
  await w.start();
  const page = await openListAt(w, 'x + y');
  focusAndPress(page, goalFrame(page.app, 'X の目的'), 'ほか 1件を表示');
  await waitFor(() => rows(goalFrame(page.app, 'X の目的')).length === 4, 'たたんだ分の表示');
  assert.ok(goalFrame(page.app, 'X の目的').contains(activeOf(page)), 'フォーカスが開いたゴールに無い: ' + activeOf(page).localName);
  assert.equal(goalFrame(page.app, 'Y の目的').contains(activeOf(page)), false);
});

test('開いたゴールに移ったフォーカスは、描き直しでゴールの順番が入れ替わっても同じゴールに残る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const B = uuid('b');
  foldedGoal(w, repo, uuid('a'), 'a', { objective: 'ゴール A', createdAt: day(5) });
  foldedGoal(w, repo, B, 'b', { objective: 'ゴール B', createdAt: day(1) });
  await w.start();
  const page = await openListAt(w, 'alpha');
  focusAndPress(page, goalFrame(page.app, 'ゴール A'), 'ほか 1件を表示');
  await waitFor(() => rows(goalFrame(page.app, 'ゴール A')).length === 4, 'たたんだ分の表示');
  w.goal(repo, B, { objective: 'ゴール B', createdAt: day(9) }); // B のほうが新しくなり、A より前に並ぶ
  await tick(page, () => shownGoals(page.app, ['ゴール A', 'ゴール B'])[0] === 'ゴール B', 'ゴールの順番が入れ替わった描き直し');
  assert.ok(goalFrame(page.app, 'ゴール A').contains(activeOf(page)), 'フォーカスがゴール A に無い: ' + activeOf(page).localName);
  assert.equal(goalFrame(page.app, 'ゴール B').contains(activeOf(page)), false);
});

test('「すべて表示（ほか N件）」をフォーカスして押すと、フォーカスはバラのタスクの並びに移る', async (t) => {
  const w = createWorld(t);
  const runs = looseRuns(w, w.repo('alpha'));
  await w.start();
  const page = await openListAt(w, LOOSE);
  focusAndPress(page, page.app, 'すべて表示（ほか 25件）');
  await waitFor(() => rows(page.app).length === 25, 'たたんだ分の表示');
  assert.ok(page.app.contains(activeOf(page)), 'フォーカスが一覧の中に無い: ' + activeOf(page).localName);
  // 開いて出た行は、フォーカスのある要素の中にある
  assert.ok(activeOf(page).contains(rowOfRun(page.app, runs[24])) && activeOf(page).contains(rowOfRun(page.app, runs[0])));
});

test('フォーカスしている行が、描き直しでたたまれて消えたら、フォーカスは同じまとまり（ゴール・バラ）か、無ければ選んでいるタブに移る', async (t) => {
  const w = createWorld(t), repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'ゴール A' });
  for (const d of [1, 2, 3]) w.startedTask(repo, { name: 'g-' + d, summary: '完了 ' + d, goal_id: uuid('1'), runs: [{ slug: `2026120${d}-000000-g-${d}`, startTime: day(d), updatedAt: day(d, '00:10:00') }] });
  const slug = '20261204-000000-l-run', run = w.run(repo, slug, { status: 'running', startTime: day(4) });
  await w.start();
  const page = await openListAt(w, 'alpha');
  rowTitled(page.app, '完了 1').focus();
  assert.ok(activeOf(page) === rowTitled(page.app, '完了 1'), '行にフォーカスできていない（fixture の誤り）');
  w.startedTask(repo, { name: 'g-4', summary: '完了 4', goal_id: uuid('1'), runs: [{ slug: '20261205-000000-g-4', startTime: day(5), updatedAt: day(5, '00:10:00') }] });
  await redrawn(page, '.goal', 'タスクを足した後の描き直し');
  assert.equal(rows(page.app).length, 3, '行がたたまれていない（fixture の誤り）');
  assert.ok(activeOf(page) === goalFrame(page.app, 'ゴール A'), '同じゴールに移っていない');
  // 「全体」の「いま実行中」にはまとまりが無いので、タブに移る
  await openTab(page, ALL);
  rowOfRun(page.app, run).focus();
  w.run(repo, slug, { startTime: day(4), updatedAt: day(4, '00:10:00') });
  await tick(page, () => !rowOfRun(page.app, run), '終わった run の行が消えること');
  assert.equal(activeOf(page)?.dataset?.tip, '全体');
});

test('狭い幅で件数を縦に並べる指定は、「全体」の表だけに効かせる（run の詳細の経路も .sv を使うため）', () => {
  const leaked = cssRules().filter((x) => /(^|,)\s*\.sv\s*(,|$)/.test(x.sel)).map((x) => x.sel);
  assert.deepEqual(leaked, []);
});

test('?demo=1（行がリンクにならない）でも、たたみの行を押した後のフォーカスは開いたまとまりに移る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  foldedGoal(w, repo, uuid('1'), 'g', { objective: '目的' });
  looseRuns(w, repo);
  await w.start();
  const page = await openList(w, '?demo=1');
  // ?demo=1 では名前が置き換わるので、タブは並びで選ぶ（全体・マネージャー・バラ）
  const openNth = async (i) => { tabs(page)[i].click(); await waitFor(() => tabs(page)[i].getAttribute('aria-selected') === 'true', (i + 1) + '番目のタブの表示'); };
  await openNth(1);
  focusAndPress(page, page.app, 'ほか 1件を表示');
  await waitFor(() => rows(goalFrames(page.app)[0]).length === 4, 'たたんだ分の表示');
  assert.ok(goalFrames(page.app)[0].contains(activeOf(page)), 'フォーカスがゴールに無い: ' + activeOf(page).localName);
  await openNth(2);
  focusAndPress(page, page.app, 'すべて表示（ほか 25件）');
  await waitFor(() => rows(page.app).length === 25, 'たたんだ分の表示');
  assert.ok(page.app.contains(activeOf(page)) && activeOf(page).contains(rows(page.app)[0]), 'フォーカスがバラの並びに無い: ' + activeOf(page).localName);
});

test('絞り込みをフォーカスして押した後は、フォーカスは同じ絞り込みのボタンに残る', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openListAt(w, LOOSE);
  filterButton(page, '失敗').focus();
  filterButton(page, '失敗').click();
  await waitFor(() => rows(page.app).length === 1, '「失敗」の絞り込み');
  assert.equal(activeOf(page), filterButton(page, '失敗'));
});

test('「完了したゴール N件」をフォーカスして押して開いても、描き直されても、もう一度押して閉じても、フォーカスは同じ行に残る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('m1');
  foldedGoal(w, repo, uuid('1'), 'o', { objective: '開いているゴール' });
  w.goal(repo, uuid('2'), { objective: '終わったゴール', status: 'completed' });
  await w.start();
  const page = await openListAt(w, 'm1');
  focusAndPress(page, page.app, '完了したゴール 1件');
  await waitFor(() => goalFrames(page.app).length === 2, '終わったゴールの表示');
  assert.equal(activeOf(page), byText(page.app, '完了したゴール 1件'));
  w.run(repo, '20261211-000000-added', { startTime: day(11) });
  await redrawn(page, '.goal', '応答が変わった後の描き直し');
  assert.equal(activeOf(page), byText(page.app, '完了したゴール 1件'));
  focusAndPress(page, page.app, '完了したゴール 1件');
  assert.equal(goalFrames(page.app).length, 1);
  assert.equal(activeOf(page), byText(page.app, '完了したゴール 1件'));
});

// ---------- ?demo=1 ----------

// タブは 全体・ワークスペース（secretrepo）・リポジトリごとのマネージャー（hiddenrepo）・バラ の 4つ。secrets は、?demo=1 で画面にも URL にも残してはいけない実名
async function demoWorld(t) {
  const w = createWorld(t);
  const repoA = w.repo('secretrepo'), repoB = w.repo('hiddenrepo');
  w.workspace(WS_ID, { id: WS_ID, name: 'kakushi-workspace', repositoryDirectories: [repoA] });
  w.goal(repoA, uuid('1'), { objective: 'ヒミツの目的', pullRequest: { number: 98765, url: 'https://github.com/secretorg/secretrepo/pull/98765' } });
  w.pendingTask(repoA, { name: 'himitsu-waiting', summary: 'ヒミツの待機', goal_id: uuid('1') });
  w.startedTask(repoA, { name: 'himitsu-done', summary: 'ヒミツの完了', goal_id: uuid('1'), runs: [{ slug: '20261201-000000-himitsu-done' }] });
  w.startedTask(repoA, { name: 'himitsu-running', summary: 'ヒミツの実行', goal_id: uuid('1'), status: 'running', owner_pid: process.pid, runs: [{ slug: '20261204-000000-himitsu-running', status: 'running', currentStep: 'implement', startTime: day(4) }] });
  w.goal(repoB, uuid('2'), { objective: 'ナイショの目的' });
  w.startedTask(repoB, { name: 'naisho-loose', summary: 'ナイショのバラ', status: 'failed', runs: [{ slug: '20261202-000000-naisho-loose', status: 'failed' }] });
  w.run(repoB, '20261203-000000-himitsu-direct', { status: 'failed' });
  await w.start();
  return { w, repoB, secrets: ['secretrepo', 'hiddenrepo', 'kakushi-workspace', 'ヒミツ', 'ナイショ', 'himitsu', 'naisho', '98765', 'secretorg', w.root] };
}
const DEMO_REPO_TAB = 2;

test('?demo=1 は失敗の種類・止まった step・次の行動を残し、理由に含まれる実パスと実タスク名を隠す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const goal = uuid('1');
  w.goal(repo, goal);
  const privatePath = '/private/reason-only-directory';
  const privateTask = 'reason-only-task';
  const meta = {
    status: 'failed',
    reason: 'Rate limit exceeded: ' + privatePath + '/' + privateTask,
    failure: { step: 'plan' },
  };
  w.startedTask(repo, { name: 'managed', goal_id: goal, status: 'failed', runs: [{ slug: '20261201-000000-managed', ...meta }] });
  w.run(repo, '20261202-000000-unassigned', meta);
  await w.start();
  const page = await openList(w, '?demo=1');
  for (const [index, count] of [2, 1, 1].entries()) {
    tabs(page)[index].click();
    await waitFor(() => tabs(page)[index].getAttribute('aria-selected') === 'true', 'デモのタブの表示');
    const failures = rows(page.app);
    assert.equal(failures.length, count);
    for (const row of failures) {
      assertFailureReason(row, '使用量の上限（plan） → 待ってからやり直す');
      for (const el of [row, ...row.descendants()]) {
        for (const value of [el.textContent, ...Object.values(el.attrs)]) {
          assert.doesNotMatch(value, /reason-only-(directory|task)/i);
        }
      }
    }
  }
});

test('?demo=1 では、リポジトリ名・タスク名・ゴールの目的・PR の番号・タブの名前・「全体」の表の名前・パスが、どのタブを開いても、文字にも属性（aria-label・title・リンク先など）にも残らない', async (t) => {
  const { w, secrets: SECRETS } = await demoWorld(t);
  // 文字と属性の値を 1つずつ取り出し、実名を含むものを集める（大文字・小文字は区別しない）
  const leaks = (page) => {
    const values = [];
    for (const el of [...page.document.querySelector('header').descendants(), ...page.app.descendants()]) {
      // リンク先の ?run= はパスを % で符号化しているので、戻した値も見る
      for (const [k, v] of Object.entries(el.attrs)) { values.push(el.localName + '[' + k + ']=' + v); try { values.push(el.localName + '[' + k + ']=' + decodeURIComponent(v)); } catch {} }
      if (!el.children.length) values.push(el.localName + ': ' + el.textContent);
    }
    values.push('#app: ' + page.app.textContent);
    return values.filter((v) => SECRETS.some((s) => v.toLowerCase().includes(s.toLowerCase())));
  };
  // タブを並びの順に全部開き、タブごとの [実名を含む値, 行の数, ゴールの数] を集める（?demo=1 では名前が置き換わるので、タブは並びで選ぶ）
  const visit = async (page) => {
    const out = [];
    for (let i = 0; i < tabs(page).length; i++) {
      tabs(page)[i].click();
      await waitFor(() => tabs(page)[i].getAttribute('aria-selected') === 'true', (i + 1) + '番目のタブの表示');
      out.push({ leaks: leaks(page), rows: rows(page.app).length, goals: goalFrames(page.app).length, sum: sumRows(page).length });
    }
    return out;
  };
  // ?demo=1 なしでは実名が出ている（上の集め方で見つかること）
  const real = await visit(await openList(w));
  assert.equal(real.length, 4, 'タブは 全体・ワークスペース・hiddenrepo・バラ の 4つ');
  const realLeaks = real.flatMap((x) => x.leaks);
  for (const s of SECRETS) assert.ok(realLeaks.some((v) => v.toLowerCase().includes(s.toLowerCase())), '?demo=1 なしの画面に「' + s + '」が出ていない（fixture か集め方の誤り）');
  const demo = await visit(await openList(w, '?demo=1'));
  assert.deepEqual(demo.flatMap((x) => x.leaks), []);
  // 置き換えるだけで、タブ・行・ゴール・カードの数は変えない
  assert.deepEqual(demo.map(({ rows: r, goals, sum }) => [r, goals, sum]), real.map(({ rows: r, goals, sum }) => [r, goals, sum]));
});

test('?demo=1 では、リポジトリごとのマネージャーのタブを、クリック・「全体」の表・上下の矢印キー・絞り込みのどれで開いても、URL にリポジトリの名前もパスも書かず、その URL で開き直すと同じタブを開く。ワークスペースとバラの URL は変えない', async (t) => {
  const { w, repoB, secrets } = await demoWorld(t);
  // ?demo=1 では名前が置き換わるので、タブ・カードは並びで選ぶ
  const isNthSelected = (page, i) => tabs(page)[i].getAttribute('aria-selected') === 'true';
  const openNth = async (page, i) => { tabs(page)[i].click(); await waitFor(() => isNthSelected(page, i), (i + 1) + '番目のタブの表示'); };
  const arrow = (page, k) => activeOf(page).dispatchEvent(new FakeEvent('keydown', { key: k }));
  // リポジトリごとのマネージャーのタブを 4つの操作で開き、そのたびに書いた URL と、開いたタブの行・ゴールの数を集める
  const operate = async (page) => {
    const written = {};
    await openNth(page, DEMO_REPO_TAB);
    written.click = page.urls.at(-1);
    await openNth(page, 0);
    shown(page.app, '.sum button')[DEMO_REPO_TAB - 1].click();
    await waitFor(() => isNthSelected(page, DEMO_REPO_TAB), 'カードから開いたタブの表示');
    written.sumRow = page.urls.at(-1);
    await openNth(page, DEMO_REPO_TAB - 1);
    tabs(page)[DEMO_REPO_TAB - 1].focus();
    arrow(page, 'ArrowDown');
    await waitFor(() => isNthSelected(page, DEMO_REPO_TAB), '矢印キーで開いたタブの表示');
    written.arrow = page.urls.at(-1);
    const counts = { rows: rows(page.app).length, goals: goalFrames(page.app).length };
    filterButton(page, '失敗').click();
    await waitFor(() => pressedFilters(page).join() === '失敗', '「失敗」の絞り込み');
    written.filter = page.urls.at(-1);
    return { written, counts, filteredCounts: { rows: rows(page.app).length, goals: goalFrames(page.app).length } };
  };
  // URL のそのままの値と、% の符号化を戻した値のうち、実名を含むもの（大文字・小文字は区別しない）
  const leaks = (urls) => urls.flatMap((u) => [u, decodeURIComponent(u)]).filter((u) => secrets.some((s) => u.toLowerCase().includes(s.toLowerCase())));

  // ?demo=1 なしでは、URL にリポジトリの絶対パスが入る（上の集め方で見つかること）
  const realPage = await openList(w);
  const real = await operate(realPage);
  assert.equal(urlState(real.written.click).tab, 'repo:' + repoB);
  for (const [how, u] of Object.entries(real.written)) assert.ok(leaks([u]).length, how + ': ?demo=1 なしの URL に実名が見つからない（fixture か集め方の誤り）: ' + u);

  const page = await openList(w, '?demo=1');
  const demo = await operate(page);
  assert.deepEqual(leaks(page.urls), []);
  for (const [how, u] of Object.entries(demo.written)) {
    assert.ok(new URLSearchParams(u.slice(u.indexOf('?'))).get('demo') === '1', how + ': ?demo=1 が残っていない: ' + u);
    assert.ok(urlState(u).tab.startsWith('repo:'), how + ': ' + u);
  }
  // 開いたタブは、?demo=1 なしと同じ数の行とゴールを出す
  assert.deepEqual(demo.counts, real.counts);
  // 書いた URL で開き直すと、同じタブ（と絞り込み）を開き、同じ数の行とゴールを出す
  for (const how of ['click', 'sumRow', 'arrow']) {
    const reopened = await openList(w, demo.written[how].slice(1));
    assert.ok(isNthSelected(reopened, DEMO_REPO_TAB), how + ': 同じタブが開いていない');
    assert.deepEqual({ rows: rows(reopened.app).length, goals: goalFrames(reopened.app).length }, demo.counts, how);
  }
  const reopenedFiltered = await openList(w, demo.written.filter.slice(1));
  assert.ok(isNthSelected(reopenedFiltered, DEMO_REPO_TAB), 'filter: 同じタブが開いていない');
  assert.deepEqual(pressedFilters(reopenedFiltered), ['失敗']);
  assert.deepEqual({ rows: rows(reopenedFiltered.app).length, goals: goalFrames(reopenedFiltered.app).length }, demo.filteredCounts, 'filter');
  // ワークスペースは id、バラは loose のまま書く（仮のキーと重ならない）
  await openNth(page, 1);
  assert.equal(urlState(page.urls.at(-1)).tab, 'workspace:' + WS_ID);
  await openNth(page, 3);
  assert.equal(urlState(page.urls.at(-1)).tab, 'loose');
  for (const [i, u] of [[1, '?tab=' + encodeURIComponent('workspace:' + WS_ID) + '&demo=1'], [3, '?tab=loose&demo=1']]) {
    assert.ok(isNthSelected(await openList(w, u), i), u);
  }
});

test('?demo=1 で書いた URL は、開き直すまでにマネージャーの並びが変わっても同じリポジトリのマネージャーを開き、そのマネージャーが無くなっていれば（ほかのマネージャーではなく）「全体」を開く', async (t) => {
  const w = createWorld(t);
  const hidden = w.repo('hiddenrepo'), other = w.repo('otherrepo');
  // どちらもリポジトリごとのマネージャー。hiddenrepo のゴールのほうが新しいので、初めは hiddenrepo → otherrepo の順に並ぶ。行とゴールの数は 2つのタブで違う
  w.goal(hidden, uuid('1'), { objective: 'ナイショの目的 1', createdAt: day(9) });
  w.goal(hidden, uuid('2'), { objective: 'ナイショの目的 2', createdAt: day(8) });
  for (const [n, goal_id] of [[1, uuid('1')], [2, uuid('1')], [3, uuid('2')]]) w.pendingTask(hidden, { name: 'naisho-' + n, summary: 'ナイショの待機 ' + n, goal_id });
  w.goal(other, uuid('3'), { objective: 'ほかの目的', createdAt: day(1) });
  w.pendingTask(other, { name: 'other-waiting', summary: 'ほかの待機', goal_id: uuid('3') });
  await w.start();
  const NAMES = [ALL, 'hiddenrepo', 'otherrepo'];
  const countsOf = (page) => ({ rows: rows(page.app).length, goals: goalFrames(page.app).length });
  const selectedIndexes = (page) => tabs(page).flatMap((x, i) => x.getAttribute('aria-selected') === 'true' ? [i] : []);
  // ?demo=1 は名前を置き換えるだけで並びは変えないので、hiddenrepo のタブの位置と行・ゴールの数は、?demo=1 なしの一覧から取る
  const realHidden = async () => { const page = await openListAt(w, 'hiddenrepo'); return { names: tabNames(page, NAMES), index: tabs(page).indexOf(tabNamed(page, 'hiddenrepo')), counts: countsOf(page) }; };

  const before = await realHidden();
  assert.deepEqual(before.names, NAMES);
  const page = await openList(w, '?demo=1');
  tabs(page)[before.index].click();
  await waitFor(() => selectedIndexes(page).join() === String(before.index), 'hiddenrepo のタブの表示');
  const written = page.urls.at(-1);
  assert.deepEqual([written, decodeURIComponent(written)].filter((u) => ['hiddenrepo', w.root].some((s) => u.includes(s))), []);

  // otherrepo のゴールのタスクを実行中にすると、otherrepo が先に並ぶ
  w.startedTask(other, { name: 'other-running', summary: 'ほかの実行', goal_id: uuid('3'), status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-000000-other-running', status: 'running', currentStep: 'implement', startTime: day(10) }] });
  const after = await realHidden();
  assert.deepEqual(after.names, [ALL, 'otherrepo', 'hiddenrepo'], '並びが変わっていない（fixture の誤り）');
  const reordered = await openList(w, written.slice(1));
  assert.deepEqual(selectedIndexes(reordered), [after.index]);
  assert.deepEqual(countsOf(reordered), after.counts);
  // 開いたままのページも、2秒ごとの取り直しで並びが変わった後、同じ hiddenrepo のタブを選んだまま描き直す
  await tick(page, () => selectedIndexes(page).join() === String(after.index), '開いたままのページの、並びが変わった後の描き直し');
  assert.deepEqual(countsOf(page), after.counts);
  assert.equal(page.urls.at(-1), written, '開いたままのページの URL が変わった');

  // hiddenrepo をワークスペースに入れると、リポジトリごとのマネージャーは otherrepo だけになる
  w.workspace(WS_ID, { id: WS_ID, name: 'kakushi-workspace', repositoryDirectories: [hidden] });
  const gone = await openList(w, written.slice(1));
  assert.equal(tabs(gone).length, 3, 'タブは 全体・otherrepo・ワークスペース の 3つ');
  assert.deepEqual(selectedIndexes(gone), [0]);
  assert.equal(urlState(gone.urls.at(-1)).tab, null);
  assert.equal(new URLSearchParams(gone.urls.at(-1).slice(gone.urls.at(-1).indexOf('?'))).get('demo'), '1');
});

// ---------- run の詳細の「マネージャー」 ----------
// run の詳細の「タスク」の枠（#tasksec）の、タイトルの下に並ぶ丸い枠の「マネージャー」。そのマネージャーのタブを開くリンク（a.chip）

// run の詳細のページを開き、最初の描画を待つ。extra は ?run= の後に足す（'&demo=1'）
async function openDetail(w, runDir, extra = '') {
  const page = await openPage(w, '?run=' + encodeURIComponent(runDir) + extra);
  await waitFor(() => page.document.querySelector('#tl table'), 'run の詳細の描画');
  return page;
}
const taskBox = (page) => page.document.getElementById('tasksec');
// 「タスク」の枠に出ている項目の名前（丸い枠の title と、その下の行の .k の文字）。上から順に
const chips = (page) => taskBox(page).querySelectorAll('.chips .chip');
const taskRowKeys = (page) => [...chips(page).map((c) => c.getAttribute('title')), ...taskBox(page).querySelectorAll('.row').map((r) => r.querySelector('.k')).filter(Boolean).map(textOf)];
const mgrRows = (page) => chips(page).filter((c) => c.getAttribute('title') === 'マネージャー');
// 「マネージャー」の枠のボタン。行が無ければ null
function mgrButton(page) {
  const hits = mgrRows(page);
  assert.ok(hits.length <= 1, '「マネージャー」の枠が 2つ以上ある（' + hits.length + '）');
  if (!hits.length) return null;
  assert.equal(hits[0].localName, 'a', '「マネージャー」がリンクでない: ' + textOf(hits[0]));
  return hits[0];
}
// 「マネージャー」の枠があるはずのときのボタン
const shownMgrButton = (page, what = '') => { const a = mgrButton(page); assert.ok(a, what + '「マネージャー」の枠が無い: ' + taskRowKeys(page).join(' / ')); return a; };
// アイコンの形（svg の中の要素と属性）。左のタブのアイコンと比べる
const iconShape = (svg) => svg.descendants().map((x) => x.localName + JSON.stringify(x.attrs)).join('');
// 一覧でそのタスクの行が開く run
const runTitled = async (w, tab, label) => runOfRow(rowTitled((await openListAt(w, tab)).app, label));

test('ゴールのタスクの run の詳細では、「タスク」の枠のリポジトリのすぐ前に「マネージャー」の丸い枠を出す。中身は、左のタブと同じマネージャーのアイコンと、一覧のタブと同じ名前のボタン', async (t) => {
  const { w, runs } = await standardWorld(t);
  const gRun = await runTitled(w, 'gamma', 'G pr');
  const list = await openList(w);
  for (const [runDir, name] of [[runs.aDone, WS], [gRun, 'gamma']]) {
    const page = await openDetail(w, runDir);
    const keys = taskRowKeys(page);
    assert.ok(keys.includes('マネージャー'), name + ': 「マネージャー」の枠が無い: ' + keys.join(' / '));
    assert.equal(keys.indexOf('マネージャー') + 1, keys.indexOf('リポジトリ'), name + ': 行の順: ' + keys.join(' / '));
    const a = mgrButton(page);
    assert.equal(textOf(a), name);
    const icon = a.querySelector('svg.ic');
    assert.ok(icon, name + ': アイコンが無い');
    assert.equal(iconShape(icon), iconShape(tabNamed(list, name).querySelector('svg.ic')), name + ': 左のタブと違うアイコン');
  }
});

test('「マネージャー」のボタンのリンク先は、一覧でそのマネージャーのタブを選んだときの URL（?tab= は一覧のタブの値。?filter= は付けない）で、開くとそのタブを絞り込み「すべて」で開く', async (t) => {
  const { w, gamma, runs } = await standardWorld(t);
  const gRun = await runTitled(w, 'gamma', 'G pr');
  for (const [runDir, name, tab] of [[runs.aDone, WS, 'workspace:' + WS_ID], [gRun, 'gamma', 'repo:' + gamma]]) {
    const href = shownMgrButton(await openDetail(w, runDir), name + ': ').getAttribute('href');
    assert.deepEqual(urlState(href), { path: '/', tab, filter: null }, name);
    assert.equal(href, (await openListAt(w, name)).urls.at(-1), name + ': 一覧でタブを選んだときの URL と違う');
    const opened = await openList(w, href.slice(1));
    assert.deepEqual(selectedTabs(opened, TABS), [name]);
    assert.deepEqual(pressedFilters(opened), ['すべて']);
  }
});

test('バラのタスクの run・tasks.yaml にエントリの無い run・takt ui の run の詳細では、「マネージャー」の枠を出さない', async (t) => {
  const { w, alpha, runs } = await standardWorld(t);
  const uiRun = w.uiRun('p1', alpha, '20261211-000000-ui-run', { startTime: day(11) });
  for (const [name, runDir] of [['バラのタスク', runs.looseDone], ['エントリの無い run', runs.direct], ['takt ui の run', uiRun]]) {
    const page = await openDetail(w, runDir);
    assert.ok(taskRowKeys(page).includes('リポジトリ'), name + ': 「タスク」の枠が描かれていない');
    assert.deepEqual(mgrRows(page), [], name);
    assert.deepEqual(page.app.querySelectorAll('a.chip'), [], name);
  }
});

test('やり直したゴールのタスクの前の run の詳細でも、今の run と同じ「マネージャー」のボタンを出す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'alpha のゴール' });
  const [oldRun, newRun] = w.startedTask(repo, { name: 'o-retried', summary: 'O やり直し', goal_id: uuid('1'), runs: [
    { slug: '20261216-000000-o-retried', status: 'failed', startTime: day(16), updatedAt: day(16, '00:10:00') },
    { slug: '20261217-000000-o-retried', startTime: day(17), updatedAt: day(17, '00:10:00') },
  ] }).runDirs;
  await w.start();
  const current = mgrButton(await openDetail(w, newRun)), old = mgrButton(await openDetail(w, oldRun));
  assert.ok(current && old, '「マネージャー」の枠が無い');
  assert.deepEqual([textOf(old), old.getAttribute('href')], [textOf(current), current.getAttribute('href')]);
  assert.equal(urlState(old.getAttribute('href')).tab, 'repo:' + repo);
});

test('<run_dir> を指定して起動したときは、ゴールのタスクの run でも「マネージャー」の枠を出さない（一覧のページが無いため）', async (t) => {
  const goalRun = (w) => {
    const repo = w.repo('alpha');
    w.goal(repo, uuid('1'), { objective: 'alpha のゴール' });
    return w.startedTask(repo, { name: 'a-done', summary: 'A 完了', goal_id: uuid('1'), runs: [{ slug: '20261201-000000-a-done' }] }).runDirs[0];
  };
  // 同じ run を、<run_dir> なしで起動して開くとボタンが出る（fixture の確認）
  const normal = createWorld(t);
  const normalRun = goalRun(normal);
  await normal.start();
  assert.ok(mgrButton(await openDetail(normal, normalRun)), '<run_dir> なしで「マネージャー」の枠が出ていない（fixture の誤り）');
  const fixed = createWorld(t);
  const fixedRun = goalRun(fixed);
  await fixed.start([fixedRun]);
  const page = await openPage(fixed);
  await waitFor(() => page.document.querySelector('#tl table'), 'run の詳細の描画');
  assert.ok(taskRowKeys(page).includes('リポジトリ'), '「タスク」の枠が描かれていない');
  assert.deepEqual(mgrRows(page), []);
  assert.deepEqual(page.app.querySelectorAll('a.chip'), []);
});

test('長いマネージャーの名前は、切らずに全文をボタンの文字にする。ボタンの指定に、1行に収めて切る指定（nowrap・ellipsis）を使わず、長い単語も折り返す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const LONG = 'とても長い名前のワークスペース'.repeat(6) + '-' + 'x'.repeat(120);
  w.workspace(WS_ID, { id: WS_ID, name: LONG, repositoryDirectories: [repo] });
  w.goal(repo, uuid('1'), { objective: 'alpha のゴール' });
  const runDir = w.startedTask(repo, { name: 'a-done', summary: 'A 完了', goal_id: uuid('1'), runs: [{ slug: '20261201-000000-a-done' }] }).runDirs[0];
  await w.start();
  assert.equal(textOf(shownMgrButton(await openDetail(w, runDir))), LONG);
  // レイアウトは計算しないので、app.css の .chip を含むセレクタの指定を見る（コメントを除き、@media の中の指定も見る）
  const css = fs.readFileSync(new URL('../bin/ui/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const bodies = [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter(([, sel]) => /\.chip(?![\w-])/.test(sel)).map(([, sel, body]) => sel.trim() + ' { ' + body.trim() + ' }');
  assert.ok(bodies.length, 'app.css に .chip の指定が無い');
  for (const b of bodies) assert.doesNotMatch(b, /white-space\s*:\s*nowrap|text-overflow\s*:\s*ellipsis/, b);
  assert.ok(bodies.some((b) => /overflow-wrap\s*:\s*(anywhere|break-word)|word-break\s*:\s*break-(all|word)/.test(b)), '長い単語を折り返す指定が無い: ' + bodies.join(' / '));
});

test('名前が loose のリポジトリのマネージャーのボタンは、「バラ」ではなく、そのマネージャーのタブを開く（?demo=1 でも）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('loose');
  w.goal(repo, uuid('1'), { objective: 'loose のゴール' });
  const runDir = w.startedTask(repo, { name: 'g-done', summary: 'ゴールの完了', goal_id: uuid('1'), runs: [{ slug: '20261201-000000-g-done' }] }).runDirs[0];
  w.pendingTask(repo, { name: 'l-waiting', summary: 'バラの待機' });
  await w.start();
  const NAMES = [ALL, 'loose', LOOSE], KNOWN = ['ゴールの完了', 'バラの待機'];
  const a = shownMgrButton(await openDetail(w, runDir));
  assert.equal(textOf(a), 'loose');
  assert.equal(urlState(a.getAttribute('href')).tab, 'repo:' + repo);
  const opened = await openList(w, a.getAttribute('href').slice(1));
  assert.deepEqual(tabNames(opened, NAMES), NAMES);
  assert.deepEqual(selectedTabs(opened, NAMES), ['loose']);
  assert.deepEqual(shownLabels(opened.app, KNOWN), ['ゴールの完了']);
  // ?demo=1 では名前が置き換わるので、タブは並び（全体・loose・バラ）で見る
  const demoHref = shownMgrButton(await openDetail(w, runDir, '&demo=1'), '?demo=1: ').getAttribute('href');
  assert.ok(urlState(demoHref).tab.startsWith('repo:'), demoHref);
  const demoOpened = await openList(w, demoHref.slice(1));
  assert.deepEqual(tabs(demoOpened).map((x) => x.getAttribute('aria-selected') === 'true'), [false, true, false]);
});

test('「マネージャー」のボタンにフォーカスがあるときに応答が変わって描き直されても、ボタンは消えず、フォーカスは作り直された同じボタンに残り、「タスク」の枠のスクロール位置も残る', async (t) => {
  const { w, runs } = await standardWorld(t);
  const page = await openDetail(w, runs.aDone);
  const before = shownMgrButton(page);
  before.focus();
  assert.equal(activeOf(page), before, 'ボタンにフォーカスできない');
  const sec = taskBox(page);
  sec.scrollHeight = 900; sec.clientHeight = 300; sec.scrollTop = 120;
  const metaPath = path.join(runs.aDone, 'meta.json');
  fs.writeFileSync(metaPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(metaPath, 'utf8')), updatedAt: day(10, '05:30:00') }));
  await tick(page, () => { const a = page.app.querySelector('a.chip'); return a && a !== before; }, '応答が変わった後の描き直し');
  assert.equal(before.isConnected, false, '描き直しで作り直されていない（前提）');
  const after = shownMgrButton(page, '描き直した後: ');
  assert.deepEqual([textOf(after), after.getAttribute('href')], [WS, before.getAttribute('href')]);
  assert.equal(activeOf(page), after, '描き直した後のフォーカス');
  assert.equal(taskBox(page).scrollTop, 120);
});

// ワークスペース（kakushi-workspace に secretrepo）と、リポジトリごとのマネージャー 2つ（hiddenrepo・otherrepo）。
// otherrepo のゴールが新しいので、一覧では otherrepo が hiddenrepo より前に並ぶ（一覧の並びの番号で名付けると、一覧を持たない詳細のページでは同じ名前を作れない）
async function demoManagerWorld(t) {
  const w = createWorld(t);
  const repoA = w.repo('secretrepo'), repoB = w.repo('hiddenrepo'), repoC = w.repo('otherrepo');
  w.workspace(WS_ID, { id: WS_ID, name: 'kakushi-workspace', repositoryDirectories: [repoA] });
  w.goal(repoA, uuid('1'), { objective: 'ヒミツの目的' });
  const wsRun = w.startedTask(repoA, { name: 'himitsu-done', summary: 'ヒミツの完了', goal_id: uuid('1'), runs: [{ slug: '20261201-000000-himitsu-done' }] }).runDirs[0];
  w.goal(repoB, uuid('2'), { objective: 'ナイショの目的', createdAt: day(2) });
  const repoRun = w.startedTask(repoB, { name: 'naisho-done', summary: 'ナイショの完了', goal_id: uuid('2'), runs: [{ slug: '20261202-000000-naisho-done' }] }).runDirs[0];
  w.goal(repoC, uuid('3'), { objective: 'ほかの目的', createdAt: day(20) });
  w.pendingTask(repoC, { name: 'other-waiting', summary: 'ほかの待機', goal_id: uuid('3') });
  await w.start();
  return { w, runs: { ws: wsRun, repo: repoRun }, secrets: ['secretrepo', 'hiddenrepo', 'otherrepo', 'kakushi-workspace', w.root] };
}

test('?demo=1 の run の詳細の「マネージャー」のボタンは、/api/tasks を取らずに、?demo=1 の一覧の同じマネージャーのタブと同じ名前・同じタブの URL にし、実名もパスも出さない（ワークスペースのマネージャーも、リポジトリごとのマネージャーも）', async (t) => {
  const { w, runs, secrets } = await demoManagerWorld(t);
  const leaks = (values) => values.flatMap((v) => [v, decodeURIComponent(v)]).filter((v) => secrets.some((s) => v.toLowerCase().includes(s.toLowerCase())));
  const isNthSelected = (page, i) => tabs(page)[i].getAttribute('aria-selected') === 'true';
  // ?demo=1 は名前を置き換えるだけで並びは変えないので、タブの位置は ?demo=1 なしの一覧から取る
  const realList = await openList(w);
  for (const [runDir, realName] of [[runs.ws, 'kakushi-workspace'], [runs.repo, 'hiddenrepo']]) {
    const index = tabs(realList).indexOf(tabNamed(realList, realName));
    const real = shownMgrButton(await openDetail(w, runDir), realName + ': ');
    assert.ok(leaks([textOf(real), real.getAttribute('href')]).length, realName + ': ?demo=1 なしのボタンに実名が無い（fixture か集め方の誤り）');

    const demoList = await openList(w, '?demo=1');
    tabs(demoList)[index].click();
    await waitFor(() => isNthSelected(demoList, index), realName + ': ?demo=1 の一覧のタブの表示');
    const page = await openDetail(w, runDir, '&demo=1');
    const a = shownMgrButton(page, realName + ': ?demo=1 で');
    const name = textOf(a), href = a.getAttribute('href');
    assert.ok(nameIs(tabs(demoList)[index], name), realName + ': 詳細の名前「' + name + '」が、一覧のタブ「' + spacedText(tabs(demoList)[index]) + '」と違う');
    assert.equal(href, demoList.urls.at(-1), realName + ': 一覧でタブを選んだときの URL と違う');
    assert.equal(new URLSearchParams(href.slice(href.indexOf('?'))).get('demo'), '1', realName + ': ?demo=1 が無い: ' + href);
    const row = mgrRows(page)[0];
    assert.deepEqual(leaks([textOf(row), ...[row, ...row.descendants()].flatMap((x) => Object.values(x.attrs))]), [], realName);
    assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/tasks')), [], realName + ': run の詳細のページが /api/tasks を取った');
    assert.ok(isNthSelected(await openList(w, href.slice(1)), index), realName + ': リンク先で同じタブが開いていない');
  }
});

// ---------- 空のとき ----------

test('マネージャーが無いときは、タブは「全体」と「バラ」だけで、カードはバラの 1つになる', async (t) => {
  const w = createWorld(t);
  w.pendingTask(w.repo('alpha'), { name: 'l-waiting', summary: 'バラの待機' });
  await w.start();
  const NAMES = [ALL, 'alpha', LOOSE];
  const page = await openList(w);
  assert.deepEqual(tabNames(page, NAMES), [ALL, LOOSE]);
  assert.deepEqual(sumRows(page), [[LOOSE, { '実行中': 0, '失敗': 0, '中断': 0, '待機中': 1, '完了': 0 }]]);
  await openTab(page, LOOSE);
  assert.deepEqual(shownLabels(page.app, ['バラの待機']), ['バラの待機']);
});

test('バラのタスクが 1件も無いときは、「バラ」のタブも「バラ」のカードも出さない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('m1');
  w.goal(repo, uuid('1'), { objective: 'm1 のゴール' });
  w.pendingTask(repo, { name: 'g-waiting', summary: 'ゴールの待機', goal_id: uuid('1') });
  await w.start();
  const NAMES = [ALL, 'm1', LOOSE];
  const page = await openList(w);
  assert.deepEqual(tabNames(page, NAMES), [ALL, 'm1']);
  assert.deepEqual(sumRows(page), [['m1', { '実行中': 0, '失敗': 0, '中断': 0, '待機中': 1, '完了': 0 }]]);
  // バラが無いときに ?tab=loose で開いても、「全体」を開く
  const byUrl = await openList(w, '?tab=loose');
  assert.deepEqual(selectedTabs(byUrl, NAMES), [ALL]);
});

test('タスクが 1件も無いときは、「全体」のタブだけを出し、「takt のタスクが見つかりません」と出す（カードの無い枠・「いま実行中」は出さない）', async (t) => {
  const w = createWorld(t);
  w.repo('alpha');
  await w.start();
  const page = await openList(w);
  assert.deepEqual(tabNames(page, [ALL, LOOSE]), [ALL]);
  assert.deepEqual(selectedTabs(page, [ALL, LOOSE]), [ALL]);
  assert.ok(has(page.app, 'takt のタスクが見つかりません'), textOf(page.app));
  assert.deepEqual(sumRows(page), []);
  assert.equal(byText(page.app, 'いま実行中'), null);
});

// ---------- <run_dir> 固定 ----------

test('<run_dir> で起動したときの / は、今と同じく、その run の詳細を開く（/api/tasks は取らない）', async (t) => {
  const w = createWorld(t);
  const run = w.run(w.repo('alpha'), '20261201-000000-fixed');
  await w.start([run]);
  const page = await openPage(w);
  await waitFor(() => page.document.querySelector('#tl'), 'run の詳細の描画');
  assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/tasks')), []);
  assert.deepEqual(tabs(page), []);
});

// ---------- 取得の失敗 ----------

test('取得に失敗すると最後の画面を残してエラーを出し、次に取れたら「最終更新」に戻る', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  const realFetch = page.ctx.fetch, upd = page.document.getElementById('upd');
  page.ctx.fetch = async () => ({ ok: false, status: 500 });
  await tick(page, () => has(upd, 'サーバーから取得できません'), 'エラーの表示');
  assert.deepEqual(tabNames(page, TABS), TABS);
  assert.deepEqual(sumRows(page), STANDARD_SUM);
  page.ctx.fetch = realFetch;
  await tick(page, () => has(upd, '最終更新'), '復旧');
});

test('幅が 720px 以下の run の詳細は、枠を縦に1列で並べ、「タスク」の枠を中身の高さにする（app.css）', () => {
  // レイアウトは計算しないので、指定の文字を見る。横に並べたままだと「タスク」の中身が枠からはみ出す（Issue #84）
  const narrow = cssRules().filter((r) => /max-width:\s*720px/.test(r.media));
  const bodyOf = (sel) => narrow.filter((r) => r.sel.split(',').some((s) => s.trim() === sel)).map((r) => r.body).join(' ');
  assert.match(bodyOf('main'), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  for (const sel of ['section.c2', 'section.c3', 'section.c4']) assert.match(bodyOf(sel), /grid-column:\s*1 \/ -1/, sel);
  // 上段の高さは app.js が style 属性に書くので、!important が無いと効かない
  assert.match(bodyOf('#tasksec'), /height:\s*auto\s*!important/);
});

// ---------- 左のタブの幅を変えるバー ----------

const tabWidthOf = (page) => page.document.documentElement.style['--tab-w'];
async function openResizable(t, saved = null) {
  const w = await longNameWorld(t), calls = [];
  const page = await openPage(w, '', { storage: { getItem: (k) => (k === 'tabW' ? saved : null), setItem: (k, v) => calls.push(['set', k, v]), removeItem: (k) => calls.push(['remove', k]) } });
  await waitFor(() => page.app.querySelector('.tab'), '一覧の最初の描画');
  const bar = () => page.document.getElementById('tabrz');
  const send = (type, init, el = bar()) => { const e = new FakeEvent(type, init); el.dispatchEvent(e); return e; };
  return { w, page, calls, bar, send };
}

test('左のタブの幅は、右端のバーをドラッグすると変わり、離したときに保存する。途中で描き直しても続けられる。押しただけでは保存しない', async (t) => {
  const { w, page, calls, bar, send } = await openResizable(t);
  assert.equal(tabWidthOf(page), '216px');
  send('mousedown', { clientX: 216 }); send('mouseup', {}, page.app);
  assert.deepEqual(calls, []);
  send('mousedown', { clientX: 216 });
  send('mousemove', { clientX: 300 }, page.app);
  assert.equal(tabWidthOf(page), '300px');
  w.run(w.repo('added-repo'), '20261230-000000-added', { status: 'completed' });
  await redrawn(page, '.tabs', 'ドラッグ中の描き直し');
  assert.equal(bar().getAttribute('aria-valuenow'), '300');
  send('mousemove', { clientX: 5000 }, page.app);
  assert.equal(tabWidthOf(page), '600px');
  send('mousemove', { clientX: 0 }, page.app);
  assert.equal(tabWidthOf(page), '216px');
  send('mousemove', { clientX: 260 }, page.app);
  assert.deepEqual(calls, []);
  send('mouseup', {}, page.app);
  assert.deepEqual(calls, [['set', 'tabW', '260']]);
  send('mousemove', { clientX: 400 }, page.app);
  assert.equal(tabWidthOf(page), '260px', '離した後も幅が変わる');
});

test('左のタブの幅は、バーを選んで ← / → でも変えられ、描き直してもフォーカスが残る。Enter とダブルクリックで既定に戻す', async (t) => {
  const { w, page, calls, bar, send } = await openResizable(t);
  assert.equal(bar().getAttribute('role'), 'separator');
  bar().focus();
  assert.equal(send('keydown', { key: 'ArrowRight' }).defaultPrevented, true);
  assert.equal(tabWidthOf(page), '236px');
  assert.deepEqual(calls.at(-1), ['set', 'tabW', '236']);
  assert.equal(send('keydown', { key: 'ArrowLeft', altKey: true }).defaultPrevented, false);
  assert.equal(tabWidthOf(page), '236px');
  w.run(w.repo('added-repo'), '20261230-000000-added', { status: 'completed' });
  await redrawn(page, '.tabs', '描き直し');
  assert.equal(page.document.activeElement.id, 'tabrz');
  for (const [type, init] of [['keydown', { key: 'Enter' }], ['dblclick', {}]]) {
    send('keydown', { key: 'ArrowRight' });
    send(type, init);
    assert.equal(tabWidthOf(page), '216px', type);
    assert.deepEqual(calls.at(-1), ['remove', 'tabW'], type);
  }
});

test('左のタブの幅のバーは、画面の幅の半分で止まった、画面に出ている幅を読み上げる（最初の描画・幅の変更・描き直しのどれでも）', async (t) => {
  const { w, page, bar } = await openResizable(t, '600');
  const spoken = () => [bar().getAttribute('aria-valuenow'), bar().getAttribute('aria-valuetext')];
  assert.deepEqual(spoken(), ['600', '600px']);
  page.ctx.innerWidth = 760;
  page.resize();
  assert.deepEqual(spoken(), ['380', '380px']);
  w.run(w.repo('added-repo'), '20261230-000000-added', { status: 'completed' });
  await redrawn(page, '.tabs', '描き直し');
  assert.deepEqual(spoken(), ['380', '380px']);
  page.ctx.innerWidth = 1400;
  page.resize();
  assert.deepEqual([spoken(), tabWidthOf(page)], [['600', '600px'], '600px']);
});

test('画面の幅の半分で止まっているとき、左のタブの幅を広げる操作では保存済みの広い幅を縮めない。狭める操作では縮めて保存する', async (t) => {
  const { page, calls, send } = await openResizable(t, '600');
  page.ctx.innerWidth = 760;
  page.resize();
  send('keydown', { key: 'ArrowRight' });
  send('mousedown', { clientX: 380 });
  send('mousemove', { clientX: 450 }, page.app);
  send('mouseup', {}, page.app);
  send('mousedown', { clientX: 380 });
  send('mousemove', { clientX: 300 }, page.app);
  assert.equal(tabWidthOf(page), '300px');
  send('mousemove', { clientX: 380 }, page.app); // 押したときの幅に戻して離す
  send('mouseup', {}, page.app);
  assert.deepEqual([tabWidthOf(page), calls], ['600px', []]);
  send('keydown', { key: 'ArrowLeft' });
  send('mousedown', { clientX: 360 });
  send('mousemove', { clientX: 300 }, page.app);
  send('mouseup', {}, page.app);
  assert.deepEqual([tabWidthOf(page), calls], ['300px', [['set', 'tabW', '360'], ['set', 'tabW', '300']]]);
});

test('左のタブの幅のドラッグ中に画面の幅が広がっても、押した位置を通るときに保存済みの広い幅へ跳ねない', async (t) => {
  const { page, calls, send } = await openResizable(t, '600');
  page.ctx.innerWidth = 760;
  page.resize();
  send('mousedown', { clientX: 380 });
  send('mousemove', { clientX: 300 }, page.app);
  page.ctx.innerWidth = 1400;
  page.resize();
  for (const x of [379, 380, 381]) {
    send('mousemove', { clientX: x }, page.app);
    assert.equal(tabWidthOf(page), x + 'px');
  }
  send('mouseup', {}, page.app);
  assert.deepEqual(calls, [['set', 'tabW', '381']]);
});

test('左のタブの幅のドラッグは、mouseup が届かなくても、ボタンを離して動かすと終わって保存する', async (t) => {
  const { page, calls, send } = await openResizable(t);
  send('mousedown', { clientX: 216 });
  send('mousemove', { clientX: 300, buttons: 1 }, page.app);
  send('mousemove', { clientX: 400, buttons: 0 }, page.app);
  send('mousemove', { clientX: 500, buttons: 1 }, page.app);
  assert.deepEqual([tabWidthOf(page), calls], ['300px', [['set', 'tabW', '300']]]);
});

test('保存済みの左のタブの幅は 216〜600 に収めて使い、読めない値なら既定にする', async (t) => {
  for (const [saved, expected] of [['320', '320px'], ['5000', '600px'], ['10', '216px'], ['abc', '216px']]) {
    const { page } = await openResizable(t, saved);
    assert.equal(tabWidthOf(page), expected, '保存値 ' + saved);
  }
});
