# KIE STUDIO

[English](./README.md) | **日本語** | [中文](./README.zh.md)

kie.ai の Market API と専用 workflow で **IMAGE / VIDEO / AUDIO** を扱う Studio。ブラウザ（Vite + React）でも、**Electrobun でパッケージした単一デスクトップアプリ**（Win/mac/Linux）でも動作する。

> **免責事項**: KIE STUDIO は 100% 非公式のファンツールです。kie.ai とは一切の提携・承認・スポンサー関係はありません。記載されている製品名・ロゴ・ブランドは各権利者に帰属します。利用は自己責任でお願いします。

- Vite + React 19 + Tailwind CSS v4
- Hono API（Bun ランタイムで起動。API キーはサーバー側のみ）
- Electrobun デスクトップ版（ネイティブ webview + Bun メインプロセス）
- docs OpenAPI と専用 workflow を統合したモデルカタログ
- Reference アップロード / 数値 / チェックボックスの動的フォーム
- Market / Suno / Veo / Runway の生成・状態を共通形式で管理
- 履歴ギャラリー（複数メディア・同期歌詞・ピン・再利用・リトライ・JSON 入出力）
- 会話・ナレーション編集と画面をまたいで再生できる音声プレイヤー
- プロンプト最適化（Grok CLI）とスニペット
- `@参照` 挿入・Kling Elements 対応

> エージェント向けの作業ガイドは [AGENTS.md](./AGENTS.md)、UI/デザイン方針は [DESIGN.md](./DESIGN.md)、リリース前チェックは [docs/PRE_RELEASE.md](./docs/PRE_RELEASE.md) を参照。

## 要件

- [Bun](https://bun.sh)（サーバー起動 `dev:server` と Electrobun ビルドに必須）
- Node.js（Vite 8 / React 19 が動作する最近の LTS。目安: 20.19+ または 22.12+）と npm
- kie.ai の API キー（<https://kie.ai/api-key>）。デスクトップ版はアプリ内の設定画面からも保存可能
- 任意: プロンプト最適化を使う場合は [Grok CLI](https://docs.x.ai/build/overview)（認証は `grok login` または `XAI_API_KEY`）
- 任意: エージェントモードの Grok は Settings または `.env` の `XAI_API_KEY`

## セットアップ

```bash
cp .env.example .env
# .env に https://kie.ai/api-key で取得したキーを設定
npm install
npm run dev
```

- Web: http://localhost:5173
- API: http://127.0.0.1:8787（Vite が `/api` をプロキシ）

プロンプト最適化を使う場合は [Grok CLI](https://docs.x.ai/build/overview) を入れ、`grok login` するか `.env` に `XAI_API_KEY` を設定する。

## デスクトップ版（Electrobun）

Bun が必要です。ネイティブ webview 上でビルド済み UI をロードし、Hono API を Bun メインプロセス内で起動します。

```bash
npm run desktop:dev            # 開発（electrobun run --env=dev）
npm run desktop:build:canary   # canary ビルド（vite build + electrobun build）
npm run desktop:build:stable   # stable ビルド
```

- **API キー**: 初回は `.env` 不要。アプリ右上の設定アイコンから保存でき、SQLite に永続化されます（保存キーが環境変数より優先）。
- **データ保存先**: DB はアプリのユーザーデータ領域（`Utils.paths.userData` 配下の `studio.db`）に作成されます。dev は `data/studio.db`。
- **配布形態**:
  - **Windows**: Inno Setup 製の `canary-win-x64-KIESTUDIO-Setup.exe`（第一導線）。`npm run desktop:installer:win` で生成します。プログラム追加/削除（ARP）にアイコン・バージョン・発行者付きで登録され、アンインストーラーとスタートメニュー/デスクトップショートカットが付きます。per-user インストール（`%LocalAppData%\ai.kie.studio\<channel>\app`）で管理者権限不要。アンインストールでもユーザー DB（`studio.db`）は削除されません。
  - **Linux**: `.deb`（`canary-linux-x64-KIESTUDIO-<version>.deb`）が第一導線。Electrobun 純正は tar.gz のみのため、`scripts/build-linux-deb.mjs`（`npm run desktop:installer:deb`）で実行ツリーから後段生成する。tar.gz（`canary-linux-x64-KIESTUDIO-canary-Setup.tar.gz`）も配布。インストール先は `/opt/kie-studio/<channel>/`。
  - **macOS**: architecture 別 DMG（`stable-macos-arm64-KIESTUDIO.dmg` / `stable-macos-x64-KIESTUDIO.dmg`）。通常の App bundle を収めます。arm64 は ad-hoc 署名済み。x64 は上流の欠陥（electrobun#485: 署名すると Zig バイナリが破壊される）のため無署名配布で、Intel Mac ではそのまま実行できます。どちらも公証はしていません。起動前に Applications へコピーしてください。
- **アプリアイコン**: `assets/icon-master.svg`（K モノグラムモチーフ）を `npm run icons` で `icon.ico`（Windows・マルチサイズ）/ `icon.png`（Linux・512px）/ `icon.iconset`（macOS・iconutil で .icns に変換）へ変換し `electrobun.config.ts` で指定します。Windows は Electrobun 本体の rcedit パス解決バグを避け、ビルド直後に `scripts/embed-win-icon.mjs` が launcher.exe へ自前でアイコンを埋め込みます（インストーラービルド時にも再埋め込み）。
- **サポートアーキテクチャ**:
  - macOS: arm64 と x64。別々のネイティブランナーでビルド・起動検証します。
  - Windows: x64 のみ。ARM Windows は x64 版が OS の自動エミュレーションで動作するため個別ビルドは不要です。
  - Linux: x64 のみ配布。arm64 は Electrobun 対応ですがクロスビルド不可のため一旦見送り（arm64 ビルド環境/CI 確保後に別対応）。
- **未署名配布の OS 警告**: macOS App は arm64 のみ ad-hoc 署名済み（x64 は electrobun#485 により無署名）。Developer ID 署名・公証は行っていません。
  - macOS: 初回起動がブロックされたら「システム設定 > プライバシーとセキュリティ > このまま開く」を選択してください。
  - Windows: SmartScreen で「詳細情報」→「実行」。
  - Linux: 実行権限を付与。
- **自動アップデート**: リリース公開だけでは Electrobun の自動更新は有効になりません。CI は `RELEASE_BASE_URL` を空に保ち、完全更新用 archive と `update.json` を互換性のため同梱します。差分 patch は無効です。
- 各 OS のビルドはその OS 上で実行します（クロスビルド不可）。`.github/workflows/release.yml` は exact tag を検証し、4 target（macOS arm64/x64、Windows x64、Linux x64）をビルド、両 DMG を起動検証してから 1 つの GitHub Release を公開します。

## モデルカタログの同期

`npm run dev` 起動時に、カタログが古い場合（既定: 12時間以上）は docs から自動同期します。

- 新鮮ならスキップ（`tsx watch` の再起動でも毎回フル同期しない）
- 強制更新: `SYNC_MODELS_FORCE=1 npm run dev` または `npm run sync:models -- --force`
- 起動時同期オフ: `SYNC_MODELS_ON_START=0`
- 同梱スナップショット（`src/data/catalog.json`）は `.github/workflows/catalog-sync.yml` が毎日 PR で更新します。必須 CI と 1 承認後の low-risk PR を PAT identity がマージし、`.github/workflows/stable-release.yml` が stable patch tag を採番、`.github/workflows/release.yml` がその committed snapshot をビルドします。リリース時のネットワーク再同期は行いません。
- インストール済みデスクトップは起動のたびに docs.kie.ai を再確認し（起動中は 6 時間おき）、結果を userData の `catalog.json` へ書き込みます。

手動同期:

```bash
npm run sync:models
npm run sync:models -- --ignore-age
npm run sync:models -- --force
```

[llms.txt](https://docs.kie.ai/llms.txt) と各モデルページの OpenAPI から `src/data/catalog.json` を再生成します。

## 主な機能

| 機能 | 説明 |
|------|------|
| 動的フォーム | カタログの OpenAPI スキーマからフィールドを生成 |
| Reference | 画像/動画/音声のアップロード。単数 `image_url` もファイル添付 UI |
| `@参照` | プロンプトへリファレンスメンションを挿入（Seedance / Kling 等） |
| Provider 共通タスク | Market / Suno / Veo / Runway の生成・ポーリング・エラーを正規化 |
| AUDIO workflow | Suno 楽曲・延長・カバー・歌詞、ナレーション、会話、音声処理 |
| 音声再生 | 常駐ミニプレイヤー、波形、同期歌詞、Persona・外部音源素材棚 |
| 履歴 | SQLite 保存。複数メディア、親子関係、ピン、入力復元、リトライ、ZIP/JSON 出力 |
| プロンプト最適化 | Grok CLI で optimize / generate。モデル別プロファイルあり |
| スニペット | よく使うフレーズをワンクリック挿入 |
| バッチ生成 | 同じ入力で複数タスクをまとめて投入 |

## 主な API（ローカル）

| Method | Path | 説明 |
|--------|------|------|
| GET | `/api/health` | ヘルスチェック・API キー有無 |
| GET | `/api/models?category=image\|video\|audio` | Market catalog と専用 workflow を統合 |
| POST | `/api/upload` | File Upload API へ転送。音源は素材棚へ登録 |
| GET | `/api/audio-assets` | 外部音源素材棚の一覧 |
| DELETE | `/api/audio-assets/:id` | 外部音源素材を削除 |
| POST | `/api/generate` | provider / operation adapter でタスク作成し履歴へ upsert |
| GET | `/api/task?provider=&operation=&taskId=` | provider ごとの状態を共通形式へ正規化。終端は履歴へ mirror |
| GET | `/api/credits` | 残クレジット |
| POST | `/api/download-url` | 一時 DL URL（20分） |
| POST | `/api/archive` | 複数メディアと歌詞を ZIP 出力 |
| POST | `/api/suno/timestamped-lyrics` | 同期歌詞・波形データを取得 |
| POST | `/api/suno/style` | Suno の music style を補助 |
| POST | `/api/suno/persona` | Persona を作成・保存 |
| GET | `/api/personas` | Persona 素材棚の一覧 |
| DELETE | `/api/personas/:id` | Persona を削除 |
| GET | `/api/grok/status` | Grok CLI 利用可否 |
| GET | `/api/agent/health` | エージェントランタイム（Hono 同一プロセス） |
| POST | `/api/agent/chat` | AI SDK UI message stream |
| GET/POST/PATCH/DELETE | `/api/agent-conversations` | エージェント会話メタデータ |
| GET | `/api/agent-conversations/:id/messages` | 保存済みチャット本文 |
| GET | `/api/optimize-profile?modelId=` | モデル別最適化プロファイル |
| POST | `/api/optimize-prompt` | プロンプト最適化 / 生成 |
| GET | `/api/history` | 履歴一覧（SQLite） |
| PUT | `/api/history` | 履歴 upsert（未知の taskId は消さない） |
| DELETE | `/api/history/:taskId` | 履歴を 1 件削除 |
| POST | `/api/history/clear-unpinned` | 未ピンの履歴を削除 |
| POST | `/api/history/import` | JSON から履歴をインポート |
| POST | `/api/history/migrate` | 旧 localStorage 履歴を移行 |
| GET | `/api/settings` | API キーの保存有無とマスク表示 |
| PUT | `/api/settings/api-key` | API キーを保存（SQLite に永続化） |
| DELETE | `/api/settings/api-key` | 保存した API キーを削除 |

## 環境変数

| 変数 | 説明 |
|------|------|
| `KIE_API_KEY` | 任意。kie.ai API キー（デスクトップ版は設定画面からも保存可。保存キーが優先） |
| `PORT` | API ポート（既定 `8787`） |
| `STUDIO_DB_PATH` | 任意。SQLite の保存先を上書き（デスクトップ版は自動設定、dev は `data/studio.db`） |
| `STUDIO_USER_DATA_PATH` | 任意。隔離した smoke test 用にデスクトップ userData root を上書き |
| `RELEASE_BASE_URL` | 任意。Electrobun 自動アップデートの静的ホスト URL（空で無効） |
| `XAI_API_KEY` | 任意。エージェント Grok（組み込み xai）と、Grok CLI 未ログイン時の認証 |
| `SYNC_MODELS_ON_START` | `0` で起動時同期オフ（既定オン） |
| `SYNC_MODELS_FORCE` | `1` で起動時に強制フル同期 |
| `SYNC_CONCURRENCY` | モデルページ取得の並列数（既定 `12`、最大 32） |

## スクリプト

| コマンド | 説明 |
|----------|------|
| `npm run dev` | API + Web を同時起動（`dev:server` + `dev:web`。エージェントは API プロセス内） |
| `npm run dev:server` | Hono API のみ（`bun --watch server/index.ts`） |
| `npm run dev:web` | Vite 開発サーバーのみ |
| `npm run desktop:dev` | Electrobun デスクトップを開発起動（`electrobun run --env=dev`） |
| `npm run desktop:build:canary` | canary デスクトップビルド（`vite build` + `electrobun build`） |
| `npm run desktop:build:stable` | stable デスクトップビルド |
| `npm run desktop:package:canary` | canary を再パッケージ（`vite build` スキップ。アイコン生成 + `electrobun build` + `release/` 集積） |
| `npm run desktop:package:stable` | stable を再パッケージ |
| `npm run desktop:installer:win` | Windows 用 Inno Setup インストーラーを生成（要 Inno Setup 6、`release/` へ出力） |
| `npm run icons` | `assets/icon-master.svg` から `icon.ico` / `icon.png` / `icon.iconset` を生成 |
| `npm run build` | 型チェック（`tsc -b`）+ 本番ビルド |
| `npm run preview` | ビルド成果物をプレビュー |
| `npm run lint` | oxlint |
| `npm test` | Vitest を1回実行 |
| `npm run test:watch` | Vitest を watch モードで実行 |
| `npm run sync:models` | カタログ手動同期（`--ignore-age` は 12h 窓のみ無視、`--force` は hash / 縮小保護も迂回） |
| `npm run kiestudio` | KIE STUDIO CLI（`bun cli/index.ts`） |

型チェックのみ実行したい場合は `npx tsc -b`（`npm run build` に含まれる）。

## CLI

`kiestudio` は起動中の Studio API のクライアント。生成結果は Gallery と同じ SQLite 履歴に載る。

```bash
npm run kiestudio -- --help
kiestudio up
kiestudio models --category image
kiestudio generate -m flux-kontext-pro -p "a red bicycle" --wait
kiestudio history
```

API が止まっているときは先に `kiestudio up` または `npm run dev`。エージェント向け手順は `.cursor/skills/kiestudio-cli/SKILL.md`。

## 構成

```text
src/            # フロント（Vite + React 19 + Tailwind v4）
  App.tsx       # フォーム・キュー・履歴・ポーリング・Quick Action の調停
  components/   # 画面 UI（audio/ ・ shell/ ・ motion/ を含む、SettingsSheet など）
  lib/          # API・履歴・キュー・検証・メディア・models
  bun/          # Electrobun メインプロセス（index.ts: Bun.serve + BrowserWindow）
  data/catalog.json  # 同期で再生成されるモデルカタログ
server/         # Hono API（Bun ランタイム、127.0.0.1:8787）
  app.ts        # createApp（CORS・onError・全ルート登録を共通化）
  index.ts      # dev エントリ（Bun.serve 起動・起動時カタログ同期）
  routes/       # HTTP 境界（generate / task / Suno / archive / history / settings 等）
  kie/adapters/ # Market / Suno / Veo / Runway の共通化
  settings/     # API キー取得（永続ストア→環境変数）
  db/           # bun:sqlite（履歴・Persona・音源素材・app_settings）
  grok/         # Grok CLI 連携（プロンプト最適化）
  agent/        # 同一プロセスの AI SDK エージェント（streamText + tools）
  catalog/      # docs OpenAPI と専用 workflow の統合
electrobun.config.ts    # Electrobun ビルド・配布設定（win/linux のアイコン指定を含む）
docs/PRE_RELEASE.md     # リリース前チェックリスト
assets/icon-master.svg  # アプリアイコンのベクターマスター（→ icon.ico / icon.png）
installer/win/kie-studio.iss   # Inno Setup インストーラー定義（ARP・アンインストーラー・ショートカット）
scripts/build-icons.mjs        # icon-master.svg → icon.ico / icon.png（sharp + png-to-ico）
scripts/embed-win-icon.mjs     # ビルド後に launcher.exe へアイコン埋め込み + tar.zst 再パッケージ
scripts/build-win-installer.mjs # tar.zst 展開 → launcher.exe へアイコン埋め込み → Inno Setup コンパイル
scripts/collect-release.mjs    # ビルド成果物を永続的な release/ へ集積
scripts/sync-models.ts  # カタログ同期 CLI
scripts/package-macos-dmg.ts # 署名済み通常 App の DMG 生成
scripts/smoke-macos-dmg.sh   # macOS mount/copy/detach/launch 検証
cli/                    # kiestudio CLI（Studio API クライアント。結果は Gallery へ）
.github/workflows/release.yml  # 4 target の検証付きビルド + Releases 公開
.github/workflows/stable-release.yml # 承認済み catalog merge → stable tag
.indexion/wiki/         # プロジェクト知識ベース（indexion wiki）
```

## 注意

- アップロードファイルは一時保管（docs 上は短期間で削除）
- 生成メディアは約14日で削除（ギャラリーに残日数表示）。必要なら早めにダウンロード
- 対応 provider / operation はカタログに定義された workflow に限る
- エージェント向けの作業メモは [AGENTS.md](./AGENTS.md) を参照

## ライセンス

[GPL-3.0-or-later](https://www.gnu.org/licenses/gpl-3.0.html) — © 2025 KIE STUDIO contributors.

本プロジェクトは非公式のファンツールです。GNU General Public License v3 以降の条件のもと、自由に使用・改変・再配布できます。詳細は [LICENSE](./LICENSE) を参照。`package.json` は `private: true` で、npm publish は無効化されています。
