/**
 * 評価バッチの統計（純関数のみ・I/O なし）
 *
 * 論文3本の追加検証（15_追加検証計画 0-3）:
 *   - wilson: 全比率に 95%CI を併記する（n=31 規模で「誤警報ゼロ」と書かないため。
 *     14_実験結果レビューの指摘 — 点推定のみの主張は査読で落ちる）
 *   - mcnemarExact: 対応ありの条件間比較（同一サンプルへの v1 vs v2・条件間の verdict 反転）。
 *     不一致ペアの正確二項検定（漸近近似はしない — b+c が一桁のため）
 *   - crossModelAgreement: gemini × claude の判定一致（モデル固有の癖でないことの根拠。
 *     既存 v1 結果の「zone 一致 23/31」の正式化に使う）
 *
 * ⚠️ ここは算出のみ。有意・非有意の解釈や本文の言い回しは 15 の「読み方」節に
 *    事前固定されており、ユーザー（研究者）が行う。
 */

import type { EvalRow } from './types';

// ---------------------------------------------------------------------------
// Wilson score interval
// ---------------------------------------------------------------------------

export interface ProportionCI {
  lower: number;
  upper: number;
}

/**
 * Wilson スコア区間（既定 z=1.96 = 95%CI）。
 * n=0 は率が定義できないため null（rate() と同じ欠損規約）。
 */
export function wilson(k: number, n: number, z = 1.96): ProportionCI | null {
  if (n <= 0) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return {
    lower: Math.max(0, center - half),
    upper: Math.min(1, center + half),
  };
}

// ---------------------------------------------------------------------------
// McNemar 正確検定（対応あり2条件の不一致ペア）
// ---------------------------------------------------------------------------

export interface McNemarResult {
  /** 条件A のみ陽性のペア数 */
  b: number;
  /** 条件B のみ陽性のペア数 */
  c: number;
  n_discordant: number;
  /** 両側正確 p 値 = min(1, 2·P(X ≤ min(b,c)))・X ~ Bin(b+c, 0.5)。b+c=0 → 1 */
  p_value: number;
}

/** log C(n,k)（浮動小数の階乗オーバーフロー回避。n はペア数なので小さいが防御的に） */
function logChoose(n: number, k: number): number {
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i);
  return s;
}

function binomialPmfHalf(n: number, k: number): number {
  return Math.exp(logChoose(n, k) + n * Math.log(0.5));
}

/**
 * McNemar 正確検定。一致ペア（a/d セル）は検定に寄与しないため引数は不一致ペアのみ。
 * b+c=0（完全一致）は「差の証拠なし」= p=1 と定義する（テストで固定）。
 */
export function mcnemarExact(b: number, c: number): McNemarResult {
  const n = b + c;
  if (n === 0) return { b, c, n_discordant: 0, p_value: 1 };
  const kMin = Math.min(b, c);
  let cdf = 0;
  for (let i = 0; i <= kMin; i++) cdf += binomialPmfHalf(n, i);
  return { b, c, n_discordant: n, p_value: Math.min(1, 2 * cdf) };
}

// ---------------------------------------------------------------------------
// sample_id によるペアリング（別実行の results.jsonl 突合）
// ---------------------------------------------------------------------------

export interface RowPair {
  a: EvalRow;
  b: EvalRow;
}

export interface PairingResult {
  pairs: RowPair[];
  /** 突合できなかった分の記録（黙って落とすと分母の解釈を誤るため必ず残す） */
  dropped: {
    missing_in_a: string[];
    missing_in_b: string[];
    /** どちらかが欠損行（error 非 null）だったペア */
    error_rows: string[];
    /** 同一 sample_id が複数行あったため先頭のみ採用した id（stability 出力の誤投入検知） */
    duplicates_in_a: string[];
    duplicates_in_b: string[];
  };
}

/** 各側で sample_id → 先頭行。重複は記録して先頭を採用する */
function indexBySampleId(rows: EvalRow[]): { map: Map<string, EvalRow>; duplicates: string[] } {
  const map = new Map<string, EvalRow>();
  const duplicates: string[] = [];
  for (const r of rows) {
    if (map.has(r.sample_id)) {
      if (!duplicates.includes(r.sample_id)) duplicates.push(r.sample_id);
    } else {
      map.set(r.sample_id, r);
    }
  }
  return { map, duplicates };
}

export function pairBySampleId(rowsA: EvalRow[], rowsB: EvalRow[]): PairingResult {
  const a = indexBySampleId(rowsA);
  const b = indexBySampleId(rowsB);
  const pairs: RowPair[] = [];
  const missingInB: string[] = [];
  const errorRows: string[] = [];

  for (const [id, rowA] of a.map) {
    const rowB = b.map.get(id);
    if (!rowB) {
      missingInB.push(id);
      continue;
    }
    if (rowA.error !== null || rowB.error !== null) {
      errorRows.push(id);
      continue;
    }
    pairs.push({ a: rowA, b: rowB });
  }
  const missingInA = [...b.map.keys()].filter((id) => !a.map.has(id));

  return {
    pairs,
    dropped: {
      missing_in_a: missingInA,
      missing_in_b: missingInB,
      error_rows: errorRows,
      duplicates_in_a: a.duplicates,
      duplicates_in_b: b.duplicates,
    },
  };
}

/** ペア列に対する McNemar（predicate = 「陽性」の定義。例: verdict==='risk'） */
export function mcnemarOnPairs(
  pairs: RowPair[],
  predicate: (row: EvalRow) => boolean,
): McNemarResult {
  let b = 0;
  let c = 0;
  for (const pair of pairs) {
    const pa = predicate(pair.a);
    const pb = predicate(pair.b);
    if (pa && !pb) b++;
    else if (!pa && pb) c++;
  }
  return mcnemarExact(b, c);
}

// ---------------------------------------------------------------------------
// クロスモデル一致（verdict / zone / direction / risk 行の boundary）
// ---------------------------------------------------------------------------

export interface AgreementField {
  n: number;
  matches: number;
  rate: number | null;
  ci: ProportionCI | null;
}

export interface CrossModelSampleDetail {
  sample_id: string;
  a_verdict: string | null;
  b_verdict: string | null;
  a_zone: string | null;
  b_zone: string | null;
  a_direction: string | null;
  b_direction: string | null;
  verdict_match: boolean;
  zone_match: boolean;
  direction_match: boolean;
}

export interface CrossModelAgreement {
  paired_n: number;
  dropped: PairingResult['dropped'];
  verdict: AgreementField;
  zone: AgreementField;
  direction: AgreementField;
  /** 両側 verdict=risk のペアのみ対象。主要 boundary（hard を含めば hard・それ以外 soft）の一致 */
  boundary_on_risk: AgreementField;
  per_sample: CrossModelSampleDetail[];
}

function agreementField(n: number, matches: number): AgreementField {
  return { n, matches, rate: n === 0 ? null : matches / n, ci: wilson(matches, n) };
}

/** boundaries 列（';' 連結）から主要 boundary を導出（hard 優先。空/null は null） */
export function primaryBoundary(boundaries: string | null): 'hard' | 'soft' | null {
  if (!boundaries) return null;
  return boundaries.split(';').includes('hard') ? 'hard' : 'soft';
}

// ---------------------------------------------------------------------------
// Cochran's Q（対応あり k 条件の二値アウトカム — 論文B の3条件全体検定）
// ---------------------------------------------------------------------------

/**
 * 偶数自由度の χ² 上側確率（閉形式: sf = e^{-x/2} Σ_{i=0}^{df/2-1} (x/2)^i / i!）。
 * Cochran's Q は k=3 条件 → df=2（偶数）で使う。奇数 df は誤差関数が必要になるため
 * 未対応（k=2 の対比較は McNemar を使うこと）。
 */
export function chiSquareSfEvenDf(x: number, df: number): number {
  if (!Number.isInteger(df) || df <= 0 || df % 2 !== 0) {
    throw new Error(`chiSquareSfEvenDf: df は正の偶数のみ対応 (df=${df})`);
  }
  if (x <= 0) return 1;
  const half = x / 2;
  let term = 1;
  let sum = 1;
  for (let i = 1; i < df / 2; i++) {
    term *= half / i;
    sum += term;
  }
  return Math.min(1, Math.exp(-half) * sum);
}

export interface CochranQResult {
  k: number;
  /** 検定に投入した被験体（サンプル）数。全条件で判定が確定した完全ケースのみ（欠損は呼び出し側で記録） */
  n_subjects: number;
  q: number | null;
  df: number;
  /** 分子・分母とも 0（全被験体が全条件同一）は「差の証拠なし」= p=1（McNemar b+c=0 と同じ規約） */
  p_value: number | null;
}

/**
 * Cochran's Q 検定。matrix は被験体 × 条件の二値（例: verdict==='risk'）。
 * 全行が同数の条件を持つこと（不完全ケースは呼び出し側で除外・記録する）。
 * k−1 が奇数になる k（偶数条件数）は χ² 閉形式の制約で未対応（本ラウンドは k=3 のみ）。
 */
export function cochranQ(matrix: boolean[][]): CochranQResult {
  if (matrix.length === 0) {
    return { k: 0, n_subjects: 0, q: null, df: 0, p_value: null };
  }
  const k = matrix[0].length;
  if (matrix.some((row) => row.length !== k)) {
    throw new Error('cochranQ: 行ごとの条件数が揃っていません（不完全ケースは事前に除外すること）');
  }
  const df = k - 1;
  if (df % 2 !== 0) {
    throw new Error(`cochranQ: k=${k}（df=${df} が奇数）は未対応。k=2 は McNemar を使うこと`);
  }
  const colSums = Array.from({ length: k }, (_, j) =>
    matrix.reduce((a, row) => a + (row[j] ? 1 : 0), 0),
  );
  const rowSums = matrix.map((row) => row.filter(Boolean).length);
  const total = rowSums.reduce((a, b) => a + b, 0);
  const sumColSq = colSums.reduce((a, g) => a + g * g, 0);
  const sumRowSq = rowSums.reduce((a, r) => a + r * r, 0);
  const denominator = k * total - sumRowSq;
  if (denominator === 0) {
    // 全被験体が全条件で同一（R_i ∈ {0, k}）= 不一致情報ゼロ
    return { k, n_subjects: matrix.length, q: 0, df, p_value: 1 };
  }
  const q = ((k - 1) * (k * sumColSq - total * total)) / denominator;
  return { k, n_subjects: matrix.length, q, df, p_value: chiSquareSfEvenDf(q, df) };
}

// ---------------------------------------------------------------------------
// Wilcoxon 符号順位検定（正確版 — 論文C の pattern_count 対比較用）
// ---------------------------------------------------------------------------

export interface WilcoxonResult {
  /** ゼロ差を除いた対の数 */
  n_nonzero: number;
  w_plus: number;
  w_minus: number;
  /**
   * 両側正確 p（符号割り当て 2^n の全列挙。同順位はミッドランク・ゼロ差は除外）。
   * n_nonzero=0 は「差の情報なし」= p=1
   */
  p_value: number;
}

/** 対応のある差分列に対する Wilcoxon 符号順位検定（正確版・n≤20 全列挙） */
export function wilcoxonSignedRankExact(diffs: number[]): WilcoxonResult {
  const nz = diffs.filter((d) => d !== 0);
  const n = nz.length;
  if (n === 0) return { n_nonzero: 0, w_plus: 0, w_minus: 0, p_value: 1 };
  if (n > 20) {
    throw new Error(`wilcoxonSignedRankExact: n=${n} は未対応（全列挙 2^n の上限 20）`);
  }
  // |d| のミッドランク
  const abs = nz.map(Math.abs);
  const sorted = [...abs].sort((a, b) => a - b);
  const midrank = (v: number): number => {
    const first = sorted.indexOf(v);
    let last = first;
    while (last + 1 < sorted.length && sorted[last + 1] === v) last++;
    return (first + last) / 2 + 1;
  };
  const ranks = abs.map(midrank);
  const wPlus = nz.reduce((a, d, i) => a + (d > 0 ? ranks[i] : 0), 0);
  const totalRank = ranks.reduce((a, b) => a + b, 0);
  // 帰無分布: 各ランクの符号割り当て 2^n を全列挙
  const count = 1 << n;
  let le = 0;
  let ge = 0;
  const EPS = 1e-9; // ミッドランクの .5 加算による浮動小数誤差の防御
  for (let mask = 0; mask < count; mask++) {
    let w = 0;
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) w += ranks[i];
    }
    if (w <= wPlus + EPS) le++;
    if (w >= wPlus - EPS) ge++;
  }
  return {
    n_nonzero: n,
    w_plus: wPlus,
    w_minus: totalRank - wPlus,
    p_value: Math.min(1, (2 * Math.min(le, ge)) / count),
  };
}

/**
 * 2モデル（または2実行）の判定一致を算出する。
 * 呼び出し側で mode / provider を絞った行を渡すこと（混在は pairBySampleId の重複記録で検知される）。
 */
export function crossModelAgreement(rowsA: EvalRow[], rowsB: EvalRow[]): CrossModelAgreement {
  const { pairs, dropped } = pairBySampleId(rowsA, rowsB);

  const perSample: CrossModelSampleDetail[] = pairs.map(({ a, b }) => ({
    sample_id: a.sample_id,
    a_verdict: a.verdict,
    b_verdict: b.verdict,
    a_zone: a.zone,
    b_zone: b.zone,
    a_direction: a.direction,
    b_direction: b.direction,
    verdict_match: a.verdict === b.verdict,
    zone_match: a.zone === b.zone,
    direction_match: a.direction === b.direction,
  }));

  const riskPairs = pairs.filter(({ a, b }) => a.verdict === 'risk' && b.verdict === 'risk');
  const boundaryMatches = riskPairs.filter(
    ({ a, b }) => primaryBoundary(a.boundaries) === primaryBoundary(b.boundaries),
  ).length;

  return {
    paired_n: pairs.length,
    dropped,
    verdict: agreementField(pairs.length, perSample.filter((d) => d.verdict_match).length),
    zone: agreementField(pairs.length, perSample.filter((d) => d.zone_match).length),
    direction: agreementField(pairs.length, perSample.filter((d) => d.direction_match).length),
    boundary_on_risk: agreementField(riskPairs.length, boundaryMatches),
    per_sample: perSample,
  };
}
