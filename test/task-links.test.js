// 実行: node --test test/task-links.test.js
// リポジトリ・Issue・PR のリンク（/api/state の repoUrl・currentTask.pr・currentTask.issueUrl）。
// リポジトリの URL は .git/config を読まず、takt が tasks.yaml に書く pr_url（PR を作ったタスクにだけある）から取る。
// bin/takt-dashboard を子プロセスで起動して確認する。HOME と cwd は一時ディレクトリにして、実環境の ~/.takt や ~/.config/takt-dashboard を読ませない
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDashboard, stopDashboard } from './helpers.js';

// tasks.yaml の worktree_path と root を文字列で比べるので、実パスにそろえる
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-test-')));
const HOME = path.join(ROOT, 'home');
const REPO = path.join(ROOT, 'repo'); // takt が PR を作ったことのあるリポジトリ
const BARE = path.join(ROOT, 'bare'); // どのタスクにも pr_url が無いリポジトリ
const OTHER = path.join(ROOT, 'other'); // pr_url が github.com 以外のものだけのリポジトリ

const REPO_URL = 'https://github.com/example/my-repo';
// 作成日時は名前の並びと逆にして、リポジトリの URL を「作成が一番新しいタスク」から取ることを確かめる（old → new の順に書く）
const TASKS = {
  // 改名前のリポジトリで作った PR。自分の PR のリンクはそのまま使うが、他のタスクのリポジトリの URL には使わない
  old: { repo: REPO, fields: { issue: 3, pr_url: 'https://github.com/example/old-name/pull/4', created_at: '2026-10-01T00:00:00.000Z' } },
  created: { repo: REPO, fields: { issue: 28, pr_url: REPO_URL + '/pull/30', created_at: '2026-11-01T00:00:00.000Z' } },
  running: { repo: REPO, fields: { issue: 31, created_at: '2026-11-02T00:00:00.000Z' } },
  review: { repo: REPO, fields: { summary: '"PR #19 をレビュー"', created_at: '2026-11-03T00:00:00.000Z' } },
  // takt の PR 用の経路で積んだタスク。summary に別の番号があっても pr_number を使う
  prnumber: { repo: REPO, fields: { source: 'pr_review', pr_number: 21, summary: '"PR #99 の続き"', created_at: '2026-11-04T00:00:00.000Z' } },
  plain: { repo: REPO, fields: { summary: 'ただのタスク', created_at: '2026-11-05T00:00:00.000Z' } },
  // 認証情報・query・hash の付いた URL は、origin とパスだけにして返す
  cred: { repo: REPO, fields: { pr_url: '"https://user:secret-token@github.com/example/my-repo/pull/7?x=1#frag"', created_at: '2026-09-01T00:00:00.000Z' } },
  // http(s) でない値は href にしない。PR の行も出さない
  script: { repo: REPO, fields: { pr_url: '"javascript:alert(1)//github.com/a/b/pull/1"', created_at: '2026-09-02T00:00:00.000Z' } },
  // http(s) でない pr_url があれば、pr_number や summary の「PR #N」があっても PR の行は出さない
  scriptNumber: { repo: REPO, fields: { pr_number: 21, pr_url: '"javascript:alert(1)//github.com/a/b/pull/1"', created_at: '2026-09-03T00:00:00.000Z' } },
  scriptSummary: { repo: REPO, fields: { summary: '"PR #19 をレビュー"', pr_url: '"javascript:alert(1)//github.com/a/b/pull/1"', created_at: '2026-09-04T00:00:00.000Z' } },
  // 同じ tasks.yaml に github.com の pr_url があっても、自分の pr_url が別のホストなら、そのリポジトリを Issue のリンクに使わない
  mixed: { repo: REPO, fields: { issue: 8, pr_url: 'https://gitlab.example.com/group/proj/-/merge_requests/12', created_at: '2026-09-05T00:00:00.000Z' } },
  bareReview: { repo: BARE, fields: { issue: 5, summary: '"PR #19 をレビュー"', created_at: '2026-11-03T00:00:00.000Z' } },
  gitlab: { repo: OTHER, fields: { issue: 8, pr_url: 'https://gitlab.example.com/group/proj/-/merge_requests/12', created_at: '2026-11-03T00:00:00.000Z' } },
  otherRunning: { repo: OTHER, fields: { issue: 9, created_at: '2026-11-04T00:00:00.000Z' } },
};
const wtOf = (key) => path.join(ROOT, 'wt-' + key);
const slugOf = (key) => '20261103-100000-' + key.toLowerCase();
const runOf = (key) => path.join(wtOf(key), '.takt', 'runs', slugOf(key));

function writeRepo(repo) {
  fs.mkdirSync(path.join(repo, '.takt'), { recursive: true });
  const lines = ['tasks:'];
  for (const [key, t] of Object.entries(TASKS)) {
    if (t.repo !== repo) continue;
    fs.mkdirSync(runOf(key), { recursive: true });
    // workflow は入れない（maxStepsFor が PATH 上の takt を探しに行かないように）。completed なので中断判定は走らない
    fs.writeFileSync(path.join(runOf(key), 'meta.json'), JSON.stringify({ status: 'completed', runSlug: slugOf(key), currentStep: 'plan', startTime: '2026-11-03T10:00:00.000Z', updatedAt: '2026-11-03T10:00:00.000Z' }));
    const fields = { name: 'task-' + key, status: 'completed', summary: 'タスク ' + key, ...t.fields, worktree_path: wtOf(key) };
    Object.entries(fields).forEach(([k, v], i) => lines.push((i === 0 ? '  - ' : '    ') + k + ': ' + v));
  }
  fs.writeFileSync(path.join(repo, '.takt', 'tasks.yaml'), lines.join('\n') + '\n');
}

const servers = {};
const linksOf = async (key) => {
  const body = await (await fetch(servers[TASKS[key].repo].base + '/api/state?run=' + encodeURIComponent(runOf(key)))).json();
  assert.equal(body.active?.runDir, runOf(key));
  return { repoUrl: body.repoUrl, pr: body.currentTask?.pr, issueUrl: body.currentTask?.issueUrl };
};

before(async () => {
  fs.mkdirSync(HOME, { recursive: true });
  for (const repo of [REPO, BARE, OTHER]) { writeRepo(repo); servers[repo] = await startDashboard({ cwd: repo, home: HOME }); }
});

after(async () => {
  for (const s of Object.values(servers)) await stopDashboard(s);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('takt が PR を作ったタスクは、pr_url から PR の番号・リンクと、リポジトリ・Issue のリンクを返す', async () => {
  assert.deepEqual(await linksOf('created'), { repoUrl: REPO_URL, pr: { number: 30, url: REPO_URL + '/pull/30' }, issueUrl: REPO_URL + '/issues/28' });
});

test('pr_url の無いタスクは、同じ tasks.yaml の作成が一番新しい pr_url からリポジトリの URL を取る', async () => {
  assert.deepEqual(await linksOf('running'), { repoUrl: REPO_URL, pr: null, issueUrl: REPO_URL + '/issues/31' });
});

test('pr_url のあるタスクは、他のタスクより自分の pr_url のリポジトリを使う', async () => {
  const old = 'https://github.com/example/old-name';
  assert.deepEqual(await linksOf('old'), { repoUrl: old, pr: { number: 4, url: old + '/pull/4' }, issueUrl: old + '/issues/3' });
});

test('レビューのタスクは、summary の「PR #N」から PR の番号とリンクを返す', async () => {
  assert.deepEqual(await linksOf('review'), { repoUrl: REPO_URL, pr: { number: 19, url: REPO_URL + '/pull/19' }, issueUrl: null });
});

test('pr_number のあるタスクは、summary の番号より pr_number を使う', async () => {
  assert.deepEqual((await linksOf('prnumber')).pr, { number: 21, url: REPO_URL + '/pull/21' });
});

test('PR も Issue も無いタスクは、リポジトリの URL だけを返す', async () => {
  assert.deepEqual(await linksOf('plain'), { repoUrl: REPO_URL, pr: null, issueUrl: null });
});

test('pr_url の認証情報・query・hash は落として返す', async () => {
  const links = await linksOf('cred');
  assert.deepEqual(links.pr, { number: 7, url: REPO_URL + '/pull/7' });
  assert.equal(links.repoUrl, REPO_URL);
});

test('http(s) でない pr_url はリンクにしない', async () => {
  assert.deepEqual(await linksOf('script'), { repoUrl: REPO_URL, pr: null, issueUrl: null });
});

test('http(s) でない pr_url のタスクは、pr_number や summary の「PR #N」があっても PR を返さない', async () => {
  assert.deepEqual(await linksOf('scriptNumber'), { repoUrl: REPO_URL, pr: null, issueUrl: null });
  assert.deepEqual(await linksOf('scriptSummary'), { repoUrl: REPO_URL, pr: null, issueUrl: null });
});

test('自分の pr_url が github.com 以外のタスクは、他のタスクの github.com のリポジトリを使わない', async () => {
  assert.deepEqual(await linksOf('mixed'), { repoUrl: null, pr: { number: 12, url: 'https://gitlab.example.com/group/proj/-/merge_requests/12' }, issueUrl: null });
});

test('どのタスクにも pr_url が無いリポジトリは、番号だけを返し、リンクは返さない', async () => {
  assert.deepEqual(await linksOf('bareReview'), { repoUrl: null, pr: { number: 19, url: null }, issueUrl: null });
});

test('github.com 以外の pr_url は PR のリンクだけに使い、リポジトリ・Issue の URL は組み立てない', async () => {
  assert.deepEqual(await linksOf('gitlab'), { repoUrl: null, pr: { number: 12, url: 'https://gitlab.example.com/group/proj/-/merge_requests/12' }, issueUrl: null });
  assert.deepEqual(await linksOf('otherRunning'), { repoUrl: null, pr: null, issueUrl: null });
});
