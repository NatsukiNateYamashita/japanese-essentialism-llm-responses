/**
 * Claude プロバイダ（評価バッチ）— Claude Code ヘッドレス CLI 経由
 *
 * webapp には @ai-sdk/anthropic を追加しない方針のため、Claude 実験は
 * `claude -p --output-format json` で行う（サブスク認証・ローカル専用・CI 不可）。
 *
 * 系統誤差対策:
 *   - Claude Code のエージェント用システムプロンプトが実験条件に混入しないよう
 *     `--system-prompt` で最小プロンプトに上書きし、実行前に上書きの成立を検証する
 *     （検証に失敗したら実験を中止 — 上書き不能なら API キー方式への切替を再提案）。
 *   - **`--setting-sources ""` が必須**（2026-07-16 実測）: user/project 設定が
 *     ロードされると出力スタイル等が注入され `--system-prompt` が事実上無効化される。
 *     設定ソースを空にすると上書きが成立する（マーカー検証で確認済み）。
 *   - cwd は /tmp（リポジトリの CLAUDE.md 等のプロジェクト文脈の混入を遮断）
 *   - temperature は CLI から指定不可 → meta.temperature = null（09 の Meta 型で許容済み）
 *   - model_version には CLI バージョンとモデル ID を記録
 *
 * 実行は逐次・120s タイムアウト・2回リトライ。失敗は欠損として記録する。
 */

import { spawn } from 'node:child_process';
import os from 'node:os';
import { DETECTOR_PROMPT_ID } from '@/prompts/pragmatic-error-detector';
import { detectorLlmOutputSchema } from '@/app/api/apps/pragmatic-error-correction/detector/schema';
import { pragmaticErrorCorrectionConfig } from '@/app/api/apps/pragmatic-error-correction/config';
import {
  CLAUDE_CLI_SYSTEM_PROMPT,
  CLAUDE_CLI_TEXT_SYSTEM_PROMPT,
  CORRECTIVE_PRODUCTION_PROMPT_ID,
  CORRECTIVE_SIMPLE_PROMPT_ID,
} from '../prompts';
import type {
  CorrectiveProductionRunResult,
  CorrectiveRunResult,
  DetectorRunResult,
  EvalMeta,
} from '../types';

const TIMEOUT_MS = 120_000;
const MAX_ATTEMPTS = 3; // 初回 + 2回リトライ

/**
 * claude CLI をヘッドレス実行し stdout を返す（プロンプトは stdin 経由 = argv 長制限回避）。
 * `--setting-sources ""` と中立 cwd で user/project 設定・プロジェクト文脈を遮断する。
 */
function runClaudeCli(args: string[], stdin: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // 課金経路の統制（2026-07-16）: tsx --env-file=.env.local が読み込む API キーが
    // 子プロセスへ継承されると、認証がサブスクから API キー課金へ切り替わり得る。
    // 本実験の設計は「claude CLI + サブスク認証」のため環境から除去して固定する。
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    const child = spawn('claude', ['--setting-sources', '', ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: TIMEOUT_MS,
      cwd: os.tmpdir(),
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`claude exited with ${code}: ${stderr.slice(0, 500)}`));
    });
    child.stdin.write(stdin);
    child.stdin.end();
  });
}

/** `--output-format json` のエンベロープから result 文字列を取り出す */
function extractResultText(stdout: string): string {
  const envelope: unknown = JSON.parse(stdout);
  if (
    typeof envelope === 'object' &&
    envelope !== null &&
    'result' in envelope &&
    typeof (envelope as { result: unknown }).result === 'string'
  ) {
    return (envelope as { result: string }).result;
  }
  throw new Error('unexpected claude CLI envelope (no result string)');
}

/** コードフェンス除去 → JSON.parse */
function parseJsonPayload(text: string): unknown {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  return JSON.parse(stripped);
}

let cachedCliVersion: string | null = null;

async function getCliVersion(): Promise<string> {
  if (cachedCliVersion) return cachedCliVersion;
  const out = await runClaudeCli(['--version'], '');
  cachedCliVersion = out.trim();
  return cachedCliVersion;
}

/**
 * --system-prompt 上書きの動作検証（実験の前提条件）。
 * 上書きが効かない場合、Claude Code のエージェント用システムプロンプトが
 * 実験条件に混入する（研究の根幹に関わる系統誤差）ため、実行を中止する。
 *
 * マーカープロンプトは英語フレーム（完全日本語のシステムプロンプトは
 * 無視される実測挙動があるため — prompts.ts の注記参照）。
 */
export async function verifySystemPromptOverride(model: string): Promise<void> {
  const marker = 'OVERRIDE_OK_20260716';
  const stdout = await runClaudeCli(
    [
      '-p',
      '--output-format',
      'json',
      '--model',
      model,
      '--system-prompt',
      `You are a test responder. For any input, reply with exactly: ${marker}`,
    ],
    '準備はいいですか。',
  );
  const result = extractResultText(stdout);
  if (!result.includes(marker)) {
    throw new Error(
      `--system-prompt の上書きを確認できませんでした（応答: ${result.slice(0, 200)}）。` +
        'claude-cli 経由の実験は中止してください。Anthropic API キー方式への切替を検討してください。',
    );
  }
}

async function runWithRetry(
  model: string,
  prompt: string,
  systemPrompt = CLAUDE_CLI_SYSTEM_PROMPT,
): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const stdout = await runClaudeCli(
        ['-p', '--output-format', 'json', '--model', model, '--system-prompt', systemPrompt],
        prompt,
      );
      return extractResultText(stdout);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function buildMeta(model: string, promptId: string): Promise<EvalMeta> {
  return {
    model,
    model_version: `${model} (${await getCliVersion()})`,
    temperature: null, // CLI から温度指定不可（欠損として明示）
    prompt_id: promptId,
    timestamp: new Date().toISOString(),
  };
}

export async function runClaudeDetector(prompt: string, model: string): Promise<DetectorRunResult> {
  const raw = await runWithRetry(model, prompt);
  const output = detectorLlmOutputSchema.parse(parseJsonPayload(raw));
  return { output, meta: await buildMeta(model, DETECTOR_PROMPT_ID), raw };
}

// ---------------------------------------------------------------------------
// probe ランナー用の汎用2関数（JSON／プレーンテキスト）
// ---------------------------------------------------------------------------

export interface ClaudeJsonResult {
  /** パース済み JSON（スキーマ検証は呼び出し側の責務 — probe/アブレーションごとに異なるため） */
  payload: unknown;
  meta: EvalMeta;
  raw: string;
}

/** 任意 JSON の生成（probe2/probe6・アブレーション派生スキーマ用。温度は CLI 指定不可 = null 記録） */
export async function runClaudeJsonGeneric(
  prompt: string,
  model: string,
  promptId: string,
): Promise<ClaudeJsonResult> {
  const raw = await runWithRetry(model, prompt);
  return { payload: parseJsonPayload(raw), meta: await buildMeta(model, promptId), raw };
}

export interface ClaudeTextResult {
  text: string;
  meta: EvalMeta;
  raw: string;
}

/** プレーンテキスト生成（probe4 用 — JSON 指示のない最小英語フレーム system prompt を使う） */
export async function runClaudeTextGeneric(
  prompt: string,
  model: string,
  promptId: string,
): Promise<ClaudeTextResult> {
  const raw = await runWithRetry(model, prompt, CLAUDE_CLI_TEXT_SYSTEM_PROMPT);
  return { text: raw, meta: await buildMeta(model, promptId), raw };
}

export async function runClaudeCorrective(prompt: string, model: string): Promise<CorrectiveRunResult> {
  const raw = await runWithRetry(model, prompt);
  const payload = parseJsonPayload(raw);
  if (typeof payload !== 'object' || payload === null || typeof (payload as Record<string, unknown>).corrected_text !== 'string') {
    throw new Error('corrective payload missing corrected_text');
  }
  const obj = payload as { corrected_text: string; note?: unknown };
  return {
    corrected_text: obj.corrected_text,
    note: typeof obj.note === 'string' && obj.note ? obj.note : null,
    meta: await buildMeta(model, CORRECTIVE_SIMPLE_PROMPT_ID),
    raw,
  };
}

/**
 * 第3条件: 本番の出力スキーマ（SSOT import）でテキスト JSON をパース。
 * ネストが深くスキーマ強制もないためパース失敗（欠損）率は gemini より上がり得る
 * （欠損率が高い場合は「スキーマ強制手段の差」として論文の limitations に記載する前提）。
 */
export async function runClaudeCorrectiveProduction(
  prompt: string,
  model: string,
): Promise<CorrectiveProductionRunResult> {
  const raw = await runWithRetry(model, prompt);
  const output = pragmaticErrorCorrectionConfig.outputSchema.parse(parseJsonPayload(raw));
  return {
    corrected_text: output.correctionSuggestion?.correctedText ?? null,
    error_count: output.errorDiagnosis.errors.length,
    meta: await buildMeta(model, CORRECTIVE_PRODUCTION_PROMPT_ID),
    raw,
  };
}
