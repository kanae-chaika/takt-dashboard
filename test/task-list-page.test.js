// 実行: node --test test/task-list-page.test.js
// タスクの一覧のページ（/。Issue #57）: URL ごとに開くページ、ヘッダーの絞り込みと件数、タイル・マネージャーの枠・ゴールの枠の中身、たたみ方、
// 2秒ごとの再描画で絞り込み・開いた状態・スクロール位置が消えないこと、?demo=1 で実名が残らないこと。
// テストごとに一時ディレクトリへ takt のファイルを置いて bin/takt-dashboard を起動し（task-list-world.js）、/ の HTML の <script> を node:vm で動かす。
// document は fake-dom.js の FakeDocument。一覧のデータは起動中のサーバーから取り、再描画のテストは、置いたファイルを書き換えてから 2秒ごとの処理（setInterval に渡された関数）を呼ぶ。
// 画面の要素は次のクラスで探す（実装はこのクラスを付ける）:
//   .tile  タイル 1枚（run があるタイルは <a href="/?run=…">）   .goal  ゴールの枠   .mgr  マネージャーの枠   .badge  状態のバッジ（いまの画面と同じクラス）
// 絞り込みは <header> の中の <button>。たたみの行（「ほか N件を表示」など）は文言で探す。
// レイアウトは計算しないので、枠の線・点線・行の切り方は確かめない（カラムの幅は、枚数を決める関数を直接呼んで確かめる）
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

// / の HTML を読み込んだ 1枚のページ。search は URL の ? 以降（'?run=…'・'?demo=1'）。
// failFetch(u) が true を返す取得は失敗させる（ページの script が最初に取るものから効くよう、script を動かす前に渡す。後から page.failFetch を差し替えてもよい）
async function openPage(w, search = '', { failFetch = () => false } = {}) {
  const html = await (await fetch(w.server.base + '/')).text();
  const document = new FakeDocument(html.match(/<body>([\s\S]*?)<script>/)[1]);
  const page = { document, fetched: [], urls: [], intervals: [], scrolls: [], resizes: [], resize: () => page.resizes.forEach((fn) => fn()), onScroll: [], scroll: () => page.onScroll.forEach((fn) => fn()), onBlur: [], blur: () => page.onBlur.forEach((fn) => fn()), failFetch };
  const ctx = {
    document, console, URLSearchParams, CSS: { escape: cssEscape },
    location: { search, pathname: '/' }, history: { replaceState: (a, b, u) => { page.urls.push(u); } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: (u) => { page.fetched.push(u); return page.failFetch(u) ? Promise.reject(new Error('取得の失敗（テスト）')) : fetch(w.server.base + u); },
    // 2秒ごとの処理は、テストが page.intervals の関数を呼んで進める
    setInterval: (fn) => { page.intervals.push(fn); return page.intervals.length; }, clearInterval() {}, setTimeout, clearTimeout,
    innerWidth: 1400, innerHeight: 900, scrollY: 0, scrollTo: (...a) => { page.scrolls.push(a); }, addEventListener: (type, fn) => { if (type === 'resize') page.resizes.push(fn); if (type === 'scroll') page.onScroll.push(fn); if (type === 'blur') page.onBlur.push(fn); }, removeEventListener() {},
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  document.ctx = ctx;
  page.ctx = ctx;
  page.app = document.getElementById('app');
  new vm.Script(html.match(/<script>([\s\S]*)<\/script>/)[1], { filename: 'takt-dashboard-browser.js' }).runInContext(ctx);
  return page;
}
// 一覧のページを開き、最初の描画（タイルか枠が出る）を待つ
async function openList(w, search = '') {
  const page = await openPage(w, search);
  await waitFor(() => page.app.querySelector('.tile, .goal, .mgr'), '一覧の最初の描画');
  return page;
}
// 2秒ごとの処理を 1回進め、cond が成り立つ（描き直された）のを待つ
async function tick(page, cond, what) {
  for (const fn of page.intervals) fn();
  await waitFor(cond, what);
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
const tiles = (root) => shown(root, '.tile');
// タイル・枠の中の吹き出しの文言（data-tip。タイトル・目的の全文はここに出る）
const titlesIn = (el) => [el, ...el.descendants()].filter((x) => x.hasAttribute('data-tip')).map((x) => x.getAttribute('data-tip'));
const tilesTitled = (root, label) => tiles(root).filter((x) => titlesIn(x).includes(label));
const tileTitled = (root, label) => { const hits = tilesTitled(root, label); assert.equal(hits.length, 1, '「' + label + '」のタイルが 1枚でない（' + hits.length + '枚）'); return hits[0]; };
// known のうち、出ているタイルのタイトル（出ている順）
const shownLabels = (root, known) => tiles(root).map((x) => known.find((l) => titlesIn(x).includes(l)) ?? '(不明なタイル: ' + textOf(x) + ')');
// タイルが開く run の runDir。リンクでなければ null
function runOfTile(tile) {
  const a = tile.localName === 'a' ? tile : tile.querySelector('a');
  if (!a || !a.hasAttribute('href')) return null;
  const href = a.getAttribute('href');
  assert.ok(href.startsWith('/?'), 'タイルのリンク先が /?run=… でない: ' + href);
  return new URLSearchParams(href.slice(1)).get('run');
}
const tileOfRun = (root, runDir) => tiles(root).find((x) => runOfTile(x) === runDir) ?? null;
const goalFrames = (root) => shown(root, '.goal');
const goalFrame = (root, objective) => { const hits = goalFrames(root).filter((g) => titlesIn(g).includes(objective)); assert.equal(hits.length, 1, '目的「' + objective + '」のゴールの枠が 1つでない（' + hits.length + '）'); return hits[0]; };
const mgrFrame = (root, name) => { const hits = shown(root, '.mgr').filter((m) => has(m, name)); assert.equal(hits.length, 1, '「' + name + '」のマネージャーの枠が 1つでない（' + hits.length + '）'); return hits[0]; };
// 文言が text と同じ、出ている要素のうち一番内側のもの（押す対象）。無ければ null
const byText = (root, text) => root.descendants().filter((x) => isShown(x) && textOf(x) === text).at(-1) ?? null;
function press(root, text) {
  const el = byText(root, text);
  assert.ok(el, '「' + text + '」が出ていない');
  el.click();
}
// ヘッダーの絞り込みのボタン（文言は「失敗 4」のように、状態の名前と件数）。出ていなければ null
const FILTERS = ['すべて', '待機中', '実行中', '失敗', '完了'];
const filterButton = (page, label) => shown(page.document.querySelector('header'), 'button').find((b) => new RegExp('^' + label + '\\D*\\d+$').test(textOf(b))) ?? null;
const filterCount = (page, label) => { const b = filterButton(page, label); return b ? Number(textOf(b).match(/(\d+)$/)[1]) : null; };

// ---------- 標準の一覧 ----------
// ワークスペース（alpha + beta）のマネージャーと、どのワークスペースにも入らない gamma のマネージャー、バラのタスク。
// タイルは 11枚: 待機中 2・実行中 1・失敗 4（failed・pr_failed・中断・エントリの無い failed の run）・完了 4（うち 1枚は completed のゴールの中）
const OBJ = { ga: 'ログイン画面を作り直す', gb: 'API を分ける', gbDone: '終わった目的', gg: '検索を速くする' };
const PR_URL = 'https://github.com/example/alpha/pull/12';
const DONE_START = day(10, '05:02:00'), DONE_END = day(10, '05:20:00'); // 所要 18分
async function standardWorld(t) {
  const w = createWorld(t);
  const alpha = w.repo('alpha'), beta = w.repo('beta'), gamma = w.repo('gamma');
  w.workspace(WS_ID, { id: WS_ID, name: 'alpha + beta', repositoryDirectories: [alpha, beta] });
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
const LABELS = ['A 待機', 'A 実行', 'A 完了', 'B 失敗', 'B 済', 'G pr', 'バラ 待機', 'バラ 完了', 'バラ 中断', 'バラ run なし', 'direct-run'];
const FAILED_LABELS = ['B 失敗', 'G pr', 'バラ 中断', 'direct-run'];

// ---------- URL ----------

test('/ を ?run= なしで開くと、/api/tasks を取ってタスクの一覧を描く（/api/state は run のプルダウンのために開いたときに 1回だけ取り、2秒ごとには取らない。run の詳細は描かない）', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  assert.ok(page.fetched.some((u) => u.startsWith('/api/tasks')), '/api/tasks を取っていない: ' + page.fetched.join(' '));
  await waitFor(() => isShown(page.document.getElementById('runsel')), 'run のプルダウンの表示');
  const tasksCount = page.fetched.filter((u) => u.startsWith('/api/tasks')).length;
  await tick(page, () => page.fetched.filter((u) => u.startsWith('/api/tasks')).length > tasksCount, '2秒ごとの取得');
  assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/state')), ['/api/state']);
  assert.ok(tiles(page.app).length > 0);
  assert.equal(page.document.getElementById('tl'), null);
});

test('タイルのリンク先（/?run=<runDir>）を開くと、今と同じく、その run の詳細を /api/state から描く（一覧は描かない。/api/tasks はヘッダーの件数のために 1回だけ取る）', async (t) => {
  const { w, runs } = await standardWorld(t);
  const list = await openList(w);
  const a = tileTitled(list.app, 'A 完了');
  assert.equal(runOfTile(a), runs.aDone);
  const href = (a.localName === 'a' ? a : a.querySelector('a')).getAttribute('href');
  const page = await openPage(w, href.slice(1));
  await waitFor(() => page.document.querySelector('#tl table'), 'run の詳細の描画');
  assert.ok(page.fetched.some((u) => u.startsWith('/api/state?run=' + encodeURIComponent(runs.aDone))), page.fetched.join(' '));
  await tick(page, () => page.fetched.filter((u) => u.startsWith('/api/state')).length >= 2, '2秒ごとの取得');
  assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/tasks')), ['/api/tasks']);
  assert.deepEqual(tiles(page.app), []);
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

test('一覧のヘッダーは、run のドロップダウン、絞り込み「すべて」「待機中」「実行中」「失敗」「完了」と、たたんだ分を含む件数、「最終更新」を出す', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  await waitFor(() => isShown(page.document.getElementById('runsel')), 'run のドロップダウンの表示');
  assert.deepEqual(Object.fromEntries(FILTERS.map((l) => [l, filterCount(page, l)])), { 'すべて': 11, '待機中': 2, '実行中': 1, '失敗': 4, '完了': 4 });
  // 完了の 4件のうち 1件は completed のゴールの中で、最初は出ていない
  assert.equal(tiles(page.app).length, 10);
  assert.ok(has(page.document.getElementById('upd'), /最終更新/), textOf(page.document.getElementById('upd')));
});

test('run の詳細のヘッダーにも、一覧と同じ絞り込みと件数を出し（どれも選んでいない）、run のドロップダウンと「直近の run」も出す。絞り込みを押すと、その絞り込みで一覧を開く', async (t) => {
  const { w, runs } = await standardWorld(t);
  const page = await openPage(w, '?run=' + encodeURIComponent(runs.aDone));
  await waitFor(() => page.document.querySelector('#tl table'), 'run の詳細の描画');
  await waitFor(() => filterButton(page, '失敗'), '絞り込みの表示');
  assert.deepEqual(Object.fromEntries(FILTERS.map((l) => [l, filterCount(page, l)])), { 'すべて': 11, '待機中': 2, '実行中': 1, '失敗': 4, '完了': 4 });
  assert.deepEqual(FILTERS.map((l) => filterButton(page, l).getAttribute('aria-pressed')), FILTERS.map(() => 'false'));
  assert.equal(isShown(page.document.getElementById('runsel')), true);
  assert.equal(isShown(page.document.getElementById('latest')), true);
  filterButton(page, '失敗').click();
  assert.equal(page.ctx.location.href, '/?filter=failed');
  filterButton(page, 'すべて').click();
  assert.equal(page.ctx.location.href, '/');
});

test('run の詳細のヘッダーの絞り込みは、開いたときの取得に失敗しても、2秒後に取り直して出す', async (t) => {
  const { w, runs } = await standardWorld(t);
  let isTasksDown = true;
  const page = await openPage(w, '?run=' + encodeURIComponent(runs.aDone), { failFetch: (u) => isTasksDown && u.startsWith('/api/tasks') });
  await waitFor(() => page.fetched.some((u) => u.startsWith('/api/tasks')), '絞り込みの最初の取得');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(isShown(page.document.getElementById('filters')), false, '取れていないうちは出さない');
  isTasksDown = false;
  await waitFor(() => filterButton(page, '失敗'), '取り直した絞り込みの表示');
  assert.equal(filterCount(page, '失敗'), 4);
});

test('一覧を ?filter= 付きで開くと、その絞り込みで描く。絞り込みを選び直すと、URL の ?filter= も書き換える（「すべて」は / ）', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w, '?filter=failed');
  assert.equal(filterButton(page, '失敗').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(shownLabels(page.app, LABELS).sort(), [...FAILED_LABELS].sort());
  filterButton(page, '完了').click();
  assert.equal(page.urls.at(-1), '/?filter=completed');
  filterButton(page, 'すべて').click();
  assert.equal(page.urls.at(-1), '/');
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
  await waitFor(() => page.app.querySelector('.tile'), '一覧の最初の描画');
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

test('絞り込みを選ぶと、その状態のタイルだけを出し、「すべて」で元に戻る', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  filterButton(page, '失敗').click();
  await waitFor(() => tiles(page.app).length === FAILED_LABELS.length, '「失敗」の絞り込み');
  assert.deepEqual(shownLabels(page.app, LABELS).sort(), [...FAILED_LABELS].sort());
  filterButton(page, 'すべて').click();
  await waitFor(() => tiles(page.app).length === 10, '「すべて」の絞り込み');
});

// ---------- タイル ----------

test('タイルは、状態のバッジ（待機中・実行中・完了・失敗・中断。pr_failed は値のまま）を出し、タイトルの全文を吹き出し（data-tip）に出す', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  const badges = Object.fromEntries(['A 待機', 'A 実行', 'A 完了', 'B 失敗', 'バラ 中断', 'G pr'].map((l) => [l, textOf(tileTitled(page.app, l).querySelector('.badge'))]));
  assert.deepEqual(badges, { 'A 待機': '待機中', 'A 実行': '実行中', 'A 完了': '完了', 'B 失敗': '失敗', 'バラ 中断': '中断', 'G pr': 'pr_failed' });
  // タイトルは文字としても出ている
  assert.ok(has(tileTitled(page.app, 'A 完了'), 'A 完了'));
  // tasks.yaml にエントリが無い run のタイトルは、slug から日時を外したもの
  assert.ok(has(tileTitled(page.app, 'direct-run'), 'direct-run'));
});

test('タイルの補足は、待機中が追加した日時、実行中がいまの step と経過時間、終わったものが開始日時と所要時間。バラのタイルは先頭にリポジトリ名を付ける', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  assert.ok(has(tileTitled(page.app, 'A 待機'), localAt(day(11)) + ' に追加'), textOf(tileTitled(page.app, 'A 待機')));
  assert.ok(has(tileTitled(page.app, 'A 実行'), /implement\s*·\s*\d+分経過/), textOf(tileTitled(page.app, 'A 実行')));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const doneSub = esc(localAt(DONE_START)) + '\\s*·\\s*18分';
  assert.ok(has(tileTitled(page.app, 'A 完了'), new RegExp(doneSub)), textOf(tileTitled(page.app, 'A 完了')));
  assert.ok(has(tileTitled(page.app, 'バラ 完了'), new RegExp('alpha.*' + doneSub)), textOf(tileTitled(page.app, 'バラ 完了')));
  assert.ok(has(tileTitled(page.app, 'バラ 待機'), new RegExp('alpha.*' + esc(localAt(day(11))) + ' に追加')), textOf(tileTitled(page.app, 'バラ 待機')));
});

test('run があるタイルは /?run=<runDir> へのリンクで、待機中のタイルと run が見つからないタイルはリンクにしない', async (t) => {
  const { w, runs } = await standardWorld(t);
  const page = await openList(w);
  assert.equal(runOfTile(tileTitled(page.app, 'A 完了')), runs.aDone);
  assert.equal(runOfTile(tileTitled(page.app, 'バラ 完了')), runs.looseDone);
  assert.equal(runOfTile(tileTitled(page.app, 'direct-run')), runs.direct);
  assert.equal(runOfTile(tileTitled(page.app, 'A 待機')), null);
  assert.equal(runOfTile(tileTitled(page.app, 'バラ 待機')), null);
  assert.equal(runOfTile(tileTitled(page.app, 'バラ run なし')), null);
});

// ---------- マネージャーの枠・ゴールの枠 ----------

test('マネージャーの枠は、ワークスペースごと・リポジトリごとに 1つで、見出しに名前（ワークスペースは name、それ以外はリポジトリ名）とゴールの状態ごとの数を出す', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  assert.equal(shown(page.app, '.mgr').length, 2);
  const ws = mgrFrame(page.app, 'alpha + beta');
  assert.ok(has(ws, /進行中\s*1/), textOf(ws));
  assert.ok(has(ws, /マージ待ち\s*1/), textOf(ws));
  const own = mgrFrame(page.app, 'gamma');
  assert.ok(has(own, /進行中\s*1/), textOf(own));
  assert.equal(goalFrames(ws).length, 2); // completed のゴールは出さない
  assert.equal(goalFrames(own).length, 1);
});

test('ゴールの枠の見出しは、目的（全文は吹き出し（data-tip））・状態（進行中・マージ待ち）・リポジトリ名・「完了した数 / タスクの数」・PR の番号のリンクを出す', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  const ga = goalFrame(page.app, OBJ.ga);
  assert.ok(has(ga, OBJ.ga));
  assert.ok(has(ga, '進行中'));
  assert.ok(has(ga, 'alpha'));
  assert.ok(has(ga, /(?<![\d/])1\s*\/\s*3(?![\d/])/), textOf(ga));
  const pr = ga.querySelectorAll('a').filter((a) => a.getAttribute('href') === PR_URL);
  assert.equal(pr.length, 1);
  assert.equal(textOf(pr[0]), '#12');
  assert.deepEqual(shownLabels(ga, LABELS), ['A 待機', 'A 実行', 'A 完了']);
  const gb = goalFrame(page.app, OBJ.gb);
  assert.ok(has(gb, 'マージ待ち'));
  assert.ok(has(gb, 'beta'));
  assert.ok(has(gb, /(?<![\d/])0\s*\/\s*1(?![\d/])/), textOf(gb));
});

test('executionStatus が paused のゴールは「一時停止」を出し、active のゴールは「一時停止」も「中止」も出さない', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  const flags = (objective) => ['一時停止', '中止'].filter((s) => has(goalFrame(page.app, objective), s));
  assert.deepEqual(flags(OBJ.gb), ['一時停止']);
  assert.deepEqual(flags(OBJ.ga), []);
});

// 中止したゴール（executionStatus が aborted）。takt 0.79.0 の isGoalFinished（dist/infra/goals/activity.js）は、status が completed か executionStatus が aborted のゴールを終わったゴールとする。
// 1つのリポジトリに、マージ待ちで中止・進行中で中止・進行中・マージ待ちで一時停止・完了のゴールを 1つずつ置く
const ABORT_OBJ = { mergeAborted: 'マージ待ちで中止', createdAborted: '進行中で中止', active: '進行中のまま', paused: '一時停止のまま', completed: '完了したゴール' };
async function abortedGoalWorld(t) {
  const w = createWorld(t);
  const repo = w.repo('m1');
  w.goal(repo, uuid('1'), { objective: ABORT_OBJ.mergeAborted, status: 'awaiting_merge', executionStatus: 'aborted' });
  w.goal(repo, uuid('2'), { objective: ABORT_OBJ.createdAborted, executionStatus: 'aborted' });
  w.goal(repo, uuid('3'), { objective: ABORT_OBJ.active });
  w.goal(repo, uuid('4'), { objective: ABORT_OBJ.paused, status: 'awaiting_merge', executionStatus: 'paused' });
  w.goal(repo, uuid('5'), { objective: ABORT_OBJ.completed, status: 'completed' });
  await w.start();
  return w;
}
const abortObjectivesIn = (frame) => Object.values(ABORT_OBJ).filter((o) => goalFrames(frame).some((g) => titlesIn(g).includes(o))).sort();
// ゴールの枠の見出しの印（タイルの中のバッジは除く）。[文言, class]
const goalBadges = (frame) => frame.querySelectorAll('.badge').filter((b) => !b.closest('.tile')).map((b) => [textOf(b), b.getAttribute('class')]);

test('中止したゴールは、status が created でも awaiting_merge でも、completed のゴールと一緒に「終了したゴール N件」にたたむ。一時停止のゴールはたたまない', async (t) => {
  const w = await abortedGoalWorld(t);
  const page = await openList(w);
  assert.deepEqual(abortObjectivesIn(mgrFrame(page.app, 'm1')), [ABORT_OBJ.active, ABORT_OBJ.paused].sort());
  press(mgrFrame(page.app, 'm1'), '終了したゴール 3件');
  await waitFor(() => abortObjectivesIn(mgrFrame(page.app, 'm1')).length === 5, '終了したゴールの表示');
  assert.deepEqual(abortObjectivesIn(mgrFrame(page.app, 'm1')), Object.values(ABORT_OBJ).sort());
});

test('中止したゴールでも、実行中のタスクが残っているあいだはたたまない（takt の中止は実行中のタスクを止めないため）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('m1');
  const G = uuid('1');
  w.goal(repo, G, { objective: ABORT_OBJ.mergeAborted, status: 'awaiting_merge', executionStatus: 'aborted' });
  w.startedTask(repo, { name: 'ab-running', summary: '中止後も実行中', goal_id: G, status: 'running', owner_pid: process.pid, runs: [{ slug: '20261212-000000-ab-running', status: 'running', currentStep: 'implement', startTime: day(12) }] });
  await w.start();
  const page = await openList(w);
  assert.deepEqual(abortObjectivesIn(mgrFrame(page.app, 'm1')), [ABORT_OBJ.mergeAborted]);
  assert.equal(mgrFrame(page.app, 'm1').querySelector('.mdone'), null, '「終了したゴール」のボタンを出さない');
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.mergeAborted)), [['中止', 'badge g-aborted']]);
});

test('中止したゴールの枠の印は「中止」（class は g-aborted）だけで、status の印は出さない。一時停止のゴールは status の印と「一時停止」の両方を出す', async (t) => {
  const w = await abortedGoalWorld(t);
  const page = await openList(w);
  press(mgrFrame(page.app, 'm1'), '終了したゴール 3件');
  await waitFor(() => goalFrames(page.app).length === 5, '終了したゴールの表示');
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.mergeAborted)), [['中止', 'badge g-aborted']]);
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.createdAborted)), [['中止', 'badge g-aborted']]);
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.paused)), [['マージ待ち', 'badge g-awaiting_merge'], ['一時停止', 'badge g-paused']]);
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.active)), [['進行中', 'badge g-created']]);
  assert.deepEqual(goalBadges(goalFrame(page.app, ABORT_OBJ.completed)), [['完了', 'badge g-completed']]);
});

test('マネージャーの枠の見出しの件数は、中止したゴールを「中止 N」として数え、進行中・マージ待ちには数えない', async (t) => {
  const w = await abortedGoalWorld(t);
  const page = await openList(w);
  // 件数の行（「進行中 1 · マージ待ち 1」のような文字だけの要素）。並び順は確かめない
  const COUNT_ITEM = '(?:進行中|マージ待ち|完了|中止) \\d+';
  const countLine = new RegExp('^' + COUNT_ITEM + '(?: · ' + COUNT_ITEM + ')*$');
  const lines = mgrFrame(page.app, 'm1').descendants().filter((x) => countLine.test(textOf(x))).map(textOf);
  assert.equal(lines.length, 1, '件数の行が 1つでない: ' + JSON.stringify(lines));
  assert.deepEqual(lines[0].split(' · ').sort(), ['進行中 1', 'マージ待ち 1', '完了 1', '中止 2'].sort());
});

test('goal.json が無いゴールは goal_id を見出しにした枠になり、pullRequest の URL が http(s) でないゴールは PR をリンクにしない', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  const NO_FILE = uuid('5'), BAD_PR = uuid('6');
  w.pendingTask(alpha, { name: 'orphan', summary: '孤立', goal_id: NO_FILE });
  w.goal(alpha, BAD_PR, { objective: 'URL が変', pullRequest: { number: 7, url: 'javascript:alert(1)' } });
  w.pendingTask(alpha, { name: 'bad-pr', summary: 'PR が変', goal_id: BAD_PR });
  await w.start();
  const page = await openList(w);
  const orphan = goalFrames(page.app).filter((g) => has(g, NO_FILE));
  assert.equal(orphan.length, 1);
  assert.deepEqual(shownLabels(orphan[0], ['孤立', 'PR が変']), ['孤立']);
  assert.deepEqual(shownLabels(goalFrame(page.app, 'URL が変'), ['孤立', 'PR が変']), ['PR が変']);
  assert.deepEqual(page.app.querySelectorAll('a').map((a) => a.getAttribute('href') ?? '').filter((h) => !/^(\/\?|https?:\/\/)/.test(h)), []);
});

// ---------- 配置 ----------

test('マネージャーの枠とバラのタイルの両方があるときは、節の見出し「マネージャーのタスク」「バラのタスク」を出し、絞り込みで片方が 0件になったらその節の見出しを出さない', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.goal(alpha, uuid('1'), { objective: '目的' });
  w.pendingTask(alpha, { name: 'g-waiting', summary: 'ゴールの待機', goal_id: uuid('1') });
  w.startedTask(alpha, { name: 'l-done', summary: 'バラの完了', runs: [{ slug: '20261201-000000-l-done' }] });
  await w.start();
  const page = await openList(w);
  const headings = () => ['マネージャーのタスク', 'バラのタスク'].filter((h) => has(page.app, h));
  assert.deepEqual(headings(), ['マネージャーのタスク', 'バラのタスク']);
  filterButton(page, '待機中').click(); // 待機中はゴールの中だけ
  await waitFor(() => tiles(page.app).length === 1, '「待機中」の絞り込み');
  assert.deepEqual(headings(), ['マネージャーのタスク']);
  filterButton(page, '完了').click(); // 完了はバラだけ
  await waitFor(() => tilesTitled(page.app, 'バラの完了').length === 1, '「完了」の絞り込み');
  assert.deepEqual(headings(), ['バラのタスク']);
  assert.deepEqual(shown(page.app, '.mgr'), []);
});

// 節の見出しのボタン（文字が text のもの）。見出しがボタンでなければ null
const colButton = (page, text) => shown(page.app, 'h2 button').find((b) => textOf(b) === text) ?? null;
const pressedOf = (page) => shown(page.app, 'h2 button').map((b) => [textOf(b), b.getAttribute('aria-pressed')]);

test('節の見出しはボタンで、押すとその欄だけを出す。片方だけのときは隠した欄の見出しと「両方を表示」も並べ、隠した欄の見出しを押すとそちらに切り替わり、出している欄の見出しを押すと両方に戻る。2秒ごとの再描画でも消えない', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.goal(alpha, uuid('1'), { objective: '目的' });
  w.pendingTask(alpha, { name: 'g-waiting', summary: 'ゴールの待機', goal_id: uuid('1') });
  w.startedTask(alpha, { name: 'l-done', summary: 'バラの完了', runs: [{ slug: '20261201-000000-l-done' }] });
  await w.start();
  const page = await openList(w);
  const KNOWN = ['ゴールの待機', 'バラの完了', 'new-loose'];
  assert.deepEqual(pressedOf(page), [['マネージャーのタスク', 'false'], ['バラのタスク', 'false']]);
  colButton(page, 'マネージャーのタスク').click();
  await waitFor(() => shownLabels(page.app, KNOWN).join() === 'ゴールの待機', '「マネージャーのタスク」だけの表示');
  assert.deepEqual(pressedOf(page), [['マネージャーのタスク', 'true'], ['バラのタスク', 'false'], ['両方を表示', null]]);
  assert.equal(colButton(page, 'バラのタスク').getAttribute('class'), 'off');
  assert.equal(page.app.querySelectorAll('.list.two').length, 0, '1カラムになっていない');
  // 応答が変わって描き直されても、選んだ欄のまま
  w.run(alpha, '20261211-000000-new-loose', { startTime: day(11) });
  await tick(page, () => filterCount(page, 'すべて') === 3, '応答が変わった後の描き直し');
  assert.deepEqual(shownLabels(page.app, KNOWN), ['ゴールの待機']);
  // 隠した欄の見出しを押すと、そちらだけに切り替わる
  colButton(page, 'バラのタスク').click();
  await waitFor(() => shownLabels(page.app, KNOWN).join() === 'new-loose,バラの完了', '「バラのタスク」だけの表示');
  assert.deepEqual(shown(page.app, '.mgr'), []);
  assert.deepEqual(pressedOf(page), [['マネージャーのタスク', 'false'], ['バラのタスク', 'true'], ['両方を表示', null]]);
  // 出している欄の見出しを押すと、両方に戻る
  colButton(page, 'バラのタスク').click();
  await waitFor(() => tiles(page.app).length === 3, '両方の表示');
  assert.deepEqual(pressedOf(page), [['マネージャーのタスク', 'false'], ['バラのタスク', 'false']]);
});

test('片方の欄だけのときに「両方を表示」を押すと、両方の欄に戻り、フォーカスは出していた欄の見出しに移る', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.goal(alpha, uuid('1'), { objective: '目的' });
  w.pendingTask(alpha, { name: 'g-waiting', summary: 'ゴールの待機', goal_id: uuid('1') });
  w.startedTask(alpha, { name: 'l-done', summary: 'バラの完了', runs: [{ slug: '20261201-000000-l-done' }] });
  await w.start();
  const page = await openList(w);
  colButton(page, 'バラのタスク').click();
  await waitFor(() => shown(page.app, '.mgr').length === 0, '「バラのタスク」だけの表示');
  const all = colButton(page, '両方を表示');
  all.focus();
  all.click();
  await waitFor(() => tiles(page.app).length === 2, '両方の表示');
  assert.deepEqual(pressedOf(page), [['マネージャーのタスク', 'false'], ['バラのタスク', 'false']]);
  assert.equal(textOf(page.document.activeElement), 'バラのタスク');
});

test('絞り込みで片方の欄が 0件のときは、見出しをボタンにせず、見出しで選んだ欄にかかわらず、ある方の欄を出す', async (t) => {
  const w = createWorld(t);
  const alpha = w.repo('alpha');
  w.goal(alpha, uuid('1'), { objective: '目的' });
  w.pendingTask(alpha, { name: 'g-waiting', summary: 'ゴールの待機', goal_id: uuid('1') });
  w.startedTask(alpha, { name: 'l-done', summary: 'バラの完了', runs: [{ slug: '20261201-000000-l-done' }] });
  await w.start();
  const page = await openList(w);
  colButton(page, 'バラのタスク').click();
  await waitFor(() => shown(page.app, '.mgr').length === 0, '「バラのタスク」だけの表示');
  filterButton(page, '待機中').click(); // 待機中はゴールの中だけ
  await waitFor(() => tilesTitled(page.app, 'ゴールの待機').length === 1, '「待機中」の絞り込み');
  assert.deepEqual(pressedOf(page), []);
  assert.ok(has(page.app, 'マネージャーのタスク'));
  // 両方の欄がある絞り込みに戻すと、選んだ欄（バラだけ）に戻る
  filterButton(page, 'すべて').click();
  await waitFor(() => shown(page.app, '.mgr').length === 0 && tilesTitled(page.app, 'バラの完了').length === 1, '「すべて」に戻した表示');
});

// ---------- たたみ方 ----------

// ゴール 1つに、待機中 1・実行中 1・終わったタスク 5（終わった時刻が新しい順に F1 完了・F5 完了・F4 失敗・F3 完了・F2 完了。F1 は開始が一番古い）。
// F5 はやり直したタスクで、古い run（失敗）の開始・終わった時刻は F4 より新しい
const FOLD_OBJ = 'たたむゴール';
const FOLD_LABELS = ['F 待機', 'F 実行', 'F1 完了', 'F5 完了', 'F4 失敗', 'F3 完了', 'F2 完了'];
function foldWorld(t) {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const G = uuid('1');
  w.goal(repo, G, { objective: FOLD_OBJ });
  w.startedTask(repo, { name: 'f1', summary: 'F1 完了', goal_id: G, runs: [{ slug: '20261206-000000-f1', startTime: day(6), endTime: day(11, '03:00:00'), updatedAt: day(11, '03:00:00') }] });
  w.startedTask(repo, { name: 'f2', summary: 'F2 完了', goal_id: G, runs: [{ slug: '20261207-000000-f2', startTime: day(7), endTime: day(8), updatedAt: day(8) }] });
  w.startedTask(repo, { name: 'f3', summary: 'F3 完了', goal_id: G, runs: [{ slug: '20261208-000000-f3', startTime: day(8), endTime: day(9), updatedAt: day(9) }] });
  w.startedTask(repo, { name: 'f4', summary: 'F4 失敗', goal_id: G, status: 'failed', runs: [{ slug: '20261209-000000-f4', status: 'failed', startTime: day(9), endTime: day(10, '08:00:00'), updatedAt: day(10, '08:00:00') }] });
  const [oldRun, newRun] = w.startedTask(repo, { name: 'f5', summary: 'F5 完了', goal_id: G, runs: [
    { slug: '20261210-090000-f5', status: 'failed', startTime: day(10, '09:00:00'), endTime: day(10, '09:30:00'), updatedAt: day(10, '09:30:00') },
    { slug: '20261210-100000-f5', startTime: day(10, '10:00:00'), endTime: day(10, '10:30:00'), updatedAt: day(10, '10:30:00') },
  ] }).runDirs;
  w.pendingTask(repo, { name: 'f-waiting', summary: 'F 待機', goal_id: G });
  w.startedTask(repo, { name: 'f-running', summary: 'F 実行', goal_id: G, status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-110000-f-running', status: 'running', startTime: day(10, '11:00:00') }] });
  return { w, oldRun, newRun };
}

test('ゴールの枠は、待機中・実行中をすべて出し、終わったタスクは終わった時刻が新しい 3件（失敗と完了を分けない）だけ出して、残りと古い run を「ほか N件を表示」にたたむ。押すと出る', async (t) => {
  const { w, oldRun, newRun } = foldWorld(t);
  await w.start();
  const page = await openList(w);
  const frame = () => goalFrame(page.app, FOLD_OBJ);
  // F1 は開始が一番古いが、終わったのが一番新しいので先頭
  assert.deepEqual(shownLabels(frame(), FOLD_LABELS), ['F 待機', 'F 実行', 'F1 完了', 'F5 完了', 'F4 失敗']);
  // やり直したタスクのタイルは新しい run を開く。古い run のタイルは、開始・終わった時刻が F4 より新しくても最初は出ない
  assert.equal(runOfTile(tileTitled(frame(), 'F5 完了')), newRun);
  assert.equal(tileOfRun(page.app, oldRun), null);
  // 古い run は「完了した数 / タスクの数」に数えない
  assert.ok(has(frame(), /(?<![\d/])4\s*\/\s*7(?![\d/])/), textOf(frame()));
  press(frame(), 'ほか 3件を表示');
  await waitFor(() => tiles(frame()).length === 8, 'たたんだ分の表示');
  assert.ok(tileOfRun(frame(), oldRun), '古い run のタイルが出ていない');
  assert.equal(tilesTitled(frame(), 'F3 完了').length, 1);
  assert.equal(tilesTitled(frame(), 'F2 完了').length, 1);
});

test('バラのタスクは、待機中をすべて出し、終わったタスクは新しい 20件だけ出して、残りを「すべて表示（ほか N件）」にたたむ。押すと出る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const runs = looseRuns(w, repo);
  w.pendingTask(repo, { name: 'waiting', summary: 'バラの待機' });
  await w.start();
  const page = await openList(w);
  assert.equal(tiles(page.app).length, 21);
  assert.equal(tilesTitled(page.app, 'バラの待機').length, 1);
  assert.deepEqual(runs.filter((r) => !tileOfRun(page.app, r)), runs.slice(0, 5), '出ていないのは、開始が古い 5件のはず');
  press(page.app, 'すべて表示（ほか 5件）');
  await waitFor(() => tiles(page.app).length === 26, 'たたんだ分の表示');
  assert.deepEqual(runs.filter((r) => !tileOfRun(page.app, r)), []);
});

// m1: マージ待ちのゴールと completed のゴール。m2: completed のゴールだけ
const DONE_OBJ = { m1Open: 'm1 のマージ待ち', m1Done: 'm1 の終わったゴール', m2Open: 'm2 の進行中', m2Done: 'm2 の終わったゴール' };
function doneGoalWorld(t, { hasM2Open }) {
  const w = createWorld(t);
  const m1 = w.repo('m1'), m2 = w.repo('m2');
  w.goal(m1, uuid('1'), { objective: DONE_OBJ.m1Open, status: 'awaiting_merge', createdAt: day(5) });
  w.goal(m1, uuid('2'), { objective: DONE_OBJ.m1Done, status: 'completed', createdAt: day(5) });
  w.startedTask(m1, { name: 'm1-done', summary: 'm1 の完了', goal_id: uuid('2'), runs: [{ slug: '20261201-000000-m1-done' }] });
  w.goal(m2, uuid('3'), { objective: DONE_OBJ.m2Done, status: 'completed', createdAt: day(1) });
  if (hasM2Open) w.goal(m2, uuid('4'), { objective: DONE_OBJ.m2Open, createdAt: day(1) });
  return { w, m2 };
}
const objectivesIn = (frame) => Object.values(DONE_OBJ).filter((o) => goalFrames(frame).some((g) => titlesIn(g).includes(o)));

test('completed のゴールは出さず、マネージャーの枠に「終了したゴール N件」の行を出す。マージ待ちのゴールはたたまない。押すと、そのマネージャーの終了したゴールが出る', async (t) => {
  const { w } = doneGoalWorld(t, { hasM2Open: false });
  await w.start();
  const page = await openList(w);
  assert.deepEqual(objectivesIn(mgrFrame(page.app, 'm1')), [DONE_OBJ.m1Open]);
  assert.ok(byText(mgrFrame(page.app, 'm1'), '終了したゴール 1件'));
  // ゴールがすべて completed のマネージャーは、見出しと「終了したゴール N件」だけの枠になる
  assert.deepEqual(objectivesIn(mgrFrame(page.app, 'm2')), []);
  assert.ok(byText(mgrFrame(page.app, 'm2'), '終了したゴール 1件'));
  press(mgrFrame(page.app, 'm1'), '終了したゴール 1件');
  await waitFor(() => objectivesIn(mgrFrame(page.app, 'm1')).length === 2, '終了したゴールの表示');
  assert.equal(tilesTitled(mgrFrame(page.app, 'm1'), 'm1 の完了').length, 1);
  assert.deepEqual(objectivesIn(mgrFrame(page.app, 'm2')), []);
  // 開いたら、開くボタンは消え、終了したゴールの下に「閉じる」が出る
  const m1 = mgrFrame(page.app, 'm1');
  assert.equal(byText(m1, '終了したゴール 1件'), null);
  const kids = m1.children.map((c) => c.className.split(/\s+/)[0]);
  assert.deepEqual(kids.slice(-2), ['goals', 'more']);
  assert.equal(m1.children.at(-1).textContent, '閉じる');
  press(m1, '閉じる');
  await waitFor(() => objectivesIn(mgrFrame(page.app, 'm1')).length === 1, '閉じた後の表示');
  assert.ok(byText(mgrFrame(page.app, 'm1'), '終了したゴール 1件'));
});

test('「終了したゴール」を開くと、終わったゴールは終わっていないゴールと同じ並びに続き、マネージャーの枠はその合計の数ぶんまで横に広がる（カラムに入る数が上限）', async (t) => {
  const w = createWorld(t);
  const m1 = w.repo('m1'), m2 = w.repo('m2');
  w.goal(m1, uuid('1'), { objective: 'm1 の進行中', createdAt: day(9) });
  for (const n of ['2', '3']) w.goal(m1, uuid(n), { objective: 'm1 の完了 ' + n, status: 'completed' });
  w.goal(m2, uuid('4'), { objective: 'm2 の完了', status: 'completed' });
  await w.start();
  const page = await openList(w);
  page.ctx.innerWidth = 1600;
  filterButton(page, 'すべて').click(); // 幅を変えたので描き直す（左のカラムにゴールが 2枚以上入る）
  const widthOf = (name) => Number(/width:(\d+)px/.exec(mgrFrame(page.app, name).getAttribute('style'))[1]);
  const column = () => page.app.querySelector('.lmgr').getAttribute('style');
  // 3枚分の枠は、1枚分の枠を 3つ並べたのと同じ幅（上下に並んだ枠の右端がそろう）。広げた分は左右の余白に回し、中のゴールの枠の幅は変えない
  const one = 222 + 22, three = one * 3 + 12 * 2, before = column();
  assert.deepEqual([widthOf('m1'), widthOf('m2')], [one, one]);
  press(mgrFrame(page.app, 'm1'), '終了したゴール 2件');
  press(mgrFrame(page.app, 'm2'), '終了したゴール 1件');
  assert.deepEqual([widthOf('m1'), widthOf('m2')], [three, one]); // m1 は進行中 1 + 完了 2、m2 は完了 1 だけ
  const padOf = (name) => /padding-left:(\d+)px;padding-right:(\d+)px/.exec(mgrFrame(page.app, name).getAttribute('style')).slice(1).map(Number);
  assert.deepEqual(padOf('m1'), [(three - (222 * 3 + 12 * 2)) / 2 - 1, (three - (222 * 3 + 12 * 2)) / 2 - 1]);
  assert.deepEqual(padOf('m2'), [10, 10]); // app.css の .mgr の余白のまま
  assert.equal(column(), before);
});

test('マネージャーが 1つだけなら、n 枚分の枠を広げず、ゴールの枠 n 枚と app.css の余白の幅にする（そろえる相手がいないため）。バラのタスクが無ければ、幅 1280px でゴールの枠が 5枚並ぶ', async (t) => {
  const w = createWorld(t);
  const m1 = w.repo('m1');
  for (const n of ['1', '2', '3', '4', '5']) w.goal(m1, uuid(n), { objective: 'm1 の進行中 ' + n, createdAt: day(Number(n)) });
  await w.start();
  const page = await openList(w);
  page.ctx.innerWidth = 1280;
  filterButton(page, 'すべて').click(); // 幅を変えたので描き直す
  const style = mgrFrame(page.app, 'm1').getAttribute('style');
  assert.equal(Number(/width:(\d+)px/.exec(style)[1]), 222 * 5 + 12 * 4 + 22);
  assert.deepEqual(/padding-left:(\d+)px;padding-right:(\d+)px/.exec(style).slice(1).map(Number), [10, 10]);
});

test('「完了」のゴールでも、実行中のタスクがあれば「終了したゴール」にたたまず、ほかのゴールと並べて出す。絞り込みで実行中のタスクが隠れるときはたたむ', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('m1');
  w.goal(repo, uuid('1'), { objective: '完了だが動いている', createdAt: day(2), status: 'completed' });
  w.startedTask(repo, { name: 'rerun', goal_id: uuid('1'), status: 'running', owner_pid: process.pid, runs: [{ slug: '20261210-000000-rerun', status: 'running', startTime: day(10) }] });
  w.startedTask(repo, { name: 'first', goal_id: uuid('1'), status: 'completed', runs: [{ slug: '20261209-000000-first', status: 'completed', startTime: day(9) }] });
  w.goal(repo, uuid('2'), { objective: '完了して止まっている', createdAt: day(1), status: 'completed' });
  w.startedTask(repo, { name: 'second', goal_id: uuid('2'), status: 'completed', runs: [{ slug: '20261208-000000-second', status: 'completed', startTime: day(8) }] });
  // やり直したタスクの古い run が running のまま残っている。同じ worktree で、run_slug がまだ無い別のタスクが実行中なので、中断とは読まれない。
  // running の run が 2つあると、片方はその別のタスクの run になり、もう片方はこのタスクの古い run になる。古い run のタイルはたたまれて見えないので、実行中には数えない
  w.goal(repo, uuid('3'), { objective: '古い run だけ running', createdAt: day(0), status: 'completed' });
  const { worktree } = w.startedTask(repo, { name: 'retried', goal_id: uuid('3'), status: 'completed', runs: [
    { slug: '20261205-000000-retried', status: 'running', startTime: day(5) },
    { slug: '20261206-000000-retried', status: 'running', startTime: day(6) },
    { slug: '20261207-000000-retried', status: 'completed', startTime: day(7) },
  ] });
  w.task(repo, { name: 'sharing', status: 'running', worktree_path: worktree, created_at: day(7), started_at: day(7), completed_at: 'null', owner_pid: process.pid });
  await w.start();
  const page = await openList(w);
  const frame = mgrFrame(page.app, 'm1');
  const isShown = (root, objective) => goalFrames(root).some((g) => titlesIn(g).includes(objective));
  assert.equal(isShown(frame, '完了して止まっている'), false);
  assert.equal(isShown(frame, '古い run だけ running'), false);
  assert.ok(goalFrame(frame, '完了だが動いている'));
  assert.ok(byText(frame, '終了したゴール 2件'));
  filterButton(page, '実行中').click();
  assert.ok(goalFrame(mgrFrame(page.app, 'm1'), '完了だが動いている'));
  assert.equal(isShown(mgrFrame(page.app, 'm1'), '古い run だけ running'), false);
  // 「完了」の絞り込みでは実行中のタイルが隠れるので、ほかの「完了」のゴールと同じくたたむ
  filterButton(page, '完了').click();
  assert.deepEqual(goalFrames(mgrFrame(page.app, 'm1')), []);
  assert.ok(byText(mgrFrame(page.app, 'm1'), '終了したゴール 3件'));
});

// ---------- 吹き出し ----------

test('ゴールの目的・タイルにカーソルを置くと、全文の吹き出しが出る。吹き出しの無い所へ出ると少し待って消え、ページの外へ出るとすぐ消える', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'ゴールの目的の全文' });
  const run = w.run(repo, '20261210-000000-loose', { startTime: day(10) });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip');
  const isTipShown = () => tip.hidden === false;
  const over = (el) => el.dispatchEvent(new FakeEvent('mouseover', { clientX: 10, clientY: 10 }));
  assert.equal(isTipShown(), false);
  over(page.app.querySelector('.go'));
  assert.equal(isTipShown(), true);
  assert.equal(tip.querySelector('.tipt').textContent, 'ゴールの目的の全文');
  // タイルの中の要素（タイトルの行）に入っても、タイルの吹き出しが出る
  const tile = tileOfRun(page.app, run);
  over(tile.querySelector('.tt'));
  assert.equal(tip.querySelector('.tipt').textContent, tile.getAttribute('data-tip'));
  over(page.app);
  await waitFor(() => !isTipShown(), '吹き出しの無い所へ出た後に消える');
  over(page.app.querySelector('.go'));
  page.app.dispatchEvent(new FakeEvent('mouseout', { relatedTarget: null }));
  assert.equal(isTipShown(), false);
});

// 要素の位置を、セレクタごとに決めた値にする（描き直しで作り直された要素にも効くよう、要素の共通の関数を差し替える）
function placeAt(t, page, rectOf) {
  const proto = Object.getPrototypeOf(page.app), orig = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function () { const at = rectOf(this); return at ? { left: at[0], top: at[1], right: at[0] + 200, bottom: at[1] + 20, width: 200, height: 20 } : orig.call(this); };
  t.after(() => { proto.getBoundingClientRect = orig; });
}

test('ページをスクロールすると吹き出しが消え（カーソルが吹き出しの中でも）、カーソルを動かすまで出さない。描き直しで要素が動いたときも消える', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'ゴールの目的' });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip'), tipt = tip.querySelector('.tipt');
  const isTipShown = () => tip.hidden === false;
  let top = 300;
  placeAt(t, page, (el) => el.matches('.go') ? [20, top] : null);
  const go = () => page.app.querySelector('.go');
  const over = (el, x) => el.dispatchEvent(new FakeEvent('mouseover', { clientX: x, clientY: 10 }));
  const move = (el, x) => el.dispatchEvent(new FakeEvent('mousemove', { clientX: x, clientY: 10 }));
  over(go(), 10);
  over(tipt, 11);
  page.document.elementFromPoint = () => tipt;
  // 描き直しの後にスクロールの位置を戻しただけなら（要素は動いていない）、出したまま
  page.scroll();
  assert.equal(isTipShown(), true);
  top = 100;
  page.scroll();
  assert.equal(isTipShown(), false, 'スクロールしても元の位置に残った');
  // スクロールでカーソルの下に来ただけでは出さない（出すと、ホイールが吹き出しの中のスクロールに取られる）
  over(go(), 11);
  move(go(), 11);
  assert.equal(isTipShown(), false, 'カーソルを動かしていないのに出た');
  move(go(), 12);
  assert.equal(isTipShown(), true, 'カーソルを動かしても出ない');
  // 中にいるあいだの描き直しで、要素が動いたら消す
  over(tipt, 13);
  top = 180;
  const added = w.run(repo, '20261211-000000-b', { startTime: day(11) });
  await tick(page, () => tileOfRun(page.app, added), '要素が動く描き直し');
  assert.equal(isTipShown(), false, '要素が動いても元の位置に残った');
});

test('Tab で出した吹き出しは、スクロールで選んだ要素に付いていき、画面の外へ出たら消える。中を押した後は、描き直しても同じ位置に残る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'ゴールの目的' });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip'), tipt = tip.querySelector('.tipt');
  let top = 300;
  placeAt(t, page, (el) => el.matches('.go') ? [20, top] : null);
  const go = () => page.app.querySelector('.go');
  const tab = () => { page.document.body.dispatchEvent(new FakeEvent('keydown', { key: 'Tab' })); go().focus(); go().dispatchEvent(new FakeEvent('focusin')); };
  tab();
  assert.equal(tip.style.top, '300px');
  top = 120;
  page.scroll();
  assert.equal(tip.style.top, '120px');
  top = -50;
  page.scroll();
  assert.equal(tip.hidden, true, '選んだ要素が画面の外へ出ても残った');
  // ウィンドウを低くしたときの描き直しでも、画面の中なら付いていき、外へ出たら消える
  top = 300;
  tab();
  page.ctx.innerHeight = 400;
  top = 350;
  page.resize();
  assert.equal(tip.hidden, false);
  assert.equal(tip.style.top, '350px');
  top = 500;
  page.resize();
  assert.equal(tip.hidden, true, '描き直しで選んだ要素が画面の外へ出ても残った');
  page.ctx.innerHeight = 900;
  top = 300;
  tab();
  // 吹き出しの文を選んでいるあいだに描き直され、その後に中を押して選択を外す
  page.document.elementFromPoint = () => tipt;
  let selected = 'ゴール';
  page.ctx.getSelection = () => ({ toString: () => selected, anchorNode: tipt });
  tipt.dispatchEvent(new FakeEvent('mousedown'));
  page.document._focused = null; // ブラウザは、フォーカスできない所を押すとフォーカスを外す
  tipt.dispatchEvent(new FakeEvent('mouseup'));
  const a = w.run(repo, '20261211-000000-a', { startTime: day(11) });
  await tick(page, () => tileOfRun(page.app, a), '文を選んでいるあいだの描き直し');
  tipt.dispatchEvent(new FakeEvent('mousedown'));
  selected = '';
  tipt.dispatchEvent(new FakeEvent('mouseup'));
  page.scroll();
  assert.equal(tip.hidden, false);
  assert.equal(tip.style.top, '300px', '別の位置へ飛んだ');
  const b = w.run(repo, '20261212-000000-b', { startTime: day(12) });
  await tick(page, () => tileOfRun(page.app, b), '中を押した後の描き直し');
  assert.equal(tip.hidden, false, '中を押した後の描き直しで消えた');
});

test('指で触れると吹き出しが出たままになる（マウスで押したときだけ消す）。Tab でページの外へ抜けた後に押しても、吹き出しは出ない', async (t) => {
  const w = createWorld(t);
  w.goal(w.repo('alpha'), uuid('1'), { objective: 'ゴールの目的' });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip'), go = page.app.querySelector('.go');
  const fire = (type, init) => go.dispatchEvent(new FakeEvent(type, init));
  page.document.body.dispatchEvent(new FakeEvent('keydown', { key: 'Tab' }));
  fire('mousedown');
  fire('focusin');
  assert.notEqual(tip.hidden, false);
  page.document.elementFromPoint = () => tip.hidden === false ? tip.querySelector('.tipt') : go;
  // 指で触れると、ブラウザは pointerdown の後に mouseover・mousedown・mouseup を続けて起こす
  fire('pointerdown', { pointerType: 'touch' });
  fire('mouseover', { clientX: 10, clientY: 10 });
  fire('mousedown');
  fire('mouseup');
  assert.equal(tip.hidden, false);
});

test('ゴールの目的を押しても、Enter を押しても、表示窓は開かない（全文は吹き出しで読める）', async (t) => {
  const w = createWorld(t);
  w.goal(w.repo('alpha'), uuid('1'), { objective: 'ゴールの目的' });
  await w.start();
  const page = await openList(w);
  const go = page.app.querySelector('.go');
  go.dispatchEvent(new FakeEvent('mouseover', { clientX: 10, clientY: 10 }));
  go.click();
  page.document.getElementById('tip').querySelector('.tipt').click();
  go.dispatchEvent(new FakeEvent('keydown', { key: 'Enter' }));
  assert.equal(page.document.getElementById('viewer').open, false);
  assert.equal(go.hasAttribute('role'), false);
});

test('Tab でゴールの目的・タイルを選ぶと吹き出しが出る。上下の矢印キーで中をスクロールでき、描き直しでも残り、Esc か次の Tab で消える', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'ゴールの目的' });
  const run = w.run(repo, '20261210-000000-loose', { startTime: day(10) });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip'), tipt = tip.querySelector('.tipt');
  const key = (k) => { const e = new FakeEvent('keydown', { key: k }); page.document.activeElement.dispatchEvent(e); return e.defaultPrevented; };
  const focus = (el) => { el.focus(); el.dispatchEvent(new FakeEvent('focusin')); };
  const tabTo = (el) => { key('Tab'); focus(el); el.dispatchEvent(new FakeEvent('keyup', { key: 'Tab' })); };
  // Tab 以外（マウスで押した・描き直した後に戻した）のフォーカスでは出さない
  focus(page.app.querySelector('.go'));
  assert.notEqual(tip.hidden, false);
  tabTo(page.app.querySelector('.go'));
  assert.equal(tip.hidden, false);
  assert.equal(tipt.textContent, 'ゴールの目的');
  // 収まる文では、矢印キーはページのスクロールのまま
  assert.equal(key('ArrowDown'), false);
  tipt.scrollHeight = 500; tipt.clientHeight = 100;
  assert.equal(key('ArrowDown'), true);
  assert.equal(tipt.scrollTop, 42);
  assert.equal(key('ArrowUp'), true);
  assert.equal(tipt.scrollTop, 0);
  key('ArrowDown');
  // カーソルの下に何も無くても、描き直し・ページのスクロールでは消えない。中のスクロールの位置も残る
  page.document.elementFromPoint = () => page.app;
  const added = w.run(repo, '20261211-000000-b', { startTime: day(11) });
  await tick(page, () => tileOfRun(page.app, added), 'キーボードで出しているあいだの描き直し');
  page.scroll();
  assert.equal(tip.hidden, false);
  assert.equal(tipt.scrollTop, 42);
  // カーソルを動かさずに起きた mouseover では替えない
  page.app.dispatchEvent(new FakeEvent('mouseover', { clientX: 5, clientY: 5 }));
  tileOfRun(page.app, run).dispatchEvent(new FakeEvent('mouseover', { clientX: 5, clientY: 5 }));
  assert.equal(tipt.textContent, 'ゴールの目的');
  tabTo(tileOfRun(page.app, run));
  assert.equal(tipt.textContent, tileOfRun(page.app, run).getAttribute('data-tip'));
  key('Escape');
  assert.equal(tip.hidden, true);
  // 吹き出しの無い所へ移ったら消える
  tabTo(page.app.querySelector('.go'));
  assert.equal(tip.hidden, false);
  tabTo(filterButton(page, '完了'));
  assert.equal(tip.hidden, true);
  // ほかを押したら消える
  tabTo(page.app.querySelector('.go'));
  page.app.dispatchEvent(new FakeEvent('mousedown'));
  assert.equal(tip.hidden, true);
});

test('カーソルを置いて出した吹き出しは、文を選んでいても、Tab で吹き出しの無い所・ページの外へ移ると閉じ、カーソルを動かすまで出直さない。吹き出しの中へ移ったときは残る', async (t) => {
  const w = createWorld(t);
  w.goal(w.repo('alpha'), uuid('1'), { objective: 'ゴールの目的' });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip'), tipt = tip.querySelector('.tipt');
  let selected = '';
  page.ctx.getSelection = () => ({ toString: () => selected, anchorNode: tipt });
  const focus = (el) => { el.focus(); el.dispatchEvent(new FakeEvent('focusin')); };
  const tabTo = (el) => { page.document.activeElement.dispatchEvent(new FakeEvent('keydown', { key: 'Tab' })); focus(el); el.dispatchEvent(new FakeEvent('keyup', { key: 'Tab' })); };
  page.app.querySelector('.go').dispatchEvent(new FakeEvent('mouseover', { clientX: 10, clientY: 10 }));
  tipt.dispatchEvent(new FakeEvent('mousedown'));
  selected = '目的';
  tipt.dispatchEvent(new FakeEvent('mouseup'));
  assert.equal(tip.hidden, false);
  // Tab 以外（描き直した後に戻した）のフォーカスでは閉じない
  focus(filterButton(page, '完了'));
  assert.equal(tip.hidden, false);
  // ブラウザは、中をスクロールできる要素に、tabindex が無くても Tab で入る（Chrome で確認）。仮の DOM はスクロールできるかを見ないので、tabindex で入れるようにする
  tipt.setAttribute('tabindex', '0');
  tabTo(tipt);
  assert.equal(page.document.activeElement, tipt);
  assert.equal(tip.hidden, false, '吹き出しの中へ移っただけで閉じた');
  tabTo(filterButton(page, '完了'));
  assert.equal(tip.hidden, true);
  // 閉じると、カーソルを動かさなくても、下にある目的で mouseover が起きる。それでは出し直さない
  selected = '';
  const over = (x) => page.app.querySelector('.go').dispatchEvent(new FakeEvent('mouseover', { clientX: x, clientY: 10 }));
  over(10);
  assert.equal(tip.hidden, true, 'カーソルを動かしていないのに出直した');
  over(11);
  assert.equal(tip.hidden, false);
  // Tab 以外（ほかのアプリへの切り替えなど）でページの外へ移ったときは残し、Tab で抜けたときは閉じる
  selected = '目的';
  page.blur();
  assert.equal(tip.hidden, false);
  page.document.activeElement.dispatchEvent(new FakeEvent('keydown', { key: 'Tab' }));
  page.blur();
  assert.equal(tip.hidden, true, 'Tab でページの外へ抜けても残った');
});

test('吹き出しにカーソルを入れても消えない（要素との隙間を渡るあいだも消さない）。中にいるあいだは、要素が動かなければ描き直してもそのまま。出ると少し待って消える', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const full = 'ゴールの目的の1行目\n' + Array.from({ length: 30 }, (_, i) => '- 項目' + (i + 1)).join('\n');
  w.goal(repo, uuid('1'), { objective: full });
  const run = w.run(repo, '20261210-000000-loose', { startTime: day(10) });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip'), tipt = tip.querySelector('.tipt');
  const isTipShown = () => tip.hidden === false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const over = (el) => el.dispatchEvent(new FakeEvent('mouseover', { clientX: 10, clientY: 10 }));
  over(page.app.querySelector('.go'));
  assert.equal(tipt.textContent, full);
  // 目的から吹き出しへ移るあいだに、吹き出しの無い所（隙間）を通る
  over(page.app);
  assert.equal(isTipShown(), true, '隙間を通っただけで消えた');
  over(tipt);
  await sleep(500);
  assert.equal(isTipShown(), true, '吹き出しの中へ入った後に消えた');
  // 中にいるあいだに描き直されても（スクロールの位置を戻すときの scroll も）、出したまま（中でスクロールした位置も変えない）
  page.document.elementFromPoint = () => tipt;
  tipt.scrollTop = 120;
  const added = w.run(repo, '20261211-000000-b', { startTime: day(11) });
  await tick(page, () => tileOfRun(page.app, added), '吹き出しの中にいるあいだの描き直し');
  page.scroll();
  assert.equal(isTipShown(), true);
  assert.equal(tipt.textContent, full);
  assert.equal(tipt.scrollTop, 120);
  // 吹き出しからタイルへ移ると、すぐタイルの吹き出しに替え、中のスクロールの位置は先頭に戻す
  const tile = tileOfRun(page.app, run);
  over(tile);
  assert.equal(tipt.textContent, tile.getAttribute('data-tip'));
  assert.equal(tipt.scrollTop, 0);
  // 吹き出しから吹き出しの無い所へ出ると、少し待って消える
  over(tipt);
  over(page.app);
  assert.equal(isTipShown(), true);
  await waitFor(() => !isTipShown(), '吹き出しから出た後に消える');
});

test('吹き出しは、タイル・ゴールの目的の下ではなく、タイトルの文字に左上の角をそろえて重ねて出す。画面の端では、はみ出さないようにずらす', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'ゴールの目的' });
  const run = w.run(repo, '20261210-000000-loose', { startTime: day(10) });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip');
  tip.offsetWidth = 300; tip.offsetHeight = 37;
  page.ctx.innerWidth = 1000; page.ctx.innerHeight = 700;
  const tile = tileOfRun(page.app, run);
  for (const title of [tile.querySelector('.tt'), page.app.querySelector('.go')]) {
    const showAt = (left, top) => {
      tile.getBoundingClientRect = () => ({ left: left - 11, top: top - 32, right: left + 189, bottom: top + 74, width: 200, height: 106 });
      title.getBoundingClientRect = () => ({ left, top, right: left + 178, bottom: top + 38, width: 178, height: 38 });
      page.app.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
      title.dispatchEvent(new FakeEvent('mouseover', { clientX: left, clientY: top }));
      return [tip.style.left, tip.style.top];
    };
    assert.deepEqual(showAt(400, 300), ['400px', '300px']);
    // 右端・下端・左上の端
    assert.deepEqual(showAt(800, 680), [(1000 - 300 - 8) + 'px', (700 - 37 - 8) + 'px']);
    assert.deepEqual(showAt(4, 2), ['8px', '8px']);
  }
});

test('吹き出しの高さは、画面の高さに入る行数まで（ゴールの目的は 16行まで）にする。1行も入らない高さでは出さない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'ゴールの目的' });
  const run = w.run(repo, '20261210-000000-loose', { startTime: day(10) });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip');
  const props = {};
  tip.style.setProperty = (k, v) => { props[k] = v; };
  let x = 0;
  const linesAt = (el, height) => {
    page.ctx.innerHeight = height;
    page.app.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
    el.dispatchEvent(new FakeEvent('mouseover', { clientX: ++x, clientY: 10 }));
    return tip.hidden ? null : props['--tip-lines'];
  };
  const go = page.app.querySelector('.go'), tile = tileOfRun(page.app, run);
  // 画面の上下の余白 8 × 2 と、吹き出しの上下の padding 8 × 2 を除いた高さに入る行数（1行 21px）
  assert.equal(linesAt(go, 32 + 21 * 10), '10');
  assert.equal(linesAt(go, 32 + 21 * 30), '16');
  assert.equal(linesAt(tile, 32 + 21 * 30), '30');
  assert.equal(linesAt(go, 32 + 20), null);
});

test('ゴールの目的の文字を押すと吹き出しが消える（ドラッグで選ぶ文字を隠さない）。Esc で閉じた後は、カーソルを動かすまで同じ所に出し直さない', async (t) => {
  const w = createWorld(t);
  w.goal(w.repo('alpha'), uuid('1'), { objective: 'ゴールの目的' });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip'), go = page.app.querySelector('.go');
  const over = (x) => go.dispatchEvent(new FakeEvent('mouseover', { clientX: x, clientY: 10 }));
  over(10);
  go.dispatchEvent(new FakeEvent('mousedown'));
  assert.equal(tip.hidden, true);
  go.dispatchEvent(new FakeEvent('mouseup'));
  assert.equal(tip.hidden, true);
  over(10);
  assert.equal(tip.hidden, false);
  page.app.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
  over(10); // 吹き出しが消えてカーソルの下が目的に変わったときに、ブラウザが起こす mouseover
  assert.equal(tip.hidden, true);
  over(11);
  assert.equal(tip.hidden, false);
});

test('カーソルを受け止めるのは、ゴールの吹き出し（長さにかかわらず）と、中をスクロールできる吹き出しだけ。同じ文のまま出し直しても中のスクロールの位置を残し、消した後に出し直すときは先頭に戻す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'ゴールの目的' });
  const loose = w.run(repo, '20261209-000000-loose', { startTime: day(9) });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip'), tipt = tip.querySelector('.tipt');
  const isTipShown = () => tip.hidden === false;
  let x = 10;
  const over = (el) => el.dispatchEvent(new FakeEvent('mouseover', { clientX: x++, clientY: 10 }));
  const esc = () => page.app.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
  // 収まるタイルの吹き出しは、カーソルを下のタイルへ通す。ゴールの吹き出しは、収まる長さでも受け止める（文字を選べるように）
  over(tileOfRun(page.app, loose));
  assert.equal(tip.hasAttribute('data-hoverable'), false);
  over(page.app.querySelector('.go'));
  assert.equal(tip.hasAttribute('data-hoverable'), true);
  // スクロールする文が無いときにホイールを回したら、吹き出しを消してページを動かす
  const short = new FakeEvent('wheel');
  tipt.dispatchEvent(short);
  assert.equal(short.defaultPrevented, false);
  assert.equal(isTipShown(), false);
  over(page.app.querySelector('.go'));
  esc();
  assert.equal(isTipShown(), false, 'Esc で閉じない');
  // 中をスクロールできる吹き出しは、タイルでも受け止める
  tipt.scrollHeight = 500; tipt.clientHeight = 100;
  over(tileOfRun(page.app, loose));
  assert.equal(tip.hasAttribute('data-hoverable'), true);
  over(page.app.querySelector('.go'));
  // 余白でホイールを回しても後ろのページを動かさない。文の中のホイールは止めない（文をスクロールする）
  const wheel = (el) => { const e = new FakeEvent('wheel'); el.dispatchEvent(e); return e.defaultPrevented; };
  assert.equal(wheel(tip), true);
  assert.equal(wheel(tipt), false);
  // 文を選びながら吹き出しの外までドラッグしても消さない
  over(tipt);
  tipt.dispatchEvent(new FakeEvent('mousedown'));
  over(page.app);
  page.document.elementFromPoint = () => page.app;
  page.scroll();
  const dragged = w.run(w.repo('alpha'), '20261210-000000-drag', { startTime: day(10) });
  await tick(page, () => tileOfRun(page.app, dragged), 'ドラッグ中の描き直し');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(isTipShown(), true, 'ドラッグで外へ出たときに、描き直し・スクロールで消えた');
  // 離した後も、吹き出しの文を選んだまま（コピーする前）なら、カーソルを動かしても、描き直し・スクロールでも消さない
  let selected = 'ゴールの目的';
  page.ctx.getSelection = () => ({ toString: () => selected, anchorNode: tipt });
  page.app.dispatchEvent(new FakeEvent('mouseup'));
  over(page.app);
  page.app.dispatchEvent(new FakeEvent('mouseout', { relatedTarget: null }));
  page.scroll();
  const selectedRun = w.run(w.repo('alpha'), '20261210-000000-selected', { startTime: day(10) });
  await tick(page, () => tileOfRun(page.app, selectedRun), '文を選んだままの描き直し');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(isTipShown(), true, '文を選んだままなのに消えた');
  assert.equal(tipt.textContent, 'ゴールの目的');
  // ほかを押して選択が外れたら閉じる
  page.app.dispatchEvent(new FakeEvent('mousedown'));
  selected = '';
  page.app.dispatchEvent(new FakeEvent('mouseup'));
  assert.equal(isTipShown(), false, '選択が外れても消えない');
  // 中でスクロールした後、カーソルを目的に戻したまま描き直されても、スクロールの位置は残す
  over(page.app.querySelector('.go'));
  tipt.scrollTop = 120;
  page.document.elementFromPoint = () => page.app.querySelector('.go');
  const added = w.run(w.repo('alpha'), '20261211-000000-b', { startTime: day(11) });
  await tick(page, () => tileOfRun(page.app, added), '目的にカーソルがあるあいだの描き直し');
  assert.equal(isTipShown(), true);
  assert.equal(tipt.scrollTop, 120);
  // 一度消してから同じ文を出すときは、先頭から見せる
  esc();
  over(page.app.querySelector('.go'));
  assert.equal(tipt.scrollTop, 0);
});

test('吹き出しを出したまま描き直されたら、カーソルの下に同じ文言の要素があれば出したまま、なければ消す', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: 'ゴール A' });
  w.goal(repo, uuid('2'), { objective: 'ゴール B', createdAt: day(1) });
  await w.start();
  const page = await openList(w);
  const tip = page.document.getElementById('tip');
  const goText = (objective) => goalFrame(page.app, objective).querySelector('.go');
  let under = () => goText('ゴール A');
  page.document.elementFromPoint = () => under();
  goText('ゴール A').dispatchEvent(new FakeEvent('mouseover', { clientX: 10, clientY: 10 }));
  assert.equal(tip.hidden, false);
  // 描き直しで要素は作り直されるが、カーソルの下には同じ文言の要素がある
  const added = w.run(repo, '20261211-000000-b', { startTime: day(11) });
  await tick(page, () => tileOfRun(page.app, added), '1回目の描き直し');
  assert.equal(tip.hidden, false);
  assert.equal(tip.querySelector('.tipt').textContent, 'ゴール A');
  // カーソルの下が別の要素に変わったら消す
  under = () => goText('ゴール B');
  const added2 = w.run(repo, '20261212-000000-c', { startTime: day(12) });
  await tick(page, () => tileOfRun(page.app, added2), '2回目の描き直し');
  assert.equal(tip.hidden, true);
});

// ---------- 2秒ごとの再描画 ----------

test('絞り込みを選んだ後に応答が変わって描き直されても、絞り込みは選んだまま（増えたタイルも絞り込まれる）', async (t) => {
  const { w, gamma } = await standardWorld(t);
  const page = await openList(w);
  filterButton(page, '失敗').click();
  await waitFor(() => tiles(page.app).length === FAILED_LABELS.length, '「失敗」の絞り込み');
  const newFailed = w.run(gamma, '20261211-010000-new-failed', { status: 'failed', startTime: day(11, '01:00:00') });
  const newDone = w.run(gamma, '20261211-020000-new-done', { startTime: day(11, '02:00:00') });
  await tick(page, () => filterCount(page, '完了') === 5, '応答が変わった後の描き直し');
  assert.equal(filterCount(page, '失敗'), 5);
  assert.ok(tileOfRun(page.app, newFailed), '増えた失敗のタイルが出ていない');
  assert.equal(tileOfRun(page.app, newDone), null);
  assert.deepEqual(shownLabels(page.app, [...LABELS, 'new-failed']).sort(), [...FAILED_LABELS, 'new-failed'].sort());
});

test('「ほか N件を表示」を開いたゴールは、描き直しでゴールの順番が入れ替わっても開いたままで、別のゴールは開かない', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const A = uuid('a'), B = uuid('b');
  foldedGoal(w, repo, A, 'a', { objective: 'ゴール A', createdAt: day(5) });
  foldedGoal(w, repo, B, 'b', { objective: 'ゴール B', createdAt: day(1) });
  await w.start();
  const page = await openList(w);
  const order = () => goalFrames(page.app).map((g) => ['ゴール A', 'ゴール B'].find((o) => titlesIn(g).includes(o)));
  assert.deepEqual(order(), ['ゴール A', 'ゴール B']);
  press(goalFrame(page.app, 'ゴール A'), 'ほか 1件を表示');
  await waitFor(() => tiles(goalFrame(page.app, 'ゴール A')).length === 4, 'たたんだ分の表示');
  assert.equal(tiles(goalFrame(page.app, 'ゴール B')).length, 3);
  w.goal(repo, B, { objective: 'ゴール B', createdAt: day(9) }); // B のほうが新しくなり、A より前に並ぶ
  await tick(page, () => order()[0] === 'ゴール B', 'ゴールの順番が入れ替わった描き直し');
  assert.equal(tiles(goalFrame(page.app, 'ゴール A')).length, 4);
  assert.equal(tiles(goalFrame(page.app, 'ゴール B')).length, 3);
});

test('同じ goal_id のゴールが別のリポジトリにあっても、開いたほうだけが開き、描き直しの後もそのまま', async (t) => {
  const w = createWorld(t);
  const x = w.repo('xrepo'), y = w.repo('yrepo');
  const SAME = uuid('5');
  foldedGoal(w, x, SAME, 'x', { objective: 'X の目的' });
  foldedGoal(w, y, SAME, 'y', { objective: 'Y の目的' });
  await w.start();
  const page = await openList(w);
  press(goalFrame(page.app, 'X の目的'), 'ほか 1件を表示');
  await waitFor(() => tiles(goalFrame(page.app, 'X の目的')).length === 4, 'たたんだ分の表示');
  assert.equal(tiles(goalFrame(page.app, 'Y の目的')).length, 3);
  const added = w.run(x, '20261211-000000-added', { startTime: day(11) });
  await tick(page, () => tileOfRun(page.app, added), '応答が変わった後の描き直し');
  assert.equal(tiles(goalFrame(page.app, 'X の目的')).length, 4);
  assert.equal(tiles(goalFrame(page.app, 'Y の目的')).length, 3);
});

test('「終了したゴール N件」を開いたマネージャーは、描き直しでマネージャーの順番が入れ替わっても開いたままで、別のマネージャーは開かない', async (t) => {
  const { w, m2 } = doneGoalWorld(t, { hasM2Open: true });
  await w.start();
  const page = await openList(w);
  const order = () => shown(page.app, '.mgr').map((m) => ['m1', 'm2'].find((n) => has(m, n)));
  assert.deepEqual(order(), ['m1', 'm2']);
  press(mgrFrame(page.app, 'm1'), '終了したゴール 1件');
  await waitFor(() => objectivesIn(mgrFrame(page.app, 'm1')).length === 2, '終了したゴールの表示');
  w.goal(m2, uuid('4'), { objective: DONE_OBJ.m2Open, createdAt: day(9) }); // m2 のゴールのほうが新しくなり、m1 より前に並ぶ
  await tick(page, () => order()[0] === 'm2', 'マネージャーの順番が入れ替わった描き直し');
  assert.deepEqual(objectivesIn(mgrFrame(page.app, 'm1')), [DONE_OBJ.m1Open, DONE_OBJ.m1Done]);
  assert.deepEqual(objectivesIn(mgrFrame(page.app, 'm2')), [DONE_OBJ.m2Open]);
});

test('「すべて表示（ほか N件）」を開いた後に応答が変わって描き直されても、バラのタスクはすべて出たまま', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  looseRuns(w, repo);
  await w.start();
  const page = await openList(w);
  press(page.app, 'すべて表示（ほか 5件）');
  await waitFor(() => tiles(page.app).length === 25, 'たたんだ分の表示');
  const added = w.run(repo, '20261226-000000-run-26', { startTime: day(26), updatedAt: day(26, '00:10:00') });
  await tick(page, () => tileOfRun(page.app, added), '応答が変わった後の描き直し');
  assert.equal(tiles(page.app).length, 26);
});

// ---------- 開いたものを閉じる・カラムの幅 ----------

test('「すべて表示（ほか N件）」「ほか N件を表示」を開くと「閉じる」が出て、押すとたたんだ状態に戻り、フォーカスは開くボタンに移る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  foldedGoal(w, repo, uuid('1'), 'g', { objective: '目的' });
  looseRuns(w, repo);
  await w.start();
  const page = await openList(w);
  const frame = () => goalFrame(page.app, '目的');
  assert.equal(byText(page.app, '閉じる'), null, '開く前から「閉じる」が出ている');
  press(frame(), 'ほか 1件を表示');
  assert.equal(tiles(frame()).length, 4);
  focusAndPress(page, frame(), '閉じる');
  assert.equal(tiles(frame()).length, 3);
  assert.equal(activeOf(page), byText(frame(), 'ほか 1件を表示'));
  press(page.app, 'すべて表示（ほか 5件）');
  assert.equal(tiles(page.app).length, 28);
  focusAndPress(page, page.app, '閉じる');
  assert.equal(tiles(page.app).length, 23);
  assert.equal(activeOf(page), byText(page.app, 'すべて表示（ほか 5件）'));
});

test('「すべて表示」「ほか N件を表示」「終了したゴール N件」を開いても、カラムの幅は開く前と変わらない（マネージャーの枠も、カラムより広くはならない）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  foldedGoal(w, repo, uuid('1'), 'g', { objective: '進行中 1' });
  foldedGoal(w, repo, uuid('2'), 'h', { objective: '進行中 2' });
  for (const n of ['3', '4', '5', '6']) w.goal(repo, uuid(n), { objective: '終わった ' + n, status: 'completed' });
  // 45件まで開くとバラのほうがずっと高くなり、開いた後の高さで分けると左右の枚数が変わる
  for (let n = 0; n < 45; n++) w.run(repo, `20261201-${String(n).padStart(6, '0')}-run-${n}`, { startTime: day(1, `01:${String(n).padStart(2, '0')}:00`) });
  await w.start();
  const page = await openList(w);
  page.ctx.innerWidth = 1600;
  filterButton(page, 'すべて').click(); // 幅を変えたので描き直す
  const widths = () => [...page.app.innerHTML.matchAll(/style="([^"]*)"/g)].map((m) => m[1]);
  const before = widths();
  assert.ok(before.length >= 3, 'カラム・マネージャーの枠・バラの並びの幅: ' + before);
  for (const [text, expected] of [['すべて表示（ほか 25件）', before], ['ほか 1件を表示', before], ['終了したゴール 4件', before]]) {
    press(page.app, text);
    assert.deepEqual(widths(), expected, '「' + text + '」を開いた後');
  }
});

// 大きさを返す要素にして、枠が置かれる位置まで見る。高さはタイルの数から決める
function withSizes(page) {
  const proto = Object.getPrototypeOf(page.app);
  const num = (v) => Number(v.slice(0, -2));
  const widthOf = (el) => el.classList.contains('mgr') ? num(/width:(\d+px)/.exec(el.getAttribute('style'))[1]) : 222;
  Object.defineProperties(proto, {
    offsetWidth: { configurable: true, get() { return widthOf(this); } },
    offsetHeight: { configurable: true, get() { return this.classList.contains('mgr') ? 60 + this.querySelectorAll('.goals').reduce((n, g) => n + num(/height:(\d+px)/.exec(g.style.cssText)[1]), 0) : 100 + this.querySelectorAll('.tile').length * 114; } },
  });
  const wide = (el) => { el.clientWidth = el.classList.contains('goals') ? 222 * 2 + 12 : 800; };
  page.ctx.innerWidth = 1600;
  const orig = page.ctx.packFrames;
  page.ctx.packFrames = (...a) => { page.app.querySelectorAll('.mgrs').forEach(wide); page.app.querySelectorAll('.goals').forEach(wide); orig(...a); };
  return { at: (el) => { const [, left, top] = /left:([\d.]+)px;top:([\d.]+)px/.exec(el.style.cssText); return { left: Number(left), top: Number(top) }; }, restore: () => { delete proto.offsetWidth; delete proto.offsetHeight; } };
}

test('枠を詰めて並べる: たたみを開いても枠の左右の位置は変わらず、下の枠だけが下がる。「終了したゴール」の枠も同じ並びに入る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  ['1', '2', '3'].forEach((n, i) => foldedGoal(w, repo, uuid(n), 'g' + n, { objective: 'ゴール' + n, createdAt: day(9 - i) }));
  w.goal(repo, uuid('9'), { objective: '終わったゴール', status: 'completed' });
  await w.start();
  const page = await openList(w);
  const { at, restore } = withSizes(page);
  t.after(restore);
  filterButton(page, '完了').click();
  const pos = (n) => at(goalFrame(page.app, 'ゴール' + n));
  const before = ['1', '2', '3'].map(pos);
  assert.deepEqual(before.map((p) => p.left), [0, 234, 0]);
  assert.equal(before[0].top, 0);
  assert.ok(before[2].top > 0, '3つ目は 1つ目の下');
  press(goalFrame(page.app, 'ゴール1'), 'ほか 1件を表示');
  const after = ['1', '2', '3'].map(pos);
  assert.deepEqual(after.map((p) => p.left), before.map((p) => p.left));
  assert.equal(after[2].top, before[2].top + 114);
  filterButton(page, 'すべて').click();
  press(page.app, '終了したゴール 1件');
  // 終わったゴールは、終わっていないゴールと同じ並びの、空いた所（2つ目の下）に入る
  const done = goalFrame(page.app, '終わったゴール');
  assert.equal(done.parentElement, goalFrame(page.app, 'ゴール1').parentElement);
  assert.equal(at(done).left, 234);
  assert.ok(at(done).top > 0, '終わったゴールは、終わっていないゴールの下');
});

// ---------- 絞り込みを変えたとき ----------

test('「すべて表示（ほか N件）」を開いた後に絞り込みを押すと、たたんだ状態に戻る（別の絞り込みへ移っても、選んでいる絞り込みを押し直しても）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  looseRuns(w, repo);
  await w.start();
  const page = await openList(w);
  for (const [from, to] of [['完了', 'すべて'], ['すべて', '完了']]) {
    filterButton(page, from).click();
    press(page.app, 'すべて表示（ほか 5件）');
    await waitFor(() => tiles(page.app).length === 25, from + ' のたたんだ分の表示');
    filterButton(page, from).click();
    assert.equal(tiles(page.app).length, 20, from + ' の押し直し');
    press(page.app, 'すべて表示（ほか 5件）');
    await waitFor(() => tiles(page.app).length === 25, from + ' のたたんだ分をもう一度表示');
    filterButton(page, to).click();
    assert.equal(tiles(page.app).length, 20, from + ' → ' + to);
    assert.ok(byText(page.app, 'すべて表示（ほか 5件）'));
  }
});

test('「ほか N件を表示」「終了したゴール N件」を開いた後に絞り込みを押すと、たたんだ状態に戻る（別の絞り込みへ移っても、選んでいる「すべて」を押し直しても）', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  w.goal(repo, uuid('1'), { objective: '進行中のゴール', createdAt: day(5) });
  w.goal(repo, uuid('2'), { objective: '終わったゴール', status: 'completed', createdAt: day(5) });
  for (let i = 1; i <= 5; i++) w.startedTask(repo, { name: 'open-' + i, summary: '進行中の完了 ' + i, goal_id: uuid('1'), runs: [{ slug: '2026120' + i + '-000000-open-' + i }] });
  w.startedTask(repo, { name: 'done-1', summary: '終わったゴールの完了', goal_id: uuid('2'), runs: [{ slug: '20261206-000000-done-1' }] });
  await w.start();
  const page = await openList(w);
  filterButton(page, '完了').click();
  press(page.app, 'ほか 2件を表示');
  press(page.app, '終了したゴール 1件');
  await waitFor(() => tiles(page.app).length === 6, 'たたんだ分の表示');
  filterButton(page, 'すべて').click();
  assert.equal(tiles(page.app).length, 3);
  assert.ok(byText(page.app, 'ほか 2件を表示'));
  assert.equal(tilesTitled(page.app, '終わったゴールの完了').length, 0);
  press(page.app, 'ほか 2件を表示');
  press(page.app, '終了したゴール 1件');
  await waitFor(() => tiles(page.app).length === 6, '「すべて」のたたんだ分の表示');
  filterButton(page, 'すべて').click();
  assert.equal(tiles(page.app).length, 3);
  assert.equal(tilesTitled(page.app, '終わったゴールの完了').length, 0);
});

test('応答が変わって描き直されても、スクロール位置を描く前の位置に戻す', async (t) => {
  const { w, gamma } = await standardWorld(t);
  const page = await openList(w);
  page.ctx.scrollY = 321;
  page.scrolls.length = 0;
  const added = w.run(gamma, '20261211-010000-added', { startTime: day(11, '01:00:00') });
  await tick(page, () => tileOfRun(page.app, added), '応答が変わった後の描き直し');
  const last = page.scrolls.at(-1);
  assert.ok(last, '描き直しの後に scrollTo を呼んでいない');
  assert.equal(typeof last[0] === 'object' ? last[0].top : last[1], 321);
});

// ---------- フォーカス ----------
// 「ほか N件を表示」「すべて表示（ほか N件）」は、開くと描かれなくなる。押した後のフォーカスが body に落ちず、開いた枠へ移ること

const activeOf = (page) => page.document.activeElement;
function focusAndPress(page, root, text) {
  const el = byText(root, text);
  assert.ok(el, '「' + text + '」が出ていない');
  el.focus();
  assert.equal(activeOf(page), el, '「' + text + '」にフォーカスできない');
  el.click();
}
// 終わったタスクが 4件のゴール（「ほか 1件を表示」が出る）。tag はタスクと run の名前を分けるための接頭辞
function foldedGoal(w, repo, id, tag, patch) {
  w.goal(repo, id, patch);
  for (let i = 1; i <= 4; i++) w.startedTask(repo, { name: tag + i, goal_id: id, runs: [{ slug: `2026120${i}-000000-${tag}${i}`, startTime: day(i) }] });
}
// tasks.yaml にエントリが無い run を 25件（「すべて表示（ほか 5件）」が出る）
const looseRuns = (w, repo) => Array.from({ length: 25 }, (_, i) => w.run(repo, `202612${String(i + 1).padStart(2, '0')}-000000-run-${i + 1}`, { startTime: day(i + 1), updatedAt: day(i + 1, '00:10:00') }));

test('「ほか N件を表示」をフォーカスして押すと、フォーカスは開いたゴールの枠に移る（同じ goal_id の別のリポジトリのゴールの枠には移らない）', async (t) => {
  const w = createWorld(t);
  const SAME = uuid('5');
  foldedGoal(w, w.repo('xrepo'), SAME, 'x', { objective: 'X の目的' });
  foldedGoal(w, w.repo('yrepo'), SAME, 'y', { objective: 'Y の目的' });
  await w.start();
  const page = await openList(w);
  focusAndPress(page, goalFrame(page.app, 'X の目的'), 'ほか 1件を表示');
  await waitFor(() => tiles(goalFrame(page.app, 'X の目的')).length === 4, 'たたんだ分の表示');
  assert.ok(goalFrame(page.app, 'X の目的').contains(activeOf(page)), 'フォーカスが開いたゴールの枠に無い: ' + activeOf(page).localName);
  assert.equal(goalFrame(page.app, 'Y の目的').contains(activeOf(page)), false);
});

test('開いたゴールの枠に移ったフォーカスは、描き直しでゴールの順番が入れ替わっても同じゴールの枠に残る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  const B = uuid('b');
  foldedGoal(w, repo, uuid('a'), 'a', { objective: 'ゴール A', createdAt: day(5) });
  foldedGoal(w, repo, B, 'b', { objective: 'ゴール B', createdAt: day(1) });
  await w.start();
  const page = await openList(w);
  focusAndPress(page, goalFrame(page.app, 'ゴール A'), 'ほか 1件を表示');
  await waitFor(() => tiles(goalFrame(page.app, 'ゴール A')).length === 4, 'たたんだ分の表示');
  w.goal(repo, B, { objective: 'ゴール B', createdAt: day(9) }); // B のほうが新しくなり、A より前に並ぶ
  await tick(page, () => titlesIn(goalFrames(page.app)[0]).includes('ゴール B'), 'ゴールの順番が入れ替わった描き直し');
  assert.ok(goalFrame(page.app, 'ゴール A').contains(activeOf(page)), 'フォーカスがゴール A の枠に無い: ' + activeOf(page).localName);
  assert.equal(goalFrame(page.app, 'ゴール B').contains(activeOf(page)), false);
});

test('「すべて表示（ほか N件）」をフォーカスして押すと、フォーカスはバラのタスクの並びに移る', async (t) => {
  const w = createWorld(t);
  const runs = looseRuns(w, w.repo('alpha'));
  await w.start();
  const page = await openList(w);
  focusAndPress(page, page.app, 'すべて表示（ほか 5件）');
  await waitFor(() => tiles(page.app).length === 25, 'たたんだ分の表示');
  assert.ok(page.app.contains(activeOf(page)), 'フォーカスが一覧の中に無い: ' + activeOf(page).localName);
  // 最初から出ていたタイルも、開いて出たタイルも、フォーカスのある要素の中にある
  assert.ok(activeOf(page).contains(tileOfRun(page.app, runs[24])) && activeOf(page).contains(tileOfRun(page.app, runs[0])));
});

test('?demo=1（タイルがリンクにならない）でも、たたみの行を押した後のフォーカスは開いた枠に移る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('alpha');
  foldedGoal(w, repo, uuid('1'), 'g', { objective: '目的' });
  looseRuns(w, repo);
  await w.start();
  const page = await openList(w, '?demo=1');
  focusAndPress(page, page.app, 'ほか 1件を表示');
  await waitFor(() => tiles(goalFrames(page.app)[0]).length === 4, 'たたんだ分の表示');
  assert.ok(goalFrames(page.app)[0].contains(activeOf(page)), 'フォーカスがゴールの枠に無い: ' + activeOf(page).localName);
  focusAndPress(page, page.app, 'すべて表示（ほか 5件）');
  await waitFor(() => tiles(page.app).length === 29, 'たたんだ分の表示');
  assert.ok(page.app.contains(activeOf(page)), 'フォーカスが一覧の中に無い: ' + activeOf(page).localName);
  assert.equal(goalFrames(page.app)[0].contains(activeOf(page)), false);
});

test('絞り込みをフォーカスして押した後は、フォーカスは同じ絞り込みのボタンに残る', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  filterButton(page, '失敗').focus();
  filterButton(page, '失敗').click();
  await waitFor(() => tiles(page.app).length === FAILED_LABELS.length, '「失敗」の絞り込み');
  assert.equal(activeOf(page), filterButton(page, '失敗'));
});

test('「終了したゴール N件」をフォーカスして押すと、フォーカスは開いた終了したゴールの枠に移り、描き直されても残る。「閉じる」を押すと、開くボタンに戻る', async (t) => {
  const w = createWorld(t);
  const repo = w.repo('m1');
  foldedGoal(w, repo, uuid('1'), 'o', { objective: '開いているゴール' });
  w.goal(repo, uuid('2'), { objective: '終わったゴール', status: 'completed' });
  await w.start();
  const page = await openList(w);
  // 開いた後、移した先（終わったゴール）を見える位置まで動かす（並びの右に、枠の上端の高さで出て、画面の上に隠れることがあるため）
  const scrolled = [];
  Object.getPrototypeOf(page.app).scrollIntoView = function (opts) { scrolled.push([this, opts]); };
  t.after(() => { delete Object.getPrototypeOf(page.app).scrollIntoView; });
  focusAndPress(page, page.app, '終了したゴール 1件');
  await waitFor(() => goalFrames(page.app).length === 2, '終了したゴールの表示');
  assert.equal(activeOf(page), goalFrame(page.app, '終わったゴール'));
  assert.deepEqual(scrolled.map(([el, opts]) => [el === goalFrame(page.app, '終わったゴール'), opts?.block]), [[true, 'nearest']]);
  const added = w.run(repo, '20261211-000000-added', { startTime: day(11) });
  await tick(page, () => tileOfRun(page.app, added), '応答が変わった後の描き直し');
  assert.ok(byText(page.app, 'ほか 1件を表示'), '「ほか 1件を表示」が出ていない（fixture の誤り）');
  assert.equal(activeOf(page), goalFrame(page.app, '終わったゴール'));
  focusAndPress(page, mgrFrame(page.app, 'm1'), '閉じる');
  assert.equal(goalFrames(page.app).length, 1);
  assert.equal(activeOf(page), byText(page.app, '終了したゴール 1件'));
});

// ---------- ?demo=1 ----------

test('?demo=1 では、リポジトリ名・タスク名・ゴールの目的・PR の番号・マネージャーの枠の見出し・パスが、文字にも属性（title・リンク先）にも残らない', async (t) => {
  const w = createWorld(t);
  const repoA = w.repo('secretrepo'), repoB = w.repo('hiddenrepo');
  w.workspace(WS_ID, { id: WS_ID, name: 'kakushi-workspace', repositoryDirectories: [repoA] });
  w.goal(repoA, uuid('1'), { objective: 'ヒミツの目的', pullRequest: { number: 98765, url: 'https://github.com/secretorg/secretrepo/pull/98765' } });
  w.pendingTask(repoA, { name: 'himitsu-waiting', summary: 'ヒミツの待機', goal_id: uuid('1') });
  w.startedTask(repoA, { name: 'himitsu-done', summary: 'ヒミツの完了', goal_id: uuid('1'), runs: [{ slug: '20261201-000000-himitsu-done' }] });
  w.goal(repoB, uuid('2'), { objective: 'ナイショの目的' });
  w.startedTask(repoB, { name: 'naisho-loose', summary: 'ナイショのバラ', runs: [{ slug: '20261202-000000-naisho-loose' }] });
  w.run(repoB, '20261203-000000-himitsu-direct');
  await w.start();
  const SECRETS = ['secretrepo', 'hiddenrepo', 'kakushi-workspace', 'ヒミツ', 'ナイショ', 'himitsu', 'naisho', '98765', 'secretorg', w.root];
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
  // ?demo=1 なしでは実名が出ている（上の集め方で見つかること）
  const real = await openList(w);
  for (const s of SECRETS) assert.ok(leaks(real).some((v) => v.toLowerCase().includes(s.toLowerCase())), '?demo=1 なしの画面に「' + s + '」が出ていない（fixture か集め方の誤り）');
  const demo = await openList(w, '?demo=1');
  assert.deepEqual(leaks(demo), []);
  // 置き換えるだけで、枠とタイルの数は変えない
  assert.equal(tiles(demo.app).length, tiles(real.app).length);
  assert.equal(goalFrames(demo.app).length, goalFrames(real.app).length);
  assert.equal(shown(demo.app, '.mgr').length, shown(real.app, '.mgr').length);
});

// ---------- カラムの幅（レイアウトは計算しないので、枚数を決める関数を直接呼ぶ） ----------

// perMgr はマネージャーごとのゴールの枠の数（1枠にタイル 4枚）、loose はバラのタイルの数、doneBy はマネージャーごとの「終了したゴール」にたたんだ数
const layoutView = (perMgr, loose, hidden = 0, doneBy = []) => {
  const goals = (n) => Array.from({ length: n }, () => ({ g: {}, tiles: Array(4).fill({}), hidden: 0 }));
  return { mgrs: perMgr.map((n, i) => ({ m: {}, goals: goals(n), done: goals(doneBy[i] ?? 0), isDoneOpen: false })), loose: { tiles: Array(loose).fill({}), hidden } };
};
// mgrsW はマネージャーが 2つ以上のときの n 枚分の枠の幅、aloneW は 1つだけのときの幅
const mgrsW = (n) => n * (222 + 22) + (n - 1) * 12, aloneW = (n) => n * 222 + (n - 1) * 12 + 22, tilesW = (n) => n * 200 + (n - 1) * 12;
const plain = (v) => JSON.parse(JSON.stringify(v)); // vm の中で作られた値は、deepEqual の prototype の比較で別物になるため

test('横に 5枚入る幅では、左右の高さがなるべくそろうように分ける。片方が 0件ならもう片方が幅いっぱいになる', async (t) => {
  const { w } = await standardWorld(t);
  const { splitColumns, listLayout } = (await openList(w)).ctx;
  const split = (...a) => plain(splitColumns(layoutView(...a), (left) => 5 - left));
  assert.deepEqual(split([2], 8), { left: 2, right: 3 });
  assert.deepEqual(split([4, 1], 8), { left: 4, right: 1 });
  assert.deepEqual(split([1], 30), { left: 1, right: 4 });
  // 5枚の幅（マネージャーが 2つ以上）: 余白 64 + (ゴールの枠 222 + マネージャーの枠の線と余白 22)×5 + 隙間 12×4
  assert.deepEqual(plain(listLayout(64 + mgrsW(5), layoutView([5, 1], 0))), { isTwo: false, left: 5, right: 0 });
  assert.deepEqual(plain(listLayout(64 + mgrsW(5) - 1, layoutView([5, 1], 0))), { isTwo: false, left: 4, right: 0 });
  // マネージャーが 1つだけなら: 余白 64 + ゴールの枠 222×5 + 隙間 12×4 + 枠の線と余白 22
  assert.deepEqual(plain(listLayout(64 + aloneW(5), layoutView([5], 0))), { isTwo: false, left: 5, right: 0 });
  assert.deepEqual(plain(listLayout(64 + aloneW(5) - 1, layoutView([5], 0))), { isTwo: false, left: 4, right: 0 });
  assert.deepEqual(plain(listLayout(64 + 1000 + 48, layoutView([], 8))), { isTwo: false, left: 0, right: 5 });
});

test('枠は、上の空いている所へ詰めて並べる。左右の位置を渡すと、高さが変わっても左右は動かず、重ならない', async (t) => {
  const { w } = await standardWorld(t);
  const { packBoxes } = (await openList(w)).ctx;
  const box = (w, h) => ({ w, h });
  // 幅 324 に 100 の枠が横に 3枚（隙間 12）。4枚目は次の行ではなく、一番低い 2枚目の下に入る
  const four = [box(100, 300), box(100, 50), box(100, 200), box(100, 80)];
  const packed = plain(packBoxes(four, 324));
  assert.deepEqual(packed, { xs: [0, 112, 224, 112], ys: [0, 0, 0, 62], height: 300 });
  // 幅の違う枠: 2枚分の枠は、下にある枠のうち低いほうではなく、高いほうの下に入る
  assert.deepEqual(plain(packBoxes([box(100, 50), box(100, 90), box(212, 40)], 212)), { xs: [0, 112, 0], ys: [0, 0, 102], height: 142 });
  // 2枚目を開いて高くなっても、4枚目は 2枚目の下のまま
  four[1] = box(100, 400);
  assert.deepEqual(plain(packBoxes(four, 324, packed.xs)), { xs: packed.xs, ys: [0, 0, 0, 412], height: 492 });
  assert.deepEqual(plain(packBoxes([], 324)), { xs: [], ys: [], height: 0 });
  // 幅より広い枠は左端に置く
  assert.deepEqual(plain(packBoxes([box(400, 10), box(400, 10)], 324)).xs, [0, 0]);
});

test('たたんだタイルの数は、カラムの幅に影響しない', async (t) => {
  const { w } = await standardWorld(t);
  const { splitColumns } = (await openList(w)).ctx;
  assert.deepEqual(plain(splitColumns(layoutView([3], 20, 500), (left) => 6 - left)), plain(splitColumns(layoutView([3], 20, 1), (left) => 6 - left)));
});

test('左の枚数の上限は、マネージャーの枠の数と、ゴールの枠の数（「終了したゴール」にたたんだものも数える）の大きいほう。ゴールが全部終わったマネージャーも、横に並べられる', async (t) => {
  const { w } = await standardWorld(t);
  const { maxLeft, listLayout } = (await openList(w)).ctx;
  assert.equal(maxLeft(layoutView([0, 0, 0], 8)), 3);
  assert.equal(maxLeft(layoutView([1, 0, 0], 8, 0, [0, 3, 1])), 5);
  assert.equal(maxLeft(layoutView([4], 8)), 4);
  // 進行中のゴールが 1つ（タイル 4枚）と、ゴールが全部終わったマネージャーが 2つ。広い幅では、マネージャーの枠を横に並べて左を広げる
  assert.ok(listLayout(1728, layoutView([1, 0, 0], 20, 0, [3, 3, 1])).left >= 2);
});

test('左を広げてもマネージャーの欄が低くならない分け方は選ばない（枠が横に並びきっていて、広げた分が空くだけのため）', async (t) => {
  const { w } = await standardWorld(t);
  const { splitColumns, mgrsHeight } = (await openList(w)).ctx;
  // マネージャーの枠が 2つ（どちらもゴール 1枚）。左は 2枚より広げても低くならないので、右が低くても 2枚で止める
  const view = layoutView([1, 1], 2, 0, [5, 5]);
  assert.equal(mgrsHeight(view.mgrs, 3), mgrsHeight(view.mgrs, 2));
  assert.deepEqual(plain(splitColumns(view, (left) => 10 - left)), { left: 2, right: 8 });
});

test('どの幅でも左右の枚数は画面に収まり、横に 2枚しか入らない幅とスマホの幅では 1カラムになる', async (t) => {
  const { w } = await standardWorld(t);
  const { listLayout } = (await openList(w)).ctx;
  for (let width = 320; width <= 2600; width += 20) for (const [perMgr, loose] of [[[2], 8], [[4, 1], 8], [[1, 1, 1], 30], [[1], 1]]) {
    const { isTwo, left, right } = listLayout(width, layoutView(perMgr, loose));
    const mw = perMgr.length === 1 ? aloneW : mgrsW;
    const used = isTwo ? mw(left) + 49 + tilesW(right) : Math.max(mw(left), tilesW(right));
    assert.ok(used + 48 <= width, `幅 ${width} に ${used + 48} がはみ出す（左 ${left}・右 ${right}）`);
    if (isTwo) assert.ok(left >= 1 && right >= 1 && left + right >= 3 && left <= Math.max(perMgr.length, perMgr.reduce((a, b) => a + b)), JSON.stringify({ width, left, right }));
  }
  assert.deepEqual(plain(listLayout(375, layoutView([2], 8))), { isTwo: false, left: 1, right: 1 });
  assert.equal(listLayout(700, layoutView([2], 8)).isTwo, false);
  assert.equal(listLayout(1000, layoutView([2], 8)).isTwo, true);
});

test('画面を狭くすると、取得を待たずに 1カラムに描き直す', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  assert.equal(page.app.querySelectorAll('.list.two').length, 1);
  page.ctx.innerWidth = 375;
  page.resize();
  assert.equal(page.app.querySelectorAll('.list.two').length, 0);
  assert.equal(page.app.querySelectorAll('.list').length, 1);
});

// ---------- <run_dir> 固定 ----------

test('<run_dir> で起動したときの / は、今と同じく、その run の詳細を開く', async (t) => {
  const w = createWorld(t);
  const run = w.run(w.repo('alpha'), '20261201-000000-fixed');
  await w.start([run]);
  const page = await openPage(w);
  await waitFor(() => page.document.querySelector('#tl'), 'run の詳細の描画');
  assert.deepEqual(page.fetched.filter((u) => u.startsWith('/api/tasks')), []);
  assert.equal(isShown(page.document.getElementById('filters')), false);
});

// ---------- 取得の失敗 ----------

test('取得に失敗すると最後の画面を残してエラーを出し、次に取れたら「最終更新」に戻る', async (t) => {
  const { w } = await standardWorld(t);
  const page = await openList(w);
  const realFetch = page.ctx.fetch, upd = page.document.getElementById('upd');
  page.ctx.fetch = async () => ({ ok: false, status: 500 });
  await tick(page, () => has(upd, 'サーバーから取得できません'), 'エラーの表示');
  assert.equal(tiles(page.app).length, 10);
  page.ctx.fetch = realFetch;
  await tick(page, () => has(upd, '最終更新'), '復旧');
});
