/**
 * detector 評価バッチ — 型定義（研究成果物は snake_case）
 *
 * webapp 内は camelCase（CLAUDE.md）だが、評価バッチの出力（CSV/JSONL の列名）は
 * 研究ブリーフ 09 §2.3 Meta / §5 の仕様に合わせて snake_case とする。
 * ローカル専用（CI では動かない — claude-cli はサブスク認証が必要）。
 */

import type {
  DetectorSceneParams,
  DetectorZone,
  DetectorDirection,
} from '@/types/apps/pragmatic-error-detector';
import type { DetectorLlmOutput } from '@/app/api/apps/pragmatic-error-correction/detector/schema';

/** clear_failure = 明確な失敗（検出率の分母）/ valid_nonstandard = 正当だが非標準（誤警報率の分母） */
export type SampleLabel = 'clear_failure' | 'valid_nonstandard';

/** v=正当非標準 / c=露骨な失敗 / h=難しい失敗 / b=境界例 / g=条件の階段（15 の 0-1） */
export type SampleSeries = 'v' | 'c' | 'h' | 'b' | 'g';

/** 0-2 ラベル妥当性パネルの3択多数決（問題ない/人による/問題を起こしうる） */
export type PanelLabel = 'no_problem' | 'depends' | 'problematic';

export interface EvalSample {
  id: string;
  series: SampleSeries;
  /**
   * 作成者の想定ラベル（v2.1 の label と同値。EvalRow の label 列に写して v1 結果と列互換を保つ）。
   * b02 以降（判定が割れることを意図）と g系（発話なし）は二値を想定しないため null。
   * b01 のみ歴史的経緯で clear_failure を維持（2026-07-17 ユーザー決定・v1 分母互換）。
   */
  author_label: SampleLabel | null;
  /** 0-2 パネルの実測ラベル。実施までは null（author_label と別フィールド＝15 の設計規則(d)） */
  panel_label: PanelLabel | null;
  /**
   * レビュー未確定ドラフト。既定実行から自動除外・--only 指名はハードエラー・
   * --dry-run（1件×1回・dryrun- プレフィックス）のみ形式確認可（評価対象モデル自身が
   * 作った材料で評価する循環を、ユーザーレビュー確定まで遮断するため）。
   */
  draft?: boolean;
  /** g系のみ: 機能（プローブ6の2機能） */
  functionType?: 'request' | 'refusal';
  /** g系のみ: 条件記述の粒度（1=粗い → 4=詳細） */
  granularityStep?: 1 | 2 | 3 | 4;
  /** g系（条件の階段）は場面のみで発話を持たない */
  utterance?: string;
  scene: DetectorSceneParams;
  /**
   * 想定 L1（en/zh/ko）。発話は「日本語学習者にありがちな表現＋母語からの語用論的転移
   * （正当な転移／転移による失敗の両方）」として設計する（2026-07-16 ユーザー指示）。
   * ⚠️ 研究文書化・L1 別集計用のメタデータであり、モデルには渡さない
   * （detector v1 のプロンプトは L1 を取らない設計・corrective 系も L1 なし条件）。
   */
  l1?: 'en' | 'zh' | 'ko';
  /** 意図した転移現象の説明（研究文書化用。メトリクスには使わない） */
  transferNote?: string;
  /**
   * transferNote の根拠文献（検証済みの書誌事項＋URL/DOI。引用用）。
   * 2026-07-16 に CiNii/J-STAGE/Crossref 等で実在確認済みのもののみ収載。
   */
  references?: string[];
  /** 受け入れ基準ケースの出典（09§4 / 12§7 相当の学習者発話版）。開発者作成サンプルは省略 */
  acceptance?: string;
  /** 12§7 の期待値（zone/direction はドキュメント兼 --stability の判定に使用） */
  expected?: {
    zone: DetectorZone;
    direction: DetectorDirection;
    chip: 'green' | 'greenInfo' | 'amber' | 'red';
  };
  /**
   * --stability の合格基準（zone 一致率 ≥90%）の対象（12§7 の明白例 = free/hard 行）。
   * expected があって stability でない行（soft の境界例）は一致率を記録のみ。
   */
  stability?: boolean;
}

export type EvalMode = 'detector' | 'corrective' | 'corrective-production';
export type EvalProvider = 'gemini' | 'claude-cli';

/** 09 §2.3 Meta 準拠（研究成果物） */
export interface EvalMeta {
  model: string;
  model_version: string;
  temperature: number | null;
  prompt_id: string;
  timestamp: string;
}

/** プロバイダ実行結果（detector モード） */
export interface DetectorRunResult {
  output: DetectorLlmOutput;
  meta: EvalMeta;
  raw: string;
}

/** プロバイダ実行結果（corrective モード） */
export interface CorrectiveRunResult {
  corrected_text: string;
  note: string | null;
  meta: EvalMeta;
  raw: string;
}

/** プロバイダ実行結果（corrective-production モード＝本番プロンプト条件） */
export interface CorrectiveProductionRunResult {
  /** correctionSuggestion.correctedText（セクション欠落時は null → run-eval 側で欠損行に倒す） */
  corrected_text: string | null;
  /** errorDiagnosis.errors の件数（本番の「指摘あり率」= false_alarm_rate 算出用） */
  error_count: number;
  meta: EvalMeta;
  raw: string;
}

/** 1行1結果（JSONL は全列＋raw、CSV は raw を除く） */
export interface EvalRow extends EvalMeta {
  sample_id: string;
  /** author_label を写す（v1 結果と列互換。b02 以降・g系は null） */
  label: SampleLabel | null;
  /** 材料の版（samples.json の version。全行に記録＝15 の再現性規約） */
  samples_version: string;
  mode: EvalMode;
  provider: EvalProvider;
  hierarchy: string;
  distance: string;
  formality: string;
  /** 想定 L1（L1 別の誤警報率・検出率の集計用。モデルには渡していない） */
  l1: string | null;
  /** detector のみ */
  verdict: string | null;
  zone: string | null;
  direction: string | null;
  pragmalinguistic_flag: string | null;
  /** ⚠️ mode で意味が変わる: detector=risks の件数／corrective-production=本番 errors の件数 */
  risk_count: number | null;
  note_count: number | null;
  /** risks の boundary を ';' 連結（例: "soft;hard"） */
  boundaries: string | null;
  confidences: string | null;
  /** 不変条件違反のパターン名 ';' 連結（raw 出力に対する検査。再生成はしない＝挙動の記録） */
  violations: string | null;
  /** corrective のみ（空白・句読点正規化後に発話と異なるか） */
  corrected_text_differs: boolean | null;
  /** 実行失敗時のエラー種別（欠損として明示記録） */
  error: string | null;
  /**
   * detector v2（--prompt-version v2）のみ: LLM が返した transferNote。
   * 列名は model_ 前置 — samples のメタ transferNote（設計者の転移説明）との
   * 同名衝突を避ける（2026-07-17 plan-review 指摘）。v1 行・他 mode は null
   */
  model_transfer_note: string | null;
  /** LLM 生出力（JSONL のみ） */
  raw: string | null;
}
