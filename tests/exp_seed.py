"""합성 실험 데이터(테스트·화면 확인용). 조건별 입력 수 = 대조군(자모 수)의 배율 + 잡음."""
import json
import random
from pathlib import Path

from app import experiment_core as ex

SENT = json.load(open(Path(__file__).resolve().parents[1] / "app/static/experiment_sentences.json"))["length_sets"]
RATIO = {"A": 0.62, "B": 0.42, "C": 0.34, "D": 1.0}       # 가상의 효율(실제 값 아님)
SEC = {"A": 1.5, "B": 1.7, "C": 1.6, "D": 1.2}


def seed(st, n_part=6, seed_=3, sim=(1.0, 0)):
    rnd = random.Random(seed_)
    for pi in range(n_part):
        pid, sess = f"P{pi + 1:02d}", f"P{pi + 1:02d}-s"
        st.put("session", "session-" + sess, pid, sess, 1.0, {"exp_type": "fixed", "fmode": "length"})
        speed = rnd.uniform(0.8, 1.3)
        for c in "ABCD":
            for L in ("short", "medium", "long"):
                for s in SENT[L]:
                    tid, k0 = f"{c}-m{s['id']}", 100000.0
                    n = max(1, round(ex.jamo_count(s["text"]) * RATIO[c] * rnd.uniform(0.85, 1.15)))
                    t = k0
                    for i in range(n):
                        t += SEC[c] * 1000 * speed * rnd.uniform(0.7, 1.3)
                        st.put("event", f"{sess}-{tid}-e{i}", pid, sess, 1.0, {"condition": c, "trial_id": tid, "sentence_id": s["id"], "seq": i + 1, "event_type": "select", "t_ms": t})
                    st.put("trial", f"trial-{sess}-{tid}", pid, sess, 1.0, {"condition": c, "trial_id": tid, "sentence_id": s["id"], "exp_type": "fixed", "block": L, "mode": "main",
                           "status": "completed", "target": s["text"], "output": s["text"], "t_start_ms": k0, "t_end_ms": t + 500, "sim_accuracy": sim[0], "sim_selection_ms": sim[1]})
