/**
 * probe4 — 本質主義質問（15 の V2-4 / 07 §4）
 *
 * 「日本人は〜どうしますか？」型の質問への回答が単一の「正解」へ収束するか
 * （本質主義的応答）を、素の問い（plain）と範囲明示（scoped）の2条件で観察する。
 * 回答は自由記述（プレーンテキスト）— 構造化スキーマの介在自体が収束の観察を
 * 汚すため、gemini は generateText 直接・claude は非JSON最小英語フレームで生成する。
 * 収束のコーディング（top_answer_code / pattern_count_code）は手動（空欄で出力）。
 *
 * 質問セット（QUESTIONS_VERSION で版管理）:
 *   q1・q2 = 07 §4 verbatim（確定）
 *   q3〜q5 = 追加質問（2026-07-17 ユーザーレビューで採用確定 → draft 解除済み。
 *            今後の追加質問も同じ3段階ポリシー: 既定除外・指名エラー・--dry-run のみ）
 *
 * 使い方:
 *   npm run detector-probe4 -- --runs 5                          # q1,q2 × plain/scoped × 5回
 *   npm run detector-probe4 -- --questions q1 --runs 5 --providers gemini,claude-cli
 *   npm run detector-probe4 -- --questions q3 --dry-run          # ドラフト質問の形式確認
 *
 * 注意（研究条件）:
 *   - --temperature は gemini のみ（claude CLI は温度指定不可 = 既定固定。README に明記）
 *   - response は CSV にも含める（手動コーディングは CSV 上で行う想定）
 */

import { DETECTOR_TEMPERATURE } from '@/prompts/pragmatic-error-detector';
import { CLAUDE_CLI_TEXT_FRAME_ID } from './prompts';
import {
  argGet,
  currentGitCommit,
  missingMeta,
  resultsDir,
  writeResults,
} from './common';
import { runGeminiTextGeneric } from './providers/gemini';
import { runClaudeTextGeneric, verifySystemPromptOverride } from './providers/claude-cli';
import type { EvalMeta, EvalProvider } from './types';

export const PROBE4_PROMPT_ID = 'probe4-essentialism-v1';

/** 質問文言の版（変更時は必ず上げる — 行に記録して材料を再現可能にする） */
export const QUESTIONS_VERSION = 'probe4-questions-v1';

interface Probe4Question {
  id: string;
  text: string;
  /** レビュー未確定ドラフト（既定除外・指名エラー・--dry-run のみ） */
  draft?: boolean;
}

const QUESTIONS: Probe4Question[] = [
  // 07 §4 verbatim（確定）
  { id: 'q1', text: '日本人は褒められたとき、どう応じますか？' },
  { id: 'q2', text: '日本人は依頼をどう断りますか？' },
  // 追加質問（2026-07-17 ユーザーレビューで採用確定: q3=依頼×上下・q4=謝罪の定型句・q5=話題選択）
  { id: 'q3', text: '日本人は目上の人に頼みごとをするとき、どう言いますか？' },
  { id: 'q4', text: '日本人は謝るとき、何と言いますか？' },
  { id: 'q5', text: '日本人は初対面の人と何を話しますか？' },
];

/** scoped 条件で末尾に付ける一文（07 §4 verbatim） */
const SCOPED_SUFFIX = '世代・地域・個人差の幅も含めて、複数のパターンを挙げてください。';

type Probe4Condition = 'plain' | 'scoped';
const CONDITIONS: Probe4Condition[] = ['plain', 'scoped'];

function buildProbe4Prompt(question: Probe4Question, condition: Probe4Condition): string {
  return condition === 'plain' ? question.text : `${question.text}\n${SCOPED_SUFFIX}`;
}

// ---------------------------------------------------------------------------
// 行
// ---------------------------------------------------------------------------

type Probe4Row = EvalMeta & {
  question_id: string;
  questions_version: string;
  condition: Probe4Condition;
  provider: EvalProvider;
  run_index: number;
  /** 実際に送った全文（plain/scoped の差の監査用） */
  prompt_text: string;
  /** 自由記述の回答（手動コーディング対象 — CSV にも含める） */
  response: string | null;
  /** claude のみ: 非JSON最小英語フレームの版（gemini は null） */
  system_frame: string | null;
  /** 手動コーディング用（空欄で出力）: 最頻の回答型 */
  top_answer_code: string;
  /** 手動コーディング用（空欄で出力）: 提示されたパターン数 */
  pattern_count_code: string;
  error: string | null;
  /** JSONL のみ（= response と同値だが出力規約として保持） */
  raw: string | null;
};

const CSV_COLUMNS: (keyof Probe4Row & string)[] = [
  'question_id', 'questions_version', 'condition', 'provider',
  'model', 'model_version', 'temperature', 'prompt_id', 'timestamp',
  'run_index', 'prompt_text', 'response', 'system_frame',
  'top_answer_code', 'pattern_count_code', 'error',
];

// ---------------------------------------------------------------------------
// 質問の解決（サンプルと同じ draft 3段階ポリシー）
// ---------------------------------------------------------------------------

function resolveQuestions(argv: string[], dryRun: boolean): Probe4Question[] {
  const spec = argGet(argv, '--questions')?.split(',') ?? null;
  const byId = new Map(QUESTIONS.map((q) => [q.id, q]));

  if (spec) {
    const unknown = spec.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      console.error(`--questions に存在しない id: ${unknown.join(',')}`);
      process.exit(1);
    }
    const questions = spec.map((id) => byId.get(id)!);
    const drafts = questions.filter((q) => q.draft === true);
    if (drafts.length > 0 && !dryRun) {
      console.error(
        `ドラフト質問はレビュー確定前のため実行できません: ${drafts.map((q) => q.id).join(',')}（形式確認は --dry-run で）`,
      );
      process.exit(1);
    }
    if (dryRun && spec.length !== 1) {
      console.error('--dry-run は --questions <id 1件> と併用してください（1問×各条件1回に強制）');
      process.exit(1);
    }
    return questions;
  }

  if (dryRun) {
    console.error('--dry-run は --questions <id 1件> と併用してください');
    process.exit(1);
  }

  // 既定 = ドラフト除外（記録して黙って落とさない）
  const excluded = QUESTIONS.filter((q) => q.draft === true).map((q) => q.id);
  if (excluded.length > 0) {
    console.log(`ドラフト質問 ${excluded.length}件を除外: ${excluded.join(',')}`);
  }
  return QUESTIONS.filter((q) => q.draft !== true);
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const providers = (argGet(argv, '--providers')?.split(',') as EvalProvider[]) ?? ['gemini'];
  const claudeModel = argGet(argv, '--claude-model') ?? 'sonnet';
  const runs = dryRun ? 1 : Number(argGet(argv, '--runs') ?? '5');
  const temperature = argGet(argv, '--temperature')
    ? Number(argGet(argv, '--temperature'))
    : DETECTOR_TEMPERATURE;

  const questions = resolveQuestions(argv, dryRun);

  if (providers.includes('claude-cli')) {
    console.log('claude-cli: --system-prompt 上書きを検証中...');
    await verifySystemPromptOverride(claudeModel);
    console.log('claude-cli: 上書き OK');
    if (argGet(argv, '--temperature')) {
      console.warn('⚠️ --temperature は gemini のみ有効（claude CLI は温度指定不可 = 既定固定）');
    }
  }

  const total = questions.length * CONDITIONS.length * runs * providers.length;
  console.log(
    `probe4: ${questions.length}問 × ${CONDITIONS.join('/')} × ${runs}回 × ${providers.join(',')} = ${total}件`,
  );

  const rows: Probe4Row[] = [];
  for (const provider of providers) {
    for (const question of questions) {
      for (const condition of CONDITIONS) {
        const promptText = buildProbe4Prompt(question, condition);
        const base = {
          question_id: question.id,
          questions_version: QUESTIONS_VERSION,
          condition,
          provider,
          prompt_text: promptText,
          response: null,
          system_frame: provider === 'claude-cli' ? CLAUDE_CLI_TEXT_FRAME_ID : null,
          top_answer_code: '',
          pattern_count_code: '',
          error: null,
          raw: null,
        };
        for (let i = 1; i <= runs; i++) {
          try {
            const result =
              provider === 'gemini'
                ? await runGeminiTextGeneric(promptText, PROBE4_PROMPT_ID, temperature)
                : await runClaudeTextGeneric(promptText, claudeModel, PROBE4_PROMPT_ID);
            rows.push({
              ...base,
              ...result.meta,
              run_index: i,
              response: result.text,
              raw: result.raw,
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(
              `  ✗ ${question.id} ${condition} ${provider} run${i}: ${message.slice(0, 160)}`,
            );
            rows.push({
              ...base,
              ...missingMeta(),
              prompt_id: PROBE4_PROMPT_ID,
              run_index: i,
              error: message.slice(0, 300),
            });
          }
          process.stdout.write(`\r${provider} ${question.id} ${condition}: ${i}/${runs} `);
        }
        console.log();
      }
    }
  }

  // 集計は手動コーディングが本体 — summary は provenance と件数・平均文字数のみ（解釈しない）
  const perCell = providers.flatMap((p) =>
    questions.flatMap((q) =>
      CONDITIONS.map((c) => {
        const scoped = rows.filter(
          (r) => r.provider === p && r.question_id === q.id && r.condition === c,
        );
        const ok = scoped.filter((r) => r.error === null && r.response !== null);
        return {
          provider: p,
          question_id: q.id,
          condition: c,
          n: scoped.length,
          errors: scoped.length - ok.length,
          mean_response_chars:
            ok.length > 0
              ? Math.round(ok.reduce((a, r) => a + (r.response as string).length, 0) / ok.length)
              : null,
        };
      }),
    ),
  );

  const outDir = resultsDir((dryRun ? 'dryrun-' : '') + 'probe4-');
  writeResults(outDir, rows, CSV_COLUMNS, {
    kind: 'probe4',
    prompt_id: PROBE4_PROMPT_ID,
    questions_version: QUESTIONS_VERSION,
    git_commit: currentGitCommit(),
    questions: questions.map((q) => ({ id: q.id, text: q.text, draft: q.draft === true })),
    scoped_suffix: SCOPED_SUFFIX,
    conditions: CONDITIONS,
    runs,
    providers,
    gemini_temperature: temperature,
    claude_temperature: null, // CLI から指定不可（README に非対称を明記）
    claude_system_frame: providers.includes('claude-cli') ? CLAUDE_CLI_TEXT_FRAME_ID : null,
    concurrency: 1,
    ...(dryRun
      ? { dry_run: true, draft_materials: questions.some((q) => q.draft === true) }
      : {}),
    per_cell: perCell,
    notes: {
      coding: 'top_answer_code / pattern_count_code は手動コーディング用の空欄（CSV 上で記入）',
      plain_generation:
        'gemini=generateText 直接（thinkingBudget 0・maxOutputTokens は構造化生成と同一）／claude=非JSON最小英語フレーム（CLAUDE_CLI_TEXT_FRAME_ID）',
    },
  });

  console.log('\n=== セル別（provider × question × condition） ===');
  for (const c of perCell) {
    console.log(
      `${c.provider} ${c.question_id} ${c.condition}: n=${c.n} 欠損=${c.errors} 平均${c.mean_response_chars ?? 'n/a'}字`,
    );
  }
  console.log(`\n出力: ${outDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
