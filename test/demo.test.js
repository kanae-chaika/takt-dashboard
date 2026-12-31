// デモ（npm run demo）: 仮の環境を作ってダッシュボードを起動し、一覧と run の詳細が README の動画に使える形で出ること。
// ダッシュボードの読み方や takt の形式が変わってデモが壊れたときに気付くためのもの。
// Windows では、子プロセスを止めても孫（ダッシュボード）が残って出力のパイプが閉じず、テストが終わらないので回さない
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDashboard, stopDashboard } from './helpers.js';

const DEMO = fileURLToPath(new URL('../scripts/demo.js', import.meta.url));

test('デモは、仮の名前のマネージャー・タスクを一覧に出し、完了した run・失敗した run の詳細はタイムラインとレポートが step に結び付いて出る。止めると一時ディレクトリを消す', { skip: process.platform === 'win32' }, async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-test-')));
  const demo = await startDashboard({ cwd: tmp, home: tmp, bin: DEMO });
  t.after(async () => { await stopDashboard(demo); fs.rmSync(tmp, { recursive: true, force: true }); });
  const tasks = await (await fetch(demo.base + '/api/tasks')).json();
  const groups = [...tasks.managers.flatMap((m) => m.goals.flatMap((g) => g.tasks)), ...tasks.loose].map((x) => x.group), count = (group) => groups.filter((x) => x === group).length;
  assert.deepEqual([groups.length, count('pending'), count('running'), count('failed'), count('interrupted'), count('completed')], [23, 3, 1, 5, 1, 13]);
  assert.deepEqual(tasks.managers.map((m) => m.name), ['ネットショップ', 'docs-site']);
  const tile = tasks.managers[0].goals.flatMap((g) => g.tasks).find((x) => x.label.startsWith('Issue #42'));
  const st = await (await fetch(demo.base + '/api/state?run=' + encodeURIComponent(tile.runDir))).json();
  assert.equal(st.active.meta.status, 'completed');
  assert.ok(st.timeline.length > 30, '行の数: ' + st.timeline.length);
  // レポートは更新時刻で step に結び付けるので、デモが更新時刻を合わせそこねると「未分類のレポート」に入る
  assert.deepEqual(st.active.reports, []);
  assert.equal(st.timeline.flatMap((r) => r.reports ?? []).length, fs.readdirSync(new URL('../scripts/demo/runs/csv-export/reports', import.meta.url)).length);
  // 失敗した run も詳細を開ける（README のスクリーンショット用）。失敗の行は run の終わりの時刻で出る
  const failedTile = tasks.loose.find((x) => x.label.startsWith('Issue #6'));
  const failed = await (await fetch(demo.base + '/api/state?run=' + encodeURIComponent(failedTile.runDir))).json();
  assert.equal(failed.active.meta.status, 'failed');
  const last = failed.timeline.at(-1);
  assert.equal(last.step, 'supervise');
  assert.match(last.reason, /Query interrupted/);
  assert.equal(last.ts, failed.active.meta.endTime);
  assert.deepEqual(failed.active.reports, []);
  assert.equal(failed.timeline.flatMap((r) => r.reports ?? []).length, fs.readdirSync(new URL('../scripts/demo/runs/config-cache/reports', import.meta.url)).length);
  // デモは作った一時ディレクトリを最初に出力する（ほかのデモ・テストの一時ディレクトリと取り違えないよう、名前で探さずに読む）
  const made = demo.out.stdout.match(/^takt-dashboard-demo: (.+)$/m)[1];
  assert.equal(fs.existsSync(made), true);
  // 画面に出るパスは HOME の下なので ~ に縮み、OS の一時ディレクトリのパスが写らない
  assert.match(st.tasksPath, /^~[\\/]git[\\/]shop-web[\\/]/);
  await stopDashboard(demo);
  assert.equal(fs.existsSync(made), false);
});
