/* A saved request is a trial. Unstarted requests never enter the denominator. */
(() => {
  "use strict";
  const C = window.ExperimentCore,
    $ = (id) => document.getElementById(id),
    KEY = "bci_experiment_center_v1";
  const labels = {
    fast: "C 빠른 LLM",
    balanced: "D 정밀 LLM",
    direct: "A 자모 직접",
    local: "B 로컬 예시 사전",
    short: "단문",
    medium: "중문",
    long: "장문",
    candidate: "자동 후보",
    participant: "참가자",
    completed: "완료",
    error: "오류",
    cancelled: "취소",
    aborted: "중단",
    timeout: "시간초과",
    interrupted: "새로고침·연결중단",
  };
  let state = { version: 1, dataset: null, runs: [], rows: [] },
    config = null,
    current = null,
    ac = null,
    busy = false,
    storageOK = true;
  const uid = () =>
      crypto.randomUUID
        ? crypto.randomUUID()
        : Date.now().toString(36) +
          "-" +
          [...crypto.getRandomValues(new Uint32Array(4))]
            .map((n) => n.toString(16))
            .join("-"),
    fmt = (n) => (n == null ? "—" : Number(n).toFixed(2)),
    pct = (n) => (n == null ? "—" : (n * 100).toFixed(1) + "%");
  const note = (t) => ($("status").textContent = t);
  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      storageOK = true;
      return true;
    } catch {
      storageOK = false;
      note(
        "저장 공간에 기록할 수 없어 실험을 멈췄습니다. 먼저 원자료 JSON을 저장해주세요.",
      );
      return false;
    }
  }
  function read() {
    return JSON.parse(localStorage.getItem(KEY) || "null");
  }
  function cell(tr, value) {
    const td = document.createElement("td");
    td.textContent = value ?? "—";
    tr.append(td);
  }
  function table(id, rows) {
    const el = $(id);
    el.replaceChildren();
    for (const row of rows) {
      const tr = document.createElement("tr");
      row.forEach((v) => cell(tr, v));
      el.append(tr);
    }
  }
  function download(content, name, type) {
    const url = URL.createObjectURL(
      content instanceof Blob ? content : new Blob([content], { type }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function chosen() {
    return [...document.querySelectorAll("[name=condition]:checked")]
      .map((e) => e.value)
      .filter(
        (c) =>
          $("mode").value === "participant" || ["fast", "balanced"].includes(c),
      );
  }
  function items() {
    return state.dataset.items.filter(
      (i) => $("group").value === "all" || i.group === $("group").value,
    );
  }
  function settings() {
    return {
      mode: $("mode").value,
      conditions: chosen(),
      repeats: Number($("repeats").value),
      participant_id: $("person").value.trim(),
      limit_s: Number($("limit").value),
      context: $("context").value.trim(),
      input_device: "screen-click",
      learning: false,
      auto_lookup: false,
    };
  }
  function setup() {
    if (!state.dataset) return;
    const n = items().length,
      opts = settings();
    document
      .querySelectorAll(".human-only")
      .forEach((e) => (e.hidden = opts.mode !== "participant"));
    $("planInfo").textContent =
      `${n}문장 × ${opts.conditions.length}조건 × ${opts.repeats}회 = ${n * opts.conditions.length * opts.repeats}시행. 문장별로 조건 순서를 회전합니다. 반복은 독립 참가자 수가 아닙니다.`;
    $("start").textContent =
      opts.mode === "candidate"
        ? `전체 ${n}문장 실험 시작`
        : `${n}문장 참가자 실험 시작`;
  }
  function datasetView() {
    const d = state.dataset;
    $("datasetName").textContent = d.name || d.id;
    table(
      "sentences",
      d.items.map((i) => [
        i.id,
        labels[i.group],
        i.target,
        i.declared_syllables,
        C.syllables(i.target) +
          (i.declared_syllables !== C.syllables(i.target)
            ? " · 제공 수와 다름"
            : ""),
      ]),
    );
    setup();
  }
  function setBusy(value) {
    busy = value;
    document
      .querySelectorAll(".setup input,.setup select")
      .forEach((e) => (e.disabled = value));
    $("start").disabled = value || !config || !storageOK;
    $("stop").disabled = !value;
    $("resume").disabled = value || !config || !storageOK;
    $("datasetDownload").disabled = value;
    $("excel").disabled = value;
    $("resume").hidden =
      value ||
      !state.runs.some(
        (r) => r.status === "paused" && r.cursor < r.plan.length,
      );
  }
  function selectedRows() {
    const id = $("runFilter").value;
    return id === "all"
      ? state.rows
      : state.rows.filter((r) => r.run_id === id);
  }
  function chart(id, summary, field, scale, unit) {
    const root = $(id);
    root.replaceChildren();
    const data = summary.filter((s) => s[field] != null);
    if (!data.length) {
      root.textContent = "해당 평가 기록이 없습니다.";
      return;
    }
    const ns = "http://www.w3.org/2000/svg",
      h = 70 + data.length * 43,
      svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 620 ${h}`);
    svg.setAttribute("role", "img");
    svg.setAttribute(
      "aria-label",
      id === "accuracyChart" ? "조건·길이별 정답 포함률" : "조건·길이별 시간",
    );
    function shape(tag, attrs, text) {
      const e = document.createElementNS(ns, tag);
      Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
      if (text != null) e.textContent = text;
      svg.append(e);
    }
    const max = scale || Math.max(...data.map((s) => s[field]), 1);
    shape("line", { x1: 190, y1: 20, x2: 190, y2: h - 30, stroke: "#b9c9c0" });
    shape("text", { x: 190, y: h - 10 }, "0");
    shape("text", { x: 490, y: h - 10 }, fmt(max) + (unit || ""));
    data.forEach((s, i) => {
      const y = 30 + i * 43,
        value = s[field];
      shape(
        "text",
        { x: 0, y: y + 14 },
        `${labels[s.condition]} · ${labels[s.group]}`,
      );
      shape("rect", {
        x: 190,
        y,
        width: Math.max(0, (value / max) * 300),
        height: 21,
        rx: 3,
        fill: s.condition === "balanced" ? "#b39449" : "#397b66",
      });
      shape(
        "text",
        { x: 500, y: y + 15 },
        `${fmt(value)}${unit || ""} · n=${s.n}`,
      );
    });
    root.append(svg);
  }
  function render() {
    const filter = $("runFilter"),
      selected = filter.value;
    filter.replaceChildren(new Option("전체 실험", "all"));
    for (const r of state.runs)
      filter.add(
        new Option(
          `${r.created_at?.slice(0, 16) || ""} ${labels[r.settings?.mode] || ""} ${r.settings?.participant_id || ""} · ${r.id.slice(0, 8)}`,
          r.id,
        ),
      );
    filter.value = [...filter.options].some((o) => o.value === selected)
      ? selected
      : "all";
    const rows = selectedRows(),
      ss = C.summarize(rows),
      errors = rows.filter((r) => r.outcome !== "completed").length,
      people = new Set(
        rows
          .filter((r) => r.mode === "participant")
          .map((r) => r.participant_id),
      ).size;
    $("stats").replaceChildren();
    for (const [n, l] of [
      [rows.length, "실제 시작한 시행"],
      [people, "참가자 수"],
      [errors, "오류·중단·시간초과"],
      [rows.filter((r) => r.mock).length, "모의모델 포함 시행"],
    ]) {
      const d = document.createElement("div");
      d.className = "stat";
      const strong = document.createElement("strong"),
        span = document.createElement("span");
      strong.textContent = n;
      span.textContent = l;
      d.append(strong, span);
      $("stats").append(d);
    }
    $("interpretation").textContent = !rows.length
      ? "아직 실제 기록이 없습니다. 실험을 실행하면 결과가 표시됩니다."
      : rows.some((r) => r.mock)
        ? "모의모델 결과가 포함되어 있습니다. 기능 검증용 데이터이며 실제 LLM 성능 결과로 보고하면 안 됩니다. 실험별 필터로 구분해주세요."
        : `${rows.length}개 실제 시행을 집계했습니다. 실패한 시행을 포함합니다. 보고서에는 참가자 수·반복 수·문장셋·모델 설정을 함께 제시해주세요.`;
    table(
      "summary",
      ss.map((s) => [
        `${labels[s.mode]} / ${labels[s.condition]}`,
        labels[s.group],
        s.n,
        `${s.errors} / ${s.aborted} / ${s.timeouts}`,
        pct(s.hit1),
        pct(s.hit3),
        fmt(s.mrr),
        pct(s.completion_rate),
        s.latency_p50 == null
          ? "—"
          : `${fmt(s.latency_p50 / 1000)} / ${fmt(s.latency_p95 / 1000)}`,
        s.median_time == null
          ? "—"
          : `${fmt(s.median_time / 1000)} / ${fmt(s.median_actions)}`,
        pct(s.mean_cer),
      ]),
    );
    const human =
      ss.some((s) => s.mode === "participant") &&
      !ss.some((s) => s.mode === "candidate");
    $("accuracyTitle").textContent = human
      ? "참가자 평가: 정확 완료율"
      : "자동 평가: 정답 후보 포함률 Hit@3";
    chart(
      "accuracyChart",
      ss.map((s) => ({
        ...s,
        rate:
          (human ? s.completion_rate : s.hit3) == null
            ? null
            : (human ? s.completion_rate : s.hit3) * 100,
      })),
      "rate",
      100,
      "%",
    );
    $("timeTitle").textContent = human
      ? "참가자 평가: 정확 성공 시간 중앙값 (초)"
      : "자동 평가: 정상 응답 P50 (초)";
    if (new Set(rows.map((r) => r.run_id)).size > 1)
      $("interpretation").textContent +=
        " 여러 실험이 합쳐져 있습니다. 조건별 비교 전 실험 필터에서 모델·문맥·설정이 같은 실행인지 확인해주세요.";
    chart(
      "timeChart",
      ss
        .filter((s) => s.mode === (human ? "participant" : "candidate"))
        .map((s) => ({
          ...s,
          seconds:
            (human ? s.median_time : s.latency_p50) == null
              ? null
              : (human ? s.median_time : s.latency_p50) / 1000,
        })),
      "seconds",
      null,
      "초",
    );
    table(
      "raw",
      rows.map((r) => [
        `${r.order} / ${r.participant_id || "자동"}`,
        `${labels[r.condition]} / ${labels[r.group]}`,
        r.target,
        r.mode === "candidate"
          ? (r.candidates || []).map((t, i) => `${i + 1}. ${t}`).join("\n")
          : r.output,
        `${labels[r.outcome]}${r.mock ? " · 모의모델" : ""}${r.fallback && r.fallback !== "none" ? " · 대체응답" : ""}${r.error ? " · " + r.error : ""}`,
        fmt(r.duration_ms / 1000),
        r.mode === "candidate" ? C.rank(r) : r.actions,
      ]),
    );
    setBusy(busy);
  }
  function baseRow(run, step) {
    return {
      id: `${run.id}-${run.cursor}`,
      run_id: run.id,
      mode: run.settings.mode,
      condition: step.condition,
      participant_id: run.settings.participant_id,
      item_id: step.item.id,
      group: step.item.group,
      target: step.item.target,
      repeat: step.repeat,
      order: run.cursor + 1,
      candidates: [],
      output: "",
      events: [],
      fallback: "none",
      mock: !!run.environment.mock,
      requests: run.settings.mode === "candidate" ? 1 : 0,
    };
  }
  function progress(run) {
    $("progress").max = run.plan.length;
    $("progress").value = run.cursor;
    const step = run.plan[run.cursor];
    if (step)
      note(
        `${run.cursor} / ${run.plan.length} 시행 기록 완료 · ${step.item.id} ${step.item.target} · ${labels[step.condition]}`,
      );
    else
      note(
        `${run.plan.length} / ${run.plan.length} 시행 완료. 아래 결과와 엑셀을 확인해주세요.`,
      );
  }
  async function execute(run) {
    current = run;
    setBusy(true);
    $("runFilter").value = run.id;
    try {
      if (run.settings.mode === "participant") {
        showHuman(run);
        return;
      }
      for (; run.cursor < run.plan.length;) {
        if (!busy) break;
        const step = run.plan[run.cursor],
          row = baseRow(run, step);
        progress(run);
        run.pending = { row, started_at: Date.now() };
        if (!save()) {
          busy = false;
          break;
        }
        const start = performance.now();
        let timedOut = false;
        ac = new AbortController();
        const deadline = setTimeout(() => {
          timedOut = true;
          ac.abort();
        }, run.settings.limit_s * 1000);
        try {
          const response = await fetch("/predict", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: ac.signal,
            body: JSON.stringify({
              bci_input: C.initials(step.item.target),
              input_mode: "initials",
              candidate_unit: "sentence",
              latency_strategy: step.condition,
              top_k: 3,
              partner: "other",
              situation: "general",
              current_sentence: "",
              recent_context: run.settings.context
                ? [run.settings.context]
                : [],
            }),
          });
          if (!response.ok) throw Error(`추천 요청 오류 (${response.status})`);
          const data = await response.json();
          if (
            !Array.isArray(data.candidates) ||
            data.candidates.some((c) => typeof c.text !== "string")
          )
            throw Error("후보 응답 형식이 올바르지 않습니다.");
          row.candidates = data.candidates.slice(0, 3).map((c) => c.text);
          row.outcome = "completed";
          for (const k of [
            "request_id",
            "generator_model",
            "ranker_model",
            "pipeline_version",
            "generator_prompt_version",
            "ranker_prompt_version",
            "fallback",
          ])
            if (typeof data[k] === "string") row[k] = data[k];
          row.warnings = (data.warnings || [])
            .filter((x) => typeof x === "string")
            .slice(0, 100);
          row.mock = row.mock || /mock/i.test(row.generator_model || "");
        } catch (e) {
          row.outcome = timedOut
            ? "timeout"
            : ac.signal.aborted
              ? "cancelled"
              : "error";
          row.error = String(e.message || e).slice(0, 500);
          row.request_errors = row.outcome === "error" ? 1 : 0;
        } finally {
          clearTimeout(deadline);
          ac = null;
        }
        row.duration_ms = Math.max(0, performance.now() - start);
        state.rows = C.upsert(state.rows, row);
        run.pending = null;
        run.cursor++;
        if (!save()) {
          busy = false;
          break;
        }
        render();
        progress(run);
      }
      run.status = run.cursor >= run.plan.length ? "completed" : "paused";
      save();
    } catch (e) {
      run.status = "paused";
      note(`실행을 멈췄습니다: ${e.message}`);
      save();
    } finally {
      if (run.settings.mode !== "participant") {
        busy = false;
        current = null;
        setBusy(false);
        render();
      }
    }
  }
  function showHuman(run) {
    if (run.cursor >= run.plan.length) {
      run.status = "completed";
      save();
      busy = false;
      current = null;
      $("human").hidden = true;
      progress(run);
      render();
      return;
    }
    progress(run);
    const step = run.plan[run.cursor];
    $("humanTarget").textContent =
      `${run.cursor + 1}/${run.plan.length} · ${labels[step.condition]} · ${step.item.target} — 아래에서 ‘새 문장 시작’을 누른 뒤 입력하세요.`;
    $("human").hidden = false;
    $("runner").src =
      `/speller/research?experiment=${encodeURIComponent(run.id)}&index=${run.cursor}`;
  }
  $("start").onclick = async () => {
    try {
      const opts = settings();
      if (!opts.conditions.length)
        throw Error("비교 조건을 하나 이상 선택해주세요.");
      if (
        !Number.isInteger(opts.repeats) ||
        opts.repeats < 1 ||
        opts.repeats > 3 ||
        !Number.isFinite(opts.limit_s) ||
        opts.limit_s < 10 ||
        opts.limit_s > 600
      )
        throw Error("반복 횟수(1~3)와 제한 시간(10~600초)을 확인해주세요.");
      if (opts.mode === "participant" && !opts.participant_id)
        throw Error("참가자 ID를 입력해주세요.");
      const plan = C.plan(items(), opts.conditions, opts.repeats);
      if (state.rows.length + plan.length > 3000 || state.runs.length >= 100)
        throw Error(
          "보관 한도에 도달했습니다. JSON을 저장하고 별도 브라우저 프로필에서 다음 실험을 진행해주세요.",
        );
      const run = {
        id: uid(),
        created_at: new Date().toISOString(),
        settings: opts,
        environment: config,
        dataset: structuredClone(state.dataset),
        plan,
        cursor: 0,
        status: "running",
        pending: null,
      };
      state.runs.push(run);
      if (!save()) return;
      render();
      $("runFilter").value = run.id;
      await execute(run);
    } catch (e) {
      note(e.message);
    }
  };
  $("stop").onclick = () => {
    if (current?.settings.mode === "participant") {
      const run = current;
      if (run.pending) {
        $("runner").contentWindow.postMessage(
          { type: "bci-experiment-stop", run_id: run.id },
          location.origin,
        );
        return;
      }
      run.status = "paused";
      save();
      $("human").hidden = true;
      busy = false;
      current = null;
      setBusy(false);
      note("참가자 실험을 멈췄습니다. 남은 문장부터 이어갈 수 있습니다.");
    } else {
      busy = false;
      ac?.abort();
      note("현재 요청을 취소하고 기록을 저장합니다.");
    }
  };
  $("resume").onclick = () => {
    const run = [...state.runs]
      .reverse()
      .find((r) => r.status === "paused" && r.cursor < r.plan.length);
    if (run) {
      run.status = "running";
      save();
      execute(run);
    }
  };
  window.addEventListener("message", (e) => {
    if (
      e.origin !== location.origin ||
      e.source !== $("runner").contentWindow ||
      e.data?.type !== "bci-experiment-trial" ||
      e.data.run_id !== current?.id
    )
      return;
    state = read();
    const run = state.runs.find((r) => r.id === current.id);
    current = run;
    render();
    if (e.data.stop) {
      run.status = "paused";
      busy = false;
      current = null;
      $("human").hidden = true;
      save();
      render();
      note("진행 중인 시행을 중단으로 기록했습니다.");
    } else showHuman(run);
  });
  $("runFilter").onchange = render;
  document
    .querySelectorAll(".setup input:not([type=file]),.setup select")
    .forEach((e) => e.addEventListener("change", setup));
  $("mode").addEventListener("change", () => {
    $("limit").value = $("mode").value === "participant" ? 180 : 60;
    setup();
  });
  $("excel").onclick = async () => {
    const b = $("excel");
    b.disabled = true;
    try {
      const rows = selectedRows(),
        ids = new Set(rows.map((r) => r.run_id)),
        runs = state.runs.filter((r) => ids.has(r.id)),
        response = await fetch("/speller/experiment/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dataset:
              runs.length === 1 && runs[0].dataset
                ? runs[0].dataset
                : state.dataset,
            runs,
            rows,
          }),
        });
      if (!response.ok) throw Error(`엑셀 생성 실패 (${response.status})`);
      download(
        await response.blob(),
        `speller-results-${new Date().toISOString().slice(0, 10)}.xlsx`,
      );
      note("원자료에서 다시 계산한 엑셀을 저장했습니다.");
    } catch (e) {
      note(e.message);
    } finally {
      b.disabled = false;
    }
  };
  $("backup").onclick = () =>
    download(
      JSON.stringify(
        busy && current?.settings.mode === "participant"
          ? read() || state
          : state,
        null,
        2,
      ),
      "speller-experiment-backup.json",
      "application/json",
    );
  $("datasetDownload").onclick = () =>
    download(
      JSON.stringify(state.dataset, null, 2),
      "speller-sentences.json",
      "application/json",
    );
  $("print").onclick = () => window.print();
  $("graphs").onclick = () => {
    let n = 0;
    for (const id of ["accuracyChart", "timeChart"]) {
      const svg = $(id).querySelector("svg");
      if (svg) {
        download(
          new XMLSerializer().serializeToString(svg),
          `speller-${id}.svg`,
          "image/svg+xml",
        );
        n++;
      }
    }
    if (!n) note("실험 기록이 있어야 그래프를 저장할 수 있습니다.");
  };
  function recoverPending(data) {
    for (const run of data.runs) {
      if (run.pending) {
        const p = run.pending;
        data.rows = C.upsert(data.rows, {
          ...p.row,
          outcome: "interrupted",
          duration_ms: Math.min(86400000, Math.max(0, p.elapsed_ms || 0)),
          output: p.output || "",
          actions: p.actions || 0,
          corrections: p.corrections || 0,
          events: p.events || [],
          error:
            "시행 도중 화면을 다시 열었습니다. 시간은 마지막 저장까지의 하한이며 완료 시간 아님.",
        });
        run.cursor++;
        run.pending = null;
      }
      if (run.status === "running") run.status = "paused";
    }
  }
  async function fileJSON(input) {
    const f = input.files[0];
    if (!f) return null;
    if (f.size > 10 * 1024 * 1024)
      throw Error("10MB 이하의 JSON 파일을 사용해주세요.");
    return JSON.parse(await f.text());
  }
  $("datasetFile").onchange = async () => {
    try {
      const d = await fileJSON($("datasetFile"));
      if (!d) return;
      state.dataset = C.validateDataset(d);
      save();
      datasetView();
      note(
        "새 문장셋을 불러왔습니다. 이전 시행의 목표 문장은 원자료에 보존됩니다.",
      );
    } catch (e) {
      note(e.message);
    } finally {
      $("datasetFile").value = "";
    }
  };
  $("importFile").onchange = async () => {
    try {
      if (busy) throw Error("실험을 멈춘 뒤 불러와주세요.");
      const data = await fileJSON($("importFile"));
      if (!data) return;
      C.validateDataset(data.dataset);
      if (
        data.version !== 1 ||
        !Array.isArray(data.rows) ||
        !Array.isArray(data.runs) ||
        data.rows.length > 3000 ||
        data.runs.length > 100
      )
        throw Error("올바른 실험 원자료 형식이 아닙니다.");
      if (
        data.runs.some(
          (r) =>
            !r ||
            typeof r.id !== "string" ||
            !r.id ||
            r.id.length > 100 ||
            typeof r.created_at !== "string" ||
            !r.settings,
        )
      )
        throw Error("실험 설정 기록 형식을 확인해주세요.");
      recoverPending(data);
      const ids = new Set();
      for (const r of data.rows) {
        if (
          !r ||
          typeof r.id !== "string" ||
          !r.id ||
          r.id.length > 100 ||
          ids.has(r.id) ||
          !["candidate", "participant"].includes(r.mode) ||
          !["fast", "balanced", "direct", "local"].includes(r.condition) ||
          !["short", "medium", "long"].includes(r.group) ||
          ![
            "completed",
            "error",
            "cancelled",
            "aborted",
            "timeout",
            "interrupted",
          ].includes(r.outcome) ||
          typeof r.target !== "string" ||
          !C.normalize(r.target) ||
          r.target.length > 80 ||
          !Number.isFinite(r.duration_ms) ||
          r.duration_ms < 0 ||
          r.duration_ms > 86400000 ||
          !Array.isArray(r.candidates) ||
          r.candidates.some((x) => typeof x !== "string")
        )
          throw Error("원자료의 ID·상태·시간·문장을 확인해주세요.");
        ids.add(r.id);
        const old = state.rows.find((x) => x.id === r.id);
        if (old && JSON.stringify(old) !== JSON.stringify(r))
          throw Error(
            "같은 ID에 다른 기록이 있습니다. 기존 기록을 덮어쓰지 않았습니다.",
          );
      }
      if (new Set([...state.rows, ...data.rows].map((r) => r.id)).size > 3000)
        throw Error("원자료 보관 한도를 초과합니다.");
      if (new Set([...state.runs, ...data.runs].map((r) => r.id)).size > 100)
        throw Error("실험 설정 보관 한도를 초과합니다.");
      const hadRows = state.rows.length > 0;
      for (const r of data.rows) state.rows = C.upsert(state.rows, r);
      for (const r of data.runs)
        if (
          r &&
          typeof r.id === "string" &&
          !state.runs.some((x) => x.id === r.id)
        )
          state.runs.push({ ...r, status: "archived", pending: null });
      if (!hadRows) state.dataset = data.dataset;
      save();
      datasetView();
      render();
      note(
        "원자료를 병합했습니다. 가져온 실험은 보관용이며 새 실험으로 다시 실행할 수 있습니다.",
      );
    } catch (e) {
      note(e.message);
    } finally {
      $("importFile").value = "";
    }
  };
  window.addEventListener("beforeunload", (e) => {
    if (busy) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  async function init() {
    try {
      const saved = read();
      if (saved?.version === 1) {
        C.validateDataset(saved.dataset);
        state = saved;
      } else {
        const response = await fetch("/speller/experiment/sentences.json");
        if (!response.ok) throw Error("문장 목록을 불러오지 못했습니다.");
        state.dataset = C.validateDataset(await response.json());
      }
      recoverPending(state);
      save();
      datasetView();
      render();
      const response = await fetch("/speller/experiment/config");
      if (!response.ok) throw Error("실험 환경 확인에 실패했습니다.");
      config = await response.json();
      $("connection").textContent = config.mock
        ? "모의모델 · 기능 검증용"
        : "실제 모델 · " + config.generator_model;
      $("connection").className = config.mock ? "badge" : "";
      setBusy(false);
      note(
        state.rows.length
          ? "이전 원자료를 복원했습니다. 새 실험 또는 남은 시행을 실행할 수 있습니다."
          : "준비되었습니다. 버튼을 누르면 선택한 모든 문장을 순서대로 평가합니다.",
      );
    } catch (e) {
      note(`초기화 실패: ${e.message}`);
      $("connection").textContent = "환경 확인 필요";
      $("start").disabled = true;
    }
  }
  // Hold one experiment center per origin; iframes share its journal without competing for this lock.
  if (navigator.locks) {
    navigator.locks.request(KEY, { ifAvailable: true }, async (lock) => {
      if (!lock) {
        document
          .querySelectorAll("button,input,select")
          .forEach((e) => (e.disabled = true));
        $("connection").textContent = "다른 실험 화면이 열려 있음";
        note(
          "다른 탭의 실험을 먼저 종료하고 이 화면을 새로고침해주세요. 중복 실행으로 기록이 바뀌지 않도록 잠갔습니다.",
        );
        return;
      }
      await init();
      await new Promise((resolve) =>
        window.addEventListener("pagehide", resolve, { once: true }),
      );
    });
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) location.reload();
    });
  } else init();
})();
