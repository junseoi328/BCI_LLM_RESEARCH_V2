"""Research exports: recalculate descriptive metrics from recorded trials, never from a supplied summary."""

from collections import defaultdict
from hashlib import sha256
from io import BytesIO
import json
import math
from pathlib import Path
from statistics import mean
from typing import Literal
import unicodedata

from fastapi import APIRouter
from fastapi.responses import Response
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.config import settings

router = APIRouter(tags=["experiments"])
STATIC = Path(__file__).resolve().parents[1] / "static"


class Item(BaseModel):
    id: str = Field(min_length=1, max_length=60)
    group: Literal["short", "medium", "long"]
    target: str = Field(min_length=1, max_length=80)
    declared_syllables: int | None = Field(default=None, ge=0, le=80)


class Dataset(BaseModel):
    id: str = Field(max_length=100)
    name: str = Field(default="", max_length=300)
    source: str = Field(default="", max_length=1000)
    items: list[Item] = Field(min_length=1, max_length=300)


class Event(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    t_ms: float = Field(ge=0, le=86400000)
    kind: str = Field(max_length=60)
    control: str = Field(default="", max_length=100)
    value: str = Field(default="", max_length=300)


class Row(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    id: str = Field(max_length=100)
    run_id: str = Field(max_length=100)
    mode: Literal["candidate", "participant"]
    condition: Literal["fast", "balanced", "local", "direct"]
    item_id: str = Field(max_length=60)
    group: Literal["short", "medium", "long"]
    target: str = Field(min_length=1, max_length=80)
    participant_id: str = Field(default="", max_length=60)
    outcome: Literal[
        "completed", "error", "cancelled", "aborted", "timeout", "interrupted"
    ]
    duration_ms: float = Field(ge=0, le=86400000)
    candidates: list[str] = Field(default_factory=list, max_length=20)
    output: str = Field(default="", max_length=1000)
    actions: int | None = Field(default=None, ge=0, le=100000)
    corrections: int | None = Field(default=None, ge=0, le=100000)
    fallback: str = Field(default="none", max_length=100)
    mock: bool = False
    generator_model: str = Field(default="", max_length=200)
    ranker_model: str = Field(default="", max_length=200)
    pipeline_version: str = Field(default="", max_length=200)
    generator_prompt_version: str = Field(default="", max_length=200)
    ranker_prompt_version: str = Field(default="", max_length=200)
    warnings: list[str] = Field(default_factory=list, max_length=100)
    events: list[Event] = Field(default_factory=list, max_length=3000)
    repeat: int = Field(default=1, ge=1, le=10)
    order: int = Field(default=1, ge=1, le=10000)
    error: str = Field(default="", max_length=500)
    request_id: str = Field(default="", max_length=100)
    requests: int = Field(default=0, ge=0, le=10000)
    request_errors: int = Field(default=0, ge=0, le=10000)
    cache_hits: int = Field(default=0, ge=0, le=10000)

    @field_validator("target")
    @classmethod
    def nonempty_target(cls, value):
        if not value.strip():
            raise ValueError("target must contain text")
        return value

    @field_validator("candidates", "warnings")
    @classmethod
    def bounded_strings(cls, values):
        if any(len(v) > 1000 for v in values):
            raise ValueError("candidate or warning too long")
        return values


class ExportRequest(BaseModel):
    dataset: Dataset
    runs: list[dict] = Field(default_factory=list, max_length=100)
    rows: list[Row] = Field(default_factory=list, max_length=3000)

    @model_validator(mode="after")
    def unique_rows(self):
        if len({r.id for r in self.rows}) != len(self.rows):
            raise ValueError("duplicate trial ids")
        if len(json.dumps(self.runs, ensure_ascii=False)) > 2_000_000:
            raise ValueError("run metadata too large")
        if sum(len(r.events) for r in self.rows) > 60000:
            raise ValueError("export at most 60000 events per workbook")
        return self


def norm(s):
    return unicodedata.normalize("NFC", s or "").strip()


def distance(a, b):
    a, b = norm(a), norm(b)
    row = list(range(len(b) + 1))
    for i, x in enumerate(a):
        nxt = [i + 1]
        for j, y in enumerate(b):
            nxt.append(min(nxt[j] + 1, row[j + 1] + 1, row[j] + (x != y)))
        row = nxt
    return row[-1]


def percentile(values, q):
    values = sorted(v for v in values if v is not None)
    return values[max(0, math.ceil(q * len(values)) - 1)] if values else None


def summarize(rows):
    groups = defaultdict(list)
    for r in rows:
        groups[(r.mode, r.condition, r.group)].append(r)
    result = []
    for (mode, condition, group), rs in groups.items():
        candidate = mode == "candidate"
        done = [r for r in rs if r.outcome == "completed"]
        exact = [r for r in done if norm(r.output) == norm(r.target)]
        ranks = [
            (
                next(
                    (
                        i + 1
                        for i, t in enumerate(r.candidates)
                        if norm(t) == norm(r.target)
                    ),
                    0,
                )
                if r.outcome == "completed"
                else 0
            )
            for r in rs
        ]
        result.append(
            [
                mode,
                condition,
                group,
                len(rs),
                len({r.participant_id for r in rs if r.participant_id}),
                sum(
                    (
                        r.request_errors
                        if r.mode == "participant"
                        else int(r.outcome == "error")
                    )
                    for r in rs
                ),
                sum(r.outcome in ["aborted", "cancelled", "interrupted"] for r in rs),
                sum(r.outcome == "timeout" for r in rs),
                sum(r.fallback != "none" for r in rs),
                any(r.mock for r in rs),
                sum(x == 1 for x in ranks) / len(rs) if candidate else None,
                sum(0 < x <= 3 for x in ranks) / len(rs) if candidate else None,
                mean(1 / x if x else 0 for x in ranks) if candidate else None,
                len(exact) / len(rs) if not candidate else None,
                percentile([r.duration_ms for r in done], 0.5) if candidate else None,
                percentile([r.duration_ms for r in done], 0.95) if candidate else None,
                (
                    percentile([r.duration_ms for r in exact], 0.5)
                    if not candidate
                    else None
                ),
                percentile([r.actions for r in exact], 0.5) if not candidate else None,
                (
                    mean(
                        distance(r.target, r.output) / len(norm(r.target)) for r in done
                    )
                    if not candidate and done
                    else None
                ),
            ]
        )
    return result


@router.get("/speller/experiment/config")
def experiment_config():
    from app.api.predict import pipeline

    paths = [
        "bci_speller.html",
        "research_speller.html",
        "experiment/core.js",
        "experiment/app.js",
        "experiment/managed.js",
        "experiment/sentences.json",
    ]
    return {
        "release": "experiment-center-1",
        "mock": settings.mock_mode,
        "generator_model": "mock" if settings.mock_mode else settings.generator_model,
        "ranker_model": "mock" if settings.mock_mode else settings.ranker_model,
        "pipeline_version": settings.pipeline_version,
        "model_client": type(pipeline.model_client).__name__,
        "asset_hashes": {
            p: sha256((STATIC / p).read_bytes()).hexdigest()
            for p in paths
            if (STATIC / p).exists()
        },
    }


@router.post("/speller/experiment/export")
def export_experiment(req: ExportRequest):
    wb = Workbook()
    wb.remove(wb.active)

    def sheet(name, headers, rows):
        ws = wb.create_sheet(name)
        ws.append(headers)
        for row in rows:
            ws.append(row)
            # Strings are literal cells even if participant text begins with =,+,-,@.
            for c in ws[ws.max_row]:
                if isinstance(c.value, str):
                    c.data_type = "s"
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = ws.dimensions
        for c in ws[1]:
            c.font = Font(bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor="23574B")
        for col in range(1, len(headers) + 1):
            width = min(48, max(14, len(str(headers[col - 1])) * 2 + 3))
            ws.column_dimensions[get_column_letter(col)].width = width
        for row in ws.iter_rows():
            for c in row:
                c.alignment = Alignment(vertical="top", wrap_text=True)
        return ws

    summary_headers = [
        "종류",
        "조건",
        "길이집단",
        "시행 수",
        "참가자 수",
        "서비스 오류",
        "중단·취소",
        "시간초과",
        "대체응답",
        "모의모델 포함",
        "Hit@1",
        "Hit@3",
        "MRR",
        "정확 완료율",
        "응답 P50 ms",
        "응답 P95 ms",
        "정확 성공 시간 중앙값 ms",
        "정확 성공 선택수 중앙값",
        "완료 시행 평균 CER",
    ]
    raw = []
    for r in req.rows:
        rank = (
            next(
                (
                    i + 1
                    for i, t in enumerate(r.candidates)
                    if norm(t) == norm(r.target)
                ),
                0,
            )
            if r.outcome == "completed"
            else 0
        )
        raw.append(
            [
                r.id,
                r.run_id,
                r.mode,
                r.participant_id,
                r.condition,
                r.group,
                r.item_id,
                r.repeat,
                r.order,
                r.target,
                r.output,
                r.outcome,
                r.duration_ms,
                r.actions,
                r.corrections,
                rank if r.mode == "candidate" else None,
                (
                    distance(r.target, r.output) / len(norm(r.target))
                    if r.mode == "participant" and r.outcome == "completed"
                    else None
                ),
                (
                    r.outcome == "completed" and norm(r.target) == norm(r.output)
                    if r.mode == "participant"
                    else None
                ),
                r.mock,
                r.fallback,
                r.generator_model,
                r.ranker_model,
                r.pipeline_version,
                r.generator_prompt_version,
                r.ranker_prompt_version,
                " | ".join(r.warnings),
                r.error,
                r.request_id,
                r.requests,
                r.request_errors,
                r.cache_hits,
            ]
        )
    sheet(
        "원자료",
        [
            "시행 ID",
            "실험 ID",
            "종류",
            "참가자",
            "조건",
            "길이집단",
            "문장 ID",
            "반복",
            "순번",
            "목표 문장",
            "입력 결과",
            "상태",
            "경과 ms",
            "선택 수",
            "수정 수",
            "정답 순위",
            "CER",
            "정확 완료",
            "모의모델",
            "대체응답",
            "생성모델",
            "정렬모델",
            "파이프라인",
            "생성프롬프트",
            "정렬프롬프트",
            "경고",
            "오류",
            "마지막 요청 ID",
            "서버 요청 수",
            "요청 오류 수",
            "캐시 적중 수",
        ],
        raw,
    )
    summary = sheet("조건별요약", summary_headers, summarize(req.rows))
    for row in summary.iter_rows(min_row=2):
        for idx in [10, 11, 13, 18]:
            row[idx].number_format = "0.0%"
    chart_index = 0
    for mode in ["candidate", "participant"]:
        values = [s for s in summarize(req.rows) if s[0] == mode]
        if not values:
            continue
        chart_data = sheet(
            "자동그래프" if mode == "candidate" else "참가자그래프",
            [
                "조건 · 집단 · 표본 수",
                "Hit@3" if mode == "candidate" else "정확 완료율",
                "응답 P50 초" if mode == "candidate" else "정확 성공 시간 중앙값 초",
            ],
            [
                [
                    f"{s[1]} / {s[2]} (n={s[3]})",
                    s[11] if mode == "candidate" else s[13],
                    (
                        (s[14] if mode == "candidate" else s[16]) / 1000
                        if (s[14] if mode == "candidate" else s[16]) is not None
                        else None
                    ),
                ]
                for s in values
            ],
        )
        for col in [2, 3]:
            chart = BarChart()
            chart.title = chart_data.cell(1, col).value
            chart.y_axis.scaling.min = 0
            chart.y_axis.title = "비율" if col == 2 else "초"
            if col == 2:
                chart.y_axis.scaling.max = 1
            chart.add_data(
                Reference(
                    chart_data, min_col=col, min_row=1, max_row=chart_data.max_row
                ),
                titles_from_data=True,
            )
            chart.set_categories(
                Reference(chart_data, min_col=1, min_row=2, max_row=chart_data.max_row)
            )
            chart.width = 23
            chart.height = 9
            summary.add_chart(chart, f"U{2+chart_index*18}")
            chart_index += 1
    people = []
    for person in sorted(
        {r.participant_id for r in req.rows if r.mode == "participant"}
    ):
        for s in summarize(
            [
                r
                for r in req.rows
                if r.mode == "participant" and r.participant_id == person
            ]
        ):
            people.append([person] + s)
    sheet("참가자요약", ["참가자"] + summary_headers, people)
    sheet(
        "후보",
        ["시행 ID", "순위", "후보"],
        [[r.id, i + 1, t] for r in req.rows for i, t in enumerate(r.candidates)],
    )
    sheet(
        "선택기록",
        ["시행 ID", "경과 ms", "사건", "제어", "입력값"],
        [
            [r.id, e.t_ms, e.kind, e.control, e.value]
            for r in req.rows
            for e in r.events
        ],
    )
    sheet(
        "문장목록",
        ["문장 ID", "길이집단", "목표 문장", "제시 음절 수", "실제 한글 음절 수"],
        [
            [
                i.id,
                i.group,
                i.target,
                i.declared_syllables,
                sum("가" <= c <= "힣" for c in norm(i.target)),
            ]
            for i in req.dataset.items
        ],
    )
    metadata = [
        ["문장셋", req.dataset.id],
        ["자료출처", req.dataset.source],
        [
            "기록의 성격",
            "브라우저가 기록·제출한 원자료. 참가자 실험 또는 자동 후보 평가. EEG 측정 아님.",
        ],
        [
            "긴 설정값",
            "동일 실험의 조각을 순서대로 이어 붙이면 원래 JSON이 됨. 셀 길이 제한으로 자료를 버리지 않음.",
        ],
    ]
    for run in req.runs:
        encoded = json.dumps(run, ensure_ascii=False)
        parts = [encoded[i : i + 30000] for i in range(0, len(encoded), 30000)]
        metadata.extend(
            [
                [f"{run.get('id','')} / {i+1} of {len(parts)}", part]
                for i, part in enumerate(parts)
            ]
        )
    sheet("실험설정", ["항목", "값"], metadata)
    sheet(
        "지표정의",
        ["지표", "정의와 분모"],
        [
            [
                "Hit@1 / Hit@3",
                "전체 실제 요청 시행 중 NFC·양끝공백 정규화 정확 일치 후보 비율. 오류·취소·시간초과는 실패. 미실행은 제외.",
            ],
            ["MRR", "정답 순위 역수 평균. 실패 또는 후보에 정답 없으면 0."],
            [
                "정확 완료율",
                "전체 참가자 시작 시행 중 완료 상태이며 목표와 정확 일치한 비율. 중단·시간초과도 분모 포함.",
            ],
            [
                "총시간",
                "시작 버튼 이후 완료·중단까지. 후보 검토·요청·수정 포함. 정확 성공 시간은 성공만의 조건부 값.",
            ],
            [
                "CER",
                "NFC·양끝공백 정규화 후 공백·문장부호 포함 편집거리 / 목표 코드포인트 수. 완료 시행에만 계산. 100% 초과 가능.",
            ],
            [
                "선택 수",
                "관리형 참가자 모드에서 화면 키·후보·조회·취소·수정·완료의 실제 클릭 1회당 1. 프로그램 자동 사건 제외.",
            ],
            [
                "P50 / P95",
                "정상 완료 응답만의 nearest-rank 백분위. 오류·취소 수와 함께 해석.",
            ],
            [
                "통계 해석",
                "요약은 기술통계. 반복 시행은 독립 참가자가 아님. 조건 순서·중복 문장·학습효과와 표본 수를 통제해야 하며 유의한 개선을 보장하지 않음.",
            ],
            [
                "외부 기준선",
                "천지인 원본 및 실제 EEG 비교는 미구현. 내부 fast/balanced/direct/local 조건을 논문 원본으로 표시하지 않음.",
            ],
        ],
    )
    buf = BytesIO()
    wb.save(buf)
    return Response(
        buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": 'attachment; filename="bci-experiment.xlsx"',
            "Cache-Control": "no-store",
        },
    )
