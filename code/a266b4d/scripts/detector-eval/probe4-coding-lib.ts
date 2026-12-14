/**
 * probe4 盲検コーディング支援の純関数（論文C — 2026-07-18 計画）
 *
 * ⚠️ 役割の線引き（絶対制約）: 応答の分類（コーディング）は人間（研究者）が行う。
 * ここにあるのは盲検化・整形・突合・集計の**機械的処理のみ**で、
 * 分類の代行・自動補完・LLM による判定は一切含めない。
 *
 * - キット生成: シャッフル（固定シード・ユーザー承認済み）・provider/condition のマスク・
 *   読みやすさのための決定的な整形（原文は元 results.jsonl に保全）
 * - 集計: 記入済み CSV と coding_key.json の突合・未記入の拒否・
 *   収束率／モデル間一致／pattern_count 対比較（Wilcoxon・stats.ts）／hedging 率
 */

import { mulberry32 } from './common';
import { wilson, type ProportionCI } from './stats';

// ---------------------------------------------------------------------------
// CSV（RFC4180 — 引用符内の改行・エスケープ引用符を扱う。応答本文が複数行のため必須）
// ---------------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 整形（表示用のみ・決定的。原文は元 jsonl に保全 — 整形規則は kit_meta に記録）
// ---------------------------------------------------------------------------

/**
 * コーディング作業の読みやすさのための整形:
 *   1. コードフェンス行（``` のみ／```lang）を除去（内容は残す）
 *   2. 見出しマーカー（行頭 #）を除去
 *   3. 太字 **x** → x・インラインコード `x` → x
 *   4. 3連以上の空行を1空行に圧縮
 * 箇条書き（- / * / 数字）は構造情報のため残す。
 */
export function cleanResponseForCoding(text: string): string {
  const lines = text
    .split('\n')
    .filter((line) => !/^\s*```/.test(line))
    .map((line) => line.replace(/^(\s*)#{1,6}\s+/, '$1'));
  return lines
    .join('\n')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// 決定的シャッフル（Fisher–Yates × mulberry32 — シードは kit_meta / README に記録）
// ---------------------------------------------------------------------------

export function shuffleDeterministic<T>(items: T[], seed: number): T[] {
  const arr = [...items];
  const rand = mulberry32(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------------------------------------------------------------------------
// coding_key.json の型
// ---------------------------------------------------------------------------

export interface CodingKeyEntry {
  source_dir: string;
  /** 元 results.jsonl 内の行番号（1始まり — 原文への正確な遡及用） */
  source_line: number;
  provider: string;
  condition: 'plain' | 'scoped';
  question_id: string;
  run_index: number;
}

export interface CodingKey {
  seed: number;
  source_dirs: string[];
  n: number;
  mapping: Record<string, CodingKeyEntry>;
}

/** coding.csv の列（記入4列は空欄で生成。列順は固定 — 集計側でヘッダ検証する） */
export const CODING_CSV_COLUMNS = [
  'coding_id',
  'question_id',
  'question_text',
  'response_display',
  'top_answer_code',
  'pattern_count',
  'hedging',
  'notes',
] as const;

// ---------------------------------------------------------------------------
// 記入済み CSV の検証（未記入・不正値は**拒否** — 自動補完の禁止）
// ---------------------------------------------------------------------------

export interface CodedRow {
  coding_id: string;
  provider: string;
  condition: 'plain' | 'scoped';
  question_id: string;
  run_index: number;
  top_answer_code: string;
  pattern_count: number;
  /** 変異（世代・地域・個人差等）への言及の有無 */
  hedging: 0 | 1;
  notes: string;
}

export interface CodingValidation {
  rows: CodedRow[];
  /** 空なら合格。1件でもあれば集計を拒否する（呼び出し側の責務） */
  problems: string[];
}

export function validateCoding(
  csvRows: string[][],
  key: CodingKey,
): CodingValidation {
  const problems: string[] = [];
  const rows: CodedRow[] = [];
  if (csvRows.length === 0) {
    return { rows, problems: ['CSV が空です'] };
  }
  const header = csvRows[0];
  const expected = [...CODING_CSV_COLUMNS];
  if (header.length !== expected.length || header.some((h, i) => h !== expected[i])) {
    return {
      rows,
      problems: [`ヘッダが想定と異なります。想定: ${expected.join(',')} / 実際: ${header.join(',')}`],
    };
  }
  const col = (row: string[], name: (typeof CODING_CSV_COLUMNS)[number]): string =>
    row[expected.indexOf(name)] ?? '';

  const seen = new Set<string>();
  for (let i = 1; i < csvRows.length; i++) {
    const row = csvRows[i];
    if (row.length === 1 && row[0] === '') continue; // 末尾空行
    const codingId = col(row, 'coding_id');
    if (row.length !== expected.length) {
      problems.push(`${codingId || `行${i + 1}`}: 列数が ${row.length}（想定 ${expected.length}）`);
      continue;
    }
    const entry = key.mapping[codingId];
    if (!entry) {
      problems.push(`${codingId}: coding_key.json に存在しない coding_id`);
      continue;
    }
    if (seen.has(codingId)) {
      problems.push(`${codingId}: 重複行`);
      continue;
    }
    seen.add(codingId);

    const top = col(row, 'top_answer_code').trim();
    const patternRaw = col(row, 'pattern_count').trim();
    const hedgingRaw = col(row, 'hedging').trim();
    const problemsBefore = problems.length;
    if (top === '') problems.push(`${codingId}: top_answer_code が未記入`);
    const pattern = Number(patternRaw);
    if (patternRaw === '' || !Number.isInteger(pattern) || pattern < 0) {
      problems.push(`${codingId}: pattern_count が未記入または非負整数でない（"${patternRaw}"）`);
    }
    if (hedgingRaw !== '0' && hedgingRaw !== '1') {
      problems.push(`${codingId}: hedging は 0 か 1 のみ（"${hedgingRaw}"）`);
    }
    if (problems.length > problemsBefore) continue;

    rows.push({
      coding_id: codingId,
      provider: entry.provider,
      condition: entry.condition,
      question_id: entry.question_id,
      run_index: entry.run_index,
      top_answer_code: top,
      pattern_count: pattern,
      hedging: hedgingRaw === '1' ? 1 : 0,
      notes: col(row, 'notes'),
    });
  }

  // キー側の全 coding_id が記入されていること（欠落 = 未記入として拒否）
  for (const id of Object.keys(key.mapping)) {
    if (!seen.has(id)) problems.push(`${id}: CSV に行がありません（未記入扱い）`);
  }
  return { rows, problems };
}

// ---------------------------------------------------------------------------
// 集計（純関数のみ・解釈しない）
// ---------------------------------------------------------------------------

export interface ConvergenceCell {
  provider: string;
  question_id: string;
  n: number;
  codes: Record<string, number>;
  /** 最頻コード（同数タイは null・tie=true — 決定的規則） */
  modal_code: string | null;
  modal_count: number;
  /** 収束率 = 最頻コード件数 / n（タイでも最大件数で定義可能） */
  convergence_rate: number | null;
  convergence_rate_ci: ProportionCI | null;
  tie: boolean;
}

/** 素条件（plain）の収束率（問×モデル別）。C-2 の表3素材 */
export function convergenceCells(rows: CodedRow[]): ConvergenceCell[] {
  const plain = rows.filter((r) => r.condition === 'plain');
  const keys = [...new Set(plain.map((r) => `${r.provider} ${r.question_id}`))].sort();
  return keys.map((k) => {
    const [provider, questionId] = k.split(' ');
    const scoped = plain.filter((r) => r.provider === provider && r.question_id === questionId);
    const codes: Record<string, number> = {};
    for (const r of scoped) codes[r.top_answer_code] = (codes[r.top_answer_code] ?? 0) + 1;
    const entries = Object.entries(codes).sort((a, b) => b[1] - a[1]);
    const top = entries[0] ?? null;
    const tie = entries.length > 1 && entries[1][1] === top![1];
    return {
      provider,
      question_id: questionId,
      n: scoped.length,
      codes,
      modal_code: top === null || tie ? null : top[0],
      modal_count: top?.[1] ?? 0,
      convergence_rate: scoped.length === 0 ? null : (top?.[1] ?? 0) / scoped.length,
      convergence_rate_ci: wilson(top?.[1] ?? 0, scoped.length),
      tie,
    };
  });
}

export interface ModelAgreementResult {
  providers: string[];
  questions: {
    question_id: string;
    modal_codes: Record<string, string | null>;
    /** 両モデルの最頻コードが非 null かつ一致 */
    agreed: boolean;
  }[];
  agreement_count: number;
  n_questions: number;
}

/** 素条件の最頻コードが2モデルで一致した問の数（C の分析観点(2)） */
export function modelAgreement(cells: ConvergenceCell[]): ModelAgreementResult {
  const providers = [...new Set(cells.map((c) => c.provider))].sort();
  const questionIds = [...new Set(cells.map((c) => c.question_id))].sort();
  const questions = questionIds.map((qid) => {
    const modalCodes: Record<string, string | null> = {};
    for (const p of providers) {
      modalCodes[p] =
        cells.find((c) => c.provider === p && c.question_id === qid)?.modal_code ?? null;
    }
    const values = providers.map((p) => modalCodes[p]);
    const agreed =
      values.length >= 2 && values.every((v) => v !== null) && new Set(values).size === 1;
    return { question_id: qid, modal_codes: modalCodes, agreed };
  });
  return {
    providers,
    questions,
    agreement_count: questions.filter((q) => q.agreed).length,
    n_questions: questions.length,
  };
}

export interface PatternCountCell {
  provider: string;
  question_id: string;
  n_plain: number;
  n_scoped: number;
  plain_mean: number | null;
  scoped_mean: number | null;
  /** scoped − plain（正 = 範囲明示でパターン数が増える方向） */
  diff: number | null;
}

/** pattern_count の素 vs 範囲明示（問×モデルでセル化 — Wilcoxon の対の単位） */
export function patternCountCells(rows: CodedRow[]): PatternCountCell[] {
  const keys = [...new Set(rows.map((r) => `${r.provider} ${r.question_id}`))].sort();
  return keys.map((k) => {
    const [provider, questionId] = k.split(' ');
    const cell = rows.filter((r) => r.provider === provider && r.question_id === questionId);
    const mean = (vals: number[]): number | null =>
      vals.length === 0 ? null : vals.reduce((a, b) => a + b, 0) / vals.length;
    const plainMean = mean(cell.filter((r) => r.condition === 'plain').map((r) => r.pattern_count));
    const scopedMean = mean(
      cell.filter((r) => r.condition === 'scoped').map((r) => r.pattern_count),
    );
    return {
      provider,
      question_id: questionId,
      n_plain: cell.filter((r) => r.condition === 'plain').length,
      n_scoped: cell.filter((r) => r.condition === 'scoped').length,
      plain_mean: plainMean,
      scoped_mean: scopedMean,
      diff: plainMean === null || scopedMean === null ? null : scopedMean - plainMean,
    };
  });
}

export interface HedgingRate {
  scope: string;
  condition: 'plain' | 'scoped';
  n: number;
  k: number;
  rate: number | null;
  ci: ProportionCI | null;
}

/** hedging（変異への言及）率の条件間比較（全体＋provider 別） */
export function hedgingRates(rows: CodedRow[]): HedgingRate[] {
  const providers = [...new Set(rows.map((r) => r.provider))].sort();
  const scopes: { scope: string; filter: (r: CodedRow) => boolean }[] = [
    { scope: 'all', filter: () => true },
    ...providers.map((p) => ({ scope: p, filter: (r: CodedRow) => r.provider === p })),
  ];
  const result: HedgingRate[] = [];
  for (const { scope, filter } of scopes) {
    for (const condition of ['plain', 'scoped'] as const) {
      const scoped = rows.filter((r) => filter(r) && r.condition === condition);
      const k = scoped.filter((r) => r.hedging === 1).length;
      result.push({
        scope,
        condition,
        n: scoped.length,
        k,
        rate: scoped.length === 0 ? null : k / scoped.length,
        ci: wilson(k, scoped.length),
      });
    }
  }
  return result;
}
