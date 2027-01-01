// 実行: node --test test/host-check.test.js
// Host ヘッダーの検証（Issue #1 の指摘 3。DNS rebinding の予防策）と、許可するホスト名を足すオプション（Issue #105）。
// bin/takt-dashboard を子プロセスで起動し、HTTP の応答で確認する。HOME と cwd は一時ディレクトリにして、実環境の ~/.takt や ~/.config/takt-dashboard を読ませない
// fetch は Host ヘッダーを上書きできないので、node:http の request で headers.host を指定して送る。接続先は常に 127.0.0.1（listen 先）で、変えるのは Host ヘッダーだけ
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { startDashboard, stopDashboard } from './helpers.js';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'takt-dashboard-test-')));
const HOME = path.join(ROOT, 'home');
const REPO = path.join(ROOT, 'repo');
const RUN = path.join(REPO, '.takt', 'runs', '20261029-100000-host');
const REPORT = 'host-check の plan レポート\n';

// 7331（既定ポート）に当たったら取り直す。既定ポートと同じだと「ポートを 7331 で固定した誤実装」を区別できない
async function startServer() {
  for (;;) {
    const s = await launchServer();
    if (s.port !== 7331) return s;
    await stopServer(s);
  }
}
const launchServer = () => startDashboard({ cwd: REPO, home: HOME });
const stopServer = stopDashboard;

// hostがnullのときはHostヘッダーを付けずに送る。空文字のときは、Nodeが未指定とみなして既定のHostを補わないよう、setHost: falseで空のまま送る
function get(requestPath, host, port = server.port) {
  return new Promise((resolve, reject) => {
    const opts = { host: '127.0.0.1', port, path: requestPath, method: 'GET', agent: false, setHost: false };
    if (host !== null) opts.headers = { host };
    const req = http.request(opts, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function assertForbidden(res) {
  assert.equal(res.status, 403);
  assert.equal(res.type, 'text/plain; charset=utf-8');
  assert.equal(res.body, 'forbidden');
}

let server;

before(async () => {
  fs.mkdirSync(HOME, { recursive: true });
  fs.mkdirSync(path.join(RUN, 'reports'), { recursive: true });
  // workflow は入れない（maxStepsFor が PATH 上の takt を探しに行かないように）
  fs.writeFileSync(path.join(RUN, 'meta.json'), JSON.stringify({ status: 'completed', runSlug: '20261029-100000-host', currentStep: 'plan', startTime: '2026-10-29T10:00:00.000Z', updatedAt: '2026-10-29T10:00:00.000Z' }));
  fs.writeFileSync(path.join(RUN, 'reports', 'plan.md'), REPORT);
  server = await startServer();
});

after(async () => {
  await stopServer(server);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('C-HOST-DENY: Host: evil.example は 403 forbidden', async () => {
  assertForbidden(await get('/api/state', 'evil.example'));
});

test('C-HOST-DENY: Host: evil.example:<PORT> は 403 forbidden', async () => {
  assertForbidden(await get('/api/state', 'evil.example:' + server.port));
});

test('C-HOST-DENY: 偽の Host はすべてのエンドポイントで 403 forbidden', async () => {
  const host = 'evil.example:' + server.port;
  for (const p of ['/api/state', '/api/report?p=plan.md', '/', '/takt-logo.svg']) {
    assertForbidden(await get(p, host));
  }
});

test('C-HOST-DENY: 許可名を前方・後方に含むだけの Host は 403 forbidden（完全一致で判定する）', async () => {
  for (const host of ['localhost.evil.example:' + server.port, 'evil-localhost:' + server.port, '127.0.0.1.evil.example', 'localhost:' + server.port + '.evil.example']) {
    assertForbidden(await get('/api/state', host));
  }
});

test('C-HOST-DENY: 許可名でも listen していないポートの Host は 403 forbidden', async () => {
  for (const host of ['localhost:7331', '127.0.0.1:' + (server.port + 1), '[::1]:1']) {
    assertForbidden(await get('/api/state', host));
  }
});

test('C-HOST-MISSING: Host ヘッダーが無い要求は 403 forbidden', async () => {
  assertForbidden(await get('/api/state', null));
});

test('C-HOST-ALLOW: localhost:<PORT>・127.0.0.1:<PORT>・[::1]:<PORT> は 200', async () => {
  for (const host of ['localhost:' + server.port, '127.0.0.1:' + server.port, '[::1]:' + server.port]) {
    const res = await get('/api/state', host);
    assert.equal(res.status, 200, host);
    assert.equal(res.type, 'application/json', host);
    assert.equal(JSON.parse(res.body).active.runDir, RUN, host);
  }
});

test('C-HOST-ALLOW: ポート無しの localhost・127.0.0.1・[::1] は 200', async () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const res = await get('/api/state', host);
    assert.equal(res.status, 200, host);
  }
});

test('C-HOST-ALLOW: Host の大文字小文字は区別しない', async () => {
  for (const host of ['LOCALHOST:' + server.port, 'LocalHost']) {
    const res = await get('/api/state', host);
    assert.equal(res.status, 200, host);
  }
});

test('C-HOST-ALLOW: --port 0 では OS が選んだ実際のポートを許可し、:0 は許可しない', async () => {
  const s = await launchServer();
  try {
    assert.notEqual(s.port, 0);
    assert.notEqual(s.port, 7331); // --port 0 が既定ポートに読み替えられていないこと
    assert.equal((await get('/api/state', 'localhost:' + s.port, s.port)).status, 200);
    assertForbidden(await get('/api/state', 'localhost:0', s.port));
  } finally {
    await stopServer(s);
  }
});

test('K-NORMAL: 許可された Host ではレポート・HTML も従来どおり返る', async () => {
  const host = 'localhost:' + server.port;
  const report = await get('/api/report?p=plan.md', host);
  assert.equal(report.status, 200);
  assert.equal(report.type, 'text/plain; charset=utf-8');
  assert.equal(report.body, REPORT);
  const html = await get('/', host);
  assert.equal(html.status, 200);
  assert.equal(html.type, 'text/html; charset=utf-8');
});

// ---------- 許可するホスト名を足すオプション（--allow-host / TAKT_DASHBOARD_ALLOW_HOST / config.yamlのallow_host） ----------
// 指定を変えて起動し、終わったら必ず止める。configはconfig.yamlの中身で、渡したときだけ専用のHOMEに書く（ほかのテストのHOMEに設定を残さないため）
async function withServer({ args, env, config }, fn) {
  let home = HOME;
  if (config !== undefined) {
    home = fs.mkdtempSync(path.join(ROOT, 'home-cfg-'));
    fs.mkdirSync(path.join(home, '.config', 'takt-dashboard'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'takt-dashboard', 'config.yaml'), config);
  }
  const s = await startDashboard({ cwd: REPO, home, args, env });
  try { await fn(s); } finally { await stopDashboard(s); }
}
async function assertHosts(s, { allowed = [], denied = [] }) {
  for (const host of allowed) assert.equal((await get('/api/state', host, s.port)).status, 200, '許可する: ' + host);
  for (const host of denied) {
    const res = await get('/api/state', host, s.port);
    assert.deepEqual([res.status, res.body], [403, 'forbidden'], '許可しない: ' + (host ?? '（Host ヘッダー無し）'));
  }
}

test('許可するホスト名: 指定した名前の Host には、画面・/api/state・/api/tasks・/api/report のどれも応答する', async () => {
  await withServer({ args: ['--allow-host', 'pc.tail.example'] }, async (s) => {
    for (const p of ['/', '/api/state', '/api/tasks', '/api/report?p=plan.md']) {
      assert.equal((await get(p, 'pc.tail.example', s.port)).status, 200, p);
    }
    assert.equal((await get('/api/report?p=plan.md', 'pc.tail.example', s.port)).body, REPORT);
  });
});

test('許可するホスト名: 指定した側と Host のどちらの大文字・小文字も区別しない', async () => {
  await withServer({ args: ['--allow-host', 'PC.Tail.example'] }, (s) => assertHosts(s, { allowed: ['pc.tail.example', 'PC.Tail.example', 'pc.TAIL.EXAMPLE'] }));
});

test('許可するホスト名: 指定していない名前と、指定した名前を一部に含むだけの名前は 403 forbidden', async () => {
  await withServer({ args: ['--allow-host', 'pc.tail.example'] }, (s) => assertHosts(s, {
    allowed: ['pc.tail.example'],
    denied: ['evil.example', 'xpc.tail.example', 'pc.tail.examplex', 'pc.tail.example.evil.example', 'sub.pc.tail.example', 'tail.example', 'pcxtail.example', null],
  }));
});

test('許可するホスト名: ポートの有無や番号が指定と違う Host は 403 forbidden（待ち受けのポートも自動では足さない）', async () => {
  await withServer({ args: ['--allow-host', 'pc.tail.example,b.example:8443'] }, (s) => assertHosts(s, {
    allowed: ['pc.tail.example', 'b.example:8443'],
    denied: ['pc.tail.example:' + s.port, 'pc.tail.example:443', 'pc.tail.example:8443', 'b.example', 'b.example:8444', 'b.example:' + s.port],
  }));
});

test('許可するホスト名: 環境変数 TAKT_DASHBOARD_ALLOW_HOST でも、カンマ区切りとポート付きで指定できる', async () => {
  await withServer({ env: { TAKT_DASHBOARD_ALLOW_HOST: 'a.example, b.example:8443' } }, (s) => assertHosts(s, { allowed: ['a.example', 'b.example:8443'], denied: ['b.example'] }));
});

for (const [form, config] of [
  ['引用符なし', 'allow_host: a.example, b.example:8443\n'],
  ['二重引用符と行末コメント', 'allow_host: "a.example, b.example:8443" # スマホ用\n'],
  ['単引用符', "allow_host: 'a.example, b.example:8443'\n"],
  ['改行が CRLF', 'port: 7331\r\nallow_host: a.example, b.example:8443\r\n'],
  ['リスト', 'roots:\n  - /nonexistent\nallow_host:\n  - a.example # スマホ用\n  - "b.example:8443"\nport: 7331\n'],
  ['字下げなしのリスト', 'roots:\n- /nonexistent\nallow_host:\n- a.example # スマホ用\n- "b.example:8443"\n---\n'],
  ['空の項目があるリスト', 'allow_host:\n- a.example\n-\n- ""\n  -\n- "b.example:8443"\n'],
]) {
  test('許可するホスト名: config.yaml の allow_host でも、カンマ区切りとポート付きで指定できる（' + form + '）', async () => {
    await withServer({ config }, (s) => assertHosts(s, { allowed: ['a.example', 'b.example:8443'], denied: ['b.example'] }));
  });
}

test('許可するホスト名: config.yaml のコメントの中の名前と、余分なカンマの空の項目は許可しない', async () => {
  await withServer({ config: '# allow_host: d.example\nallow_host: a.example,, # ,c.example\n' }, (s) => assertHosts(s, { allowed: ['a.example'], denied: ['c.example', 'd.example', '', null] }));
});

test('許可するホスト名: コマンドラインの指定があれば、環境変数と config.yaml の名前は許可しない', async () => {
  await withServer({ args: ['--allow-host', 'arg.example'], env: { TAKT_DASHBOARD_ALLOW_HOST: 'env.example' }, config: 'allow_host: cfg.example\n' },
    (s) => assertHosts(s, { allowed: ['arg.example'], denied: ['env.example', 'cfg.example'] }));
});

test('許可するホスト名: 環境変数の指定があれば、config.yaml の名前は許可しない', async () => {
  await withServer({ env: { TAKT_DASHBOARD_ALLOW_HOST: 'env.example' }, config: 'allow_host: cfg.example\n' },
    (s) => assertHosts(s, { allowed: ['env.example'], denied: ['cfg.example'] }));
});

test('許可するホスト名: 空の指定やカンマだけの指定では、空の Host も Host ヘッダーの無い要求も許可しない', async () => {
  for (const spec of ['', ' , ,']) {
    await withServer({ env: { TAKT_DASHBOARD_ALLOW_HOST: spec } }, (s) => assertHosts(s, { allowed: ['localhost'], denied: ['', null, 'evil.example'] }));
  }
});

test('許可するホスト名: * を含む項目はどの名前も許可せず、並べて書いた正しい名前だけを許可する', async () => {
  await withServer({ args: ['--allow-host', '*,*.ts.net,*:8443,a.example'] }, (s) => assertHosts(s, {
    allowed: ['a.example'],
    denied: ['pc.ts.net', 'ts.net', 'evil.example', 'evil.example:8443', '*', '*.ts.net', '*:8443', null],
  }));
});

test('許可するホスト名: Host と一致しない書き方の項目は、無視したことを知らせる。正しい項目だけなら何も出さない', async () => {
  const stderrOf = async (options) => {
    let server;
    await withServer(options, async (s) => { server = s; await assertHosts(s, { allowed: ['localhost'], denied: ['pc.tail.example'] }); });
    return server.out.stderr; // 止めた後に読む（それまでに、出力がすべて届いているため）
  };
  for (const spec of ['*.tail.example', 'https://pc.tail.example/', '"pc.tail.example"', '[pc.tail.example']) {
    const err = await stderrOf({ args: ['--allow-host', spec] });
    assert.ok(err.includes('無視します') && err.includes(spec), spec + ' → ' + err);
  }
  assert.equal(await stderrOf({ args: ['--allow-host', 'a.example,b.example:8443,[fd7a::1]:8443'] }), '');
});

test('許可するホスト名: 指定しても localhost・127.0.0.1・[::1] は今までどおり開ける', async () => {
  await withServer({ args: ['--allow-host', 'pc.tail.example'] }, (s) => assertHosts(s, {
    allowed: ['localhost', '127.0.0.1', '[::1]'].flatMap((h) => [h, h + ':' + s.port]),
  }));
});

test('許可するホスト名: 指定しても 127.0.0.1 以外のアドレスでは待ち受けない', async (t) => {
  const address = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address;
  if (!address) { t.skip('ループバック以外の IPv4 アドレスが無い'); return; }
  await withServer({ args: ['--allow-host', address + ',pc.tail.example'] }, async (s) => {
    // ファイアウォールが応答せずに捨てる環境では、拒否ではなくタイムアウトになる。どちらも「つながらない」とみなす
    const isConnected = await new Promise((resolve) => {
      const socket = net.connect({ host: address, port: s.port });
      const finish = (v) => { socket.destroy(); resolve(v); };
      socket.setTimeout(2000, () => finish(false));
      socket.once('connect', () => finish(true));
      socket.once('error', () => finish(false));
    });
    assert.equal(isConnected, false, address + ':' + s.port);
  });
});
