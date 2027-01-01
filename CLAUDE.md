# takt-dashboard

[TAKT](https://github.com/nrslib/takt) の run をブラウザで見張るローカル Web ダッシュボード。
ユーザー向けの説明・使い方は README.md（英語）と README.ja.md（日本語）を正とする。ここには開発時に守ることだけ書く。

## 構成

| パス | 内容 |
|---|---|
| `bin/takt-dashboard` | サーバー（Node.js）。拡張子なし・ESM。`/` では `bin/ui/index.html` の `<link>` と `<script src>` を `app.css` / `app.js` の中身に置き換えて 1枚の HTML にして返す（`pageHtml()`。配信のルートは `/` だけ） |
| `bin/ui/` | ブラウザ側。`index.html`（骨組み）・`app.css`・`app.js`。リクエストごとに読むので、`npm link` 中はブラウザのリロードで編集が反映される |
| `test/*.test.js` | `node:test` のテスト。`bin/takt-dashboard` を子プロセスで起動し、HTTP 応答と終了コードで確認する |
| `scripts/demo.js` | デモ（`npm run demo`）。仮の名前のリポジトリ・ゴール・タスク・run を一時ディレクトリに作り、それを読むダッシュボードを起動する（既定のポートは 7350。`--port` で変える）。npm のパッケージには入らない |
| `scripts/demo/` | デモの材料。ワークフロー（`feature.yaml`）・`runtime.yaml`・詳細を開く run のログ（`runs/`）と、そのログを takt の mock provider で作り直す `make-runs.js`（応答は `scenarios/`） |
| `docs/` | README 用のスクリーンショットと動画（`demo.gif`）のみ |
| `.coderabbit.yaml` | CodeRabbit の設定（日本語・assertive） |
| `eslint.config.js` | ESLint の設定（検査のみ。サーバー・テスト・`scripts/` は Node.js の ESM、`bin/ui/app.js` はブラウザのグローバルな script として読む） |
| `.github/workflows/ci.yml` | CI。push / PR ごとに `npm run lint` と `npm test` を ubuntu / windows / macos × Node 20 / 22 で回す |
| `.github/workflows/dismiss-stale-coderabbit-approval.yml` | PR に push されたら、CodeRabbit が古いコミットに出した Approved を取り消す（最新のコミットへの Approved は残す） |

`bin/takt-dashboard` と `bin/ui/app.js` の中は `// ---------- 見出し ----------` でセクション分けされている（サーバー: 設定 / run 探索 / 中断判定 / routing / タイムライン / レポート / tasks.yaml / state / タスクの一覧 / HTML / サーバー）。コードを足すときは該当セクションに入れる。

## 前提

**このダッシュボードは公開して配布するソフトウェアであり、実装者の環境専用ではない。** 設計・実装・テストのすべてで、実装者とは異なる環境のユーザーを前提に考える。

- ユーザーの環境は実装者と違う。takt のバージョン・設定（`~/.takt/runtime.yaml` / `config.yaml` の有無や内容）・ディレクトリ構成・OS・リポジトリの置き方・run の数や状態（失敗・中断・ログ欠損）は、実装者の手元と同じとは限らない
- 実装者の手元で動いたことを「正しい」の根拠にしない。想定どおりの入力だけでなく、設定ファイルが無い・形式が少し違う・run が壊れている場合も落ちずに動くことを確認する
- 実装者の手元のパス・リポジトリ名・設定値をコードや既定値に埋め込まない。環境依存の値はコマンドライン / 環境変数 / 設定ファイルから受け取る
- README は初見のユーザーが読む前提で書く。実装者だけが知っている前提や経緯を省略しない

## takt の用語（ログの読み方）

- **run**: takt の 1回の実行。`<root>/.takt/runs/<slug>/` に `meta.json`（status・currentStep・startTime など）・`logs/*.jsonl`（イベント）・`reports/*.md` が入る。`takt ui` から起動した run は `~/.takt/state/projects/<id>/runs/` にある
- **takt の設定ディレクトリ**: `~/.takt`。環境変数 `TAKT_CONFIG_DIR` があればそのディレクトリ（takt の `getGlobalConfigDir()` と同じ決め方。サーバーでは `TAKT_DIR`）。この文書の `~/.takt` はこれを指す。`path.join(HOME, '.takt')` を直接書かず `TAKT_DIR` を使う
- **step / iteration**: ワークフローのステップ（plan・implement など）と、run 全体で何個目の step の実行か（`plan#1` → `write_tests#2` → … と、step をまたいで通しで増える。`meta.json` の `currentIteration` も同じ数）。積み直した（requeue した）run では、1 に戻らず前の run の続きから数えることがある（takt 0.79.0 で確認。1 から数え直す run もある）ので、画面の「Nstep経過」はこの run の最初の `step_start` から数える（`stepCountOf()`）。タイムラインのキーは `step#iteration`
- **phase**: step の中の execute → report → judge。judge の結果は `phase_complete`（phaseName が judge）の `content` に一致した rule のラベル（`approved` / `needs_fix` など）、理由は `phase_judge_stage` の `response`（structured output の JSON）に入る
- **並列の子（sub）**: 並列ステップの子。イベントに provider / model が無いので、usage_events のログがあればそこから、無ければ run 開始時点の routing から引く（`ladder` / `pool` / `assignments` / `personas` のように設定から決まらないものは null）
- 読んでいるイベント種別: `step_start` / `step_complete` / `phase_start` / `phase_complete` / `phase_judge_stage`
- 「タスク」欄と、一覧の実行中の行のいまの step は `step_start` の `stack`（`[{ workflow, step, kind }, …]`。takt 0.79.0 で確認。入れ子のワークフローの step は 2つ目）から取る。`meta.json` の `currentStep` には最上位の step（`maintenance` なら `develop`）が入るため。`stack` の無い古いログは `step` の名前で探す
- `logs/` には `type` の無い jsonl（`*-usage-events.jsonl` など）も書かれる。イベントとして読むのは `type` が文字列の記録だけ。`*-usage-events.jsonl`（takt の `logging.usage_events` が有効なときだけ書かれる）は、並列の子の実際の provider / model として別に読む
- 対応している形式は takt **0.74.0**・**0.75.0**・**0.76.1**・**0.77.0**・**0.78.0**・**0.79.0**・**0.82.0** で確認したもの（実際の run のログで確認。0.77.0・0.78.0 は完了した run だけ、0.79.0 は実行中の run だけ。0.82.0 は完了・失敗・中断・中止の run。0.78.0 の失敗・provider の切替は mock provider の run で確認）。ゴール（`goal.json`。一覧と run の詳細で読む）は、takt **0.79.0** のコードと、**0.79.0**・**0.82.0** の実際のファイルで確認した形。ワークスペース（`workspace.json`）・`tasks.yaml` の `goal_id` は、takt **0.79.0** のコードで確認した形（実際のファイルでは未確認）。リモートワーカーの run（`.takt/runs/remote-<uuid>/`）と、そのタスク（`worktree_path` が無く `run_slug` がある）は、takt **0.83.0** の実際のファイル（完了した run と、止まってやり直された run）で確認した形。やり直しの元の run（`source_run_slug`）も同じファイルで確認した。`source_run_slug` が消えるやり直しは、takt **0.83.0** のコードだけで確認した（実際のファイルでは未確認）。止まったリモートのrunの`meta.json`が`running`のまま残ることは、takt **0.83.0**の実際のファイルで、タスクを`tasks.yaml`から消す処理があることは、takt **0.83.0**のコードで確認した（どちらもIssue #106の記載による）。そのため、`tasks.yaml`を読めて（タスクが1件以上あるか、中身が`tasks: []`）、対応するタスクが無いリモートのrunは中断にし、タイトルは`meta.json`の`task`の1行目から取る。実行したワーカー（`tasks.yaml` の `worker_name`。`builtin` は手元のマシン）は、takt **0.83.0** のコードと、実際のファイル（Issue #95 の記載による）で確認した形。待機中に戻したタスクに前回の `worker_name` が残ることは、takt **0.83.0** のコードだけで確認した（実際のファイルでは未確認）。takt 側の形式は実験的機能で予告なく変わる。形式に依存する箇所を直したときは README の「注意」のバージョンも見直す

## 設計方針（変えない）

- **依存ライブラリなし。** Node.js 標準ライブラリだけで動かす（`package.json` に dependencies を足さない）。yaml（`config.yaml` / `runtime.yaml` / `tasks.yaml`）も自前の簡易パースで読む
- **ビルドしない。** ブラウザ側は `bin/ui/` の素の HTML / CSS / JS をサーバーが読んで返すだけで、バンドラや変換は入れない
- **読むだけ。** takt 本体の `~/.takt/` には書き込まない。ダッシュボード自身のデータは `~/.config/takt-dashboard/` に置く
- **ローカル専用。** `127.0.0.1` にだけ bind する。認証はない。例外は、`--allow-host`・`TAKT_DASHBOARD_ALLOW_HOST`・`config.yaml`の`allow_host`で許可したホスト名の中継（`tailscale serve`など）だけ。このときもbindは`127.0.0.1`のままにし、`Host`が指定と完全に一致した要求にだけ応答する（`*`のような、まとめて許可する書き方は受け付けない）
- **run 開始時点の設定を使う。** 並列の子の provider / model は run ごとに `routing/<run slug>.json` に保存し、以後 yaml を変えても過去の表示を変えない
- **`?run=` で指定した run が無いときに別の run へフォールバックしない。** `runNotFound` を返し、URL と表示を食い違わせない
- ハンドラ内の例外でプロセスを落とさない（500 を返す）

## 画面（`bin/ui/`）の前提

- ページは2つ。`/` はタスクの一覧（`/api/tasks`。`tickTasks()`）、`/?run=` と `<run_dir>` で起動したときの `/` は run の詳細（`/api/state`。`tick()`）。どちらかは読み込み時に1回だけ決める（`isListPage`）
  - 一覧のヘッダーの run のプルダウンは、開いたときに `/api/state` を1回だけ取って作る（`loadListRuns()`）。`/api/state` は最新の run の詳細まで読むので、`tickTasks()` には足さない。取得に失敗したときだけ、取れるまで `tickTasks()` から取り直す（失敗が続いても、run の詳細のページが 2秒ごとに取るのと同じ負荷で済む）
  - run の詳細のページは `/api/tasks` を取らない（ヘッダーは一覧と同じ並びだが、絞り込みは一覧のタブの中にだけある）
  - run の詳細の「タスク」の枠の、タイトルの下に並ぶ丸い枠（`.chip`）の「マネージャー」は、`/api/state` の `manager`（`{ kind, key, name }`。一覧のマネージャーと同じ形。ゴールに含まれないタスクの run では null）から作り、一覧のそのタブの URL（`listUrl(mgrTab(manager), 'all')`）へのリンクにする。`<run_dir>` で起動したとき（`isFixedRun`）は出さない
  - マネージャーの決め方（ワークスペースごと。入っていないリポジトリはリポジトリごと）は、サーバーの `managerOf()` の 1か所だけ。一覧（`taskList()`）と run の詳細（`state()`）の両方がこれを呼ぶ
  - 再開した run の前の run の決め方は、サーバーの `resumedFromOf()` の 1か所だけ。一覧と run の詳細の両方がこれを呼ぶ。`source_run_slug` の run が無いときに別の run で代えない（違う run を前の run に見せないため）
- 一覧は、左のタブ（「全体」・マネージャーごと・「バラ」）と、選んだタブの中身（1行に 1タスク）。選んだタブ（`listTab`）と絞り込み（`listFilter`）は URL の `?tab=`・`?filter=` に書く（`listUrl()`）
  - 並び順・たたみ方・タブと「全体」の表の件数は、`/api/tasks` の応答から画面側で作る（`sortTasks()`・`goalRows()`・`looseRows()`・`tabSummaries()`）。サーバーの応答の並びは変えない
  - 「全体」の「失敗」と「中断」の欄は、`tabSummaries()` が表の同じ名前の件数に使う行を表示する。失敗の種類はサーバーが判定し、`/api/tasks` で種類と失敗 step を返す。各タブの失敗行は、分かる範囲で種類・step・次にすることを表示する
  - やり直したタスクの前の run（`isOldRun`）は、タブ・「全体」の表・絞り込み（`filterCounts()`）のどの件数にも入れない。行は、たたんだ中から開ける
  - 左のタブの長い名前は、真ん中を「…」で省略する。名前を前半（`.th`）と末尾の 8文字（`.tt`。縮めない）に分けて描き（`tabNameHtml()`）、描いた後と幅が変わったときに、前半を入る文字数まで縮めて「…」を付ける（`fitTabNames()`）。`text-overflow` の「…」は文字の切れ目で切るので、日本語の名前では「…」の後ろにすき間が残るため。全文の吹き出し（タブの `data-tip`）は、名前を切ったとき（`.th` の `data-cut`）だけ出す（`tipElOf()`）。読み上げる名前は `aria-label` で全文にする
  - 幅が 720px 以下のときの配置は `app.css` の `@media` だけで切り替える（`app.js` では幅を見ない）
- run の詳細も、幅が 720px 以下のときは `app.css` の `@media` で枠を縦に1列で並べる。上段の高さ（`TL_H`）は「タイムライン」にだけ効き、「タスク」は中身の高さになる
- **2秒ごとに応答を取り、前回と違えば画面全体を描き直す**（`tick()` / `tickTasks()`）。UI を足すときは、2秒後の再描画で消えないか・守る仕組みが要るかを考える。選択中の run は `selGen`（選択の世代番号）で古い応答を捨て、スクロール位置は `restoreScroll` で戻している
- `app.js` は `index.html` の `onclick` から呼ぶ関数があるので、モジュールではなくグローバルな script として読まれる（ESLint の設定もそれに合わせている）
- `app.css` も「既存のスタイルを勝手に変えない」の対象。見た目が変わる変更は、手を動かす前にユーザーに確認する
- `?demo=1` を付けると `demoize()`（一覧では `demoizeList()`）がリポジトリ名・タスク名・ブランチなどをサンプル値に置き換える。実名を写さないためのもの。
  - マネージャーの名前とタブの値は `demoManager()`、一覧のリポジトリ名は `demoRepoName()` で、実名（リポジトリ名・ワークスペースの id）から決める。run の詳細の「マネージャー」と一覧で同じ値にするため（詳細は `/api/tasks` を取らず、一覧の並びが分からないので、並びの番号では名付けない）
- README のスクリーンショット・動画は `npm run demo` の画面で撮る（名前がすべて仮の値なので `?demo=1` は要らず、タスクの行を押して run の詳細へ移れる）

## 開発

- 実装は takt で行うのが望ましい

```bash
npm link                     # takt-dashboard コマンドが clone 先を指す
npm install                  # テストと ESLint 用（実行時の依存は無い）
npm test                     # node --test（引数なし。test/ 配下を既定の探索で実行。glob を書かないのは Windows の npm スクリプトも Node 20 の test runner も展開しないため）
npm run lint                 # ESLint（検査のみ）
npm run demo                 # デモ（README のスクリーンショット・動画用。Ctrl+C で止めると一時ディレクトリを消す）
```

- `engines.node >= 20` は実行時の要件。開発ツールの ESLint 10 は Node.js 20.19 以上 / 22.13 以上 / 24 以上が必要（21・23 は対象外）なので、手元の Node が古いと `npm install` が失敗することがある
- `node:test` を使うので別のテストランナーは入れない
- デモの「Issue #43」は実行中の run で、起動してから残りのイベントを 6秒ごとに書き足す（約3分で完了になる）。動画を撮るときは起動してすぐ撮る。
- デモの run のログ（`scripts/demo/runs/`）を変えるときは、`scripts/demo/scenarios/` の応答か `feature.yaml` を直して `node scripts/demo/make-runs.js` で作り直す（PATH に takt が要る。macOS / Linux で実行する）
- **push 前にローカルで `npm run lint` と `npm test` を通す。** CI（GitHub Actions）でも同じものが回るが、CI 待ちで直すのではなく手元で通してから push する
- ESLint は検査だけで、formatter は無い。シングルクォート・セミコロンあり・1行に詰める既存の書き方に揃える。ESLint の指摘を黙らせるルール追加は、既存の書き方を守るために必要な場合だけにする（既存の `allowEmptyCatch` / `no-regex-spaces` / `ignoreRestSiblings` がその例）
- テストは実環境の `~/.takt` / `~/.config/takt-dashboard` を読まないよう、`HOME`（Windows では `os.homedir()` が見る `USERPROFILE` も）と cwd を一時ディレクトリにし、`TAKT_CONFIG_DIR` を外して起動する（起動・停止は `test/helpers.js` の `startDashboard` / `stopDashboard` を使う。`--port 0` で起動し、起動メッセージから実際のポートを読む）
- テストで run を作るときは `<root>/.takt/runs/<slug>/` に `meta.json` を置く（必須はこれだけ）。`logs/*.jsonl`・`reports/*.md` はそのテストで使う場合だけ作る
- 手元に無い状況（失敗・レート上限による provider の切替・設定の書き方の違い）の本物のログは、takt の mock provider で作れる。LLM を呼ばず、ログは takt のエンジンが書く
  - 一時ディレクトリを `HOME`（Windows では `USERPROFILE` も）にし、`TAKT_CONFIG_DIR` をその下の `.takt` にして、そこの `runtime.yaml` の profile の provider を `mock` にする（実環境の `~/.takt` を読ませず、書き換えない）。takt 0.78.0 では `runtime.yaml` の先頭に `version: 1` が無いと読み込みエラーになる
    - takt は `TAKT_CONFIG_DIR` があれば `~/.takt` の代わりにそこを読む（takt 0.74.0 の `dist/infra/config/paths.js` の `getGlobalConfigDir`）。ダッシュボードは `~/.takt` を読むので、両方を同じ場所にそろえる
    - 環境変数 `TAKT_PROVIDER` / `TAKT_MODEL` は外しておく。設定されていると `runtime.yaml` の割り当てより優先され、step ごとの割り当てもすべてその値になる（takt 0.74.0 の mock の run で確認）
  - 一時の git リポジトリで `takt -w <workflow> -t <タスク> --pipeline --skip-git -q` を実行する。並列の子の確認には組み込みの `compound-eye`（子 `eye1` / `eye2`）が使える
  - 応答は環境変数 `TAKT_MOCK_SCENARIO` に渡す JSON ファイルのパス（中身は `[{ persona, status, content, structured_output }]` の配列。takt 0.77.0 で確認。JSON の文字列を直接渡すと `Scenario file not found` になる）で決める。judge は persona `conductor` で呼ばれる（`compound-eye` で確認）ので、`structured_output: { "step": 1, "reason": "…" }` で rule 1 に一致させる（無いと `rule_no_match` で失敗する）
  - provider の切替は、`config.yaml` に `rate_limit_fallback.switch_chain` を書き、シナリオで `status: "rate_limited"` を返すと起きる

## コードの書き方

- コメント・テスト名・コミットメッセージ・UI 文言は日本語
- コメントには「何をするか」ではなく「なぜそうするか」（takt のどの挙動に合わせたか等）を書く。既存の書き方に揃える
- boolean は `is` / `has` 始まりの肯定形（例: `isRunMissing`）

## README

- `README.md`（英語。npm のパッケージページに出る）と `README.ja.md`（日本語）の 2ファイル。見出し構成は同じにし、冒頭で互いにリンクする。挙動・オプション・設定ファイルを変えたら**両方**を更新する
- 画面の文言は日本語だけなので、`README.md` では画面の文言をそのまま引用し、英訳を添える
- 画面の文言を README や Issue / PR に書くときは、`bin/takt-dashboard` の実際の文言を確認してから書く

## コミット・PR

- コミットメッセージは `fix:` / `feat:` / `docs:` / `chore:` + 日本語の説明。1行目だけで「何を・なぜ」が分かるようにする（例: `fix: 127.0.0.1 にだけ bind する（README の「ローカル専用」の記述どおりに）`）
- `main` への直接 push はしない。PR を経由する
