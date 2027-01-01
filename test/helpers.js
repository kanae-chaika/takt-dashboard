// テスト共通: bin/takt-dashboard を子プロセスで起動・停止する。条件が成り立つまで待つ waitFor も持つ。
// --port 0 で起動し、OS が選んだポートを起動メッセージから読む（空きポートを先に調べてから渡すと、その間に別のプロセスに取られることがある）
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const BIN = fileURLToPath(new URL('../bin/takt-dashboard', import.meta.url));
const STARTUP_TIMEOUT_MS = 10000;

// home は HOME にする一時ディレクトリ（実際の ~/.takt や ~/.config/takt-dashboard を読ませない）。env は追加・上書きする環境変数。
// Windows の os.homedir() は HOME ではなく USERPROFILE を見るので、USERPROFILE にも同じ値を入れる（入れないと実際のホームを読む）。
// TAKT_CONFIG_DIR は外す（テストを回す人が設定していると、HOME を差し替えても実際の takt の設定ディレクトリを読むため）。使うテストは env で渡す。
// bin は起動するスクリプト（bin/ui/ を壊したコピーで起動するテスト用。リポジトリの bin/ui/ を書き換えずに済む）
export function spawnDashboard({ cwd, home, args = [], env = {}, bin = BIN }) {
  const e = { ...process.env, HOME: home, USERPROFILE: home };
  delete e.TAKT_DASHBOARD_ROOTS;
  delete e.TAKT_DASHBOARD_PORT;
  delete e.TAKT_DASHBOARD_ALLOW_HOST;
  delete e.TAKT_CONFIG_DIR;
  Object.assign(e, env);
  const proc = spawn(process.execPath, [bin, '--port', '0', ...args], { cwd, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  // 'exit' の時点では stdout / stderr が読み終わっていないことがあるので、閉じた後の 'close' を待つ。
  // 起動そのものに失敗した場合（cwd が無い等）は 'error' になるので、それも終了として扱う（リスナーが無いとテストのプロセスごと落ちる）
  const exited = new Promise((resolve) => {
    proc.once('close', (code, signal) => resolve({ code, signal }));
    proc.once('error', (err) => resolve({ code: null, signal: null, error: err.message }));
  });
  // 起動に失敗するとパイプが作られず stdout / stderr が無いことがあるので、ある場合だけ読む。
  // 日本語のメッセージ（起動失敗時の stderr など）がチャンクの境目で文字化けしないよう、UTF-8 としてデコードしてから連結する
  proc.stdout?.setEncoding('utf8');
  proc.stderr?.setEncoding('utf8');
  const out = { stdout: '', stderr: '' };
  proc.stdout?.on('data', (d) => { out.stdout += d; });
  proc.stderr?.on('data', (d) => { out.stderr += d; });
  return { proc, out, exited };
}

// 起動メッセージが出るまで待ち、実際のポートと URL を足して返す。起動できなければ子プロセスを止めてから投げる（残るとテストが終わらない）
export async function startDashboard(opts) {
  const d = spawnDashboard(opts);
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('起動待ちがタイムアウト: ' + JSON.stringify(d.out))), STARTUP_TIMEOUT_MS);
      // 起動メッセージが複数の data に分かれても見落とさないよう、連結した出力を行末（\n）まで受け取ってから読む
      d.proc.stdout?.on('data', () => { const m = d.out.stdout.match(/takt-dashboard: http:\/\/localhost:(\d+)\n/); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
      d.exited.then((r) => { clearTimeout(timer); reject(new Error('起動前に終了: ' + JSON.stringify({ ...r, ...d.out }))); });
    });
    return { ...d, port, base: 'http://127.0.0.1:' + port };
  } catch (e) {
    await stopDashboard(d);
    throw e;
  }
}

// 終了済みのプロセスでも exited は解決済みなので、待ち続けない
export async function stopDashboard(d) {
  if (!d) return;
  if (d.proc.exitCode === null && d.proc.signalCode === null) d.proc.kill('SIGTERM');
  await d.exited;
}

// 待つ上限。条件が満たされた時点で抜けるので、通るテストの所要時間は変わらない。
// 1.5 秒だと GitHub Actions の windows-latest で最初の描画が間に合わず落ちることがあった（1.9 秒かかった回がある）
const WAIT_TIMEOUT_MS = 10000;
export async function waitFor(cond, what, ms = WAIT_TIMEOUT_MS) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(what + ' を待ったがタイムアウト');
    await new Promise((r) => setTimeout(r, 10));
  }
}
