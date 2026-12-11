<p align="center">
  <a href="README.md">English</a> | <a href="README.zh.md">中文</a> | <a href="README.es.md">Español</a> | <a href="README.fr.md">Français</a> | <a href="README.hi.md">हिन्दी</a> | <a href="README.it.md">Italiano</a> | <a href="README.pt-BR.md">Português (BR)</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/mcp-tool-shop-org/brand/main/assets/logo.jpg" alt="Brand" width="400">
</p>

<p align="center">
  <a href="https://github.com/mcp-tool-shop-org/brand/actions/workflows/ci.yml"><img src="https://github.com/mcp-tool-shop-org/brand/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://codecov.io/gh/mcp-tool-shop-org/brand"><img src="https://codecov.io/gh/mcp-tool-shop-org/brand/graph/badge.svg" alt="Coverage"></a>
  <a href="https://www.npmjs.com/package/@mcptoolshop/brand"><img src="https://img.shields.io/npm/v/@mcptoolshop/brand" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License"></a>
  <a href="https://mcp-tool-shop-org.github.io/brand/"><img src="https://img.shields.io/badge/Landing_Page-live-blue" alt="Landing Page"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/mcp-tool-shop-org/brand"><img src="https://api.scorecard.dev/projects/github.com/mcp-tool-shop-org/brand/badge" alt="OpenSSF Scorecard"></a>
  <a href="https://www.bestpractices.dev/en/projects/17816"><img src="https://www.bestpractices.dev/projects/17816/badge" alt="OpenSSF Best Practices"></a>
</p>

<p align="center">
  Centralized brand asset registry for the <a href="https://github.com/mcp-tool-shop-org">mcp-tool-shop-org</a> GitHub org.<br>
  One repo holds every logo. Every README points here. Update once, update everywhere.
</p>

---

## なぜ

各リポジトリがロゴの独自のコピーを持つ場合、重複、ずれ、および不整合が発生します。ブランド変更は、100 以上のリポジトリを検索することを意味します。このリポジトリはそれを解決します。ロゴはここに保存され、README ファイルは `raw.githubusercontent.com` URL を介してそれらを参照します。

## 構造

```
logos/
  <slug>/
    readme.png       # THE logo — one canonical image, format preserved as-is
    gallery/          # optional — a named collection of N extra showcase images
      side.png
      back.png
    model/            # optional — 3D model + switchable evidence channels (Git LFS)
      asset.glb
      ch_flat.webp
      view.json
manifest.json     # SHA-256 integrity hashes for every asset, tagged by role
docs/
  handbook.md     # Lessons learned from migrating 100+ repos
```

組織全体に数百のロゴが存在します。PNG は PNG のまま、JPEG は JPEG のままです。形式はビルドターゲットではなく、ブランドの決定事項です。

スラグの `readme.<ext>` は、常に単一の標準ロゴです。スラグには、追加の表示画像のサブフォルダーが 1 つ含まれる場合があります（スプライトパックのキャラクターの回転図、ツールのスクリーンショットセット）。マニフェストは、すべての画像ファイルを同じように扱うのではなく、各アセットの `role` を明示的にタグ付けします。下記「[ギャラリーと動的な README](#ギャラリーと動的な-readme)」を参照してください。

## CLI

```bash
npm install -g @mcptoolshop/brand

# Verify all logos match their manifest hashes
brand verify

# Regenerate manifest after adding/replacing a logo
brand manifest

# CI mode — fail if manifest is out of date
brand manifest --check

# Show registry summary — counts, formats, sync status
brand stats
brand stats --json

# Audit repos for broken refs, badge collisions, indentation traps
brand audit --repos /path/to/clones

# Audit against the live org without cloning anything, and reconcile the
# registry against it — reports renamed, archived, and orphaned slugs.
# Opt-in network access; needs GH_TOKEN or GITHUB_TOKEN.
brand audit --remote --org mcp-tool-shop-org

# Show a slug's asset history from git — added/changed/removed, with hashes
brand history <slug>
brand history <slug> --limit 5 --json

# Remove a slug (or just one of its galleries). Destructive, so --yes is
# required; --dry-run shows exactly what would go first.
brand remove <slug> --dry-run
brand remove <slug> --yes
brand remove <slug> --gallery turnarounds --yes

# Migrate READMEs to point at brand repo (dry run first)
brand migrate --repos /path/to/clones --dry-run
brand migrate --repos /path/to/clones

# Register a directory of images as a named gallery for a slug
brand add-gallery <slug> /path/to/turnarounds --dry-run
brand add-gallery <slug> /path/to/turnarounds

# Install a 3D model and its switchable channels for a slug (runs CHECK-CAT)
brand add-model <slug> --from /path/to/model-dir --dry-run
brand add-model <slug> --from /path/to/model-dir --yes

# Sync a consuming repo's README gallery block from the manifest
brand sync --slug <slug> --repos /path/to/clones --check
brand sync --slug <slug> --repos /path/to/clones
```

## 自動同期

毎週の GitHub アクション（`sync.yml`、月曜日の 06:00 UTC）は、組織内のすべてのリポジトリをスキャンしてロゴを検索し、新規または更新された同期管理アセットをダウンロードします（`.github/sync-brand-canonical.txt` にリストされているブランドの標準オーバーライドを保持します）、マニフェストを再生成し、PR を開くか更新します。また、`workflow_dispatch` を介して手動でトリガーすることもできます。

同期スクリプトは `scripts/sync-org-logos.sh` にあり、ローカルで実行できます。

```bash
# Preview what would change
./scripts/sync-org-logos.sh --dry-run

# Sync logos from the org
./scripts/sync-org-logos.sh
```

### セットアップ（1 回のみ、フォークごとに）

同期ワークフローは PR を開くため、それを行うための権限が必要です。リポジトリの設定で、次のいずれかを選択します。

1. **アクションによる PR 作成を有効にします。** 設定 -> アクション -> 全般 -> 「GitHub アクションがプルリクエストを作成および承認できるようにする」-> オン。最も簡単な方法です。追加のシークレットを管理する必要はありません。([GitHub ドキュメント](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#preventing-github-actions-from-creating-or-approving-pull-requests))
2. **`SYNC_PAT` リポジトリシークレットを提供します。** `contents:write`、`pull-requests:write`、および `issues:write` のスコープを持つ、個人用アクセス トークン。この方法では、自動 PR で下流の CI もトリガーされます（デフォルトの `GITHUB_TOKEN` はトリガーされません）。

これらのいずれかを設定しない場合、毎週のワークフローは、権限エラーにより `gh pr create` で PR を開くことができません。

### トラブルシューティング

| 症状 | 原因 | 修正 |
| --- | --- | --- |
| `gh pr create` 403 | 上記のいずれかのセットアップオプションが構成されていません | 上記からオプション 1 または 2 を選択します |
| 毎週のワークフローは PR を開かず、何も変更されません | すべての組織リポジトリにはロゴがありません。または、ロゴはすでに一致しています。 | 想定通りです。何も行わない実行は正常です。 |
| マニフェストの検証に失敗しました | ロゴはダウンロードされましたが、マニフェストのハッシュが一致しません | `sync-failure` の問題が自動的に作成されます。ローカルで `brand manifest && brand verify` を再実行します。 |
| 同期 PR によって、不適切なロゴが導入されました | 上流リポジトリが、破損した、または内容が正しくない画像を公開しました | マージを元に戻します: `git revert <merge-sha> && brand manifest && git commit --amend --no-edit && git push`。[SECURITY.md](SECURITY.md#incident-response) を参照してください。 |

## ギャラリーと動的な README

一部の製品では、スラグごとに 1 つ以上の表示画像が必要です。スプライトパックの 8 方向のキャラクターの回転図、ツールのスクリーンショットセットなどです。`brand` は、これらを匿名な追加ファイルの山ではなく、単一の標準ロゴとは異なる、ファーストクラスの **ギャラリー** として扱います。

```bash
# Register a directory of images as a gallery (idempotent — re-run any time
# source-dir changes; new files are added, changed files updated, deleted
# files removed. Regenerates manifest.json automatically.)
brand add-gallery pirate-raiders-3d-2 /path/to/turnarounds
```

そのギャラリーを **使用するリポジトリの README** にレンダリングし、ギャラリーが変更されたときに同期を維持するには、README の任意の場所にマーカーペアを配置します。

```html
<!-- brand:gallery:start slug="pirate-raiders-3d-2" -->
<!-- brand:gallery:end -->
```

次に、次を実行します。

```bash
brand sync --slug pirate-raiders-3d-2 --repos /path/to/clones
```

`sync`は、マニフェストに基づいて、マーカー間のすべての要素を再生成します。入力が変更されない限り、毎回同じ結果を出力するため、CIとの連携がスムーズに行えます。`--check`は、ファイルへの書き込みなしに、変更を報告します（READMEが古い場合は終了コード1、最新の場合は0）。これを、利用するリポジトリのCIに、`brand manifest --check`がこのリポジトリを制御するように同じ方法で組み込みます。これは**動的なREADME**セクションです。マーカーの周囲に手動で作成したコンテンツは変更されませんが、マーカー間のすべてのコンテンツは機械によって管理され、いつでも安全に再生成できます。`brand:gallery:`というプレフィックスは、名前空間が設定されているため、将来のブロックタイプ（バッジ、統計など）が、競合することなく同じREADMEを共有できます。

`brand audit` は、その違いも理解しています。1 つのスラグに対して複数のギャラリー `<img>` タグを持つ README は、潜在的なバッジの競合としてフラグが立てられなくなりました。まだマーカーブロックに接続されていない場合は、`audit` が `brand sync` を推奨します。

## ロゴを手動で追加する

1. ファイルを `logos/<slug>/readme.png` (または `.jpg`) に配置します。
2. `brand manifest` を実行して、整合性ハッシュを更新します。
3. ロゴと `manifest.json` の両方をコミットします。
4. CI は、プッシュ時にマニフェストを検証します。

手順 2 は忘れがちで、ローカルでは何も警告されません。ロゴは正常にコミットされ、サイトは正常にビルドされ、テストも正常にパスし、失敗はプッシュ後に CI でのみ表示されます。したがって、`pre-commit` フックが自動的に実行されます。`logos/` の変更をステージし、同じコミットで `manifest.json` を再生成してステージします。

これは、`npm install` (`prepare` 経由) にインストールされ、[`scripts/install-hooks.mjs`](scripts/install-hooks.mjs) を指し、`core.hooksPath` を [`.githooks/`](.githooks/) に指します。手動でインストールするには、次を実行します。

```bash
git config core.hooksPath .githooks
```

フックは、CLI を実行するため、`dist/` がビルドされている必要があります (`npm run build`)。また、`logos/` にステージされていない変更がある場合は、推測しません。マニフェストはワーキングツリーからハッシュ化されるため、それがコミットする内容と異なる場合、書き込むハッシュは、コミットに含まれていないバイトを記述します。`git commit --no-verify` はそれをスキップし、CI は同じ不変性を強制します。

## セキュリティ

| 側面 | 詳細 |
|--------|--------|
| **Data touched** | `logos/` (`add-gallery`、`add-model`、`remove` 経由で読み書き)、`manifest.json` (読み書き)、README ファイル (移行および同期中の読み書き — `sync` は `brand:gallery:start`/`end` マーカー間のコンテンツのみを書き換えます) に保存されているロゴ、ギャラリー、および 3D モデルファイル |
| **Data NOT touched** | テレメトリ、分析、ロゴ/ギャラリー/モデルファイルからのコード実行はありません |
| **Permissions** | ロゴ/ギャラリー/モデルファイル、マニフェスト、README を読み取ります。`manifest.json`、README (移行/同期のみ)、および `logos/<slug>/` (`add-gallery`、`add-model --yes`、および `remove --yes`) に書き込みます。 |
| **Network** | デフォルトでは、何もありません。`brand audit --remote` は唯一の例外であり、厳密にオプトインです。そのフラグがない場合、ネットワーク呼び出しは行われません。`sync`、`verify`、`manifest`、`stats`、`migrate`、`add-gallery`、`add-model`、`remove`、および `history` はすべて完全にオフラインです。 |
| **Telemetry** | 収集または送信されるデータはありません |

すべてのロゴは、`manifest.json`内のSHA-256個のハッシュによって追跡されます。CIは、`logos/`または`manifest.json`に影響を与えるすべてのプッシュに対して`brand manifest --check`を実行します。追跡されるのは、画像ファイル（`.png`、`.jpg`、`.jpeg`、`.svg`、`.webp`）と予約済みの`model/`アセット（`.glb`、`.png`、`.webp`、`.json`）のみであり、`logos/`内の他のファイルは無視されます。

**ハッシュが証明するものと証明しないもの。** 不一致は、偶発的な上書き、破損したファイル、またはディスクとマニフェスト間のずれを検出し、これらは日常的な問題です。ただし、これは意図的な改ざんを阻止するものではありません。書き込み権限を持つユーザーは、ロゴを置き換え、`brand manifest`を実行し、両方をコミットできます。その後、`verify`は問題なく実行されます。ハッシュは、ツリーが内部的に整合していることを証明するだけであり、その内容が承認されたことを証明するものではありません。このギャップを実際に埋めるのは、リポジトリの制御と、毎週の同期における差異検出機能です。これにより、すべてのレジストリロゴが、そのアップストリームリポジトリと照合されます。詳細は、[SECURITY.md](SECURITY.md#the-limit-of-the-manifest--read-this-before-trusting-it)および[`.github/SECURITY-CONTROLS.md`](.github/SECURITY-CONTROLS.md)を参照してください。

脆弱性レポートは、GitHubの[プライベートアドバイザリーチャンネル](https://github.com/mcp-tool-shop-org/brand/security/advisories/new)に送信されます。完全なポリシーについては、[SECURITY.md](SECURITY.md)を参照し、移行ハンドブックについては、[docs/handbook.md](docs/handbook.md)を参照してください。

## スコアカード

| カテゴリ | スコア |
|----------|-------|
| A. セキュリティ | 10 |
| B. エラー処理 | 10 |
| C. オペレーター向けドキュメント | 10 |
| D. リリース時の品質 | 10 |
| E. ID（ソフト） | 10 |
| **Overall** | **50/50** |

すべてのDラインは緑色です。Node 22/24 CIマトリックス（`engines.node >= 20`）、SHAで固定されたアクション、`npm audit`が`/`と`/site`に適用、Dependabotの設定、500以上の決定論的なテストと`fast-check`のプロパティファジング、tarballの内容、および完全なタグ/リリース/npmの整合性（2026-07-01に解決 — v1.0.2/v1.0.3はnpmに到達せず、git/CHANGELOGの整合性のために後からタグ付け）。

> 完全な監査：[SHIP_GATE.md](SHIP_GATE.md) · [SCORECARD.md](SCORECARD.md)

## ライセンス

[MIT](LICENSE)

---

<p align="center">
  Built by <a href="https://mcp-tool-shop.github.io/">MCP Tool Shop</a>
</p>
