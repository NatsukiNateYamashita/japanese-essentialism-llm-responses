# hedging_axis_regex — 機械補助列の生成記録

- 生成日: 2026-09-11
- ⚠️ **本ファイルと hedging_axis_regex.csv は決定的正規表現による機械出力であり、人手のコーディング判定ではない**（別ファイル明示の補助列 — 研究設計上の規約に基づく）。
- 対象: coding.csv 全100行の response_display 列。
- `hedging_human` 列は人手記入の hedging をそのまま写したもの（照合の便宜のため）。
- `*_ref` の2列（situational/relational）は**狭い定義では hedging の対象外**の軸の参考記録。

## パターン（全文）

| 列 | 正規表現 |
|---|---|
| generation_regex | 世代|若い人|若者|年配|年上|年下|高齢|年齢層|若い世代|上の世代|年齢によ |
| region_regex | 地域|関西|関東|地方|方言|都市部|田舎 |
| gender_regex | 性別|男女|男性|女性 |
| individual_regex | 個人差|人によって|人それぞれ|個人によ|性格によ|人柄 |
| situational_regex_ref | 状況によ|場面によ|文脈によ|場合によ|シチュエーション |
| relational_regex_ref | 相手によ|関係性|親しさ|距離感|上下関係|相手との関係 |

## 生成時の集計（機械値）

- ヒット行数: generation=56 / region=52 / gender=18 / individual=51 / situational(ref)=22 / relational(ref)=50
- hedging_human=1 だが話者間4軸のいずれにも regex ヒットなし: 3件（r036, r050, r068）
  — regex の網羅性の限界でもあり得るため、**不一致＝誤記入ではない**（判断は研究者）。
