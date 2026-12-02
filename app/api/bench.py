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
from app.api.experiment import _admin, _form_token
from app.experiment_core import ID_RE, store

router = APIRouter(prefix="/experiment/bench", tags=["experiment-bench"])
STATIC = Path(__file__).resolve().parents[1] / "static"
NOCACHE = {"Cache-Control": "no-cache"}
FILES = {"benchmark_logger.js", "bench_agent.js", "bench_sentences.json"}


class TrialIn(BaseModel):
    trial: dict
    events: list[dict] = []
    api: list[dict] = []
    sentence: dict | None = None


def _all() -> dict:
    trials, events, api, sents = [], [], [], {}
    for r in store().rows("bench"):
        trials.append(r["trial"]); events += r.get("events", []); api += r.get("api", [])
        if r.get("sentence"):
            sents[(r["sentence"].get("sentence_id"), r["sentence"].get("group"))] = r["sentence"]
    return {"trials": trials, "events": events, "api": api, "sentences": list(sents.values())}


@router.get("")
def page():
    return FileResponse(STATIC / "benchmark.html", headers=NOCACHE)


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
def data(x_admin_token: str | None = Header(None)):
    _admin(x_admin_token)
    return JSONResponse(_all())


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
    _admin(await _form_token(request))
    return _make(name, _all())


@router.post("/build/{name}")
async def build(name: str, request: Request):
    """이 브라우저가 가진 시행으로 파일 만들기(저장 없음, 순수 변환). 폼 필드 token, data=JSON. 다운로드는 관리자만."""
    from urllib.parse import parse_qs
    raw = await request.body()
    if len(raw) > 40_000_000:
        raise HTTPException(413, "너무 큼")
    q = parse_qs(raw.decode("utf-8", "ignore"))
    _admin((q.get("token") or [""])[0])
    try:
        d = json.loads((q.get("data") or [""])[0])
    except ValueError:
        raise HTTPException(422, "data 가 JSON 이 아닙니다")
    return _make(name, d)
