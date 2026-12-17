<p align="right"><a href="README.md">English</a> / 日本語</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/namasugi/tailii-web/main/assets/tailii-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/namasugi/tailii-web/main/assets/tailii-logo-light.svg">
    <img src="https://raw.githubusercontent.com/namasugi/tailii-web/main/assets/tailii-logo-light.svg" alt="Tailii" width="280">
  </picture>
</p>

<h1 align="center">tailii-web</h1>

<p align="center">
  ホスト上の Claude Code・Codex・Antigravity をブラウザーから操作する <a href="https://github.com/namasugi/tailii-host">Tailii</a> の Web クライアント
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/tailii-web"><img src="https://img.shields.io/npm/v/tailii-web" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="license MIT"></a>
</p>

`tailii-web` は、自分の macOS / Linux マシンで動くコーディングエージェントのセッションを、デスクトップやスマートフォンのブラウザーから操作するための Web サーバー兼フロントエンドです。裏側のセッション管理は [`tailii-host`](https://github.com/namasugi/tailii-host) が担います。

## クイックスタート

前提: macOS または Linux、Node.js 22.13 以上、利用するエージェント CLI（`claude` / `codex` / `agy`）が導入・ログイン済みであること。

ホストマシンで次を実行します。初回は `~/.tailii/web` へ `tailii-web` を自動導入してからサーバーを起動します。

```sh
npx tailii-host web
```

起動時に表示される `http://127.0.0.1:47832/` をブラウザーで開きます。

### 別端末から開く（Tailscale）

サーバーは `127.0.0.1` のみに待ち受けます。スマートフォンなど別の端末から開く場合は、起動ログに表示される `tailscale serve` をホスト上で実行してください。

```sh
tailscale serve --bg http://127.0.0.1:47832
```

`https://*.ts.net` の Origin は追加設定なしで許可されます。

### アプリとして追加する（PWA）

ホーム画面に追加する（iPhone の Safari は「共有」→「ホーム画面に追加」）か、デスクトップの Chrome でアドレスバーからインストールすると、独立したウインドウで開けます。別の端末に追加するときは、`tailscale serve` の HTTPS のアドレスで開いてください。使うにはホストへの接続が必要です（オフラインでは動きません）。

### 更新

`npx tailii-host web` から起動した Web クライアントは、自動で新しい版になります。入れ替わるのは、起動するときと、動いている間でどのブラウザーもつないでいないときです。ブラウザーをつないでいる間に新しい版が出ると、お知らせ（ベル）に「更新」が出ます。ホストの版では動かない版は入らず、お知らせにホストの更新が必要と出ます。

自動更新は、環境設定の「Web クライアントの更新」か `npx tailii-host web --no-auto-update` でオフにできます。入れ替わったあと、開いたままの画面は自動で読み込み直します（入力の途中の文があるときは、文が無くなるまで待ちます）。アプリとして追加した画面は、前面に戻るたびに新しいビルドがあるかも確かめます。

### 単体起動・デモモード

`tailii-host`（v0.26.0 以降推奨）が `PATH` にある環境では、`tailii-web` を直接起動できます。

```sh
npx tailii-web --port 47832
```

単体で起動した場合は自動更新されません（`npx tailii-web@latest` で新しい版を取り直します）。

ホストに接続せずに UI を確認したい場合は、画面上部の接続状態バッジからデモモードに切り替えられます。サンプルデータを使って会話作成・承認・確認カード・API 実行の操作を試せます。

## 機能

### 会話とエージェント操作

- **対応エージェント**: Claude Code、OpenAI Codex、およびホストに導入されている場合の Antigravity（`agy`）。作業フォルダの参照またはパス入力から新規会話を作成できます。
- **会話画面**: メッセージ送信、ライブプレビュー、画像・ファイルの添付とペースト、ツール実行の許可・拒否、設問への回答、作業の中断。
- **履歴**: 会話は最新の発話から開き、上へスクロールすると古い履歴を読み込みます。最下段へ戻るボタンがあり、続けて実行されたツールは 1 行にまとまります（開くと個別に見られます）。
- **進み具合**: 思考中・ツール実行中・応答中をライブ表示に出します。端末のプレビューが無いエージェント（`agy`）でも、経過時間とツールの件数が分かります。
- **会話設定**: モデル、権限・サンドボックス、モード、考える深さ（Effort）の変更。
- **一覧と検索**: 取得元（Claude / OpenAI / API）や状態（稼働中・確認待ち・未読・ワークツリー）での絞り込み、ピン留め、カスタムフィルタータブ、キーワード検索。
- **使用量とお知らせ**: 上部バーからアカウント使用量、ホストのバージョンと環境診断、ホスト / CLI の更新通知と自動更新設定、`ops` 操作の承認確認を開けます。
- **レイアウト**: 幅の広い画面（720 px 以上）では会話一覧と会話を左右に並べ、狭い画面では 1 列で切り替えます。
- **切断時の挙動**: WebSocket が切れた場合も作業中だった会話の直前状態を画面に残し、再接続後にホスト側の最新状態と同期します。

### 九尾ステージ・言語・音声

最大 9 件の会話を九尾のしっぽに割り当て、色と動きで稼働中・確認待ち・エラーなどを表します。九尾をクリックまたはタップ（キーボードではフォーカスして Enter / Space）すると立ち姿と寝そべりが切り替わります。OS の「視差効果を減らす（`prefers-reduced-motion`）」が有効な環境では散歩・視線追従・口パクを抑え、WebGL が使えない環境では静止画に切り替わります。

画面上部の環境設定（スライダーアイコン）から以下を調整できます。

- 表示言語の切り替え（日本語 / English。初回はブラウザー言語から判定）
- 効果音のオン/オフと音量（Web Audio 合成音および同梱 MP3）
- 九尾ボイス（日英 MP3）のイベント別オン/オフと音量（再生時は音量に合わせて口パク同期）

### 確認カード

Claude Code / Codex の通常会話で、目視確認が必要な箇所をカード単位で受け取り、左右スワイプまたはボタンで「OK / 指摘」を付けてまとめて返せます。

- 画像や HTML への手描き注釈（ピンチ拡大・戻す/やり直す対応）
- 自動生成のオン/オフ（既定オフ。このブラウザーから送った発話のみ対象）および「確認カードを頼む」による都度依頼

### ワークスペースの補助ツール

会話と並行してホスト上の作業環境を確認できます。開いたツールは最小化ドックに畳んで行き来できます。

- **ファイルブラウザ**: 作業フォルダ配下のファイル閲覧
- **Git 差分**: ステータス確認、unified diff 閲覧、コミット履歴、ブランチ切り替え、変更破棄
- **画像プレビュー / メディアプレイヤー**: 画像の拡大表示、ホスト上の動画・音声のストリーミング再生（最大 512 MB、Range 対応、ミニプレイヤー・リピート対応）
- **ブラウザープレビュー（トンネル）**: ホスト上で稼働中のローカル開発サーバーを Web サーバー経由でプレビュー表示（取得できるときは一覧にページのタイトルを表示）

### API 利用

- **API で実行**: Claude Messages / OpenAI Responses への文章依頼、および OpenAI 画像モデルでの画像生成・編集。API キーはホスト側の自動検出・ファイルパス・環境変数名から選ぶ方式で、ブラウザーにキーの値を入力しません。
- **Claude の API 作業**: Claude Agent SDK を使い、端末なしでホスト上の編集やコマンド実行を依頼できます。1 回・累計の予算上限を指定でき、対応ホストでは通常の Claude 会話と API 作業の相互引き継ぎもできます。

### モバイル操作

画面端スワイプでの戻る操作、下から開くシートの上端ドラッグ閉じ、キーボードの下スワイプ閉じ、ブラウザーの「戻る」履歴連携に対応しています。

## 仕組みとセキュリティ

- **待受範囲**: HTTP / WebSocket サーバーは `127.0.0.1` のみにバインドします。外部端末からの接続は `tailscale serve` や SSH ポートフォワードなど、認証済みの経路を使う前提です。
- **Origin 検査**: `/ws` は既定で自サーバー待受ポートの `http://localhost:<port>`・`http://127.0.0.1:<port>`・`http://[::1]:<port>`、ループバック HTTPS（443 または待受ポート）、および `https://*.ts.net` のみ許可します。Vite 開発サーバー（`http://localhost:5173`）やリバースプロキシ等で別 Origin を使う場合は `--allow-origin` で明示します。
- **中継構造**: WebSocket 接続ごとに `tailii-host engine` を起動して会話と設問を中継し、ツール承認は会話ごとの `tailii-host serve --session <名前>` チャネルで扱います。ブラウザー側からは単一の `/ws` 接続にまとまります。
- **HTTP エンドポイント**: 静的ファイル配信（Brotli / gzip 圧縮対応）のほか、`/health`、`/ws`、`/media/<token>`（一時トークン付きメディア配信）、`/tunnel/<token>`（ローカル開発サーバーへの HTTP / WebSocket プロキシ）を提供します。
- **データの保存先**:
  - ブラウザー側（`localStorage` / `sessionStorage`）: 言語・音声設定、九尾の姿勢、接続先、絞り込みタブ、確認カードの下書き、Direct API 履歴
  - ブラウザー側（IndexedDB）: 最近開いた会話（1 会話 300 件・50 会話まで）と、ファイルブラウザで開いたファイル（1 件 1 MB・60 件まで）のキャッシュ。開き直すときに全部を取り直さないために使います。会話とファイルはそれぞれ、全ホストの合計で 50 MB までで、超えると古いものから消えます。会話は最後に開くか更新されてから 3 日、ファイルは保存から 3 日まで使い、ファイルはホスト側のサイズと更新日時が同じときだけ使います。共用の端末では、ブラウザーのサイトデータを消すと削除できます
  - ホスト側: Web から転送した添付ファイル（30 日を超えると自動削除）、Direct API で生成した画像原本（最長 7 日保管）、API キー（ホスト内でのみ参照し、ブラウザーへ送信しません）
- **iOS アプリとの違い**: ホスト上で直接動くため SSH / QUIC のペアリングは不要です。バックグラウンドのプッシュ通知には対応していません。

## オプションと環境変数

### `tailii-web`

| オプション | 既定値 | 説明 |
| --- | --- | --- |
| `--port <番号>` | `47832` | 待受ポート（`0`〜`65535`） |
| `--static-dir <場所>` | パッケージ内 `dist` | ビルド済み静的ファイルの配信元 |
| `--allow-origin <Origin>` | なし | 追加で許可する WebSocket Origin（複数指定可） |
| `--host-cli <場所>` | `PATH` 上の `tailii-host` | 起動する `tailii-host` CLI の JS ファイル |
| `--help`, `-h` | — | ヘルプ表示 |

### `tailii web`（`tailii-host` のランチャー）

| オプション | 既定値 | 説明 |
| --- | --- | --- |
| `--port <番号>` | `47832` | `tailii-web` へ渡すポート番号 |
| `--allow-origin <Origin>` | なし | `tailii-web` へ渡す許可 Origin（複数指定可） |
| `--package <名前>` | `tailii-web` | 導入する npm パッケージ名 |
| `--version <版>` | `latest` | 導入するバージョン |
| `--package-dir <場所>` | なし | ローカルディレクトリから直接起動 |
| `--install-dir <場所>` | `~/.tailii/web` | 自動導入先ディレクトリ |
| `--update` | — | 導入済みパッケージを更新 |
| `--help`, `-h` | — | ヘルプ表示 |

### 環境変数

- `TAILII_HOST_CLI` / `TAILII_HOST_NODE`: `tailii-web` が起動する `tailii-host` CLI と Node 実行ファイルのパス（`tailii web` 経由の起動時は自動設定）
- `TAILII_WEB_PACKAGE_DIR`: `tailii web` で `--package-dir` の代わりにローカルパッケージを指定

## 開発

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run serve
```

フロントエンドのホットリロードには `npm run dev` を使います。Vite 開発サーバーは `/ws`・`/health`・`/media`・`/tunnel` を `http://127.0.0.1:47832` へプロキシします。手元のソースを `tailii-host` から起動する場合は `tailii web --package-dir .` を実行します。

開発サーバーでは確認用の補助ページも開けます（本番ビルドと npm パッケージには含まれません）。

- `/#review-demo` — 確認カードのデモデータ（設定は通常環境へ保存されません）
- `/kyubi-lab.html` — 九尾の表情・視線・口パク・照明の確認

## ライセンス

MIT（[LICENSE](LICENSE)）

一部の UI アイコンには [Tabler Icons](https://tabler.io/icons)（MIT License, Copyright (c) 2020-2025 Paweł Kuna）を使用しています。ライセンス本文は `public/api-icons/LICENSE.txt` と `public/review-icons/LICENSE.txt` に同梱しています。
