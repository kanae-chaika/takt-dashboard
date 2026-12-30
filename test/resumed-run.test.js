// 実行: node --test test/resumed-run.test.js
// 失敗・中断などから再開した（やり直した）run の、前の run へのリンク。
// 応答（/api/state と /api/tasks の行の resumedFrom）と、描いた画面（run の詳細の「タスク」の枠と、一覧の行）の両方で見る
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDetail, openList, subParts } from './open-page.js';
import { createWorld } from './task-list-world.js';

const REMOTE = [1, 2, 3, 4].map((n) => 'remote-00000000-0000-4000-8000-00000000000' + n);
const OLD = '20261201-010000-task', NEW = '20261201-020000-task';
const at = (hour) => ({ startTime: `2026-12-01T0${hour}:00:00.000Z`, updatedAt: `2026-12-01T0${hour}:30:00.000Z` });
const taskText = (dir) => `Task: タスク\nTask directory: ${dir}\n\nImplement using only the files in the task directory.`;

async function getJson(w, url) {
  const res = await fetch(w.server.base + url);
  assert.equal(res.status, 200, url);
  return res.json();
}
const stateFrom = async (w, runDir) => (await getJson(w, '/api/state?run=' + encodeURIComponent(runDir))).resumedFrom;
const tilesByRun = async (w) => new Map((await getJson(w, '/api/tasks')).loose.map((x) => [x.runDir, x.resumedFrom]));
// 手元で失敗し、同じ worktree で再開したタスク。old は前の run の meta.json の値
function resumedTask(w, repo, old = { status: 'failed' }, next = {}) {
  return w.startedTask(repo, { name: 'task', summary: '再開したタスク', runs: [{ slug: OLD, ...at(1), ...old }, { slug: NEW, ...at(2), source_run_slug: OLD, resume_mode: 'requeue', ...next }] }).runDirs;
}
// run の詳細の「再開」の行。無ければ null。href はリンクでなければ null
function fromRow(page) {
  const rows = page.app.querySelectorAll('#tasksec .row.from');
  assert.ok(rows.length <= 1);
  return rows.length ? { text: rows[0].textContent, href: rows[0].querySelector('a')?.getAttribute('href') ?? null } : null;
}
const runOfHref = (href) => new URLSearchParams(href.slice(href.indexOf('?'))).get('run');

// ---------- 前の run の決め方 ----------
test('source_run_slug のある run は、同じ runs/ の中のその run を前の run にする。再開していない run は null', async (t) => {
  const w = createWorld(t), [oldRun, newRun] = resumedTask(w, w.repo('project'));
  await w.start();
  const expected = { runDir: oldRun, status: 'failed', startTime: at(1).startTime };
  assert.deepEqual(await stateFrom(w, newRun), expected);
  assert.equal(await stateFrom(w, oldRun), null);
  const tiles = await tilesByRun(w);
  assert.deepEqual([tiles.get(newRun), tiles.get(oldRun)], [expected, null]);
});

test('前の run の記録が無い（削除された）ときは、別の run で代えず、runDir などを null にする', async (t) => {
  const w = createWorld(t), [oldRun, newRun] = resumedTask(w, w.repo('project'));
  fs.rmSync(oldRun, { recursive: true });
  await w.start();
  assert.deepEqual(await stateFrom(w, newRun), { runDir: null, status: null, startTime: null });
});

for (const [condition, value] of [['自分自身', NEW], ['runs の外を指すパス', '../../other/.takt/runs/x'], ['「..」', '..']]) {
  test(`source_run_slug の値が壊れていても（${condition}）、別の場所を読まず、リンク先を作らない`, async (t) => {
    const w = createWorld(t), [, newRun] = resumedTask(w, w.repo('project'), undefined, { source_run_slug: value });
    await w.start();
    assert.equal((await stateFrom(w, newRun)).runDir, null);
  });
}

test('source_run_slug の値が文字列でなければ、再開した run として扱わない', async (t) => {
  const w = createWorld(t), [, newRun] = resumedTask(w, w.repo('project'), undefined, { source_run_slug: 5 });
  await w.start();
  assert.equal(await stateFrom(w, newRun), null);
});

test('一覧で探さない場所に置いて ?run= で開いた run でも、隣にある前の run を見つける', async (t) => {
  const w = createWorld(t), dir = path.join(w.root, 'elsewhere');
  w.repo('project');
  const oldRun = w.run(dir, OLD, { status: 'aborted', ...at(1) }), newRun = w.run(dir, NEW, { ...at(2), source_run_slug: OLD });
  await w.start();
  assert.deepEqual(await stateFrom(w, newRun), { runDir: oldRun, status: 'aborted', startTime: at(1).startTime });
});

test('source_run_slug の無いリモートの run は、指示書のディレクトリが同じ run のうち、直前に始まったものを前の run にする', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  const run = (i, hour, dir, status = 'failed') => w.run(repo, REMOTE[i], { status, ...at(hour), task: taskText(dir) });
  const first = run(0, 1, 'a'), second = run(1, 2, 'a'), other = run(2, 3, 'b'), last = run(3, 4, 'a', 'completed');
  await w.start();
  assert.deepEqual(await Promise.all([first, second, other, last].map(async (r) => (await stateFrom(w, r))?.runDir ?? null)), [null, first, null, second]);
});

test('手元の run は、指示書のディレクトリが同じでも、source_run_slug が無ければ再開した run にしない', async (t) => {
  const w = createWorld(t), [, newRun] = resumedTask(w, w.repo('project'), { status: 'failed', task: taskText('a') }, { source_run_slug: undefined, task: taskText('a') });
  await w.start();
  assert.equal(await stateFrom(w, newRun), null);
});

// ---------- 画面 ----------
for (const [status, long, short] of [['failed', '失敗した run', '失敗から再開'], ['aborted', '中止した run', '中止から再開'], ['completed', '完了した run', '完了から再開'], ['unknown', '前の run', '再開']]) {
  test(`前の run が ${status} のとき、run の詳細と一覧の行に、その状態に合わせた文言で、前の run へのリンクを出す`, async (t) => {
    const w = createWorld(t), [oldRun, newRun] = resumedTask(w, w.repo('project'), { status });
    await w.start();
    const row = fromRow(await openDetail(w, newRun));
    assert.match(row.text, new RegExp('^↩ ' + long + '（.+ 開始）から再開$'));
    assert.equal(runOfHref(row.href), oldRun);
    assert.equal(fromRow(await openDetail(w, oldRun)), null);

    const page = await openList(w, '?tab=loose&filter=completed');
    const line = page.app.querySelectorAll('.trow').find((r) => runOfHref(r.querySelector('a.tt')?.getAttribute('href') ?? '?') === newRun);
    assert.ok(line, '再開した run の行のタイトルが、その run へのリンクでない');
    assert.equal(line.localName, 'div', 'リンクの中にリンクを置かない');
    assert.equal(subParts(line).at(-1), short);
    assert.equal(runOfHref(line.querySelector('a.from').getAttribute('href')), oldRun);
  });
}

test('描き直しても、フォーカスは前の run の行と、前の run へのリンクのどちらにあったかを保つ（リンク先が同じなので）', async (t) => {
  const w = createWorld(t), repo = w.repo('project');
  const [oldRun] = [1, 2].map((hour, i) => w.run(repo, REMOTE[i], { status: 'failed', ...at(hour), task: taskText('a') }));
  await w.start();
  const page = await openList(w, '?tab=loose&filter=failed');
  for (const sel of ['a.trow', 'a.from']) {
    const el = page.app.querySelector(sel);
    assert.equal(runOfHref(el.getAttribute('href')), oldRun);
    el.focus();
    page.document.ctx.renderList();
    assert.notEqual(page.document.activeElement, el, '描き直されていない');
    assert.ok(page.document.activeElement.matches(sel), sel + ' からフォーカスが移った');
  }
});

test('前の run の記録が無いときは、リンクにせず文字で出す。一覧の行は、行全体のリンクのままにする', async (t) => {
  const w = createWorld(t), [oldRun, newRun] = resumedTask(w, w.repo('project'));
  fs.rmSync(oldRun, { recursive: true });
  await w.start();
  assert.deepEqual(fromRow(await openDetail(w, newRun)), { text: '↩ 再開した run（前の run の記録は見つかりません）', href: null });
  const row = (await openList(w, '?tab=loose&filter=completed')).app.querySelector('.trow');
  assert.equal(row.localName, 'a');
  assert.equal(subParts(row).at(-1), '再開');
});

test('?demo=1 では、再開の文言は残し、前の run のパスは出さない', async (t) => {
  const w = createWorld(t), [, newRun] = resumedTask(w, w.repo('project'));
  await w.start();
  const detail = await openDetail(w, newRun, '&demo=1');
  assert.match(fromRow(detail).text, /失敗した run/);
  assert.equal(fromRow(detail).href, null);
  const list = await openList(w, '?tab=loose&filter=completed&demo=1');
  assert.ok(subParts(list.app.querySelector('.trow')).includes('失敗から再開'));
  for (const page of [detail, list]) assert.equal(decodeURIComponent(page.app.innerHTML).includes(OLD), false);
});
