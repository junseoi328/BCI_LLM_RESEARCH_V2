"""보고서용 집계: 조건 × 문장 길이별 입력 횟수·문장 완성 시간, 대조군 대비 감소율, 대응표본 t 검정(Holm 보정).
의존성 없이(math/statistics) 구현했다. 검정은 '참가자별 평균'끼리 짝지어 비교한다(시행을 독립 표본으로 세면 p 가 부풀려진다)."""
from __future__ import annotations

import csv
import io
import math
from collections import defaultdict
from itertools import combinations
from statistics import mean, stdev

LENGTHS = ["short", "medium", "long"]
CONTROL = "D"
COND_NAMES = {"A": "Auto-toggle", "B": "초성열", "C": "초성열 + Auto-toggle", "D": "대조군(쌩 입력)"}
LEN_NAMES = {"short": "Short (3~5음절)", "medium": "Medium (6~10음절)", "long": "Long (11음절~)", "all": "전체"}
METRICS = {"inputs": "입력 횟수", "time_s": "문장 완성 시간(초)", "kspc": "음절당 입력 수", "ocm": "분당 글자 수"}


def _r(x, n=2):
    return None if x is None else round(x, n)


def _betacf(a: float, b: float, x: float) -> float:
    tiny, qab, qap, qam = 1e-30, a + b, a + 1, a - 1
    c, d = 1.0, 1 - qab * x / qap
    d = 1 / (d if abs(d) > tiny else tiny)
    h = d
    for m in range(1, 300):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1 + aa * d; d = 1 / (d if abs(d) > tiny else tiny)
        c = 1 + aa / c; c = c if abs(c) > tiny else tiny
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1 + aa * d; d = 1 / (d if abs(d) > tiny else tiny)
        c = 1 + aa / c; c = c if abs(c) > tiny else tiny
        de = d * c
        h *= de
        if abs(de - 1) < 3e-12:
            break
    return h


def t_pvalue(t: float, df: int) -> float:
    """양측 p. t 분포 = 정규화 불완전 베타 I_{df/(df+t²)}(df/2, 1/2)."""
    x = df / (df + t * t)
    a, b = df / 2, 0.5
    bt = math.exp(math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log(1 - x)) if 0 < x < 1 else 0.0
    return min(1.0, bt * _betacf(a, b, x) / a if x < (a + 1) / (a + b + 2) else 1 - bt * _betacf(b, a, 1 - x) / b)


def paired(a: list[float], b: list[float]) -> dict:
    d = [x - y for x, y in zip(a, b)]
    n = len(d)
    if n < 2:
        return {"n": n, "mean_diff": _r(mean(d), 3) if d else None, "t": None, "df": None, "p": None, "dz": None}
    sd = stdev(d)
    if sd == 0:
        return {"n": n, "mean_diff": _r(mean(d), 3), "t": None, "df": n - 1, "p": 0.0 if mean(d) else 1.0, "dz": None}
    t = mean(d) / (sd / math.sqrt(n))
    return {"n": n, "mean_diff": _r(mean(d), 3), "t": _r(t, 3), "df": n - 1, "p": t_pvalue(t, n - 1), "dz": _r(mean(d) / sd, 3)}


def _holm(ps: list[float | None]) -> list[float | None]:
    idx = sorted((i for i, p in enumerate(ps) if p is not None), key=lambda i: ps[i])
    out, run, m = list(ps), 0.0, len(idx)
    for rank, i in enumerate(idx):
        run = max(run, min(1.0, ps[i] * (m - rank)))
        out[i] = run
    return out


def _valid(r: dict) -> bool:
    return r.get("exp_type", "fixed") == "fixed" and r.get("mode") == "main" and r.get("status") == "completed" and bool(r.get("success"))


def _vals(r: dict) -> dict:
    return {"inputs": r.get("selections"), "time_s": None if r.get("completion_ms") is None else r["completion_ms"] / 1000,
            "kspc": r.get("kspc"), "ocm": r.get("ocm")}


def report(res: list[dict]) -> dict:
    main = [r for r in res if r.get("exp_type", "fixed") == "fixed" and r.get("mode") == "main"]
    conds = [c for c in COND_NAMES if any(r["condition"] == c for r in main)]
    ok = [r for r in main if _valid(r)]
    lens = [L for L in LENGTHS if any(r.get("block") == L for r in main)]
    cells, pm = [], {}      # pm[(metric, length, cond, participant)] = 참가자 평균

    def sel(c, L):
        return [r for r in ok if r["condition"] == c and (L == "all" or r.get("block") == L)]

    for L in (*lens, "all"):
        for c in conds:
            rows, allr = sel(c, L), [r for r in main if r["condition"] == c and (L == "all" or r.get("block") == L)]
            parts = defaultdict(list)
            for r in rows:
                parts[r["participant_id"]].append(r)
            cell = {"condition": c, "length": L, "n_trials": len(allr), "n_valid": len(rows), "n_participants": len(parts),
                    "exact_rate": _r(len(rows) / len(allr), 3) if allr else None,
                    "timeouts": sum(1 for r in allr if r.get("status") == "timeout"), "aborted": sum(1 for r in allr if r.get("status") == "aborted"),
                    "corrections": _r(mean(r.get("corrections", 0) for r in rows), 2) if rows else None}
            for m in METRICS:
                per = {p: [v for v in (_vals(r)[m] for r in rs) if v is not None] for p, rs in parts.items()}
                per = {p: mean(v) for p, v in per.items() if v}
                for p, v in per.items():
                    pm[(m, L, c, p)] = v
                trial_v = [v for v in (_vals(r)[m] for r in rows) if v is not None]
                basis = list(per.values()) if len(per) >= 2 else trial_v         # 참가자 2명 이상이면 참가자 평균의 SD, 아니면 시행 SD
                cell[m] = _r(mean(per.values()), 2) if per else None
                cell[m + "_sd"] = _r(stdev(basis), 2) if len(basis) >= 2 else None
            cells.append(cell)
    byc = {(c["condition"], c["length"]): c for c in cells}
    for c in cells:                       # 대조군 대비 감소율(+: 대조군보다 적게/빠르게)
        base = byc.get((CONTROL, c["length"]))
        for m in ("inputs", "time_s"):
            c[m + "_vs_control"] = _r(100 * (1 - c[m] / base[m]), 1) if base and base.get(m) and c.get(m) is not None and c["condition"] != CONTROL else None

    stats = []
    for L in (*lens, "all"):
        for m in ("inputs", "time_s"):
            rows = []
            for a, b in combinations(conds, 2):
                common = sorted({p for (mm, LL, c, p) in pm if mm == m and LL == L and c == a} & {p for (mm, LL, c, p) in pm if mm == m and LL == L and c == b})
                rows.append({"metric": m, "length": L, "a": a, "b": b, **paired([pm[(m, L, a, p)] for p in common], [pm[(m, L, b, p)] for p in common])})
            for r, ph in zip(rows, _holm([r["p"] for r in rows])):
                r["p_holm"] = ph
            stats += rows
    for r in stats:
        r["p"], r["p_holm"] = (None if r["p"] is None else round(r["p"], 4)), (None if r["p_holm"] is None else round(r["p_holm"], 4))

    sent = defaultdict(list)
    for r in ok:
        sent[(r["condition"], r.get("sentence_id"))].append(r)
    by_sentence = [{"condition": c, "sentence_id": s, "length": rs[0].get("block"), "target_len": rs[0].get("target_len"), "target": rs[0].get("target"),
                    "n": len(rs), "inputs": _r(mean(r["selections"] for r in rs), 2),
                    "time_s": _r(mean(r["completion_ms"] for r in rs if r.get("completion_ms") is not None) / 1000, 2) if any(r.get("completion_ms") is not None for r in rs) else None}
                   for (c, s), rs in sorted(sent.items(), key=lambda kv: (kv[0][0], kv[1][0].get("target_len") or 0, kv[0][1] or ""))]
    people = sorted({r["participant_id"] for r in main})
    sims = {(r.get("sim_accuracy"), r.get("sim_selection_ms")) for r in main}
    return {"conditions": conds, "cond_names": COND_NAMES, "lengths": lens, "len_names": LEN_NAMES, "metric_names": METRICS, "control": CONTROL,
            "meta": {"participants": len(people), "trials": len(main), "valid": len(ok), "timeouts": sum(1 for r in main if r.get("status") == "timeout"),
                     "aborted": sum(1 for r in main if r.get("status") == "aborted"), "wrong": sum(1 for r in main if r.get("status") == "completed" and not r.get("success")),
                     "sim": [{"accuracy": a, "selection_ms": s} for a, s in sorted(sims, key=str)], "sentences": len({r.get("sentence_id") for r in main})},
            "cells": cells, "stats": stats, "by_sentence": by_sentence}


def table_csv(rep: dict, which: str) -> str:
    out = io.StringIO()
    out.write("﻿")
    w = csv.writer(out)
    if which == "report_stats":
        w.writerow(["지표", "문장 길이", "조건 A", "조건 B", "짝 수(참가자)", "평균 차(A−B)", "t", "df", "p", "p(Holm 보정)", "Cohen dz"])
        for s in rep["stats"]:
            w.writerow([rep["metric_names"][s["metric"]], rep["len_names"][s["length"]], rep["cond_names"][s["a"]], rep["cond_names"][s["b"]], s["n"], s["mean_diff"], s["t"], s["df"], s["p"], s["p_holm"], s["dz"]])
    else:
        w.writerow(["조건", "문장 길이", "시행 수", "유효 시행", "참가자", "정확 일치율", "입력 횟수 평균", "입력 횟수 SD", "문장 완성 시간 평균(초)", "시간 SD",
                    "음절당 입력 수", "분당 글자 수", "오류 정정 횟수", "입력 횟수 감소율(대조군 대비 %)", "완성 시간 감소율(대조군 대비 %)"])
        for c in rep["cells"]:
            w.writerow([rep["cond_names"][c["condition"]], rep["len_names"][c["length"]], c["n_trials"], c["n_valid"], c["n_participants"], c["exact_rate"],
                        c["inputs"], c["inputs_sd"], c["time_s"], c["time_s_sd"], c["kspc"], c["ocm"], c["corrections"], c["inputs_vs_control"], c["time_s_vs_control"]])
    return out.getvalue()
