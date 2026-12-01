"""/experiment — 연구용 실험 모드(기존 /speller 와 분리). 기록은 누구나 쓸 수 있지만(참가자 익명 ID),
읽기·CSV·대시보드는 EXPERIMENT_ADMIN_TOKEN 이 맞아야 한다(토큰이 없으면 관리자 기능은 꺼진다)."""
from __future__ import annotations

import hmac
import json
import os
from pathlib import Path

from urllib.parse import parse_qs

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel

from app.experiment_core import COLS, ID_RE, KINDS, export_csv, results, store, summary
from app.experiment_report import report as _report, table_csv

REPORT_CSV = ("report_table", "report_stats")

router = APIRouter(prefix="/experiment", tags=["experiment"])
STATIC = Path(__file__).resolve().parents[1] / "static"
NOCACHE = {"Cache-Control": "no-cache"}


class Rec(BaseModel):
    kind: str
    uid: str
    participant_id: str
    session_id: str
    ts: float = 0.0          # 클라이언트 Date.now()/1000 — 정렬용. 시간 측정 자체는 body 의 t_ms(performance.now)
    data: dict


class Batch(BaseModel):
    records: list[Rec]


def _admin(token: str | None) -> None:
    want = os.getenv("EXPERIMENT_ADMIN_TOKEN", "")
    if not want:
        raise HTTPException(403, "관리자 기능이 꺼져 있습니다(서버에 EXPERIMENT_ADMIN_TOKEN 설정 필요)")
    if not hmac.compare_digest((token or "").encode(), want.encode()):
        raise HTTPException(401, "관리자 토큰이 맞지 않습니다")


@router.get("")
def page():
    return FileResponse(STATIC / "experiment.html", headers=NOCACHE)


@router.get("/admin")
def admin_page():
    return FileResponse(STATIC / "experiment_admin.html", headers=NOCACHE)


@router.get("/report")
def report_page():
    return FileResponse(STATIC / "experiment_report.html", headers=NOCACHE)


@router.get("/sentences.json")
def sentences():
    return FileResponse(STATIC / "experiment_sentences.json", headers=NOCACHE)


@router.post("/api/records")
def put_records(b: Batch):
    if len(b.records) > 500:
        raise HTTPException(413, "한 번에 500건까지")
    saved = dup = 0
    for r in b.records:
        if r.kind not in KINDS or not ID_RE.match(r.participant_id) or not ID_RE.match(r.session_id) or not 0 < len(r.uid) <= 80:
            raise HTTPException(422, f"잘못된 기록: {r.kind}/{r.participant_id}")
        if len(str(r.data)) > 20000:
            raise HTTPException(413, "기록이 너무 큼")
        if store().put(r.kind, r.uid, r.participant_id, r.session_id, r.ts, r.data):
            saved += 1
        else:
            dup += 1
    return {"saved": saved, "duplicate": dup}


@router.get("/api/admin/summary")
def admin_summary(x_admin_token: str | None = Header(None)):
    _admin(x_admin_token)
    return summary(store())


@router.get("/api/admin/report")
def admin_report(x_admin_token: str | None = Header(None)):
    _admin(x_admin_token)
    return _report(results(store()))


@router.get("/api/admin/export/{name}.csv")
def admin_csv(name: str, x_admin_token: str | None = Header(None)):
    _admin(x_admin_token)
    if name in REPORT_CSV:
        return Response(table_csv(_report(results(store())), name), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{name}.csv"'})
    if name not in (*COLS, "survey_results"):
        raise HTTPException(404, "없는 파일")
    return Response(export_csv(store(), name), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{name}.csv"'})


async def _form_token(request: Request) -> str:
    return (parse_qs((await request.body()).decode("utf-8", "ignore")).get("token") or [""])[0]


@router.post("/api/admin/download/{name}")
async def admin_download(name: str, request: Request):
    """브라우저 기본 다운로드(폼 전송)용. fetch→blob→자동 클릭 방식은 Safari(맥)가 막거나 끊는다."""
    _admin(await _form_token(request))
    if name == "raw.json":
        return Response(json.dumps({k: store().rows(k) for k in KINDS}, ensure_ascii=False), media_type="application/json",
                        headers={"Content-Disposition": 'attachment; filename="raw.json"'})
    n = name.removesuffix(".csv")
    if n in REPORT_CSV:
        return Response(table_csv(_report(results(store())), n), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{n}.csv"'})
    if n not in (*COLS, "survey_results"):
        raise HTTPException(404, "없는 파일")
    return Response(export_csv(store(), n), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{n}.csv"'})


@router.get("/api/admin/raw.json")
def admin_raw(x_admin_token: str | None = Header(None)):
    """원시 기록 전체(백업·R/Python 분석용). /api/admin/import 로 다시 넣을 수 있다."""
    _admin(x_admin_token)
    return JSONResponse({k: store().rows(k) for k in KINDS})


@router.post("/api/admin/import")
def admin_import(raw: dict, x_admin_token: str | None = Header(None)):
    """raw.json 백업을 되돌린다(서버를 옮기거나 디스크가 지워졌을 때). 이미 있는 기록은 건너뛴다."""
    _admin(x_admin_token)
    n = 0
    for kind in KINDS:
        for r in raw.get(kind, []):
            body = {k: v for k, v in r.items() if k not in ("uid", "participant_id", "session_id", "server_ts")}
            n += store().put(kind, r["uid"], r["participant_id"], r["session_id"], r.get("server_ts", 0), body)
    return {"saved": n}
