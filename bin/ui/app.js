const esc = (s) => String(s ?? '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const escA = (s) => esc(s).replace(/"/g,'&quot;');
document.addEventListener('click', (e) => {
  const t = e.target.closest && e.target.closest('button.rep[data-rel]'); if (t) { noteOpener(t); openReport(t.dataset.rel); }
  const j = e.target.closest && e.target.closest('button.judge[data-ji]'); if (j) { noteOpener(j); const i = Number(j.dataset.ji); openJudge(TL[i], stepReports(TL, i)); }
  const er = e.target.closest && e.target.closest('button.judge[data-ei]'); if (er) { noteOpener(er); openError(TL[Number(er.dataset.ei)]); }
});
let TL = []; // 描画中のタイムライン行（判定の詳細をクリックで開くために保持）
let LATEST = -1; // TL の中で一番新しい行の index
const jst = (ts) => ts ? new Date(ts).toLocaleTimeString('ja-JP', { hour12:false }) : '';
// 開始日時。分まで（一覧で run を見分けるのに秒は要らない）。jst と同じくブラウザのタイムゾーンで出す。meta.json に startTime が無い・日時として読めない run は空にする（文字列・数値以外は Date に渡さない。{"toString":null} のような値は new Date が例外を投げ、一覧の描画が止まるため）
const startMs = (ts) => ts && (typeof ts === 'string' || typeof ts === 'number') ? new Date(ts).getTime() : NaN;
const startAt = (ts) => { const d = new Date(startMs(ts)); if (isNaN(d)) return ''; const p = (n) => String(n).padStart(2,'0'); return p(d.getMonth()+1)+'/'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes()); };
// 実行中の経過時間（秒まで。2秒ごとに進むのが見えるように）と、終わった run の所要時間（1分以上なら秒は要らない）。60分以上は「2時間9分」の形にする
const fmt = (ms) => { const s=Math.max(0,Math.floor(ms/1000)), h=Math.floor(s/3600); return (h ? h+'時間' : '')+Math.floor(s%3600/60)+'分'+String(s%60).padStart(2,'0')+'秒'; };
const fmtTotal = (ms) => ms < 60000 ? Math.max(0,Math.floor(ms/1000))+'秒' : fmt(ms).replace(/\d+秒$/, '');
// ログに provider/model の記録が無い行（並列の子）は設定から引いた値。表示は同じにし、出どころは title（hover）だけで示す
function pm(r){
  const cur = esc(r.provider ?? '?') + (r.model ? '/' + esc(r.model) : ''); // model 未指定（provider の既定）は provider 名だけ
  if (r.switchFrom) return '<span class="sw" title="レート上限などで切替">'+esc(r.switchFrom)+' → '+cur+'</span>'; // 切替があった開始行は黄色で「切替前 → 切替後」
  // provider が無いのは、設定の書き方（ladder・pool・assignments・personas）からは決まらないとき。takt の logging.usage_events を有効にすると実際の値が出る
  const t = r.source==='log' ? '' : r.provider == null ? ' title="設定（'+escA(r.source)+'）からは判別できないため不明。takt の logging.usage_events を有効にすると実際の値を表示"' : ' title="実行ログに記録が無いため設定（'+escA(r.source)+'）からの推定"';
  return '<span'+t+'>'+cur+'</span>';
}
function repLinks(r){ return (r.reports||[]).map(rel => '<button type="button" class="rep" data-rel="'+escA(rel)+'">'+esc(rel.split('/').pop())+'</button>').join(' '); }
// 判定ラベルの色分け。タイムライン・タスク欄のボタンと経路のノードで同じ分類にする（needs_fix は takt の「修正が要る」判定なので reject と同じ赤）
const judgeClass = (label) => /^approve/i.test(label) ? 'j-approved' : /^(reject|needs_fix)/i.test(label) ? 'j-rejected' : '';
// 判定結果のラベル（rule 名そのまま）。クリックで judge の reason を開く。ラベルが無く stage だけある場合は「判定」
function judgeLink(r, i){
  if ((!r.judge || (!r.judge.label && !r.judge.stages.length)) && r.errors && r.errors.length) return '<button type="button" class="judge j-rejected" data-ei="'+i+'" title="クリックでエラーの内容を表示">エラー</button>';
  if (!r.judge || (!r.judge.label && !r.judge.stages.length)) return '';
  const label = r.judge.label || '判定ログ';
  const cls = judgeClass(label);
  return '<button type="button" class="judge '+cls+'" data-ji="'+i+'" title="'+escA(label)+'（クリックで判定理由を表示）">'+esc(label)+'</button>';
}
// 判定を開き、下の並び（#vsteps）にその step のレポートを出す。reps はその試行の行に付いたレポート（stepReports）
function openJudge(r, reps){
  setViewerStep({ judge: r, reps, run: shownRun });
  showJudge(r);
}
function showJudge(r){
  const j = r.judge;
  const lines = ['一致した rule: ' + (j.label ?? '(記録なし)'), ''];
  for (const s of j.stages) {
    lines.push('stage ' + (s.stage ?? '?') + ' · ' + (s.method ?? '?') + ' · ' + (s.status ?? '?'));
    let parsed = null; try { parsed = JSON.parse(s.response); } catch {}
    if (parsed && typeof parsed === 'object') for (const [k, v] of Object.entries(parsed)) lines.push('  ' + k + ': ' + (typeof v === 'string' ? v : JSON.stringify(v)));
    else lines.push('  ' + s.response);
    lines.push('');
  }
  const [it, attempt] = ((r.key||'').split('#')[1] || '').split('@'); // key は step#iter または step#iter@n（n 回目の試行）
  setViewerTitle(r.step + ' の判定（iter ' + it + (attempt ? '・' + attempt + ' 回目' : '') + '）');
  fillViewer(lines.join('\n'), '14px'); // 判定の理由は短い文章なのでレポートより大きく
  showViewer();
  markViewerStep(-1);
}
// ---------- 判定のモーダルの下の並び（判定とその step のレポートを切り替える） ----------
// viewerStep は開いている step（判定の行とレポートの一覧）。開いた時点の行と一覧を持つ（TL の添字で持つと、2秒ごとの再描画で行が入れ替わり、添字がずれるため）。
// run は開いた時点の表示中の run。並びからレポートを取るときに使う（開いている間に表示中の run が替わっても、一覧と同じ run から取るため）
// 判定のモーダル・経路のカードから開いたときだけ持ち、タイムラインのレポートのリンク・未分類のレポート・エラーでは null（並びを出さない）
let viewerStep = null;
// 外から開くたびに 1回だけ描く。中で切り替えるときは描き直さない（押したボタンが DOM から外れ、フォーカスが body に落ちるため）。
// ボタンに button.rep[data-rel] / button.judge[data-ji] を使わないのは、document のクリック処理が拾って開いた要素（戻り先）を上書きするため。data-vi は reps の添字で、-1 が判定
function setViewerStep(step){
  viewerStep = step;
  const box = document.getElementById('vsteps');
  box.hidden = !(step && step.reps.length);
  // 判定が無くレポートが 1つだけなら、切り替える先が無いので、ボタンにせず名前だけを出す
  if (!box.hidden && !step.judge && step.reps.length === 1) { box.innerHTML = '<span class="vone" title="'+escA(step.reps[0])+'">'+esc(step.reps[0].split('/').pop())+'</span>'; return; }
  box.innerHTML = box.hidden ? '' : (step.judge ? '<button type="button" data-vi="-1">判定</button>' : '') + step.reps.map((rel, k) => '<button type="button" data-vi="'+k+'" title="'+escA(rel)+'">'+esc(rel.split('/').pop())+'</button>').join('');
}
// いま出しているもの（-1 は判定、0 以上は reps の添字）に aria-current を付ける
function markViewerStep(vi){
  for (const b of document.querySelectorAll('#vsteps button[data-vi]')) { if (Number(b.dataset.vi) === vi) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
}
// その試行の行に付いたレポート。サーバーはレポートを、試行の終了行があればそこに、無ければ開始行に付けるので、
// 開始行から同じ key の次の開始行（通常の step のリトライ）の手前までにある同じ key の行を集める。並列の子は key で、ほかの子の行と分ける
function stepReports(tl, i){
  const key = tl[i].key; if (!key) return [];
  const isStart = (r) => r.kind==='step' || r.kind==='sub';
  const found = tl.findLastIndex((r, k) => k <= i && r.key === key && isStart(r));
  const from = found < 0 ? i : found, out = []; // 開始行が無い（ログが途中から始まる等）ときは、開いた行から集める
  for (let k = from; k < tl.length; k++) {
    const r = tl[k]; if (r.key !== key) continue;
    if (k > from && isStart(r)) break;
    out.push(...(r.reports || []));
  }
  return out;
}
// ---------- タイムラインの高さ（下端のバーをドラッグ。localStorage に保存） ----------
// 上段（実行中のタスク + タイムライン）は一体で、下のバーをドラッグすると両方の高さが変わる。経路はそれに合わせて上下する
// 高さの範囲。下限はタイムラインの見出しと数行が残る高さ。上限は aria-valuemax のために決めたもの（省略すると 100 と解釈され、既定の 460 が範囲外になる）で、
// ドラッグ・キー操作とも同じ値で止める
const TL_H_MIN = 180, TL_H_MAX = 2000;
const clampRowH = (h) => Math.min(TL_H_MAX, Math.max(TL_H_MIN, h));
// 保存済みの値も範囲に収める（上限が無かった版で保存した大きな値や、手で書き換えた値が aria-valuemax を超えないように）
let TL_H = 460; try { TL_H = clampRowH(Number(localStorage.getItem('tlH')) || 460); } catch {}
function applyRowH(){
  for (const el of document.querySelectorAll('section.toprow')) el.style.height = TL_H + 'px'; const tl = document.getElementById('tl'); if (tl) tl.style.height = (TL_H - 62) + 'px';
  const rz = document.getElementById('tlrz'); if (rz) { rz.setAttribute('aria-valuenow', String(TL_H)); rz.setAttribute('aria-valuetext', TL_H + 'px'); } // 読み上げに今の高さを伝える
  markCutSteps(); // 高さを縮めてタスク欄にスクロールバーが出ると、幅が狭まって step の名前が「…」になることがある（window の resize は起きない）
}
function resetRowH(){ TL_H = 460; applyRowH(); try { localStorage.removeItem('tlH'); } catch {} drawEdges(); }
document.addEventListener('dblclick', (e) => { if (e.target.id === 'tlrz') resetRowH(); }); // ダブルクリックで既定の高さに戻す
// マウスを使えない人もバーで高さを変えられるようにする: ↓ / ↑ で 20px ずつ（範囲はドラッグと同じ）、Enter で既定に戻す（ダブルクリックと同じ）。
// 矢印キーの既定動作（ページのスクロール）は止める。バー自身がフォーカスされているときだけ反応する
document.addEventListener('keydown', (e) => {
  if (e.target.id !== 'tlrz') return;
  if (e.key === 'Enter') { e.preventDefault(); resetRowH(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  TL_H = clampRowH(TL_H + (e.key === 'ArrowDown' ? 20 : -20)); applyRowH();
  try { localStorage.setItem('tlH', String(TL_H)); } catch {}
  drawEdges();
});
document.addEventListener('mousedown', (e) => {
  if (!(e.target.id === 'tlrz')) return;
  e.preventDefault();
  const y0 = e.clientY, h0 = TL_H;
  const move = (ev) => { TL_H = clampRowH(Math.round(h0 + ev.clientY - y0)); applyRowH(); };
  const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.style.cursor = ''; try { localStorage.setItem('tlH', String(TL_H)); } catch {} drawEdges(); };
  document.body.style.cursor = 'row-resize';
  document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
});
// ---------- Markdown のプレビュー（レポート） ----------
// レポート（takt のエージェントが書く Markdown）を HTML にする。依存ライブラリを入れない方針なので、実際のレポートで使われている記法だけを自前で読む:
// 見出し（#）・段落・箇条書き / 番号リスト（入れ子・チェックボックス）・表・コードブロック（``` / ~~~）・引用・水平線、
// 行内は `コード`・**太字**・*斜体*・~~取り消し線~~・[リンク](URL)・URL・<br>・\ によるエスケープ。それ以外（画像・脚注・生の HTML など）は文字のまま出す
// レポートは LLM の出力なので、本文は必ず esc() を通してから組み立てる（生の HTML はタグにしない）。リンクにするのは http: / https: だけ
const MD_MAX_DEPTH = 16; // 引用・リストの入れ子の上限。これより深い部分は文字のまま出す（> を大量に重ねた入力で再帰が深くなりすぎないように）
const MD_HOLD = '\uE000'; // 変換済みの HTML を置いておく目印（私用領域の文字。入力からは取り除く）
const MD_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/, MD_HEAD = /^ {0,3}(#{1,6})[ \t]+(.*)$/, MD_HR = /^ {0,3}([-*_])(?: *\1){2,} *$/, MD_QUOTE = /^ {0,3}>/;
const MD_ITEM = /^( *)([-*+]|\d{1,9}[.)])(?: +(.*))?$/, MD_DELIM = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;
const mdIndent = (l) => l.length - l.trimStart().length;
const mdLink = (url, inner) => '<a href="' + escA(url) + '" target="_blank" rel="noopener noreferrer">' + inner + '</a>';
// リポジトリ・Issue・PR のリンク。URL が分からないとき（tasks.yaml に pr_url が 1 件も無いなど）は文字のまま出す
const extLink = (url, text) => url ? mdLink(url, esc(text)) : esc(text);
// 太字・斜体・取り消し線。esc() 済みの文字列に掛ける。_斜体_ は読まない（snake_case の識別子が斜体になるため。実際のレポートでも使われていない）
const mdEmph = (h) => h.replace(/\*\*(?=\S)(.*?\S)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>').replace(/~~(?=\S)([^~]*?\S)~~/g, '<del>$1</del>');
function mdInline(src){
  // コード・リンクは、変換した HTML を held に置いて目印に差し替える（中の * や URL を、後の変換がもう一度触らないように）。最後に戻す
  const held = [];
  const hold = (html) => MD_HOLD + (held.push(html) - 1) + MD_HOLD;
  let s = String(src).replaceAll(MD_HOLD, '');
  // \ によるエスケープと `コード`。左から順に読む（\` はコードを始めず、コードの中の \ はそのまま）
  s = s.replace(/\\([!-/:-@[-`{-~])|(`+)([^`]|[^`].*?[^`])\2(?!`)/g, (m, ch, tick, code) => hold(ch !== undefined ? esc(ch) : '<code>' + esc(code.replace(/^ (.*[^ ].*) $/, '$1')) + '</code>'));
  // [文字](URL)。http / https 以外（相対パス・javascript: など）と画像（![…](…)）は文字のまま。URL に目印（コード等）が混ざるものも通さない（属性の中に HTML を戻さない）
  s = s.replace(/(!?)\[([^\]]+)\]\(([^)\s\uE000]+)\)/g, (m, bang, text, url) => bang || !/^https?:\/\//i.test(url) ? m : hold(mdLink(url, mdEmph(esc(text)))));
  // 文中の URL。URL に使える ASCII の文字だけを取り、末尾の句読点・閉じ括弧は URL に含めない（日本語の文は URL の直後に文字が続くため）
  s = s.replace(/https?:\/\/[\w\-.~:/?#[\]@!$&'()*+,;=%]+/gi, (m) => {
    let u = m;
    while (/[.,;:!?'*]$/.test(u) || (u.endsWith(')') && u.split(')').length > u.split('(').length) || (u.endsWith(']') && u.split(']').length > u.split('[').length)) u = u.slice(0, -1);
    return /^https?:\/\/./i.test(u) ? hold(mdLink(u, esc(u))) + m.slice(u.length) : m;
  });
  // 残りをエスケープしてから装飾する。生の HTML のうち <br> だけは改行にする（表のセルの中の改行に使われている）
  s = mdEmph(esc(s)).replace(/&lt;br\s*\/?&gt;/gi, '<br>');
  const restore = (t) => t.replace(/\uE000(\d+)\uE000/g, (m, i) => restore(held[i]));
  return restore(s);
}
// 表の 1 行をセルに分ける。\| は区切りではなく文字の |（GFM と同じく、コードの中の | も \| と書かれている）
function mdCells(line){
  const s = line.trim(), cells = []; let cur = '';
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\' && s[k + 1] === '|') { cur += '|'; k++; }
    else if (s[k] === '|') { cells.push(cur); cur = ''; }
    else cur += s[k];
  }
  cells.push(cur);
  if (cells.length > 1 && cur === '' && s.endsWith('|')) cells.pop(); // 行末の | の後ろ
  if (s.startsWith('|')) cells.shift(); // 行頭の | の前
  return cells.map((c) => c.trim());
}
// 表の始まり: | を含む行の次が区切り行（|---|:--:|）で、列の数が同じ
const mdIsTable = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && MD_DELIM.test(lines[i + 1]) && mdCells(lines[i]).length === mdCells(lines[i + 1]).length;
// 段落を終わらせる行。箇条書きの前に空行を入れないレポートが多いので、リストも段落を終わらせる
const mdStartsBlock = (lines, i) => MD_FENCE.test(lines[i]) || MD_HEAD.test(lines[i]) || MD_HR.test(lines[i]) || MD_QUOTE.test(lines[i]) || MD_ITEM.test(lines[i]) || mdIsTable(lines, i);
// isTight: 空行の無いリスト項目の中。段落を <p> で包まない（項目ごとに段落の余白が付かないように）
function mdBlocks(lines, depth, isTight){
  if (depth > MD_MAX_DEPTH) return '<p>' + lines.map(esc).join('<br>') + '</p>';
  let out = '', i = 0;
  while (i < lines.length) {
    const line = lines[i]; let m;
    if (!line.trim()) { i++; continue; }
    // コードブロック。開始と同じ記号が同じ数以上並ぶ行まで（閉じが無ければ最後まで）。中身は開始行の字下げぶんだけ左に寄せる（リストの中のコードブロック）
    if ((m = MD_FENCE.exec(line)) && !(m[1][0] === '`' && m[2].includes('`'))) {
      const ind = mdIndent(line), close = new RegExp('^ *' + m[1][0] + '{' + m[1].length + ',} *$'), code = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) code.push(lines[i].slice(Math.min(ind, mdIndent(lines[i]))));
      i++;
      out += '<pre><code>' + esc(code.join('\n')) + '</code></pre>'; continue;
    }
    if ((m = MD_HEAD.exec(line))) { out += '<h' + m[1].length + '>' + mdInline(m[2].replace(/[ \t]+#+[ \t]*$/, '').trim()) + '</h' + m[1].length + '>'; i++; continue; }
    if (MD_HR.test(line)) { out += '<hr>'; i++; continue; }
    if (MD_QUOTE.test(line)) {
      const inner = [];
      for (; i < lines.length && MD_QUOTE.test(lines[i]); i++) inner.push(lines[i].replace(/^ {0,3}> ?/, ''));
      out += '<blockquote>' + mdBlocks(inner, depth + 1) + '</blockquote>'; continue;
    }
    if (mdIsTable(lines, i)) {
      const head = mdCells(line), align = mdCells(lines[i + 1]).map((c) => c.startsWith(':') && c.endsWith(':') ? ' class="al-c"' : c.endsWith(':') ? ' class="al-r"' : '');
      const row = (cells, tag) => '<tr>' + head.map((h, k) => '<' + tag + align[k] + '>' + mdInline(cells[k] ?? '') + '</' + tag + '>').join('') + '</tr>'; // 列の数は見出しに合わせる（足りないセルは空、余りは捨てる）
      let body = '';
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) body += row(mdCells(lines[i]), 'td');
      out += '<div class="md-table"><table><thead>' + row(head, 'th') + '</thead><tbody>' + body + '</tbody></table></div>'; continue;
    }
    // リスト。同じ字下げ・同じ種類（- と 1.）の行が項目で、それより字下げの深い行は直前の項目の中身（入れ子のリスト・続きの段落・コードブロック）。
    // 「1. 」の下を 2 文字だけ下げて書くレポートもあるので、CommonMark より緩く、少しでも深ければ中身とする
    if ((m = MD_ITEM.exec(line))) {
      const base = m[1].length, isOl = /\d/.test(m[2]);
      const isItem = (l) => { const x = MD_ITEM.exec(l); return !!x && x[1].length === base && /\d/.test(x[2]) === isOl && !MD_HR.test(l); };
      const next = (k) => { while (k < lines.length && !lines[k].trim()) k++; return k; }; // 空行を飛ばした次の行
      out += isOl ? '<ol' + (parseInt(m[2], 10) === 1 ? '' : ' start="' + parseInt(m[2], 10) + '"') + '>' : '<ul>';
      while (i < lines.length && isItem(lines[i])) {
        const x = MD_ITEM.exec(lines[i]), off = base + x[2].length + 1, body = [x[3] ?? ''];
        for (i++; i < lines.length; i++) {
          const k = next(i); // 空行は、その先に項目の中身が続くときだけ中身に入れる
          if (k >= lines.length || mdIndent(lines[k]) <= base) break;
          body.push(lines[i].slice(Math.min(off, mdIndent(lines[i]))));
        }
        const task = /^\[([ xX])\](?: +|$)/.exec(body[0]); if (task) body[0] = body[0].slice(task[0].length);
        out += (task ? '<li class="task"><input type="checkbox" disabled' + (task[1] === ' ' ? '' : ' checked') + '> ' : '<li>') + mdBlocks(body, depth + 1, !body.some((l) => !l.trim()) || body.length === 1) + '</li>';
        const k = next(i); if (k < lines.length && isItem(lines[k])) i = k; // 項目の間の空行
      }
      out += isOl ? '</ol>' : '</ul>'; continue;
    }
    // 段落。行の区切りは改行のまま出す（日本語の文は行をつなぐと余計な空白が入る。元のテキストと行が対応していたほうが見比べやすい）
    const para = [line.trim()];
    for (i++; i < lines.length && lines[i].trim() && !mdStartsBlock(lines, i); i++) para.push(lines[i].trim());
    const html = para.map(mdInline).join('<br>');
    out += isTight ? html : '<p>' + html + '</p>';
  }
  return out;
}
// 行頭のタブは 4 文字の字下げとして読む
function renderMarkdown(text){ return mdBlocks(String(text).split(/\r?\n/).map((l) => l.replace(/^[ \t]+/, (w) => w.replaceAll('\t', '    '))), 0, false); }
// ---------- 経路表示 ----------
// 並列の子の key（x#1 / x#1@2）を、子の key（x#1）と何回目の試行かに分ける。@ で区切らず末尾の @n だけを見るのは、takt の step の名前に @ を使えるため
// （review@security#1 と review@quality#1 を同じ子とみなさない）
const attemptOf = (key) => { const m = /@(\d+)$/.exec(key); return m ? { base: key.slice(0, m.index), nth: Number(m[1]) } : { base: key, nth: 1 }; };
// 後にやり直しがある並列の子の試行の key の Set。takt は並列の子の execute がエラーで終わると、親の step を中断せず同じ iteration のまま execute から
// やり直し、サーバーはその試行の key に @n を付ける（x#1 → x#1@2）。同じ親の step 行の中で、@n を除いた key が同じ子の行が後にもあり、
// その試行の execute が error で終わっていれば「やり直しあり」とする。takt 0.79.0 の ParallelRunner は execute が done でも出力が空なら走り直し、
// サーバーはそれにも @n を付けるが、エラーの後のやり直しではないので含めない（その試行は今までどおり別のカードとして縦に並べる）。
// 親の step 行で区切るのは、レート上限で親ごと中断したときも 2つ目の枠の子に @2 が付くため（そちらは枠が 2つ並ぶ表示のままにする）。
// 経路（pathModel）とタイムライン（rowHtml）が同じ判定を使うよう、ここだけで判定する
function retriedKeys(tl){
  const execStatus = {};
  for (const r of tl) if (r.kind==='phase' && r.phase==='execute') execStatus[r.key] = r.status;
  const out = new Set(); let last = {};
  for (const r of tl) {
    if (r.kind==='step') { last = {}; continue; }
    if (r.kind!=='sub') continue;
    const { base } = attemptOf(r.key);
    if (last[base] && execStatus[last[base]]==='error') out.add(last[base]);
    last[base] = r.key;
  }
  return out;
}
// i 番目の行の step が、その後にもう一度始まったか。takt はレート上限で止まった step を同じ iteration でやり直すので、同じ key の開始行が後ろに出る。
// やり直しが始まる前や、やり直さずに終わった run で「→ リトライ」と出さないために使う。経路とタイムラインで食い違わないよう、ここだけで判定する
const isStepRerun = (tl, i) => tl.some((r, k) => k > i && r.kind==='step' && r.key===tl[i].key);
// タイムラインの行から経路のモデルを作る。通常ステップは箱、並列ステップは枠（中に子の箱）。レート上限のリトライは同じステップの箱がもう 1 つ並び、
// 枠の中の子のやり直しは、枠の中で 1回目の右に並ぶ（chains: やり直しでつながる試行の並び。先頭の試行の開始順）。
// 直前の試行が retried（エラーの後にやり直した）のときだけ同じ並びにつなぎ、done の後の走り直しは新しい並びの先頭にする
function pathModel(tl, meta, retried){
  const nodes = []; let open = null;
  const st = (status) => status==='done' ? 'done' : status==='rate_limited' ? 'warn' : status ? 'err' : (meta.status==='running' ? 'run' : meta.status==='interrupted' ? 'intr' : 'err');
  tl.forEach((r, i) => {
    if (r.kind==='step') { open = { kind:'step', key:r.key, name:r.step, workflow:r.workflow, iter:r.iteration, pm:r, ts:r.ts, status:null, label:null, ji:-1, si:i, children:[] }; nodes.push(open); }
    else if (r.kind==='sub') { if (open) { open.kind = 'parallel'; open.children.push({ key:r.key, name:r.step, pm:r, ts:r.ts, status:null, label:null, ji:-1, ei:-1, si:i }); } }
    else if (r.kind==='phase') { const c = open && open.children.find((x) => x.key===r.key); if (c) { c.tsEnd = r.ts; if (r.status==='rate_limited') c.status='rate_limited'; else if (r.status==='error') { c.status='error'; if (r.errors && retried.has(r.key)) c.ei = i; } if (r.phase==='judge' && r.status==='done') { c.status='done'; c.label=r.judge?.label ?? null; c.ji = r.judge ? i : -1; } } }
    else if (r.kind==='done') { const n = [...nodes].reverse().find((x) => x.key===r.key && x.status===null); if (n) { n.status=r.status; n.tsEnd=r.ts; n.label=r.judge?.label ?? null; n.ji = r.judge ? i : -1; if (n===open) open = null; } }
    else if (r.kind==='end') { nodes.push({ kind:'end', name: r.status==='interrupted' ? '中断' : r.status, status: r.status, reason:r.reason, ts:r.ts, ji: r.judge ? i : -1, children:[] }); }
  });
  // ri: 判定が無くレポートがあるノードの開始行の添字（判定の代わりにレポートを開く）。無ければ -1
  const ri = (x) => x.ji < 0 && x.si !== undefined && stepReports(tl, x.si).length ? x.si : -1;
  for (const n of nodes) { n.cls = n.kind==='end' ? (n.status==='interrupted' ? 'intr' : 'err') : st(n.status); n.ri = ri(n); for (const c of n.children) { c.isRetried = retried.has(c.key); c.cls = c.isRetried ? 'err' : st(c.status); c.ri = ri(c); } }
  // isLimitRetried: レート上限で止まった後、takt が同じ step をやり直した箱。子は、親の step ごとやり直されるので、親の行で決める
  for (const n of nodes) {
    const isRerun = n.kind!=='end' && isStepRerun(tl, n.si);
    for (const x of [n, ...n.children]) x.isLimitRetried = isRerun && x.status==='rate_limited';
  }
  for (const n of nodes) {
    const lastChain = new Map(); n.chains = [];
    for (const c of n.children) {
      const { base } = attemptOf(c.key), ch = lastChain.get(base);
      if (ch && retried.has(ch[ch.length - 1].key)) ch.push(c); else { const nc = [c]; n.chains.push(nc); lastChain.set(base, nc); }
    }
    for (const ch of n.chains) ch.forEach((c, k) => { c.isRetry = k > 0; });
    n.hasRetry = n.chains.some((ch) => ch.length > 1);
  }
  return nodes;
}
const limitText = (n) => 'rate_limited' + (n.isLimitRetried ? ' → リトライ' : '');
function cardHtml(n, big, edge=''){ // edge: 経路の端の印（' first' / ' last'）。端のポートを出さないために使う
  // 判定かレポート、やり直し前のエラーを開けるノードだけキーボードで操作できるようにする。data-si は開始行の添字（失敗のノードには開始行が無い）
  // やり直し前のエラー（has-e）は、タイムラインの「エラー」ボタンと同じくエラーの行（data-ei）を開く。同じ子の試行のカードは中身の文言が同じなので、
  // 読み上げで見分けられるよう、何回目の試行かと押すと何が開くかを名前に入れる。名前を付けるとカードの中身は読まれなくなるので、provider / model も入れる
  const si = n.si !== undefined ? '" data-si="'+n.si : '';
  const who = n.pm?.provider ? ' '+n.pm.provider+(n.pm.model ? '/'+n.pm.model : '') : '';
  const ea = () => escA(n.name+' '+attemptOf(n.key).nth+'回目'+who+' error → リトライ（エラーの内容を表示）');
  const j = n.ei>=0 ? ' has-e" role="button" tabindex="0" aria-label="'+ea()+'" data-ei="'+n.ei+si : n.ji>=0 ? ' has-j" role="button" tabindex="0" data-ji="'+n.ji+si : n.ri>=0 ? ' has-r" role="button" tabindex="0'+si : '';
  // 試行の位置。retried: 後にやり直しがある（次の試行へ線を出す）、retry: 2回目以降（前の箱からの線を受けない）
  const pos = (n.isRetried ? ' retried' : '') + (n.isRetry ? ' retry' : '');
  const t = ' title="'+escA((n.ts?jst(n.ts):'')+(n.tsEnd?' → '+jst(n.tsEnd):''))+'"';
  const jc = n.label && judgeClass(n.label) ? ' ' + judgeClass(n.label) : '';
  const label = n.isRetried ? '<span class="jl">error → リトライ</span>' : n.status==='rate_limited' ? '<span class="jl">'+limitText(n)+'</span>' : n.label ? '<span class="jl'+jc+'" title="'+escA(n.label)+'">'+esc(n.label)+'</span>' : (n.reason ? '<span class="jl">'+esc(n.reason)+'</span>' : '<span class="'+(n.cls==='err'?'jl':'muted')+'">'+esc(n.status ?? (n.cls==='run'?'実行中':''))+'</span>');
  return '<div class="node st-'+n.cls+edge+pos+j+'"'+t+'><span class="port prev"></span><span class="port next"></span>'
    + '<div class="nm">'+esc(n.name)+(big && n.workflow && n.workflow!=='default' ? ' <span class="wf">['+esc(n.workflow)+']</span>' : '')+(big && n.iter ? ' <span class="wf">· '+esc(n.iter)+'/'+(MAX ?? '?')+'</span>' : '')+'</div>'
    + '<div class="sv"><span class="dot"></span>'+label+'</div>'
    + (n.pm ? '<div class="pmv">'+pm(n.pm)+'</div>' : '') + '</div>';
}
function pathHtml(nodes){
  const edgeOf = (i) => (i===0 ? ' first' : '') + (i===nodes.length-1 ? ' last' : '');
  // レート上限は、止まった子のカードに出すので見出しには出さない。どの子で止まったかがログに無いときだけ、理由が消えないよう見出しに出す
  const glStatus = (n) => n.status==='rate_limited' ? (n.children.some((c) => c.status==='rate_limited') ? '' : limitText(n)) : n.status && n.status!=='done' ? n.status : '';
  const gl = (n) => '<span class="gl">parallel · '+esc(n.name)+(n.iter ? ' · '+esc(n.iter)+'/'+(MAX ?? '?') : '')+(glStatus(n) ? ' · <span class="jl">'+esc(glStatus(n))+'</span>' : '')+'</span>';
  // やり直しのある枠だけ、子ごとの試行を 1行（.tries）にして横に並べる（列の数は一番多い試行の数）。やり直しの無い枠は今までどおり縦に並べる
  const groupHtml = (n, i) => n.hasRetry
    ? '<div class="group st-'+n.cls+edgeOf(i)+' has-retry" style="grid-template-columns:repeat('+Math.max(...n.chains.map((ch) => ch.length))+',auto)">'+gl(n)+n.chains.map((ch) => '<div class="tries">'+ch.map((c) => cardHtml(c, false)).join('')+'</div>').join('')+'</div>'
    : '<div class="group st-'+n.cls+edgeOf(i)+'">'+gl(n)+n.children.map((c) => cardHtml(c, false)).join('')+'</div>';
  return '<div class="lane">' + nodes.map((n, i) => n.kind==='parallel' ? groupHtml(n, i) : cardHtml(n, true, edgeOf(i))).join('') + '<svg class="edges"></svg></div>';
}
// ポート同士を線で結ぶ。並列の枠は「前の箱 → 各子」「各子 → 次の箱」に扇状に広げる（公式の実行経路と同じ）。
// 枠の中でやり直した子は、前の箱からは 1回目に、次の箱へは最後の試行からつなぎ、試行どうしは同じ行（.tries）の隣のカードへつなぐ
function drawEdges(){
  const lane = document.querySelector('#path .lane'); if (!lane) return;
  // 横スクロールが出て、かつバーが常時表示の従来型（場所を取る。offsetHeight と clientHeight の差がバーの太さ）のときだけ下に余白を足す。
  // 余白が無いと並列の枠の点線（一番下に来る要素）がバーに密着する。オーバーレイ型（macOS の既定。スクロール中だけ表示）は
  // バーが消えれば点線が見えるので足さない。見えていない間もずっと余白が空くのを避けるため。スクロールしないときも足さず、見た目を変えない
  const path = lane.parentElement; path.style.paddingBottom = path.scrollWidth > path.clientWidth && path.offsetHeight !== path.clientHeight ? '12px' : '';
  const svg = lane.querySelector('svg.edges'); const L = lane.getBoundingClientRect();
  svg.setAttribute('width', lane.scrollWidth); svg.setAttribute('height', lane.scrollHeight);
  const pt = (el, side) => { const r = el.querySelector('.port.'+side).getBoundingClientRect(); return [r.left + r.width/2 - L.left, r.top + r.height/2 - L.top]; };
  const items = [...lane.children].filter((el) => el.classList.contains('node') || el.classList.contains('group'));
  const ins = (el) => el.classList.contains('group') ? [...el.querySelectorAll('.node')].filter((n) => !n.classList.contains('retry')) : [el];
  const outs = (el) => el.classList.contains('group') ? [...el.querySelectorAll('.node')].filter((n) => !n.classList.contains('retried')) : [el];
  let d = '';
  const curve = (x1,y1,x2,y2,cls) => { const dx = Math.max(18, (x2-x1)/2); return '<path'+(cls?' class="'+cls+'"':'')+' d="M'+x1+' '+y1+' C'+(x1+dx)+' '+y1+' '+(x2-dx)+' '+y2+' '+x2+' '+y2+'"/>'; };
  for (let i = 0; i < items.length - 1; i++) {
    const A = outs(items[i]), B = ins(items[i+1]);
    if (A.length > 1 && B.length > 1) {
      // 並列 → 並列（リトライなど）は総当たりで線が絡むので、中間の 1 点に集めてから広げる
      const pa = A.map((a) => pt(a,'next')), pb = B.map((b) => pt(b,'prev'));
      const mx = (Math.max(...pa.map((q) => q[0])) + Math.min(...pb.map((q) => q[0]))) / 2;
      const my = (pa.reduce((t,q) => t+q[1], 0)/pa.length + pb.reduce((t,q) => t+q[1], 0)/pb.length) / 2;
      pa.forEach(([x,y], k) => { d += curve(x,y,mx,my, A[k].classList.contains('st-done') ? 'e-done' : ''); });
      pb.forEach(([x,y]) => { d += curve(mx,my,x,y,''); });
      d += '<circle cx="'+mx+'" cy="'+my+'" r="3" fill="var(--dim)"/>';
      continue;
    }
    for (const a of A) for (const b of B) { const [x1,y1] = pt(a,'next'), [x2,y2] = pt(b,'prev'); d += curve(x1,y1,x2,y2, a.classList.contains('st-done') ? 'e-done' : ''); }
  }
  for (const a of lane.querySelectorAll('.group .node.retried')) {
    const row = [...a.parentElement.children], b = row[row.indexOf(a) + 1];
    if (b) { const [x1,y1] = pt(a,'next'), [x2,y2] = pt(b,'prev'); d += curve(x1,y1,x2,y2,''); }
  }
  svg.innerHTML = d;
}
window.addEventListener('resize', drawEdges);
// 実際に「…」になった step の名前だけ Tab で止まるようにする。幅は描画と画面の幅で変わるので、そのたびに測り直す（測れない＝幅が 0 のときは描画時の見積もりのまま）
// カーソルを置いた・フォーカスした区切りは名前を折り返して全部出しているので、省略の有無を測れない。測らずに今の状態（描き直した直後は cutBefore の結果）のままにし、離れたときに測り直す
// （カーソルの下の区切りは再描画で作り直されるので、要素ではなく data-step（サーバーの key。yaml の並びでの番目で、通らなかった step を外しても変わらない）で覚える）
let hoveredStep = null;
// step のバーの 1列の幅を、一番長い名前の実際の幅（px）に詰める。描画のときの ch での見積もりは「0」の幅で数えるので、英字の名前では実際より広く、早く折り返すため。
// 列の幅はそろえたまま（折り返した行の step も同じ幅）にする。名前は .seg-name ではなく data-name を、バーの中の見えない span に入れて測る
// （カーソルを置いた step は名前を折り返して出しているため。canvas で測ると、画面の拡大率によっては描いた幅とずれ、一番長い名前が「…」になりうるため）。
// 測れない（幅が 0）ときは見積もりのまま
function fitStepColumns(){
  const bar = document.querySelector('.bar');
  if (!bar || typeof document.createElement !== 'function') return;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap';
  bar.appendChild(probe);
  const widthOf = (text) => { probe.textContent = text; return probe.getBoundingClientRect().width; };
  const cap = widthOf('0'.repeat(SEG_NAME_MAX)); // SEG_NAME_MAX 文字（ch）まで。見積もりと同じ頭打ち
  const w = Math.ceil(Math.min(cap, Math.max(0, ...[...bar.querySelectorAll('.step')].map((s) => widthOf(s.dataset.name ?? '')))));
  probe.remove();
  if (w) bar.style.gridTemplateColumns = 'repeat(auto-fit,minmax(min(100%,' + w + 'px),1fr))';
}
function markCutSteps(cutBefore){
  for (const el of document.querySelectorAll('.bar .step')) {
    if (document.activeElement === el || el.dataset.step === hoveredStep) { if (cutBefore) { if (cutBefore.has(el.dataset.step)) el.setAttribute('tabindex', '0'); else el.removeAttribute('tabindex'); } continue; }
    const n = el.querySelector('.seg-name'); if (!n || !n.clientWidth) continue;
    if (n.scrollWidth > n.clientWidth) el.setAttribute('tabindex', '0'); else el.removeAttribute('tabindex');
  }
}
window.addEventListener('resize', () => markCutSteps()); // resize のイベントを cutBefore として渡さない
const stepOf = (t) => t && t.closest ? t.closest('.bar .step') : null;
document.addEventListener('pointerover', (e) => { const s = stepOf(e.target); hoveredStep = s ? s.dataset.step : null; });
document.addEventListener('pointerout', (e) => { const s = stepOf(e.target); if (s && stepOf(e.relatedTarget) !== s) { hoveredStep = null; markCutSteps(); } });
document.addEventListener('focusout', (e) => { if (stepOf(e.target)) setTimeout(markCutSteps); }); // focusout の時点ではまだフォーカスが残っているので、移った後に測る
// 判定のあるノードは判定を、判定が無くレポートだけあるノードは最初のレポートを開く（どちらも下の並びでその step のレポートに切り替えられる）。
// 後にやり直しがあるノードは、その試行のエラーを開く（タイムラインの「エラー」ボタンと同じ）
function openNode(n){
  noteOpener(n);
  if (n.matches('.has-e')) { openError(TL[Number(n.dataset.ei)]); return; }
  if (n.matches('.has-j')) { const i = Number(n.dataset.ji); openJudge(TL[i], stepReports(TL, i)); return; }
  const reps = stepReports(TL, Number(n.dataset.si));
  openReport(reps[0], { judge: null, reps, run: shownRun });
}
document.addEventListener('click', (e) => { const n = e.target.closest && e.target.closest('.node.has-j, .node.has-r, .node.has-e'); if (n) openNode(n); });
// role="button" の <div> は Enter / Space で click にならないので自分で開く。Space の既定動作（ページのスクロール）は止める。
// ノード自身がフォーカスされているときだけ反応する（モーダルの中などで押したキーを拾わないように）
document.addEventListener('keydown', (e) => { const n = e.target; if ((e.key === 'Enter' || e.key === ' ') && n.matches && n.matches('.node.has-j, .node.has-r, .node.has-e')) { e.preventDefault(); openNode(n); } });
function openError(r){
  const lines = [];
  for (const e of r.errors) { lines.push(jst(e.ts) + '  ' + e.phase + ' → ' + e.status); lines.push(e.text); lines.push(''); }
  setViewerTitle(r.step + ' のエラー');
  setViewerStep(null);
  fillViewer(lines.join('\n'), '13px');
  showViewer();
}
function rowHtml(r, i, retried, tl){
  if (r.kind==='step') return '<tr'+(i===LATEST?' class="latest"':'')+'><td class="ts">'+jst(r.ts)+'</td><td class="step">▶ '+esc(r.step)+(r.workflow&&r.workflow!=='default'?' <span class="muted">['+esc(r.workflow)+']</span>':'')+' <span class="muted">· '+esc(r.iteration)+'/'+(MAX ?? '?')+'</span></td><td class="pm">'+pm(r)+'</td><td class="reps" colspan="2">'+repLinks(r)+'</td></tr>';
  if (r.kind==='sub')  return '<tr'+(i===LATEST?' class="latest"':'')+'><td class="ts">'+jst(r.ts)+'</td><td class="sub">├▶ '+esc(r.step)+'</td><td class="pm">'+pm(r)+'</td><td class="reps" colspan="2">'+repLinks(r)+'</td></tr>';
  if (r.kind==='phase') {
    // エラーは本文を長々と出さず、「エラー」リンク + 先頭 80 文字。全文はクリックでモーダル
    // レポートのリンクは report フェーズの終了行に出す（開始行と同じ列）。リンクが無い行は td にクラスを付けず、今までの折り返しのまま
    const reps = repLinks(r);
    // 並列の子の、後にやり直しがあるエラー（retriedKeys）は、やり直しで続いたことが分かるよう黄色の「⚠ execute → error → リトライ」にする
    const isRetried = r.status==='error' && retried.has(r.key);
    const tail = '<td>'+(isRetried ? '⚠ ' : '')+esc(r.phase)+' → '+esc(r.status)+(isRetried ? ' → リトライ' : '')+'</td><td'+(reps?' class="reps"':'')+' colspan="2">'+(r.error?judgeLink(r, i)+' <span class="err">'+esc(r.error.slice(0,80))+(r.error.length>80?'…':'')+'</span>':judgeLink(r, i))+(reps?' '+reps:'')+'</td></tr>';
    // 木の中の行: 左端の時刻列は空け、枝（├ / └）の後ろに終了時刻を置く（左端に時刻があるのは開始・完了の行だけ）
    if (r.tree && r.status!=='rate_limited') return '<tr class="phase'+(isRetried?' warn':'')+(i===LATEST?' latest':'')+'"><td class="ts"></td><td class="sub">&nbsp;&nbsp;&nbsp;&nbsp;'+r.tree+'<span class="ts">'+jst(r.ts)+'</span></td>'+tail;
    return '<tr class="'+(r.status==='rate_limited'?'warn':'phase')+(i===LATEST?' latest':'')+'"><td class="ts">'+jst(r.ts)+'</td><td class="sub">'+(r.status==='rate_limited'?'⚠':'│')+' '+esc(r.step)+'</td>'+tail;
  }
  if (r.kind==='switch') return '<tr class="warn"><td class="ts">'+jst(r.ts)+'</td><td class="'+(r.top?'step':'sub')+'">⚠ '+esc(r.step)+'</td><td class="pm" colspan="3">'+esc(r.from)+' → <b>'+esc(r.to)+'</b></td></tr>';
  if (r.kind==='done') {
    const rl = r.status==='rate_limited';
    // レポートのリンクは完了の行に出す。判定を provider の列、リンクを開始行のリンクと同じ列に置く。リンクが無い行は今までどおり 1 つのセル
    const reps = repLinks(r);
    const label = rl ? 'rate_limited'+(r.rateProvider?'（'+esc(r.rateProvider)+'）':'')+(isStepRerun(tl, i) ? ' → リトライ' : '')
                     : '→ '+esc(r.status);
    return '<tr class="'+(rl?'warn':(r.status==='done'?'done':'alert'))+(i===LATEST?' latest':'')+'"><td class="ts">'+jst(r.ts)+'</td><td class="step">'+(rl?'⚠':'■')+' '+esc(r.step)+' <span style="font-weight:normal">'+label+'</span></td>'+(reps?'<td>'+judgeLink(r, i)+'</td><td class="reps" colspan="2">'+reps+'</td>':'<td colspan="3">'+judgeLink(r, i)+'</td>')+'</tr>';
  }
  if (r.kind==='end') {
    const intr = r.status==='interrupted';
    return '<tr class="'+(intr?'interrupted':'alert')+(i===LATEST?' latest':'')+'"><td class="ts">'+jst(r.ts)+'</td><td class="step" colspan="4">'+(intr?'⏹ 中断':'✖ '+(r.status==='failed'?'失敗':r.status==='aborted'?'中止':esc(r.status)))+' <span style="font-weight:normal">'+esc(r.step)+(r.reason?(r.step?'':' ')+'（'+esc(r.reason)+'）':'')+'</span> '+judgeLink(r, i)+'</td></tr>'; // ステップに入る前の失敗（provider 未インストール等）はステップ名が無く理由だけ
  }
  return '<tr class="alert"><td class="ts">'+jst(r.ts)+'</td><td colspan="4">‼ '+esc(r.type)+' '+esc(r.step)+' '+esc(r.reason)+' '+esc(r.error.slice(0,300))+'</td></tr>';
}
// モーダルのタイトルにするレポートの名前。subworkflow のレポートはパスが長い（subworkflows/iteration-1--step-develop--workflow-…--site-<hash>/…/plan.md）ので、
// 通ってきた step の名前（2 周目以降は #周）とファイル名だけにする。同じ名前のレポートが別の step にもある（testing-review.md など）ので、ファイル名だけにはしない
function reportTitle(rel){
  return rel.split('/').filter((s) => s !== 'subworkflows').map((s) => { const m = /^iteration-(\d+)--step-(.+?)--workflow-/.exec(s); return m ? m[2] + (m[1] === '1' ? '' : '#' + m[1]) : s; }).join(' › ');
}
// step: 判定のモーダル・経路のカードから開いたときの viewerStep（下の並びを出す）。タイムラインのレポートのリンク・未分類のレポートは null（並びを出さない）
async function openReport(rel, step = null){
  const gen = viewerGen;
  // 開いているモーダルの中で切り替えたか。取得を待つ間に閉じられたら、応答で開き直さない（close イベントは後から届くので、viewerGen では間に合わないことがある）
  const viewer = document.getElementById('viewer'), wasOpen = viewer.open;
  let r = null; // 取得できなければ null（サーバー停止・ネットワーク断）
  const run = step ? step.run : shownRun;
  try { const res = await fetch('/api/report?p='+encodeURIComponent(rel)+(run ? '&run='+encodeURIComponent(run) : '')); r = { ok: res.ok, status: res.status, text: await res.text() }; } catch {}
  if (gen !== viewerGen) return; // 取得を待つ間に別のレポート・判定を開いていたら、古い応答で中身と開いた要素を上書きしない
  if (wasOpen && !viewer.open) return;
  // サーバーはレポート・run が無いと 404（本文 not found）、処理の失敗で 500（本文 internal error）を返す。その本文をレポートとして見せない
  const t = !r ? 'レポートを取得できません' : r.status === 404 ? 'レポートが見つかりません' : !r.ok ? 'レポートを取得できません' : r.text;
  setViewerTitle(reportTitle(rel), rel);
  if (step !== viewerStep) setViewerStep(step); // 並びの中で切り替えたときは描き直さない
  fillViewer(t, '', r && r.ok); // プレビューにするのは取得できたレポートだけ（エラー文は元のテキストのまま）
  showViewer();
  fitViewerWidth();
  if (step) markViewerStep(step.reps.indexOf(rel));
}
// #app の中でフォーカスできる要素（開く要素、上段の高さを変えるバー、タスク欄のリポジトリ・Issue・PR のリンク）の種類と、それを見分ける属性
// 経路のカードは、開始行（data-si）があればそれで見分ける。開いている間に「レポートだけ」（has-r）から「判定あり」（has-j）に変わる
// （並列の子は report フェーズの後に judge が終わる）ので、状態で変わる判定行やクラスでは同じカードを探し直せないため。開始行の無い失敗のカードだけ判定行で見分ける
const FOCUS_KINDS = [['button.rep', 'data-rel'], ['button.judge', 'data-ji'], ['button.judge', 'data-ei'], ['.node', 'data-si'], ['.node.has-j', 'data-ji'], ['#tlrz', 'id'], ['.row a', 'href'], ['.bar .step', 'data-step']];
// data-ji / data-ei / data-si は TL の添字。再描画で前に行が入る（並列の子のフェーズ行は子の直後にまとめる等）と添字がずれるので、行そのものを表す値で見分ける
function focusKey(el, attr){
  const v = el.getAttribute(attr); if (attr !== 'data-ji' && attr !== 'data-ei' && attr !== 'data-si') return v; // data-rel・id・href は値そのもので見分けられる
  const r = TL[Number(v)]; return r ? [r.kind, r.key ?? r.step, r.phase ?? '', r.ts ?? ''].join('|') : null;
}
// 2 秒ごとの再描画で #app が作り直されると元の要素は DOM から外れるので、種類・行・表示箇所・「その中の何番目か」を覚えて探し直す
// （同じ判定がタスク欄・タイムライン・経路に出るので、種類・表示箇所・番目で見分ける）。TL を描き直す前に呼ぶこと。FOCUS_KINDS の要素でなければ null
function locate(el){
  for (const [sel, attr] of FOCUS_KINDS) {
    const full = sel + '[' + attr + ']';
    if (!el.matches(full)) continue;
    const key = focusKey(el, attr), area = areaOf(el);
    return { el, full, attr, key, area, index: sameAs(full, attr, key, area).indexOf(el) };
  }
  return null;
}
// 表示箇所（タイムライン・経路・未分類のレポート・それ以外=タスク欄）。run が完了するとタスク欄に最終判定が増え、番目だけでは別の箇所の同じ判定に移ってしまうため
function areaOf(el){ const c = el.closest('#tl, #path, #reps'); return c ? c.id : ''; }
function sameAs(full, attr, key, area){ return [...document.querySelectorAll(full)].filter((x) => focusKey(x, attr) === key && areaOf(x) === area); }
// 元の表示箇所に無ければ（未分類だったレポートがログの追加でタイムラインに移った等）、ほかの表示箇所の同じ要素に戻す
function relocate(o){ return sameAs(o.full, o.attr, o.key, o.area)[o.index] ?? [...document.querySelectorAll(o.full)].find((x) => focusKey(x, o.attr) === o.key); }
// モーダルを開いた要素。閉じたらそこへフォーカスを戻す。
// openReport は fetch を待ってから開くので、待つ間に再描画が走っても困らないよう、クリック・キーの時点で記録する
// viewerGen は開く操作のたびに増やす（openReport が fetch の後に、自分より後の操作があったかを見るため）
let viewerOpener = null, viewerGen = 0;
// モーダルの中身。元のテキストは <pre id="vbody">、レポートの Markdown プレビューは <div id="vmd"> に入れ、見せるほうだけ hidden を外す。
// 判定・エラー・レポートの取得失敗は Markdown ではないので元のテキストだけ（isReport が偽）。そのときは切替ボタンも出さない
// isReportRaw はユーザーが選んだ表示。モーダルを閉じても、別のレポートを開いても保つ（プレビューが崩れるレポートを続けて元のテキストで読めるように）
let isReportRaw = false, hasPreview = false;
// isWidthFitted: 開いているレポートの表に合わせてモーダルの幅を決め終えたか。別の内容を fillViewer で入れるたびに戻す（同じレポートの間は「元のテキスト」に切り替えても幅を保つ）
let isWidthFitted = false;
// hover は title 属性に出す文字（レポートの省略していないパス）。判定・エラーでは消す
function setViewerTitle(text, hover = ''){ const t = document.getElementById('vtitle'); t.textContent = text; t.title = hover; }
function fillViewer(text, fontSize, isReport){
  const body = document.getElementById('vbody'), md = document.getElementById('vmd');
  document.querySelector('#viewer .box').style.width = ''; isWidthFitted = false; // 判定・エラー・別のレポートは既定の幅（app.css の min(1000px,100%)）から決め直す
  body.textContent = text; body.style.fontSize = fontSize; body.style.overflowWrap = '';
  let html = null;
  if (isReport) try { html = renderMarkdown(text); } catch {} // 変換に失敗しても、元のテキストでは読めるようにする
  hasPreview = html !== null; md.innerHTML = html ?? '';
  toTopIds.add('vbody'); toTopIds.add('vmd');
  showViewerMode();
}
// 中身を入れ替えた後、まだ一番上へ戻していない側（#vbody・#vmd の id）。描画されていない要素（閉じた dialog の中・hidden の側）への scrollTop = 0 は
// ブラウザで効かず、表示に戻すと前の位置が出る（Chrome で確認）ので、入れ替えた時点ではなく、その側が見えた時点で 0 にする。
// 戻した側は外す（同じレポートのまま「プレビュー」「元のテキスト」を切り替えたときは、それぞれの位置を保つため）
const toTopIds = new Set();
function scrollShownToTop(){
  if (!document.getElementById('viewer').open) return;
  for (const id of toTopIds) { const el = document.getElementById(id); if (!el.hidden) { el.scrollTop = 0; toTopIds.delete(id); } }
}
function showViewerMode(){
  const isPreview = hasPreview && !isReportRaw, sw = document.getElementById('vmode');
  document.getElementById('vbody').hidden = isPreview; document.getElementById('vmd').hidden = !isPreview;
  sw.hidden = !hasPreview; // 「プレビュー」「元のテキスト」を並べ、いま出しているほうを aria-pressed で示す（色も aria-pressed で付ける）
  for (const b of sw.querySelectorAll('button[data-mode]')) b.setAttribute('aria-pressed', String((b.dataset.mode === 'raw') === isReportRaw));
  scrollShownToTop();
}
document.getElementById('vmode').addEventListener('click', (e) => { const b = e.target.closest('button[data-mode]'); if (b) { isReportRaw = b.dataset.mode === 'raw'; showViewerMode(); fitViewerWidth(); } });
// プレビューの表がモーダルからはみ出すときは、一番はみ出す表が収まる幅まで広げる。上限は 100%（画面の幅から #viewer の余白を除いた幅）で、それでも収まらない表は横スクロールのまま。
// 閉じている dialog・hidden の要素は幅が 0 になって測れないので、開いてプレビューが見えているときに測る（元のテキストで開いたレポートは「プレビュー」に切り替えた時点）
function fitViewerWidth(){
  const md = document.getElementById('vmd');
  if (isWidthFitted || !document.getElementById('viewer').open || md.hidden) return;
  isWidthFitted = true;
  const over = Math.max(0, ...[...md.querySelectorAll('.md-table')].map((t) => t.scrollWidth - t.clientWidth));
  const box = document.querySelector('#viewer .box');
  if (over > 0) box.style.width = 'min(' + (box.offsetWidth + over) + 'px, 100%)';
}
// 並びのボタン: 同じモーダルの中で判定とレポートを切り替える。開いた要素（戻り先）は変えないので noteOpener は呼ばず、取得中のレポートが後から上書きしないよう viewerGen だけ進める
document.getElementById('vsteps').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-vi]'); if (!b || !viewerStep) return;
  viewerGen++;
  const vi = Number(b.dataset.vi);
  if (vi < 0) showJudge(viewerStep.judge); else openReport(viewerStep.reps[vi], viewerStep);
});
function noteOpener(el){ viewerOpener = locate(el); viewerGen++; }
// 一覧の要素から開いたとき。描き直された後は、一覧のフォーカスのキーで探し直す。押せなくなっていたら（目的が 2行に収まった）、同じまとまりに戻す
function noteListOpener(el){ const key = listFocusKey(el), frameKey = frameKeyOf(el); viewerOpener = { el, find: () => listElOf(key) ?? (frameKey && listElOf(frameKey)) }; viewerGen++; }
// showModal で背景を操作できなくし（Tab・クリックとも）、フォーカスを中へ移す。開いたまま別の内容に切り替えるときは呼び直さない
function showViewer(){
  const v = document.getElementById('viewer'), html = document.documentElement;
  // 開いている間はページのスクロールを止める（app.css）。幅のあるスクロールバーが出ていたときだけ、消えた分で横にずれないよう、その幅を残す
  if (!v.open && html) html.classList.toggle('has-vbar', window.innerWidth > html.clientWidth);
  if (!v.open) v.showModal();
  scrollShownToTop();
}
function closeViewer(){ const v = document.getElementById('viewer'); if (v.open) v.close(); }
// Esc（dialog 標準）・×・背景のどれで閉じてもここを通る
document.getElementById('viewer').addEventListener('close', () => {
  const o = viewerOpener; viewerOpener = null; if (!o) return;
  const el = o.el.isConnected && !o.el.hasAttribute('disabled') ? o.el : o.find ? o.find() : relocate(o);
  if (el) el.focus();
});
// 背景（モーダルの外側）クリックで閉じる。box 内で文字選択して外で離した場合は閉じない（mousedown も背景のときだけ）
const viewerEl = document.getElementById('viewer'); let viewerDown = null;
viewerEl.addEventListener('mousedown', e => { viewerDown = e.target; });
viewerEl.addEventListener('click', e => { if (e.target === viewerEl && viewerDown === viewerEl) closeViewer(); });
let lastRaw = null, lastMeta = null, MAX = null;
let selectedRun = new URLSearchParams(location.search).get('run') || '';
// いま #app に描いている run。selectRun は描き直す前に selectedRun を変え、取得に失敗すると前の画面が残るので、
// 画面のボタンから開くレポートは selectedRun ではなくこちらの run から取る（押したボタンと別の run のレポートを出さないように）
let shownRun = '';
// ?run= の run が見つからなかったとき true。最新の run に戻した後も、ユーザーが run を選び直すまで #upd に出し続ける
let isRunMissing = false;
// ?demo=1: スクリーンショット用。タスク名・リポジトリ名・ブランチ・Issue と PR の番号・リンク先を仮の値にし、エージェント出力とキューは出さない
const DEMO = new URLSearchParams(location.search).get('demo') === '1';
const DEMO_REPO_URL = 'https://github.com/example/my-repo';
// tasks.yaml のタスクが、表示中の run のものか。タスクは worktree（worktree の無いリモートのタスクは run_slug と、やり直しの元の run）で引くので、再実行した後に古い run を開くと、新しい run のタスクが返る
// （takt は再実行でタスクの run_slug を新しい run に書き換える）。run_slug の無いタスクは比べられないので、この run のものとして扱う。
// リモートの run（remote-…）の slug は割り当てと同時に書かれるので、run_slug の無いタスクはやり直し待ちで、この run のものではない
function isTaskOfThisRun(task, meta){ return Boolean(task) && (task.run_slug ? task.run_slug === meta.runSlug : !String(meta.runSlug).startsWith('remote-')); }
function demoize(st){
  if (st.active) {
    // タスクがこの run のものかは、run の名前を仮の値にする前に比べておく（「タスク」の行を出す条件。仮の値にした後は比べられない）
    const isTaskOfRun = isTaskOfThisRun(st.currentTask, st.active.meta);
    st.repo = 'my-repo'; st.active.meta.runSlug = 'sample-task';
    if (st.active.label) st.active.label = 'サンプルタスク';
    st.repoUrl = st.repoUrl ? DEMO_REPO_URL : null;
    // Issue は件数とリンクの有無を保つ。番号は 123（summary の仮の値と同じ）、2本目から 125, 126, …（PR の仮の番号 124 と重ねない）
    if (st.currentTask) Object.assign(st.currentTask, { summary: 'Issue #123: サンプルタスク', name: 'sample-task', branch: st.currentTask.branch ? 'takt/123-sample-task' : '', issue: 123, raw: '',
      issues: (st.currentTask.issues || []).map((it, i) => { const n = i ? 124 + i : 123; return { number: n, url: it.url ? DEMO_REPO_URL + '/issues/' + n : null }; }),
      pr: st.currentTask.pr ? { number: 124, url: st.currentTask.pr.url ? DEMO_REPO_URL + '/pull/124' : null } : null,
      worker_name: demoWorkerName(st.currentTask.worker_name),
      // 失敗の理由は gh pr create --title <タスク名> などの実名を含むので、理由の有無だけを保つ
      failure_error: st.currentTask.failure_error ? 'Push to main repo failed after commit creation.' : '',
      run_slug: !isTaskOfRun ? 'other-task' : st.currentTask.run_slug ? 'sample-task' : st.currentTask.run_slug });
  }
  if (st.resumedFrom) st.resumedFrom.runDir = null; // リンク先のパスに実名が入る
  if (st.manager) demoManager(st.manager); // 「マネージャー」の行の名前とタブの値。一覧（demoizeList）と同じマネージャーには同じ値にする

  (st.runs || []).forEach((r, i) => { r.label = (r.label && r.label.startsWith('UI: ') ? 'UI: ' : '') + 'サンプルタスク ' + (i + 1); });
  st.lastOutput = null; st.tasksPath = null;
  return st;
}
let SHOW_ALL = false;
// 選択（run・全件表示）を変えるたびに増やす。応答待ちの間に変わっていたら古い応答を捨てる（A → B → A と戻した場合も区別できるように）
let selGen = 0;
function selectRun(v){
  selGen++;
  viewerGen++; // 切り替え前の run で取得中のレポートが、切り替え後に遅れて届いても開かない
  if (v === '__more__') {
    // 全件に切り替えたあと、閉じてしまったプルダウンを開き直す（showPicker はクリック直後の数秒だけ許される。非対応ブラウザでは何もしない）
    SHOW_ALL = true; lastRaw = null;
    (isListPage ? loadListRuns() : tick()).then(() => { try { document.getElementById('runsel').showPicker(); } catch {} });
    return;
  }
  // 一覧のページで選んだら、その run の詳細のページへ移る（タスクの行のリンクと同じ URL）。
  // 移る前に選択を「run を選ぶ」に戻す（戻るボタンでこのページがそのまま戻ると、選んだ run が残り、同じ run を選び直しても change が起きないため）
  if (isListPage) {
    if (!listRunDirs[v]) return;
    document.getElementById('runsel').value = '';
    location.href = runHref(listRunDirs[v]) + (DEMO ? '&demo=1' : '');
    return;
  }
  if (v) isRunMissing = false;
  latestRunError = ''; showDetailUpd(); // 「直近の run」を開けなかった理由は、ほかの run を選んだら、その run の取得を待たずに消す（もう関係が無いため）
  latestRunSeq++; // 「直近の run」を押した後、応答が届く前に選んだ run を、遅れて届いた応答で上書きしない
  selectedRun = v; lastRaw = null; showRunUrl(v); tick(); }
function showRunUrl(v){ history.replaceState(null, '', (v ? '?run='+encodeURIComponent(v) : location.pathname) + (DEMO ? (v ? '&' : '?') + 'demo=1' : '')); }
const slugTitle = (slug) => slug.replace(/^\d{8}-\d{6}-/,''); // run の slug から先頭の日時を外す
// 項目を薄い縦線で区切って並べる（parts は HTML。空のものは除く）。線は CSS（.seps）で引く。間の空白は、読み上げとコピーで文字がつながらないように入れる
const sepsHtml = (parts, attrs = '') => '<span class="seps' + attrs + '">' + parts.filter(Boolean).map((p) => '<span class="sp">' + p + '</span>').join(' ') + '</span>';
// 再開した run の前の run（サーバーの resumedFromOf）を表す文言。前の run は、失敗・中断とは限らない（完了した run の後に積み直したタスクもある）ので、状態に合わせる
const RESUMED_FROM = { failed: '失敗', interrupted: '中断', aborted: '中止', completed: '完了' };
const resumedText = (r) => (RESUMED_FROM[r.status] ? RESUMED_FROM[r.status] + 'から' : '') + '再開';
function resumedLongText(r){
  if (!r.status && !r.startTime) return '再開した run（前の run の記録は見つかりません）';
  return (RESUMED_FROM[r.status] ? RESUMED_FROM[r.status] + 'した' : '前の') + ' run' + (startAt(r.startTime) ? '（' + startAt(r.startTime) + ' 開始）' : '') + 'から再開';
}
function statusLabel(s){ return s==='interrupted' ? '中断' : s; }
// プルダウンの選択肢の文字。タイトルは RUN_TITLE_MAX 字で切る（長いタイトルでプルダウンが広がり、ヘッダーが折り返すため）。
// step は出さない（meta.currentStep は最上位の step で、maintenance なら develop のままタスク欄と食い違い、終わった run では最後の step が残るため）
const RUN_TITLE_MAX = 30;
function runLabel(r){
  // 中断の \uFE0E は、絵文字ではなく文字の ⏸ で出す指定。一覧の中断の印（ICON_PAUSE）と同じ形にする
  const mark = r.status==='running' ? '🟢 ' : (r.status==='completed' ? '✅ ' : (r.status==='interrupted' ? '⏸\uFE0E 中断 ' : '🔴 ' + r.status + ' '));
  const title = [...(r.label || slugTitle(r.slug))], at = startAt(r.startTime);
  return mark + (title.length > RUN_TITLE_MAX ? title.slice(0, RUN_TITLE_MAX).join('') + '…' : title.join('')) + (at ? '  (' + at + ')' : '');
}
// run のプルダウンの選択肢。cur は選んでいる run の runDir。
// 一覧は新しい 20件。残りがあるときは末尾に「もっと見る」を置き、選ぶと全件に切り替える
function runOptions(st, cur){
  const more = (!SHOW_ALL && st.runsTotal > (st.runs||[]).length) ? '<option value="__more__">… もっと見る（残り '+(st.runsTotal - st.runs.length)+'件）</option>' : '';
  return (st.runs||[]).map(r => '<option value="'+escA(r.runDir)+'"'+(r.runDir===cur?' selected':'')+'>'+esc(runLabel(r))+'</option>').join('') + more;
}
// 状態を取得できなかったことを #upd に出す。#app は消さず、最後に表示できていた画面を残す。
// lastRaw を捨てるのは、復旧後の応答が失敗前と同じでも描き直して、このエラー表示を消すため
function showStateError(){ lastRaw = null; showDetailUpd('<span class="err">サーバーから取得できません</span>'); }
// 詳細のページの #upd。「直近の run」を開けなかった理由は、ほかの表示（rest）の前に出す。
// rest を覚えておき、「直近の run」が失敗したときに次の取得を待たずに描き直す（応答の遅い取得を待つと、そのあいだ理由が出ないため）
let detailUpdRest = '';
function showDetailUpd(rest = detailUpdRest){ detailUpdRest = rest; document.getElementById('upd').innerHTML = latestRunErrorHtml() + rest; }
// 取得が 2 秒を超えると次の tick と重なる。後から始めた取得の結果（成功・失敗とも）を反映した後に届いた、先に始めた取得の結果は捨てる（同じ世代なので selGen では見分けられない）
let tickSeq = 0, shownSeq = 0;
const SEG_NAME_MAX = 12; // 「タスク」欄の step の名前を、省略せずに出す長さ（半角の文字数）
const halfWidths = (s) => [...s].reduce((n, c) => n + (c > '\u00ff' ? 2 : 1), 0); // 全角は半角 2文字ぶんの幅をとる
async function tick(){
  const reqRun = selectedRun, gen = selGen, seq = ++tickSeq;
  let raw;
  try {
    const res = await fetch('/api/state?' + (reqRun ? 'run='+encodeURIComponent(reqRun) : '') + (SHOW_ALL ? '&all=1' : ''));
    if (!res.ok) throw new Error('HTTP ' + res.status); // 500 の本文は internal error で JSON ではない
    raw = await res.text();
  } catch { if (gen === selGen && seq > shownSeq) { shownSeq = seq; showStateError(); } return; } // 古い世代の失敗・後から始めた取得の結果より前の失敗は、その後の表示を上書きしないよう捨てる
  if (gen !== selGen) return; // 応答待ちの間に選択を変えられたら古い応答は捨てる（後から届いて選んだ run の表示や選択を上書きしないように）
  if (reqRun !== selectedRun) return; // 選択が空のまま始めた取得が、自動選択の後に届いたら捨てる（表示と選択中の run が食い違わないように。次の tick で選択中の run を取り直す）
  if (seq < shownSeq) return; // 後から始めた取得の結果（失敗のエラー表示を含む）を、先に始めた取得の古い応答で上書きしない
  shownSeq = seq;
  if (raw === lastRaw) {
    const el = document.getElementById('elapsed');
    if (el && lastMeta && lastMeta.status === 'running') el.textContent = fmt(Date.now() - startMs(lastMeta.startTime));
    return;
  }
  lastRaw = raw;
  let parsed; try { parsed = JSON.parse(raw); } catch { showStateError(); return; }
  const st = DEMO ? demoize(parsed) : parsed;
  // ?run= の run が見つからない: 選択と URL の ?run= を外して最新の run を取り直す
  if (st.runNotFound) { isRunMissing = true; selectRun(''); return; }
  const a = st.active;
  lastMeta = a ? a.meta : null;
  const sel = document.getElementById('runsel');
  const cur = a ? a.runDir : '';
  sel.innerHTML = runOptions(st, cur);
  // 「直近の run」はヘッダーを一覧と同じ並びにするために詳細にも出す。<run_dir> で起動したときは run が 1つだけなので出さない
  if (!isFixedRun) document.getElementById('latest').hidden = !(st.runs || []).length;
  if (!selectedRun && cur) {
    selectedRun = cur; // 自動選択を固定（他の run が更新されても切り替わらない）
    if (isRunMissing) showRunUrl(cur); // / はタスクの一覧なので、代わりに出した run を URL にも書く（URL と表示を食い違わせない）
  }
  // 再描画前にスクロール位置を保存（末尾に張り付いていたら再描画後も末尾へ）
  const keep = {};
  for (const el of document.querySelectorAll('.scroll')) keep[el.id] = { top: el.scrollTop, left: el.scrollLeft, atBottom: el.scrollHeight - el.clientHeight - el.scrollTop < 4, atRight: el.scrollWidth - el.clientWidth - el.scrollLeft < 4 };
  const winY = window.scrollY;
  // Tab で #app の中の要素に移っていたら、作り直した後も同じ位置の要素へフォーカスを戻す（戻さないと body に落ち、Tab を最初からやり直すことになる）
  // 同じ run の描き直しでは、測れない（カーソルの下・フォーカス中の）区切りに、描き直す前に測った結果を引き継ぐ
  const cutBefore = shownRun === cur ? new Set([...document.querySelectorAll('.bar .step[tabindex]')].map((el) => el.dataset.step)) : null;
  const fa = document.activeElement; const focusInApp = fa && document.getElementById('app').contains(fa) ? locate(fa) : null;
  const notFoundMsg = isRunMissing ? '<span class="err">指定した run が見つかりません</span> ' : '';
  // run が無いときも #upd を書き直す（isRunMissing でなくても。取得失敗のエラー表示を残さないため）
  if (!a) { showDetailUpd(notFoundMsg); document.getElementById('app').innerHTML = '<section class="wide">takt の run が見つかりません</section>'; shownRun = ''; return; }
  const m = a.meta;
  MAX = a.maxSteps ?? null;
  showDetailUpd(notFoundMsg + esc('最終更新 ' + jst(m.updatedAt)));
  const end = m.status==='running' ? Date.now() : new Date(m.updatedAt).getTime();
  // 「タスク」の欄は高さが決まっていて、下の行は隠れることがある（トラックパッドではスクロールバーも出ない）ので、時間は開始日時と1行にまとめて、step のバーより上（「ワークフロー」の下）に出す
  const isRunning = m.status === 'running', startedAt = startAt(m.startTime);
  const timeRow = startedAt ? '<div class="row"><span class="k">' + (isRunning ? '経過時間' : '所要時間') + '</span><span class="taskv"><span id="elapsed">' + (isRunning ? fmt : fmtTotal)(end - startMs(m.startTime)) + '</span><span class="startv">（' + startedAt + ' 開始）</span></span></div>' : '';
  const stack = (m.resume_point?.stack ?? []).map((s,i,arr) => (i===arr.length-1 ? '<b>'+esc(s.workflow)+' › '+esc(s.step)+'</b>' : esc(s.workflow)+' › '+esc(s.step))).join(' &nbsp;→&nbsp; ');
  const tl = st.timeline;
  TL = tl;
  const retried = retriedKeys(tl);
  // 一番新しい行に印を付ける（木にすると最新の行が表の途中に出るため）
  LATEST = tl.reduce((best, r, i) => (best < 0 || r.ts > tl[best].ts) ? i : best, -1);
  // completed の run は、最後の判定（maintenance なら final-gate の APPROVE など）をバッジの横に出す。判定が無ければ出さない
  const judgedAt = (r) => r.judge.ts || r.ts;
  const finalIdx = m.status==='completed' ? tl.reduce((best, r, i) => (r.judge && r.judge.label && (best < 0 || judgedAt(r) >= judgedAt(tl[best]))) ? i : best, -1) : -1;
  // step ごとの区切り（サーバーが yaml とログから作る。作れないときは空で、バーを出さず文字だけにする）。
  // 名前を黄にするのは進行中の run のいまの step だけ（前の step に戻ったときに黄になるほかの区切りの名前は灰。終わった run では黄にしない）
  const segs = a.segments ?? [];
  // 「step」の行。stepCount はこの run で何個目の step の実行か（step をまたいで通しで増える）なので「Nstep経過」と書く。
  // meta の currentIteration は、積み直した run では前の run の続きの番号なので使わない（サーバーの stepCountOf）
  // 完了した run は、最後の step の名前を出さず「Nstepで完了」にする（最後の step を「いま」のように見せないため。数が分からなければ「完了」だけ）。失敗・中断は、止まった step が分かるよう名前を残す
  const n = a.stepCount;
  const stepVal = m.status === 'completed' ? (n != null ? esc(n) + 'stepで' : '') + '完了' : sepsHtml([a.stepName ? esc(a.stepName) : '', n != null ? esc(n) + 'step経過' : '']);
  // SEG_NAME_MAX より長い名前は「…」になるので、Tab でフォーカスして全部の名前を出せるようにする（短い名前まで Tab の止まる所を増やさない）。
  // 狭い幅で短い名前まで「…」になったときは、描画の後に markCutSteps が測って足す
  // 1列の幅は、一番長い名前が入る幅（長い名前が 1つあるだけで列が減りすぎないよう、SEG_NAME_MAX 文字まで）。ここでは文字数で見積もり、描画の後に fitStepColumns が実際の幅に詰める
  const segCh = Math.min(SEG_NAME_MAX, Math.max(0, ...segs.map((s) => halfWidths(s.name))));
  const stepBar = segs.length ? '<div class="bar" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,' + segCh + 'ch),1fr))">' + segs.map((s, i) => '<div class="step"' + (halfWidths(s.name) > SEG_NAME_MAX ? ' tabindex="0"' : '') + ' data-step="' + escA(s.key ?? i) + '" data-name="' + escA(s.name) + '"><div class="seg seg-' + escA(s.state) + '"></div><div class="seg-name' + (m.status === 'running' && i + 1 === a.stepIndex ? ' now' : '') + '">' + esc(s.name) + '</div></div>').join('') + '</div>' : '';
  // 「タスク」の欄は高さが決まっているので、タスクの所属と参照先（マネージャー・リポジトリ・Issue・PR・ブランチ）は 1行ずつにせず、丸い枠に入れてタイトルの下に並べる。何の値かは title で補う
  const task = st.currentTask, chip = (title, html) => '<span class="chip" title="' + title + '">' + html + '</span>';
  const chips = '<div class="row chips">' + [
    st.manager && !isFixedRun ? '<a class="chip" title="マネージャー" href="'+escA(listUrl(mgrTab(st.manager), 'all'))+'">'+ICON_MGR+'<span>'+esc(st.manager.name)+'</span></a>' : '',
    chip('リポジトリ', ICON_REPO + '<span>' + extLink(st.repoUrl, st.repo) + '</span>'),
    task && task.issues && task.issues.length ? chip('Issue', '<span>Issue ' + task.issues.map((i) => extLink(i.url, '#'+i.number)).join(' ') + '</span>') : '',
    task && task.pr ? chip('PR', '<span>PR ' + extLink(task.pr.url, task.pr.number ? '#'+task.pr.number : task.pr.url) + '</span>') : '',
    task && task.branch ? chip('ブランチ', ICON_BRANCH + '<span>' + esc(task.branch) + '</span>') : '',
  ].filter(Boolean).join(' ') + '</div>';
  const from = st.resumedFrom, fromText = from ? '↩ ' + esc(resumedLongText(from)) : '';
  const resumedRow = from ? '<div class="row from">' + (from.runDir ? '<a href="' + escA(runHref(from.runDir)) + '">' + fromText + '</a>' : '<span class="k">' + fromText + '</span>') + '</div>' : '';
  document.getElementById('app').innerHTML = `
    <section id="tasksec" class="c2 toprow scroll" style="height:${TL_H}px">
      <h2>タスク</h2>
      <div class="big">${esc(st.currentTask ? (st.currentTask.summary || st.currentTask.name) : (a.label || slugTitle(m.runSlug)))}</div>
      ${resumedRow}
      ${chips}
      <div class="row"><span class="k">run</span><span><span class="badge b-${escA(m.status)}">${esc(statusLabel(m.status))}</span>${finalIdx >= 0 ? ' '+judgeLink(tl[finalIdx], finalIdx) : ''}</span></div>
      ${isTaskOfThisRun(st.currentTask, m) && st.currentTask.status && st.currentTask.status !== m.status ? '<div class="row"><span class="k">タスク</span><span class="taskv"><span class="badge b-'+escA(st.currentTask.status)+'">'+esc(statusLabel(st.currentTask.status))+'</span>'+(st.currentTask.failure_error ? '<span class="err">'+esc(st.currentTask.failure_error)+'</span>' : '')+'</span></div>' : ''}
      ${st.currentTask && st.currentTask.worker_name ? '<div class="row"><span class="k">ワーカー</span><span class="taskv">'+(isRemoteWorker(st.currentTask.worker_name) ? esc(st.currentTask.worker_name) : 'ローカル')+'</span></div>' : ''}
      <div class="row"><span class="k">ワークフロー</span><span>${esc(m.workflow)}</span></div>
      ${timeRow}
      <div class="row${segs.length ? ' has-bar' : ''}"><span class="k">step</span><span>${stepVal}</span></div>
      ${stepBar}
      ${(m.resume_point?.stack ?? []).length > 1 ? '<div class="stack">'+stack+'</div>' : ''}
      ${a.reports.length ? '<h2 style="margin-top:14px">未分類のレポート</h2><div id="reps" class="scroll" style="overflow:auto;max-height:160px">'+a.reports.slice().reverse().map(r => '<div class="row"><button type="button" class="rep" data-rel="'+escA(r.rel)+'">'+esc(r.rel)+'</button><span class="k">'+r.size+' B</span></div>').join('')+'</div>' : ''}
    </section>
    <section class="c4 toprow" style="height:${TL_H}px">
      <h2>タイムライン</h2>
      <div id="tl" class="scroll" style="overflow:auto;height:${TL_H - 62}px"><table>${tl.map((r, i) => rowHtml(r, i, retried, tl)).join('')}</table></div>
    </section>

    <section class="wide pathsec">
      <div class="rz" id="tlrz" tabindex="0" role="separator" aria-orientation="horizontal" aria-label="上段（タスク・タイムライン）の高さ" aria-valuemin="${TL_H_MIN}" aria-valuemax="${TL_H_MAX}" aria-valuenow="${TL_H}" aria-valuetext="${TL_H}px" title="ドラッグか ↓ / ↑ キーで上段（タスク・タイムライン）の高さを変更。ダブルクリックか Enter で既定に戻す"></div>
      <h2>実行経路</h2>
      <div id="path" class="scroll path">${pathHtml(pathModel(tl, m, retried))}</div>
    </section>

    ${DEMO ? '' : `<section class="c3">
      <h2>最新のエージェント出力${st.lastOutput ? ' — '+esc(st.lastOutput.step)+' ('+jst(st.lastOutput.ts)+')' : ''}</h2>
      <pre id="out" class="scroll">${esc(st.lastOutput ? st.lastOutput.content.split('\n').slice(-60).join('\n') : '(まだありません)')}</pre>
    </section>
    <section class="c3">
      <h2>タスクキュー${st.tasksPath ? ' — '+esc(st.tasksPath) : ''}</h2>
      <pre id="tasks" class="scroll" style="max-height:none">${esc(st.currentTask ? st.currentTask.raw : '(この run に対応するキューはありません)')}</pre>
    </section>`}`;
  shownRun = cur;
  fitStepColumns();
  markCutSteps(cutBefore);
  restoreScroll(keep, winY);
  drawEdges();
  if (focusInApp) { const el = relocate(focusInApp); if (el) el.focus({ preventScroll: true }); } // スクロール位置は restoreScroll で戻したので動かさない
}
function restoreScroll(keep, winY){
  for (const el of document.querySelectorAll('.scroll')) {
    const k = keep[el.id];
    // 初回描画: タイムラインは末尾、経路は右端（最新のステップが見える位置）。以後は末尾/右端に張り付いていたら追従、そうでなければ位置を保つ
    if (!k) { if (el.id === 'tl') el.scrollTop = el.scrollHeight; if (el.id === 'path') el.scrollLeft = el.scrollWidth; continue; }
    el.scrollTop = (k.atBottom && el.id === 'tl') ? el.scrollHeight : k.top;
    if (el.id === 'path') el.scrollLeft = k.atRight ? el.scrollWidth : k.left;
  }
  window.scrollTo(0, winY);
}

// ---------- タスクの一覧 ----------
// / のページ。?run= があるときと <run_dir> 固定で起動したとき（data-fixed-run はサーバーが付ける）は run の詳細を開く。開いている間は変わらないので 1回だけ決める
const isFixedRun = document.getElementById('app').hasAttribute('data-fixed-run');
const isListPage = !selectedRun && !isFixedRun;
// 2秒ごとの再描画で #app は作り直されるので、選んだタブ・絞り込み・開いた状態はここに持つ。ゴールの並びは入れ替わるので、位置ではなくキー（goalKey）で覚える
// listTab は選んでいるタブ（'all' は全体、'loose' はバラ、マネージャーは mgrTab の値）。絞り込みはマネージャーとバラのタブで共通で、タブを切り替えても変えない
let listData = null, listTab = 'all', listFilter = 'all', isLooseOpen = false;
const openGoals = new Set(), openMgrs = new Set();
// 描いたゴール・タブのキー。属性には添字だけを書く（キーはリポジトリの絶対パスを含み、?demo=1 のスクリーンショットの画面に残るため）
let listKeys = { goal: [], tab: [] };
const goalKey = (g) => g.repoDir + '\n' + g.goalId;
// マネージャーのタブの値（URL の ?tab= にも書く）。種類を前に付けるので、loose という名前のリポジトリのマネージャーも、バラ（'loose'）と重ならない。
// ?demo=1 では、リポジトリごとのマネージャーの key（リポジトリの絶対パス）を demoizeList が仮のキーに置き換えてから使う
const mgrTab = (m) => m.kind + ':' + m.key;
const mgrOf = (d, tab) => d.managers.find((m) => mgrTab(m) === tab);
const FILTERS = [['all', 'すべて'], ['pending', '待機中'], ['running', '実行中'], ['failed', '失敗'], ['interrupted', '中断'], ['completed', '完了']];
const TASK_STATUS = { pending: '待機中', running: '実行中', completed: '完了', failed: '失敗', interrupted: '中断' };
// 「全体」の表の件数の順（実行中 → 失敗 → 中断 → 待機中 → 完了）。行の並び順は sortTasks
const GROUP_ORDER = ['running', 'failed', 'interrupted', 'pending', 'completed'];
const GOAL_STATUS = { created: '進行中', awaiting_merge: 'マージ待ち', completed: '完了' };
const GOAL_EXEC = { paused: '一時停止', aborted: '中止' };
// takt 0.79.0 の isGoalFinished（dist/infra/goals/activity.js）に合わせる。中止したゴールは status（awaiting_merge など）が残るが、終わったゴールとして扱う
const isGoalAborted = (g) => g.executionStatus === 'aborted';
const isGoalFinished = (g) => g.status === 'completed' || isGoalAborted(g);
// たたまずに出す数。ゴールの中の完了したタスク・バラの終わったタスク（このうち失敗だけを出す）・絞り込んだときのタスク
const GOAL_DONE_MAX = 3, LOOSE_DONE_MAX = 20, FILTER_MAX = 20;
const iconSvg = (body) => '<svg class="ic" viewBox="0 0 16 16" aria-hidden="true">' + body + '</svg>';
const ICON_ALL = iconSvg('<rect x="2" y="2" width="5" height="7" rx="1"/><rect x="9" y="2" width="5" height="4" rx="1"/><rect x="2" y="11" width="5" height="3" rx="1"/><rect x="9" y="8" width="5" height="6" rx="1"/>');
const ICON_REPO = iconSvg('<path d="M1.5 12.5v-9a1 1 0 0 1 1-1h3.6l1.6 2h5.8a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/>');
const ICON_BRANCH = iconSvg('<circle cx="4.5" cy="3.2" r="1.7"/><circle cx="4.5" cy="12.8" r="1.7"/><circle cx="11.5" cy="5" r="1.7"/><path d="M4.5 4.9v6.2M11.5 6.7c0 2.6-7 1.6-7 4.4"/>');
const ICON_MGR = iconSvg('<rect x="6" y="1.5" width="4" height="4" rx="1"/><rect x="1.5" y="10.5" width="4" height="4" rx="1"/><rect x="10.5" y="10.5" width="4" height="4" rx="1"/><path d="M8 5.5V8M3.5 10.5V8h9v2.5"/>');
// 点は、長さの無い線を丸い端で描く（.ic は塗らずに線で描くため）
const ICON_LOOSE = iconSvg('<path stroke-width="2.4" d="M3 3h.01M8 3h.01M13 3h.01M3 8h.01M8 8h.01M13 8h.01M3 13h.01M8 13h.01M13 13h.01"/>');
// 「完了したゴール」の開閉の矢印。右向きで描き、CSS で、閉じているときは上（開く向き）、開いているときは下に回す
const ICON_CHEVRON = iconSvg('<path d="M6 3.5L10.5 8L6 12.5"/>');
const ICON_FAILURE = iconSvg('<path stroke-linejoin="round" d="M8 2 14.5 13.5h-13L8 2ZM8 6v3m0 2v.1"/>');
// 回る矢印は、押すとやり直せるボタンに見えるので使わない（やり直しは takt で行う）
const ICON_WAIT = iconSvg('<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.3 1.6"/>');
const ICON_PAUSE = iconSvg('<path stroke-width="2.2" d="M5.2 3.6v8.8M10.8 3.6v8.8"/>');
// 種類 → [文言, 次にすること, 印]
const TASK_FAILURE = {
  exceeded: ['step 数の上限', '続けるかを決める', ICON_FAILURE],
  pr_failed: ['PR の作成に失敗', 'push と PR を確かめる', ICON_FAILURE],
  rate_limit: ['使用量の上限', '待ってからやり直す', ICON_WAIT],
  credit_balance: ['API の残高不足', '入金するか、サブスクに切り替える', ICON_FAILURE],
  step_transition: ['ワークフローの判断で中止', 'レポートを見る', ICON_FAILURE],
  rule_no_match: ['判定できなかった', '判定のログを見る', ICON_FAILURE],
  timeout: ['時間切れ', 'やり直す', ICON_WAIT],
  configuration: ['設定のエラー', '設定を直す', ICON_FAILURE],
  aborted: ['外から止めた', '必要ならやり直す', ICON_PAUSE],
  interrupted: ['途中で止まった', 'やり直す', ICON_PAUSE],
};
const isStopped = (x) => x.group === 'failed' || x.group === 'interrupted';
const isDone = (x) => isStopped(x) || x.group === 'completed';
const countOf = (tasks, group) => tasks.filter((x) => x.group === group).length;
const minutes = (ms) => ms >= 0 ? Math.floor(ms / 60000) + '分' : '';

// 文字列だけから決まる 53ビットのハッシュ（16進数）。?demo=1 で、リポジトリの絶対パスの代わりに URL へ書く仮のキーに使う
function hashHex(text){
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}
// ?demo=1 のリポジトリ名とマネージャー。一覧（demoizeList）と run の詳細の「マネージャー」の行（demoize）で同じ値にする。
// 詳細のページは /api/tasks を取らず、一覧の並びが分からないので、並びの番号ではなく実名（リポジトリ名・ワークスペースの id）から決める
const demoRepoName = (name) => 'my-repo-' + hashHex(name).slice(0, 4);
function demoManager(m){
  if (m.kind === 'repo') { m.key = hashHex(m.key); m.name = demoRepoName(m.name); }
  else m.name = 'サンプルのワークスペース ' + hashHex(m.key).slice(0, 4);
  return m;
}
// タスクを実行したワーカー（tasks.yaml の worker_name）が、登録したリモートワーカーか。builtin は手元のマシンの組み込みワーカーで、takt が登録を認めない名前（takt 0.83.0 の dist/infra/worker-pool/workerRegistry.js）
const isRemoteWorker = (name) => Boolean(name) && name !== 'builtin';
// ?demo=1 のワーカーの名前。リポジトリ名と同じく、一覧と run の詳細で同じ値になるよう実名から決める
const demoWorkerName = (name) => isRemoteWorker(name) ? 'worker-' + hashHex(name).slice(0, 4) : name;
// ?demo=1: demoize と同じ目的。/api/tasks の応答のうち、画面に出る名前・番号・リンク先を仮の値にする。runDir はパスに実名が入るので、行を run へのリンクにしない。
// リポジトリごとのマネージャーの key は、タブの値として URL の ?tab= に書かれるので、絶対パスのハッシュにする（ワークスペースの key は takt が振る UUID で、名前もパスも含まないのでそのまま）。
// 見た順の番号にしないのは、URL で開き直したときに同じリポジトリを指すため（サーバーはマネージャーを状態で並べ替え、ワークスペースに入ったリポジトリのマネージャーは無くなるので、番号は別のマネージャーを指しうる）
function demoizeList(d){
  let taskNo = 0, goalNo = 0;
  const demoTask = (x) => Object.assign(x, { repo: demoRepoName(x.repo), label: 'サンプルタスク ' + (++taskNo), slug: 'sample-task', runDir: null, workerName: demoWorkerName(x.workerName), resumedFrom: x.resumedFrom && { ...x.resumedFrom, runDir: null } });
  d.managers.forEach((m) => {
    demoManager(m);
    for (const g of m.goals) {
      const n = ++goalNo;
      Object.assign(g, { repo: demoRepoName(g.repo), objective: 'サンプルの目的 ' + n, pullRequest: g.pullRequest ? { number: 123 + n, url: g.pullRequest.url ? DEMO_REPO_URL + '/pull/' + (123 + n) : null } : null });
      g.tasks.forEach(demoTask);
    }
  });
  d.loose.forEach(demoTask);
  return d;
}

// 新しさを比べる時刻。待機中は追加、実行中は開始、終わったものは終わった時刻（同じなら開始）。サーバーの並び（bin/takt-dashboard の byTileOrder）と同じ項目。
// 終わった時刻の無いもの（run が見つからない中断など）は開始で代える（0 のままだと、最近のものでも一番下に並ぶため）
const taskTimes = (x) => x.group === 'pending' ? [startMs(x.createdAt) || 0, 0] : x.group === 'running' ? [startMs(x.startTime) || 0, 0] : [startMs(x.endTime) || startMs(x.startTime) || 0, startMs(x.startTime) || 0];
const byNewest = (a, b) => { const [a1, a2] = taskTimes(a), [b1, b2] = taskTimes(b); return b1 - a1 || b2 - a2; };
// 実行中 → 待機中 → 終わったもの（失敗・中断と完了）の順。同じ中では新しい順。
// 失敗を完了より上に集めないのは、たたみを開いたときに、古い失敗が新しい完了より上に並ばないように。実行中と待機中は、終わったタスクに埋もれないよう上に残す
const sortRank = (x) => x.group === 'running' ? 0 : x.group === 'pending' ? 1 : 2;
function sortTasks(tasks){ return [...tasks].sort((a, b) => sortRank(a) - sortRank(b) || byNewest(a, b)); }
// たたんだ後に出す行（rows）と、たたんだ数（hidden）。isShown は、たたんだ状態でも出す行か。isClosable は、開いていて、閉じるとたたまれる行があるか。
// やり直したタスクの前の run（isOldRun）は必ずたたむ
function foldRows(sorted, isShown, isOpen){
  const rows = sorted.filter((x) => !x.isOldRun && isShown(x)), hidden = sorted.length - rows.length;
  return isOpen ? { rows: sorted, hidden: 0, isClosable: hidden > 0 } : { rows, hidden, isClosable: false };
}
// tasks のうち isCounted のものを新しい順に数えて、limit 件に入るもの
const newestOf = (tasks, isCounted, limit) => new Set(tasks.filter((x) => !x.isOldRun && isCounted(x)).sort(byNewest).slice(0, limit));
// 絞り込んだときは、該当するタスクの新しい FILTER_MAX 件を出す（ゴールごと・バラごとに数える）
function filteredRows(tasks, filter, isOpen){
  const newest = newestOf(tasks, (x) => x.group === filter, FILTER_MAX);
  return foldRows(sortTasks(tasks.filter((x) => x.group === filter)), (x) => newest.has(x), isOpen);
}
// ゴールの中の行。絞り込みが「すべて」のときは、完了を新しい GOAL_DONE_MAX 件だけ出し、実行中・失敗・中断・待機中はたたまない
function goalRows(tasks, filter, isOpen){
  if (filter !== 'all') return filteredRows(tasks, filter, isOpen);
  const newest = newestOf(tasks, (x) => x.group === 'completed', GOAL_DONE_MAX);
  return foldRows(sortTasks(tasks), (x) => x.group !== 'completed' || newest.has(x), isOpen);
}
// バラの行。絞り込みが「すべて」のときは、完了をすべてたたみ、失敗と中断は、終わったタスク（失敗・中断と完了）の新しい LOOSE_DONE_MAX 件に入るものだけ出す（対応の済んだ古い失敗を出し続けないため）
function looseRows(tasks, filter, isOpen){
  if (filter !== 'all') return filteredRows(tasks, filter, isOpen);
  const newest = newestOf(tasks, isDone, LOOSE_DONE_MAX);
  return foldRows(sortTasks(tasks), (x) => !isDone(x) || (isStopped(x) && newest.has(x)), isOpen);
}
// マネージャーのゴールを、出すもの（open）と、「完了したゴール N件」などにたたむもの（done）に分ける。絞り込み中は、該当するタスクが無いゴールを出さない
function mgrGoals(m, filter){
  const pick = (g) => filter === 'all' ? g.tasks : g.tasks.filter((x) => x.group === filter);
  const goals = m.goals.filter((g) => filter === 'all' || pick(g).length);
  // 終わったゴールでも、実行中のタスクが見えていればたたまない（動いているものを隠さない。絞り込みで隠れているときはたたむ）
  // 中止したゴールにも実行中のタスクは残りうる（takt 0.79.0 の中止（dist/features/mcp/goalExecutionOperations.js → invalidatePendingGoalTasks）は待機中のタスクを failed にするが、実行中のタスクは止めない）
  // やり直したタスクの前の run（isOldRun）は必ずたたむので数えない（running のまま残っていても、見える行が無いのに開いたままにしないため）
  const isFolded = (g) => isGoalFinished(g) && !pick(g).some((x) => x.group === 'running' && !x.isOldRun);
  return { open: goals.filter((g) => !isFolded(g)), done: goals.filter(isFolded) };
}
// タブ（全体を除く）ごとの名前と件数。タブの数と「全体」の表の両方に使う。
// failed と interrupted は、絞り込みが「すべて」で、どのたたみも閉じているときに見えるものだけ（たたんだ古い失敗で赤い数を出し続けないため。たたみを開いても、絞り込んでも変えない）。
// ほかは、たたんだ分も数える。やり直したタスクの前の run は、ゴールの「完了した数 / タスクの数」と同じく、タスクの数に入れない
function tabSummaries(d){
  const summary = (tab, name, tasks, visible) => {
    const current = tasks.filter((x) => !x.isOldRun);
    const failedRows = visible.filter((x) => x.group === 'failed'), interruptedRows = visible.filter((x) => x.group === 'interrupted');
    return { tab, name, running: countOf(current, 'running'), failed: failedRows.length, failedRows, interrupted: interruptedRows.length, interruptedRows, pending: countOf(current, 'pending'), completed: countOf(current, 'completed') };
  };
  const out = d.managers.map((m) => summary(mgrTab(m), m.name, m.goals.flatMap((g) => g.tasks), mgrGoals(m, 'all').open.flatMap((g) => goalRows(g.tasks, 'all', false).rows)));
  if (d.loose.length) out.push(summary('loose', 'バラ', d.loose, looseRows(d.loose, 'all', false).rows));
  return out;
}
// タブの中の絞り込みの件数。そのタブの行の数（たたんだ分も含む）。やり直したタスクの前の run は、タブと「全体」の表（tabSummaries）と同じく数えない（行は、たたんだ中から開けるまま）
function filterCounts(d, tab){
  const tasks = (tab === 'loose' ? d.loose : mgrOf(d, tab).goals.flatMap((g) => g.tasks)).filter((x) => !x.isOldRun);
  return Object.fromEntries(FILTERS.map(([key]) => [key, key === 'all' ? tasks.length : countOf(tasks, key)]));
}
// いまの応答にあるタブなら tab、無ければ（マネージャーが無い・バラが 0件）全体
function resolveTab(d, tab){ return (tab === 'loose' ? d.loose.length > 0 : Boolean(mgrOf(d, tab))) ? tab : 'all'; }
// 終わったゴールをたたむ行の文言。中止したゴールは、status が completed でも「中止」に数える（小見出しの印と同じ）
function doneGoalsLabel(goals){
  const hasAborted = goals.some(isGoalAborted), hasCompleted = goals.some((g) => !isGoalAborted(g));
  return (hasAborted && hasCompleted ? '完了・中止した' : hasAborted ? '中止した' : '完了した') + 'ゴール ' + goals.length + '件';
}
// 一覧の URL。選んだタブと絞り込みを書く（読み込み直しても、run の詳細から戻っても、同じタブを開くため）。全体は絞り込みが無いので、タブも絞り込みも書かない
function listUrl(tab, filter){
  const params = new URLSearchParams();
  if (tab !== 'all') { params.set('tab', tab); if (filter !== 'all') params.set('filter', filter); }
  if (DEMO) params.set('demo', '1');
  const query = params.toString();
  return '/' + (query ? '?' + query : '');
}
function showListUrl(){ history.replaceState(null, '', listUrl(listTab, listFilter)); }

const runHref = (runDir) => '/?run=' + encodeURIComponent(runDir);
const elapsedText = (x) => minutes(Date.now() - startMs(x.startTime)) + '経過';
// 行の補足。hasRepo は、先頭にリポジトリ名を付けるか（全体とバラ。マネージャーのタブでは、タブかゴールの小見出しで分かるので付けない）
function taskSub(x, hasRepo){
  const parts = hasRepo ? [esc(x.repo)] : [];
  if (isRemoteWorker(x.workerName)) parts.push('ワーカー ' + esc(x.workerName));
  if (x.group === 'pending') parts.push(startAt(x.createdAt) ? startAt(x.createdAt) + ' に追加' : '');
  else if (x.group === 'running') parts.push(esc(x.step), startAt(x.startTime) ? '<span class="lelapsed" data-start="' + escA(x.startTime) + '">' + elapsedText(x) + '</span>' : '');
  else parts.push(startAt(x.startTime), minutes(startMs(x.updatedAt) - startMs(x.startTime)));
  if (x.resumedFrom) parts.push(x.runDir && x.resumedFrom.runDir ? '<a class="from" href="' + escA(runHref(x.resumedFrom.runDir)) + '">' + resumedText(x.resumedFrom) + '</a>' : resumedText(x.resumedFrom));
  return sepsHtml(parts, ' ts');
}
function failureReasonHtml(x){
  if (!Object.hasOwn(TASK_FAILURE, x.failureKind)) return '';
  const [kind, action, icon] = TASK_FAILURE[x.failureKind];
  const step = x.failureStep ? '（' + esc(x.failureStep) + '）' : '';
  return '<span class="failure-reason' + (x.group === 'interrupted' ? ' interrupted' : '') + '"><span class="failure-kind">' + icon + '<span>' + kind + step + '</span></span>'
    + '<span class="failure-action">→ ' + action + '</span></span>';
}
// タスクの 1行。タイトルは切らずに全文を出す。run がまだ無いタスクはリンクにしない。
// 前の run へのリンクがある行は、<a> の中に <a> を置けないので、行ではなくタイトルを <a> にし、その押せる範囲を CSS（.trow.open .tt::after）で行全体に広げる
function taskRowHtml(x, hasRepo){
  const label = (x.label || '').trim().split('\n')[0] || slugTitle(x.slug), href = x.runDir ? ' href="' + escA(runHref(x.runDir)) + '"' : '';
  const hasFromLink = Boolean(x.runDir && x.resumedFrom && x.resumedFrom.runDir);
  const title = hasFromLink ? '<a class="tt"' + href + '>' + esc(label) + '</a>' : '<span class="tt">' + esc(label) + '</span>';
  const badge = isStopped(x) ? x.group : x.status;
  const reason = isStopped(x) ? failureReasonHtml(x) : '';
  const body = '<span class="badge b-' + badge + '">' + TASK_STATUS[badge] + '</span>'
    + (reason ? '<span>' + title + reason + '</span>' : title) + taskSub(x, hasRepo);
  if (hasFromLink) return '<div class="trow open">' + body + '</div>';
  return x.runDir ? '<a class="trow"' + href + '>' + body + '</a>' : '<div class="trow">' + body + '</div>';
}
const moreButton = (kind, attrs, text) => '<button type="button" class="more" data-open="' + kind + '"' + attrs + '>' + text + '</button>';
// ゴールの目的は 2行で切り、切れたときだけ、押すと全文の表示窓を開くボタンにする（fitGoals）。
// ゴールの小見出しと、その下の行。hasRepo は、小見出しにリポジトリ名を出すか（ワークスペースのマネージャーだけ。リポジトリごとのマネージャーはタブの名前と同じになるため）
function goalHtml(g, hasRepo){
  const i = listKeys.goal.push(goalKey(g)) - 1, title = g.objective || g.goalId, at = ' data-i="' + i + '"';
  const { rows, hidden, isClosable } = goalRows(g.tasks, listFilter, openGoals.has(goalKey(g)));
  // 中止したゴールに残っている status の印（マージ待ちなど）は出さない。マージを待っているように見えるため
  const marks = isGoalAborted(g) ? [[GOAL_EXEC.aborted, 'aborted']] : [[GOAL_STATUS[g.status], g.status], [GOAL_EXEC[g.executionStatus], g.executionStatus]];
  const badges = marks.filter(([text]) => text).map(([text, cls]) => '<span class="badge g-' + cls + '">' + text + '</span>').join(' ');
  const info = sepsHtml([hasRepo ? esc(g.repo) : '', g.doneCount + ' / ' + g.taskCount, g.pullRequest ? '<span class="pr">PR ' + extLink(g.pullRequest.url, '#' + g.pullRequest.number) + '</span>' : '']);
  return '<div class="goal" tabindex="-1" data-frame="goal"' + at + '><div class="gh"><button type="button" class="go" aria-haspopup="dialog" disabled><span class="got">' + esc(title) + '</span></button><div class="gm">' + badges + ' <span class="muted">' + info + '</span></div></div>'
    + (rows.length ? '<div class="trows">' + rows.map((x) => taskRowHtml(x, false)).join('') + '</div>' : '')
    + (hidden ? moreButton('goal', at, listFilter === 'all' ? 'ほか ' + hidden + '件を表示' : 'すべて表示（ほか ' + hidden + '件）') : '') + (isClosable ? moreButton('goal', at, '閉じる') : '') + '</div>';
}
// 左のタブの名前。長い名前は折り返さず、真ん中を「…」で省略して 1行に収める。末尾の TAB_TAIL 文字は必ず残す（先頭が同じで、末尾だけが違うリポジトリを見分けるため）。
// CSS は途中を省略できないので、前半（.th）と末尾（.tt）に分け、末尾は縮めない。前半は描いた後に fitTabNames() が入る文字数まで縮めて「…」を付ける
// （text-overflow の「…」は文字の切れ目で切るので、日本語の名前では「…」の後ろに 1文字分近いすき間が残るため。text-overflow は fitTabNames() の前の表示用）。
// 全文は吹き出し（タブの data-tip。名前が切れているときだけ出す。tipElOf）で出す。読み上げる名前は、切った文字ではなく全文にする（aria-label）
const TAB_TAIL = 8;
const tabNameParts = (name) => { const chars = Array.from(name); return [chars.slice(0, -TAB_TAIL), chars.slice(-TAB_TAIL).join('')]; }; // 絵文字などのサロゲートペアを途中で分けない
function tabNameHtml(name){
  const [head, tail] = tabNameParts(name);
  return '<span class="tn"><span class="th">' + esc(head.join('')) + '</span><span class="tt">' + esc(tail) + '</span></span>';
}
// 左のタブの前半を、入る文字数まで縮めて「…」を付ける（切ったタブの .th には data-cut を付ける）。描き直し・幅が変わったときに呼ぶ。
// 「…」の前後にすき間を空けないよう、「…」の前の空白と、切ったときの末尾の先頭の空白は出さない（white-space:pre で空白も幅を取るため）。
// 前半を 0文字にしても「…」が入らないとき（末尾の 8文字が全角だと約 112px で、720px 以下の上限 110px を超える）は、名前（.tn）に data-wide を付け、
// app.css の 720px 以下の指定で上限を外す（そのままでは前半が幅 0 になり、「…」が見えないため）。前の判定を残さないよう、測る前に外す
function fitTabNames(){
  for (const tab of document.querySelectorAll('#app .tab[data-tip]')) {
    const tn = tab.querySelector('.tn'), th = tab.querySelector('.th'), tt = tab.querySelector('.tt');
    if (!tn || !th || !tt) continue;
    const [head, tail] = tabNameParts(tab.dataset.tip);
    th.textContent = head.join(''); tt.textContent = tail; th.removeAttribute('data-cut'); tn.removeAttribute('data-wide');
    const room = th.clientWidth;
    if (th.scrollWidth <= room) continue;
    const cut = (k) => head.slice(0, k).join('').trimEnd() + '…';
    let lo = 0, hi = head.length - 1; // 入る最大の文字数を二分探索で探す（0文字でも「…」は出す）
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); th.textContent = cut(mid); if (th.scrollWidth <= room) lo = mid; else hi = mid - 1; }
    th.textContent = cut(lo); tt.textContent = tail.trimStart(); th.setAttribute('data-cut', '');
    if (th.scrollWidth > room) tn.setAttribute('data-wide', '');
  }
}
// 幅が変わると要素が動き、左のタブの名前を切るかも変わるので、吹き出しを出し直す（位置を合わせ、名前が入るようになったら消す）。描き直し（renderList）と同じく fitTabNames の後に呼ぶ
window.addEventListener('resize', () => { if (isListPage) applyTabW(); });
// 左のタブの列の幅（列の右端のバー #tabrz をドラッグ。localStorage に保存）。操作は、タイムラインの高さのバー（#tlrz）にそろえる。
// 幅は :root の --tab-w で渡す（列は 2秒ごとの描き直しで作り直されるので、列の style に書くと消えるため）。720px 以下では、タブが上に移るので使わない（app.css）
// 既定より狭くはしない（縮めない末尾の 8文字が全角のとき、件数に重なるため）
const TAB_W = 216, TAB_W_MIN = TAB_W, TAB_W_MAX = 600;
const clampTabW = (w) => Math.min(TAB_W_MAX, Math.max(TAB_W_MIN, w));
let tabW = TAB_W; try { tabW = clampTabW(Number(localStorage.getItem('tabW')) || TAB_W); } catch {}
// 画面に出ている幅。画面の幅の半分（app.css の max-width）を超える分は見た目が変わらないので、操作でもそこで止める。保存済みの幅は、画面を広げたときに戻るよう縮めない
const capTabW = (w) => clampTabW(Math.min(w, Math.floor(window.innerWidth / 2)));
function applyTabW(){
  document.documentElement.style.setProperty('--tab-w', tabW + 'px');
  const rz = document.getElementById('tabrz'); if (rz) { const w = capTabW(tabW); rz.setAttribute('aria-valuenow', String(w)); rz.setAttribute('aria-valuetext', w + 'px'); } // 読み上げるのは、保存した幅ではなく画面に出ている幅
  fitTabNames(); fitGoals(); refreshTip();
}
const saveTabW = () => { try { localStorage.setItem('tabW', String(tabW)); } catch {} };
function resetTabW(){ tabW = TAB_W; applyTabW(); try { localStorage.removeItem('tabW'); } catch {} }
const tabResizerHtml = () => '<div class="tabrz" id="tabrz" tabindex="0" role="separator" aria-orientation="vertical" aria-label="左のタブの幅" aria-valuemin="' + TAB_W_MIN + '" aria-valuemax="' + TAB_W_MAX + '" aria-valuenow="' + capTabW(tabW) + '" aria-valuetext="' + capTabW(tabW) + 'px" title="ドラッグか ← / → キーで左のタブの幅を変更。ダブルクリックか Enter で既定に戻す"></div>';
function startTabResize(){
  applyTabW();
  document.addEventListener('dblclick', (e) => { if (e.target.id === 'tabrz') resetTabW(); });
  document.addEventListener('keydown', (e) => {
    if (e.target.id !== 'tabrz' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return; // Alt+← の「戻る」などはブラウザの動作のままにする
    if (e.key === 'Enter') { e.preventDefault(); resetTabW(); return; }
    const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key];
    if (!step) return;
    e.preventDefault();
    const w = capTabW(capTabW(tabW) + step);
    if (w === capTabW(tabW)) return; // 画面の幅の上限に当たって見た目が変わらないときは、保存済みの広い幅を縮めない
    tabW = w; applyTabW(); saveTabW();
  });
  document.addEventListener('mousedown', (e) => {
    if (e.target.id !== 'tabrz' || e.button) return;
    e.preventDefault();
    hideTip();
    const x0 = e.clientX, w0 = capTabW(tabW), saved = tabW;
    // 別のウィンドウへ移った先でボタンを離すと、mouseup が届かないことがある。戻ったときに押されていなければ、離したものとして終える
    const move = (ev) => { if (ev.buttons === 0) { up(); return; } const w = capTabW(Math.round(w0 + ev.clientX - x0)); tabW = w === capTabW(saved) ? saved : w; applyTabW(); }; // 元の幅と見た目が同じなら元の幅のままにする（狭い画面で、保存済みの広い幅を縮めないため）。途中で画面の幅が変わっても合うよう、今の画面の幅で比べる
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.classList.remove('tab-resizing'); if (tabW !== saved) saveTabW(); };
    document.body.classList.add('tab-resizing');
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  });
}
// ゴールの目的が 2行（app.css の .got）に入りきらないときだけ、押せるようにする（全文が見えているときは、開いても同じ文しか無いため）。描き直し・幅が変わったときに呼ぶ
function fitGoals(){
  for (const go of document.querySelectorAll('#app .go')) {
    const t = go.querySelector('.got');
    if (t.scrollHeight > t.clientHeight) { go.removeAttribute('disabled'); continue; }
    if (go === document.activeElement) go.closest('[data-frame]').focus({ preventScroll: true }); // 押せなくするとフォーカスが失われるので、先に同じゴールへ移す
    go.setAttribute('disabled', '');
  }
}
function openGoalText(go){
  noteListOpener(go);
  setViewerTitle('ゴールの目的');
  setViewerStep(null);
  fillViewer(go.textContent, '13px');
  document.getElementById('vbody').style.overflowWrap = 'anywhere'; // 空白の無い長い URL・パスで横スクロールにしない。レポートなどの元のテキストは今までどおり
  showViewer();
}
// 左のタブ 1つ。counts は [class, 何の件数か, 数]。0件の数は出さない。数は色だけでは何の件数か分からないので、読み上げる名前（aria-label）に入れる。
// 件数が無くても aria-label を付ける（名前を切ったとき、文字のままだと「…」で切った名前を読み上げるため）
function tabHtml(tab, icon, name, counts){
  const i = listKeys.tab.push(tab) - 1, shown = counts.filter(([, , n]) => n);
  const spoken = ' aria-label="' + escA([name, ...shown.map(([, text, n]) => text + ' ' + n + '件')].join(' ')) + '"';
  return '<button type="button" class="tab" role="tab" id="ltab-' + i + '" aria-controls="lpanel" aria-selected="' + (tab === listTab) + '" data-tab="' + i + '" data-tip="' + escA(name) + '"' + spoken + '>' + icon + tabNameHtml(name)
    + shown.map(([cls, , n]) => '<span class="tc n-' + cls + '">' + n + '</span>').join('') + '</button>';
}
// タブの中の絞り込みのボタン。counts は filterCounts の件数
const filtersHtml = (counts) => '<div class="filters" role="group" aria-label="状態で絞り込む">' + FILTERS.map(([key, text]) => '<button type="button" data-filter="' + key + '" aria-pressed="' + (key === listFilter) + '">' + text + ' ' + counts[key] + '</button>').join('') + '</div>';
const NO_MATCH = '<div class="muted">この状態のタスクはありません</div>';
// 「全体」のタブ。上は、マネージャーとバラを 1行ずつ並べた件数の表（行を押すと、そのタブを開く）。下は、実行中のタスク。絞り込みは置かない（状態ごとの件数は表で分かるため）
function allHtml(d, sums){
  if (!sums.length) return '<div class="muted">takt のタスクが見つかりません</div>';
  const count = (s, group) => '<span class="sv"><span class="sk">' + TASK_STATUS[group] + '</span> <span class="' + (s[group] ? 'n-' + group : 'n-none') + '">' + (s[group] || '–') + '</span></span>';
  const cards = '<div class="sum">' + sums.map((s) => '<button type="button" class="sumc" data-tab="' + listKeys.tab.indexOf(s.tab) + '"><span class="sumn">' + esc(s.name) + '</span> <span class="svs">' + GROUP_ORDER.map((group) => count(s, group)).join(' ') + '</span></button>').join('') + '</div>';
  const running = sortTasks([...d.managers.flatMap((m) => m.goals.flatMap((g) => g.tasks)), ...d.loose].filter((x) => x.group === 'running' && !x.isOldRun));
  const failed = sortTasks(sums.flatMap((s) => s.failedRows)), interrupted = sortTasks(sums.flatMap((s) => s.interruptedRows));
  const section = (heading, rows) => rows.length ? '<h2 class="rh">' + heading + '</h2><div class="trows">' + rows.map((x) => taskRowHtml(x, true)).join('') + '</div>' : '';
  // マネージャーが無く「バラ」だけのときは、見出しと中身が食い違うので出さない
  return '<div class="all">' + (d.managers.length ? '<h2 class="rh">マネージャー</h2>' : '') + cards + section('いま実行中', running) + section('失敗', failed) + section('中断', interrupted) + '</div>';
}
// マネージャーのタブ。「完了したゴール N件」などは、画面の下に固定した帯にする（ゴールが多いと、画面の外に出て気づけないため）。
// 押すと、帯が画面の約3分の2の高さまで上がり、その下に終わったゴールが出る。中はその中だけでスクロールする。もう一度押すと閉じる
function mgrHtml(m){
  const { open, done } = mgrGoals(m, listFilter), isDoneShown = openMgrs.has(listTab) && done.length > 0;
  if (!open.length && !done.length) return NO_MATCH;
  const html = (goals) => goals.map((g) => goalHtml(g, m.kind === 'workspace')).join('');
  // 帯だけになると、上が空いて読み込めていないように見えるので、文を出す
  const none = '<div class="muted">' + (listFilter === 'all' ? '進行中のゴールはありません' : 'この状態のタスクは、終わったゴールの中だけにあります') + '</div>';
  return (open.length ? html(open) : none) + (done.length ? '<div class="mdock' + (isDoneShown ? ' open' : '') + '"><button type="button" class="more mdone" data-open="mgr" aria-expanded="' + isDoneShown + '">' + ICON_CHEVRON + doneGoalsLabel(done) + '</button>' + (isDoneShown ? '<div class="mdl">' + html(done) + '</div>' : '') + '</div>' : '');
}
function looseHtml(tasks){
  const { rows, hidden, isClosable } = looseRows(tasks, listFilter, isLooseOpen);
  if (!rows.length && !hidden) return NO_MATCH;
  return '<div class="trows" tabindex="-1" data-frame="loose">' + rows.map((x) => taskRowHtml(x, true)).join('') + '</div>'
    + (hidden ? moreButton('loose', '', 'すべて表示（ほか ' + hidden + '件）') : '') + (isClosable ? moreButton('loose', '', '閉じる') : '');
}
// 左のタブと、選んだタブの中身。絞り込みは、マネージャーとバラのタブの中身の一番上に置く
function listHtml(d){
  const sums = tabSummaries(d);
  const tabs = tabHtml('all', ICON_ALL, '全体', []) + sums.map((s) => tabHtml(s.tab, s.tab === 'loose' ? ICON_LOOSE : ICON_MGR, s.name, [['running', TASK_STATUS.running, s.running], ['failed', TASK_STATUS.failed, s.failed]])).join('');
  const body = listTab === 'all' ? allHtml(d, sums) : filtersHtml(filterCounts(d, listTab)) + (listTab === 'loose' ? looseHtml(d.loose) : mgrHtml(mgrOf(d, listTab)));
  // 矢印キーは上下（幅が狭いときはタブが横に並ぶが、キーは変えない）
  return '<div class="tabs" role="tablist" aria-orientation="vertical">' + tabs + '</div>' + tabResizerHtml() + '<div class="tabc" id="lpanel" role="tabpanel" aria-labelledby="ltab-' + listKeys.tab.indexOf(listTab) + '">' + body + '</div>';
}
// フォーカスしている要素を、描き直した後に探し直すためのキー。まとまり（data-frame）のキーは、ゴールが goalKey、バラは 1つなので空
const frameFocusKey = (kind, key) => 'frame ' + kind + ' ' + key;
const tabFocusKey = (tab) => 'tab ' + tab;
function listFocusKey(el){
  if (el.id === 'tabrz') return 'tabrz';
  if (el.dataset.filter) return 'filter ' + el.dataset.filter;
  if (el.matches('.tab')) return tabFocusKey(listKeys.tab[Number(el.dataset.tab)]);
  if (el.matches('.sumc')) return 'sum ' + listKeys.tab[Number(el.dataset.tab)];
  if (el.matches('.go')) return 'objective ' + listKeys.goal[Number(el.closest('[data-frame="goal"]')?.dataset.i)];
  if (el.dataset.frame) return frameFocusKey(el.dataset.frame, el.dataset.frame === 'goal' ? listKeys.goal[Number(el.dataset.i)] : '');
  if (el.dataset.open) return 'open ' + el.dataset.open + ' ' + (el.dataset.open === 'goal' ? listKeys.goal[Number(el.dataset.i)] : '');
  // 前の run へのリンクは、前の run の行と href が同じなので、リンクのある行の run で見分ける
  if (el.matches('.from')) return 'from ' + el.closest('.trow').querySelector('.tt').getAttribute('href');
  return el.hasAttribute('href') ? 'href ' + el.getAttribute('href') : null;
}
// listFocusKey が key になる、一覧の要素（描き直した後に、同じものを探し直すため）。押せないボタン（2行に収まった目的）はフォーカスを受け取れないので除く
const listElOf = (key) => [...document.querySelectorAll('#app button, #app a, #app [data-frame], #app #tabrz')].find((x) => !x.hasAttribute('disabled') && listFocusKey(x) === key) ?? null;
// el の入っているまとまり（ゴール・バラ）のキー。無ければ null
const frameKeyOf = (el) => { const frame = el.closest('[data-frame]'); return frame && listFocusKey(frame); };
// focusTo は、描き直した後にフォーカスを移す先のキー。渡さなければ、いまフォーカスしている要素を探し直す。winY は、描き直した後のスクロール位置（渡さなければ今の位置のまま）
let doneListTab = null; // 描いてある「完了したゴール」の並び（.mdl）が、どのタブのものか
function renderList(focusTo, winY = window.scrollY){
  const app = document.getElementById('app');
  const doneTop = app.querySelector('.mdl')?.scrollTop ?? 0;
  const fa = document.activeElement, focused = focusTo ?? (fa && app.contains(fa) ? listFocusKey(fa) : null);
  // フォーカスしている行がたたまれて消えたとき（実行中のタスクが終わったなど）の移し先: 同じまとまり（ゴール・バラ）、無ければ選んでいるタブ
  const frameKey = focused && fa && app.contains(fa) ? frameKeyOf(fa) : null;
  // URL のタブが見つからないとき・開いていたタブのマネージャーやバラのタスクが無くなったときは、全体を開く。
  // 絞り込みも「すべて」に戻し、URL を書き直す（タブの無い URL の絞り込みを無視するのと同じ。URL と表示を食い違わせない）
  if (resolveTab(listData, listTab) !== listTab) { listTab = 'all'; listFilter = 'all'; showListUrl(); }
  listKeys = { goal: [], tab: [] };
  app.innerHTML = listHtml(listData);
  fitTabNames(); // 吹き出しを出すかが、名前を切ったか（tipElOf）で決まるので、refreshTip より前に呼ぶ
  fitGoals(); // 押せないボタンにはフォーカスを戻せないので、フォーカスを戻す前に呼ぶ
  // 「完了したゴール」の並びは中だけでスクロールするので、2秒ごとの描き直しで先頭に戻らないよう、位置を戻す（別のタブの位置は引き継がない）
  const doneList = app.querySelector('.mdl');
  if (doneList && doneListTab === listTab) doneList.scrollTop = doneTop;
  doneListTab = doneList ? listTab : null;
  window.scrollTo(0, winY);
  if (focused) (listElOf(focused) ?? (frameKey && listElOf(frameKey)) ?? listElOf(tabFocusKey(listTab)))?.focus({ preventScroll: true });
  refreshTip(); // フォーカスを戻した後に呼ぶ（キーボードで出した吹き出しは、フォーカスのある要素に出し直すため）
}
// 取得の順序の守り方・失敗の表示は tick() と同じ
async function tickTasks(){
  if (isListRunsFailed && !isListRunsLoading) loadListRuns(); // 開いたときに run の一覧を取れなかったら、取れるまで取り直す（プルダウンが出ないままにしない）
  const seq = ++tickSeq;
  let raw, parsed;
  try {
    const res = await fetch('/api/tasks');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    raw = await res.text();
    if (raw !== lastRaw) parsed = JSON.parse(raw);
  } catch {
    // lastRaw を捨てるのは showStateError と同じ理由（復旧後の応答が失敗前と同じでも描き直す）
    if (seq > shownSeq) { shownSeq = seq; lastRaw = null; isListFetchFailed = true; renderListUpd(); }
    return;
  }
  if (seq < shownSeq) return;
  shownSeq = seq;
  // 応答に時刻を入れると毎回違う応答になって描き直すことになるので、取得できた時刻を画面側で出す
  isListFetchFailed = false; listFetchedAt = Date.now(); renderListUpd();
  if (raw === lastRaw) {
    for (const el of document.querySelectorAll('.lelapsed')) el.textContent = elapsedText({ startTime: el.dataset.start });
    return;
  }
  lastRaw = raw;
  listData = DEMO ? demoizeList(parsed) : parsed;
  renderList();
}
// 一覧のページの run のプルダウン。run の一覧は、ページを開いたとき（と「もっと見る」を選んだとき）に 1回だけ取る。
// /api/state は最新の run の詳細まで読むので、2秒ごとの tickTasks では取らない。取れなかったとき・run が無いときはプルダウンを出さない。
// 選択肢の value には添字だけを書き、runDir は listRunDirs に持つ（runDir はリポジトリの絶対パスを含み、?demo=1 のスクリーンショットの画面に残るため）。
// isListRunsFailed は、開いたときの取得に失敗したか（tickTasks が取り直す）
let listRunDirs = [], isListRunsFailed = false, isListRunsLoading = false;
async function loadListRuns(){
  const sel = document.getElementById('runsel');
  let st;
  isListRunsLoading = true;
  try {
    const res = await fetch('/api/state' + (SHOW_ALL ? '?all=1' : ''));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    st = await res.json();
  } catch {
    // 「もっと見る」の取得に失敗したら、全件に切り替える前に戻す（「もっと見る」を選んだままだと、選び直しても change が起きず、ページを読み込み直すまで全件を出せないため）
    if (SHOW_ALL) { SHOW_ALL = false; sel.value = ''; }
    else isListRunsFailed = true;
    return;
  } finally { isListRunsLoading = false; }
  isListRunsFailed = false;
  if (DEMO) demoize(st);
  listRunDirs = (st.runs || []).map((r) => r.runDir);
  (st.runs || []).forEach((r, i) => { r.runDir = String(i); });
  // 一覧のページで選んでいる run は無いので、先頭に選べない行を置く（run を先頭に置くと、その run を選んでも change が起きない）
  sel.innerHTML = '<option value="" selected disabled>run を選ぶ</option>' + runOptions(st, '');
  sel.hidden = !(st.runs || []).length;
  document.getElementById('latest').hidden = sel.hidden;
}
// 「直近の run」: /api/state が ?run= なしで返す run（実行中の run があればそれ、無ければ最後に更新された run）を開く。
// 一覧のページではその run の詳細のページへ移り、詳細のページではプルダウンで選んだときと同じくその場で切り替える。
// ページは開いたままにされることが多いので、プルダウンを取ったときの run ではなく、押したときに取り直す（後から始まった run を開けるように）
// 開けなかった理由は、押し直すまで #upd に出し続ける（2秒ごとの処理は取得できれば #upd を書き直すので、1回書くだけでは 2秒以内に消える）
let latestRunError = '';
const latestRunErrorHtml = () => latestRunError ? '<span class="err">' + esc(latestRunError) + '</span> ' : '';
// 一覧のページの #upd は、「直近の run」を開けなかった理由・一覧の取得の失敗・最後に一覧を取れた時刻から、どの処理でもこの関数で描く
// （一覧の 2秒ごとの処理と「直近の run」の応答は、どちらが後に届くか決まらないので、後から描いたほうが先に出したエラーを消さないように）
let isListFetchFailed = false, listFetchedAt = 0;
function renderListUpd(){
  const parts = [latestRunError, isListFetchFailed ? 'サーバーから取得できません' : ''].filter(Boolean).map((e) => '<span class="err">' + esc(e) + '</span>');
  if (!isListFetchFailed && listFetchedAt) parts.push(esc('最終更新 ' + jst(listFetchedAt)));
  document.getElementById('upd').innerHTML = parts.join(' ');
}
// 続けて押したときは、最後に押した分の応答だけを使う（先に押した分の失敗が後から届いて、後に押した分の成功を打ち消さないように）
let latestRunSeq = 0;
async function openLatestRun(){
  const seq = ++latestRunSeq;
  // 押し直したら、前に押した分の理由は応答を待たずに消す（応答が遅いあいだ、古い理由が残らないように）
  if (latestRunError) { latestRunError = ''; if (isListPage) renderListUpd(); else showDetailUpd(); }
  let st, err = '';
  try {
    const res = await fetch('/api/state');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    st = await res.json();
  } catch { err = '直近の run を取得できません'; }
  if (seq !== latestRunSeq) return;
  // ボタンはページを開いたときの run の一覧で出しているので、その後に run が消されていると、run が無い応答が返る
  if (!err && !st.active) err = '直近の run が見つかりません';
  if (err) {
    latestRunError = err;
    if (isListPage) renderListUpd(); else showDetailUpd();
    return;
  }
  if (isListPage) location.href = runHref(st.active.runDir) + (DEMO ? '&demo=1' : '');
  else selectRun(st.active.runDir);
}
// 左のタブの切れた名前の全文を出す吹き出し（data-tip）。標準の title は文字の大きさを変えられないので自作する。
// 要素は index.html の #tip 1つだけ（#app の外なので、2秒ごとの描き直しで作り直されない）。カーソルの出入りは document で拾い、描き直すたびに付け直さない。
// 名前の少し上に出すので上のタブに重なるが、カーソルは受け止めずに下のタブへ通す（app.css の pointer-events。重なったままでもタブを押せるように）
const tipAt = { x: -1, y: -1 }; // 最後にカーソルがあった位置（描き直した後に、カーソルの下の要素を探し直すため）
let tipFor = null; // いま吹き出しを出しているタブ
let tipPos = null; // 出したときの名前の位置（スクロールの後に、動いたかを見るため）
let isTipByKey = false; // キーボード（Tab）で選んだタブに出している吹き出し。カーソルの位置に関係なく、フォーカスが移るまで出しておく
// タブから出たときに消すまでの待ち（ms）。カーソルが少し外れただけで消さないため
const TIP_HIDE_DELAY = 300;
let tipHideTimer = null;
// キー（Esc・Tab）で閉じたときのカーソルの位置。描き直しでタブが作り直されると、カーソルを動かさなくても mouseover が起きる。その位置のままなら出し直さない
let tipKeyClosedAt = null;
// 名前の文字（.tn）を指して出す（アイコンではなく）
const tipAnchor = (el) => (el.querySelector('.tn') ?? el).getBoundingClientRect();
// node を含むタブ。名前が切れていないとき（fitTabNames() が前半を縮めていないとき）は、全文が見えていて吹き出しに読むものが無いので null
const tipElOf = (node) => { const el = node?.closest?.('.tab[data-tip]') ?? null; return el?.querySelector('.th[data-cut]') ? el : null; };
const isTipMoved = () => { const r = tipAnchor(tipFor); return !tipFor.isConnected || r.left !== tipPos.left || r.top !== tipPos.top; };
function showTip(el){
  const tip = document.getElementById('tip'), margin = 8, gap = 3, r = tipAnchor(el);
  tipFor = el; tipPos = { left: r.left, top: r.top };
  tip.textContent = el.dataset.tip;
  // 前の位置のまま測ると、右に寄っていたときは幅が縮んだまま測ってしまう（position:fixed の幅は left から右の残りで決まる）ので、左上に戻してから測る
  tip.style.left = '0px'; tip.style.top = '0px';
  tip.hidden = false;
  const w = tip.offsetWidth || 0, h = tip.offsetHeight || 0;
  // 左端を名前の左端にそろえ、名前の少し上に出す（行の上下には文字の無い余白があるので、gap は三角の高さより小さくても文字にかからない）。右にはみ出すときは左へずらす。上に入らないとき（スクロールで名前が画面の上端に近いとき）は、名前を覆わないよう下に出す
  const left = Math.max(margin, Math.min(r.left, (window.innerWidth || 0) - w - margin)), isBelow = r.top - gap - h < margin;
  // 下にも入らないほど画面が低いときは、全文を読めることを優先し、名前に重ねて画面の中に収める（三角は指す先が無いので消す。[data-over]）
  const top = isBelow ? r.bottom + gap : r.top - gap - h, maxTop = (window.innerHeight || 0) - h - margin, isOver = isBelow && top > maxTop;
  tip.style.left = left + 'px';
  tip.style.top = (isOver ? Math.max(margin, maxTop) : top) + 'px';
  for (const [name, isOn] of [['data-below', isBelow], ['data-over', isOver]]) if (isOn) tip.setAttribute(name, ''); else tip.removeAttribute(name);
  // 三角は名前の真ん中を指す。ずらしたときも、角の丸みにかからない範囲に収める
  tip.style.setProperty('--tip-x', Math.max(12, Math.min(r.left + r.width / 2 - left, w - 12)) + 'px');
}
function cancelHideTip(){ clearTimeout(tipHideTimer); tipHideTimer = null; }
function hideTip(){ cancelHideTip(); tipFor = null; isTipByKey = false; document.getElementById('tip').hidden = true; }
function hideTipByKey(){ tipKeyClosedAt = { ...tipAt }; hideTip(); }
function hideTipSoon(){ if (!tipHideTimer) tipHideTimer = setTimeout(hideTip, TIP_HIDE_DELAY); }
// キーボードで出した吹き出しを、フォーカスのあるタブの今の位置に出し直す。無くなったか、画面の外へ出たら消す（画面の端に残ると、何の吹き出しか分からないため）。
// 出したときのタブではなくフォーカスで決めるのは、矢印キーで隣のタブへ移ったときに、前のタブの名前を出したまま残さないため
function followTip(){
  const el = tipElOf(document.activeElement), r = el && tipAnchor(el);
  if (!r || r.bottom < 0 || r.top > (window.innerHeight || 0)) hideTip(); else showTip(el);
}
// ページがスクロールした後に呼ぶ。吹き出しは画面に固定なので、タブが動いていたら消す（描き直しの後にスクロールの位置を戻しただけなら残す）。キーボードで出した吹き出しは、選んだタブに付いていく
function onPageScroll(){
  if (!tipFor) return;
  if (isTipByKey) followTip(); else if (isTipMoved()) hideTip();
}
// 描き直した後・幅が変わった後に呼ぶ。出していたタブは作り直されているので、カーソルの下に同じ名前のタブがあれば、そこに出し直す。なければ消す。
// 外へ出た直後（消すのを待っている）は、そのままにする
function refreshTip(){
  if (!tipFor || tipHideTimer) return;
  if (isTipByKey) { followTip(); return; }
  const el = tipElOf(document.elementFromPoint?.(tipAt.x, tipAt.y));
  if (el && el.dataset.tip === tipFor.dataset.tip) showTip(el); else hideTip();
}
function startListPage(){
  // Tab で選んだタブにも吹き出しを出す。描き直した後にフォーカスを戻したとき・マウスで押したときの focusin では出さないよう、Tab を押した直後だけ拾う
  let isTabbing = false;
  document.addEventListener('mousedown', () => { isTabbing = false; if (isTipByKey) hideTip(); });
  document.addEventListener('mouseover', (e) => {
    // カーソルを動かさなくても、ページがスクロールすると mouseover が起きる。それではキーボードで出した吹き出しを替えない
    const isStill = tipAt.x === e.clientX && tipAt.y === e.clientY;
    tipAt.x = e.clientX; tipAt.y = e.clientY;
    if (isStill && isTipByKey) return;
    if (tipKeyClosedAt && tipKeyClosedAt.x === e.clientX && tipKeyClosedAt.y === e.clientY) return;
    tipKeyClosedAt = null;
    const el = tipElOf(e.target);
    if (el) { cancelHideTip(); isTipByKey = false; if (el !== tipFor) showTip(el); } else if (tipFor && !isTipByKey) hideTipSoon();
  });
  // 同じタブの中で動いても mouseover は起きないので、描き直しの後に探し直す位置は mousemove で取っておく
  document.addEventListener('mousemove', (e) => { tipAt.x = e.clientX; tipAt.y = e.clientY; }, { passive: true });
  document.addEventListener('mouseout', (e) => { if (!e.relatedTarget && !isTipByKey) hideTip(); }); // ページの外へ出た
  window.addEventListener('scroll', onPageScroll, { passive: true });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && tipFor) hideTipByKey();
    if (e.key === 'Tab') { isTabbing = true; if (isTipByKey) hideTipByKey(); }
  });
  document.addEventListener('keyup', (e) => { if (e.key === 'Tab') isTabbing = false; });
  // Tab でページの外（アドレスバーなど）へ抜けると、keyup が届かない。そのときも閉じる
  window.addEventListener('blur', () => { if (isTabbing && tipFor) hideTipByKey(); isTabbing = false; });
  document.addEventListener('focusin', (e) => {
    if (!isTabbing) return;
    isTabbing = false;
    const el = tipElOf(e.target);
    if (el) { cancelHideTip(); showTip(el); isTipByKey = true; }
    else if (tipFor) hideTipByKey(); // 吹き出しの無い所へ移ったら、カーソルを置いて出した吹き出しも閉じる
  });
  document.body.classList.add('list-page');
  startTabResize();
  // 選んだタブと絞り込みを URL から読む。絞り込みはタブの中にしか無いので、タブの無い URL の絞り込み（/?filter=failed など）は読まずに全体を開き、URL も書き直す。
  // タブが実際にあるかは、最初の応答が届いてから renderList で確かめる
  const params = new URLSearchParams(location.search), urlTab = params.get('tab'), urlFilter = params.get('filter');
  if (urlTab) { listTab = urlTab; if (FILTERS.some(([key]) => key === urlFilter)) listFilter = urlFilter; }
  else if (urlFilter !== null) showListUrl();
  document.getElementById('runsel').hidden = true;
  loadListRuns();
  // タブを選ぶ。focusTo は renderList と同じ。別のタブに移ったら先頭から見せる（前のタブのスクロール位置のままだと、絞り込みのボタンや最初のゴールが隠れるため）。
  // タブが多くて、選んだタブが画面の外に出るときは、見える位置まで動かす（矢印キーで下のタブへ移っているときに見失わないため）
  const selectTab = (tab, focusTo) => {
    const isMoved = tab !== listTab;
    listTab = tab; showListUrl(); renderList(focusTo, isMoved ? 0 : undefined);
    if (isMoved && document.activeElement?.matches?.('.tab')) document.activeElement.scrollIntoView?.({ block: 'nearest' });
  };
  document.addEventListener('click', (e) => {
    if (!listData || !e.target.closest) return;
    // 左のタブと、「全体」の表の行。行は押すと消えるので、フォーカスを body に落とさないよう、開いたタブへ移す
    const t = e.target.closest('[data-tab]');
    if (t) { const tab = listKeys.tab[Number(t.dataset.tab)]; selectTab(tab, t.matches('.tab') ? undefined : tabFocusKey(tab)); return; }
    const go = e.target.closest('button.go'); if (go) { openGoalText(go); return; }
    const b = e.target.closest('button[data-filter], button[data-open]'); if (!b) return;
    const { filter, open } = b.dataset, goal = listKeys.goal[Number(b.dataset.i)];
    // 「ほか N件を表示」「すべて表示（ほか N件）」は開くと描かれなくなるので、フォーカスを body に落とさないよう、開いたまとまりへ移す
    // 閉じたときは、長い並びが消えて画面の外に出ることがあるので、開くボタンへフォーカスを移して、見える位置まで戻す
    let focusTo, isClosing = false;
    const close = () => { isClosing = true; focusTo = listFocusKey(b); };
    if (filter) {
      // 開いたたたみは、絞り込みを押したら閉じる。別の絞り込みに移ったときに残すと、移った先でも全部開くため。
      // 選んでいる絞り込みを押し直したときも閉じる
      openGoals.clear(); openMgrs.clear(); isLooseOpen = false;
      listFilter = filter;
      showListUrl();
    }
    else if (open === 'goal') { if (openGoals.delete(goal)) close(); else { openGoals.add(goal); focusTo = frameFocusKey('goal', goal); } }
    else if (open === 'mgr') { if (!openMgrs.delete(listTab)) openMgrs.add(listTab); } // ボタンは同じ位置に残るので、フォーカスも移さない
    else if (isLooseOpen) { isLooseOpen = false; close(); }
    else { isLooseOpen = true; focusTo = frameFocusKey('loose', ''); }
    renderList(focusTo);
    if (isClosing) document.activeElement?.scrollIntoView?.({ block: 'nearest' });
  });
  // タブにフォーカスがあるときは、上下の矢印キーで隣のタブへ移って開く（端では動かない）。ページはスクロールさせない
  document.addEventListener('keydown', (e) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key], el = e.target.closest?.('.tab');
    if (!step || !el || !listData || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return; // 修飾キー付き（macOS の Cmd+↓ でページの末尾へ、など）はブラウザの動作のままにする
    e.preventDefault();
    const tab = listKeys.tab[Number(el.dataset.tab) + step];
    if (!tab) return;
    selectTab(tab, tabFocusKey(tab));
    // 名前が入るタブから移ったときは、出している吹き出しが無く、描き直し（refreshTip）では出ないので、ここで出す
    const cutTab = tipElOf(document.activeElement);
    if (cutTab) { cancelHideTip(); showTip(cutTab); isTipByKey = true; }
  });
}
if (isListPage) startListPage();
// ロゴで一覧に戻ったときも ?demo=1 を残す（外れると、一覧に実名が出るため）
if (DEMO) document.querySelector('header h1 a').setAttribute('href', listUrl('all', 'all'));
if (!isFixedRun) document.getElementById('latest').addEventListener('click', openLatestRun);
const poll = isListPage ? tickTasks : tick;
poll(); setInterval(poll, 2000);
