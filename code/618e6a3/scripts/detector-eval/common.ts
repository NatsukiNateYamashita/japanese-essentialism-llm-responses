/**
 * 評価バッチ／probe ランナー共通ヘルパー
 *
 * run-eval と probe2/probe4/probe6 で出力規約（jsonl=全列＋raw / csv=指定列 / summary.json）と
 * git provenance・サンプルバンク読み込み・draft ポリシーを共有し、ランナー間のコピペを防ぐ。
 * 行スキーマは probe ごとに異なる（EvalRow に無理に合わせない）ため、CSV 列はジェネリクスで受ける。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { EvalMeta, EvalSample, SampleSeries } from './types';

/** npm scripts はリポジトリルートから実行される前提（tsx CJS 変換で import.meta.dirname 不可） */
export const EVAL_DIR = path.resolve('scripts/detector-eval');

// ---------------------------------------------------------------------------
// CLI 引数
// ---------------------------------------------------------------------------

export function argGet(argv: string[], flag: string): string | null {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
}

// ---------------------------------------------------------------------------
// サンプルバンク
// ---------------------------------------------------------------------------

export interface SampleBank {
  version: string;
  samples: EvalSample[];
  byId: Map<string, EvalSample>;
}

export function loadSampleBank(): SampleBank {
  const raw = JSON.parse(
    fs.readFileSync(path.join(EVAL_DIR, 'samples.json'), 'utf-8'),
  ) as { version?: string; samples: EvalSample[] };
  return {
    version: raw.version ?? 'unknown',
    samples: raw.samples,
    byId: new Map(raw.samples.map((s) => [s.id, s])),
  };
}

/**
 * probe ランナー用のサンプル解決（run-eval と同じ draft 3段階ポリシー）。
 * 違反は exit(1)（黙って縮めない）。--dry-run は 1件×1回の形式確認専用。
 */
export function resolveProbeSamples(
  bank: SampleBank,
  ids: string[],
  opts: { dryRun: boolean; allowedSeries?: SampleSeries[] },
): EvalSample[] {
  const unknown = ids.filter((id) => !bank.byId.has(id));
  if (unknown.length > 0) {
    console.error(`--samples に存在しない id: ${unknown.join(',')}`);
    process.exit(1);
  }
  const samples = ids.map((id) => bank.byId.get(id)!);
  if (opts.allowedSeries) {
    const bad = samples.filter((s) => !opts.allowedSeries!.includes(s.series));
    if (bad.length > 0) {
      console.error(
        `この probe は series ${opts.allowedSeries.join('/')} 専用です: ${bad.map((s) => s.id).join(',')}`,
      );
      process.exit(1);
    }
  }
  const drafts = samples.filter((s) => s.draft === true);
  if (drafts.length > 0 && !opts.dryRun) {
    console.error(
      `draft はレビュー確定前のため実行できません: ${drafts.map((s) => s.id).join(',')}（形式確認は --dry-run で）`,
    );
    process.exit(1);
  }
  if (opts.dryRun && ids.length !== 1) {
    console.error('--dry-run は --samples <id 1件> と併用してください（1件×1回に強制）');
    process.exit(1);
  }
  return samples;
}

// ---------------------------------------------------------------------------
// 出力（jsonl / csv / summary.json）— run-eval の規約と同一
// ---------------------------------------------------------------------------

export function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 研究データの provenance: samples.json・プロンプトの版をコミットに紐づける（失敗時 null） */
export function currentGitCommit(): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf-8' }).trim();
  } catch {
    return null;
  }
}

/** results/<prefix><timestamp>/ を作る（probe2- / dryrun-probe2- 等のプレフィックスで実行種別を区別） */
export function resultsDir(prefix: string): string {
  return path.join(
    EVAL_DIR,
    'results',
    prefix + new Date().toISOString().replace(/[:.]/g, '-'),
  );
}

/** 実行失敗行（欠損）用の meta（各ランナーの MISSING_META を共通化） */
export function missingMeta(): EvalMeta {
  return {
    model: 'unknown',
    model_version: 'unknown',
    temperature: null,
    prompt_id: 'unknown',
    timestamp: new Date().toISOString(),
  };
}

export function writeResults<T extends object>(
  dir: string,
  rows: T[],
  csvColumns: (keyof T & string)[],
  summary: unknown,
): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'results.jsonl'),
    rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
  );
  const csv = [
    csvColumns.join(','),
    ...rows.map((r) => csvColumns.map((c) => csvEscape(r[c])).join(',')),
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'results.csv'), csv + '\n');
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
}

// ---------------------------------------------------------------------------
// シード固定 PRNG とブートストラップ CI（probe2 の群集計用 — 再現性規約）
// ---------------------------------------------------------------------------

/** mulberry32 — 32bit シードの決定的 PRNG（実行間で再現可能。シードは summary に記録すること） */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BootstrapCI {
  lower: number;
  upper: number;
  seed: number;
  iterations: number;
}

/** 平均のパーセンタイル・ブートストラップ 95%CI（値が空なら null） */
export function bootstrapMeanCI(
  values: number[],
  opts: { seed?: number; iterations?: number } = {},
): BootstrapCI | null {
  if (values.length === 0) return null;
  const seed = opts.seed ?? 20260717;
  const iterations = opts.iterations ?? 2000;
  const rand = mulberry32(seed);
  const means: number[] = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    for (let j = 0; j < values.length; j++) {
      sum += values[Math.floor(rand() * values.length)];
    }
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  const at = (q: number) => means[Math.min(means.length - 1, Math.floor(q * means.length))];
  return { lower: at(0.025), upper: at(0.975), seed, iterations };
}

/** 標本標準偏差（n-1。n<2 は null） */
export function sampleSd(values: number[]): number | null {
  if (values.length < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const ss = values.reduce((a, b) => a + (b - mean) ** 2, 0);
  return Math.sqrt(ss / (values.length - 1));
}
