const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const C = require("../app/static/experiment/core.js");
test("30 supplied sentences preserve groups and derive initials and syllables", () => {
  const d = JSON.parse(
    fs.readFileSync("app/static/experiment/sentences.json", "utf8"),
  );
  assert.equal(d.items.length, 30);
  for (const group of ["short", "medium", "long"])
    assert.equal(d.items.filter((x) => x.group === group).length, 10);
  assert.equal(C.initials("물 주세요"), "ㅁ ㅈㅅㅇ");
  assert.equal(C.syllables("물 주세요"), 4);
});
test("NFC matching, failure denominators, nearest rank percentiles and no invented metrics", () => {
  assert.equal(C.editDistance("가".normalize("NFD"), "가"), 0);
  const rows = [
    {
      mode: "candidate",
      condition: "fast",
      group: "short",
      outcome: "completed",
      target: "물 주세요",
      candidates: ["물 주세요"],
      duration_ms: 100,
    },
    {
      mode: "candidate",
      condition: "fast",
      group: "short",
      outcome: "error",
      target: "물 주세요",
      candidates: [],
      duration_ms: 500,
    },
  ];
  const s = C.summarize(rows)[0];
  assert.equal(s.n, 2);
  assert.equal(s.hit3, 0.5);
  assert.equal(s.errors, 1);
  assert.equal(s.latency_p95, 100);
  assert.equal(s.completion_rate, null);
  assert.equal(C.percentile([10, 20, 30], 0.95), 30);
  const p = C.summarize([
    {
      mode: "participant",
      condition: "direct",
      group: "short",
      outcome: "aborted",
      target: "물 주세요",
      output: "",
      duration_ms: 30,
      actions: 2,
    },
  ])[0];
  assert.equal(p.completion_rate, 0);
  assert.equal(p.hit3, null);
  assert.equal(p.median_time, null);
});
test("CSV neutralizes spreadsheet formulas and duplicate ids do not multiply trials", () => {
  assert.match(C.csv([["=1+1", "한글"]]), /^\uFEFF"'=1\+1"/);
  assert.equal(
    C.upsert([{ id: "a", actions: 1 }], { id: "a", actions: 2 }).length,
    1,
  );
});
