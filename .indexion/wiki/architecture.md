# Architecture

## レイヤ構成

```text
Browser (Vite :5173)
  App / components / lib
    ├─ Studio | エージェント モード切替
    ├─ SubmissionQueue (20 requests / 10 seconds)
    ├─ AudioPlayerProvider (single persistent player)
    └─ fetch('/api/...')
             │
             ▼
Hono (:8787)  Bun.serve 同一プロセス
  ├─ routes/*               POST /api/agent/chat を含む
  ├─ agent/                 streamText + tools
  ├─ kie/adapters/*
  ├─ db/*                   履歴 + agent_conversations.messages_json
  └─ catalog/*
```

`KIE_API_KEY` と LLM API キーは Hono 側のみ。フロントは相対 `/api` だけを呼ぶ。

## Desktop 層（Electrobun）

デスクトップ版は Electrobun（Bun メインプロセス `src/bun/index.ts` + ネイティブ webview）。`Bun.serve` で Hono を起動し、ビルド済み UI を `views://mainview/` でロードする。設定は `electrobun.config.ts`。

- DB（`studio.db`）は `STUDIO_DB_PATH` で userData 配下（`Utils.paths.userData`、検証時は `STUDIO_USER_DATA_PATH`）に配置。dev は `data/studio.db`。エージェント会話本文は同じ DB の `agent_conversations.messages_json`。
- エージェントは Hono 内の AI SDK（`server/agent/`）。Flue sidecar / `agent-server` 同梱は無い。Windows では bun エントリが Temp の Worker になるため、`%LocalAppData%\ai.kie.studio\<ch>\app\bin` へ `chdir` して Electrobun の `version.json` を読む（`src/bun/installCwd.ts`）。
- 起動毎に `STUDIO_AGENT_TOKEN` を発行し、残置の `/api/internal/agent/*` で使う（現行チャットは使わない）。
- 自動更新は `RELEASE_BASE_URL` 設定時のみ。release CI は空を維持し、完全更新用 archive / `update.json` を公開する。差分 patch は無効。

## パッケージ責務

| パス | 役割 |
|------|------|
| `src/App.tsx` | フォーム、キュー、履歴、ポーリング、Quick Action、モード切替の調停 |
| `src/components/agent/` | エージェントチャット UI |
| `src/components/audio/` | 会話・ナレーション編集と常駐プレイヤー |
| `src/components/History*` | 履歴・同期歌詞・Before/After・API 詳細 |
| `src/lib/` | API、型、履歴、キュー、検証、親子関係、agentApi |
| `src/bun/index.ts` | Electrobun メインプロセス（Bun.serve + BrowserWindow + updater） |
| `src/bun/installCwd.ts` | Windows Temp Worker から install `bin/` へ chdir |
| `cli/` | `kiestudio` CLI（公開 `/api` クライアント。生成結果は履歴 Gallery） |
| `server/agent/` | AI SDK エージェント（model・tools・actions） |
| `server/kie/adapters/` | provider 差分の正規化 |
| `server/db/` | 加算マイグレーションを行う SQLite |
| `server/catalog/` | Market カタログと専用 workflow の統合 |
| `server/routes/archive.ts` | 一時 URL から ZIP をストリーミング |

## デスクトップ配布

| プラットフォーム | 成果物 | 備考 |
|------|------|------|
| macOS arm64 | `stable-macos-arm64-KIESTUDIO.dmg` | 通常 App の標準 DMG。ad-hoc 署名、未公証。macOS 26 ARM64 runner で実起動検証 |
| macOS x64 | `stable-macos-x64-KIESTUDIO.dmg` | 通常 App の標準 DMG。ad-hoc 署名、未公証。macOS 26 Intel runner で実起動検証 |
| Windows x64 | `canary-win-x64-KIESTUDIO-Setup.exe`（Inno Setup） | 第一導線。ARP 登録・アンインストーラー・ショートカット・アイコン。per-user（`%LocalAppData%\ai.kie.studio\<ch>\app`、管理者権限不要） |
| Linux x64 | `canary-linux-x64-KIESTUDIO-<version>.deb`（推奨） / `canary-linux-x64-KIESTUDIO-canary-Setup.tar.gz` | `.deb` は `scripts/build-linux-deb.mjs` で後段生成。Electrobun 純正は tar.gz のみ。インストール先 `/opt/kie-studio/<ch>/` |
| 自動更新 | `*.tar.zst` + `update.json` | `RELEASE_BASE_URL` 配下へ配信（Inno Setup 非依存）。patch 無効 |

- macOS は Electrobun の自己展開型 DMG を使わない。`scripts/package-macos-dmg.ts` が inner app archive を検証・ad-hoc 署名し、通常 App と `/Applications` symlink を UDZO DMG にまとめる。`scripts/smoke-macos-dmg.sh` が mount → copy → detach → launch → health / models / catalog hash を検証する。Developer ID 署名・公証は未設定で、初回起動は「システム設定 > プライバシーとセキュリティ > このまま開く」が必要。
- Windows インストーラーは `installer/win/kie-studio.iss` + `scripts/build-win-installer.mjs`（tar.zst 展開 → launcher.exe へ rcedit アイコン埋め込み → ISCC コンパイル）。`npm run desktop:installer:win`。
- Linux `.deb` は `scripts/build-linux-deb.mjs`（`npm run desktop:installer:deb`）。インストール先は `/opt/kie-studio/<ch>/`。`.desktop` / アイコンは `/usr/share/` 配下。
- アイコン: `assets/icon-master.svg` → `npm run icons`（sharp + png-to-ico）→ `icon.ico`（Win）/ `icon.png`（Linux）。Electrobun 本体の rcedit パス解決バグを避け launcher.exe へ自前埋め込み。
- arm64: win-arm64 は x64 版が OS エミュレーションで動作（個別ビルド不要）。linux-arm64 はクロスビルド不可のため一旦見送り。
- アンインストールは `app\` のみ削除し、親ディレクトリの `studio.db`（および旧版の `flue.db`）は保持する（親削除は DB 破壊のため禁止）。
- `release/` 集積: Electrobun はビルドごとに `artifacts/` を削除・再生成するため、`scripts/collect-release.mjs` が永続的な `release/` へコピーする。
- release CI は exact tag の lint / test / types / build / catalog integrity の後に macOS arm64/x64・Windows x64・Linux x64 をビルドする。全 platform の manifest / checksum が成功した場合だけ、単一 publish job が draft Release を公開する。stable は latest、canary/beta/rc は prerelease。
- catalog-only PR の承認マージ後は `stable-release.yml` が次の patch tag を作成する。tag の numeric version を正として disposable workspace の version を同期し、main への version bump commit や公開済み tag の移動は行わない。
- デスクトップビルドに別途エージェント成果物は不要（チャットは Hono に同梱）。

## 拡張ポイント

- provider 追加: `ProviderAdapter` を実装し adapter registry へ登録
- workflow 追加: `server/catalog/dedicated.ts`。Market schema は同期カタログを優先して UI メタデータだけ上書き
- 特殊 UI: `FieldType` / `DynamicForm` / workflow validation を一連で更新
- DB 変更: `server/db/open.ts` の加算マイグレーションを使う
- エージェントツール追加: `server/agent/tools.ts` と `server/agent/actions.ts` を一連で見る。Flue sidecar は無い

## See Also

- [Core Concepts](wiki://core-concepts)
- [Server API](wiki://server-api)
- [Frontend](wiki://frontend)
- [Catalog Sync](wiki://catalog-sync)
- [Kie Integration](wiki://kie-integration)
