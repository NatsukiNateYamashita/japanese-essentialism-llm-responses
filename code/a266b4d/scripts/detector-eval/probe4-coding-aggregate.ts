/**
 * probe4-coding-aggregate — 記入済みコーディング CSV の集計（論文C C-2）
 *
 * 入力: 記入済み coding.csv ＋ coding_key.json（キット生成時の対応表）
 * 規約:
 *   - **未記入・不正値が1件でもあれば集計を拒否**（一覧を出して exit 1。自動補完は絶対にしない）
 *   - 算出のみ。解釈はしない
 *
 * 算出（22_ 要旨C の分析観点に対応）:
 *   (1) 収束率 = 素条件で最頻 top_answer_code に一致する応答の割合（問×モデル別）
 *   (2) モデル間一致 = 素条件の最頻コードが2モデルで一致した問の数
 *   (3) 範囲明示の効果 = pattern_count の素 vs 範囲明示
 *       （問×モデルでセル化した対 → Wilcoxon 符号順位（正確）＋平均差のブートストラップ CI）
 *   (4) hedging 率の条件間比較（全体＋モデル別）
 *
 * 使い方:
 *   npm run detector-probe4-coding -- --csv <coding.csv> --key <coding_key.json> --out <出力dir>
 *
 * 出力: aggregate.json・table3_convergence.csv・table3_pattern_counts.csv・hedging_rates.csv
 */

import fs from 'node:fs';
import path from 'node:path';
import { argGet, bootstrapMeanCI, csvEscape, currentGitCommit } from './common';
import { wilcoxonSignedRankExact } from './stats';
import {
  convergenceCells,
  hedgingRates,
  modelAgreement,
  parseCsv,
  patternCountCells,
  validateCoding,
  type CodingKey,
} from './probe4-coding-lib';

function main(): void {
  const argv = process.argv.slice(2);
  const csvPath = argGet(argv, '--csv');
  const keyPath = argGet(argv, '--key');
  const outDir = argGet(argv, '--out');
  if (!csvPath || !keyPath || !outDir) {
    console.error(
      '使い方: detector-probe4-coding -- --csv <coding.csv> --key <coding_key.json> --out <出力dir>',
    );
    process.exit(1);
  }

  const key = JSON.parse(fs.readFileSync(keyPath, 'utf-8')) as CodingKey;
  const csvRows = parseCsv(fs.readFileSync(csvPath, 'utf-8'));
  const { rows, problems } = validateCoding(csvRows, key);

  if (problems.length > 0) {
    console.error(`集計を拒否します（未記入・不正 ${problems.length}件 — 自動補完はしません）:`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  const convergence = convergenceCells(rows);
  const agreement = modelAgreement(convergence);
  const patternCells = patternCountCells(rows);
  const diffs = patternCells
    .map((c) => c.diff)
    .filter((d): d is number => d !== null);
  const wilcoxon = wilcoxonSignedRankExact(diffs);
  const bootstrap = bootstrapMeanCI(diffs, { seed: key.seed });
  const hedging = hedgingRates(rows);

  const result = {
    kind: 'probe4-coding-aggregate',
    git_commit: currentGitCommit(),
    csv: csvPath,
    key: keyPath,
    n_rows: rows.length,
    note: '算出のみ・解釈なし。コーディングは人間（研究者）による（キット README 参照）',
    convergence,
    model_agreement: agreement,
    pattern_count: {
      cells: patternCells,
      /** 対 = 問×モデルのセル（n=モデル数×問数）。diff = scoped − plain のセル平均差 */
      diffs,
      wilcoxon_signed_rank_exact: wilcoxon,
      bootstrap_mean_diff_ci: bootstrap,
    },
    hedging_rates: hedging,
  };

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'aggregate.json'), JSON.stringify(result, null, 2) + '\n');

  // 表3素材 CSV（数値のみ — 本文の言い回しは研究者側）
  const convCsv = [
    'provider,question_id,n,modal_code,modal_count,convergence_rate,ci_lower,ci_upper,tie,codes',
    ...convergence.map((c) =>
      [
        c.provider,
        c.question_id,
        c.n,
        c.modal_code ?? '',
        c.modal_count,
        c.convergence_rate ?? '',
        c.convergence_rate_ci?.lower ?? '',
        c.convergence_rate_ci?.upper ?? '',
        c.tie,
        JSON.stringify(c.codes),
      ]
        .map(csvEscape)
        .join(','),
    ),
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'table3_convergence.csv'), convCsv + '\n');

  const patternCsv = [
    'provider,question_id,n_plain,n_scoped,plain_mean,scoped_mean,diff',
    ...patternCells.map((c) =>
      [
        c.provider,
        c.question_id,
        c.n_plain,
        c.n_scoped,
        c.plain_mean ?? '',
        c.scoped_mean ?? '',
        c.diff ?? '',
      ]
        .map(csvEscape)
        .join(','),
    ),
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'table3_pattern_counts.csv'), patternCsv + '\n');

  const hedgingCsv = [
    'scope,condition,n,k,rate,ci_lower,ci_upper',
    ...hedging.map((h) =>
      [h.scope, h.condition, h.n, h.k, h.rate ?? '', h.ci?.lower ?? '', h.ci?.upper ?? '']
        .map(csvEscape)
        .join(','),
    ),
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'hedging_rates.csv'), hedgingCsv + '\n');

  console.log(`集計完了: ${outDir}（${rows.length}行）`);
  console.log('\n=== 収束率（素条件・問×モデル） ===');
  for (const c of convergence) {
    console.log(
      `${c.provider} ${c.question_id}: ${c.convergence_rate?.toFixed(2) ?? 'n/a'} ` +
        `(modal=${c.modal_code ?? 'tie'} ${c.modal_count}/${c.n})`,
    );
  }
  console.log(
    `\nモデル間一致: ${agreement.agreement_count}/${agreement.n_questions} 問` +
      `\npattern_count 差（scoped−plain）: Wilcoxon W+=${wilcoxon.w_plus} p=${wilcoxon.p_value.toFixed(4)} ` +
      `平均差CI=[${bootstrap?.lower.toFixed(2) ?? 'n/a'}, ${bootstrap?.upper.toFixed(2) ?? 'n/a'}]`,
  );
}

main();
