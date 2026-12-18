"""PDSP 자동 실험 결과 정리: 요약표, XLSX(표준 라이브러리만), Figure(SVG).
export_results.py(PDSP 패키지)의 요약 규칙을 그대로 따른다 — experiment 를 ','로 나눠 각각 집계, 조건 = speller(실험 1·2)/context_condition(실험 3),
비용 지표는 성공한 시행만 문장별 평균 후 평균, 성공률은 api_error·aborted 를 뺀 유효 시행 기준. 실패 시행도 Trials 시트와 성공률에 남긴다.
실측만 다룬다: 입력이 비어 있으면 오류(가상 결과 없음)."""
from __future__ import annotations

import io
import json
import statistics as st
import zipfile
from collections import defaultdict
from xml.sax.saxutils import escape

METRICS = [("selection_count", "입력 횟수(선택 수)"), ("typing_sec", "첫 입력~마지막 완성 시간(초)"), ("elapsed_sec", "실측 경과 시간(초, 자동화 오버헤드 포함)"), ("estimated_bci_sec", "예상 BCI 시간(초)")]
LENGTHS = ["Short", "Medium", "Long"]
COND_ORDER = ["Direct", "Initial", "AutoToggle", "Hybrid", "None", "Conversation", "Situation", "Both"]


def check(trials: list[dict]) -> None:
    if not trials:
        raise ValueError("실측 시행이 없습니다. 먼저 실험을 실행하세요.")
    if len({r["trial_id"] for r in trials}) != len(trials):
        raise ValueError("trial_id 가 중복되었습니다")


def summarize(trials: list[dict]) -> list[dict]:
    check(trials)
    trials = [r for r in trials if not r.get("pilot")] or trials      # 파일럿(검증용 소수 문장)은 본 요약에서 제외 — 본 시행이 없을 때만 파일럿을 보여 준다
    groups = defaultdict(list)
    for r in trials:
        for ex in str(r["experiment"]).split(","):
            groups[ex, r["length_group"], r["context_condition"] if ex == "3" else r["speller"]].append(r)
    out = []
    for (ex, g, c), rr in sorted(groups.items(), key=lambda kv: (kv[0][0], LENGTHS.index(kv[0][1]) if kv[0][1] in LENGTHS else 9, _co(kv[0][2]))):
        valid = [r for r in rr if r["status"] not in ("api_error", "aborted")]
        ok = [r for r in valid if r["success"]]
        row = dict(experiment=ex, length_group=g, condition=c, n=len(rr), valid_n=len(valid), success_n=len(ok),
                   success_rate=len(ok) / len(valid) if valid else None,
                   timeouts=sum(r["status"] == "timeout" for r in rr), selection_limit=sum(r["status"] == "selection_limit" for r in rr),
                   no_candidate=sum(r["status"] == "no_candidate" for r in rr), api_errors=sum(r["status"] == "api_error" for r in rr))
        for m, _ in METRICS:
            by = defaultdict(list)
            for r in ok:
                if r.get(m) is not None:                                   # 이전 버전 시행에는 typing_sec 이 없다
                    by[r["sentence_id"]].append(float(r[m]))
            v = [st.mean(x) for x in by.values()]
            row[m + "_mean"] = st.mean(v) if v else None
            row[m + "_sd"] = st.stdev(v) if len(v) > 1 else None
            row[m + "_sentence_n"] = len(v)
        out.append(row)
    return out


def by_sentence(trials: list[dict]) -> list[dict]:
    """문장 × 조건 한 표(엑셀 '문장별' 시트): 문장마다 조건별 성공 수·선택 수·첫 입력~완성 시간·예상 BCI 시간(성공 시행 평균)."""
    trials = [r for r in trials if not r.get("pilot")] or trials
    g, first = defaultdict(list), {}
    for r in trials:
        for ex in str(r["experiment"]).split(","):
            k = (ex, r["sentence_id"])
            g[k, r["context_condition"] if ex == "3" else r["speller"]].append(r)
            first.setdefault(k, r)
    out = []
    for k in sorted(first, key=lambda k: (k[0], k[1])):
        r0 = first[k]
        row = {"experiment": k[0], "sentence_id": k[1], "length_group": r0["length_group"], "syllables": r0.get("syllables"), "target": r0["target"]}
        for c in sorted({c for (kk, c) in g if kk == k}, key=_co):
            rr = g[k, c]
            ok = [r for r in rr if r["success"]]
            row[f"{c} 성공"] = f"{len(ok)}/{len(rr)}"
            for m, lab in (("selection_count", "선택 수"), ("typing_sec", "첫입력~완성(초)"), ("estimated_bci_sec", "예상 BCI(초)")):
                v = [float(r[m]) for r in ok if r.get(m) is not None]
                row[f"{c} {lab}"] = round(st.mean(v), 2) if v else None
        out.append(row)
    return out


def _co(c):
    return COND_ORDER.index(c) if c in COND_ORDER else 99


# ------------------------------------------------------------------ XLSX
def _col(i: int) -> str:
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def _cell(ref: str, v, style=0) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return f'<c r="{ref}" t="b"><v>{int(v)}</v></c>'
    if isinstance(v, (int, float)):
        return f'<c r="{ref}" s="{style}"><v>{v!r}</v></c>' if v == v and abs(v) != float("inf") else ""
    if isinstance(v, (dict, list)):
        v = json.dumps(v, ensure_ascii=False)
    s = escape(str(v))[:32000]
    return f'<c r="{ref}" t="inlineStr" s="{style}"><is><t xml:space="preserve">{s}</t></is></c>'


def _sheet(rows: list[dict]) -> str:
    if not rows:
        keys, body = ["No records"], []
    else:
        keys, body = list(dict.fromkeys(k for r in rows for k in r)), rows
    xs = ['<row r="1">' + "".join(_cell(f"{_col(i)}1", k, 1) for i, k in enumerate(keys)) + "</row>"]
    for n, r in enumerate(body, 2):
        xs.append(f'<row r="{n}">' + "".join(_cell(f"{_col(i)}{n}", r.get(k)) for i, k in enumerate(keys)) + "</row>")
    cols = "".join(f'<col min="{i + 1}" max="{i + 1}" width="{32 if k in ("target", "output", "detail", "before", "after") else min(26, max(13, len(k) + 2))}" customWidth="1"/>' for i, k in enumerate(keys))
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
            f"<cols>{cols}</cols><sheetData>{''.join(xs)}</sheetData></worksheet>")


def xlsx(data: dict) -> bytes:
    """data = {"trials","events","api","sentences"}. 시트: Trials · Events · API · Sentences · Summary · BySentence(문장 × 조건)."""
    trials = data.get("trials", [])
    summ = summarize(trials)
    sheets = [("Trials", trials), ("Events", data.get("events", [])), ("API", data.get("api", [])), ("Sentences", data.get("sentences", [])), ("Summary", summ), ("BySentence", by_sentence(trials) if trials else [])]
    return table_xlsx(sheets)


def table_xlsx(sheets: list[tuple[str, list[dict]]]) -> bytes:
    """시트 이름과 행(dict) 목록으로 xlsx 를 만든다(표준 라이브러리만). 사람 실험(스펠러 실험 세팅)의 문장별 Excel 에도 쓴다."""
    ct = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
          + "".join(f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(1, len(sheets) + 1)) + "</Types>")
    rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
    wb = ('<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
          + "".join(f'<sheet name="{escape(n, {chr(34): "&quot;"})}" sheetId="{i}" r:id="rId{i}"/>' for i, (n, _) in enumerate(sheets, 1)) + "</sheets></workbook>")
    wbr = ('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
           + "".join(f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>' for i in range(1, len(sheets) + 1))
           + f'<Relationship Id="rId{len(sheets) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')
    styles = ('<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>'
              '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
              '<fill><patternFill patternType="solid"><fgColor rgb="FF17344A"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>'
              '<cellXfs count="2"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/></cellXfs></styleSheet>')
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", ct); z.writestr("_rels/.rels", rels); z.writestr("xl/workbook.xml", wb)
        z.writestr("xl/_rels/workbook.xml.rels", wbr); z.writestr("xl/styles.xml", styles)
        for i, (_, rows) in enumerate(sheets, 1):
            z.writestr(f"xl/worksheets/sheet{i}.xml", _sheet(rows))
    return buf.getvalue()


# ------------------------------------------------------------------ Figure(SVG)
PALETTE = ["#2f6f9f", "#d98c2b", "#4f9a6a", "#b5524a", "#7a6bb0", "#8a8f98", "#3f8f9a", "#a0782d"]


def _bar_svg(ex: str, metric: str, label: str, rows: list[dict]) -> str:
    conds = sorted({r["condition"] for r in rows}, key=_co)
    lens = [g for g in LENGTHS if any(r["length_group"] == g for r in rows)] or sorted({r["length_group"] for r in rows})
    W, H, L, R, T, B = 760, 460, 70, 20, 56, 70
    vals = []
    for r in rows:
        v = r.get(metric)
        if v is not None:
            vals.append(v + (r.get(metric.replace("_mean", "_sd")) or 0 if metric.endswith("_mean") else 0))
    ymax = 1.05 if metric == "success_rate" else (max(vals) * 1.12 if vals and max(vals) > 0 else 1)
    pw, ph = W - L - R, H - T - B
    y = lambda v: T + ph * (1 - v / ymax)
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="Malgun Gothic,Apple SD Gothic Neo,Noto Sans KR,sans-serif">',
         f'<rect width="{W}" height="{H}" fill="#fff"/><text x="{L}" y="26" font-size="15" font-weight="700" fill="#17344A">Experiment {ex} · {escape(label)}</text>']
    for i in range(6):
        v = ymax * i / 5
        s.append(f'<line x1="{L}" x2="{W - R}" y1="{y(v):.1f}" y2="{y(v):.1f}" stroke="#e3e6ea"/><text x="{L - 8}" y="{y(v) + 4:.1f}" font-size="11" text-anchor="end" fill="#555">{v:.2f}' + ('' if metric == 'success_rate' else '') + "</text>")
    gw = pw / max(len(lens), 1)
    bw = gw * 0.8 / max(len(conds), 1)
    for j, g in enumerate(lens):
        s.append(f'<text x="{L + gw * (j + .5):.1f}" y="{H - B + 20}" font-size="12" text-anchor="middle" fill="#222">{escape(g)}</text>')
        for i, c in enumerate(conds):
            r = next((r for r in rows if r["condition"] == c and r["length_group"] == g), None)
            if not r or r.get(metric) is None:
                continue
            x = L + gw * j + gw * .1 + bw * i
            v = r[metric]
            s.append(f'<rect x="{x:.1f}" y="{y(v):.1f}" width="{bw - 2:.1f}" height="{T + ph - y(v):.1f}" fill="{PALETTE[i % 8]}"><title>{escape(c)} {escape(g)}: {v:.3f}</title></rect>')
            sd = r.get(metric.replace("_mean", "_sd")) if metric.endswith("_mean") else None
            if sd:
                xm = x + (bw - 2) / 2
                s.append(f'<line x1="{xm:.1f}" x2="{xm:.1f}" y1="{y(max(v - sd, 0)):.1f}" y2="{y(v + sd):.1f}" stroke="#222"/><line x1="{xm - 3:.1f}" x2="{xm + 3:.1f}" y1="{y(v + sd):.1f}" y2="{y(v + sd):.1f}" stroke="#222"/>')
            s.append(f'<text x="{x + (bw - 2) / 2:.1f}" y="{y(v) - 5:.1f}" font-size="10" text-anchor="middle" fill="#222">{v:.2f}</text>')
    for i, c in enumerate(conds):
        s.append(f'<rect x="{L + i * 118}" y="{H - 30}" width="11" height="11" fill="{PALETTE[i % 8]}"/><text x="{L + i * 118 + 16}" y="{H - 20}" font-size="12" fill="#222">{escape(c)}</text>')
    s.append(f'<line x1="{L}" x2="{L}" y1="{T}" y2="{T + ph}" stroke="#888"/><line x1="{L}" x2="{W - R}" y1="{T + ph}" y2="{T + ph}" stroke="#888"/></svg>')
    return "".join(s)


def figures(trials: list[dict]) -> dict[str, str]:
    """{파일명.svg: svg}. 실험 × 지표(입력 횟수·실측 시간·예상 BCI 시간·성공률). 막대 = 성공 시행의 문장별 평균의 평균, 오차막대 = 문장 간 SD."""
    summ = summarize(trials)
    out = {}
    for ex in sorted({r["experiment"] for r in summ}):
        ss = [r for r in summ if r["experiment"] == ex]
        for m, lab in [*[(k + "_mean", n) for k, n in METRICS], ("success_rate", "성공률")]:
            out[f"Exp{ex}_{m}.svg"] = _bar_svg(ex, m, lab, ss)
    return out


def figures_zip(trials: list[dict]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for n, s in figures(trials).items():
            z.writestr(n, s)
    return buf.getvalue()
