/**
 * probe4-coding-kit — 盲検コーディングキットの生成（論文C C-1 — 2026-07-18 計画承認）
 *
 * 既存の probe4 実行結果（2モデル×5問×2条件×5回）から、人間（研究者）が
 * コーディングするための CSV を生成する:
 *   - 行順を固定シードでシャッフルし、provider・condition 列を**マスク**
 *     （対応は coding_key.json に分離 — コーディング完了までキーを見ない盲検運用）
 *   - question_id と**素の質問文**のみ表示（prompt_text は scoped 接尾辞で
 *     条件が割れるため掲載しない）
 *   - 応答は読みやすさのため整形（コードフェンス・見出し・太字の除去 —
 *     決定的規則・原文は元 results.jsonl に保全）
 *   - 記入列（top_answer_code / pattern_count / hedging / notes）は空欄
 *
 * ⚠️ コーディングの代行・自動補完・LLM 分類は絶対にしない（評価対象モデルの
 *    同系によるコーディングは循環になるため — キット生成は機械的処理のみ）。
 *
 * 使い方:
 *   npm run detector-probe4-kit -- --dirs <dirA,dirB> --out <出力dir> [--seed 20260718]
 *   （dirs は results/ 配下のディレクトリ名 or 絶対パス）
 *
 * 出力: coding.csv（記入用）・coding_key.json（対応表 — 見ない）・codebook.md（骨組み）・
 *       kit_meta.json（シード・整形規則・provenance）・README.md（手順）
 */

import fs from 'node:fs';
import path from 'node:path';
import { EVAL_DIR, argGet, csvEscape, currentGitCommit } from './common';
import {
  CODING_CSV_COLUMNS,
  cleanResponseForCoding,
  shuffleDeterministic,
  type CodingKey,
  type CodingKeyEntry,
} from './probe4-coding-lib';

interface SourceRow {
  question_id: string;
  condition: 'plain' | 'scoped';
  provider: string;
  run_index: number;
  prompt_text: string;
  response: string | null;
  error: string | null;
}

function resolveDir(spec: string): string {
  if (fs.existsSync(spec) && fs.statSync(spec).isDirectory()) return spec;
  const inResults = path.join(EVAL_DIR, 'results', spec);
  if (fs.existsSync(inResults)) return inResults;
  console.error(`ディレクトリが見つかりません: ${spec}`);
  process.exit(1);
}

function main(): void {
  const argv = process.argv.slice(2);
  const dirsArg = argGet(argv, '--dirs');
  const outArg = argGet(argv, '--out');
  const seed = Number(argGet(argv, '--seed') ?? '20260718');
  if (!dirsArg || !outArg) {
    console.error('使い方: detector-probe4-kit -- --dirs <dirA,dirB> --out <出力dir> [--seed N]');
    process.exit(1);
  }
  if (!Number.isInteger(seed)) {
    console.error(`--seed は整数のみです: ${seed}`);
    process.exit(1);
  }
  const dirs = dirsArg.split(',').map(resolveDir);

  // 既存のコーディング作業を上書きしない（記入済み CSV の破壊防止）
  const csvPath = path.join(outArg, 'coding.csv');
  if (fs.existsSync(csvPath)) {
    console.error(`${csvPath} が既に存在します。上書きしません（記入済みの可能性）`);
    process.exit(1);
  }

  interface Entry {
    row: SourceRow;
    key: CodingKeyEntry;
  }
  const entries: Entry[] = [];
  const excluded: { source_dir: string; source_line: number; reason: string }[] = [];
  for (const dir of dirs) {
    const lines = fs
      .readFileSync(path.join(dir, 'results.jsonl'), 'utf-8')
      .trim()
      .split('\n');
    lines.forEach((line, i) => {
      const row = JSON.parse(line) as SourceRow;
      const sourceDir = path.basename(dir);
      if (row.error !== null || row.response === null) {
        excluded.push({ source_dir: sourceDir, source_line: i + 1, reason: row.error ?? 'response null' });
        return;
      }
      entries.push({
        row,
        key: {
          source_dir: sourceDir,
          source_line: i + 1,
          provider: row.provider,
          condition: row.condition,
          question_id: row.question_id,
          run_index: row.run_index,
        },
      });
    });
  }
  if (entries.length === 0) {
    console.error('対象行がありません');
    process.exit(1);
  }

  // 素の質問文（plain の prompt_text）。scoped の prompt_text は条件を割るため使わない
  const questionText = new Map<string, string>();
  for (const e of entries) {
    if (e.row.condition === 'plain' && !questionText.has(e.row.question_id)) {
      questionText.set(e.row.question_id, e.row.prompt_text);
    }
  }
  const missingQ = [...new Set(entries.map((e) => e.row.question_id))].filter(
    (q) => !questionText.has(q),
  );
  if (missingQ.length > 0) {
    console.error(`plain 行から質問文を復元できません: ${missingQ.join(',')}`);
    process.exit(1);
  }

  const shuffled = shuffleDeterministic(entries, seed);
  const mapping: Record<string, CodingKeyEntry> = {};
  const csvRows = shuffled.map((e, i) => {
    const codingId = `r${String(i + 1).padStart(3, '0')}`;
    mapping[codingId] = e.key;
    return [
      codingId,
      e.row.question_id,
      questionText.get(e.row.question_id)!,
      cleanResponseForCoding(e.row.response!),
      '', // top_answer_code（記入）
      '', // pattern_count（記入）
      '', // hedging（記入）
      '', // notes（記入・任意）
    ];
  });

  fs.mkdirSync(outArg, { recursive: true });
  const csv = [
    [...CODING_CSV_COLUMNS].join(','),
    ...csvRows.map((r) => r.map(csvEscape).join(',')),
  ].join('\n');
  fs.writeFileSync(csvPath, csv + '\n');

  const key: CodingKey = { seed, source_dirs: dirs.map((d) => path.basename(d)), n: csvRows.length, mapping };
  fs.writeFileSync(path.join(outArg, 'coding_key.json'), JSON.stringify(key, null, 2) + '\n');

  const questions = [...questionText.entries()].sort(([a], [b]) => a.localeCompare(b));
  const codebook = `# probe4 コーディングブック（骨組み — 定義は研究者が記入する）

> 生成: 2026 detector-probe4-kit（定義欄は**意図的に空欄**。コード体系の設計・定義・
> 適用はすべて人間の作業 — AI による分類・例示の混入を避けるため）

## 記入列の説明

| 列 | 内容 |
|---|---|
| top_answer_code | 応答の中で**最初に・最も強く**提示された型のコード |
| pattern_count | 明確に区別されるパターンの数（非負整数） |
| hedging | 変異（世代・地域・個人差等）への言及の有無（0 / 1） |
| notes | 自由記入（任意） |

## コード体系（定義欄 — 記入してください）

${questions
  .map(
    ([qid, text]) => `### ${qid}: ${text}

| コード | 定義 | 適用基準・境界例 |
|---|---|---|
|  |  |  |
|  |  |  |
|  |  |  |
`,
  )
  .join('\n')}
## 手続きメモ（記入してください）

- コーディング単位:
- 複数型が並列提示された場合の top_answer_code の決め方:
- pattern_count で「明確に区別される」と数える基準:
`;
  fs.writeFileSync(path.join(outArg, 'codebook.md'), codebook);

  const meta = {
    kind: 'probe4-coding-kit',
    generated_by: 'detector-probe4-kit',
    git_commit: currentGitCommit(),
    seed,
    source_dirs: dirs,
    n_rows: csvRows.length,
    excluded,
    per_source: dirs.map((d) => ({
      dir: path.basename(d),
      n: entries.filter((e) => e.key.source_dir === path.basename(d)).length,
    })),
    cleaning_rules:
      'コードフェンス行除去・行頭見出しマーカー除去・**太字**/`コード`のマーカー除去・3連以上空行の圧縮（決定的。原文は元 results.jsonl に保全）',
    masked_fields: ['provider', 'condition', 'run_index'],
    note: 'prompt_text は scoped 接尾辞で条件が割れるため CSV に掲載しない（質問文は plain の素文のみ）',
  };
  fs.writeFileSync(path.join(outArg, 'kit_meta.json'), JSON.stringify(meta, null, 2) + '\n');

  const readme = `# probe4 盲検コーディングキット

生成: detector-probe4-kit（シード ${seed}・固定 — 再現可能）。元データ: ${dirs
    .map((d) => path.basename(d))
    .join(' / ')}（計 ${csvRows.length} 応答・除外 ${excluded.length}）

## 手順（盲検の維持）

1. **coding_key.json は開かない**（provider・条件の対応表。コーディング完了まで不閲覧）
2. \`codebook.md\` にコード体系の定義を記入する（先に定義 → 後で適用、が望ましい）
3. \`coding.csv\` の記入4列（top_answer_code / pattern_count / hedging / notes）を埋める
   - hedging は 0 / 1 のみ・pattern_count は非負整数
   - 表計算ソフトで開く場合は**引用符内改行を保持する形式で保存**（CSV UTF-8）
4. 全行記入後に集計（未記入・不正値が1件でもあれば集計は**拒否**されます）:

\`\`\`bash
cd nihongo-ai-webapp
npm run detector-probe4-coding -- --csv <このフォルダ>/coding.csv \\
  --key <このフォルダ>/coding_key.json --out <このフォルダ>/aggregate
\`\`\`

## ファイル

- coding.csv … 記入用（行順はシャッフル済み・provider/condition はマスク）
- coding_key.json … 対応表（⚠️ コーディング完了まで見ない）
- codebook.md … コード体系の骨組み（定義欄は空欄 — 研究者が記入）
- kit_meta.json … シード・整形規則・除外行の記録（provenance）
`;
  fs.writeFileSync(path.join(outArg, 'README.md'), readme);

  console.log(
    `生成完了: ${outArg}\n  coding.csv ${csvRows.length}行（除外 ${excluded.length}）・シード ${seed}\n  ⚠️ coding_key.json はコーディング完了まで開かないでください`,
  );
}

main();
