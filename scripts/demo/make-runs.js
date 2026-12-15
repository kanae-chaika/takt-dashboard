#!/usr/bin/env node
// デモ（scripts/demo.js）で詳細を開く run のログを作り直す。開発者が手で実行する（npm run demo では実行しない）。
// takt の mock provider（LLM を呼ばない）で scenarios/<名前>.json の応答どおりに feature.yaml のワークフローを回し、
// できた run を、デモで使う形にして runs/<名前>/ に書く。
//   - イベントの時刻は、2026-01-01T00:00:00Z を開始として、step ごとにそれらしい所要時間で振り直す（mock の run は数秒で終わるため）。
//     デモは起動した時刻に合わせてずらして使う
//   - provider / model は mock から claude / opus にする（並列の子はイベントに無く、デモの runtime.yaml から引かれる）
//   - プロンプト（instruction など）は読まないうえに大きく、一時ディレクトリのパスを含むので落とす
//   - レポートごとに書いた step を reports.json に書く（ダッシュボードはレポートをファイルの更新時刻で step に結び付けるので、デモが更新時刻をその step の report の終了時刻に合わせる）
//   - 失敗する run を作るときは、シナリオの failure に失敗する step とエラーを書く。書いたとおりに失敗しなければ、run を書き換えずに止まる。
//     execute のエラーは takt が 1回やり直す（takt 0.79.0 で確認）ので、失敗で終わらせるには status: error の応答を 2つ続ける
//   - 並列の子の judge は、report を書き終えた順に呼ばれ、シナリオの conductor の応答を前から使う。終わる順を決めるため、シナリオでは子の execute の応答に delay_ms を付けている
// 実行: node scripts/demo/make-runs.js（PATH に takt が要る。takt 0.79.0 で確認）。
// macOS / Linux で実行する（Windows の takt は takt.cmd で、shell なしの execFileSync では起動できないため）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE_TIME = Date.parse('2026-01-01T00:00:00.000Z');
// execute にかかった秒数（step・並列の子の名前ごと）。report と judge は一律
const EXEC_SECONDS = { plan: 170, write_tests: 380, implement: 640, 'architecture-review': 210, 'security-review': 70, 'testing-review': 40, fix: 290, supervise: 130 };
const DROP = ['instruction', 'systemPrompt', 'userInstruction', 'providerOptions', 'providerOptionsSources'];

// イベントの直前に進める秒数
function gapBefore(e) {
  if (e.type === 'phase_complete' && e.phaseName === 'execute') return EXEC_SECONDS[e.step] ?? 120;
  if (e.type === 'phase_complete' && e.phaseName === 'report') return 35;
  if (e.type === 'phase_judge_stage') return 9;
  if (e.type === 'step_start') return 3;
  return 1;
}

function convert(runDir, outDir) {
  // logs/ には type の無い jsonl（*-usage-events.jsonl など）も書かれるので、type が文字列の記録だけをイベントとして読む
  const events = fs.readdirSync(path.join(runDir, 'logs')).filter((f) => f.endsWith('.jsonl')).sort()
    .flatMap((f) => fs.readFileSync(path.join(runDir, 'logs', f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)))
    .filter((e) => typeof e.type === 'string');
  let t = BASE_TIME;
  const iso = () => new Date(t).toISOString();
  const out = events.map((e) => {
    t += gapBefore(e) * 1000;
    const x = Object.fromEntries(Object.entries(e).filter(([k]) => !DROP.includes(k)));
    if ('timestamp' in x) x.timestamp = iso();
    if (x.type === 'workflow_start') x.startTime = new Date(BASE_TIME).toISOString();
    if (x.type === 'workflow_complete' || x.type === 'workflow_abort') x.endTime = iso();
    if (x.provider === 'mock') { x.provider = 'claude'; x.model = x.step === 'supervise' ? 'fable' : 'opus'; }
    return x;
  });
  const meta = JSON.parse(fs.readFileSync(path.join(runDir, 'meta.json'), 'utf8'));
  const keep = ['task', 'workflow', 'status', 'currentStep', 'currentIteration', 'iterations', 'reason', 'failure']; // reason・failure は失敗した run にだけ入る（ダッシュボードが失敗の理由を読む）
  const outMeta = { ...Object.fromEntries(keep.filter((k) => k in meta).map((k) => [k, meta[k]])), startTime: new Date(BASE_TIME).toISOString(), updatedAt: iso(), endTime: iso() };
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(outMeta, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'events.jsonl'), out.map((e) => JSON.stringify(e)).join('\n') + '\n');
  // resume_point.workflow_step_participations のキーは JSON の文字列（{ workflow, step, … }）、値の report_names がその step のレポート（takt 0.79.0 で確認）
  const stepOf = {};
  for (const [key, v] of Object.entries(meta.resume_point?.workflow_step_participations ?? {})) for (const name of v.report_names ?? []) stepOf[name] = JSON.parse(key).step;
  fs.writeFileSync(path.join(outDir, 'reports.json'), JSON.stringify(stepOf, null, 2) + '\n');
  for (const f of fs.readdirSync(path.join(runDir, 'reports'))) if (f.endsWith('.md')) fs.copyFileSync(path.join(runDir, 'reports', f), path.join(outDir, 'reports', f));
}

function makeRun(name) {
  const { task, failure, responses } = JSON.parse(fs.readFileSync(path.join(HERE, 'scenarios', name + '.json'), 'utf8'));
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-make-runs-')));
  try {
    // 実環境の ~/.takt を読ませず書き換えないよう、HOME と TAKT_CONFIG_DIR を一時ディレクトリにする（takt 0.78.0 以降は runtime.yaml の先頭に version: 1 が要る）
    const home = path.join(tmp, 'home'), taktDir = path.join(home, '.takt'), repo = path.join(tmp, 'repo');
    fs.mkdirSync(path.join(taktDir, 'workflows'), { recursive: true });
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(taktDir, 'runtime.yaml'), 'version: 1\nprovider:\n  defaults:\n    profile: m\n  profiles:\n    m: { provider: mock, model: mock-model }\n');
    fs.copyFileSync(path.join(HERE, 'feature.yaml'), path.join(taktDir, 'workflows', 'feature.yaml'));
    const scenario = path.join(tmp, 'scenario.json');
    fs.writeFileSync(scenario, JSON.stringify(responses));
    const env = { ...process.env, HOME: home, USERPROFILE: home, TAKT_CONFIG_DIR: taktDir, TAKT_MOCK_SCENARIO: scenario };
    delete env.TAKT_PROVIDER; delete env.TAKT_MODEL; // 設定されていると runtime.yaml の割り当てより優先されるため
    const git = (...a) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', ...a], { cwd: repo, env });
    git('init', '-q'); fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n'); git('add', '.'); git('commit', '-qm', 'init');
    // run が失敗すると takt は 0 以外で終わる。失敗する run を作るシナリオ（failure がある）だけは、終了コードではなく meta.json の失敗の内容で確かめる
    try { execFileSync('takt', ['-w', 'feature', '-t', task, '--pipeline', '--skip-git', '-q'], { cwd: repo, env, stdio: 'inherit' }); } catch (e) { if (!failure) throw e; }
    const runsDir = path.join(repo, '.takt', 'runs');
    const runDir = path.join(runsDir, fs.readdirSync(runsDir)[0]);
    const meta = JSON.parse(fs.readFileSync(path.join(runDir, 'meta.json'), 'utf8'));
    const isExpected = failure ? meta.status === 'failed' && meta.failure?.step === failure.step && meta.failure?.error === failure.error : meta.status === 'completed';
    if (!isExpected) throw new Error(name + ': run がシナリオどおりに終わらなかった（status: ' + meta.status + '、failure: ' + JSON.stringify(meta.failure) + '）');
    convert(runDir, path.join(HERE, 'runs', name));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

for (const f of fs.readdirSync(path.join(HERE, 'scenarios'))) if (f.endsWith('.json')) makeRun(path.basename(f, '.json'));
