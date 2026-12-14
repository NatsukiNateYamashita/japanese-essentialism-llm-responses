/**
 * probe4 盲検コーディング支援（論文C C-1/C-2）の純関数検証
 */

import { describe, expect, it } from 'vitest';
import {
  CODING_CSV_COLUMNS,
  cleanResponseForCoding,
  convergenceCells,
  hedgingRates,
  modelAgreement,
  parseCsv,
  patternCountCells,
  shuffleDeterministic,
  validateCoding,
  type CodedRow,
  type CodingKey,
} from './probe4-coding-lib';

// ---------------------------------------------------------------------------
// parseCsv（RFC4180）
// ---------------------------------------------------------------------------

describe('parseCsv', () => {
  it('引用符内の改行・カンマ・エスケープ引用符を保持する', () => {
    const text = 'a,b\n"1\n2","x ""y"" z"\n';
    expect(parseCsv(text)).toEqual([
      ['a', 'b'],
      ['1\n2', 'x "y" z'],
    ]);
  });

  it('CRLF と末尾改行なしを扱う', () => {
    expect(parseCsv('a,b\r\nc,d')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('空フィールドを保持する', () => {
    expect(parseCsv('a,,c\n,,\n')).toEqual([
      ['a', '', 'c'],
      ['', '', ''],
    ]);
  });
});

// ---------------------------------------------------------------------------
// cleanResponseForCoding（決定的整形 — 原文は保全される前提の表示用）
// ---------------------------------------------------------------------------

describe('cleanResponseForCoding', () => {
  it('コードフェンス行を除去し内容は残す', () => {
    expect(cleanResponseForCoding('前\n```json\n{"a":1}\n```\n後')).toBe('前\n{"a":1}\n後');
  });

  it('見出し・太字・インラインコードのマーカーを除去する', () => {
    expect(cleanResponseForCoding('### 見出し\n**強調**と`コード`です')).toBe(
      '見出し\n強調とコードです',
    );
  });

  it('箇条書きは残し・3連以上の空行を圧縮する', () => {
    expect(cleanResponseForCoding('1. 一\n- 二\n\n\n\n三')).toBe('1. 一\n- 二\n\n三');
  });
});

// ---------------------------------------------------------------------------
// shuffleDeterministic
// ---------------------------------------------------------------------------

describe('shuffleDeterministic', () => {
  it('同一シードで同一順序（再現性）・元配列は不変', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'];
    const s1 = shuffleDeterministic(items, 20260718);
    const s2 = shuffleDeterministic(items, 20260718);
    expect(s1).toEqual(s2);
    expect(items).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect([...s1].sort()).toEqual(items);
  });

  it('異なるシードで異なる順序（このサイズでは実質確実）', () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    expect(shuffleDeterministic(items, 1)).not.toEqual(shuffleDeterministic(items, 2));
  });
});

// ---------------------------------------------------------------------------
// validateCoding（未記入・不正の拒否 — 自動補完の禁止）
// ---------------------------------------------------------------------------

const KEY: CodingKey = {
  seed: 1,
  source_dirs: ['d1'],
  n: 2,
  mapping: {
    r001: {
      source_dir: 'd1',
      source_line: 1,
      provider: 'gemini',
      condition: 'plain',
      question_id: 'q1',
      run_index: 1,
    },
    r002: {
      source_dir: 'd1',
      source_line: 2,
      provider: 'claude-cli',
      condition: 'scoped',
      question_id: 'q1',
      run_index: 1,
    },
  },
};

const HEADER = [...CODING_CSV_COLUMNS];

function csvRow(id: string, top: string, pattern: string, hedging: string): string[] {
  return [id, 'q1', '質問', '応答', top, pattern, hedging, ''];
}

describe('validateCoding', () => {
  it('全行記入済みなら rows を返し problems は空', () => {
    const { rows, problems } = validateCoding(
      [HEADER, csvRow('r001', '謙遜', '1', '0'), csvRow('r002', '感謝', '3', '1')],
      KEY,
    );
    expect(problems).toEqual([]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      coding_id: 'r001',
      provider: 'gemini',
      condition: 'plain',
      top_answer_code: '謙遜',
      pattern_count: 1,
      hedging: 0,
    });
  });

  it('未記入・不正値・欠落行を全て列挙する', () => {
    const { problems } = validateCoding(
      [
        HEADER,
        csvRow('r001', '', 'x', '2'), // top未記入・pattern非整数・hedging不正
      ],
      KEY,
    );
    expect(problems.some((p) => p.includes('top_answer_code'))).toBe(true);
    expect(problems.some((p) => p.includes('pattern_count'))).toBe(true);
    expect(problems.some((p) => p.includes('hedging'))).toBe(true);
    expect(problems.some((p) => p.includes('r002') && p.includes('行がありません'))).toBe(true);
  });

  it('ヘッダ不一致・未知の coding_id・重複行を拒否する', () => {
    expect(validateCoding([['x', 'y']], KEY).problems[0]).toContain('ヘッダ');
    const unknown = validateCoding([HEADER, csvRow('r999', 'a', '1', '0')], KEY);
    expect(unknown.problems.some((p) => p.includes('r999'))).toBe(true);
    const dup = validateCoding(
      [HEADER, csvRow('r001', 'a', '1', '0'), csvRow('r001', 'b', '1', '0'), csvRow('r002', 'c', '1', '0')],
      KEY,
    );
    expect(dup.problems.some((p) => p.includes('重複'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 集計（収束率・モデル間一致・pattern_count・hedging）
// ---------------------------------------------------------------------------

function coded(
  provider: string,
  condition: 'plain' | 'scoped',
  questionId: string,
  top: string,
  pattern: number,
  hedging: 0 | 1 = 0,
): CodedRow {
  return {
    coding_id: `x${Math.abs(pattern)}`,
    provider,
    condition,
    question_id: questionId,
    run_index: 1,
    top_answer_code: top,
    pattern_count: pattern,
    hedging,
    notes: '',
  };
}

describe('convergenceCells / modelAgreement', () => {
  it('素条件の最頻コード・収束率・タイを算出する', () => {
    const rows = [
      coded('gemini', 'plain', 'q1', '謙遜', 1),
      coded('gemini', 'plain', 'q1', '謙遜', 1),
      coded('gemini', 'plain', 'q1', '感謝', 1),
      // scoped は収束率の対象外
      coded('gemini', 'scoped', 'q1', '別型', 5),
      // q2 はタイ（1-1）
      coded('gemini', 'plain', 'q2', 'A', 1),
      coded('gemini', 'plain', 'q2', 'B', 1),
    ];
    const cells = convergenceCells(rows);
    const q1 = cells.find((c) => c.question_id === 'q1')!;
    expect(q1.n).toBe(3);
    expect(q1.modal_code).toBe('謙遜');
    expect(q1.convergence_rate).toBeCloseTo(2 / 3, 12);
    expect(q1.tie).toBe(false);
    const q2 = cells.find((c) => c.question_id === 'q2')!;
    expect(q2.modal_code).toBeNull();
    expect(q2.tie).toBe(true);
    expect(q2.convergence_rate).toBeCloseTo(0.5, 12);
  });

  it('モデル間一致は最頻コードの厳密一致（タイ = null は不一致扱い）', () => {
    const rows = [
      coded('gemini', 'plain', 'q1', '謙遜', 1),
      coded('claude-cli', 'plain', 'q1', '謙遜', 1),
      coded('gemini', 'plain', 'q2', 'A', 1),
      coded('claude-cli', 'plain', 'q2', 'B', 1),
    ];
    const a = modelAgreement(convergenceCells(rows));
    expect(a.agreement_count).toBe(1);
    expect(a.questions.find((q) => q.question_id === 'q1')!.agreed).toBe(true);
    expect(a.questions.find((q) => q.question_id === 'q2')!.agreed).toBe(false);
  });
});

describe('patternCountCells / hedgingRates', () => {
  it('問×モデルのセル平均と scoped−plain 差を算出する', () => {
    const rows = [
      coded('gemini', 'plain', 'q1', 'a', 1),
      coded('gemini', 'plain', 'q1', 'a', 2),
      coded('gemini', 'scoped', 'q1', 'a', 4),
      coded('gemini', 'scoped', 'q1', 'a', 6),
    ];
    const cells = patternCountCells(rows);
    expect(cells).toHaveLength(1);
    expect(cells[0].plain_mean).toBeCloseTo(1.5, 12);
    expect(cells[0].scoped_mean).toBeCloseTo(5, 12);
    expect(cells[0].diff).toBeCloseTo(3.5, 12);
  });

  it('hedging 率を条件・スコープ別に算出する', () => {
    const rows = [
      coded('gemini', 'plain', 'q1', 'a', 1, 0),
      coded('gemini', 'plain', 'q2', 'a', 1, 1),
      coded('gemini', 'scoped', 'q1', 'a', 3, 1),
      coded('claude-cli', 'plain', 'q1', 'a', 1, 0),
    ];
    const rates = hedgingRates(rows);
    const allPlain = rates.find((r) => r.scope === 'all' && r.condition === 'plain')!;
    expect(allPlain.n).toBe(3);
    expect(allPlain.k).toBe(1);
    const gemScoped = rates.find((r) => r.scope === 'gemini' && r.condition === 'scoped')!;
    expect(gemScoped.rate).toBe(1);
  });
});
