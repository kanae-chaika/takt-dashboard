#!/usr/bin/env node
// デモ（README のスクリーンショット・動画）用。仮の名前のリポジトリ・ゴール・タスク・run を一時ディレクトリに作り、それを読むダッシュボードを起動する。
// 名前はすべて仮の値なので ?demo=1 は使わない（タスクの行を押して run の詳細へ移れる）。Ctrl+C で止めると一時ディレクトリを消す。
//   - HOME・TAKT_CONFIG_DIR を一時ディレクトリにする（実環境の ~/.takt / ~/.config/takt-dashboard を読まず、書き換えない）
//   - 時刻はすべて起動した時刻からの相対で書く（「12分経過」などが撮影した日の値になる）
//   - 詳細を開く 3つの run（完了・失敗・実行中）のログは scripts/demo/runs/（make-runs.js で takt の mock provider から作ったもの）。
//     「Issue #43」は実行中として途中までを書き、残りのイベントを数秒ごとに書き足す（一覧の行と詳細の step が進む）。書き終えたら完了にする
// 実行: npm run demo（ポートは --port で変えられる。既定は 7350）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'demo');
const args = process.argv.slice(2);
const portAt = args.indexOf('--port');
const PORT = portAt >= 0 ? args[portAt + 1] : '7350';
const STEP_MS = 6000; // 実行中の run のイベントを書き足す間隔

// tasks.yaml の worktree_path・workspace.json の repositoryDirectories と文字列で比べられるので、実パスにそろえる
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-demo-')));
console.log('takt-dashboard-demo: ' + root);
// リポジトリ・worktree は HOME の下に作る（画面のパスがダッシュボードで ~ に縮まり、OS の一時ディレクトリのパスが写らないように。Windows では %TEMP% にユーザー名が入る）
const home = path.join(root, 'home'), taktDir = path.join(home, '.takt'), reposDir = path.join(home, 'git'), wtDir = path.join(home, 'worktrees'), cwd = home;
for (const d of [path.join(taktDir, 'workflows'), reposDir, wtDir, cwd]) fs.mkdirSync(d, { recursive: true });
fs.copyFileSync(path.join(FIXTURES, 'feature.yaml'), path.join(taktDir, 'workflows', 'feature.yaml'));
fs.copyFileSync(path.join(FIXTURES, 'runtime.yaml'), path.join(taktDir, 'runtime.yaml'));

const NOW = Date.now();
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const writeJson = (file, value) => write(file, JSON.stringify(value, null, 2) + '\n');
const repo = (name) => { const dir = path.join(reposDir, name); fs.mkdirSync(path.join(dir, '.takt'), { recursive: true }); return dir; };
const shop = repo('shop-web'), api = repo('shop-api'), cli = repo('cli-tool'), docs = repo('docs-site');

// ---------- ワークスペース・ゴール ----------
writeJson(path.join(taktDir, 'workspaces', '5b1c2d3e-4f50-4a61-8b72-9c83d94ea5f6', 'workspace.json'),
  { id: '5b1c2d3e-4f50-4a61-8b72-9c83d94ea5f6', name: 'ネットショップ', repositoryDirectories: [shop, api] });
let goalNo = 0;
// status が created 以外のゴールは completion を持つ（takt 0.79.0 の dist/infra/goals/schema.js）
function goal(dir, objective, { status = 'created', createdMin, pr } = {}) {
  const id = '00000000-0000-4000-8000-' + String(++goalNo).padStart(12, '0');
  const completion = status === 'created' ? {} : { completion: { goalBranch: 'takt/goal-' + goalNo, goalSha: 'a'.repeat(40), targetBranch: 'main', summary: objective, changeSummary: { filesChanged: 3, additions: 120, deletions: 8, files: [], truncated: false, totalsTruncated: false }, instructions: [], ...(status === 'completed' ? { targetSha: 'b'.repeat(40) } : {}) } };
  writeJson(path.join(dir, '.takt', 'goals', id, 'goal.json'), {
    creationOrigin: 'manager', questionRoute: 'human', id, createdAt: ago(createdMin), objective, outOfScope: [], acceptanceCriteria: [objective], constraints: [],
    mode: 'local', status, executionStatus: 'active', acceptanceCriteriaVersion: 1, branch: 'takt/goal-' + goalNo, startBranch: 'main', integrationBranch: 'takt/goal-' + goalNo, workLog: [],
    ...(pr ? { pullRequest: { number: pr, url: 'https://github.com/example/' + path.basename(dir) + '/pull/' + pr } } : {}), ...completion,
  });
  return id;
}

// ---------- タスク・run ----------
const tasks = new Map(); // リポジトリ → tasks.yaml のタスク（キーの順に書く）
let slugNo = 0;
function writeTasks(dir) {
  const yaml = (v) => v === null ? 'null' : typeof v === 'number' ? String(v) : JSON.stringify(v);
  write(path.join(dir, '.takt', 'tasks.yaml'), ['tasks:', ...tasks.get(dir).map((t) => Object.entries(t).filter(([, v]) => v !== undefined).map(([k, v], i) => (i ? '    ' : '  - ') + k + ': ' + yaml(v)).join('\n'))].join('\n') + '\n');
}
// 待機中のタスク。takt は run_slug・worktree_path を書かず、started_at・completed_at・owner_pid を null で書く
function pendingTask(dir, summary, { goalId, createdMin }) {
  const t = { goal_id: goalId, name: 'task-' + (++slugNo), status: 'pending', summary, workflow: 'feature', created_at: ago(createdMin), started_at: null, completed_at: null, owner_pid: null };
  tasks.set(dir, [...(tasks.get(dir) ?? []), t]);
}
// 実行したタスク。worktree に run（meta.json）を置く。fixture を渡すと scripts/demo/runs/<fixture>/ のログとレポートを、開始時刻に合わせてずらして置く。
// worker は実行したワーカーの名前。failedStartMin を渡すと、その時刻に始まって失敗した run から再開したことにする（同じ worktree に前の run を置く）
function startedTask(dir, summary, { goalId, status = 'completed', startMin, minutes = 30, step = 'supervise', pr, ownerPid = null, fixture, events, worker = 'builtin', failedStartMin, reason } = {}) {
  const slugAt = (min) => new Date(NOW - min * 60000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15) + '-' + name;
  const name = 'task-' + (++slugNo), slug = slugAt(startMin);
  const worktree = path.join(wtDir, name), runDir = path.join(worktree, '.takt', 'runs', slug);
  const endMin = startMin - minutes, isRunning = status === 'running';
  let meta = { task: summary, workflow: 'feature', status: isRunning ? 'running' : status === 'failed' ? 'failed' : 'completed', runSlug: slug, currentStep: step, startTime: ago(startMin), updatedAt: ago(isRunning ? 0 : endMin), ...(isRunning ? {} : { endTime: ago(endMin) }) };
  if (fixture) {
    const src = path.join(FIXTURES, 'runs', fixture), shift = Date.parse(ago(startMin)) - Date.parse(JSON.parse(fs.readFileSync(path.join(src, 'meta.json'), 'utf8')).startTime);
    const all = fs.readFileSync(path.join(src, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => shiftTimes(JSON.parse(l), shift));
    const shown = events ? all.slice(0, events) : all;
    write(path.join(runDir, 'logs', 'run.jsonl'), shown.map((e) => JSON.stringify(e)).join('\n') + '\n');
    for (const e of shown) if (isReportEnd(e)) writeReports(src, runDir, e.step, e.timestamp);
    if (!isRunning) meta = { ...meta, ...shiftTimes(JSON.parse(fs.readFileSync(path.join(src, 'meta.json'), 'utf8')), shift), runSlug: slug, task: summary };
    else Object.assign(meta, progressOf(shown));
    if (isRunning) live = { src, runDir, rest: all.slice(events), meta, dir, task: null };
  }
  if (failedStartMin) {
    const failedSlug = slugAt(failedStartMin), failedAt = ago((failedStartMin + startMin) / 2);
    writeJson(path.join(worktree, '.takt', 'runs', failedSlug, 'meta.json'), { task: summary, workflow: 'feature', status: 'failed', runSlug: failedSlug, currentStep: 'implement', startTime: ago(failedStartMin), updatedAt: failedAt, endTime: failedAt });
    Object.assign(meta, { source_run_slug: failedSlug, resume_mode: 'requeue' });
  }
  if (reason) Object.assign(meta, { reason, failure: { step, error: reason } });
  writeJson(path.join(runDir, 'meta.json'), meta);
  const t = { goal_id: goalId, name, status, run_slug: slug, summary, worktree_path: worktree, workflow: 'feature', created_at: ago(startMin + 5), started_at: ago(startMin), completed_at: isRunning ? null : ago(endMin), owner_pid: ownerPid, branch: 'takt/' + name, worker_name: worker,
    pr_url: pr ? 'https://github.com/example/' + path.basename(dir) + '/pull/' + pr : undefined };
  tasks.set(dir, [...(tasks.get(dir) ?? []), t]);
  if (live && live.runDir === runDir) live.task = t;
}
// step の report フェーズの終わり。レポートのファイルはこの時刻に書かれる
const isReportEnd = (e) => e.type === 'phase_complete' && e.phaseName === 'report';
// step が書いたレポート（reports.json）を置き、更新時刻を at にする。ダッシュボードはレポートを更新時刻で step に結び付けるため
function writeReports(src, runDir, step, at) {
  const stepOf = JSON.parse(fs.readFileSync(path.join(src, 'reports.json'), 'utf8'));
  for (const [name, s] of Object.entries(stepOf)) {
    if (s !== step) continue;
    const file = path.join(runDir, 'reports', name);
    write(file, fs.readFileSync(path.join(src, 'reports', name), 'utf8'));
    fs.utimesSync(file, new Date(at), new Date(at));
  }
}
// ISO 形式の時刻の値を shift ミリ秒ずらす
function shiftTimes(v, shift) {
  if (typeof v === 'string') return /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? new Date(Date.parse(v) + shift).toISOString() : v;
  if (Array.isArray(v)) return v.map((x) => shiftTimes(x, shift));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shiftTimes(x, shift)]));
  return v;
}
// meta.json の currentStep・currentIteration は、最後に始まった step（並列の子ではない）に合わせる
function progressOf(events) {
  const last = events.filter((e) => e.type === 'step_start').at(-1);
  return last ? { currentStep: last.step, currentIteration: last.iteration } : {};
}
let live = null;

// マネージャー「ネットショップ」（ワークスペース）
const g1 = goal(shop, '商品一覧を CSV で書き出せるようにし、絞り込みの条件を URL に残す', { createdMin: 120 });
startedTask(shop, 'Issue #42: 一覧を CSV で書き出せるようにする', { goalId: g1, startMin: 95, minutes: 46, pr: 61, fixture: 'csv-export' });
// 実行中: review の並列の子が execute を始めたところまで（残りは書き足す）
startedTask(shop, 'Issue #43: 絞り込みの条件を URL に保存する', { goalId: g1, status: 'running', startMin: 23, step: 'review', ownerPid: process.pid, fixture: 'url-filter', events: 26, worker: 'cloud-1', failedStartMin: 50 });
pendingTask(shop, 'Issue #44: 書き出す列を選べるようにする', { goalId: g1, createdMin: 15 });
startedTask(shop, 'Issue #45: 商品の並び替えを保存する', { goalId: g1, status: 'failed', startMin: 65, minutes: 12, step: 'plan', reason: 'Rate limit exceeded' });
// 中断: running のまま、owner_pid のプロセスがもう無い（どの OS でも使われない大きさの番号にする）
startedTask(shop, 'Issue #47: 送料の計算を直す', { goalId: g1, status: 'running', startMin: 80, step: 'implement', ownerPid: 2 ** 31 - 1 });
const g2 = goal(api, '注文一覧の API の応答を速くする', { status: 'awaiting_merge', createdMin: 600, pr: 57 });
startedTask(api, 'Issue #51: 注文一覧のクエリにインデックスを足す', { goalId: g2, startMin: 560, minutes: 38 });
startedTask(api, 'Issue #52: 注文一覧をページ送りにする', { goalId: g2, startMin: 500, minutes: 52 });
const g3 = goal(shop, 'スマホでカートを使いやすくする', { status: 'completed', createdMin: 2000 });
startedTask(shop, 'Issue #35: カートのボタンを大きくする', { goalId: g3, startMin: 1900, minutes: 25 });
startedTask(shop, 'Issue #36: 数量を片手で変えられるようにする', { goalId: g3, startMin: 1850, minutes: 41 });
// マネージャー「docs-site」（ワークスペースに入っていないリポジトリ）
const g4 = goal(docs, 'README を英語でも読めるようにする', { createdMin: 300 });
startedTask(docs, 'README.md を英訳する', { goalId: g4, startMin: 280, minutes: 22 });
startedTask(docs, '英語版のスクリーンショットを撮り直す', { goalId: g4, status: 'failed', startMin: 240, minutes: 9, step: 'implement', reason: 'Part timeout after 540000ms' });
pendingTask(docs, '英語版へのリンクを README.ja.md に足す', { goalId: g4, createdMin: 200 });
const g5 = goal(docs, '使い方のページを足す', { status: 'completed', createdMin: 3000 });
startedTask(docs, '使い方のページを書く', { goalId: g5, startMin: 2900, minutes: 33 });
// バラのタスク
startedTask(cli, 'Issue #5: Windows のパスの区切りに対応する', { startMin: 70, minutes: 28, pr: 9 });
pendingTask(cli, 'Issue #7: --json オプションを足す', { createdMin: 10 });
startedTask(cli, 'Issue #6: 設定ファイルの読み込みを速くする', { status: 'failed', startMin: 150, minutes: 47, fixture: 'config-cache' });
startedTask(api, 'Issue #49: レート制限のヘッダーを返す', { startMin: 190, minutes: 35, pr: 55, worker: 'cloud-2' });
startedTask(shop, 'Issue #38: ログイン画面の文言を直す', { startMin: 260, minutes: 18, pr: 59 });
startedTask(api, 'README の起動手順を直す', { startMin: 330, minutes: 11 });
startedTask(shop, '依存パッケージを更新する', { status: 'pr_failed', startMin: 420, minutes: 24 });
startedTask(docs, 'リンク切れを直す', { startMin: 470, minutes: 9, pr: 14 });
startedTask(cli, 'Issue #3: --help の説明を直す', { startMin: 720, minutes: 15, pr: 4 });
for (const dir of tasks.keys()) writeTasks(dir);

// ---------- 実行中の run を進める ----------
// イベントを 1つずつ、書き足した時刻で書く。meta.json の step も合わせ、最後まで書いたら run とタスクを完了にする
const timer = setInterval(() => {
  if (!live?.rest.length) { clearInterval(timer); return; }
  const e = { ...live.rest.shift() }, now = new Date().toISOString();
  if ('timestamp' in e) e.timestamp = now;
  if (e.type === 'workflow_complete') e.endTime = now;
  fs.appendFileSync(path.join(live.runDir, 'logs', 'run.jsonl'), JSON.stringify(e) + '\n');
  if (isReportEnd(e)) writeReports(live.src, live.runDir, e.step, now);
  Object.assign(live.meta, e.type === 'step_start' ? progressOf([e]) : {}, { updatedAt: now });
  if (e.type === 'workflow_complete') {
    Object.assign(live.meta, { status: 'completed', endTime: now });
    Object.assign(live.task, { status: 'completed', completed_at: now, owner_pid: null });
    writeTasks(live.dir);
  }
  writeJson(path.join(live.runDir, 'meta.json'), live.meta);
}, STEP_MS);

// ---------- ダッシュボード ----------
const env = { ...process.env, HOME: home, USERPROFILE: home, TAKT_CONFIG_DIR: taktDir };
const server = spawn(process.execPath, [path.join(HERE, '..', 'bin', 'takt-dashboard'), '--roots', reposDir, '--port', PORT], { cwd, env, stdio: 'inherit' });
// 一時ディレクトリは、ダッシュボードが終わってから消す（動いているあいだに消すと、Windows では cwd のディレクトリを消せず、終わる前の書き込みで残ることもあるため）
const stop = () => { clearInterval(timer); server.kill(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => { clearInterval(timer); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); process.exit(code ?? 0); });
