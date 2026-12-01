from io import BytesIO
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from app.main import app


def test_experiment_routes_and_workbook_recompute_scores():
    with TestClient(app) as c:
        assert c.get("/speller/experiment").status_code == 200
        assert c.get("/speller/experiment/core.js").status_code == 200
        assert c.get("/speller/experiment/config").json()["mock"] is True
        assert c.get("/speller/experiment/not-an-asset").status_code == 404
        d = c.get("/speller/experiment/sentences.json").json()
        assert len(d["items"]) == 30
        rows = [
            dict(
                id="r1",
                run_id="run",
                mode="candidate",
                condition="fast",
                item_id="S01",
                group="short",
                target="물 주세요",
                candidates=["물 주세요"],
                outcome="completed",
                duration_ms=100,
            ),
            dict(
                id="r2",
                run_id="run",
                mode="candidate",
                condition="fast",
                item_id="S01",
                group="short",
                target="물 주세요",
                candidates=[],
                outcome="error",
                duration_ms=500,
            ),
        ]
        r = c.post(
            "/speller/experiment/export", json={"dataset": d, "runs": [], "rows": rows}
        )
        assert r.status_code == 200
        w = load_workbook(BytesIO(r.content))
        assert {
            "원자료",
            "조건별요약",
            "참가자요약",
            "후보",
            "선택기록",
            "문장목록",
            "실험설정",
            "지표정의",
        } <= set(w.sheetnames)
        s = w["조건별요약"]
        headers = [x.value for x in s[1]]
        assert s.cell(2, headers.index("Hit@3") + 1).value == 0.5
        assert s.cell(2, headers.index("시행 수") + 1).value == 2
        assert len(s._charts) == 2
        rows[0]["target"] = '=HYPERLINK("bad")'
        w = load_workbook(
            BytesIO(
                c.post(
                    "/speller/experiment/export", json={"dataset": d, "rows": rows}
                ).content
            )
        )
        assert not any(cell.data_type == "f" for ws in w for row in ws for cell in row)


def test_export_rejects_duplicate_records_and_nonfinite_metrics():
    with TestClient(app) as c:
        d = c.get("/speller/experiment/sentences.json").json()
        row = dict(
            id="x",
            run_id="r",
            mode="participant",
            condition="direct",
            item_id="S01",
            group="short",
            target="물 주세요",
            outcome="completed",
            duration_ms=1,
        )
        assert (
            c.post(
                "/speller/experiment/export", json={"dataset": d, "rows": [row, row]}
            ).status_code
            == 422
        )
        row["duration_ms"] = -1
        assert (
            c.post(
                "/speller/experiment/export", json={"dataset": d, "rows": [row]}
            ).status_code
            == 422
        )
        row.update(duration_ms=1, target="   ")
        assert (
            c.post(
                "/speller/experiment/export", json={"dataset": d, "rows": [row]}
            ).status_code
            == 422
        )


def test_participant_report_preserves_failure_denominator_and_normalizes_unicode():
    with TestClient(app) as c:
        d = c.get("/speller/experiment/sentences.json").json()
        row = dict(
            id="p1",
            run_id="r",
            mode="participant",
            condition="direct",
            participant_id="P01",
            item_id="S01",
            group="short",
            target="물 주세요",
            output="물 주세요",
            outcome="completed",
            duration_ms=1000,
            actions=12,
        )
        import unicodedata

        row["output"] = unicodedata.normalize("NFD", row["output"])
        rows = [
            row,
            {
                **row,
                "id": "p2",
                "outcome": "aborted",
                "output": "",
                "duration_ms": 2000,
                "actions": 5,
            },
        ]
        r = c.post("/speller/experiment/export", json={"dataset": d, "rows": rows})
        assert r.status_code == 200
        w = load_workbook(BytesIO(r.content))
        s = w["조건별요약"]
        headers = [c.value for c in s[1]]

        def metric(name):
            return s.cell(2, headers.index(name) + 1).value

        assert metric("시행 수") == 2
        assert metric("참가자 수") == 1
        assert metric("정확 완료율") == 0.5
        assert metric("정확 성공 시간 중앙값 ms") == 1000
        assert metric("정확 성공 선택수 중앙값") == 12
        assert metric("완료 시행 평균 CER") == 0
        assert metric("Hit@3") is None


def test_workbook_preserves_metadata_longer_than_one_excel_cell():
    import json

    with TestClient(app) as c:
        d = c.get("/speller/experiment/sentences.json").json()
        metadata = {"id": "long-run", "notes": "한글" * 20000}
        response = c.post(
            "/speller/experiment/export",
            json={"dataset": d, "rows": [], "runs": [metadata]},
        )
        assert response.status_code == 200
        w = load_workbook(BytesIO(response.content))
        parts = [
            r[1].value
            for r in w["실험설정"].iter_rows(min_row=2)
            if str(r[0].value).startswith("long-run /")
        ]
        assert json.loads("".join(parts)) == metadata
