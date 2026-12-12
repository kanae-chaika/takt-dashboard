// 実行: node --test test/a11y.test.js
// 画面のキーボード操作・モーダル・ラベル（Issue #1 の指摘 11〜14）と、状態・レポートの取得失敗の表示・タスクキューのパスの表示（指摘 15・16）、レポートの Markdown プレビューと元のテキストの切替、
// 判定のモーダルからその step のレポートへの切替（Issue #51）、はみ出す表に合わせたモーダルの幅（Issue #50）、タスク欄の「run」と「タスク」の行（Issue #52）。
// bin/takt-dashboard を子プロセスで起動し、/ の HTML と、その中の <script> を node:vm で動かした結果で確認する。
// ブラウザは使えない（依存ライブラリを入れない）ので、テスト内の小さな DOM の代わり（FakeDocument）で動かす。
// FakeDocument は、ブラウザが行う次の動作だけを真似する:
//   - innerHTML を代入すると子要素を作り直す（前の要素は DOM から外れる。2 秒ごとの再描画で起きること）
//   - <dialog> だけが showModal() / close() を持つ。showModal() は中の最初のボタンへフォーカスを移し、close() は後から close イベントを出す
//   - Esc は dialog に cancel を出し、止められなければ close() する
//   - フォーカス中の <button> で Enter / Space を押すと click になる（<div> では何も起きない）
// レイアウトは計算しない（寸法はすべて 0）。モーダルの幅のテストは、document.onElement で作られた要素に寸法を与える
// HOME と cwd は一時ディレクトリにして、実環境の ~/.takt や ~/.config/takt-dashboard を読ませない
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { startDashboard, stopDashboard } from './helpers.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-test-')));
const HOME = path.join(ROOT, 'home');
const REPO = path.join(ROOT, 'repo');
const RUN = path.join(REPO, '.takt', 'runs', '20261029-100000-a11y');
const META = { status: 'completed', runSlug: '20261029-100000-a11y', workflow: 'default', currentIteration: 2, startTime: '2026-10-29T01:00:00.000Z', updatedAt: '2026-10-29T01:00:10.000Z' };

// 判定（plan の approved）・エラー（implement の error）・step に付くレポート（plan.md）・未分類のレポート（other.md）がそろう run。
// status が completed なので、plan の判定はタスク欄の最終判定・タイムライン・経路のノードの 3 か所に同じ data-ji で出る
const EVENTS = [
  { type: 'step_start', step: 'plan', iteration: 1, workflow: 'default', provider: 'claude', timestamp: '2026-10-29T01:00:01.000Z' },
  { type: 'phase_start', step: 'plan', iteration: 1, phaseName: 'execute', timestamp: '2026-10-29T01:00:01.500Z' },
  { type: 'phase_complete', step: 'plan', iteration: 1, phaseName: 'execute', status: 'done', content: '計画しました', timestamp: '2026-10-29T01:00:02.000Z' },
  { type: 'phase_judge_stage', step: 'plan', iteration: 1, stage: 1, method: 'structured_output', status: 'done', response: '{"reason":"要件を満たす"}', timestamp: '2026-10-29T01:00:03.000Z' },
  { type: 'phase_complete', step: 'plan', iteration: 1, phaseName: 'judge', status: 'done', content: 'approved', timestamp: '2026-10-29T01:00:03.500Z' },
  { type: 'step_complete', step: 'plan', iteration: 1, status: 'done', timestamp: '2026-10-29T01:00:04.000Z' },
  { type: 'step_start', step: 'implement', iteration: 2, workflow: 'default', provider: 'claude', timestamp: '2026-10-29T01:00:05.000Z' },
  { type: 'phase_complete', step: 'implement', iteration: 2, phaseName: 'execute', status: 'error', error: '実装に失敗しました', timestamp: '2026-10-29T01:00:06.000Z' },
  { type: 'step_complete', step: 'implement', iteration: 2, status: 'error', content: '実装に失敗しました', timestamp: '2026-10-29T01:00:07.000Z' },
];

let server, HTML, SCRIPT;

before(async () => {
  fs.mkdirSync(HOME, { recursive: true });
  fs.mkdirSync(path.join(RUN, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(RUN, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(RUN, 'meta.json'), JSON.stringify(META));
  fs.writeFileSync(path.join(RUN, 'logs', 'a.jsonl'), EVENTS.map((e) => JSON.stringify(e)).join('\n') + '\n');
  // mtime はどの step の時間帯にも入らないので、plan.md はファイル名で plan の行に付き、other.md は未分類になる
  fs.writeFileSync(path.join(RUN, 'reports', 'plan.md'), 'plan のレポート\n');
  fs.writeFileSync(path.join(RUN, 'reports', 'other.md'), 'どの step にも付かないレポート\n');
  // PATH を空にして、手元にインストールされた takt 本体を読ませない
  server = await startDashboard({ cwd: REPO, home: HOME, args: [RUN], env: { PATH: '', TAKT_DASHBOARD_ROOTS: '' } });
  HTML = await (await fetch(server.base + '/')).text();
  SCRIPT = HTML.match(/<script>([\s\S]*)<\/script>/)[1];
});

after(async () => {
  await stopDashboard(server);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ---------- FakeDocument ----------

const VOID = new Set(['img', 'br', 'input', 'meta', 'link', 'hr']);
const unescapeHtml = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');
const unescapeCss = (s) => s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (m, hex, ch) => hex ? String.fromCodePoint(parseInt(hex, 16)) : ch);

// 複合セレクタ（tag#id.class[attr="v"]）を条件の配列にする
function parseCompound(src) {
  const conds = []; let s = src;
  const m0 = s.match(/^([a-zA-Z*][\w-]*)/); if (m0) { if (m0[1] !== '*') conds.push((el) => el.localName === m0[1].toLowerCase()); s = s.slice(m0[0].length); }
  while (s) {
    let m;
    if ((m = s.match(/^#((?:\\.|[\w-])+)/))) { const id = unescapeCss(m[1]); conds.push((el) => el.getAttribute('id') === id); }
    else if ((m = s.match(/^\.((?:\\.|[\w-])+)/))) { const c = unescapeCss(m[1]); conds.push((el) => el.classList.contains(c)); }
    else if ((m = s.match(/^\[\s*([\w-]+)\s*(?:=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\]\s]+))\s*)?\]/))) {
      const name = m[1], raw = m[2] ?? m[3] ?? m[4];
      const v = raw === undefined ? undefined : unescapeCss(raw);
      conds.push((el) => el.hasAttribute(name) && (v === undefined || el.getAttribute(name) === v));
    }
    else throw new Error('FakeDocument が扱えないセレクタ: ' + src);
    s = s.slice(m[0].length);
  }
  return (el) => conds.every((c) => c(el));
}
// セレクタを、[] と引用符の外にある区切り文字で分ける（CSS.escape は「1」を「\31 」にするので、値の中に空白が入ることがある）
function splitOutside(src, isSep) {
  const out = []; let cur = '', quote = null, depth = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') { cur += ch + (src[i + 1] ?? ''); i++; continue; }
    if (quote) { if (ch === quote) quote = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[') depth++;
    else if (ch === ']') depth--;
    else if (depth === 0 && isSep(ch)) { out.push(cur); out.push(ch); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}
// 子孫（空白）と子（>）の結合子だけ扱う
function matchesSelector(el, selector) {
  return splitOutside(selector, (ch) => ch === ',').filter((p) => p !== ',').some((one) => {
    const parts = splitOutside(one.trim(), (ch) => /\s|>/.test(ch)).map((p) => p.trim()).filter(Boolean);
    const test = (node, i) => {
      if (!parseCompound(parts[i])(node)) return false;
      if (i === 0) return true;
      if (parts[i - 1] === '>') return node.parentElement ? test(node.parentElement, i - 2) : false;
      for (let p = node.parentElement; p; p = p.parentElement) if (test(p, i - 1)) return true;
      return false;
    };
    return test(el, parts.length - 1);
  });
}

class FakeEvent {
  constructor(type, init = {}) { Object.assign(this, { bubbles: true, cancelable: true, key: undefined, repeat: false }, init); this.type = type; this.defaultPrevented = false; this.isStopped = false; }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this.isStopped = true; }
}

class Listeners {
  constructor() { this.map = {}; }
  add(type, fn) { (this.map[type] ??= []).push(fn); }
  remove(type, fn) { this.map[type] = (this.map[type] ?? []).filter((f) => f !== fn); }
  fire(type, ev, thisArg) { for (const fn of [...(this.map[type] ?? [])]) fn.call(thisArg, ev); }
}

class FakeElement {
  constructor(doc, tag, attrs = {}) {
    this.ownerDocument = doc; this.localName = tag.toLowerCase(); this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs }; this.children = []; this.parentElement = null; this.parentNode = null;
    this.style = {}; this._text = ''; this._html = ''; this.listeners = new Listeners();
    this.scrollTop = 0; this.scrollLeft = 0; this.scrollHeight = 0; this.scrollWidth = 0; this.clientHeight = 0; this.clientWidth = 0;
    if (this.localName === 'dialog') { this.open = false; this.isModal = false; this.showModalCount = 0; }
  }
  get id() { return this.attrs.id ?? ''; }
  get className() { return this.attrs.class ?? ''; }
  get classList() { const list = (this.attrs.class ?? '').split(/\s+/).filter(Boolean); return { contains: (c) => list.includes(c), add() {}, remove() {}, toggle() {} }; }
  get dataset() { const d = {}; for (const [k, v] of Object.entries(this.attrs)) if (k.startsWith('data-')) d[k.slice(5).replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = v; return d; }
  get isConnected() { for (let n = this; n; n = n.parentNode) if (n === this.ownerDocument) return true; return false; }
  getAttribute(n) { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  removeAttribute(n) { delete this.attrs[n]; }
  hasAttribute(n) { return Object.hasOwn(this.attrs, n); }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this._detachChildren(); }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); this._detachChildren(); parseInto(this, this._html); }
  _detachChildren() { for (const c of this.children) { c.parentElement = null; c.parentNode = null; } this.children = []; }
  appendChild(c) { c.parentElement = this; c.parentNode = this; this.children.push(c); return c; }
  contains(n) { for (let p = n; p; p = p.parentElement) if (p === this) return true; return false; }
  descendants() { const out = []; const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } }; walk(this); return out; }
  querySelectorAll(sel) { return this.descendants().filter((el) => matchesSelector(el, sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  matches(sel) { return matchesSelector(this, sel); }
  closest(sel) { for (let p = this; p; p = p.parentElement) if (p.matches(sel)) return p; return null; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
  addEventListener(t, fn) { this.listeners.add(t, fn); }
  removeEventListener(t, fn) { this.listeners.remove(t, fn); }
  dispatchEvent(ev) { return this.ownerDocument.dispatch(this, ev); }
  // ブラウザでフォーカスできる要素だけ受け付ける（href の無い <a> や tabindex の無い <div> はフォーカスできない）
  get isFocusable() { return this.localName === 'button' || this.localName === 'select' || this.hasAttribute('tabindex') || (this.localName === 'a' && this.hasAttribute('href')); }
  focus() { if (this.isConnected && this.isFocusable) this.ownerDocument._focused = this; }
  click() { this.dispatchEvent(new FakeEvent('click')); }
  showPicker() {}
  // <dialog> の動作（HTML 仕様の showModal / close / cancel のうち、このテストで使う部分）
  showModal() {
    if (this.localName !== 'dialog') throw new TypeError('showModal is not a function');
    this.showModalCount++;
    if (this.open) return;
    this.open = true; this.isModal = true;
    const first = this.descendants().find((el) => el.isFocusable || el.hasAttribute('autofocus'));
    (first ?? this).focus();
  }
  show() { if (this.localName !== 'dialog') throw new TypeError('show is not a function'); this.open = true; }
  close() {
    if (this.localName !== 'dialog') throw new TypeError('close is not a function');
    if (!this.open) return;
    this.open = false; this.isModal = false;
    // ブラウザは close イベントを後のタスクで出す
    setImmediate(() => this.dispatchEvent(new FakeEvent('close', { bubbles: false, cancelable: false })));
  }
}
// dialog と close ボタンだけ関数を持たせる（<div> に showModal があるように見せない）
for (const k of ['showModal', 'show', 'close']) {
  const impl = FakeElement.prototype[k];
  Object.defineProperty(FakeElement.prototype, k, { get() { return this.localName === 'dialog' ? impl : undefined; } });
}

// 生成される HTML の範囲で動く簡易パーサー（テキストは扱わず要素だけ作る）
function parseInto(parent, html) {
  const doc = parent.ownerDocument;
  const stack = [parent];
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = re.exec(html))) {
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) { const i = stack.map((n) => n.localName).lastIndexOf(tag); if (i > 0) stack.length = i; continue; }
    const attrs = {};
    for (const a of m[3].matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1].toLowerCase()] = unescapeHtml(a[2] ?? a[3] ?? a[4] ?? '');
    const el = new FakeElement(doc, tag, attrs);
    stack[stack.length - 1].appendChild(el);
    if (doc.onElement) doc.onElement(el); // レイアウトを計算しないので、寸法が要るテストはここで与える
    if (!m[4] && !VOID.has(tag)) stack.push(el);
  }
}

class FakeDocument {
  constructor(bodyHtml) {
    this.listeners = new Listeners();
    this.body = new FakeElement(this, 'body');
    this.body.parentNode = this;
    this.body.innerHTML = bodyHtml;
    this._focused = null;
  }
  get activeElement() { return this._focused && this._focused.isConnected ? this._focused : this.body; }
  getElementById(id) { return this.body.descendants().find((el) => el.id === id) ?? null; }
  querySelectorAll(sel) { return this.body.querySelectorAll(sel); }
  querySelector(sel) { return this.body.querySelector(sel); }
  addEventListener(t, fn) { this.listeners.add(t, fn); }
  removeEventListener(t, fn) { this.listeners.remove(t, fn); }
  // 要素 → 親 → document の順に伝える。インラインの onclick 属性（× ボタン）も実行する
  dispatch(target, ev) {
    ev.target = target;
    const path = []; for (let n = target; n; n = n.parentElement) path.push(n);
    for (const n of path) {
      ev.currentTarget = n;
      const inline = n.getAttribute('on' + ev.type);
      if (inline) new vm.Script(inline).runInContext(this.ctx);
      n.listeners.fire(ev.type, ev, n);
      if (ev.isStopped || !ev.bubbles) return !ev.defaultPrevented;
    }
    ev.currentTarget = this;
    this.listeners.fire(ev.type, ev, this);
    return !ev.defaultPrevented;
  }
}

const cssEscape = (s) => String(s).replace(/^(\d)|[^\w-]/g, (m, d) => d !== undefined ? '\\' + d.charCodeAt(0).toString(16) + ' ' : '\\' + m);

// / の HTML を読み込んだ 1 枚のページ。<script> を vm で実行し、/api/state と /api/report は起動中のサーバーに取りに行く
function loadPage(localStorage = { getItem: () => null, setItem() {}, removeItem() {} }, search = '') { // localStorage は、保存済みの値がある状態を作るテストだけ差し替える。search は ?demo=1 で開くテストだけ渡す
  const bodyHtml = HTML.match(/<body>([\s\S]*?)<script>/)[1];
  const document = new FakeDocument(bodyHtml);
  const ctx = {
    document, console, URLSearchParams, CSS: { escape: cssEscape },
    location: { search, pathname: '/' }, history: { replaceState() {} },
    localStorage,
    fetch: (u) => fetch(server.base + u),
    // 2 秒ごとの tick はテストが rerender() で明示的に呼ぶ
    setInterval: () => 0, setTimeout,
    // resize などの window のイベントは、テストが listeners.fire で起こす
    scrollY: 0, scrollTo() {}, listeners: new Listeners(), addEventListener(t, fn) { this.listeners.add(t, fn); },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  document.ctx = ctx;
  // 構文エラー（テンプレートリテラル内のエスケープ漏れなど）はここで投げる
  new vm.Script(SCRIPT, { filename: 'takt-dashboard-browser.js' }).runInContext(ctx);
  return { document, ctx, viewer: document.getElementById('viewer') };
}

// 待つ上限。条件が満たされた時点で抜けるので、通るテストの所要時間は変わらない。
// 1.5 秒だと GitHub Actions の windows-latest で最初の描画が間に合わず落ちることがあった（1.9 秒かかった回がある）
const WAIT_TIMEOUT_MS = 10000;
async function waitFor(cond, what, ms = WAIT_TIMEOUT_MS) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(what + ' を待ったがタイムアウト');
    await new Promise((r) => setTimeout(r, 10));
  }
}
const settle = () => new Promise((r) => setImmediate(r));

// 最初の描画（読み込み時の tick）が終わったページ
async function renderedPage() {
  const page = loadPage();
  await waitFor(() => page.document.querySelector('#tl table'), '最初の描画');
  return page;
}

// フォーカスしてキーを押す。<button> ではブラウザと同じく Enter / Space が click になる
function press(page, el, key) {
  el.focus();
  const target = page.document.activeElement;
  const ev = new FakeEvent('keydown', { key });
  target.dispatchEvent(ev);
  if (!ev.defaultPrevented && target.localName === 'button' && (key === 'Enter' || key === ' ')) target.dispatchEvent(new FakeEvent('click'));
  return ev;
}
// Esc: ブラウザは keydown の後、モーダルの dialog に cancel を出し、止められなければ閉じる
function pressEscape(page) {
  const ev = new FakeEvent('keydown', { key: 'Escape' });
  page.document.activeElement.dispatchEvent(ev);
  const v = page.viewer;
  if (v.localName === 'dialog' && v.open) { const c = new FakeEvent('cancel', { bubbles: false }); v.dispatchEvent(c); if (!c.defaultPrevented) v.close(); }
}
const title = (page) => page.document.getElementById('vtitle').textContent;
// 要素どうしを assert.equal で比べると、失敗時に DOM 全体（循環参照）を表示しようとして止まるので、同一かどうかと要素の説明だけを出す
const describe = (el) => el ? el.localName + (el.className ? '.' + el.className.trim().replace(/\s+/g, '.') : '') + JSON.stringify(el.dataset) + (el.isConnected ? '' : '（DOM から外れている）') : 'null';
const assertSameElement = (actual, expected, msg = '') => assert.ok(actual === expected, msg + ' 実際: ' + describe(actual) + ' 期待: ' + describe(expected));
// 開く要素（レポート・判定・エラー）。class と data 属性で選ぶ（タグは問わない）
const openers = (page) => page.document.querySelectorAll('.rep[data-rel], .judge[data-ji], .judge[data-ei]');

// ---------- 指摘 14: run の選択のラベル ----------

test('run を選ぶプルダウン（#runsel）に aria-label「表示する run」が付いている', () => {
  const page = loadPage();
  assert.equal(page.document.getElementById('runsel').getAttribute('aria-label'), '表示する run');
});

// ---------- 指摘 12・13: モーダル ----------

test('モーダル（#viewer）は <dialog> で、再描画で置き換わる #app の外にある', () => {
  const page = loadPage();
  assert.equal(page.viewer.localName, 'dialog');
  assert.equal(page.document.getElementById('app').contains(page.viewer), false);
});

test('モーダルはタイトル（#vtitle）を名前として読ませ、× ボタンには「閉じる」という名前が付いている', () => {
  const page = loadPage();
  assert.equal(page.viewer.getAttribute('aria-labelledby'), 'vtitle');
  assert.ok(page.document.getElementById('vtitle'));
  assert.equal(page.viewer.querySelector('button[onclick="closeViewer()"]').getAttribute('aria-label'), '閉じる');
});

test('モーダルの本文（#vbody）は Tab でフォーカスでき（キーボードでスクロールするため）、タイトルを名前に持つ領域になっている', () => {
  const page = loadPage();
  const body = page.document.getElementById('vbody');
  assert.equal(body.getAttribute('tabindex'), '0');
  assert.equal(body.getAttribute('role'), 'region');
  assert.equal(body.getAttribute('aria-labelledby'), 'vtitle');
});

// ---------- 指摘 11: キーボードで開ける要素 ----------

test('レポート・判定・エラーを開く要素は、タスク欄・タイムライン・未分類のレポートのすべてで <button type="button"> になっている', async () => {
  const page = await renderedPage();
  const d = page.document;
  // fixture が想定どおりの要素を作っていることを先に確かめる（0 件だとこのテストは何も確かめない）
  assert.ok(d.querySelector('#tl .rep[data-rel="plan.md"]'), 'タイムラインのレポート');
  assert.ok(d.querySelector('#reps .rep[data-rel="other.md"]'), '未分類のレポート');
  assert.ok(d.querySelector('#tl .judge[data-ji]'), 'タイムラインの判定');
  assert.ok(d.querySelector('#tl .judge[data-ei]'), 'タイムラインのエラー');
  assert.equal(d.querySelectorAll('.judge[data-ji]').length, 2, 'タスク欄の最終判定とタイムラインの判定');
  for (const el of openers(page)) {
    assert.equal(el.localName, 'button', el.className + ' ' + JSON.stringify(el.dataset));
    assert.equal(el.getAttribute('type'), 'button', el.className + ' ' + JSON.stringify(el.dataset));
  }
});

// レポートだけあるノード（.node.has-r）も開ける。それは「経路のカードからレポートを開く」の節で確かめる
test('経路のノードは、判定があるもの（.node.has-j）に role="button" tabindex="0" が付き、判定もレポートも無いものには付かない', async () => {
  const page = await renderedPage();
  const nodes = page.document.querySelectorAll('#path .node');
  const withJudge = nodes.filter((n) => n.classList.contains('has-j'));
  const withoutJudge = nodes.filter((n) => !n.classList.contains('has-j'));
  assert.equal(withJudge.length, 1, 'plan のノード');
  assert.equal(withoutJudge.length, 1, 'implement のノード（エラーで判定なし）');
  assert.equal(withJudge[0].getAttribute('role'), 'button');
  assert.equal(withJudge[0].getAttribute('tabindex'), '0');
  assert.equal(withoutJudge[0].hasAttribute('tabindex'), false);
  assert.equal(withoutJudge[0].hasAttribute('role'), false);
});

// 判定ラベルの色分けは 3 か所（タイムライン・タスク欄の最終判定・経路のノード）で同じにする。
// fixture の approved を needs_fix に差し替えた応答を返し、経路だけが赤になる（以前の挙動）ことが無いのを確かめる
test('needs_fix の判定は、経路のノードと同じく、タイムラインとタスク欄のボタンも赤（j-rejected）になる', async () => {
  const page = await renderedPage();
  const real = await (await fetch(server.base + '/api/state')).text();
  assert.ok(real.includes('"label":"approved"'), '前提: fixture の plan の判定は approved');
  const needsFix = real.replaceAll('"label":"approved"', '"label":"needs_fix"');
  stubState(page, () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(needsFix) }));
  await page.ctx.tick();
  for (const sel of ['#tl .judge[data-ji]', 'section.c2 .judge[data-ji]', '#path .node.has-j .jl']) {
    const el = page.document.querySelector(sel);
    assert.ok(el, sel);
    assert.match(el.getAttribute('title'), /^needs_fix/, sel + ' のラベル'); // FakeDocument の textContent は innerHTML の中の文字を返さないので title で見る
    assert.ok(el.classList.contains('j-rejected'), sel + ' の class: ' + el.className);
  }
});

test('クリックで、レポート・判定・エラーがモーダル表示（showModal）で開き、表示内容は今までどおり', async (t) => {
  const cases = [
    { name: 'タイムラインのレポート', sel: '#tl .rep[data-rel="plan.md"]', title: 'plan.md', body: 'plan のレポート\n' },
    { name: '未分類のレポート', sel: '#reps .rep[data-rel="other.md"]', title: 'other.md', body: 'どの step にも付かないレポート\n' },
    { name: 'タイムラインの判定', sel: '#tl .judge[data-ji]', title: 'plan の判定（iter 1）', bodyHas: 'reason: 要件を満たす' },
    { name: 'タスク欄の最終判定', sel: 'section.c2 .judge[data-ji]', title: 'plan の判定（iter 1）', bodyHas: 'reason: 要件を満たす' },
    { name: 'エラー', sel: '#tl .judge[data-ei]', title: 'implement のエラー', bodyHas: '実装に失敗しました' },
    { name: '経路のノード', sel: '#path .node.has-j', title: 'plan の判定（iter 1）', bodyHas: 'reason: 要件を満たす' },
  ];
  for (const c of cases) {
    await t.test(c.name, async () => {
      const page = await renderedPage();
      const el = page.document.querySelector(c.sel);
      assert.ok(el, c.sel);
      el.click();
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      assert.equal(page.viewer.isModal, true, 'show() ではなく showModal() で開く');
      assert.equal(title(page), c.title);
      const body = page.document.getElementById('vbody').textContent;
      if (c.body !== undefined) assert.equal(body, c.body); else assert.ok(body.includes(c.bodyHas), body);
    });
  }
});

test('フォーカスした要素で Enter を押すと開く（ボタンは標準の click、経路のノードは keydown で）', async (t) => {
  const cases = [
    { name: 'レポート', sel: '#tl .rep[data-rel="plan.md"]', title: 'plan.md' },
    { name: '判定', sel: '#tl .judge[data-ji]', title: 'plan の判定（iter 1）' },
    { name: 'エラー', sel: '#tl .judge[data-ei]', title: 'implement のエラー' },
    { name: '経路のノード', sel: '#path .node.has-j', title: 'plan の判定（iter 1）' },
  ];
  for (const c of cases) {
    await t.test(c.name, async () => {
      const page = await renderedPage();
      const el = page.document.querySelector(c.sel);
      el.focus();
      assertSameElement(page.document.activeElement, el, 'Tab で移れる（フォーカスできる）');
      press(page, el, 'Enter');
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      assert.equal(title(page), c.title);
    });
  }
});

test('経路のノードで Space を押すと判定が開き、ページのスクロール（Space の既定動作）は止める', async () => {
  const page = await renderedPage();
  const node = page.document.querySelector('#path .node.has-j');
  const ev = press(page, node, ' ');
  assert.equal(ev.defaultPrevented, true);
  assert.equal(page.viewer.open, true);
  assert.equal(title(page), 'plan の判定（iter 1）');
});

test('判定もレポートも無い経路のノードやノード以外では、Enter / Space を押しても開かない', async () => {
  const page = await renderedPage();
  const plain = page.document.querySelectorAll('#path .node').find((n) => !n.classList.contains('has-j'));
  assert.equal(plain.classList.contains('has-r'), false, 'implement のノードにはレポートも無い（前提）');
  // フォーカスできない要素には keydown が届かないので、届いた場合（誤って tabindex を付けた等）を想定して直接送る
  for (const key of ['Enter', ' ']) {
    plain.dispatchEvent(new FakeEvent('keydown', { key }));
    page.document.getElementById('tl').dispatchEvent(new FakeEvent('keydown', { key }));
  }
  assert.equal(page.viewer.open, false);
});

test('開くと、フォーカスがモーダルの中へ移る', async () => {
  const page = await renderedPage();
  press(page, page.document.querySelector('#tl .judge[data-ji]'), 'Enter');
  assert.equal(page.viewer.open, true);
  assert.equal(page.viewer.contains(page.document.activeElement), true, String(page.document.activeElement.localName));
});

test('Esc・× ボタン・背景のクリックで閉じ、フォーカスは開く前の要素に戻る', async (t) => {
  const closers = {
    'Esc': (page) => pressEscape(page),
    '× ボタン': (page) => page.viewer.querySelector('.head button[onclick="closeViewer()"]').click(),
    '背景のクリック': (page) => { page.viewer.dispatchEvent(new FakeEvent('mousedown')); page.viewer.dispatchEvent(new FakeEvent('click')); },
  };
  const openersBy = { 'レポート': '#tl .rep[data-rel="plan.md"]', '判定': '#tl .judge[data-ji]', 'エラー': '#tl .judge[data-ei]', '経路のノード': '#path .node.has-j' };
  for (const [how, close] of Object.entries(closers)) {
    for (const [what, sel] of Object.entries(openersBy)) {
      await t.test(what + ' を開いて ' + how + ' で閉じる', async () => {
        const page = await renderedPage();
        const el = page.document.querySelector(sel);
        press(page, el, 'Enter');
        await waitFor(() => page.viewer.open, 'モーダルが開く');
        close(page);
        await settle(); await settle();
        assert.equal(page.viewer.open, false);
        assertSameElement(page.document.activeElement, el);
      });
    }
  }
});

test('モーダルの中で押して背景で離した（文字の選択）ときは閉じない', async () => {
  const page = await renderedPage();
  press(page, page.document.querySelector('#tl .judge[data-ji]'), 'Enter');
  page.document.getElementById('vbody').dispatchEvent(new FakeEvent('mousedown'));
  page.viewer.dispatchEvent(new FakeEvent('click'));
  await settle();
  assert.equal(page.viewer.open, true);
});

test('閉じた後にもう一度開ける（閉じたときの状態が次の表示を妨げない）', async () => {
  const page = await renderedPage();
  const el = page.document.querySelector('#tl .judge[data-ji]');
  press(page, el, 'Enter');
  pressEscape(page);
  await settle(); await settle();
  press(page, page.document.querySelector('#tl .judge[data-ei]'), 'Enter');
  assert.equal(page.viewer.open, true);
  assert.notEqual(page.viewer.style.display, 'none');
  assert.equal(title(page), 'implement のエラー');
});

// ---------- 2 秒ごとの再描画をまたぐ ----------

// meta.json の updatedAt を変えて /api/state の応答を変え、tick() に #app を描き直させる
async function rerender(page, n) {
  fs.writeFileSync(path.join(RUN, 'meta.json'), JSON.stringify({ ...META, updatedAt: '2026-10-29T01:00:' + String(20 + n).padStart(2, '0') + '.000Z' }));
  await page.ctx.tick();
}

test('モーダルを開いている間に再描画が走っても、開いたまま・フォーカスはモーダルの中のまま', async () => {
  const page = await renderedPage();
  const opener = page.document.querySelector('#tl .judge[data-ji]');
  press(page, opener, 'Enter');
  const focused = page.document.activeElement;
  await rerender(page, 1);
  await settle();
  assert.equal(opener.isConnected, false, '再描画で #app の中が作り直されている（前提）');
  assert.equal(page.viewer.open, true);
  assert.equal(page.viewer.contains(page.document.activeElement), true);
  assertSameElement(page.document.activeElement, focused);
  assert.equal(title(page), 'plan の判定（iter 1）');
});

test('開いている間に再描画で開いた要素が作り直されても、閉じると作り直された同じ位置の要素にフォーカスが戻る', async (t) => {
  // plan の判定は同じ data-ji で、タスク欄（1 つ目）・タイムライン（2 つ目）・経路のノードに出る。種類と順番で見分けられることを確かめる
  const cases = [
    { name: 'タイムラインの判定（同じ data-ji の 2 つ目）', pick: (d) => d.querySelectorAll('.judge[data-ji]')[1], same: (d) => d.querySelectorAll('.judge[data-ji]')[1] },
    { name: 'タスク欄の最終判定（同じ data-ji の 1 つ目）', pick: (d) => d.querySelectorAll('.judge[data-ji]')[0], same: (d) => d.querySelectorAll('.judge[data-ji]')[0] },
    { name: '経路のノード', pick: (d) => d.querySelector('#path .node.has-j'), same: (d) => d.querySelector('#path .node.has-j') },
    { name: 'エラー', pick: (d) => d.querySelector('#tl .judge[data-ei]'), same: (d) => d.querySelector('#tl .judge[data-ei]') },
    { name: '未分類のレポート', pick: (d) => d.querySelector('#reps .rep[data-rel="other.md"]'), same: (d) => d.querySelector('#reps .rep[data-rel="other.md"]') },
  ];
  let n = 10;
  for (const c of cases) {
    await t.test(c.name, async () => {
      const page = await renderedPage();
      const d = page.document;
      const el = c.pick(d);
      press(page, el, 'Enter');
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      await rerender(page, n++);
      assert.equal(el.isConnected, false, '再描画で作り直されている（前提）');
      pressEscape(page);
      await settle(); await settle();
      const expected = c.same(d);
      assert.ok(expected && expected.isConnected);
      assertSameElement(d.activeElement, expected, '戻った先');
    });
  }
});

test('#app の中の要素にフォーカスがあるときに再描画が走っても、作り直された同じ位置の要素にフォーカスが残る', async (t) => {
  const cases = [
    { name: 'タイムラインの判定（同じ data-ji の 2 つ目）', pick: (d) => d.querySelectorAll('.judge[data-ji]')[1] },
    { name: 'タスク欄の最終判定（同じ data-ji の 1 つ目）', pick: (d) => d.querySelectorAll('.judge[data-ji]')[0] },
    { name: '経路のノード', pick: (d) => d.querySelector('#path .node.has-j') },
    { name: 'エラー', pick: (d) => d.querySelector('#tl .judge[data-ei]') },
    { name: '未分類のレポート', pick: (d) => d.querySelector('#reps .rep[data-rel="other.md"]') },
  ];
  let n = 30;
  for (const c of cases) {
    await t.test(c.name, async () => {
      const page = await renderedPage();
      const d = page.document;
      const el = c.pick(d);
      el.focus();
      assertSameElement(d.activeElement, el, 'フォーカスした（前提）');
      await rerender(page, n++);
      assert.equal(el.isConnected, false, '再描画で作り直されている（前提）');
      const expected = c.pick(d);
      assert.ok(expected && expected.isConnected);
      assertSameElement(d.activeElement, expected, '再描画後のフォーカス');
    });
  }
});

test('タスク欄のリポジトリ・Issue・PR のリンクにフォーカスがあるときに再描画が走っても、作り直された同じリンクにフォーカスが残る', async (t) => {
  // この run の fixture には tasks.yaml が無いので、/api/state の応答にリンクを足して描かせる。呼ぶたびに updatedAt を変えて応答を変える
  const REPO_URL = 'https://github.com/example/my-repo';
  const real = JSON.parse(await (await fetch(server.base + '/api/state?run=' + encodeURIComponent(RUN))).text());
  const currentTask = { name: 'task-a11y', summary: 'Issue #29 も見る', issue: '28', issues: [{ number: 28, url: REPO_URL + '/issues/28' }, { number: 29, url: REPO_URL + '/issues/29' }], pr: { number: 30, url: REPO_URL + '/pull/30' }, branch: '', raw: '' };
  const cases = { リポジトリ: REPO_URL, Issue: REPO_URL + '/issues/28', 'Issue（2本目）': REPO_URL + '/issues/29', PR: REPO_URL + '/pull/30' };
  for (const [name, href] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      let n = 0;
      stubState(page, () => {
        const body = { ...real, repoUrl: REPO_URL, currentTask, active: { ...real.active, meta: { ...real.active.meta, updatedAt: '2026-10-29T01:01:' + String(n++).padStart(2, '0') + '.000Z' } } };
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)) });
      });
      await page.ctx.tick();
      const d = page.document;
      const pick = () => d.querySelectorAll('.row a').find((a) => a.getAttribute('href') === href);
      const el = pick();
      assert.ok(el, 'リンクが描かれている（前提）');
      el.focus();
      assertSameElement(d.activeElement, el, 'フォーカスした（前提）');
      await page.ctx.tick();
      assert.equal(el.isConnected, false, '再描画で作り直されている（前提）');
      const expected = pick();
      assert.ok(expected && expected.isConnected);
      assertSameElement(d.activeElement, expected, '再描画後のフォーカス');
    });
  }
});

// ---------- タスク欄の「Issue」の行 ----------

const ISSUE_REPO_URL = 'https://github.com/example/my-repo';
// /api/state の応答の currentTask を差し替えた応答（この run の fixture には tasks.yaml が無いため）。currentTask が null なら、対応するタスクが無い応答。
// runStatus を渡すと active.meta.status（run の状態）を差し替え、meta は渡した値で上書きする
function stateWithTask(real, currentTask, { repoUrl = ISSUE_REPO_URL, runStatus, meta } = {}) {
  const active = { ...real.active, meta: { ...real.active.meta, ...(runStatus ? { status: runStatus } : {}), ...meta } };
  return JSON.stringify({ ...real, active, repoUrl, currentTask: currentTask && { name: 'task-a11y', summary: 'タスク', branch: '', raw: '', pr: null, ...currentTask } });
}
const fetchRunState = async () => JSON.parse(await (await fetch(server.base + '/api/state?run=' + encodeURIComponent(RUN))).text());
// stateWithTask の応答で描いたページ
async function pageWithTask(currentTask, { search = '', ...opts } = {}) {
  const real = await fetchRunState();
  const page = loadPage(undefined, search);
  await waitFor(() => page.document.querySelector('#tl table'), '最初の描画');
  stubState(page, () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(stateWithTask(real, currentTask, opts)) }));
  await page.ctx.tick();
  return page;
}
// 「Issue」の行の中身（行が無ければ null）。FakeDocument は文字のノードを持たないので、#app の HTML から読む
function issueRow(page) {
  const html = page.document.getElementById('app').innerHTML;
  const rows = [...html.matchAll(/<div class="row"><span class="k">Issue<\/span><span>([\s\S]*?)<\/span><\/div>/g)];
  assert.ok(rows.length <= 1, '「Issue」の行は 1つだけ（番号ごとに行を分けない）');
  if (!rows.length) return null;
  const inner = rows[0][1];
  return {
    links: [...inner.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((m) => ({ href: unescapeHtml(m[1]), text: unescapeHtml(m[2]) })),
    text: unescapeHtml(inner.replace(/<[^>]*>/g, '')),
  };
}

test('Issue の番号が複数あるときは、「Issue」の 1行に、それぞれのリンクを並べる', async () => {
  const page = await pageWithTask({ issue: '50', issues: [{ number: 50, url: ISSUE_REPO_URL + '/issues/50' }, { number: 51, url: ISSUE_REPO_URL + '/issues/51' }] });
  const row = issueRow(page);
  assert.ok(row, '「Issue」の行がある');
  assert.deepEqual(row.links, [{ href: ISSUE_REPO_URL + '/issues/50', text: '#50' }, { href: ISSUE_REPO_URL + '/issues/51', text: '#51' }]);
  assert.match(row.text, /#50\s+#51/);
});

test('issue: が無くても、summary から拾った Issue の番号があれば「Issue」の行を出す', async () => {
  const page = await pageWithTask({ summary: 'Issue #51 を実装', issues: [{ number: 51, url: ISSUE_REPO_URL + '/issues/51' }] });
  assert.deepEqual(issueRow(page)?.links, [{ href: ISSUE_REPO_URL + '/issues/51', text: '#51' }]);
});

test('Issue の番号が無いタスクは、「Issue」の行を出さない', async () => {
  const page = await pageWithTask({ issues: [] });
  assert.equal(issueRow(page), null);
});

test('リポジトリの URL が分からないときは、どの Issue の番号も文字のまま出す', async () => {
  const page = await pageWithTask({ issue: '5', issues: [{ number: 5, url: null }, { number: 6, url: null }] }, { repoUrl: null });
  const row = issueRow(page);
  assert.ok(row, '「Issue」の行がある');
  assert.deepEqual(row.links, []);
  assert.match(row.text, /#5\s+#6/);
});

test('?demo=1 では、Issue の番号とリンク先を、件数とリンクの有無を保ったまま仮の値にする（summary から拾った番号も）', async () => {
  const REAL_URL = 'https://github.com/real-owner/real-repo';
  const page = await pageWithTask({ issue: '50', summary: 'Issue #51 を実装', issues: [{ number: 50, url: REAL_URL + '/issues/50' }, { number: 51, url: REAL_URL + '/issues/51' }, { number: 52, url: null }] }, { repoUrl: REAL_URL, search: '?demo=1' });
  const row = issueRow(page);
  assert.ok(row, '「Issue」の行がある');
  assert.deepEqual(row.links, [{ href: ISSUE_REPO_URL + '/issues/123', text: '#123' }, { href: ISSUE_REPO_URL + '/issues/125', text: '#125' }]);
  assert.match(row.text, /#123\s+#125\s+#126/);
  const html = page.document.getElementById('app').innerHTML;
  assert.ok(!html.includes('real-owner'), '実際のリポジトリの URL を出さない');
  for (const n of ['#50', '#51', '#52']) assert.ok(!html.includes(n), '実際の番号 ' + n + ' を出さない');
});

// ---------- タスク欄の「run」と「タスク」の行（Issue #52） ----------
// run の状態（meta.json の status）は「run」の行、タスクの状態（tasks.yaml の status）は食い違うときだけ「タスク」の行に出す

const appHtml = (page) => page.document.getElementById('app').innerHTML;
// 項目名が key の行（左に項目名、右に値）。値の中身（inner）と、#app の HTML の中の位置を返す。値に <div> は入らない前提で、最初の </div> までを行とする
function rowsOf(page, key) {
  const html = appHtml(page);
  return [...html.matchAll(new RegExp('<div class="row"><span class="k">' + key + '</span>([\\s\\S]*?)</div>', 'g'))].map((m) => ({ inner: m[1], start: m.index, end: m.index + m[0].length }));
}
function oneRow(page, key) {
  const rows = rowsOf(page, key);
  assert.equal(rows.length, 1, '「' + key + '」の行は 1つ: ' + rows.map((r) => r.inner).join(' | '));
  return rows[0];
}
const BRANCH = 'takt/52-task-status';

test('タスク欄のバッジの行は、項目名「run」の行になり、run の状態のバッジと最終の判定を値の側に出す', async () => {
  const page = await pageWithTask({ status: 'completed', branch: BRANCH });
  const run = oneRow(page, 'run');
  // 値は項目名の後ろの <span> の中（ほかの行と同じ形）。バッジ・判定が項目名の外の左側に残らない
  assert.match(run.inner, /^<span[^>]*>[\s\S]*<span class="badge b-completed">completed<\/span>/, run.inner);
  assert.match(run.inner, /<button[^>]*class="judge[^"]*"[^>]*data-ji=/, '最終の判定が「run」の行の中にある: ' + run.inner);
  assert.ok(!appHtml(page).includes('style="margin:8px 0"'), '項目名の無いバッジの行は残さない');
  // 判定のボタンは今までどおりタスク欄から開ける
  assert.ok(page.document.querySelector('section.c2 .judge[data-ji]'), 'タスク欄の判定のボタン');
  // 位置は今のバッジの行と同じ（「ブランチ」の後、「ワークフロー」の前）
  const branch = oneRow(page, 'ブランチ'), wf = oneRow(page, 'ワークフロー');
  assert.ok(branch.end <= run.start && run.end <= wf.start, '「ブランチ」→「run」→「ワークフロー」の順');
});

test('「run」の行のバッジは run の状態の文言のまま（中断は「中断」）で、判定は completed のときだけ出す', async () => {
  const page = await pageWithTask({ status: 'interrupted' }, { runStatus: 'interrupted' });
  const run = oneRow(page, 'run');
  assert.match(run.inner, /<span class="badge b-interrupted">中断<\/span>/, run.inner);
  assert.ok(!/class="judge/.test(run.inner), '完了していない run には最終の判定を出さない: ' + run.inner);
});

test('「run」の行は、対応するタスクが無い run でも出す', async () => {
  const page = await pageWithTask(null);
  assert.match(oneRow(page, 'run').inner, /<span class="badge b-completed">completed<\/span>/);
});

for (const [runStatus, taskStatus] of [['completed', 'failed'], ['completed', 'pr_failed'], ['completed', 'exceeded'], ['failed', 'completed']]) {
  test(`run が ${runStatus}・タスクが ${taskStatus} のように食い違うときは、「run」の行の直後に「タスク」の行を足し、タスクの状態のバッジを出す`, async () => {
    const page = await pageWithTask({ status: taskStatus, branch: BRANCH }, { runStatus });
    const run = oneRow(page, 'run'), task = oneRow(page, 'タスク');
    assert.match(run.inner, new RegExp('<span class="badge b-' + runStatus + '">' + runStatus + '</span>'), '「run」の行は run の状態のまま: ' + run.inner);
    assert.ok(!run.inner.includes('b-' + taskStatus + '"'), '「run」の行のバッジをタスクの状態に書き換えない');
    assert.match(task.inner, new RegExp('<span class="badge b-' + taskStatus + '">' + taskStatus + '</span>'), task.inner);
    assert.equal(appHtml(page).slice(run.end, task.start).trim(), '', '「タスク」の行は「run」の行の直後');
  });
}

for (const [runStatus, taskStatus] of [['completed', 'completed'], ['failed', 'failed'], ['interrupted', 'interrupted'], ['completed', '']]) {
  test(`run が ${runStatus}・タスクが ${taskStatus || '（status が空）'} のときは、「タスク」の行を出さない`, async () => {
    const page = await pageWithTask({ status: taskStatus, failure_error: '' }, { runStatus });
    oneRow(page, 'run');
    assert.deepEqual(rowsOf(page, 'タスク'), []);
  });
}

test('この run に対応するタスクが tasks.yaml に無いときは、「タスク」の行を出さない', async () => {
  const page = await pageWithTask(null);
  assert.deepEqual(rowsOf(page, 'タスク'), []);
});

test('「タスク」の行の値は、タスクの状態のバッジと、その下に failure_error の理由（エスケープ済み）を出す', async () => {
  const page = await pageWithTask({ status: 'pr_failed', failure_error: 'PR creation failed: <b>x</b> & "y"' });
  const task = oneRow(page, 'タスク');
  // 値の要素は狭い幅で折り返すための class（taskv）を持つ
  assert.match(task.inner, /^<span class="taskv">/, task.inner);
  const badgeAt = task.inner.indexOf('<span class="badge b-pr_failed">pr_failed</span>');
  const reasonAt = task.inner.indexOf('<span class="err">PR creation failed: &lt;b&gt;x&lt;/b&gt; &amp; ');
  assert.ok(badgeAt >= 0 && reasonAt > badgeAt, 'バッジの後に理由: ' + task.inner);
  assert.ok(!appHtml(page).includes('<b>x</b>'), 'tasks.yaml の値をそのまま HTML にしない');
});

test('failure_error が空なら、「タスク」の行に理由の要素を出さない', async () => {
  const page = await pageWithTask({ status: 'exceeded', failure_error: '' });
  const task = oneRow(page, 'タスク');
  assert.match(task.inner, /<span class="badge b-exceeded">exceeded<\/span>/);
  assert.ok(!task.inner.includes('class="err"'), task.inner);
});

test('同じページで再描画が続いても、「run」と「タスク」の行は消えず、理由は最新の応答のものになる', async () => {
  const real = await fetchRunState();
  const page = loadPage();
  await waitFor(() => page.document.querySelector('#tl table'), '最初の描画');
  const respond = (body) => stubState(page, () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(body) }));
  const check = (reason, what) => {
    oneRow(page, 'run');
    const task = oneRow(page, 'タスク');
    assert.match(task.inner, /<span class="badge b-failed">failed<\/span>/, what);
    assert.ok(task.inner.includes('<span class="err">' + reason + '</span>'), what + ': ' + task.inner);
  };
  respond(stateWithTask(real, { status: 'failed', failure_error: '理由 A' }, { meta: { workflow: 'redrawn-1' } }));
  await page.ctx.tick();
  assert.ok(appHtml(page).includes('redrawn-1'), '#app が描き直されている（前提）');
  check('理由 A', '1回目の描画');
  // 応答の中身が変わって #app を作り直す
  const second = stateWithTask(real, { status: 'failed', failure_error: '理由 B' }, { meta: { workflow: 'redrawn-2' } });
  respond(second);
  await page.ctx.tick();
  assert.ok(appHtml(page).includes('redrawn-2'), '#app が描き直されている（前提）');
  check('理由 B', '中身が変わった後の描画');
  assert.ok(!appHtml(page).includes('理由 A'), '前の応答の理由を残さない');
  // 同じ応答（経過時間だけを更新する経路）
  await page.ctx.tick();
  check('理由 B', '同じ応答の後');
});

test('?demo=1 では、「タスク」の行は出し、理由は実際の文字列（タスク名などを含む）を出さず仮の値にする', async () => {
  const REAL = 'PR creation failed: Command failed: gh pr create --title real-task-name --body ## Summary';
  const page = await pageWithTask({ status: 'pr_failed', name: 'real-task-name', failure_error: REAL }, { search: '?demo=1' });
  const task = oneRow(page, 'タスク');
  assert.match(task.inner, /<span class="badge b-pr_failed">pr_failed<\/span>/);
  assert.match(task.inner, /<span class="err">[^<]+<\/span>/, '理由のある行は、仮の理由を出す: ' + task.inner);
  const html = appHtml(page);
  assert.ok(!html.includes('real-task-name') && !html.includes('gh pr create'), '実際の理由を出さない');
});

test('?demo=1 でも、failure_error が空なら理由の要素を出さない', async () => {
  const page = await pageWithTask({ status: 'pr_failed', failure_error: '' }, { search: '?demo=1' });
  assert.ok(!oneRow(page, 'タスク').inner.includes('class="err"'));
});

// タスクは worktree で引くので、同じ worktree で再実行した後に古い run を開くと、新しい run のタスク（run_slug が別）が返る
for (const search of ['', '?demo=1']) {
  const where = search ? '（?demo=1）' : '';
  test(`タスクの run_slug が表示中の run と違うときは、状態が食い違っても「タスク」の行を出さない${where}`, async () => {
    const page = await pageWithTask({ status: 'pr_failed', run_slug: 'run-new', failure_error: '新しい run の理由' }, { meta: { runSlug: 'run-old' }, search });
    oneRow(page, 'run');
    assert.deepEqual(rowsOf(page, 'タスク'), []);
    assert.ok(!appHtml(page).includes('新しい run の理由'), '別の run の理由を出さない');
  });

  test(`タスクの run_slug が表示中の run と同じときは、「タスク」の行を出す${where}`, async () => {
    const page = await pageWithTask({ status: 'pr_failed', run_slug: 'run-same', failure_error: '理由' }, { meta: { runSlug: 'run-same' }, search });
    assert.match(oneRow(page, 'タスク').inner, /<span class="badge b-pr_failed">pr_failed<\/span>/);
  });
}

// / の HTML に埋め込まれた CSS の規則（セレクタ → 宣言の空白を除いた文字列）
function cssRules() {
  const css = HTML.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((s) => s.trim().replace(/\s+/g, ' ')), decl: m[2].replace(/\s+/g, '') }));
}
const declOf = (selector) => cssRules().filter((r) => r.selectors.includes(selector)).map((r) => r.decl).join(';');

test('「タスク」の行の値は、狭い幅でもはみ出さないよう縮んで折り返す（項目名は折り返さないまま）', () => {
  const v = declOf('.row .taskv');
  assert.ok(v.includes('min-width:0'), '.row .taskv: ' + v);
  assert.ok(v.includes('overflow-wrap:anywhere'), '.row .taskv: ' + v);
  assert.ok(declOf('.row .k').includes('white-space:nowrap'), '項目名の折り返さない指定は残す');
});

test('pr_failed のバッジは failed と同じ色で出す', () => {
  const failed = declOf('.b-failed'), prFailed = declOf('.b-pr_failed');
  for (const d of ['background:rgba(229,124,117,.14)', 'color:var(--err)']) {
    assert.ok(failed.includes(d), '.b-failed（前提）: ' + failed);
    assert.ok(prFailed.includes(d), '.b-pr_failed: ' + prFailed);
  }
});

test('再描画で前に行が増えて data-ji の添字がずれても、フォーカスは同じ判定・エラーに戻る', async (t) => {
  // plan より前の時刻の step を足すと、タイムラインの行の添字（data-ji / data-ei）がすべて 1 つずれる
  const PREP = { type: 'step_start', step: 'prep', iteration: 1, workflow: 'default', provider: 'claude', timestamp: '2026-10-29T01:00:00.500Z' };
  const writeLog = (events) => fs.writeFileSync(path.join(RUN, 'logs', 'a.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  t.after(() => writeLog(EVENTS));
  const cases = [
    { name: 'タイムラインの判定にフォーカス', pick: (d) => d.querySelector('#tl .judge[data-ji]'), open: false },
    { name: 'エラーにフォーカス', pick: (d) => d.querySelector('#tl .judge[data-ei]'), open: false },
    { name: 'タイムラインの判定で開き、閉じる', pick: (d) => d.querySelector('#tl .judge[data-ji]'), open: true },
  ];
  let n = 40;
  for (const c of cases) {
    await t.test(c.name, async () => {
      writeLog(EVENTS);
      const page = await renderedPage();
      const d = page.document;
      const el = c.pick(d);
      const before = el.getAttribute('data-ji') ?? el.getAttribute('data-ei');
      if (c.open) { press(page, el, 'Enter'); await waitFor(() => page.viewer.open, 'モーダルが開く'); } else el.focus();
      writeLog([PREP, ...EVENTS]);
      await rerender(page, n++);
      const expected = c.pick(d);
      assert.notEqual(expected.getAttribute('data-ji') ?? expected.getAttribute('data-ei'), before, '添字がずれている（前提）');
      if (c.open) { pressEscape(page); await settle(); await settle(); }
      assertSameElement(d.activeElement, expected, '戻った先');
    });
  }
});

test('run が完了してタスク欄に同じ判定が増えても、フォーカスは元の表示箇所（タイムライン）の判定に残る', async (t) => {
  const writeMeta = (m) => fs.writeFileSync(path.join(RUN, 'meta.json'), JSON.stringify(m));
  t.after(() => writeMeta(META));
  writeMeta({ ...META, status: 'running', updatedAt: '2026-10-29T01:00:50.000Z' });
  const page = await renderedPage();
  const d = page.document;
  assert.equal(d.querySelectorAll('.judge[data-ji]').length, 1, '実行中はタスク欄に最終判定が無い（前提）');
  d.querySelector('#tl .judge[data-ji]').focus();
  writeMeta({ ...META, updatedAt: '2026-10-29T01:00:51.000Z' });
  await page.ctx.tick();
  assert.equal(d.querySelectorAll('.judge[data-ji]').length, 2, '完了でタスク欄に最終判定が増えた（前提）');
  assertSameElement(d.activeElement, d.querySelector('#tl .judge[data-ji]'), '再描画後のフォーカス');
});

test('run の一覧のラベルから slug の日時プレフィックス（YYYYMMDD-HHMMSS-）が取れている', async () => {
  // テンプレートリテラルの中にあった頃は \\d が d になっていて、数字に一致していなかった
  const page = await renderedPage();
  // value 属性（run のパス）には slug がそのまま入るので、表示文字だけを見る
  const label = page.document.getElementById('runsel').innerHTML.match(/>([^<]*)<\/option>/)[1];
  assert.ok(label.includes('a11y'), label);
  assert.ok(!label.includes('20261029-100000-'), label);
});

// 表示はブラウザのタイムゾーンなので、期待値もテストを動かす環境のタイムゾーンで作る
const localStart = (ts, hasYear) => { const d = new Date(ts), p = (n) => String(n).padStart(2, '0'); return (hasYear ? d.getFullYear() + '/' : '') + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); };

test('run の一覧のラベルに、開始の日付と時刻（分まで・年なし）が出る', async () => {
  const page = await renderedPage();
  const label = page.document.getElementById('runsel').innerHTML.match(/>([^<]*)<\/option>/)[1];
  assert.ok(label.includes('(' + localStart(META.startTime, false)), label);
  assert.ok(!/\d{2}:\d{2}:\d{2}/.test(label), '秒は出さない: ' + label);
});

test('タスク欄に「開始」の行があり、年付きの日付と時刻（分まで）が出る', async () => {
  const page = await renderedPage();
  const html = page.document.getElementById('app').innerHTML;
  assert.ok(html.includes('<span class="k">開始</span><span>' + localStart(META.startTime, true) + '</span>'), html.match(/<span class="k">開始<\/span>[^/]*\/span>/)?.[0]);
});

test('startTime が無い run は、開始の日時を出さずに描画できる（一覧のラベル・タスク欄とも）', async () => {
  const page = await renderedPage();
  const st = JSON.parse(await (await fetch(server.base + '/api/state')).text());
  delete st.active.meta.startTime; for (const r of st.runs) delete r.startTime;
  stubState(page, () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(st)) }));
  await page.ctx.tick();
  const label = page.document.getElementById('runsel').innerHTML.match(/>([^<]*)<\/option>/)[1];
  assert.ok(label.includes('a11y') && !label.includes('Invalid') && !label.includes('NaN'), label);
  const html = page.document.getElementById('app').innerHTML;
  assert.ok(!html.includes('<span class="k">開始</span>'));
  // 開始が分からないと経過時間も出せないので、行ごと出さない（NaN分NaN秒 と出さない）
  assert.ok(!html.includes('経過時間') && !html.includes('NaN'), html.match(/[^>]*NaN[^<]*/)?.[0]);
});

test('選択中の run の startTime が日時に変換できない値でも、タスク欄を描画できる（開始・経過時間の行は出さない）', async () => {
  // routing の控えが既にある run では、サーバーは startTime を変換せずに返すので、この値がそのまま画面に届く
  const page = await renderedPage();
  const st = JSON.parse(await (await fetch(server.base + '/api/state')).text());
  st.active.meta.startTime = { toString: null }; // new Date({ toString: null }) は TypeError になる
  st.active.meta.workflow = 'redrawn'; // 描き直されたことを見分ける印
  stubState(page, () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(st)) }));
  await page.ctx.tick();
  const html = page.document.getElementById('app').innerHTML;
  assert.ok(html.includes('redrawn'), '#app が描き直されている');
  assert.ok(!html.includes('<span class="k">開始</span>') && !html.includes('経過時間'));
  await page.ctx.tick(); // 同じ応答の 2 回目（経過時間だけを更新する経路）でも例外にならない
});

test('一覧の run の startTime が日時に変換できない値（new Date が例外を投げる値）でも、一覧を描画できる', async () => {
  const page = await renderedPage();
  const st = JSON.parse(await (await fetch(server.base + '/api/state')).text());
  for (const r of st.runs) r.startTime = { toString: null }; // new Date({ toString: null }) は TypeError になる
  stubState(page, () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(st)) }));
  await page.ctx.tick();
  const label = page.document.getElementById('runsel').innerHTML.match(/>([^<]*)<\/option>/)?.[1] ?? '';
  assert.ok(label.includes('a11y') && !/\d{2}\/\d{2} \d{2}:\d{2}/.test(label), label);
});

test('レポートの取得を待つ間に run を選び直したら、遅れて届いたレポートでモーダルを開かない', async () => {
  const page = await renderedPage();
  const d = page.document;
  let release; const held = new Promise((r) => { release = r; });
  const text = Promise.resolve('切り替え前の run のレポート');
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => u.startsWith('/api/report') ? held.then(() => ({ text: () => text })) : realFetch(u);
  press(page, d.querySelector('#tl .rep[data-rel="plan.md"]'), 'Enter');
  page.ctx.selectRun(RUN);
  await settle(); await settle();
  release();
  await held; await text; await settle();
  assert.equal(page.viewer.open, false, '切り替え前の run のレポートで開かない');
  page.ctx.fetch = realFetch;
});

test('レポートの取得を待つ間に別の判定を開いたら、遅れて届いたレポートで中身を上書きせず、閉じると判定を開いた要素に戻る', async () => {
  const page = await renderedPage();
  const d = page.document;
  // レポートの取得だけ止めておき、後から応答を返す（HTTP は使わず、本文の読み取りまで手元で完結させる）
  let release; const held = new Promise((r) => { release = r; });
  const text = Promise.resolve('古いレポート');
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => u.startsWith('/api/report') ? held.then(() => ({ text: () => text })) : realFetch(u);
  press(page, d.querySelector('#tl .rep[data-rel="plan.md"]'), 'Enter');
  const judge = d.querySelector('#tl .judge[data-ji]');
  press(page, judge, 'Enter');
  assert.equal(page.viewer.open, true);
  assert.equal(title(page), 'plan の判定（iter 1）');
  release();
  await held; await text; await settle(); // openReport の await（応答・本文）の後の処理まで終わらせる
  assert.equal(title(page), 'plan の判定（iter 1）', '古いレポートの応答で上書きされない');
  pressEscape(page);
  await settle(); await settle();
  assertSameElement(d.activeElement, judge, '戻った先');
});

test('未分類のレポートがログの追加でタイムラインに移っても、フォーカスは同じレポートに残る', async (t) => {
  // other という step が現れると、other.md はファイル名でその行に付き、未分類から外れる
  const OTHER = [
    { type: 'step_start', step: 'other', iteration: 3, workflow: 'default', provider: 'claude', timestamp: '2026-10-29T01:00:08.000Z' },
  ];
  const writeLog = (events) => fs.writeFileSync(path.join(RUN, 'logs', 'a.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  t.after(() => writeLog(EVENTS));
  writeLog(EVENTS);
  const page = await renderedPage();
  const d = page.document;
  d.querySelector('#reps .rep[data-rel="other.md"]').focus();
  writeLog([...EVENTS, ...OTHER]);
  await rerender(page, 60);
  const moved = d.querySelector('#tl .rep[data-rel="other.md"]');
  assert.ok(moved, 'other.md がタイムラインに移った（前提）');
  assertSameElement(d.activeElement, moved, '再描画後のフォーカス');
});

test('選択が空のまま始まった 2 件目の取得が、1 件目の自動選択の後に別の run を返しても、表示を上書きしない', async () => {
  // 別の run（B）の応答を先に用意しておく（loadPage の後に await を挟むと、その間に 1 件目が終わって自動選択が済んでしまう）
  const stateB = JSON.parse(await (await fetch(server.base + '/api/state')).text());
  stateB.active.runDir = '/B'; stateB.active.meta = { ...stateB.active.meta, runSlug: '20261029-100000-bbbb' };
  // 読み込み時の tick（選択は空）が走っている間に 2 件目の tick を始める。2 件目の応答だけ止めておき、B を返す
  const page = loadPage();
  let release; const held = new Promise((r) => { release = r; });
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => u.startsWith('/api/state') ? held.then(() => ({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(stateB)) })) : realFetch(u);
  const second = page.ctx.tick();
  await waitFor(() => page.document.querySelector('#tl table'), '1 件目の描画');
  assert.ok(page.document.getElementById('app').innerHTML.includes('a11y'), '1 件目で run A が自動選択されて表示される（前提）');
  release(); await second; await settle();
  assert.ok(!page.document.getElementById('app').innerHTML.includes('bbbb'), '選択が空のときに始めた 2 件目の応答（run B）で表示を上書きしない');
  page.ctx.fetch = realFetch;
});

// ---------- 指摘 15: 状態の取得失敗 ----------

const upd = (page) => page.document.getElementById('upd').innerHTML;
const STATE_ERR = 'サーバーから取得できません';
// /api/state だけ差し替える（レポートなどは起動中のサーバーへ）
function stubState(page, respond) {
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => u.startsWith('/api/state') ? respond(u) : realFetch(u);
  return () => { page.ctx.fetch = realFetch; };
}
// 失敗の種類: 通信の失敗（サーバー停止・ネットワーク断で fetch が reject する）と、500（本文が internal error で JSON にならない）
const STATE_FAILURES = {
  '通信の失敗（fetch が reject）': () => Promise.reject(new TypeError('Failed to fetch')),
  'サーバーが 500 を返す': () => Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('internal error') }),
  '200 だが本文が JSON にならない': () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('<html>proxy error</html>') }),
};

test('状態の取得に失敗すると、#upd にエラー（.err）が出て、最後に表示できていたタイムラインは残る', async (t) => {
  for (const [name, fail] of Object.entries(STATE_FAILURES)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      const d = page.document;
      assert.ok(upd(page).includes('最終更新'), '成功時は最終更新が出ている（前提）');
      const appBefore = d.getElementById('app').innerHTML;
      stubState(page, fail);
      await page.ctx.tick();
      assert.match(upd(page), /<span class="err">[^<]*サーバーから取得できません[^<]*<\/span>/);
      assert.equal(d.getElementById('app').innerHTML, appBefore, '#app は描き直さない');
      assert.ok(d.querySelector('#tl table')?.isConnected, 'タイムラインが残っている');
    });
  }
});

test('取得に失敗した後、失敗前と同じ応答で復旧すると、エラー表示が消えて最終更新に戻る（同じページのまま）', async (t) => {
  for (const [name, fail] of Object.entries(STATE_FAILURES)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      const before = upd(page);
      assert.ok(before.includes('最終更新'), '成功時は最終更新が出ている（前提）');
      const restore = stubState(page, fail);
      await page.ctx.tick();
      assert.ok(upd(page).includes(STATE_ERR), '失敗が出ている（前提）');
      // meta.json は変えないので、復旧後の応答は失敗前とまったく同じ
      restore();
      await page.ctx.tick();
      assert.ok(!upd(page).includes('class="err"'), upd(page));
      assert.ok(!upd(page).includes(STATE_ERR), upd(page));
      assert.equal(upd(page), before, '失敗前と同じ表示に戻る');
      assert.ok(page.document.querySelector('#tl table')?.isConnected);
    });
  }
});

test('取得に失敗した後、run が 1 つも無い状態で復旧しても、エラー表示は残らない', async () => {
  const page = await renderedPage();
  const restore = stubState(page, STATE_FAILURES['通信の失敗（fetch が reject）']);
  await page.ctx.tick();
  assert.ok(upd(page).includes(STATE_ERR), '失敗が出ている（前提）');
  restore();
  // 復旧後の応答は run が無い状態（active: null）。この経路は #app だけを書き換える
  stubState(page, () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify({ active: null, runs: [], runsTotal: 0 })) }));
  await page.ctx.tick();
  assert.ok(!upd(page).includes(STATE_ERR), upd(page));
  assert.ok(!upd(page).includes('class="err"'), upd(page));
});

test('run を選び直した後に、選び直す前の取得の失敗が遅れて届いても、#upd にエラーを出さない', async () => {
  const page = await renderedPage();
  // 1 回目（選び直す前）の取得だけ止めておき、後から失敗させる。2 回目以降は起動中のサーバーへ
  let rejectOld; const held = new Promise((_, rej) => { rejectOld = rej; });
  let calls = 0, newer = null;
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => {
    if (!u.startsWith('/api/state')) return realFetch(u);
    calls++;
    if (calls === 1) return held;
    return (newer = realFetch(u));
  };
  const oldTick = page.ctx.tick();
  page.ctx.selectRun(RUN);
  assert.ok(newer, '選び直しで取得し直している（前提）');
  await newer; await settle(); await settle();
  assert.ok(upd(page).includes('最終更新'), '選び直した後の表示（前提）');
  rejectOld(new TypeError('Failed to fetch'));
  await oldTick;
  assert.ok(!upd(page).includes(STATE_ERR), upd(page));
  assert.ok(upd(page).includes('最終更新'), upd(page));
});

test('同じ run の取得が重なり、後から始めた取得が先に成功したら、先に始めた取得の失敗が遅れて届いても #upd にエラーを出さない', async () => {
  const page = await renderedPage();
  // 1 回目の取得だけ止めておき、2 回目（後から始めた取得）が成功した後に失敗させる
  let rejectOld; const held = new Promise((_, rej) => { rejectOld = rej; });
  let calls = 0;
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => !u.startsWith('/api/state') ? realFetch(u) : ++calls === 1 ? held : realFetch(u);
  const oldTick = page.ctx.tick();
  await page.ctx.tick();
  assert.ok(upd(page).includes('最終更新'), '後から始めた取得の成功（前提）');
  rejectOld(new TypeError('Failed to fetch'));
  await oldTick;
  assert.ok(!upd(page).includes(STATE_ERR), upd(page));
  assert.ok(upd(page).includes('最終更新'), upd(page));
});

test('先に始めた取得が成功した後に、後から始めた取得が失敗したら、#upd にエラーを出す', async () => {
  const page = await renderedPage();
  let rejectNew; const held = new Promise((_, rej) => { rejectNew = rej; });
  let calls = 0;
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => !u.startsWith('/api/state') ? realFetch(u) : ++calls === 2 ? held : realFetch(u);
  const first = page.ctx.tick();
  const second = page.ctx.tick();
  await first;
  rejectNew(new TypeError('Failed to fetch'));
  await second;
  assert.ok(upd(page).includes(STATE_ERR), upd(page));
});

test('同じ run の取得が重なり、後から始めた取得が先に失敗したら、先に始めた取得の成功が遅れて届いてもエラー表示を消さない', async () => {
  const page = await renderedPage();
  // 1 回目の取得だけ止めておき、2 回目（後から始めた取得）が失敗した後に成功させる
  let releaseOld; const held = new Promise((res) => { releaseOld = res; });
  let calls = 0, oldReq = null;
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => {
    if (!u.startsWith('/api/state')) return realFetch(u);
    if (++calls === 1) return (oldReq = held.then(() => realFetch(u)));
    return Promise.reject(new TypeError('Failed to fetch'));
  };
  const oldTick = page.ctx.tick();
  await page.ctx.tick();
  assert.ok(upd(page).includes(STATE_ERR), '後から始めた取得の失敗（前提）');
  releaseOld();
  await oldReq; await oldTick;
  assert.ok(upd(page).includes(STATE_ERR), upd(page));
});

// ---------- 指摘 15: レポートの取得失敗 ----------

const vbody = (page) => page.document.getElementById('vbody').textContent;

test('レポートの取得に失敗すると、モーダルが開いて取得できなかったことを出す', async (t) => {
  const cases = {
    '通信の失敗（fetch が reject）': { respond: () => Promise.reject(new TypeError('Failed to fetch')), body: 'レポートを取得できません' },
    'サーバーが 500 を返す': { respond: () => Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('internal error') }), body: 'レポートを取得できません' },
  };
  for (const [name, c] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      const realFetch = page.ctx.fetch;
      page.ctx.fetch = (u) => u.startsWith('/api/report') ? c.respond() : realFetch(u);
      page.document.querySelector('#tl .rep[data-rel="plan.md"]').click();
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      assert.equal(page.viewer.isModal, true);
      assert.equal(title(page), 'plan.md');
      assert.equal(vbody(page), c.body);
    });
  }
});

test('レポートが無い（サーバーが 404 を返す）と、本文の not found をレポートとして出さず、見つからないことを出す', async () => {
  const page = await renderedPage();
  await page.ctx.openReport('missing.md');
  assert.equal(page.viewer.open, true, 'モーダルが開く');
  assert.equal(title(page), 'missing.md');
  assert.equal(vbody(page), 'レポートが見つかりません');
});

test('レポートの取得を待つ間に別の判定を開いたら、遅れて届いた取得の失敗で中身を上書きしない', async () => {
  const page = await renderedPage();
  const d = page.document;
  let rejectOld; const held = new Promise((_, rej) => { rejectOld = rej; });
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => u.startsWith('/api/report') ? held : realFetch(u);
  press(page, d.querySelector('#tl .rep[data-rel="plan.md"]'), 'Enter');
  press(page, d.querySelector('#tl .judge[data-ji]'), 'Enter');
  assert.equal(title(page), 'plan の判定（iter 1）', '判定を開いた（前提）');
  const bodyBefore = vbody(page);
  rejectOld(new TypeError('Failed to fetch'));
  await held.catch(() => {}); await settle(); await settle();
  assert.equal(title(page), 'plan の判定（iter 1）', '古い取得の失敗で上書きされない');
  assert.equal(vbody(page), bodyBefore);
});

// ---------- 指摘 16: タスクキューのパスの表示 ----------

test('タスクキューの見出しは、サーバーが返した tasksPath をそのまま出す（画面側で /Users/ を ~ に置き換えない）', async (t) => {
  // 短縮はサーバー側（HOME 基準）で済んでいる。HOME の外の /Users/<別のユーザー>/... や、Linux の /home/... も受け取ったまま出す
  const cases = ['/Users/someone/repo/.takt/tasks.yaml', '/home/someone/repo/.takt/tasks.yaml', '~/repo/.takt/tasks.yaml'];
  const realState = await (await fetch(server.base + '/api/state?run=' + encodeURIComponent(RUN))).text();
  for (const tasksPath of cases) {
    await t.test(tasksPath, async () => {
      const page = await renderedPage();
      stubState(page, () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify({ ...JSON.parse(realState), tasksPath })) }));
      await page.ctx.tick();
      assert.ok(page.document.getElementById('app').innerHTML.includes('<h2>タスクキュー — ' + tasksPath + '</h2>'), page.document.getElementById('app').innerHTML.match(/<h2>タスクキュー[^<]*<\/h2>/)?.[0]);
    });
  }
});

// ---------- レポートは表示中の run から取る ----------

// run を選び直すと selectedRun は描き直す前に変わる。画面に残っている（前の run の）ボタンからは、その画面の run のレポートを取る
test('run を選び直した後、新しい画面を描く前・状態の取得に失敗して前の画面が残っているときも、レポートは表示中の run から取る', async (t) => {
  const cases = {
    '新しい run の状態を取得中（描き直す前）': () => new Promise(() => {}),
    '新しい run の状態の取得に失敗（前の画面が残る）': () => Promise.reject(new TypeError('Failed to fetch')),
  };
  for (const [name, respond] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      const reportUrls = [];
      const realFetch = page.ctx.fetch;
      page.ctx.fetch = (u) => {
        if (u.startsWith('/api/state')) return respond(u);
        if (u.startsWith('/api/report')) reportUrls.push(u);
        return realFetch(u);
      };
      const btn = page.document.querySelector('#tl .rep[data-rel="plan.md"]');
      page.ctx.selectRun('/B');
      await settle(); await settle();
      assert.ok(btn.isConnected, '前の画面が残っている（前提）');
      press(page, btn, 'Enter');
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      assert.equal(reportUrls.length, 1);
      assert.ok(reportUrls[0].includes('&run=' + encodeURIComponent(RUN)), reportUrls[0]);
      assert.equal(vbody(page), 'plan のレポート\n');
      page.ctx.fetch = realFetch;
    });
  }
});

// ---------- 上段の高さを変えるバー（#tlrz）のキーボード操作 ----------

// localStorage への書き込みを記録する（読み込み時の高さは既定の 460）
function recordStorage(page) {
  const calls = [];
  page.ctx.localStorage = { getItem: () => null, setItem: (k, v) => calls.push(['set', k, v]), removeItem: (k) => calls.push(['remove', k]) };
  return calls;
}
const rowHeights = (page) => page.document.querySelectorAll('section.toprow').map((el) => el.style.height);

test('高さを変えるバーは Tab でフォーカスでき、名前・role・今の高さを持つ', async () => {
  const page = await renderedPage();
  const rz = page.document.getElementById('tlrz');
  assert.equal(rz.getAttribute('tabindex'), '0');
  assert.equal(rz.getAttribute('role'), 'separator');
  assert.equal(rz.getAttribute('aria-orientation'), 'horizontal');
  assert.ok(rz.getAttribute('aria-label'));
  assert.equal(rz.getAttribute('aria-valuemin'), '180');
  assert.equal(rz.getAttribute('aria-valuemax'), '2000'); // 省略すると 100 と解釈され、既定の 460 が範囲外になる
  assert.equal(rz.getAttribute('aria-valuenow'), '460');
  rz.focus();
  assertSameElement(page.document.activeElement, rz);
});

// 上限が無かった版で保存した値や、手で書き換えた値が読み込まれても、aria-valuemax / aria-valuemin の範囲に収める
test('保存済みの高さが範囲外でも、読み込み時に 180〜2000 に収める', async (t) => {
  for (const [saved, expected] of [['5000', '2000'], ['50', '180'], ['600', '600']]) {
    await t.test('保存値 ' + saved + ' → ' + expected, async () => {
      const page = loadPage({ getItem: (k) => (k === 'tlH' ? saved : null), setItem() {}, removeItem() {} });
      await waitFor(() => page.document.querySelector('#tl table'), '最初の描画');
      // 最初の描画の高さは style 属性で決まる（FakeDocument は style 属性を .style に反映しない）
      assert.deepEqual(page.document.querySelectorAll('section.toprow').map((el) => el.getAttribute('style')), ['height:' + expected + 'px', 'height:' + expected + 'px']);
      assert.equal(page.document.getElementById('tlrz').getAttribute('aria-valuenow'), expected);
    });
  }
});

test('高さを変えるバーで ↓ / ↑ を押すと 20px ずつ変わり（下限 180・上限 2000）、マウスと同じく保存して経路を描き直す。スクロールは止める', async () => {
  const page = await renderedPage();
  const calls = recordStorage(page);
  const d = page.document;
  d.querySelector('#path svg.edges').removeAttribute('width');
  const ev = press(page, d.getElementById('tlrz'), 'ArrowDown');
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(rowHeights(page), ['480px', '480px']);
  assert.equal(d.getElementById('tl').style.height, '418px');
  assert.equal(d.getElementById('tlrz').getAttribute('aria-valuenow'), '480');
  assert.deepEqual(calls.at(-1), ['set', 'tlH', '480']);
  assert.ok(d.querySelector('#path svg.edges').hasAttribute('width'), '経路の線を描き直した');
  for (let i = 0; i < 30; i++) press(page, d.getElementById('tlrz'), 'ArrowUp');
  assert.deepEqual(rowHeights(page), ['180px', '180px']);
  assert.equal(d.getElementById('tlrz').getAttribute('aria-valuenow'), '180');
  assert.deepEqual(calls.at(-1), ['set', 'tlH', '180']);
  for (let i = 0; i < 120; i++) press(page, d.getElementById('tlrz'), 'ArrowDown'); // 180 + 20 × 91 = 2000 で止まる
  assert.deepEqual(rowHeights(page), ['2000px', '2000px']);
  assert.equal(d.getElementById('tlrz').getAttribute('aria-valuenow'), '2000');
  assert.deepEqual(calls.at(-1), ['set', 'tlH', '2000']);
});

test('高さを変えるバーで Enter を押すと、ダブルクリックと同じく既定の高さ（460）に戻し、保存した高さを消す', async () => {
  const page = await renderedPage();
  const calls = recordStorage(page);
  const d = page.document;
  press(page, d.getElementById('tlrz'), 'ArrowDown');
  d.querySelector('#path svg.edges').removeAttribute('width');
  const ev = press(page, d.getElementById('tlrz'), 'Enter');
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(rowHeights(page), ['460px', '460px']);
  assert.equal(d.getElementById('tlrz').getAttribute('aria-valuenow'), '460');
  assert.deepEqual(calls.at(-1), ['remove', 'tlH']);
  assert.ok(d.querySelector('#path svg.edges').hasAttribute('width'), '経路の線を描き直した');
});

test('高さを変えるバーにフォーカスがあるときに再描画が走っても、作り直されたバーにフォーカスが残り、変えた高さも残る', async () => {
  const page = await renderedPage();
  recordStorage(page);
  const d = page.document;
  const rz = d.getElementById('tlrz');
  press(page, rz, 'ArrowDown');
  await rerender(page, 70);
  assert.equal(rz.isConnected, false, '再描画で作り直されている（前提）');
  const now = d.getElementById('tlrz');
  assertSameElement(d.activeElement, now, '再描画後のフォーカス');
  assert.equal(now.getAttribute('aria-valuenow'), '480');
  // 作り直した上段は、描くときの style 属性で高さを持つ
  assert.deepEqual(d.querySelectorAll('section.toprow').map((el) => el.getAttribute('style')), ['height:480px', 'height:480px']);
});

// ---------- レポートの Markdown プレビューと、元のテキストとの切替 ----------
// HTML への変換そのものは report-preview.test.js で確認する。ここではモーダルのどちらを見せるかだけを見る

const viewerMode = (page) => {
  const d = page.document, sw = d.getElementById('vmode');
  const pressed = [...sw.querySelectorAll('button[data-mode]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.mode);
  return { isRawShown: !d.getElementById('vbody').hidden, isPreviewShown: !d.getElementById('vmd').hidden, preview: d.getElementById('vmd').innerHTML, selected: sw.hidden ? null : pressed.join(',') };
};
async function openPlanReport(page) {
  page.document.querySelector('#tl .rep[data-rel="plan.md"]').click();
  await waitFor(() => page.viewer.open && title(page) === 'plan.md', 'レポートが開く');
}

test('レポートを開くと Markdown のプレビューで出し、「プレビュー」「元のテキスト」の切替が「プレビュー」を選んだ状態で出る', async () => {
  const page = await renderedPage();
  await openPlanReport(page);
  assert.deepEqual(viewerMode(page), { isRawShown: false, isPreviewShown: true, preview: '<p>plan のレポート</p>', selected: 'preview' });
  assert.equal(vbody(page), 'plan のレポート\n', '元のテキストも入れてある（切り替えたときに出す）');
});

test('プレビューの領域（#vmd）も、本文（#vbody）と同じく Tab でフォーカスでき、タイトルを名前に持つ', () => {
  const md = loadPage().document.getElementById('vmd');
  assert.equal(md.getAttribute('tabindex'), '0');
  assert.equal(md.getAttribute('role'), 'region');
  assert.equal(md.getAttribute('aria-labelledby'), 'vtitle');
});

test('切替は「プレビュー」「元のテキスト」の 2 つのボタンが並んだもので、まとまりとして名前を持つ', () => {
  assert.match(HTML, /<span id="vmode" role="group" aria-label="レポートの表示" hidden><button type="button" data-mode="preview">プレビュー<\/button><button type="button" data-mode="raw">元のテキスト<\/button><\/span>/);
});

test('切替の「元のテキスト」「プレビュー」を押すと、押したほうの表示になる。選んでいるほうを押しても変わらない', async () => {
  const page = await renderedPage();
  await openPlanReport(page);
  const mode = (m) => page.document.querySelector('#vmode button[data-mode="' + m + '"]');
  mode('raw').click();
  assert.deepEqual(viewerMode(page), { isRawShown: true, isPreviewShown: false, preview: '<p>plan のレポート</p>', selected: 'raw' });
  assert.equal(page.viewer.open, true, '切り替えてもモーダルは開いたまま');
  mode('raw').click();
  assert.equal(viewerMode(page).selected, 'raw');
  mode('preview').click();
  assert.deepEqual(viewerMode(page), { isRawShown: false, isPreviewShown: true, preview: '<p>plan のレポート</p>', selected: 'preview' });
});

test('元のテキストに切り替えた後は、閉じて別のレポートを開いても元のテキストで出す', async () => {
  const page = await renderedPage();
  await openPlanReport(page);
  page.document.querySelector('#vmode button[data-mode="raw"]').click();
  page.viewer.close();
  await settle(); await settle();
  page.document.querySelector('#reps .rep[data-rel="other.md"]').click();
  await waitFor(() => page.viewer.open && title(page) === 'other.md', '別のレポートが開く');
  assert.deepEqual(viewerMode(page), { isRawShown: true, isPreviewShown: false, preview: '<p>どの step にも付かないレポート</p>', selected: 'raw' });
});

test('判定・エラーは、レポートをプレビューで開いた後でも元のテキストのまま出し、切替は出さない', async (t) => {
  const cases = { '判定': '#tl .judge[data-ji]', 'エラー': '#tl .judge[data-ei]', '経路のノード': '#path .node.has-j' };
  for (const [name, sel] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      await openPlanReport(page);
      page.viewer.close();
      await settle(); await settle();
      page.document.querySelector(sel).click();
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      assert.deepEqual(viewerMode(page), { isRawShown: true, isPreviewShown: false, preview: '', selected: null });
    });
  }
});

test('レポートが無い・取得できないときの文言は、プレビューにせず元のテキストで出す（切替も出さない）', async (t) => {
  const cases = {
    'レポートが無い（404）': { respond: null, body: 'レポートが見つかりません' },
    '通信の失敗': { respond: () => Promise.reject(new TypeError('Failed to fetch')), body: 'レポートを取得できません' },
    'サーバーが 500 を返す': { respond: () => Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('# internal error') }), body: 'レポートを取得できません' },
  };
  for (const [name, c] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      const realFetch = page.ctx.fetch;
      if (c.respond) page.ctx.fetch = (u) => u.startsWith('/api/report') ? c.respond() : realFetch(u);
      await page.ctx.openReport('missing.md');
      assert.equal(vbody(page), c.body);
      assert.deepEqual(viewerMode(page), { isRawShown: true, isPreviewShown: false, preview: '', selected: null });
    });
  }
});

// ---------- レポートのタイトル ----------

test('subworkflow のレポートのタイトルは、通ってきた step の名前とファイル名だけにし、省略していないパスは title（hover）に出す', async () => {
  const page = await renderedPage();
  const rel = 'subworkflows/iteration-1--step-develop--workflow-development-core--site-6de4953632003b07/subworkflows/iteration-2--step-peer-review--workflow-peer-review--site-2f757f3499165c40/testing-review.md';
  await page.ctx.openReport(rel);
  assert.equal(title(page), 'develop › peer-review#2 › testing-review.md');
  assert.equal(page.document.getElementById('vtitle').title, rel);
});

test('subworkflow の形でないパスのレポートは、区切りを変えるだけで名前を省略しない。判定を開くと title（hover）は消える', async () => {
  const page = await renderedPage();
  assert.equal(page.ctx.reportTitle('plan.md'), 'plan.md');
  assert.equal(page.ctx.reportTitle('sub/dir/iteration-x--step/plan.md'), 'sub › dir › iteration-x--step › plan.md');
  await openPlanReport(page);
  assert.equal(page.document.getElementById('vtitle').title, 'plan.md');
  page.document.querySelector('#tl .judge[data-ji]').click();
  assert.equal(title(page), 'plan の判定（iter 1）');
  assert.equal(page.document.getElementById('vtitle').title, '');
});

// ---------- 経路のカード・判定のボタンから、その step のレポートを開く（Issue #51） ----------
// モーダルの下（#vsteps）に「判定」とその step のレポートの名前のボタンを並べ、押すと同じモーダルの中で切り替える

const isHidden = (el) => typeof el.hidden === 'boolean' ? el.hidden : el.hasAttribute('hidden'); // JS で hidden を変えるまでは属性のまま
// #vsteps の並び。出ていなければ null。FakeDocument の textContent は innerHTML の中の文字を返さないので、ボタンの文言は innerHTML から読む。
// only は、切り替える先が無いときにボタンにせず出す名前（.vone）。無ければ null
function stepList(page) {
  const box = page.document.getElementById('vsteps');
  if (!box || isHidden(box)) return null;
  const labels = [...box.innerHTML.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map((m) => unescapeHtml(m[1].replace(/<[^>]*>/g, '')).trim());
  const buttons = box.querySelectorAll('button');
  const only = box.innerHTML.match(/<span class="vone"[^>]*>([\s\S]*?)<\/span>/);
  return { labels, buttons, current: labels.filter((_, i) => buttons[i].getAttribute('aria-current') === 'true'), only: only ? unescapeHtml(only[1]) : null };
}
// 並びのボタンを、フォーカスして Enter で押す（キーボードで操作できることも同時に確かめる）
function pressListItem(page, label) {
  const list = stepList(page);
  assert.ok(list, '並び（#vsteps）が出ている');
  const i = list.labels.indexOf(label);
  assert.ok(i >= 0, '並びに「' + label + '」がある: ' + JSON.stringify(list.labels));
  press(page, list.buttons[i], 'Enter');
  return list.buttons[i];
}

test('並び（#vsteps）はモーダルの中にあり、まとまりとして名前を持つ', () => {
  const page = loadPage();
  const box = page.document.getElementById('vsteps');
  assert.ok(box, '#vsteps がある');
  assert.equal(page.viewer.contains(box), true);
  assert.equal(box.getAttribute('role'), 'group');
  assert.ok(box.getAttribute('aria-label'), 'aria-label がある');
});

test('判定を開くと、下に「判定」とその step のレポートの名前が <button type="button"> で並び、いま出している「判定」に aria-current が付く', async (t) => {
  const cases = { '経路のカード': '#path .node.has-j', 'タイムラインの判定': '#tl .judge[data-ji]', 'タスク欄の最終判定': 'section.c2 .judge[data-ji]' };
  for (const [name, sel] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      press(page, page.document.querySelector(sel), 'Enter');
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      assert.equal(title(page), 'plan の判定（iter 1）');
      const list = stepList(page);
      assert.ok(list, '並びが出ている');
      assert.deepEqual(list.labels, ['判定', 'plan.md']);
      for (const b of list.buttons) assert.equal(b.getAttribute('type'), 'button');
      assert.deepEqual(list.current, ['判定']);
    });
  }
});

test('並びのレポートの名前を押すと、同じモーダルがそのレポートの表示に切り替わり、「判定」を押すと判定の表示に戻る', async () => {
  const page = await renderedPage();
  press(page, page.document.querySelector('#path .node.has-j'), 'Enter');
  await waitFor(() => page.viewer.open, 'モーダルが開く');
  const rep = pressListItem(page, 'plan.md');
  await waitFor(() => title(page) === 'plan.md', 'レポートに切り替わる');
  assert.equal(page.viewer.open, true, 'モーダルは開いたまま');
  assert.equal(vbody(page), 'plan のレポート\n');
  assert.equal(viewerMode(page).isPreviewShown, true, 'レポートはプレビューで出す（リンクから開いたときと同じ）');
  assert.deepEqual(stepList(page).current, ['plan.md']);
  assertSameElement(page.document.activeElement, rep, '押したボタンにフォーカスが残る（並びを描き直してフォーカスを落とさない）');
  const back = pressListItem(page, '判定');
  assert.equal(title(page), 'plan の判定（iter 1）');
  assert.ok(vbody(page).includes('reason: 要件を満たす'), vbody(page));
  assert.deepEqual(viewerMode(page), { isRawShown: true, isPreviewShown: false, preview: '', selected: null });
  assert.deepEqual(stepList(page).current, ['判定']);
  assertSameElement(page.document.activeElement, back, '押したボタンにフォーカスが残る');
});

test('並びでレポートの取得を待つ間に Esc で閉じたら、遅れて届いたレポートでモーダルを開き直さない', async () => {
  const page = await renderedPage();
  const opener = page.document.querySelector('#tl .judge[data-ji]');
  press(page, opener, 'Enter');
  assert.equal(title(page), 'plan の判定（iter 1）');
  // レポートの取得だけ止めておき、閉じた後に応答を返す
  let release; const held = new Promise((r) => { release = r; });
  const text = Promise.resolve('遅れて届いたレポート');
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => u.startsWith('/api/report') ? held.then(() => ({ ok: true, status: 200, text: () => text })) : realFetch(u);
  pressListItem(page, 'plan.md');
  pressEscape(page);
  release();
  await held; await text; await settle(); await settle(); // openReport の await と、後から届く close イベントまで終わらせる
  assert.equal(page.viewer.open, false, '閉じたまま');
  assertSameElement(page.document.activeElement, opener, '開いた要素にフォーカスが戻る');
  page.ctx.fetch = realFetch;
});

test('並びでレポートの取得を待つ間に「判定」を押したら、遅れて届いたレポートで判定の表示を上書きしない', async () => {
  const page = await renderedPage();
  press(page, page.document.querySelector('#tl .judge[data-ji]'), 'Enter');
  assert.equal(title(page), 'plan の判定（iter 1）');
  // レポートの取得だけ止めておき、後から応答を返す
  let release; const held = new Promise((r) => { release = r; });
  const text = Promise.resolve('遅れて届いたレポート');
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => u.startsWith('/api/report') ? held.then(() => ({ ok: true, status: 200, text: () => text })) : realFetch(u);
  pressListItem(page, 'plan.md');
  pressListItem(page, '判定');
  release();
  await held; await text; await settle(); // openReport の await（応答・本文）の後の処理まで終わらせる
  assert.equal(title(page), 'plan の判定（iter 1）', '遅れて届いたレポートで上書きされない');
  assert.ok(vbody(page).includes('reason: 要件を満たす'), vbody(page));
  assert.deepEqual(stepList(page).current, ['判定']);
  page.ctx.fetch = realFetch;
});

test('判定を開いている間に表示中の run が替わっても、並びのレポートは開いた時点の run から取る', async () => {
  const page = await renderedPage();
  press(page, page.document.querySelector('#path .node.has-j'), 'Enter');
  await waitFor(() => page.viewer.open, 'モーダルが開く');
  // ?run= が無いと、2秒ごとの再描画で新しく始まった run（B）に表示が替わる
  const stateB = JSON.parse(await (await fetch(server.base + '/api/state')).text());
  stateB.active.runDir = '/B'; stateB.active.meta = { ...stateB.active.meta, runSlug: '20261029-100000-bbbb' };
  const reportUrls = [];
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => {
    if (u.startsWith('/api/state')) return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(stateB)) });
    if (u.startsWith('/api/report')) reportUrls.push(u);
    return realFetch(u);
  };
  await page.ctx.tick();
  assert.ok(page.document.getElementById('app').innerHTML.includes('bbbb'), '表示が run B に替わる（前提）');
  pressListItem(page, 'plan.md');
  await waitFor(() => title(page) === 'plan.md', 'レポートに切り替わる');
  assert.equal(reportUrls.length, 1);
  assert.ok(reportUrls[0].includes('&run=' + encodeURIComponent(RUN)), reportUrls[0]);
  assert.equal(vbody(page), 'plan のレポート\n');
  page.ctx.fetch = realFetch;
});

test('並びで切り替えてから閉じると、最初にモーダルを開いた要素にフォーカスが戻る', async (t) => {
  const openersBy = { '経路のカード': '#path .node.has-j', 'タイムラインの判定': '#tl .judge[data-ji]' };
  for (const [name, sel] of Object.entries(openersBy)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      const el = page.document.querySelector(sel);
      press(page, el, 'Enter');
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      pressListItem(page, 'plan.md');
      await waitFor(() => title(page) === 'plan.md', 'レポートに切り替わる');
      pressListItem(page, '判定');
      pressEscape(page);
      await settle(); await settle();
      assert.equal(page.viewer.open, false);
      assertSameElement(page.document.activeElement, el, '戻った先');
    });
  }
});

test('レポートのリンク・未分類のレポート・エラーから開いたモーダルには並びを出さない（判定のモーダルを開いた後でも）', async (t) => {
  const cases = {
    'タイムラインのレポート': { sel: '#tl .rep[data-rel="plan.md"]', title: 'plan.md' },
    '未分類のレポート': { sel: '#reps .rep[data-rel="other.md"]', title: 'other.md' },
    'エラー': { sel: '#tl .judge[data-ei]', title: 'implement のエラー' },
  };
  for (const [name, c] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      press(page, page.document.querySelector('#tl .judge[data-ji]'), 'Enter');
      assert.ok(stepList(page), '判定のモーダルには並びが出る（前提）');
      pressEscape(page);
      await settle(); await settle();
      press(page, page.document.querySelector(c.sel), 'Enter');
      await waitFor(() => page.viewer.open && title(page) === c.title, 'モーダルが開く');
      assert.equal(stepList(page), null);
    });
  }
});

test('並びで切り替えた後に再描画が走っても、表示と並びはそのままで、「判定」で同じ判定に戻り、閉じると作り直されたカードにフォーカスが戻る', async () => {
  const page = await renderedPage();
  const d = page.document;
  const card = d.querySelector('#path .node.has-j');
  press(page, card, 'Enter');
  await waitFor(() => page.viewer.open, 'モーダルが開く');
  pressListItem(page, 'plan.md');
  await waitFor(() => title(page) === 'plan.md', 'レポートに切り替わる');
  await rerender(page, 80);
  assert.equal(card.isConnected, false, '再描画でカードが作り直されている（前提）');
  assert.equal(title(page), 'plan.md');
  assert.deepEqual(stepList(page).labels, ['判定', 'plan.md']);
  assert.deepEqual(stepList(page).current, ['plan.md']);
  pressListItem(page, '判定');
  assert.equal(title(page), 'plan の判定（iter 1）');
  assert.ok(vbody(page).includes('reason: 要件を満たす'), vbody(page));
  pressEscape(page);
  await settle(); await settle();
  assertSameElement(d.activeElement, d.querySelector('#path .node.has-j'), '戻った先');
});

test('再描画で前に行が増えてタイムラインの添字がずれても、並びの「判定」は開いたときの判定に戻る', async (t) => {
  const PREP = { type: 'step_start', step: 'prep', iteration: 1, workflow: 'default', provider: 'claude', timestamp: '2026-10-29T01:00:00.500Z' };
  const writeLog = (events) => fs.writeFileSync(path.join(RUN, 'logs', 'a.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  t.after(() => writeLog(EVENTS));
  writeLog(EVENTS);
  const page = await renderedPage();
  const d = page.document;
  const before = d.querySelector('#path .node.has-j').getAttribute('data-ji');
  press(page, d.querySelector('#path .node.has-j'), 'Enter');
  await waitFor(() => page.viewer.open, 'モーダルが開く');
  pressListItem(page, 'plan.md');
  await waitFor(() => title(page) === 'plan.md', 'レポートに切り替わる');
  writeLog([PREP, ...EVENTS]);
  await rerender(page, 81);
  assert.notEqual(d.querySelector('#path .node.has-j').getAttribute('data-ji'), before, '添字がずれている（前提）');
  pressListItem(page, '判定');
  assert.equal(title(page), 'plan の判定（iter 1）');
  assert.ok(vbody(page).includes('reason: 要件を満たす'), vbody(page));
  assert.deepEqual(stepList(page).labels, ['判定', 'plan.md']);
});

// レポートだけの step・リトライ・並列の子は、手元の run の fixture では作れない（レポートの付く行は mtime で決まる）ので、
// /api/state の timeline を差し替えて描かせる。行の形はサーバーが返すもの（bin/takt-dashboard のタイムライン）に合わせる
const judgeOf = (reason, ts) => ({ label: 'approved', stages: [{ stage: 1, method: 'structured_output', status: 'done', response: JSON.stringify({ reason }) }], ts });
const at = (s) => '2026-10-29T01:00:' + s + 'Z';
const ARCH_REL = 'subworkflows/iteration-1--step-review--workflow-review--site-0123456789abcdef/arch-review.md';
// plan は 1回目がレート上限で中断（判定なし・レポート 2件）、2回目で通った（判定あり・レポート 1件）。同じ key の試行が 2つある。
// review は並列で、子 arch-review・sec-review がそれぞれ report フェーズの終了行にレポートを持つ
const STEP_TL = [
  { ts: at('01.000'), kind: 'step', key: 'plan#1', step: 'plan', workflow: 'default', iteration: 1, provider: 'claude', model: null, source: 'log' },
  { ts: at('02.000'), kind: 'done', key: 'plan#1', step: 'plan', status: 'rate_limited', rateProvider: 'claude', reports: ['plan-try1.md', 'notes-try1.md'] },
  { ts: at('03.000'), kind: 'step', key: 'plan#1', step: 'plan', workflow: 'default', iteration: 1, provider: 'claude', model: null, source: 'log' },
  { ts: at('04.000'), kind: 'done', key: 'plan#1', step: 'plan', status: 'done', rateProvider: null, judge: judgeOf('2回目で通った', at('04.000')), reports: ['plan.md'] },
  { ts: at('05.000'), kind: 'step', key: 'review#2', step: 'review', workflow: 'default', iteration: 2, provider: 'claude', model: null, source: 'log' },
  { ts: at('06.000'), kind: 'sub', key: 'arch-review#2', step: 'arch-review', workflow: 'default', iteration: 2, provider: 'claude', model: null, source: 'log' },
  { ts: at('07.000'), kind: 'phase', key: 'arch-review#2', step: 'arch-review', phase: 'report', status: 'done', error: null, tree: '├', reports: [ARCH_REL] },
  { ts: at('08.000'), kind: 'phase', key: 'arch-review#2', step: 'arch-review', phase: 'judge', status: 'done', error: null, tree: '└', judge: judgeOf('構造に問題なし', at('08.000')) },
  { ts: at('06.500'), kind: 'sub', key: 'sec-review#2', step: 'sec-review', workflow: 'default', iteration: 2, provider: 'claude', model: null, source: 'log' },
  { ts: at('07.500'), kind: 'phase', key: 'sec-review#2', step: 'sec-review', phase: 'report', status: 'done', error: null, tree: '├', reports: ['sec-review.md'] },
  { ts: at('08.500'), kind: 'phase', key: 'sec-review#2', step: 'sec-review', phase: 'judge', status: 'done', error: null, tree: '└', judge: judgeOf('秘密情報なし', at('08.500')) },
  { ts: at('09.000'), kind: 'done', key: 'review#2', step: 'review', status: 'done', rateProvider: null, judge: judgeOf('全員承認', at('09.000')) },
];
// 描き直すたびに updatedAt を変えて応答を変える（tick が #app を作り直すように）。レポートは名前から作った本文を返す。
// page.setTimeline で、次の描き直しから返す timeline を差し替える（実行中の run でログが増えた状態を作る）
async function stepPage(timeline = STEP_TL, metaPatch = {}, cardCount = 4) {
  const page = await renderedPage();
  const real = JSON.parse(await (await fetch(server.base + '/api/state')).text());
  let n = 0, current = timeline;
  page.setTimeline = (tl) => { current = tl; };
  stubState(page, () => {
    const body = { ...real, timeline: current, active: { ...real.active, reports: [], meta: { ...real.active.meta, ...metaPatch, updatedAt: '2026-10-29T01:02:' + String(n++).padStart(2, '0') + '.000Z' } } };
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)) });
  });
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => {
    if (!u.startsWith('/api/report')) return realFetch(u);
    const p = new URLSearchParams(u.split('?')[1]).get('p');
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(p + ' の本文\n') });
  };
  await page.ctx.tick();
  assert.equal(page.document.querySelectorAll('#path .node').length, cardCount, '経路のカード: plan の 1回目・2回目、並列の子 2つ（失敗の run は失敗のカードも）（前提）');
  return page;
}
const cards = (page) => page.document.querySelectorAll('#path .node');

test('判定が無くレポートがある経路のカード（.node.has-r）は、role="button" tabindex="0" が付き、ほかのカードはそのまま', async () => {
  const page = await stepPage();
  const [try1, try2, arch, sec] = cards(page);
  assert.ok(try1.classList.contains('has-r'), 'plan の 1回目（判定なし・レポートあり）: ' + try1.className);
  assert.equal(try1.getAttribute('role'), 'button');
  assert.equal(try1.getAttribute('tabindex'), '0');
  for (const c of [try2, arch, sec]) {
    assert.ok(c.classList.contains('has-j'), '判定のあるカードは has-j のまま: ' + c.className);
    assert.equal(c.classList.contains('has-r'), false, c.className);
  }
});

test('レポートだけのカードをクリック・Enter・Space で開くと、最初のレポートを出し、並びにはその試行のレポートだけが「判定」なしで並ぶ', async (t) => {
  const how = {
    'クリック': (page, el) => { el.click(); },
    'Enter': (page, el) => { press(page, el, 'Enter'); },
    'Space': (page, el) => { const ev = press(page, el, ' '); assert.equal(ev.defaultPrevented, true, 'ページのスクロールを止める'); },
  };
  for (const [name, open] of Object.entries(how)) {
    await t.test(name, async () => {
      const page = await stepPage();
      open(page, cards(page)[0]);
      await waitFor(() => page.viewer.open && title(page) === 'plan-try1.md', 'レポートが開く');
      assert.equal(vbody(page), 'plan-try1.md の本文\n');
      const list = stepList(page);
      assert.ok(list, '並びが出ている');
      assert.deepEqual(list.labels, ['plan-try1.md', 'notes-try1.md']);
      assert.deepEqual(list.current, ['plan-try1.md']);
    });
  }
});

test('レポートだけのカードから開いた並びで、別のレポートに切り替えられる', async () => {
  const page = await stepPage();
  press(page, cards(page)[0], 'Enter');
  await waitFor(() => page.viewer.open && title(page) === 'plan-try1.md', 'レポートが開く');
  pressListItem(page, 'notes-try1.md');
  await waitFor(() => title(page) === 'notes-try1.md', '別のレポートに切り替わる');
  assert.equal(vbody(page), 'notes-try1.md の本文\n');
  assert.deepEqual(stepList(page).current, ['notes-try1.md']);
});

test('並びに出るのはその試行の行のレポートだけ（同じ step の別の試行・ほかの並列の子のレポートは混ぜない）', async (t) => {
  const cases = [
    { name: 'リトライ後の plan のカード', pick: (p) => cards(p)[1], title: 'plan の判定（iter 1）', labels: ['判定', 'plan.md'] },
    { name: 'リトライ後の plan の判定ボタン（タイムライン）', pick: (p) => p.document.querySelector('#tl .judge[data-ji="3"]'), title: 'plan の判定（iter 1）', labels: ['判定', 'plan.md'] },
    { name: '並列の子 arch-review のカード（サブワークフローのレポートは名前だけ）', pick: (p) => cards(p)[2], title: 'arch-review の判定（iter 2）', labels: ['判定', 'arch-review.md'] },
    { name: '並列の子 sec-review のカード', pick: (p) => cards(p)[3], title: 'sec-review の判定（iter 2）', labels: ['判定', 'sec-review.md'] },
    { name: '並列の子 sec-review の判定ボタン（タイムライン）', pick: (p) => p.document.querySelector('#tl .judge[data-ji="10"]'), title: 'sec-review の判定（iter 2）', labels: ['判定', 'sec-review.md'] },
  ];
  for (const c of cases) {
    await t.test(c.name, async () => {
      const page = await stepPage();
      const el = c.pick(page);
      assert.ok(el, '開く要素がある（前提）');
      press(page, el, 'Enter');
      await waitFor(() => page.viewer.open, 'モーダルが開く');
      assert.equal(title(page), c.title);
      assert.deepEqual(stepList(page)?.labels, c.labels);
    });
  }
});

test('並列の子の並びからサブワークフローのレポートを開くと、そのレポートのパスで取得して表示する', async () => {
  const page = await stepPage();
  press(page, cards(page)[2], 'Enter');
  await waitFor(() => page.viewer.open, 'モーダルが開く');
  pressListItem(page, 'arch-review.md');
  await waitFor(() => vbody(page) === ARCH_REL + ' の本文\n', 'レポートに切り替わる');
  assert.equal(title(page), 'review › arch-review.md');
});

test('レポートが無く判定がある並列の子のカードは、今までどおり判定だけを開く（並びのボタンは「判定」だけか、並びを出さない）', async () => {
  const tl = STEP_TL.map((r) => r.key === 'sec-review#2' && r.reports ? { ...r, reports: undefined } : r);
  const page = await stepPage(tl);
  press(page, cards(page)[3], 'Enter');
  await waitFor(() => page.viewer.open, 'モーダルが開く');
  assert.equal(title(page), 'sec-review の判定（iter 2）');
  const list = stepList(page);
  assert.ok(list === null || JSON.stringify(list.labels) === '["判定"]', JSON.stringify(list?.labels));
});

test('失敗の行の判定ボタンには、失敗した step の最後の試行のレポートを並べる', async () => {
  const end = { ts: at('10.000'), kind: 'end', status: 'failed', step: 'plan', key: 'plan#1', reason: 'rule_no_match', judge: judgeOf('一致する rule が無い', at('10.000')) };
  const page = await stepPage([...STEP_TL, end], { status: 'failed' }, 5);
  const btn = page.document.querySelector('#tl .judge[data-ji="' + STEP_TL.length + '"]');
  assert.ok(btn, '失敗の行の判定ボタン（前提）');
  press(page, btn, 'Enter');
  await waitFor(() => page.viewer.open, 'モーダルが開く');
  assert.deepEqual(stepList(page)?.labels, ['判定', 'plan.md']);
});

test('レポートだけのカードにフォーカスがあるときに再描画が走っても、作り直された同じカードにフォーカスが残る', async () => {
  const page = await stepPage();
  const d = page.document;
  const card = d.querySelector('#path .node.has-r');
  card.focus();
  assertSameElement(d.activeElement, card, 'フォーカスした（前提）');
  await page.ctx.tick();
  assert.equal(card.isConnected, false, '再描画で作り直されている（前提）');
  assertSameElement(d.activeElement, d.querySelector('#path .node.has-r'), '再描画後のフォーカス');
});

test('レポートだけのカードで開き、並びで切り替えて再描画が走ってから閉じると、作り直された同じカードにフォーカスが戻る', async () => {
  const page = await stepPage();
  const d = page.document;
  const card = d.querySelector('#path .node.has-r');
  press(page, card, 'Enter');
  await waitFor(() => page.viewer.open && title(page) === 'plan-try1.md', 'レポートが開く');
  pressListItem(page, 'notes-try1.md');
  await waitFor(() => title(page) === 'notes-try1.md', '切り替わる');
  await page.ctx.tick();
  assert.equal(card.isConnected, false, '再描画で作り直されている（前提）');
  assert.equal(title(page), 'notes-try1.md');
  assert.deepEqual(stepList(page).labels, ['plan-try1.md', 'notes-try1.md']);
  pressEscape(page);
  await settle(); await settle();
  assertSameElement(d.activeElement, d.querySelector('#path .node.has-r'), '戻った先');
});

test('判定行がまだ無い並列の子のカード（レポートだけ）は、開けるカードになり、自分のレポートの名前だけを「判定」なしで出す', async () => {
  // sec-review の judge の行が無い（report フェーズが終わり、judge がまだの）状態
  const tl = STEP_TL.filter((r) => !(r.key === 'sec-review#2' && r.phase === 'judge'));
  const page = await stepPage(tl);
  const sec = cards(page)[3];
  assert.ok(sec.classList.contains('has-r'), 'sec-review のカード: ' + sec.className);
  assert.equal(sec.getAttribute('role'), 'button');
  assert.equal(sec.getAttribute('tabindex'), '0');
  press(page, sec, 'Enter');
  await waitFor(() => page.viewer.open && title(page) === 'sec-review.md', 'レポートが開く');
  assert.equal(vbody(page), 'sec-review.md の本文\n');
  // レポートが 1つだけで切り替える先が無いので、ボタンにせず名前だけを出す
  assert.deepEqual(stepList(page)?.labels, []);
  assert.equal(stepList(page)?.only, 'sec-review.md');
});

test('終了行が無く、開始行にだけレポートがある step のカードは、開けるカードになり、そのレポートを開く', async () => {
  // サーバーは、試行の終了行が無いときはレポートを開始行に付ける
  const fix = { ts: at('10.000'), kind: 'step', key: 'fix#3', step: 'fix', workflow: 'default', iteration: 3, provider: 'claude', model: null, source: 'log', reports: ['fix.md'] };
  const page = await stepPage([...STEP_TL, fix], {}, 5);
  const card = cards(page)[4];
  assert.ok(card.classList.contains('has-r'), 'fix のカード: ' + card.className);
  assert.equal(card.getAttribute('role'), 'button');
  assert.equal(card.getAttribute('tabindex'), '0');
  press(page, card, 'Enter');
  await waitFor(() => page.viewer.open && title(page) === 'fix.md', 'レポートが開く');
  assert.equal(vbody(page), 'fix.md の本文\n');
  assert.deepEqual(stepList(page)?.labels, []);
  assert.equal(stepList(page)?.only, 'fix.md');
});

test('レポートだけのカードにフォーカスがあるときに、前に行が増えて再描画が走っても、同じカードにフォーカスが残る', async () => {
  const page = await stepPage();
  const d = page.document;
  const card = d.querySelector('#path .node.has-r');
  const before = card.getAttribute('data-si');
  card.focus();
  const prep = { ts: at('00.500'), kind: 'step', key: 'prep#1', step: 'prep', workflow: 'default', iteration: 1, provider: 'claude', model: null, source: 'log' };
  page.setTimeline([prep, ...STEP_TL]);
  await page.ctx.tick();
  const after = d.querySelector('#path .node.has-r');
  assert.notEqual(after.getAttribute('data-si'), before, '添字がずれている（前提）');
  assertSameElement(d.activeElement, after, '再描画後のフォーカス');
});

test('レポートだけの並列の子のカードで開き、再描画で判定ありのカードに変わってから閉じると、そのカードにフォーカスが戻る', async () => {
  // arch-review の judge の行が無い状態で開き、judge が終わった（行が増えた）状態で描き直す
  const page = await stepPage(STEP_TL.filter((r) => !(r.key === 'arch-review#2' && r.phase === 'judge')));
  const d = page.document;
  const arch = cards(page)[2];
  assert.ok(arch.classList.contains('has-r'), '開く前はレポートだけ（前提）: ' + arch.className);
  press(page, arch, 'Enter');
  await waitFor(() => page.viewer.open && title(page) === 'review › arch-review.md', 'レポートが開く');
  page.setTimeline(STEP_TL);
  await page.ctx.tick();
  const now = cards(page)[2];
  assert.ok(now.classList.contains('has-j'), '判定ありに変わった（前提）: ' + now.className);
  pressEscape(page);
  await settle(); await settle();
  assertSameElement(d.activeElement, now, '戻った先');
});

test('同じ step の 2回目の試行のカードで開き、再描画で判定ありに変わってから閉じると、1回目ではなく 2回目のカードに戻る', async () => {
  // plan の 1回目はレート上限で中断（レポートだけ）。2回目は実行中で、終了行が無いのでレポートは開始行に付いている
  const try1 = STEP_TL.slice(0, 2);
  const start2 = { ...STEP_TL[2], reports: ['plan.md'] };
  const page = await stepPage([...try1, start2], {}, 2);
  const d = page.document;
  assert.deepEqual(cards(page).map((c) => c.classList.contains('has-r')), [true, true], 'どちらの試行もレポートだけ（前提）');
  press(page, cards(page)[1], 'Enter');
  await waitFor(() => page.viewer.open && title(page) === 'plan.md', 'レポートが開く');
  // 2回目が終わると、レポートは終了行に移り、終了行に判定が付く
  page.setTimeline([...try1, STEP_TL[2], STEP_TL[3]]);
  await page.ctx.tick();
  const [first, second] = cards(page);
  assert.ok(first.classList.contains('has-r') && second.classList.contains('has-j'), '1回目はレポートだけ・2回目は判定あり（前提）');
  pressEscape(page);
  await settle(); await settle();
  assertSameElement(d.activeElement, second, '戻った先');
});

// ---------- はみ出す表に合わせたモーダルの幅（Issue #50） ----------
// FakeDocument はレイアウトを計算しないので、モーダルの箱（.box）の幅と、プレビューの表（.md-table）の scrollWidth / clientWidth を与える。
// 表の寸法は、ブラウザと同じく、モーダルが開いていてプレビューが見えているときだけ読める（閉じている・hidden の要素は 0）

const BOX_W = 1000;
const TWO_TABLES = '| a | b |\n|---|---|\n| 1 | 2 |\n\n文\n\n| c |\n|---|\n| 3 |\n';
// tables: プレビューに出る表の、上から順の { scroll, client }
function giveSizes(page, tables) {
  const d = page.document, vmd = d.getElementById('vmd');
  d.getElementById('viewer').querySelector('.box').offsetWidth = BOX_W;
  let k = 0;
  d.onElement = (el) => {
    if (!el.classList.contains('md-table')) return;
    const size = tables[k++ % tables.length];
    const isShown = () => page.viewer.open && !isHidden(vmd) && vmd.contains(el);
    Object.defineProperty(el, 'scrollWidth', { get: () => isShown() ? size.scroll : 0, set() {} });
    Object.defineProperty(el, 'clientWidth', { get: () => isShown() ? size.client : 0, set() {} });
  };
}
const boxWidth = (page) => (page.document.getElementById('viewer').querySelector('.box').style.width ?? '').replace(/\s+/g, '');
const FIT_1500 = 'min(1500px,100%)';
// レポートの本文を差し替える（名前ごと。それ以外は起動中のサーバーへ）
function stubReportBodies(page, bodies) {
  const realFetch = page.ctx.fetch;
  page.ctx.fetch = (u) => {
    if (!u.startsWith('/api/report')) return realFetch(u);
    const p = new URLSearchParams(u.split('?')[1]).get('p');
    return p in bodies ? Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(bodies[p]) }) : realFetch(u);
  };
}

test('はみ出す表があるレポートは、一番広い表が収まる幅までモーダルを広げる（上限は画面の幅）', async () => {
  const page = await renderedPage();
  giveSizes(page, [{ scroll: 1200, client: 1000 }, { scroll: 1500, client: 1000 }]); // はみ出しは 200 と 500
  stubReportBodies(page, { 'wide.md': TWO_TABLES });
  await page.ctx.openReport('wide.md');
  assert.equal(boxWidth(page), FIT_1500);
});

test('表が無い・はみ出す表が無いレポートは、モーダルの幅を変えない', async (t) => {
  const cases = {
    '表が無い': { body: '# 見出し\n\n本文\n', tables: [{ scroll: 0, client: 0 }] },
    '表が幅に収まっている': { body: TWO_TABLES, tables: [{ scroll: 800, client: 800 }, { scroll: 1000, client: 1000 }] },
  };
  for (const [name, c] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      giveSizes(page, c.tables);
      stubReportBodies(page, { 'narrow.md': c.body });
      await page.ctx.openReport('narrow.md');
      assert.equal(page.viewer.open, true);
      assert.equal(boxWidth(page), '');
    });
  }
});

test('広げた後に「元のテキスト」に切り替えても幅を保ち、「プレビュー」に戻しても同じ幅', async () => {
  const page = await renderedPage();
  giveSizes(page, [{ scroll: 1200, client: 1000 }, { scroll: 1500, client: 1000 }]);
  stubReportBodies(page, { 'wide.md': TWO_TABLES });
  await page.ctx.openReport('wide.md');
  assert.equal(boxWidth(page), FIT_1500, '広げた（前提）');
  page.document.querySelector('#vmode button[data-mode="raw"]').click();
  assert.equal(viewerMode(page).isRawShown, true, '元のテキストになった（前提）');
  assert.equal(boxWidth(page), FIT_1500);
  page.document.querySelector('#vmode button[data-mode="preview"]').click();
  assert.equal(boxWidth(page), FIT_1500);
});

test('元のテキストで開いたレポートは、「プレビュー」に切り替えた時点で表に合わせて広げる', async () => {
  const page = await renderedPage();
  giveSizes(page, [{ scroll: 1200, client: 1000 }, { scroll: 1500, client: 1000 }]);
  stubReportBodies(page, { 'wide.md': TWO_TABLES });
  await openPlanReport(page);
  page.document.querySelector('#vmode button[data-mode="raw"]').click();
  page.viewer.close();
  await settle(); await settle();
  await page.ctx.openReport('wide.md');
  assert.equal(viewerMode(page).isRawShown, true, '元のテキストで開いた（前提）');
  page.document.querySelector('#vmode button[data-mode="preview"]').click();
  assert.equal(boxWidth(page), FIT_1500);
});

test('広げた後に、判定・エラー・はみ出す表の無いレポートを開くと、幅を元に戻す', async (t) => {
  const cases = {
    '判定': async (page) => { press(page, page.document.querySelector('#tl .judge[data-ji]'), 'Enter'); assert.equal(title(page), 'plan の判定（iter 1）'); },
    'エラー': async (page) => { press(page, page.document.querySelector('#tl .judge[data-ei]'), 'Enter'); assert.equal(title(page), 'implement のエラー'); },
    'はみ出す表の無いレポート': async (page) => { await page.ctx.openReport('narrow.md'); assert.equal(title(page), 'narrow.md'); },
  };
  for (const [name, open] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await renderedPage();
      // wide.md の表は 2つ、narrow.md は表が無い。開く順に寸法を割り当てるので、wide.md の 2つだけがはみ出す
      giveSizes(page, [{ scroll: 1200, client: 1000 }, { scroll: 1500, client: 1000 }]);
      stubReportBodies(page, { 'wide.md': TWO_TABLES, 'narrow.md': '本文だけ\n' });
      await page.ctx.openReport('wide.md');
      assert.equal(boxWidth(page), FIT_1500, '広げた（前提）');
      await open(page);
      assert.equal(boxWidth(page), '');
    });
  }
});

test('並びでレポートに切り替えると表に合わせて広げ、「判定」に戻すと幅を元に戻す', async () => {
  const page = await renderedPage();
  giveSizes(page, [{ scroll: 1200, client: 1000 }, { scroll: 1500, client: 1000 }]);
  stubReportBodies(page, { 'plan.md': TWO_TABLES });
  press(page, page.document.querySelector('#path .node.has-j'), 'Enter');
  await waitFor(() => page.viewer.open, 'モーダルが開く');
  assert.equal(boxWidth(page), '', '判定は元の幅');
  pressListItem(page, 'plan.md');
  await waitFor(() => title(page) === 'plan.md', 'レポートに切り替わる');
  assert.equal(boxWidth(page), FIT_1500);
  pressListItem(page, '判定');
  assert.equal(title(page), 'plan の判定（iter 1）');
  assert.equal(boxWidth(page), '');
});

test('広げた後に 2秒ごとの再描画が走っても、幅は戻らない', async () => {
  const page = await renderedPage();
  giveSizes(page, [{ scroll: 1200, client: 1000 }, { scroll: 1500, client: 1000 }]);
  stubReportBodies(page, { 'wide.md': TWO_TABLES });
  await page.ctx.openReport('wide.md');
  assert.equal(boxWidth(page), FIT_1500, '広げた（前提）');
  await rerender(page, 90);
  assert.ok(page.document.querySelector('#tl table')?.isConnected, '再描画した（前提）');
  assert.equal(boxWidth(page), FIT_1500);
});

// ---------- 中身を入れ替えたときのスクロール位置（Issue #58） ----------
// ブラウザでは、描画されていない要素（閉じた <dialog> の中・hidden の要素）への scrollTop の代入は効かず、表示に戻すと前の位置が出る
// （Chrome 158 のヘッドレスで、fillViewer / showViewerMode と同じ順に操作する最小のページで確認）。再現した手順:
//   - レポート（プレビュー）を下まで → 「元のテキスト」→ 別のレポート → 「プレビュー」: #vmd が前の位置のまま
//   - レポート（元のテキスト）を下まで → 「プレビュー」→ 「判定」: #vbody が途中の位置
//   - レポートを下まで → 閉じる → 別のレポートを開く: 前の位置のまま
// FakeDocument の scrollTop は代入がいつも効くので、#vbody・#vmd の scrollTop を、ブラウザと同じく描画されている間だけ読み書きできるものに差し替える
function trackViewerScroll(page) {
  for (const id of ['vbody', 'vmd']) {
    const el = page.document.getElementById(id);
    let pos = 0;
    const isShown = () => page.viewer.open && !isHidden(el);
    Object.defineProperty(el, 'scrollTop', { get: () => isShown() ? pos : 0, set: (v) => { if (isShown()) pos = Math.max(0, Number(v)); }, configurable: true });
  }
}
// 利用者のスクロール。見えている側しかスクロールできない
function userScroll(page, id, top) {
  const el = page.document.getElementById(id);
  assert.ok(page.viewer.open && !isHidden(el), id + ' が見えている（前提）');
  el.scrollTop = top;
}
// いま見えている側（#vbody か #vmd）とその位置
function shownScroll(page) {
  const d = page.document, shown = ['vbody', 'vmd'].filter((id) => !isHidden(d.getElementById(id)));
  assert.equal(shown.length, 1, '見えているのは片方だけ（前提）');
  return { id: shown[0], top: d.getElementById(shown[0]).scrollTop };
}
const pressMode = (page, mode) => page.document.querySelector('#vmode button[data-mode="' + mode + '"]').click();
async function closeViewerNow(page) { page.viewer.close(); await settle(); await settle(); }
async function scrollPage() {
  const page = await renderedPage();
  trackViewerScroll(page);
  stubReportBodies(page, { 'a.md': '# A\n\n本文\n', 'b.md': '# B\n\n本文\n' });
  return page;
}
// 判定を開き、並びで plan.md に切り替えたページ
async function judgeThenPlanReport(page) {
  press(page, page.document.querySelector('#path .node.has-j'), 'Enter');
  await waitFor(() => page.viewer.open, 'モーダルが開く');
  pressListItem(page, 'plan.md');
  await waitFor(() => title(page) === 'plan.md', 'レポートに切り替わる');
}

test('モーダルの中身を入れ替えたら、見えている側（プレビュー・元のテキスト）をいつも一番上から出す', async (t) => {
  const cases = {
    'レポート → レポート（プレビュー）': async (page) => {
      await page.ctx.openReport('a.md');
      userScroll(page, 'vmd', 400);
      await page.ctx.openReport('b.md');
      return { title: 'b.md', id: 'vmd' };
    },
    'レポート → レポート（元のテキスト）': async (page) => {
      await page.ctx.openReport('a.md');
      pressMode(page, 'raw');
      userScroll(page, 'vbody', 400);
      await page.ctx.openReport('b.md');
      return { title: 'b.md', id: 'vbody' };
    },
    '判定 → レポート（並び）': async (page) => {
      await judgeThenPlanReport(page);
      userScroll(page, 'vmd', 400);
      pressListItem(page, '判定');
      userScroll(page, 'vbody', 300);
      pressListItem(page, 'plan.md');
      await waitFor(() => title(page) === 'plan.md', 'レポートに切り替わる');
      return { title: 'plan.md', id: 'vmd' };
    },
    'レポート（元のテキストを下まで → プレビュー）→ 判定（並び）': async (page) => {
      await judgeThenPlanReport(page);
      pressMode(page, 'raw');
      userScroll(page, 'vbody', 500);
      pressMode(page, 'preview');
      pressListItem(page, '判定');
      return { title: 'plan の判定（iter 1）', id: 'vbody' };
    },
    'レポート（プレビュー）を閉じて別のレポートを開く': async (page) => {
      await page.ctx.openReport('a.md');
      userScroll(page, 'vmd', 400);
      await closeViewerNow(page);
      await page.ctx.openReport('b.md');
      return { title: 'b.md', id: 'vmd' };
    },
    'レポート（元のテキスト）を閉じて別のレポートを開く': async (page) => {
      await page.ctx.openReport('a.md');
      pressMode(page, 'raw');
      userScroll(page, 'vbody', 400);
      await closeViewerNow(page);
      await page.ctx.openReport('b.md');
      return { title: 'b.md', id: 'vbody' };
    },
    'レポート（プレビューを下まで）→ 元のテキスト → 別のレポート → プレビュー': async (page) => {
      await page.ctx.openReport('a.md');
      userScroll(page, 'vmd', 400);
      pressMode(page, 'raw');
      await page.ctx.openReport('b.md');
      pressMode(page, 'preview');
      return { title: 'b.md', id: 'vmd' };
    },
  };
  for (const [name, run] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await scrollPage();
      const expected = await run(page);
      assert.equal(page.viewer.open, true);
      assert.equal(title(page), expected.title);
      assert.deepEqual(shownScroll(page), { id: expected.id, top: 0 });
    });
  }
});

test('同じレポートのまま「プレビュー」と「元のテキスト」を切り替えても、それぞれのスクロール位置を保つ', async () => {
  const page = await scrollPage();
  await page.ctx.openReport('a.md');
  userScroll(page, 'vmd', 300);
  pressMode(page, 'raw');
  userScroll(page, 'vbody', 500);
  pressMode(page, 'preview');
  assert.deepEqual(shownScroll(page), { id: 'vmd', top: 300 });
  pressMode(page, 'raw');
  assert.deepEqual(shownScroll(page), { id: 'vbody', top: 500 });
});

test('開いているモーダルのスクロール位置は、2秒ごとの再描画で動かない', async (t) => {
  const cases = { 'プレビュー': ['preview', 'vmd', 95], '元のテキスト': ['raw', 'vbody', 96] };
  for (const [name, [mode, id, n]] of Object.entries(cases)) {
    await t.test(name, async () => {
      const page = await scrollPage();
      await page.ctx.openReport('a.md');
      pressMode(page, mode);
      userScroll(page, id, 300);
      await rerender(page, n);
      assert.ok(page.document.querySelector('#tl table')?.isConnected, '再描画した（前提）');
      assert.deepEqual(shownScroll(page), { id, top: 300 });
    });
  }
});

// ---------- タスク欄の「step」の行と区切りのバー（Issue #60） ----------
// /api/state の active.segments（区切りの [{ name, state }]。state は done・run・pending・err・intr）・stepName・stepIndex（1 始まり）を差し替えて描く。
// 区切りは .bar の中の要素で、1つに区切りの線（.seg。状態ごとに seg-<state> のクラスが付く）と名前（.seg-name。いまの step だけ now が付く）が入る

const SEGS_5 = ['plan', 'replan', 'write_tests', 'implement', 'peer-review'];
const segsOf = (states, names = SEGS_5) => names.map((name, i) => ({ name, state: states[i] }));
// 描き直すたびに updatedAt を変えて応答を変える。page.setSteps で、次の描き直しから返す値を差し替える
async function pageWithSteps(steps) {
  const real = JSON.parse(await (await fetch(server.base + '/api/state?run=' + encodeURIComponent(RUN))).text());
  const page = await renderedPage();
  let n = 0, cur = steps;
  page.setSteps = (s) => { cur = s; };
  stubState(page, () => {
    const { segments, stepName, stepIndex, meta = {}, maxSteps = 30 } = cur;
    const body = { ...real, active: { ...real.active, segments, stepName, stepIndex, maxSteps, meta: { ...real.active.meta, ...meta, updatedAt: '2026-10-29T01:03:' + String(n++).padStart(2, '0') + '.000Z' } } };
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)) });
  });
  await page.ctx.tick();
  return page;
}
// 「step」の行の値（行が無ければ null）。FakeDocument は文字のノードを持たないので、#app の HTML から読む
function stepRowText(page) {
  const html = page.document.getElementById('app').innerHTML;
  const rows = [...html.matchAll(/<div class="row\b[^"]*"[^>]*><span class="k">step<\/span><span>([\s\S]*?)<\/span><\/div>/g)];
  assert.ok(rows.length <= 1, '「step」の行は 1つだけ');
  return rows.length ? unescapeHtml(rows[0][1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim() : null;
}
// タスク欄のバー。区切りの状態のクラスと、名前の並び（いまの step の名前は now の付いたもの）
function stepBar(page) {
  const sec = page.document.querySelector('section.c2');
  const bars = sec.querySelectorAll('.bar');
  assert.ok(bars.length <= 1, 'バーは 1つ');
  if (!bars.length) return { bar: null, names: sec.querySelectorAll('.seg-name').length ? [] : null };
  const cells = bars[0].children;
  const states = cells.map((c) => c.querySelectorAll('.seg')), nameEls = cells.map((c) => c.querySelectorAll('.seg-name'));
  assert.ok([...states, ...nameEls].every((x) => x.length === 1), '区切り 1つに、線と名前が 1つずつ');
  // 文字は innerHTML を代入した #app の HTML にしか残らない
  const texts = [...page.document.getElementById('app').innerHTML.matchAll(/<div class="seg-name\b[^>]*>([\s\S]*?)<\/div>/g)].map((m) => unescapeHtml(m[1]).trim());
  assert.equal(texts.length, cells.length);
  return {
    bar: states.map(([el]) => (el.className.split(/\s+/).find((k) => /^seg-(done|run|pending|err|intr)$/.test(k)) ?? '(なし)').slice(4)),
    names: texts,
    now: texts.filter((x, i) => nameEls[i][0].classList.contains('now')),
  };
}
const RUNNING_AT_REVIEW = { segments: segsOf(['done', 'pending', 'done', 'done', 'run']), stepName: 'peer-review', stepIndex: 5, meta: { status: 'running', currentStep: 'develop', currentIteration: 7 } };

test('タスク欄の「step」の行は「いまの step の名前（何番目 / 区切りの数）· N回目」で、上限（max_steps）は出さない', async () => {
  const page = await pageWithSteps(RUNNING_AT_REVIEW);
  assert.equal(stepRowText(page), 'peer-review（5 / 5）· 7回目');
  assert.equal(/<span class="k">イテレーション<\/span>/.test(page.document.getElementById('app').innerHTML), false, '「イテレーション」の行は「step」の行に置き換わった');
});

test('区切りの 1列の幅は、一番長い名前の文字数（全角は 2文字ぶん）から決まり、12文字で頭打ちになる', async () => {
  const widthOf = async (...names) => {
    const page = await pageWithSteps({ ...RUNNING_AT_REVIEW, segments: names.map((name) => ({ name, state: 'done' })), stepName: names[0], stepIndex: 1 });
    return /minmax\(min\(100%,(.+?)ch\),1fr\)/.exec(page.document.querySelector('.bar').getAttribute('style'))[1];
  };
  assert.equal(await widthOf('plan', 'review'), '6');
  assert.equal(await widthOf('plan', '確認する'), '8');
  assert.equal(await widthOf('plan', 'follow-up-review'), '12');
  assert.equal(await widthOf(''), '0');
});

test('「…」になりうる長い名前の区切りだけ Tab でフォーカスでき、再描画しても同じ区切りにフォーカスが残る', async () => {
  const names = ['plan', 'follow-up-review', 'implement', 'remediation-loop'];
  const steps = { ...RUNNING_AT_REVIEW, segments: names.map((name) => ({ name, state: 'done' })), stepName: 'plan', stepIndex: 1 };
  const page = await pageWithSteps(steps);
  const d = page.document;
  const cells = () => d.querySelector('.bar').children;
  assert.deepEqual(cells().map((c) => c.getAttribute('tabindex')), [null, '0', null, '0']);
  const el = cells()[3];
  el.focus();
  assertSameElement(d.activeElement, el, 'フォーカスした（前提）');
  await page.ctx.tick();
  assert.equal(el.isConnected, false, '再描画で作り直されている（前提）');
  assertSameElement(d.activeElement, cells()[3], '再描画後のフォーカス');
});

test('画面の幅で「…」になったかを測り直し、短い名前でも「…」になれば Tab で止まり、収まれば止まらない', async () => {
  const names = ['plan', 'follow-up-review', 'implement'];
  const page = await pageWithSteps({ ...RUNNING_AT_REVIEW, segments: names.map((name) => ({ name, state: 'done' })), stepName: 'plan', stepIndex: 1 });
  const cells = page.document.querySelector('.bar').children;
  const measure = (widths) => { cells.forEach((c, i) => { const n = c.querySelector('.seg-name'); n.clientWidth = 60; n.scrollWidth = widths[i]; }); page.ctx.markCutSteps(); return cells.map((c) => c.getAttribute('tabindex')); };
  assert.deepEqual(measure([30, 60, 70]), [null, null, '0']);
  assert.deepEqual(measure([30, 90, 50]), [null, '0', null]);
});

test('カーソルを置いた区切りは、名前を全部出している間は測らずに Tab の止まり方を保ち、離れたら測り直す', async () => {
  const names = ['plan', 'follow-up-review', 'implement'];
  const page = await pageWithSteps({ ...RUNNING_AT_REVIEW, segments: names.map((name) => ({ name, state: 'done' })), stepName: 'plan', stepIndex: 1 });
  const d = page.document;
  const cells = () => d.querySelector('.bar').children;
  const setWidths = (widths) => cells().forEach((c, i) => { const n = c.querySelector('.seg-name'); n.clientWidth = 60; n.scrollWidth = widths[i]; });
  const fire = (type, target, relatedTarget = null) => d.listeners.fire(type, { target, relatedTarget }, d);
  fire('pointerover', cells()[1].querySelector('.seg-name'));
  setWidths([30, 60, 50]); // 折り返して全部出しているので、はみ出していないように見える
  page.ctx.listeners.fire('resize', { type: 'resize' }, page.ctx); // 画面の幅が変わった（イベントが markCutSteps の引数に渡っても落ちない）
  assert.equal(cells()[1].getAttribute('tabindex'), '0', 'カーソルの下の区切りは Tab で止まるまま');
  await page.ctx.tick();
  setWidths([30, 60, 50]);
  page.ctx.markCutSteps();
  assert.equal(cells()[1].getAttribute('tabindex'), '0', '再描画で作り直されても、カーソルの下の区切りは測らない');
  // 狭い幅で「…」になった短い名前（plan）も、カーソルを置いたまま描き直したら Tab で止まるまま。フォーカスも残る
  setWidths([90, 90, 50]);
  page.ctx.markCutSteps();
  fire('pointerover', cells()[0]);
  cells()[0].focus();
  assertSameElement(d.activeElement, cells()[0], 'フォーカスした（前提）');
  const before = cells()[0];
  await page.ctx.tick();
  assert.equal(before.isConnected, false, '再描画で作り直されている（前提）');
  assert.equal(cells()[0].getAttribute('tabindex'), '0', '短い名前でも、描き直す前の判定を引き継ぐ');
  assertSameElement(d.activeElement, cells()[0], '再描画後のフォーカス');
  d.getElementById('tlrz').focus(); // フォーカスをほかへ移す
  fire('pointerout', cells()[0], d.body);
  setWidths([30, 90, 50]); // 離れると「…」に戻る
  fire('pointerout', cells()[1], d.body);
  assert.deepEqual(cells().map((c) => c.getAttribute('tabindex')), [null, '0', null]);
});

test('タスク欄は、再描画してもスクロール位置が残る', async () => {
  const page = await pageWithSteps(RUNNING_AT_REVIEW);
  const sec = () => page.document.getElementById('tasksec');
  sec().scrollHeight = 900; sec().clientHeight = 300; sec().scrollTop = 120;
  await page.ctx.tick();
  assert.equal(sec().scrollTop, 120);
});

test('区切りは .bar の中に区切りの数だけ並び、状態ごとのクラスが付く。名前はその下に同じ順で並ぶ', async (t) => {
  const cases = {
    '進行中': [RUNNING_AT_REVIEW, ['done', 'pending', 'done', 'done', 'run']],
    '失敗': [{ segments: segsOf(['done', 'pending', 'done', 'err', 'pending']), stepName: 'implement', stepIndex: 4, meta: { status: 'failed', currentIteration: 3 } }, ['done', 'pending', 'done', 'err', 'pending']],
    '中断': [{ segments: segsOf(['done', 'intr', 'pending', 'pending', 'pending']), stepName: 'replan', stepIndex: 2, meta: { status: 'interrupted', currentIteration: 2 } }, ['done', 'intr', 'pending', 'pending', 'pending']],
  };
  for (const [name, [steps, bar]] of Object.entries(cases)) {
    await t.test(name, async () => {
      const b = stepBar(await pageWithSteps(steps));
      assert.deepEqual(b.bar, bar);
      assert.deepEqual(b.names, SEGS_5);
    });
  }
});

test('名前を黄（now）にするのは進行中の run のいまの step だけ。前に戻って run の区切りが複数あっても 1つ、終わった run では付けない', async (t) => {
  const cases = {
    '先頭から順に進んでいる': [RUNNING_AT_REVIEW, ['peer-review']],
    'peer-review から replan に戻った': [{ segments: segsOf(['done', 'run', 'run', 'run', 'run']), stepName: 'replan', stepIndex: 2, meta: { status: 'running', currentIteration: 8 } }, ['replan']],
    '完了': [{ segments: segsOf(['done', 'pending', 'done', 'done', 'done']), stepName: 'peer-review', stepIndex: 5, meta: { status: 'completed', currentIteration: 7 } }, []],
    '失敗': [{ segments: segsOf(['done', 'pending', 'done', 'err', 'pending']), stepName: 'implement', stepIndex: 4, meta: { status: 'failed', currentIteration: 3 } }, []],
  };
  for (const [name, [steps, now]] of Object.entries(cases)) {
    await t.test(name, async () => {
      assert.deepEqual(stepBar(await pageWithSteps(steps)).now, now);
    });
  }
});

test('完了した run も、「step」の行の値は「いまの step の名前（何番目 / 区切りの数）· N回目」', async () => {
  const page = await pageWithSteps({ segments: segsOf(['done', 'pending', 'done', 'done', 'done']), stepName: 'peer-review', stepIndex: 5, meta: { status: 'completed', currentIteration: 7 } });
  assert.equal(stepRowText(page), 'peer-review（5 / 5）· 7回目');
});

test('区切りが無い（yaml から作れない）ときは、バーも名前の行も出さず、値は「いまの step の名前 · N回目」', async () => {
  const page = await pageWithSteps({ segments: [], stepName: 'plan', stepIndex: null, meta: { status: 'running', currentStep: 'develop', currentIteration: 1 } });
  assert.deepEqual(stepBar(page), { bar: null, names: null });
  assert.equal(stepRowText(page), 'plan · 1回目');
});

test('いまの step の名前がまだ無い run（step_start も currentStep も無い）は、値を「N回目」だけにする（先頭に「·」を出さない）', async () => {
  const page = await pageWithSteps({ segments: [], stepName: null, stepIndex: null, meta: { status: 'running', currentIteration: 1 } });
  assert.equal(stepRowText(page), '1回目');
});

test('いまの step がどの区切りにも当たらないときは、バーは全部 pending のまま出し、値は「いまの step の名前 · N回目」', async () => {
  const page = await pageWithSteps({ segments: segsOf(['pending', 'pending', 'pending'], ['plan', 'implement', 'review']), stepName: 'zzz', stepIndex: null, meta: { status: 'running', currentIteration: 1 } });
  const b = stepBar(page);
  assert.deepEqual(b.bar, ['pending', 'pending', 'pending']);
  assert.deepEqual(b.now, []);
  assert.equal(stepRowText(page), 'zzz · 1回目');
});

test('step の名前（yaml・ログ由来）は HTML として解釈せず、文字のまま出す', async () => {
  const page = await pageWithSteps({ segments: [{ name: '<i>x</i>', state: 'run' }], stepName: '<i>x</i>', stepIndex: 1, meta: { status: 'running', currentIteration: 1 } });
  assert.equal(page.document.querySelectorAll('section.c2 i').length, 0, '<i> の要素ができていない');
  assert.equal(stepRowText(page), '<i>x</i>（1 / 1）· 1回目');
  assert.deepEqual(stepBar(page).names, ['<i>x</i>']);
});

test('2秒ごとの再描画で区切りの状態が変わっても、バーと名前の行は 1組のまま、新しい状態で描き直される', async () => {
  const page = await pageWithSteps(RUNNING_AT_REVIEW);
  assert.deepEqual(stepBar(page).bar, ['done', 'pending', 'done', 'done', 'run'], '最初の描画（前提）');
  page.setSteps({ segments: segsOf(['done', 'run', 'run', 'run', 'run']), stepName: 'replan', stepIndex: 2, meta: { status: 'running', currentIteration: 8 } });
  await page.ctx.tick();
  await page.ctx.tick();
  const b = stepBar(page);
  assert.deepEqual(b.bar, ['done', 'run', 'run', 'run', 'run']);
  assert.deepEqual(b.names, SEGS_5);
  assert.deepEqual(b.now, ['replan']);
  assert.equal(stepRowText(page), 'replan（2 / 5）· 8回目');
});
