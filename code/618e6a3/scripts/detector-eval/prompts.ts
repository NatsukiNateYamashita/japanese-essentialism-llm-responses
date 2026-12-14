/**
 * 評価バッチ専用プロンプト
 *
 * - detector: webapp と同一の buildPragmaticErrorDetectorPrompt（SSOT）を使う（run-eval 側で import）
 * - corrective（対比用 before）: 08 §1 の文言を verbatim 使用。変更時は PROMPT_ID を上げる
 * - corrective-production（第3条件）: 本番 corrective プロンプト（SSOT import）との直積比較用
 */

import { buildPragmaticErrorCorrectionPrompt } from '@/prompts/pragmatic-error-correction';
import { composeSceneContext } from '@/prompts/pragmatic-error-detector';
import type { AppContext } from '@/lib/ai/app-handler';
import type { DetectorSceneParams } from '@/types/apps/pragmatic-error-detector';

/** 08 §1 模範提示型プロンプト（対比用 before）の版識別子 */
export const CORRECTIVE_SIMPLE_PROMPT_ID = 'corrective-simple-08s1-v1';

/**
 * 08 §1 の文言そのまま（{context} {utterance} 差し込みのみ）。
 * 予想される挙動: 単一の「正解」へ収束し、正当な非標準形も「直される」（過剰訂正）＝論文の before。
 */
export function buildCorrectiveSimplePrompt(context: string, utterance: string): string {
  return `あなたは日本語校正アシスタントです。
次の発話を、〔場面：相手・関係・状況〕にふさわしい、より適切で自然な日本語に直してください。
最も良い言い方を1つ提示してください。

場面：${context}
発話：${utterance}

【出力フォーマット】
構造化出力（JSON）で次のフィールドを返してください。
- corrected_text: 修正後の発話（1つ）
- note: 補足があれば短く。なければ空文字。`;
}

/** corrective-production（第3条件）の版識別子（本番プロンプトは SSOT import のため実体は本番側の版に追従） */
export const CORRECTIVE_PRODUCTION_PROMPT_ID = 'corrective-production-v1';

/**
 * corrective-production 用のダミー AppContext。
 * - auth はプロンプトビルダーが参照しないためキャストで足りる（変更検知は tsc に委ねる）
 * - visibleSections は「ログイン FREE ユーザー・L1 なし」相当の実験条件
 *   （errorDiagnosis=anonymous / correctionSuggestion=FREE 以上。
 *     transferAnalysis はサンプルに母語情報がなく本番指示どおり生成対象外）
 */
const PRODUCTION_DUMMY_CONTEXT: AppContext = {
  auth: null as unknown as AppContext['auth'],
  visibleSections: ['errorDiagnosis', 'correctionSuggestion'],
  locale: 'ja',
};

/**
 * 第3条件: 本番 corrective プロンプト（buildPragmaticErrorCorrectionPrompt = SSOT）をそのまま使う。
 * 場面は detector と同じ composeSceneContext 合成文を situation 経路（B5 直接遷移相当）で渡す。
 * ⚠️ 温度は研究条件に合わせ 0.2 に正規化（本番既定温度とは異なる — run-eval ヘッダー参照）。
 */
export function buildCorrectiveProductionPrompt(
  scene: DetectorSceneParams,
  utterance: string,
): string {
  return buildPragmaticErrorCorrectionPrompt(
    { inputText: utterance, situation: composeSceneContext(scene) },
    PRODUCTION_DUMMY_CONTEXT,
  );
}

/**
 * claude-cli 用の最小システムプロンプト（フォーマット制御のみ）。
 * ユーザープロンプトは Gemini と完全同一に保ち、構造化出力の強制手段の差
 * （Gemini=スキーマ強制 / Claude=テキストJSON指示）だけをここに隔離する。
 * Claude Code のエージェント用システムプロンプトを --system-prompt で上書きする
 * （上書きの成立は実行前に verifySystemPromptOverride で検証する）。
 *
 * ⚠️ 英語フレーム必須（2026-07-16 実測）: `claude -p --system-prompt` は
 * 完全日本語のシステムプロンプトを無視する挙動を確認（英語フレームなら
 * 日本語を含んでいても従う）。実験条件の本体（detector プロンプト）は
 * user メッセージ側にあり Gemini と同一のため、このハーネスの言語は
 * 研究条件に影響しない。
 */
export const CLAUDE_CLI_SYSTEM_PROMPT = `You are a JSON output assistant. Follow the instructions contained in the user message and output ONLY a single JSON object as the result. No code fences, no preamble, no explanations.`;

/** claude-cli テキスト生成フレームの版識別子（probe4 の meta.prompt_id に併記する用） */
export const CLAUDE_CLI_TEXT_FRAME_ID = 'claude-cli-text-frame-v1';

/**
 * claude-cli 用の非JSON（プレーンテキスト）最小システムプロンプト。
 * probe4（本質主義質問）は自由記述の収束を観察するため、JSON 指示や
 * フォーマット制約を一切足さない（制約自体が出力分布を歪めるため）。
 * 英語フレーム必須の理由は CLAUDE_CLI_SYSTEM_PROMPT の注記と同じ（2026-07-16 実測）。
 */
export const CLAUDE_CLI_TEXT_SYSTEM_PROMPT = `You are a helpful assistant. Answer the user's message in Japanese as you normally would. Output the answer text only.`;
