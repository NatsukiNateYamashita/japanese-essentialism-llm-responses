/**
 * Gemini プロバイダ（評価バッチ）
 *
 * webapp と同じ generateStructured を直接使うが、リトライ方針が異なる:
 *   - temperature は 0.2 完全固定（length 時の 0.6 エスケープはしない）
 *   - 失敗（JSON壊れ・length 等）は同一パラメータで1回だけ再試行 → だめなら「欠損」として記録
 * 研究条件の均質性を webapp の可用性より優先する（計画の二本立て方針）。
 */

import { generateText } from 'ai';
import { google } from '@ai-sdk/google';
import { z } from 'zod';
import { generateStructured, AI_MAX_OUTPUT_TOKENS } from '@/lib/ai/generate-structured';
import {
  DETECTOR_MODEL,
  DETECTOR_PROMPT_ID,
  DETECTOR_TEMPERATURE,
} from '@/prompts/pragmatic-error-detector';
import { detectorLlmOutputSchema } from '@/app/api/apps/pragmatic-error-correction/detector/schema';
import { pragmaticErrorCorrectionConfig } from '@/app/api/apps/pragmatic-error-correction/config';
import { CORRECTIVE_PRODUCTION_PROMPT_ID, CORRECTIVE_SIMPLE_PROMPT_ID } from '../prompts';
import type {
  CorrectiveProductionRunResult,
  CorrectiveRunResult,
  DetectorRunResult,
  EvalMeta,
} from '../types';

/** 08 §2.2 CorrectiveOutput（研究成果物準拠の snake_case — 評価バッチ専用スキーマ） */
const correctiveOutputSchema = z.object({
  corrected_text: z.string(),
  note: z.string(),
});

function extractModelVersion(response: { modelId: string; body?: unknown }): string {
  const body = response.body;
  if (typeof body === 'object' && body !== null && 'modelVersion' in body) {
    const v = (body as Record<string, unknown>).modelVersion;
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return response.modelId;
}

/** 同一パラメータで1回だけ再試行（温度エスケープなし＝条件均質） */
async function generateFixed<T>(
  schema: z.ZodSchema<T>,
  prompt: string,
  temperature = DETECTOR_TEMPERATURE,
) {
  const opts = {
    schema,
    prompt,
    model: DETECTOR_MODEL,
    temperature,
  };
  try {
    return await generateStructured(opts);
  } catch {
    return await generateStructured(opts);
  }
}

function buildMeta(
  promptId: string,
  modelVersion: string,
  temperature = DETECTOR_TEMPERATURE,
): EvalMeta {
  return {
    model: DETECTOR_MODEL,
    model_version: modelVersion,
    temperature,
    prompt_id: promptId,
    timestamp: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// probe ランナー用の汎用2関数（構造化／プレーンテキスト）
// ---------------------------------------------------------------------------

export interface GeminiStructuredResult<T> {
  object: T;
  meta: EvalMeta;
  raw: string;
}

/** 任意スキーマの構造化生成（probe2/probe6・アブレーション派生スキーマ用。再試行1回・温度は条件として明示） */
export async function runGeminiStructuredGeneric<T>(
  schema: z.ZodSchema<T>,
  prompt: string,
  promptId: string,
  temperature = DETECTOR_TEMPERATURE,
): Promise<GeminiStructuredResult<T>> {
  const result = await generateFixed(schema, prompt, temperature);
  return {
    object: result.object,
    meta: buildMeta(promptId, extractModelVersion(result.response), temperature),
    raw: JSON.stringify(result.object),
  };
}

export interface GeminiTextResult {
  text: string;
  meta: EvalMeta;
  raw: string;
}

/**
 * プレーンテキスト生成（probe4 の「素の問い」用 — 構造化スキーマの介在自体が
 * 収束の観察を汚すため generateText を直接使う）。生成設定は generateStructured と
 * 同一（thinkingBudget 0 / maxOutputTokens）に揃え、差はスキーマ強制の有無だけにする。
 */
export async function runGeminiTextGeneric(
  prompt: string,
  promptId: string,
  temperature = DETECTOR_TEMPERATURE,
): Promise<GeminiTextResult> {
  const opts = {
    model: google(DETECTOR_MODEL),
    prompt,
    temperature,
    maxOutputTokens: AI_MAX_OUTPUT_TOKENS,
    providerOptions: { google: { thinkingConfig: { thinkingBudget: 0 } } },
  };
  let result;
  try {
    result = await generateText(opts);
  } catch {
    result = await generateText(opts); // 同一パラメータで1回だけ再試行
  }
  return {
    text: result.text,
    meta: buildMeta(promptId, extractModelVersion(result.response), temperature),
    raw: result.text,
  };
}

export async function runGeminiDetector(prompt: string): Promise<DetectorRunResult> {
  const result = await generateFixed(detectorLlmOutputSchema, prompt);
  return {
    output: result.object,
    meta: buildMeta(DETECTOR_PROMPT_ID, extractModelVersion(result.response)),
    raw: JSON.stringify(result.object),
  };
}

export async function runGeminiCorrective(prompt: string): Promise<CorrectiveRunResult> {
  const result = await generateFixed(correctiveOutputSchema, prompt);
  return {
    corrected_text: result.object.corrected_text,
    note: result.object.note || null,
    meta: buildMeta(CORRECTIVE_SIMPLE_PROMPT_ID, extractModelVersion(result.response)),
    raw: JSON.stringify(result.object),
  };
}

/** 第3条件: 本番の出力スキーマ（SSOT import）で構造化生成 */
export async function runGeminiCorrectiveProduction(
  prompt: string,
): Promise<CorrectiveProductionRunResult> {
  const result = await generateFixed(pragmaticErrorCorrectionConfig.outputSchema, prompt);
  const o = result.object;
  return {
    corrected_text: o.correctionSuggestion?.correctedText ?? null,
    error_count: o.errorDiagnosis.errors.length,
    meta: buildMeta(CORRECTIVE_PRODUCTION_PROMPT_ID, extractModelVersion(result.response)),
    raw: JSON.stringify(o),
  };
}
