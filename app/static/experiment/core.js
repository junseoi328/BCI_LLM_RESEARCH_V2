(function (root, factory) {
  const api = factory();
  if (typeof module === "object") module.exports = api;
  else root.ExperimentCore = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  const CHO = [..."ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"];
  const normalize = (s) =>
    String(s ?? "")
      .normalize("NFC")
      .trim();
  const syllables = (s) =>
    [...normalize(s)].filter((c) => /[가-힣]/.test(c)).length;
  const initials = (s) =>
    normalize(s)
      .split(/\s+/)
      .map((w) =>
        [...w]
          .map((c) => {
            const n = c.charCodeAt(0) - 0xac00;
            return n >= 0 && n < 11172
              ? CHO[Math.floor(n / 588)]
              : CHO.includes(c)
                ? c
                : "";
          })
          .join(""),
      )
      .filter(Boolean)
      .join(" ");
  function editDistance(a, b) {
    a = [...normalize(a)];
    b = [...normalize(b)];
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 0; i < a.length; i++) {
      const next = [i + 1];
      for (let j = 0; j < b.length; j++)
        next.push(
          Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (a[i] !== b[j])),
        );
      row = next;
    }
    return row[b.length];
  }
  const percentile = (xs, q) => {
    xs = xs.filter(Number.isFinite).sort((a, b) => a - b);
    return xs.length ? xs[Math.max(0, Math.ceil(q * xs.length) - 1)] : null;
  };
  const mean = (xs) =>
    xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  function rank(r) {
    if (r.outcome !== "completed") return 0;
    const i = (r.candidates || []).findIndex(
      (t) => normalize(t) === normalize(r.target),
    );
    return i < 0 ? 0 : i + 1;
  }
  function summarize(rows) {
    const groups = new Map();
    for (const row of rows) {
      const key = [row.mode, row.condition, row.group].join("/");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return [...groups.entries()].map(([key, rs]) => {
      const [mode, condition, group] = key.split("/"),
        candidate = mode === "candidate",
        done = rs.filter((r) => r.outcome === "completed");
      const exact = done.filter(
        (r) => normalize(r.output) === normalize(r.target),
      );
      const scores = rs.map(rank),
        n = rs.length;
      return {
        mode,
        condition,
        group,
        n,
        participants: new Set(rs.map((r) => r.participant_id).filter(Boolean))
          .size,
        errors: rs.reduce(
          (n, r) =>
            n +
            (r.mode === "participant"
              ? r.request_errors || 0
              : Number(r.outcome === "error")),
          0,
        ),
        aborted: rs.filter(
          (r) =>
            r.outcome === "aborted" ||
            r.outcome === "cancelled" ||
            r.outcome === "interrupted",
        ).length,
        timeouts: rs.filter((r) => r.outcome === "timeout").length,
        fallbacks: rs.filter((r) => r.fallback && r.fallback !== "none").length,
        mock: rs.some((r) => r.mock),
        hit1: candidate ? scores.filter((x) => x === 1).length / n : null,
        hit3: candidate
          ? scores.filter((x) => x > 0 && x <= 3).length / n
          : null,
        mrr: candidate ? mean(scores.map((x) => (x ? 1 / x : 0))) : null,
        completion_rate: candidate ? null : exact.length / n,
        latency_p50: candidate
          ? percentile(
              done.map((r) => r.duration_ms),
              0.5,
            )
          : null,
        latency_p95: candidate
          ? percentile(
              done.map((r) => r.duration_ms),
              0.95,
            )
          : null,
        median_time: candidate
          ? null
          : percentile(
              exact.map((r) => r.duration_ms),
              0.5,
            ),
        median_actions: candidate
          ? null
          : percentile(
              exact.map((r) => r.actions),
              0.5,
            ),
        mean_cer: candidate
          ? null
          : mean(
              done.map(
                (r) =>
                  editDistance(r.target, r.output) /
                  Math.max(1, [...normalize(r.target)].length),
              ),
            ),
      };
    });
  }
  const upsert = (rows, r) => [...rows.filter((x) => x.id !== r.id), r];
  function csv(rows) {
    return (
      "\uFEFF" +
      rows
        .map((row) =>
          row
            .map((v) => {
              let s = String(v ?? "");
              if (/^[\s]*[=+@-]/.test(s)) s = "'" + s;
              return '"' + s.replace(/"/g, '""') + '"';
            })
            .join(","),
        )
        .join("\r\n")
    );
  }
  function plan(items, conditions, repeats = 1) {
    const result = [];
    for (let k = 0; k < repeats; k++)
      for (let i = 0; i < items.length; i++)
        for (let j = 0; j < conditions.length; j++)
          result.push({
            item: items[i],
            condition: conditions[(i + k + j) % conditions.length],
            repeat: k + 1,
          });
    return result;
  }
  function validateDataset(d) {
    if (
      !d ||
      !Array.isArray(d.items) ||
      !d.items.length ||
      d.items.length > 300
    )
      throw Error("문장 수는 1~300개여야 합니다.");
    if (
      typeof d.id !== "string" ||
      !d.id ||
      d.id.length > 100 ||
      (d.name != null && (typeof d.name !== "string" || d.name.length > 300)) ||
      (d.source != null &&
        (typeof d.source !== "string" || d.source.length > 1000))
    )
      throw Error("문장셋 ID·이름·출처를 확인해주세요.");
    const ids = new Set();
    for (const i of d.items) {
      if (
        !i ||
        typeof i.id !== "string" ||
        !i.id ||
        i.id.length > 60 ||
        ids.has(i.id) ||
        typeof i.target !== "string" ||
        !normalize(i.target) ||
        i.target.length > 80 ||
        !["short", "medium", "long"].includes(i.group) ||
        !initials(i.target) ||
        initials(i.target).length > 60 ||
        (i.declared_syllables != null &&
          (!Number.isInteger(i.declared_syllables) ||
            i.declared_syllables < 0 ||
            i.declared_syllables > 80))
      )
        throw Error("문장 ID·집단·원문·초성 길이를 확인해주세요.");
      ids.add(i.id);
    }
    return d;
  }
  return {
    normalize,
    syllables,
    initials,
    editDistance,
    percentile,
    mean,
    rank,
    summarize,
    upsert,
    csv,
    plan,
    validateDataset,
  };
});
