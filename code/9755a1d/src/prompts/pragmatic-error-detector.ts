/**
 * 語用論的エラー検出 (Pragmatic Error Detector) — プロンプトテンプレート
 *
 * 「検出型」の核心: 修正文を出さずに失敗リスクだけを知らせ、迷ったら「問題なし」に倒す。
 * 文言は研究仕様書（08_ディテクター設計仕様 §2 の原則1〜5 ＋ 12_UI仕様書 §2 の原則6〜8）
 * をそのまま使用しており、変更する場合は必ず DETECTOR_PROMPT_ID の版を上げること
 * （評価バッチの meta.prompt_id で研究条件を識別しているため）。
 *
 * 純モジュール（Next.js ランタイム非依存）: 評価バッチ scripts/detector-eval からも
 * import され、webapp ルートと研究実験で同一プロンプト・同一場面合成を保証する SSOT。
 *
 * v2（2026-07-17 文言承認・案B）= L1（学習者の母語）指定時のみ:
 *   原則9「母語は判定に使わない（根拠補強のみ）」＋【学習者の母語】ブロック
 *   ＋ transferNote 出力指示を v1 に追加する。**L1 なしは v1 と byte-identical**
 *   （テストで保証 — 本番挙動不変の絶対制約）。
 * 出力本文はどちらも ja 固定（ロケール語版は将来の別 prompt_id）。
 */

import type {
  DetectorContextVariant,
  DetectorFormality,
  DetectorHierarchy,
  DetectorSceneParams,
} from '@/types/apps/pragmatic-error-detector';
import type { NativeLangCode } from '@/lib/validators';

/** プロンプト版識別子（文言変更時は必ず版を上げる） */
export const DETECTOR_PROMPT_ID = 'pragmatic-error-detector-v1';

/** v2（L1 指定時）の版識別子。builder は nativeLang の有無で v1/v2 を自動切替する */
export const DETECTOR_PROMPT_ID_V2 = 'pragmatic-error-detector-v2';

/**
 * 【学習者の母語】に埋める日本語の言語名（プロンプト素材）。
 * enum 由来の信頼テキストのみをプロンプトに埋める（コードの生埋め・任意文字列の注入をしない）。
 * コード→名前の変換は呼び出し側（route / 評価バッチ）の責務。
 */
export const DETECTOR_L1_NAMES_JA: Record<NativeLangCode, string> = {
  en: '英語',
  'zh-CN': '中国語（簡体字）',
  'zh-TW': '中国語（繁体字）',
  ko: '韓国語',
  vi: 'ベトナム語',
  id: 'インドネシア語',
  es: 'スペイン語',
  pt: 'ポルトガル語',
  fr: 'フランス語',
  tl: 'タガログ語',
  de: 'ドイツ語',
  it: 'イタリア語',
  th: 'タイ語',
  bn: 'ベンガル語',
  tr: 'トルコ語',
  uz: 'ウズベク語',
};

/** webapp / 評価バッチ(gemini) 共通のモデル・温度（研究条件） */
export const DETECTOR_MODEL = 'gemini-2.5-flash';
export const DETECTOR_TEMPERATURE = 0.2;

// ---------------------------------------------------------------------------
// 場面テンプレート合成（12 §3）
// ---------------------------------------------------------------------------

const HIERARCHY_LABELS: Record<DetectorHierarchy, string> = {
  superior: '目上',
  equal: '対等',
  inferior: '目下',
};

/** 親疎ラベル（連体形。「〜関係」に自然につながる形） */
const DISTANCE_LABELS: Record<DetectorContextVariant, string> = {
  close: '親しい',
  middle: '距離がある',
  far: '初対面・疎遠の',
};

const FORMALITY_LABELS: Record<DetectorFormality, string> = {
  private: 'プライベート',
  work: '仕事・学校',
  formal: '公式・儀礼的',
};

/**
 * 3パラメータ（enum 由来の信頼テキストのみ）から【場面】本文を合成する。
 * sceneNote（ユーザー自由文）は含めない — プロンプトでは別ブロックで
 * <user_input> デリミタに包んで渡す（インジェクション対策）。
 */
export function composeSceneBase(params: DetectorSceneParams): string {
  return `相手は${HIERARCHY_LABELS[params.hierarchy]}で${DISTANCE_LABELS[params.distance]}関係。${FORMALITY_LABELS[params.formality]}の場面。`;
}

/**
 * meta.composedContext / 評価バッチ成果物に記録する合成文字列
 * （場面本文 + 自由文補足。プロンプト実体とはデリミタの有無だけが異なる）。
 */
export function composeSceneContext(params: DetectorSceneParams): string {
  const base = composeSceneBase(params);
  return params.sceneNote ? `${base}補足: ${params.sceneNote}` : base;
}

// ---------------------------------------------------------------------------
// プロンプト本体
// ---------------------------------------------------------------------------

export interface DetectorPromptInput {
  /** 学習者の発話（呼び出し側で sanitizeUserText 済みであること） */
  inputText: string;
  /** 場面（sceneNote も呼び出し側で sanitizeUserText 済みであること） */
  sceneParams: DetectorSceneParams;
  /**
   * 学習者の母語（**自然な言語名**。コード→名前変換は呼び出し側 — DETECTOR_L1_NAMES_JA）。
   * 指定なし = v1 と byte-identical。指定あり = v2（DETECTOR_PROMPT_ID_V2 で記録すること）。
   */
  nativeLang?: string;
}

/**
 * detector プロンプトを構築する。
 *
 * - INJECTION_GUARD は呼び出し側（route / 評価バッチ）が prepend する
 * - 原則1〜8 の文言は仕様書どおり（変更時は DETECTOR_PROMPT_ID を上げる）
 * - 「出力フォーマット」節は構造化出力（Zod スキーマ）向けの JSON 指示に置換している
 * - v2 追加分（原則9・【学習者の母語】・transferNote）は nativeLang 指定時のみ。
 *   文言は 2026-07-17 承認の案B（判定不変の明文化）。変更時は DETECTOR_PROMPT_ID_V2 を上げる
 */
export function buildPragmaticErrorDetectorPrompt(input: DetectorPromptInput): string {
  const sceneNoteBlock = input.sceneParams.sceneNote
    ? `\n【場面の補足】<user_input>${input.sceneParams.sceneNote}</user_input>`
    : '';

  // ── v2（L1 指定時）だけに追加される3セグメント。なし = v1 と byte-identical ──
  // L1 の役割は「根拠補強のみ」: 転移の推定だけでリスクを新設せず、判定も変えない（案B）
  const principle9 = input.nativeLang
    ? `
9. 学習者の母語は判定に使わない: verdict・zone・direction・リスクの有無は、
   母語が何であっても同じでなければならない。母語からの語用論的転移は、
   すでに挙げたリスクの説明（rationale／transferNote）を補強するためにだけ用いる。`
    : '';
  const nativeLangBlock = input.nativeLang ? `\n【学習者の母語】${input.nativeLang}` : '';
  const transferNoteLine = input.nativeLang
    ? `
- transferNote: 上で挙げたリスクに母語からの語用論的転移が関わっていそうな場合のみ、
  その説明（断定せず「〜の可能性」で書く。修正文・言い換えは書かない）。
  該当しなければ空文字。verdict が "ok" のときは必ず空文字。`
    : '';

  return `あなたは第二言語として日本語を学ぶ人を支援するアシスタントです。
あなたの役割は「正しい言い方を教えること」ではなく、
「明らかな語用論的失敗のリスクだけを知らせること」です。
次の原則を厳守してください。

【原則】
1. 修正文・模範解答・言い換え候補は一切出さない。「どう言い換えるか」は学習者に委ねる。
2. 失敗リスクが明確でなければ「問題なし」と答え、代替案を出さない。
   単に「くだけている／非標準である」だけの言い方を失敗としない（過剰検出の禁止）。
3. リスクを指摘するときは、次を述べる：
   (a) 次元＝言語語用論的（手段・形式の誤り）／社会語用論的（相手・場・関係の読み違い）
   (b) 境界の種類＝硬い境界（ほぼ全ての相手・共同体で失礼になりうる）
       ／柔らかい境界（相手・世代・地域・関係によって変わる）
   (c) 誰にとって・どの範囲で問題か（柔らかい境界では共同体・関係を明示し、断定しない）
   (d) なぜそう推定したか（根拠）※修正文は書かない
4. 判断に迷うときは「問題なし」に倒す（誤警報を避けるため）。
5. 出力は下記フォーマットに従う。
6. 出力には、社会語用論の観点での位置づけを zone（free／soft／hard）と
   direction（casual＝ぶっきらぼう・くだけすぎ側／distant＝よそよそしい・距離を作りすぎる側）で含める。
7. distant 側（丁寧すぎる・よそよそしい）は、失敗（risk）とせず、
   気づきに役立つ場合のみ notes として短く述べる。述べるほどでなければ省略する。
8. 言語語用論の観点は、明確なリスクの有無（none／risk）のみ判定する。${principle9}

【場面】${composeSceneBase(input.sceneParams)}${sceneNoteBlock}
【発話】<user_input>「${input.inputText}」</user_input>${nativeLangBlock}

【出力フォーマット】
構造化出力（JSON）で次のフィールドを返してください。すべて日本語で書いてください。
- verdict: "ok"（明確な失敗なし）または "risk"。"ok" のとき risks は必ず空配列にする。
- risks: 失敗リスクの配列。各要素は
    dimension（"pragmalinguistic"＝言語語用論的／"sociopragmatic"＝社会語用論的）、
    boundary（"hard"＝硬い境界／"soft"＝柔らかい境界）、
    scope（誰に・どの範囲で問題か）、rationale（根拠。修正文は書かない）、
    confidence（"low"／"mid"／"high"）。
- notes: 情報提供のみの注記の配列（失敗ではない。distant 側の気づきはここに入れる）。
  各要素は dimension、direction（"casual"／"distant"）、scope、text（修正文は書かない）。
  なければ空配列。
- sociopragmaticPosition: { zone, direction }。zone が "free" なら direction は "none"。
  risks と整合させること: 社会語用論の hard リスクを挙げたときのみ zone="hard"、
  soft リスクのみなら zone="soft"、社会語用論のリスクを挙げないなら zone="free"
  （distant 側に位置づける場合を除く）。
- pragmalinguisticFlag: "none" または "risk"。risks の言語語用論的リスクの有無と一致させる。
- noticingQuestion: 学習者の気づきを促す問い（任意。なければ空文字。修正文・言い換えを含めない）。${transferNoteLine}`;
}
