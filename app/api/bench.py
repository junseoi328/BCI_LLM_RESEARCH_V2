"""/experiment/bench — PDSP 자동 실험(연구자 전용 화면). 실측 시행만 저장한다(가상 결과 없음).
쓰기는 익명 run/operator ID 로 누구나(기존 /experiment/api/records 와 같은 정책), 읽기·다운로드는 EXPERIMENT_ADMIN_TOKEN.
LLM API 키는 서버에만 있고 이 화면은 /speller 와 같은 추천 엔드포인트를 호출할 뿐이다."""
from __future__ import annotations

import json
from pathlib import Path

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel

from app import bench_export
from app.api.experiment import _admin
from app.experiment_core import ID_RE, store

router = APIRouter(prefix="/experiment/bench", tags=["experiment-bench"])
STATIC = Path(__file__).resolve().parents[1] / "static"
NOCACHE = {"Cache-Control": "no-cache"}
FILES = {"benchmark_logger.js", "bench_agent.js", "bench_sentences.json", "study_a_agent.js", "study_a_sentences.json", "study_b_items.json"}


class TrialIn(BaseModel):
    trial: dict
    events: list[dict] = []
    api: list[dict] = []
    sentence: dict | None = None


def _all(run: str = "") -> dict:
    """run 을 주면 그 실행(run_id = run 또는 run-p 파일럿)만. 실험 1·2·3 은 같은 run_id 로 돌린다(실험 3 선정·재개가 그 실행을 본다)."""
    trials, events, api, sents = [], [], [], {}
    for r in store().rows("bench"):
        if run and r["session_id"] not in (run, run + "-p"):
            continue
        trials.append(r["trial"]); events += r.get("events", []); api += r.get("api", [])
        if r.get("sentence"):
            sents[(r["sentence"].get("sentence_id"), r["sentence"].get("group"))] = r["sentence"]
    return {"trials": trials, "events": events, "api": api, "sentences": list(sents.values())}


@router.get("")
def page():
    return FileResponse(STATIC / "benchmark.html", headers=NOCACHE)


@router.get("/study-a")
def study_a():
    return FileResponse(STATIC / "study_a.html", headers=NOCACHE)


@router.get("/study-b")
def study_b():
    return FileResponse(STATIC / "study_b.html", headers=NOCACHE)


@router.get("/file/{name}")
def file(name: str):
    if name not in FILES:
        raise HTTPException(404, "없는 파일")
    return FileResponse(STATIC / name, headers=NOCACHE)


@router.post("/trial")
def put_trial(b: TrialIn, x_admin_token: str | None = Header(None)):
    """시행 하나를 끝날 때마다 영구 저장(중간 저장·재개). 같은 trial_id 는 한 번만(재전송 중복 제거). 연구자 인증 필요."""
    _admin(x_admin_token)
    t = b.trial
    tid, oid, rid = str(t.get("trial_id", "")), str(t.get("operator_id", "")), str(t.get("run_id", ""))
    if not (0 < len(tid) <= 80 and ID_RE.match(oid) and ID_RE.match(rid)):
        raise HTTPException(422, "trial_id/operator_id/run_id 가 올바르지 않습니다")
    if len(json.dumps(b.model_dump(), ensure_ascii=False)) > 600_000:
        raise HTTPException(413, "시행 기록이 너무 큽니다")
    new = store().put("bench", tid, oid, rid, float(t.get("t_end_abs", 0)) / 1000, b.model_dump())
    return {"saved": int(new), "duplicate": int(not new)}


@router.get("/auth")
def auth(x_admin_token: str | None = Header(None)):
    _admin(x_admin_token)
    return {"ok": True}


@router.get("/data")
def data(run: str = "", x_admin_token: str | None = Header(None)):
    _admin(x_admin_token)
    return JSONResponse(_all(run))


@router.get("/ids")
def ids(run: str, x_admin_token: str | None = Header(None)):
    """재개용: 이 실행에서 서버에 이미 저장된 trial_id (가벼움 — 이벤트를 싣지 않는다)."""
    _admin(x_admin_token)
    return [r["uid"] for r in store().rows("bench") if r["session_id"] in (run, run + "-p")]


def _make(name: str, d: dict) -> Response:
    try:
        if name == "benchmark_results.xlsx":
            return Response(bench_export.xlsx(d), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            headers={"Content-Disposition": f'attachment; filename="{name}"'})
        if name == "figures.zip":
            return Response(bench_export.figures_zip(d.get("trials", [])), media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{name}"'})
        if name == "figures.json":
            return JSONResponse(bench_export.figures(d.get("trials", [])))
        if name == "results.json":
            return Response(json.dumps(d, ensure_ascii=False), media_type="application/json", headers={"Content-Disposition": f'attachment; filename="{name}"'})
    except ValueError as e:
        raise HTTPException(409, str(e))
    raise HTTPException(404, "없는 파일")


@router.post("/download/{name}")
async def download(name: str, request: Request):
    """서버에 저장된 전체 시행(관리자). 브라우저 기본 다운로드(폼 전송)용."""
    from urllib.parse import parse_qs
    q = parse_qs((await request.body()).decode("utf-8", "ignore"))
    _admin((q.get("token") or [""])[0])
    return _make(name, _all((q.get("run") or [""])[0]))


@router.post("/build/{name}")
async def build(name: str, request: Request):
    """이 브라우저가 가진 시행으로 파일 만들기(저장 없음, 서버 자료를 읽지 않는 순수 변환). 폼 필드 data=JSON.
    v3.29.4: 토큰 없이도 된다 — 웹에서 버튼만으로 실험하고 자기 결과를 Excel·Figure로 받는다. 서버 저장분 읽기는 여전히 관리자만."""
    from urllib.parse import parse_qs
    raw = await request.body()
    if len(raw) > 40_000_000:
        raise HTTPException(413, "너무 큼")
    q = parse_qs(raw.decode("utf-8", "ignore"))
    try:
        d = json.loads((q.get("data") or [""])[0])
    except ValueError:
        raise HTTPException(422, "data 가 JSON 이 아닙니다")
    return _make(name, d)


@router.post("/table/{name}")
async def table(name: str, request: Request):
    """사람 실험(스펠러 '실험 세팅' 루프)의 문장별·루프별 기록을 Excel 로 — 브라우저가 가진 행의 순수 변환(저장 없음, 토큰 불필요).
    폼 필드 data = {"sheets":[{"name":"문장별","rows":[{…}]}, …]}."""
    from urllib.parse import parse_qs
    import re
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,60}\.xlsx", name):
        raise HTTPException(404, "없는 파일")
    raw = await request.body()
    if len(raw) > 20_000_000:
        raise HTTPException(413, "너무 큼")
    try:
        d = json.loads((parse_qs(raw.decode("utf-8", "ignore")).get("data") or [""])[0])
        sheets = [(str(x["name"])[:31] or f"Sheet{i}", [r for r in x["rows"] if isinstance(r, dict)][:50000]) for i, x in enumerate(d["sheets"][:6], 1)]
    except (ValueError, KeyError, TypeError):
        raise HTTPException(422, "data 형식이 올바르지 않습니다")
    return Response(bench_export.table_xlsx(sheets), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})

