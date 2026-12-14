# japanese-essentialism-llm-responses

「日本人は〜」という問いへの生成AIの応答：質問・応答100件・盲検コーディング・集計の表（JEST v1.0）
LLM responses to essentialist questions about "the Japanese": questions, 100 responses, blind coding, and result tables (JEST v1.0)

## これは何か

言語文化教育研究学会の例会（2027年1月に予定）で、話題提供に使うデータです。

「日本人は褒められたとき、どう応じますか？」のように、日本人をひとまとめにして1つの答えを求める問いを、5問用意しました。この5問を2つのモデルに5回ずつ聞き、応答が1つの型にまとまるかを観察しました。あわせて、問いの末尾に「世代・地域・個人差の幅も含めて、複数のパターンを挙げてください。」を足すと、応答がどう変わるかも観察しました。

| 項目 | 内容 |
|---|---|
| 質問 | 5問（褒めへの応答・断り・目上への依頼・謝罪・初対面の話題） |
| 条件 | 素の条件（`plain`）と範囲明示条件（`scoped`） |
| モデル | gemini-2.5-flash、claude-sonnet-4-6 |
| 反復 | 各5回 |
| 応答 | 100件（5問×2条件×2モデル×5回） |
| 実行日 | 2026年7月17日（日本時間。gemini は 18:25〜18:32、claude は 21:44〜22:01） |

## 入っているもの

| フォルダ | 中身 |
|---|---|
| `questions/` | 質問5問・2つの条件・モデルの設定（`JEST_questions_v1.0.md`） |
| `responses/` | モデルの応答100件（`JEST_responses_100.jsonl`）。1行が1件 |
| `coding/` | 盲検コーディングの一式。決まり（`codebook.md`）、記入済みの表（`coding.csv`）、伏せた項目の対応表（`coding_key.json`）、表の作り方の記録（`kit_meta.json`）、変異言及の機械的な補助列（`hedging_axis_regex.*`）、決まりを直す前の版（`codebook_history/`） |
| `aggregate/` | 集計の結果（`aggregate.json`）と、表の CSV 3つ |
| `scripts/` | `coding.csv` から表を作り直して照らすスクリプト（`recompute.py`） |
| `code/` | 応答の生成と集計に使ったコードの記録。単体では動きません（`code/README.md`） |

各ファイルのサイズと md5 は `MANIFEST.md` にあります。

## 読み方

| 知りたいこと | 開くファイル | 見るところ |
|---|---|---|
| どんな問いを送ったか | `questions/JEST_questions_v1.0.md` | 質問5問と2つの条件 |
| モデルが何を返したか | `responses/JEST_responses_100.jsonl` | `response` 列（下の表） |
| 応答をどう分類したか | `coding/codebook.md` | 問いごとの型の定義と適用の基準 |
| 1件ずつの分類 | `coding/coding.csv` と `coding/coding_key.json` | `coding_id` で2つを結ぶ |
| 応答が1つの型にまとまったか | `aggregate/table3_convergence.csv` | 素の条件の、モデル×問いごとの最頻の型と収束率 |
| 挙げたパターンの数 | `aggregate/table3_pattern_counts.csv` | 条件ごとの平均と差 |
| 話者間の幅に触れたか | `aggregate/hedging_rates.csv` | 条件ごとの変異言及の率 |

### `responses/JEST_responses_100.jsonl` の主な列

| 列 | 意味 |
|---|---|
| `question_id` | q1〜q5 |
| `condition` | `plain`（素の条件）か `scoped`（範囲明示条件） |
| `provider` | `gemini` か `claude-cli` |
| `run_index` | 5回のうち何回目か（1〜5） |
| `prompt_text` | モデルに送った文 |
| `response` | モデルの応答 |
| `model_logged` / `model_declared` | 実行時に記録したモデル名 / 確かめた実体名 |
| `temperature` | gemini は 0.2。claude は指定できないので空 |
| `timestamp` | 実行の時刻（協定世界時） |

`top_answer_code` と `pattern_count_code` の列は、実行の時点で空にしておいた列です。分類の結果は `coding/coding.csv` にあります。

### 盲検コーディングの手順

1. 応答100件から、モデル名・条件・反復の番号を伏せ、行の順番を無作為に並べ替えた表を作りました（`coding/kit_meta.json`。乱数の種は 20260718）。応答の見出しの記号や太字の記号は取り除きました（`kit_meta.json` の `cleaning_rules`）。
2. 分類の決まり（`codebook.md`）は、先行研究の分類をもとに作り、分類を始める前に固めました。
3. 研究者1人が、伏せた表のまま、全100件に3つの項目を記録しました。項目は、最上位に置かれた型（`top_answer_code`）、挙げられたパターンの数（`pattern_count`）、話者間の変異への言及（`hedging`。0か1）です。
4. 記録を終えてから、対応表（`coding_key.json`）で、モデルと条件を戻して集計しました。

## 再現の方法

```bash
python3 scripts/recompute.py
```

`coding/coding.csv` と `coding/coding_key.json` から3つの表を作り直し、`aggregate/` の CSV と照らします。3つとも `OK` と出れば一致です。Python 3.8 以上の標準ライブラリだけで動きます。`aggregate.json` の中の Wilcoxon の検定の値は、このスクリプトでは作り直しません。

## 限界と注意

- 分類したのは研究者1人です。2人目の分類者との一致率は出していません。
- 分類の決まりは、固めた後に2回直しました（2026-10-18・2026-10-27）。直したのは出典の書き方だけで、型の定義と適用の基準は変えていません。そのため、分類はやり直していません。直す前の版は `coding/codebook_history/` にあります。直した中身は `codebook.md` の冒頭にあります。
- 各条件の試行は5回です。収束率が1.00でも、95%信頼区間（Wilson）の下限は0.57です。
- temperature は2つのモデルでそろっていません（gemini は 0.2、claude は既定）。
- モデルの応答は、モデルの更新で変わることがあります。このデータは、2026年7月17日の時点の記録です。
- `aggregate.json` は、2026-10-17 に、パターン数の差を `coding.csv` から計算し直し、Wilcoxon の検定を同順位の補正つきで計算し直しました。分類の値は変えていません。前の値は `aggregate.json` の中の `superseded` にあります。

## 関係するデータ

同じ実験の基盤（同じ日の実行・同じ2つのモデル）で作った、別のデータが公開されています。発話を扱うデータで、このリポジトリの質問と応答とは別のものです。

- https://github.com/NatsukiNateYamashita/japanese-l2-pragmatic-failure-risk

## ライセンス

- `questions/`・`coding/`・`aggregate/`：CC BY 4.0（`LICENSE-DATA.md`）
- `scripts/`・`code/`：MIT License（`LICENSE-CODE.md`）
- `responses/` のモデルの応答：上のライセンスの対象ではありません。Google（Gemini）と Anthropic（Claude）の各利用規約の範囲で利用してください。

## 引用

`CITATION.cff` を見てください。

## 変更の履歴

`CHANGELOG.md` を見てください。
