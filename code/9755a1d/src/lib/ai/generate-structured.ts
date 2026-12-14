/**
 * generateStructured — Gemini 構造化出力の設定を一元化する薄いラッパー
 *
 * model 既定 / maxOutputTokens=65536 / thinkingBudget=0 / temperature 既定 を1箇所に集約する。
 * **retry は行わない**（呼び出し側で戦略が異なる: app-handler/専用ルート=retry.ts の共通戦略
 * （温度0.6→422） / ruby=二分割）。
 * `NoObjectGeneratedError` の判定・リトライは各呼び出し側の責務。
 */

import { generateObject } from 'ai';
import { google } from '@ai-sdk/google';
import type { z } from 'zod';

/** 既定モデル（app-handler の既定。ruby は精度優先で明示的に flash を渡す） */
export const AI_MODEL_DEFAULT = 'gemini-2.5-flash';

/** Gemini 2.5 系の出力トークン上限。低いと長文で切り詰めが起き JSON が壊れる。 */
export const AI_MAX_OUTPUT_TOKENS = 65536;

/** generateStructured のオプション（retry.ts と共有するため export） */
export interface GenerateStructuredOptions<T> {
  schema: z.ZodSchema<T>;
  prompt: string;
  /** 既定 AI_MODEL_DEFAULT。モデルを固定したい呼び出し側は明示的に渡す。 */
  model?: string;
  /** 既定 0.3（greedy 寄り）。 */
  temperature?: number;
  maxOutputTokens?: number;
}

/**
 * 戻り値の型（ランタイムは generateObject の結果全体をそのまま返している）。
 * `response` は研究用 meta 記録（detector のモデル版取得等）で参照するため
 * 型注釈として公開する。`body` はプロバイダ依存の生レスポンス（modelVersion 抽出は
 * 呼び出し側が type guard で行い、無ければ設定値へフォールバックする）。
 */
export interface GenerateStructuredResult<T> {
  object: T;
  response: { modelId: string; timestamp: Date; body?: unknown };
}

export async function generateStructured<T>(
  opts: GenerateStructuredOptions<T>,
): Promise<GenerateStructuredResult<T>> {
  return generateObject({
    model: google(opts.model ?? AI_MODEL_DEFAULT),
    schema: opts.schema,
    prompt: opts.prompt,
    maxOutputTokens: opts.maxOutputTokens ?? AI_MAX_OUTPUT_TOKENS,
    temperature: opts.temperature ?? 0.3,
    providerOptions: {
      google: {
        thinkingConfig: { thinkingBudget: 0 },
      },
    },
  });
}
