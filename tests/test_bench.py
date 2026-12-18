"""PDSP 자동 실험 서버 쪽: 저장(인증·중복 제거)·요약 규칙·XLSX·Figure. 아래 시행 값은 계산 검증용 손계산 입력일 뿐이며 임시 DB 에만 들어가고 실제 결과로 쓰이지 않는다."""
import io
import json
import os
import xml.etree.ElementTree as ET
import zipfile

import pytest
from fastapi.testclient import TestClient

from app import bench_export as be
from app import experiment_core as ex

os.environ["EXPERIMENT_ADMIN_TOKEN"] = "secret"
H = {"X-Admin-Token": "secret"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(ex, "_store", ex.Store(path=str(tmp_path / "t.db")))
    from app.main import app
    return TestClient(app)


def T(i, sp="Initial", sid="S01", g="Short", ok=True, status="submitted", sel=10, el=5.0, bci=30.0, exp="1,2", ctx="", out="x"):
    return dict(operator_id="auto01", run_id="R1", trial_id=i, experiment=exp, repeat=1, sentence_id=sid, target="물 주세요", length_group=g, syllables=4, speller=sp,
                context_condition=ctx, status=status, success=ok, selection_count=sel, elapsed_sec=el, ai_wait_sec=1.0, selection_sec=3, estimated_bci_sec=bci, output=out, t_end_abs=1000.0)


def test_summary_rules_failures_kept_and_experiment_split():
    rows = [T("a", sel=10, bci=31), T("b", sel=20, bci=61, sid="S01"), T("c", ok=False, status="no_candidate", sel=99, bci=300),
            T("d", sp="Direct", exp="1", sel=14, bci=42), T("e", sp="Hybrid", exp="2", sid="S02", sel=8, bci=25),
            T("f", sp="Hybrid", exp="3", ctx="Both", sid="S03", sel=7, bci=22), T("g", ok=False, status="api_error", sel=1, bci=3)]
    s = {(r["experiment"], r["condition"]): r for r in be.summarize(rows)}
    r = s[("1", "Initial")]                                   # Initial 은 실험 1·2 양쪽에 재사용
    assert s[("2", "Initial")]["n"] == r["n"] == 4 and r["valid_n"] == 3 and r["success_n"] == 2          # api_error 는 성공률 분모에서 제외, no_candidate 실패는 포함
    assert abs(r["success_rate"] - 2 / 3) < 1e-9 and r["no_candidate"] == 1 and r["api_errors"] == 1
    assert r["selection_count_mean"] == 15 and r["estimated_bci_sec_mean"] == 46     # 실패(99)는 비용 평균에서 제외, 같은 문장 반복은 먼저 평균
    assert ("3", "Both") in s and ("2", "Hybrid") in s and ("1", "Direct") in s and ("3", "Hybrid") not in s     # 실험 3 의 조건 = 문맥 조건


def test_summary_excludes_pilot_when_main_exists():
    rows = [T("a"), {**T("p", sel=99, bci=999), "pilot": True}]
    assert be.summarize(rows)[0]["selection_count_mean"] == 10 and be.summarize([rows[1]])[0]["selection_count_mean"] == 99


def test_summary_rejects_empty_and_duplicates():
    with pytest.raises(ValueError):
        be.summarize([])
    with pytest.raises(ValueError):
        be.summarize([T("a"), T("a")])


def test_xlsx_and_figures_wellformed():
    rows = [T("a"), T("b", sp="AutoToggle", sel=30, bci=95), T("c", sp="Direct", exp="1", sel=14, bci=42, g="Medium")]
    z = zipfile.ZipFile(io.BytesIO(be.xlsx({"trials": rows, "events": [{"trial_id": "a", "seq": 1, "detail": {"x": 1}}], "api": [], "sentences": []})))
    for n in z.namelist():
        if n.endswith(".xml") or n.endswith(".rels"):
            ET.fromstring(z.read(n))                         # 모든 부품이 올바른 XML
    try:
        import openpyxl
    except ImportError:
        return
    wb = openpyxl.load_workbook(io.BytesIO(be.xlsx({"trials": rows})))
    assert wb.sheetnames == ["Trials", "Events", "API", "Sentences", "Summary", "BySentence"] and wb["Trials"].max_row == 4 and wb["Summary"]["A1"].value == "experiment"
    bs = be.by_sentence(rows)                               # 문장 × 조건 한 표(성공 시행 평균)
    assert any(r.get("AutoToggle 선택 수") == 30 for r in bs) and any(r.get("Direct 선택 수") == 14 for r in bs)
    assert all(r.get("typing_sec_mean") is None for r in be.summarize(rows))   # 이전 시행(typing_sec 없음)도 요약된다
    figs = be.figures(rows)
    assert {"Exp1_selection_count_mean.svg", "Exp2_success_rate.svg", "Exp1_estimated_bci_sec_mean.svg"} <= set(figs)
    for s in figs.values():
        ET.fromstring(s)


def test_trial_upload_auth_dedupe_and_downloads(client):
    body = {"trial": T("R1.Initial.S01.r1"), "events": [{"trial_id": "R1.Initial.S01.r1", "seq": 1, "action": "cho:ㅁ", "selection": True}], "api": [], "sentence": {"sentence_id": "S01", "group": "base"}}
    assert client.post("/experiment/bench/trial", json=body).status_code == 401                          # 토큰 없이는 못 씀
    assert client.post("/experiment/bench/trial", json=body, headers=H).json() == {"saved": 1, "duplicate": 0}
    assert client.post("/experiment/bench/trial", json=body, headers=H).json() == {"saved": 0, "duplicate": 1}   # 재개 중복 제거
    bad = {**body, "trial": {**body["trial"], "operator_id": "홍길동"}}
    assert client.post("/experiment/bench/trial", json=bad, headers=H).status_code == 422
    assert client.get("/experiment/bench/data").status_code == 401
    d = client.get("/experiment/bench/data", headers=H).json()
    assert len(d["trials"]) == 1 and len(d["events"]) == 1
    assert client.post("/experiment/bench/download/benchmark_results.xlsx", content="token=wrong", headers={"Content-Type": "application/x-www-form-urlencoded"}).status_code == 401
    r = client.post("/experiment/bench/download/benchmark_results.xlsx", content="token=secret", headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert r.status_code == 200 and r.content[:2] == b"PK"
    assert client.post("/experiment/bench/build/figures.json", content="token=secret&data=" + json.dumps({"trials": []}), headers={"Content-Type": "application/x-www-form-urlencoded"}).status_code == 409   # 실측 없으면 거부
    ok = client.post("/experiment/bench/build/benchmark_results.xlsx", content="data=" + json.dumps({"trials": [T("a")]}), headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert ok.status_code == 200 and ok.content[:2] == b"PK"            # v3.29.4: 이 브라우저 결과 변환은 토큰 없이
    assert client.post("/experiment/bench/download/benchmark_results.xlsx", content="token=", headers={"Content-Type": "application/x-www-form-urlencoded"}).status_code == 401   # 서버 저장분은 여전히 관리자만
    for f in ("benchmark_logger.js", "bench_agent.js", "bench_sentences.json"):
        assert client.get(f"/experiment/bench/file/{f}").status_code == 200
    assert client.get("/experiment/bench/file/../main.py").status_code in (404, 422)
    assert "자동 실험" in client.get("/experiment/bench").text


def test_ids_and_run_filter_for_remote_resume(client):
    for run, tid in (("R1", "R1.Direct.S01.r1"), ("R1-p", "R1-p.Direct.S01.r1"), ("R2", "R2.Direct.S01.r1")):
        t = {**T(tid, sp="Direct", exp="1"), "run_id": run}
        assert client.post("/experiment/bench/trial", json={"trial": t}, headers=H).status_code == 200
    assert sorted(client.get("/experiment/bench/ids?run=R1", headers=H).json()) == ["R1-p.Direct.S01.r1", "R1.Direct.S01.r1"]   # 본 실행 + 파일럿
    assert client.get("/experiment/bench/ids?run=R1").status_code == 401
    assert len(client.get("/experiment/bench/data?run=R2", headers=H).json()["trials"]) == 1
    assert len(client.get("/experiment/bench/data", headers=H).json()["trials"]) == 3
    r = client.post("/experiment/bench/download/results.json", content="token=secret&run=R2", headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert [t["trial_id"] for t in r.json()["trials"]] == ["R2.Direct.S01.r1"]


def test_table_xlsx_for_human_experiment(client):
    """v3.29.5 사람 실험 문장별 Excel: 토큰 없이 브라우저 행을 xlsx 로(한글 시트 이름 포함)."""
    rows = [{"실험": "A", "문장번호": 7, "완성_문장": "물 줘", "글자수": 6, "총_입력_키_수": 10, "efficiency": 0.6}]
    r = client.post("/experiment/bench/table/experiment_results.xlsx", content="data=" + json.dumps({"sheets": [{"name": "문장별", "rows": rows}, {"name": "회차 기록", "rows": []}]}),
                    headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert r.status_code == 200 and r.content[:2] == b"PK"
    assert client.post("/experiment/bench/table/x.xlsx", content="data=oops", headers={"Content-Type": "application/x-www-form-urlencoded"}).status_code == 422
    try:
        import openpyxl
    except ImportError:
        return
    wb = openpyxl.load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["문장별", "회차 기록"] and wb["문장별"]["A1"].value == "실험" and wb["문장별"]["F2"].value == 0.6
