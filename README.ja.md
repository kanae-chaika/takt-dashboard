# takt-dashboard

[English](README.md) | **日本語**

[TAKT](https://github.com/nrslib/takt) の run をブラウザで見張るローカルダッシュボードです。
依存ライブラリなし（Node.js 標準ライブラリのみ）で動きます。
TAKT の公式ツールではなく、TAKT プロジェクトとは関係のない非公式のツールです。

![タスクの一覧: 左にマネージャーのタスク、右にバラのタスク](docs/screenshot-task-list.png)

![完了した run: plan → write_tests → implement → 並列レビュー → 裁定 → final-gate](docs/screenshot-completed.png)

![失敗した run: レビュー → 裁定 → 修正ループを 2周したあと、裁定ステップで失敗](docs/screenshot-failed.png)

## 5分で試す

前提: Node.js 20 以上と、[TAKT](https://github.com/nrslib/takt) を使っているリポジトリ。

```bash
npm install -g takt-dashboard   # 1. インストール
cd /path/to/your-repo            # 2. takt を使っているリポジトリへ
takt-dashboard                   # 3. 起動
```

ブラウザで http://localhost:7331 を開くと、そのリポジトリのタスクが一覧で見えます。タスクも run もまだ無いときは「takt のタスクが見つかりません」と出ます。タイルを押すと、その run の詳細が開きます。オプションや設定は「使い方」を見てください。

## できること

- **タスクの一覧**: `/` を開くと、見つかったすべてのタスクと run をタイルで並べる。待機中のタスクも出る。タイルを押すと run の詳細（`/?run=<run_dir>`）が開く。詳細からは、ヘッダーのロゴで一覧に戻る。
  - 左の「マネージャーのタスク」は、takt のゴールに属するタスク。マネージャー（takt のワークスペースごと。ワークスペースに入っていないリポジトリは、リポジトリごと）→ ゴール → タスクの入れ子で出す。右の「バラのタスク」は、それ以外のタスクと run。
  - 見出しの「マネージャーのタスク」「バラのタスク」を押すと、その欄だけを出す。このときは隠した欄の見出しと「両方を表示」も並ぶ。隠した欄の見出しを押すとそちらに切り替わり、「両方を表示」か、出している欄の見出しを押すと、両方の表示に戻る。
  - タイルは、待機中（追加が新しい順）→ 実行中（開始が新しい順）→ 終わったもの（失敗・中断と完了を分けずに、終わった時刻が新しい順）に並ぶ。ゴールの中もバラも同じ。
  - マネージャーは、実行中のタスクがあるもの → 終わっていない（「完了」でない）ゴールがあるもの → ゴールが全部「完了」のもの、の順に並ぶ。同じ中では、一番新しいゴールの作成日時が新しい順。
  - ヘッダーの「すべて」「待機中」「実行中」「失敗」「完了」で絞り込む。「失敗」には、中断した run と、`exceeded`・`pr_failed`・`aborted` も入る。件数は、たたんだ分も含めた全体の数。選んだ絞り込みは URL（`/?filter=failed` など）に入る。
  - run の詳細のヘッダーにも同じボタンが出る。押すと、その絞り込みで一覧を開く。詳細のページの件数は、ページを開いたときの数。`<run_dir>` を指定して起動したときは出ない（`/` が一覧ではなくその run の詳細になるため）。
  - 終わったタスクが多いときは、終わった時刻が新しいもの（ゴールの中は 3件、バラは 20件）だけを出し、残りを「ほか N件を表示」「すべて表示（ほか N件）」にたたむ。終わったゴール（完了したゴールと中止したゴール）は「終了したゴール N件」にたたむ（実行中のタスクがあるゴールは、終わっていてもたたまない）。開くと、終わったゴールは終わっていないゴールの右に同じ並びで続き、マネージャーの枠はその数ぶん（カラムに入る数まで）横に広がる。やり直したタスクの前の run も、たたんだ分に入る。開いたものは「閉じる」でたためる。ほかの絞り込みに移ったときも、たたんだ状態に戻る。
  - ゴールの目的とタイルのタイトルは、カーソルを置くと全文を吹き出しで出す。吹き出しは画面に入る高さまで（ゴールの目的は 16行まで）で打ち切る。ゴールの目的を押す（Enter でも）と、全文を表示窓で読める。タイルのタイトルの全文は、押して開く run の詳細の「タスクキュー」に出る。
  - ヘッダーの run のプルダウンから選ぶと、その run の詳細を開く（run の詳細のヘッダーにあるものと同じ）。run の一覧は、ページを開いたときに読む。開いた後に始まった run は、ページを読み込み直すと出る。
  - プルダウンの選択肢は、タイトル（長いものは 30字で切る）と開始日時。
  - `<run_dir>` を指定して起動したときは、一覧ではなく、その run の詳細を開く。このときは、ロゴを押しても一覧ではなく、同じ run の詳細が開く。
- **タイムライン**: ステップの開始・完了を時刻順に。並列ステップは子ごとに木にして、execute / report / judge の終了時刻を並べる。
- **判定結果**: 各ステップ・子の judge 結果（`approved` / `needs_fix` / 一致した rule 名）を行に表示。クリックで judge の理由（structured output の reason）を開く。
- **実行経路**: 公式 Web UI の実行経路に似たカード + ポート + 曲線の図。並列は枠の中に子を縦に並べ、リトライは枠が 2つ並ぶ。
  - 判定のあるカードをクリックすると judge の理由を開く。下に「判定」とその step のレポートの名前が並び、押すと同じ画面でレポートに切り替わる（「判定」で判定に戻る）。タイムラインの判定のボタンから開いたときも同じ。
  - 判定が無くレポートだけあるカードは、クリックで最初のレポートを開き、下にその step のレポートの名前を並べる。
- **レート上限・リトライ**: `rate_limited` で中断 → リトライした経緯と、provider の切替（`codex/gpt-5 → claude/sonnet`）を開始行に表示。
- **中断・失敗**: プロセスが落ちて `running` のまま残った run を「中断」と判定し、どのステップで止まったかを終了行に出す。失敗は理由（`rule_no_match` など）と judge のエラーログ付き。
- **step の進み具合**: 「タスク」の欄の「step」の行に、いまの step の名前と、run 全体で何個目の step を実行しているか（「peer-review · 11step経過」）を出す。完了した run は「11stepで完了」。
  - その下のバーは、ワークフローの step を yaml の順に並べる。通った step は緑、いまの step は黄、止まった step は赤（失敗）か橙（中断）。前の step に戻ったときは、戻った先から一番先まで進んだ step までが黄になる。
  - 一度も通らずに先へ進んだ step（うまく進まなかったときだけ通る `replan` など）は、バーから外す。後で通ったときは戻る。完了した run では、通らなかった step を全部外す。ただし、通った step がログから1つも分からない run（ログが無いなど）では、どの step も外さない。
- **run とタスクの状態**: 「タスク」の欄の「run」の行に、run の状態のバッジと、完了した run では最終の判定を出す。`tasks.yaml` のタスクの状態が run の状態と違うときだけ、その下に「タスク」の行を足し、タスクの状態と失敗の理由（`failure.error` の1行目）を出す。
  - 例: run は `completed` でも、後始末（コミット・push・PR の作成）で失敗したタスクは「タスク」の行に `failed` や `pr_failed` と理由が出る。
  - 状態が同じとき、`tasks.yaml` にこの run のタスクが無いときは「タスク」の行を出さない。
  - 同じ worktree で再実行した後に古い run を開いたときも出さない（`tasks.yaml` のタスクは、新しい run のものに書き換わっているため）。
- **provider / model**: 並列の子はイベントに provider が無いので、takt の usage_events のログがあればそこから、無ければ run 開始時点の `~/.takt/runtime.yaml`（または `config.yaml`）から引く（詳しくは「過去の run の provider / model を正しく出すために」）。run ごとに結果を保存するので、後から yaml を変えても過去の表示は変わらない。
  - takt 本体と同じく `targets.steps` → `targets.tags` → `defaults` の順で引く。step の tag は workflow yaml の step の `tags:` から取り、これも run ごとに保存する。
- **レポート**: run の `reports/*.md` をステップに紐づけて一覧。クリックで本文を表示。本文は Markdown のプレビューで開き、「プレビュー」「元のテキスト」のボタンで元のテキストと切り替えられる。プレビューに表示の幅からはみ出す表があれば、一番広い表が収まる幅まで（画面の幅を上限に）表示を広げる。
- **リポジトリ・Issue・PR のリンク**: 「タスク」の「リポジトリ」「Issue」「PR」をリンクにする。「PR」の行は、takt が PR を作った run と、PR をレビューした run（タスクに `pr_number` がある、またはタスク文に `PR #19` のような番号がある）に出る。
  - 「Issue」の行には、タスクの `issue:` の番号を先頭に、タスク文の `Issue #50` の形の番号を、重複を除いて後ろに並べる。`#50` だけの番号は Issue として出さない。
  - リンク先は、takt が `tasks.yaml` に書く `pr_url`（PR を作ったタスクにだけある）から決める。`.git/config` は読まない。
  - そのリポジトリの `tasks.yaml` に `pr_url` が 1件も無い間は、番号を文字のまま出す。Issue・レビューした PR・リポジトリのリンクを組み立てるのは `github.com` の PR のときだけ。
- 複数リポジトリ・worktree の run をまとめて一覧。2秒ごとに自動更新。

## 使い方

```bash
npm install -g takt-dashboard   # takt-dashboard コマンドが入る（依存パッケージなし）

cd /path/to/your-repo    # takt を使っているリポジトリで
takt-dashboard           # → http://localhost:7331
```

公開版ではなく開発版（`main` ブランチ）を入れる場合は、`npm install -g github:kanae-chaika/takt-dashboard` を使います。

リポジトリで起動すると、そのリポジトリの `.takt/clone-meta/` と `.takt/tasks.yaml` から takt が作った worktree を辿って、run をまとめて一覧にします。`~/.takt`（`takt ui` から起動した run）も見ます。

takt の環境変数 `TAKT_CONFIG_DIR` を設定している場合は、takt と同じく `~/.takt` の代わりにそのディレクトリを読みます。この README の `~/.takt` は、そのディレクトリに読み替えてください（`runtime.yaml` / `config.yaml` とそのバックアップ、`workflows/`、`takt ui` から起動した run）。ダッシュボードを起動するシェルにも同じ `TAKT_CONFIG_DIR` を設定しておいてください。`TAKT_CONFIG_DIR` は絶対パスで指定してください。相対パスは takt とダッシュボードがそれぞれ起動時のカレントディレクトリから解決するので、起動したディレクトリが違うと別の場所を読みます。

| オプション | 説明 |
|---|---|
| `--roots ~/dev,~/projects` | 複数のリポジトリをまとめて見たいとき。リポジトリをまとめて置いているディレクトリを指定すると、その直下のリポジトリと worktree の `.takt/runs` を見る。カンマ区切りで複数指定できる |
| `--port N` | ポート（既定 7331） |
| `<run_dir>` | 表示する run ディレクトリを固定 |

毎回オプションを付けたくなければ、環境変数（`TAKT_DASHBOARD_ROOTS` / `TAKT_DASHBOARD_PORT`）か設定ファイルに書けます。優先順はコマンドライン > 環境変数 > 設定ファイル > 既定です。

```yaml
# ~/.config/takt-dashboard/config.yaml
roots:
  - ~/dev
port: 7331
```

## ダッシュボードが使うディレクトリ

`~/.config/takt-dashboard/` に自分のデータを置きます。takt 本体の `~/.takt/`（`TAKT_CONFIG_DIR` を設定している場合はそのディレクトリ）には書き込みません。

| ファイル | 内容 |
|---|---|
| `config.yaml` | 上の設定（任意） |
| `routing/<run slug>.json` | run ごとの provider 割り当てと、「タスク」のバーの区切り（step の並び）の控え（自動生成） |
| `takt-logo.svg` | ヘッダーのロゴを差し替えたいときだけ（任意）。通常は takt 本体に同梱のロゴ（`docs/assets/takt-logo-dark.svg`）を自動で使う |

## 別のマシンで回した run を見る

run ディレクトリ（`.takt/runs/<run>/`。`logs/` `meta.json` `reports/`）を zip などで持ってくれば、そのまま開けます。

```bash
takt-dashboard /path/to/<run>          # この run だけを表示
# いつもの画面で開くなら  http://localhost:7331/?run=/path/to/<run>
```

- `meta.json` の中のパスは相対なので、置き場所は自由です。
- `?run=` には、`\\host\share\…` や `//host/share/…` のようなネットワーク上のパス（先頭が `\` か `/` 2つ）は指定できません（「指定した run が見つかりません」になります）。ネットワーク上の run は、手元にコピーして開くか、`<run_dir>` で指定してください。`--roots` などで一覧に入っている run は、ネットワーク上のパスでも開けます。
- 並列の子ステップの provider / model は、回したマシンの `~/.config/takt-dashboard/routing/<run>.json` を一緒にもらって同じ場所に置くと、回したマシンと同じ表示になります。この控えは、回したマシンが設定から引いた値です（設定のバックアップがあれば run 開始時点の設定、無ければ控えを作った時点の設定から引きます。設定から決まらないものは「?」）。無ければ手元の設定から引いた値になります。run のログに usage_events の記録があれば、どちらの場合もその値を優先します。

## 過去の run の provider / model を正しく出すために

並列の子ステップは、takt の実行ログ（`logs/*.jsonl` のイベント）に provider / model が記録されません。ダッシュボードは次の順で引きます。

1. takt の設定（`~/.takt/config.yaml`）で `logging.usage_events: true` にしている場合: 子の実行が終わるたびに、実際に使った provider / model が `logs/*-usage-events.jsonl` に書かれます。ダッシュボードはこれを最優先で使います（既定はオフ）。
2. それ以外（実行中でまだ記録が無い子を含む）: 設定ファイル（`~/.takt/runtime.yaml` または `config.yaml`）から引きます。

```yaml
# ~/.takt/config.yaml
logging:
  usage_events: true
```

`runtime.yaml` が次の書き方のときは、実際に使われた provider / model が設定からは決まらないので「?」と表示します（hover で理由を表示）。正確に出したい場合は `logging.usage_events` を有効にしてください。

- `ladder`（実行中に次の profile へ昇格することがある）・`pool`（実行時に router が選ぶ）
- `assignments`（名前付きの割り当て・実行時にどれを使うか選ばれる）
- `targets.personas`（`targets.steps` / `targets.tags` で名指ししていない step）

設定から引く場合、設定を後から変えると過去の run の表示が変わってしまいます。これを避けるため、`~/.takt/runtime.yaml` や `config.yaml` を変更するときは、変更前のファイルを次の名前で残しておくと、ダッシュボードが「run 開始時点で有効だった設定」を自動で選びます。

```
~/.takt/runtime.yaml.bak-20260301-change-review-model   # 変更前の内容。ファイルの更新時刻 = 置き換えた時刻
~/.takt/config.yaml.bak.20260101-add-codex
```

- `runtime.yaml.bak` / `config.yaml.bak` で始まる名前なら、後ろは自由
- 選んだ結果は `~/.config/takt-dashboard/routing/<run slug>.json` に保存され、以後は固定
- バックアップが無い場合は現在の設定値を使います（hover で「設定からの推定」と表示）

## 公式の Web UI（`takt ui`）との関係

takt 本体の Web UI（`takt ui`、`http://127.0.0.1:20525`）が一覧に出すのは、**その UI から起動した run だけ**です。このダッシュボードは、CLI（`takt run` / `takt watch`）で回した run も含めて**全部**を一覧にします（UI から起動したものは「UI:」付き）。

ダッシュボードは見るだけで、タスクの作成や PR・merge などの操作は公式 UI で行います。ポートが違うので両方を同時に動かせます。

## 注意

- TAKT の Web UI と run のログ形式は「実験的機能」で、予告なく変わります。takt **0.74.0**・**0.75.0**・**0.76.1**・**0.77.0**・**0.78.0**・**0.79.0** の実際の run のログで動作確認しています。タスクの一覧のゴールは takt **0.79.0** のコードと実際のファイルで形式を確認しています。ワークスペースは takt **0.79.0** のコードで形式を確認したもので、実際のファイルではまだ確認していません。追従は約束しません。
- run のデータは worktree 側の `.takt/runs/` にあります。`takt list` でタスクを削除すると、その run はダッシュボードからも消えます。
- ローカル専用です（`localhost` にしか bind しません）。認証はありません。
- UI は日本語のみ。英語は予定。

## 開発する場合（通常は不要）

ダッシュボードのコード自体を改造したい場合だけ、`npm install -g` の代わりに clone して `npm link` します。`takt-dashboard` コマンドが clone 先を指すようになり、直した内容がそのまま反映されます。使うだけなら上の `npm install -g` で足ります。

```bash
git clone https://github.com/kanae-chaika/takt-dashboard.git
cd takt-dashboard && npm link
npm install        # テストと ESLint 用（実行時の依存は無い）
npm test
npm run lint
```

開発ツールの ESLint 10 は Node.js 20.19 以上 / 22.13 以上 / 24 以上が必要です（21 と 23 は対象外。使うだけなら 20 以上で動きます）。

## ライセンス

MIT
