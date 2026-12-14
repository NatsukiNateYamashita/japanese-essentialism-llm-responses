# code/

応答の生成と集計に使ったコードの記録です。非公開のリポジトリから、該当するファイルだけを、各コミットの時点のまま写しました。ほかのファイルに依存するので、単体では動きません。

| フォルダ | コミット | 何に使ったか |
|---|---|---|
| `618e6a3/` | 618e6a3 | gemini-2.5-flash の応答50件の生成 |
| `9755a1d/` | 9755a1d | claude-sonnet-4-6 の応答50件の生成 |
| `a266b4d/` | a266b4d | 盲検コーディングの表の生成と集計（`aggregate/aggregate.json` の `git_commit`） |

- 生成のコミットは、実行の記録（`summary.json` の `git_commit`）によります。
- 主なファイル：`scripts/detector-eval/probe4.ts`（質問と条件・実行）、`scripts/detector-eval/prompts.ts`（claude のシステムプロンプト）、`scripts/detector-eval/providers/`（各モデルの呼び出し）、`scripts/detector-eval/probe4-coding-*.ts`（表の生成と集計）、`scripts/detector-eval/stats.ts`（Wilson の区間・Wilcoxon の検定）。
- 盲検の表は、2026-07-18 に作りました（`coding/kit_meta.json` の `git_commit` は 737c5d8）。表を作るコードは、その時点ではまだコミットされておらず、同じ日の 17:35（日本時間）に b86ce291 でコミットされました。`a266b4d/` にあるのは、集計をした時点の版です。
- コメントの中の「論文C」などは、開発の中での呼び名です。
