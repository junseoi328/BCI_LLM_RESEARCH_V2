import os

import pytest
from fastapi.testclient import TestClient

from app import experiment_core as ex

os.environ["EXPERIMENT_ADMIN_TOKEN"] = "secret"


def test_norm_and_levenshtein():
    assert ex.norm(" 물 좀, 주세요! ") == "물좀주세요"
    assert ex.norm("Ａ１ 가") == "a1가"            # NFKC: 전각 → 반각
    assert ex.lev("물좀주세요", "물좀주세요") == 0
    assert ex.lev("물좀", "물주") == 1 and ex.lev("", "가나") == 2 and ex.lev("가나다", "") == 3


def test_jamo_count():
    assert ex.jamo_count("가") == 2 and ex.jamo_count("물") == 3
    assert ex.jamo_count("물 좀") == 3 + 1 + 3          # 물(3) 공백(1) 좀(ㅈㅗㅁ=3)


def _trial(**kw):
    t = dict(target="물 좀 주세요", output="물 좀 주세요", status="completed", t_start_ms=0, t_end_ms=12000)
    t.update(kw)
    return t


def test_trial_metrics_exact():
    ev = [{"event_type": "select", "t_ms": 2000 + 1000 * i} for i in range(6)] + [{"event_type": "select", "t_ms": 9000, "correction": True, "misdecode": True}]
    preds = [
        {"input_before": "", "candidates": ["물", "밥"], "latency_ms": 400},
        {"input_before": "물", "candidates": ["밥", "좀", "물"], "latency_ms": None},
        {"input_before": "물좀", "candidates": ["주세요"]},
        {"input_before": "물좀", "candidates": []},                      # 후보 없음 → 집계 제외
        {"input_before": "엉뚱", "candidates": ["주세요"]},               # 경로 이탈 → 미적중
    ]
    m = ex.trial_metrics(_trial(), ev, preds)
    assert m["selections"] == 7 and m["corrections"] == 1 and m["misdecodes"] == 1
    assert m["output_len"] == 5 and m["target_len"] == 5
    assert m["completion_ms"] == 10000                                    # 첫 선택(2000) → 확정(12000)
    assert m["ocm"] == 30.0 and m["kspc"] == round(7 / 5, 3)              # 5자 / (10s/60)
    assert m["cer"] == 0 and m["exact"] == 1 and m["success"] == 1
    assert (m["n_predictions"], m["top1"], m["top3"], m["top5"]) == (4, 0.5, 0.75, 0.75)
    assert m["llm_latency_ms"] == 400
    assert m["ksr_theory"] == round(1 - 7 / ex.jamo_count("물 좀 주세요"), 4)


def test_failure_trials_are_kept_with_metrics():
    m = ex.trial_metrics(_trial(output="물 좀 주세", status="timeout"), [], [])
    assert m["success"] == 0 and m["exact"] == 0 and m["cer"] == 0.2 and m["kspc"] == 0.0 and m["ksr_theory"] is None   # 실패 시행은 KSR 없음


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(ex, "_store", ex.Store(path=str(tmp_path / "t.db")))
    from app.main import app
    return TestClient(app)


def rec(kind, uid, data, p="P01", s="S1"):
    return {"kind": kind, "uid": uid, "participant_id": p, "session_id": s, "ts": 1.0, "data": data}


def test_api_dedupe_auth_export_roundtrip(client):
    base = {"condition": "A", "trial_id": "T1", "sentence_id": "s1"}
    recs = [rec("session", "se", {"order": "ABC"}),
            rec("trial", "t1", {**base, "mode": "main", "target": "물 줘", "output": "물 줘", "status": "completed", "t_start_ms": 0, "t_end_ms": 4000, "set_id": "set1"}),
            *[rec("event", f"e{i}", {**base, "seq": i, "event_type": "select", "t_ms": 1000 + 500 * i, "intended": "ㅁ", "decoded": "ㅁ"}) for i in range(3)],
            rec("prediction", "p1", {**base, "seq": 1, "input_before": "", "candidates": ["물", "밥"], "latency_ms": 120}),
            rec("survey", "sv", {"condition": "A", "answers": {"effort": 3}})]
    assert client.post("/experiment/api/records", json={"records": recs}).json() == {"saved": 7, "duplicate": 0}
    assert client.post("/experiment/api/records", json={"records": recs}).json() == {"saved": 0, "duplicate": 7}   # 재전송은 중복 저장 안 함
    assert client.get("/experiment/api/admin/summary").status_code == 401                                       # 토큰 없이는 못 읽음
    h = {"X-Admin-Token": "secret"}
    assert client.get("/experiment/api/admin/summary", headers={"X-Admin-Token": "wrong"}).status_code == 401
    s = client.get("/experiment/api/admin/summary", headers=h).json()
    assert s["participants"] == 1 and s["conditions"]["A"]["selections"] == 3
    res = client.get("/experiment/api/admin/export/experiment_results.csv", headers=h).text
    assert "participant_id" in res.splitlines()[0] and "P01" in res and ",3," in res
    for n in ("event_logs", "prediction_logs", "survey_results"):
        assert client.get(f"/experiment/api/admin/export/{n}.csv", headers=h).status_code == 200
    assert "hit_rank" in client.get("/experiment/api/admin/export/prediction_logs.csv", headers=h).text.splitlines()[0]
    raw = client.get("/experiment/api/admin/raw.json", headers=h).json()
    assert len(raw["event"]) == 3
    # 백업 복원: 새 저장소에 되돌려도 같다
    ex._store = ex.Store(path=":memory:")
    assert client.post("/experiment/api/admin/import", json=raw, headers=h).json()["saved"] == 7


def test_rejects_bad_ids(client):
    assert client.post("/experiment/api/records", json={"records": [rec("event", "e", {}, p="홍길동")]}).status_code == 422


def test_prediction_selected_rank_joined_from_next_select(client):
    base = {"condition": "C", "trial_id": "T1", "sentence_id": "s1"}
    recs = [rec("trial", "t", {**base, "mode": "main", "target": "물 줘", "output": "물 줘", "status": "completed", "t_start_ms": 0, "t_end_ms": 1000}),
            rec("prediction", "p", {**base, "seq": 1, "input_before": "", "candidates": ["밥", "물 줘"], "latency_ms": None}),
            rec("event", "e", {**base, "seq": 2, "event_type": "select", "t_ms": 500, "selected": "물 줘", "selected_rank": 2})]
    client.post("/experiment/api/records", json={"records": recs})
    import csv, io
    t = client.get("/experiment/api/admin/export/prediction_logs.csv", headers={"X-Admin-Token": "secret"}).text.lstrip("\ufeff")
    row = next(csv.DictReader(io.StringIO(t)))
    assert row["selected"] == "물 줘" and row["selected_rank"] == "2" and row["hit_rank"] == "2"


def test_form_post_download_for_safari(client):
    client.post("/experiment/api/records", json={"records": [rec("session", "s", {"order": "ABC"})]})
    url = "/experiment/api/admin/download/event_logs.csv"
    hdr = {"Content-Type": "application/x-www-form-urlencoded"}
    assert client.post(url, content="token=wrong", headers=hdr).status_code == 401
    r = client.post(url, content="token=secret", headers=hdr)
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"] and r.content.startswith(b"\xef\xbb\xbf")
    assert client.post("/experiment/api/admin/download/raw.json", content="token=secret", headers=hdr).json()["session"]
    assert client.post("/experiment/api/admin/download/evil.csv", content="token=secret", headers=hdr).status_code == 404


def test_free_intent_and_ssvep_block_summary(tmp_path):
    st = ex.Store(path=str(tmp_path / "t.db"))
    def put(kind, uid, d, p="P1"):
        st.put(kind, uid, p, "s", 1.0, d)
    put("session", "session-s", {"exp_type": "free"})
    base = dict(condition="C", mode="main", status="completed", t_start_ms=0, t_end_ms=5000, sentence_id="f01")
    put("trial", "trial-s-a", {**base, "trial_id": "a", "exp_type": "free", "block": "", "target": "", "intent": "물 주세요", "output": "물 주세요", "satisfaction": 6, "fidelity": "same"})
    put("trial", "trial-s-b", {**base, "trial_id": "b", "exp_type": "ssvep", "block": "1000ms/80%", "target": "물 주세요", "output": "물 주세요", "sim_selection_ms": 1000, "sim_accuracy": 0.8})
    s = ex.summary(st)
    bb = {(r["exp_type"], r["block"]): r for r in s["by_block"]}
    assert bb[("free", "")]["cer"] == 0 and bb[("free", "")]["bigram_dice"] == 1 and bb[("free", "")]["satisfaction"] == 6   # 의도가 기준
    assert ("ssvep", "1000ms/80%") in bb and all(r["exp_type"] != "fixed" for r in s["by_block"])


def test_length_sets_syllable_ranges():
    import json, re
    d = json.load(open("app/static/experiment_sentences.json"))
    rng = {"short": (3, 5), "medium": (6, 10), "long": (11, 99)}
    for k, (lo, hi) in rng.items():
        assert len(d["length_sets"][k]) == 10
        assert all(lo <= len(re.sub(r"\s", "", x["text"])) <= hi for x in d["length_sets"][k]), k


def test_length_sets_quality():
    import json, re, statistics
    d = json.load(open("app/static/experiment_sentences.json"))["length_sets"]
    allt = [x["text"] for v in d.values() for x in v]
    assert len(set(allt)) == 30 and not any(re.search(r"[A-Za-z0-9]", t) for t in allt)      # 중복·영문/숫자 없음(두벌식 한글 입력으로 칠 수 있어야 함)
    for k, v in d.items():
        r = [ex.jamo_count(x["text"]) / len(re.sub(r"\s", "", x["text"])) for x in v]
        assert 2.0 <= min(r) and max(r) <= 3.0, k                                            # 음절당 자모 수가 비슷해야 길이만 달라진다
        assert len({x["situation"] for x in v}) >= 5, k                                     # 상황이 한쪽으로 치우치지 않게
    m = {k: statistics.mean(ex.jamo_count(x["text"]) for x in v) for k, v in d.items()}
    assert m["short"] < m["medium"] < m["long"]


def test_report_cells_stats_and_csv(tmp_path):
    from app import experiment_report as rp
    from tests.exp_seed import seed
    st = ex.Store(path=str(tmp_path / "r.db"))
    seed(st, n_part=6)
    rep = rp.report(ex.results(st))
    assert rep["meta"]["participants"] == 6 and rep["meta"]["trials"] == 6 * 4 * 30 and rep["meta"]["valid"] == rep["meta"]["trials"]
    cell = {(c["condition"], c["length"]): c for c in rep["cells"]}
    assert cell[("D", "all")]["n_valid"] == 180 and cell[("D", "long")]["inputs"] > cell[("D", "short")]["inputs"]
    assert cell[("C", "all")]["inputs"] < cell[("B", "all")]["inputs"] < cell[("A", "all")]["inputs"] < cell[("D", "all")]["inputs"]
    assert cell[("D", "all")]["inputs_vs_control"] is None and 40 < cell[("C", "all")]["inputs_vs_control"] < 80
    s = [x for x in rep["stats"] if x["metric"] == "inputs" and x["length"] == "all" and (x["a"], x["b"]) == ("A", "D")][0]
    assert s["n"] == 6 and s["mean_diff"] < 0 and s["p"] < 0.001 and s["p_holm"] >= s["p"]
    csv_ = rp.table_csv(rep, "report_table")
    assert csv_.startswith("﻿조건,") and "대조군(쌩 입력)" in csv_ and "Long (11음절~)" in csv_


def test_report_excludes_wrong_and_practice(tmp_path):
    from app import experiment_report as rp
    from tests.exp_seed import seed
    st = ex.Store(path=str(tmp_path / "w.db"))
    seed(st, n_part=2)
    st.put("trial", "trial-P01-s-X", "P01", "P01-s", 1.0, {"condition": "A", "trial_id": "X", "sentence_id": "x", "exp_type": "fixed", "block": "short", "mode": "practice", "status": "completed", "target": "가", "output": "가", "t_start_ms": 0, "t_end_ms": 1})
    st.put("trial", "trial-P01-s-Y", "P01", "P01-s", 1.0, {"condition": "A", "trial_id": "Y", "sentence_id": "y", "exp_type": "fixed", "block": "short", "mode": "main", "status": "completed", "target": "가나", "output": "가다", "t_start_ms": 0, "t_end_ms": 1})
    rep = rp.report(ex.results(st))
    assert rep["meta"]["trials"] == 2 * 4 * 30 + 1 and rep["meta"]["wrong"] == 1 and rep["meta"]["valid"] == 2 * 4 * 30
