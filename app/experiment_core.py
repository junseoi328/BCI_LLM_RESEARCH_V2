"""연구용 실험 모드: 저장소(SQLite, DATABASE_URL 이 있으면 Postgres)와 지표 계산.

원시 기록(event/prediction/trial/survey/session)은 그대로 보존하고, 지표는 내보낼 때마다 원시 기록에서
다시 계산한다 — 정규화 기준을 고쳐도 데이터를 잃지 않고, 추론통계(반복측정)는 CSV 로 R/Python 에서 한다.
목표 문장(target)은 컨트롤러가 trial 기록에만 넣고 추천 엔진(/speller)에는 전달하지 않는다.
"""
from __future__ import annotations

import csv
import io
import json
import os
import re
import sqlite3
import threading
import unicodedata
from collections import defaultdict
from pathlib import Path
from statistics import mean

KINDS = ("event", "prediction", "trial", "survey", "session", "bench")
ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,40}$")
BASELINE_COND = "D"   # 쌩으로 입력(없으면 A)


# ---------------------------------------------------------------- 정규화·지표
def norm(s: str) -> str:
    """NFKC → 소문자 → 공백·문장부호·기호 제거. 한글은 음절(NFC) 단위로 비교한다."""
    s = unicodedata.normalize("NFKC", s or "").lower()
    return "".join(c for c in s if not (c.isspace() or unicodedata.category(c)[0] in "PSZC"))


def lev(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def jamo_count(s: str) -> int:
    """Auto Toggle 로 이 문장을 오류 없이 칠 때 필요한 최소 선택 수(자음+모음+받침, 띄어쓰기 1타 포함)."""
    n = 0
    for c in unicodedata.normalize("NFKC", s or ""):
        if "가" <= c <= "힣":
            n += 2 + (1 if (ord(c) - 0xAC00) % 28 else 0)
        elif c.isspace():
            n += 1
        elif not unicodedata.category(c).startswith("P"):
            n += 1
    return n


def bigram_dice(a: str, b: str) -> float | None:
    """글자 2-gram Dice 유사도(0~1). 자유 발화에서 의도한 말과 결과가 얼마나 비슷한지(같은 뜻의 다른 표현 일부 허용)."""
    a, b = norm(a), norm(b)
    if not a or not b:
        return None
    ga = [a[i:i + 2] for i in range(len(a) - 1)] or [a]
    gb = [b[i:i + 2] for i in range(len(b) - 1)] or [b]
    left = list(gb)
    hit = 0
    for g in ga:
        if g in left:
            left.remove(g)
            hit += 1
    return round(2 * hit / (len(ga) + len(gb)), 4)


def topk_hits(preds: list[dict], target: str) -> dict:
    """추천이 뜰 때마다, 지금까지 확정한 글자(input_before)가 목표 문장의 앞부분과 맞는 상태에서
    후보 중 목표의 다음 부분으로 시작하는 것이 몇 번째인지 본다. 순위는 화면 순서(1=첫 후보)."""
    t = norm(target)
    n = hit1 = hit3 = hit5 = 0
    for p in preds:
        cands = p.get("candidates") or []
        if not cands:
            continue
        n += 1
        done = norm(p.get("input_before", ""))
        if not t.startswith(done):
            continue
        rest = t[len(done):]
        rank = next((i for i, c in enumerate(cands, 1) if norm(c) and rest.startswith(norm(c))), None)
        hit1 += rank == 1
        hit3 += bool(rank and rank <= 3)
        hit5 += bool(rank and rank <= 5)
    r = (lambda x: round(x / n, 4)) if n else (lambda x: None)
    return {"n_predictions": n, "top1": r(hit1), "top3": r(hit3), "top5": r(hit5)}


def trial_metrics(trial: dict, events: list[dict], preds: list[dict]) -> dict:
    target, out = norm(trial.get("target", "")), norm(trial.get("output", ""))
    sel = [e for e in events if e.get("event_type") == "select"]
    t_first = min((e["t_ms"] for e in sel), default=None)
    t_end = trial.get("t_end_ms")
    total = trial["t_end_ms"] - trial["t_start_ms"] if t_end is not None and trial.get("t_start_ms") is not None else None
    comp = t_end - t_first if t_end is not None and t_first is not None else total
    lat = [p["latency_ms"] for p in preds if p.get("latency_ms") is not None]
    cer = lev(target, out) / len(target) if target else None
    exact = bool(target) and out == target
    k = len(sel)
    base = jamo_count(trial.get("target", ""))
    return {
        "target_len": len(target), "output_len": len(out), "selections": k,
        "completion_ms": comp, "total_ms": total,
        "ocm": round(len(out) / (comp / 60000), 2) if comp else None,
        "kspc": round(k / len(out), 3) if out else None,
        "cer": round(cer, 4) if cer is not None else None,
        "exact": int(exact), "success": int(exact and trial.get("status") == "completed"),
        "corrections": sum(1 for e in sel if e.get("correction")),
        "misdecodes": sum(1 for e in sel if e.get("misdecode")),
        "llm_latency_ms": round(mean(lat), 1) if lat else None,
        "ksr_theory": round(1 - k / base, 4) if base and exact else None,   # 성공(정확히 일치)한 시행만: 오류 없는 Auto Toggle 대비 키 절감
        "bigram_dice": bigram_dice(trial.get("target", ""), trial.get("output", "")),
        **topk_hits(preds, trial.get("target", "")),
    }


# ---------------------------------------------------------------- 저장소
class Store:
    def __init__(self, url: str | None = None, path: str | None = None):
        self.lock = threading.Lock()
        self.pg = bool(url)
        if self.pg:
            import psycopg  # 선택 의존성: 무료 호스팅은 디스크가 재배포마다 지워져 Postgres 가 필요하다
            self.conn = psycopg.connect(url, autocommit=True)
            self.ph = "%s"
        else:
            p = Path(path or "data/experiment.db")
            p.parent.mkdir(parents=True, exist_ok=True)
            self.conn = sqlite3.connect(p, check_same_thread=False, isolation_level=None)
            self.conn.execute("PRAGMA journal_mode=WAL")
            self.ph = "?"
        self.conn.execute("CREATE TABLE IF NOT EXISTS records(kind TEXT, uid TEXT, participant TEXT, session TEXT,"
                          " ts DOUBLE PRECISION, body TEXT, PRIMARY KEY(kind, uid))")

    def put(self, kind: str, uid: str, participant: str, session: str, ts: float, body: dict) -> bool:
        """같은 (kind, uid) 는 한 번만 저장한다(재전송·중복 방지). 새로 저장했으면 True."""
        ph = self.ph
        sql = (f"INSERT INTO records VALUES({ph},{ph},{ph},{ph},{ph},{ph}) ON CONFLICT(kind, uid) DO NOTHING")
        with self.lock:
            cur = self.conn.execute(sql, (kind, uid, participant, session, ts, json.dumps(body, ensure_ascii=False)))
            return cur.rowcount == 1

    def rows(self, kind: str) -> list[dict]:
        with self.lock:
            cur = self.conn.execute(f"SELECT uid, participant, session, ts, body FROM records WHERE kind={self.ph} ORDER BY ts, uid", (kind,))
            data = cur.fetchall()
        return [{**json.loads(b), "uid": u, "participant_id": p, "session_id": s, "server_ts": t} for u, p, s, t, b in data]


_store: Store | None = None


def store() -> Store:
    global _store
    if _store is None:
        _store = Store(os.getenv("DATABASE_URL"), os.getenv("EXPERIMENT_DB_PATH"))
    return _store


# ---------------------------------------------------------------- 결과표
def results(st: Store) -> list[dict]:
    ev, pr = defaultdict(list), defaultdict(list)
    for e in st.rows("event"):
        ev[(e["session_id"], e.get("trial_id"))].append(e)
    for p in st.rows("prediction"):
        pr[(p["session_id"], p.get("trial_id"))].append(p)
    out = []
    for t in st.rows("trial"):
        key = (t["session_id"], t.get("trial_id"))
        if not t.get("target") and t.get("intent"):
            t = {**t, "target": t["intent"]}          # 실험 3: 참가자가 입력 전에 밝힌 의도가 기준
        out.append({**t, **trial_metrics(t, ev[key], pr[key])})
    # KSR(관측): 같은 문장을 baseline 조건(Auto Toggle)에서 본 실험으로 친 평균 선택 수 대비 절감
    base = defaultdict(list)
    bc = BASELINE_COND if any(r.get("condition") == BASELINE_COND for r in out) else "A"
    for r in out:
        if r.get("exp_type", "fixed") == "fixed" and r.get("condition") == bc and r.get("mode") == "main" and r.get("success"):
            base[r.get("sentence_id")].append(r["selections"])
    for r in out:
        b = base.get(r.get("sentence_id"))
        r["ksr_vs_baseline"] = round(1 - r["selections"] / mean(b), 4) if b and mean(b) else None
    return out


COLS = {
    "event_logs": ["participant_id", "session_id", "condition", "trial_id", "sentence_id", "seq", "event_type", "iso_time", "t_ms",
                   "elapsed_ms", "input_before", "input_after", "intended", "decoded", "misdecode", "key_type", "correction",
                   "selected", "selected_rank", "latency_ms", "model_version", "prompt_version", "uid"],
    "prediction_logs": ["participant_id", "session_id", "condition", "trial_id", "sentence_id", "seq", "t_ms", "elapsed_ms", "input_before",
                        "initials", "candidates", "n_candidates", "source", "latency_ms", "selected", "selected_rank", "hit_rank",
                        "model_version", "prompt_version", "uid"],
    "experiment_results": ["participant_id", "session_id", "condition", "trial_id", "sentence_id", "mode", "status", "set_id", "target",
                           "output", "target_len", "output_len", "selections", "completion_ms", "total_ms", "ocm", "kspc", "cer",
                           "exact", "success", "corrections", "misdecodes", "n_predictions", "top1", "top3", "top5", "llm_latency_ms",
                           "ksr_theory", "ksr_vs_baseline", "exp_type", "block", "intent", "fidelity", "changed", "satisfaction", "bigram_dice", "sim_accuracy", "sim_selection_ms", "sim_seed", "sim_error_model", "uid"],
}


def _csv(cols: list[str], rows: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, cols, extrasaction="ignore")
    w.writeheader()
    for r in rows:
        w.writerow({c: (json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v) for c, v in r.items()})
    return "﻿" + buf.getvalue()   # BOM: 엑셀에서 한글이 깨지지 않게


def export_csv(st: Store, name: str) -> str:
    if name == "experiment_results":
        return _csv(COLS[name], results(st))
    if name == "survey_results":
        rows = [{**{k: v for k, v in s.items() if k != "answers"}, **{f"q_{k}": v for k, v in (s.get("answers") or {}).items()}} for s in st.rows("survey")]
        cols = ["participant_id", "session_id", "condition", "uid"] + sorted({k for r in rows for k in r if k.startswith("q_")})
        return _csv(cols, rows)
    if name == "event_logs":
        return _csv(COLS[name], st.rows("event"))
    if name == "prediction_logs":
        rows = st.rows("prediction")
        t = {(r["session_id"], r.get("trial_id")): r.get("target", "") for r in st.rows("trial")}
        evs = defaultdict(list)
        for e in st.rows("event"):
            evs[(e["session_id"], e.get("trial_id"))].append(e)
        for p in rows:
            key = (p["session_id"], p.get("trial_id"))
            p["n_candidates"] = len(p.get("candidates") or [])
            p["hit_rank"] = _hit_rank(p, t.get(key, ""))
            # 이 후보 목록 다음에 일어난 첫 선택이 후보 선택이면 그 후보와 순위
            nxt = min((e for e in evs[key] if e.get("seq", 0) > p.get("seq", 0)), key=lambda e: e["seq"], default=None)
            if nxt and nxt.get("selected_rank"):
                p["selected"], p["selected_rank"] = nxt.get("selected"), nxt["selected_rank"]
        return _csv(COLS[name], rows)
    raise KeyError(name)


def _hit_rank(p: dict, target: str):
    tg, done = norm(target), norm(p.get("input_before", ""))
    if not tg.startswith(done):
        return None
    rest = tg[len(done):]
    return next((i for i, c in enumerate(p.get("candidates") or [], 1) if norm(c) and rest.startswith(norm(c))), None)


def _group(rows, key):
    g = defaultdict(list)
    for r in rows:
        g[key(r)].append(r)
    return g


def summary(st: Store) -> dict:
    allres = [r for r in results(st) if r.get("mode") == "main"]
    res = [r for r in allres if r.get("exp_type", "fixed") == "fixed"]      # 조건 비교는 실험 1(고정 문장)만
    by = defaultdict(list)
    for r in res:
        by[r["condition"]].append(r)
    f = lambda rows, k: round(mean(x[k] for x in rows if x.get(k) is not None), 3) if any(x.get(k) is not None for x in rows) else None
    keys = ["selections", "completion_ms", "ocm", "kspc", "cer", "success", "corrections", "top1", "top3", "top5", "llm_latency_ms", "ksr_theory", "ksr_vs_baseline"]
    people = {s["participant_id"] for s in st.rows("session")}
    done = defaultdict(set)
    for r in allres:
        done[r["participant_id"]].add(r["condition"])
    return {
        "participants": len(people), "completed_all_conditions": sum(1 for p, c in done.items() if len(c) >= 3),   # 조건 3개 이상 마친 참가자
        "trials": len(allres), "timeouts": sum(1 for r in allres if r.get("status") == "timeout"), "aborted": sum(1 for r in allres if r.get("status") == "aborted"),
        "conditions": {c: {"n": len(rows), **{k: f(rows, k) for k in keys}} for c, rows in sorted(by.items())},
        "by_block": [{"exp_type": et, "block": bl, "condition": cd, "n": len(g), **{k: f(g, k) for k in keys + ["bigram_dice", "satisfaction"]}}
                     for (et, bl, cd), g in sorted(_group(allres, lambda r: (r.get("exp_type", "fixed"), str(r.get("block", "")), r["condition"])).items()) if et != "fixed" or bl],
        "by_participant": [{"participant_id": r["participant_id"], "condition": r["condition"], "sentence_id": r["sentence_id"], **{k: r.get(k) for k in keys}} for r in res],
        "by_length": [{"condition": c, "target_len": L, "n": len(g), **{k: f(g, k) for k in ("selections", "completion_ms", "kspc", "cer")}}
                      for c, rows in sorted(by.items()) for L in sorted({x["target_len"] for x in rows}) for g in [[x for x in rows if x["target_len"] == L]]],
    }
