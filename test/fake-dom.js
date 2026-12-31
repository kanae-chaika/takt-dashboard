// テスト共通: ブラウザの DOM の代わり（FakeDocument）。依存ライブラリを入れない方針でブラウザを使えないので、bin/ui/app.js を node:vm で動かすテストがこれを document として渡す。
// ブラウザが行う次の動作だけを真似する:
//   - innerHTML を代入すると子要素を作り直す（前の要素は DOM から外れる。2秒ごとの再描画で起きること）
//   - <dialog> だけが showModal() / close() を持つ。showModal() は中の最初のボタンへフォーカスを移し、close() は後から close イベントを出す
//   - フォーカスできるのは、ブラウザでフォーカスできる要素だけ
//   - イベントは要素 → 親 → document の順に伝わり、インラインの on〜 属性も実行する
// レイアウトは計算しない（寸法はすべて 0）。寸法が要るテストは document.onElement で作られた要素に与える
import vm from 'node:vm';

const VOID = new Set(['img', 'br', 'input', 'meta', 'link', 'hr']);
export const unescapeHtml = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');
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

export class FakeEvent {
  constructor(type, init = {}) { Object.assign(this, { bubbles: true, cancelable: true, key: undefined, repeat: false }, init); this.type = type; this.defaultPrevented = false; this.isStopped = false; }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this.isStopped = true; }
}

export class Listeners {
  constructor() { this.map = {}; }
  add(type, fn) { (this.map[type] ??= []).push(fn); }
  remove(type, fn) { this.map[type] = (this.map[type] ?? []).filter((f) => f !== fn); }
  fire(type, ev, thisArg) { for (const fn of [...(this.map[type] ?? [])]) fn.call(thisArg, ev); }
}

class FakeElement {
  constructor(doc, tag, attrs = {}) {
    this.ownerDocument = doc; this.localName = tag.toLowerCase(); this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs }; this.children = []; this.parentElement = null; this.parentNode = null;
    this.style = {}; this.nodes = []; this._html = ''; this.listeners = new Listeners();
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
  // nodes は子の並び（文字はそのまま、要素は FakeElement）。textContent はブラウザと同じく、子孫の文字を並び順につないで返す
  get textContent() { return this.nodes.map((n) => typeof n === 'string' ? n : n.textContent).join(''); }
  set textContent(v) { this._detachChildren(); this.nodes = [String(v)]; }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); this._detachChildren(); parseInto(this, this._html); }
  _detachChildren() { for (const c of this.children) { c.parentElement = null; c.parentNode = null; } this.children = []; this.nodes = []; }
  appendChild(c) { c.parentElement = this; c.parentNode = this; this.children.push(c); this.nodes.push(c); return c; }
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
  // ブラウザでフォーカスできる要素だけ受け付ける（href の無い <a>・tabindex の無い <div>・disabled のボタンはフォーカスできない）
  get isFocusable() { return !this.hasAttribute('disabled') && (this.localName === 'button' || this.localName === 'select' || this.hasAttribute('tabindex') || (this.localName === 'a' && this.hasAttribute('href'))); }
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

// 生成される HTML の範囲で動く簡易パーサー。タグの間の文字は、その時点で開いている要素の nodes に入れる（textContent 用。文字のノードは作らない）
function parseInto(parent, html) {
  const doc = parent.ownerDocument;
  const stack = [parent];
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
  let m, last = 0;
  const addText = (end) => { if (end > last) stack[stack.length - 1].nodes.push(unescapeHtml(html.slice(last, end))); };
  while ((m = re.exec(html))) {
    addText(m.index); last = re.lastIndex;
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
  addText(html.length);
}

export class FakeDocument {
  constructor(bodyHtml) {
    this.documentElement = new FakeElement(this, 'html'); // CSS の変数（--tab-w など）を書くのに使う
    this.documentElement.style.setProperty = function (name, value) { this[name] = value; };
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

export const cssEscape = (s) => String(s).replace(/^(\d)|[^\w-]/g, (m, d) => d !== undefined ? '\\' + d.charCodeAt(0).toString(16) + ' ' : '\\' + m);
