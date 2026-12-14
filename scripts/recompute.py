# -*- coding: utf-8 -*-
"""Recompute the result tables from the blind coding sheet.
盲検コーディングの表から、集計の表を作り直し、aggregate/ の表と照らす。

Usage / 使い方（リポジトリの一番上で）:
    python3 scripts/recompute.py

Python 3.8 以上。標準ライブラリだけを使う。
Wilcoxon の検定（aggregate.json の pattern_count の中）は、この スクリプトでは作り直さない。
"""
import csv
import json
import math
import os
import sys
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOL = 1e-9


def wilson(k, n, z=1.96):  # the original code (stats.ts) uses z = 1.96
    if n == 0:
        return (0.0, 1.0)
    p = k / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (max(0.0, centre - half), min(1.0, centre + half))


def load_rows():
    with open(os.path.join(ROOT, 'coding', 'coding_key.json'), encoding='utf-8') as f:
        mapping = json.load(f)['mapping']
    rows = []
    with open(os.path.join(ROOT, 'coding', 'coding.csv'), encoding='utf-8', newline='') as f:
        for r in csv.DictReader(f):
            k = mapping[r['coding_id']]
            rows.append({
                'provider': k['provider'], 'condition': k['condition'],
                'question_id': k['question_id'],
                'top': r['top_answer_code'].strip(),
                'pattern_count': int(r['pattern_count']),
                'hedging': int(r['hedging']),
            })
    assert len(rows) == 100, len(rows)
    return rows


def convergence(rows):
    """Plain condition only: modal code share per model x question. 素の条件だけ。"""
    out = []
    cells = defaultdict(list)
    for r in rows:
        if r['condition'] == 'plain':
            cells[(r['provider'], r['question_id'])].append(r['top'])
    for (prov, q) in sorted(cells):
        c = Counter(cells[(prov, q)]).most_common()
        n = len(cells[(prov, q)])
        tie = len(c) > 1 and c[1][1] == c[0][1]
        lo, hi = wilson(c[0][1], n)
        out.append({'provider': prov, 'question_id': q, 'n': n,
                    'modal_code': '' if tie else c[0][0], 'modal_count': c[0][1],
                    'convergence_rate': c[0][1] / n, 'ci_lower': lo, 'ci_upper': hi,
                    'tie': tie})
    return out


def pattern_counts(rows):
    cells = defaultdict(lambda: {'plain': [], 'scoped': []})
    for r in rows:
        cells[(r['provider'], r['question_id'])][r['condition']].append(r['pattern_count'])
    out = []
    for (prov, q) in sorted(cells):
        p, s = cells[(prov, q)]['plain'], cells[(prov, q)]['scoped']
        pm, sm = sum(p) / len(p), sum(s) / len(s)
        out.append({'provider': prov, 'question_id': q, 'n_plain': len(p), 'n_scoped': len(s),
                    'plain_mean': pm, 'scoped_mean': sm, 'diff': round(sm - pm, 10)})
    return out


def hedging(rows):
    out = []
    for scope in ['all', 'claude-cli', 'gemini']:
        for cond in ['plain', 'scoped']:
            sel = [r for r in rows if r['condition'] == cond and (scope == 'all' or r['provider'] == scope)]
            k = sum(r['hedging'] for r in sel)
            lo, hi = wilson(k, len(sel))
            out.append({'scope': scope, 'condition': cond, 'n': len(sel), 'k': k,
                        'rate': k / len(sel), 'ci_lower': lo, 'ci_upper': hi})
    return out


def same(a, b):
    try:
        return abs(float(a) - float(b)) <= 1e-6
    except ValueError:
        return str(a).strip().lower() == str(b).strip().lower()


def check(name, computed, keys, idcols):
    with open(os.path.join(ROOT, 'aggregate', name), encoding='utf-8', newline='') as f:
        published = list(csv.DictReader(f))
    ok = len(published) == len(computed)
    pub = {tuple(r[c] for c in idcols): r for r in published}
    for c in computed:
        p = pub.get(tuple(str(c[k]) for k in idcols))
        if p is None:
            ok = False
            print(f'  {name}: missing row {[c[k] for k in idcols]}')
            continue
        for k in keys:
            if not same(c[k], p[k]):
                ok = False
                print(f'  {name}: {[c[i] for i in idcols]} {k}: recomputed={c[k]} published={p[k]}')
    print(f'{name}: {"OK" if ok else "MISMATCH"} ({len(computed)} rows)')
    return ok


def main():
    rows = load_rows()
    results = [
        check('table3_convergence.csv', convergence(rows),
              ['n', 'modal_code', 'modal_count', 'convergence_rate', 'ci_lower', 'ci_upper', 'tie'],
              ['provider', 'question_id']),
        check('table3_pattern_counts.csv', pattern_counts(rows),
              ['n_plain', 'n_scoped', 'plain_mean', 'scoped_mean', 'diff'],
              ['provider', 'question_id']),
        check('hedging_rates.csv', hedging(rows),
              ['n', 'k', 'rate', 'ci_lower', 'ci_upper'],
              ['scope', 'condition']),
    ]
    return 0 if all(results) else 1


if __name__ == '__main__':
    sys.exit(main())
