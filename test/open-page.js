// テスト共通: 起動中のダッシュボード（task-list-world.js の world）のページを、FakeDocument に描いて開く。
// / の <script> を node:vm で動かし、sel の要素が描かれるまで待つ。レイアウトは計算しない
import vm from 'node:vm';
import { FakeDocument, cssEscape } from './fake-dom.js';
import { waitFor } from './helpers.js';

export async function openPage(w, search, sel) {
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
export const openDetail = (w, runDir, extra = '') => openPage(w, '?run=' + encodeURIComponent(runDir) + extra, '#tasksec');
export const openList = (w, search = '') => openPage(w, search, '.trow');
// 一覧の行の補足（.ts）を、縦線で区切った項目に分けたもの
export const subParts = (row) => row.querySelectorAll('.ts .sp').map((x) => x.textContent);
