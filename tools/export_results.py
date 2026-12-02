"""Usage: python tools/export_results.py results.json output_dir
PDSP 패키지의 export_results.py 를 이 저장소에 맞춘 판 — 추가 설치 없음(artifact_tool/matplotlib 불필요).
results.json = /experiment/bench 화면 또는 서버의 results.json({"trials","events","api","sentences"}). 실측 시행만 다루며 가상 결과는 만들지 않는다.
출력: benchmark_results.xlsx(Trials·Events·API·Sentences·Summary), Exp*_*.svg (PNG 는 화면의 PNG 버튼 또는 `rsvg-convert`/Inkscape 로 변환)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import bench_export  # noqa: E402

if __name__ == "__main__":
    data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    out = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    (out / "benchmark_results.xlsx").write_bytes(bench_export.xlsx(data))
    for n, s in bench_export.figures(data["trials"]).items():
        (out / n).write_text(s, encoding="utf-8")
    print("Exported", out)
