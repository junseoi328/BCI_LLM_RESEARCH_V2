/* Opt-in protocol adapter. Ordinary research-page trials retain their original export. */
(() => {
  "use strict";
  const params = new URLSearchParams(location.search),
    id = params.get("experiment");
  if (!id) return;
  const C = window.ExperimentCore,
    KEY = "bci_experiment_center_v1";
  let state,
    run,
    step,
    pending = null,
    deadline = null,
    tick = null,
    stopping = false,
    meta = {};
  function locked(message) {
    document
      .querySelectorAll("button,input,select,textarea")
      .forEach((e) => (e.disabled = true));
    document.getElementById("status").textContent = message;
  }
  try {
    state = JSON.parse(localStorage.getItem(KEY));
    run = state.runs.find((r) => r.id === id);
    if (
      !C ||
      !run ||
      run.settings.mode !== "participant" ||
      run.cursor !== Number(params.get("index")) ||
      run.pending ||
      run.status !== "running"
    )
      throw Error(
        "실험 순서가 변경되었습니다. 실험·결과 화면에서 이어서 실행해주세요.",
      );
    step = run.plan[run.cursor];
    if (!step) throw Error("완료된 실험입니다.");
  } catch (e) {
    locked(e.message);
    return;
  }
  function persist() {
    try {
      const latest = JSON.parse(localStorage.getItem(KEY));
      const current = latest.runs.find((r) => r.id === id);
      if (!current || current.cursor !== run.cursor)
        throw Error("다른 창에서 실험 순서가 변경되었습니다.");
      current.pending = pending;
      localStorage.setItem(KEY, JSON.stringify(latest));
      return true;
    } catch (e) {
      clearTimeout(deadline);
      clearInterval(tick);
      cancel();
      active = false;
      locked(
        "기록을 저장할 수 없어 실험을 멈췄습니다. 상위 화면에서 JSON을 저장해주세요. " +
          e.message,
      );
      return false;
    }
  }
  function snapshot() {
    if (!pending) return;
    pending.output =
      sentence +
      (document.getElementById("entry").value
        ? " " + document.getElementById("entry").value
        : "");
    pending.elapsed_ms = Math.max(0, performance.now() - trial.started);
    pending.corrections = trial.corrections;
    pending.row = {
      ...pending.row,
      ...meta,
      requests: trial.requests,
      request_errors: trial.errors,
      cache_hits: trial.cache_hits,
    };
    persist();
  }
  function event(kind, control = "", value = "") {
    if (!pending) return;
    pending.events.push({
      t_ms: Math.max(0, performance.now() - trial.started),
      kind,
      control: control.slice(0, 100),
      value: String(value).slice(0, 300),
    });
    if (pending.events.length >= 3000) {
      end("aborted", "선택 기록 3000개 한도에 도달했습니다.");
      return;
    }
    snapshot();
  }
  const fallback = document.createElement("button");
  fallback.id = "manualFallback";
  fallback.textContent = "직접 자모 입력으로 전환";
  document.getElementById("entry").after(fallback);
  fallback.onclick = () => {
    if (!active) return;
    document.getElementById("strategy").value = "jamo";
    changed();
    status("화면 자모 키로 직접 조합해 입력한 그대로 추가할 수 있습니다.");
  };
  const originalRender = render;
  render = function () {
    originalRender();
    for (const name of [
      "condition",
      "target",
      "context",
      "learning",
      "auto",
      "forget",
      "strategy",
    ])
      document.getElementById(name).disabled = true;
    document.getElementById("entry").readOnly = true;
    document.getElementById("wordMode").disabled = true;
    document.getElementById("sentenceMode").disabled = true;
    document.getElementById("burden").disabled = true;
    fallback.disabled =
      !active || document.getElementById("strategy").value === "jamo";
    document.getElementById("start").disabled = active || !!pending;
  };
  count = function () {}; // Real screen selections are counted once in the capturing listener below.
  memory = { word: [], sentence: [] };
  cache.clear();
  mode = "sentence";
  document.getElementById("target").value = step.item.target;
  document.getElementById("condition").value = step.condition;
  document.getElementById("strategy").value =
    step.condition === "direct" ? "jamo" : "initials";
  document.getElementById("context").value = run.settings.context;
  document.getElementById("learning").checked = false;
  document.getElementById("auto").checked = false;
  const originalStart = document.getElementById("start").onclick;
  document.getElementById("start").onclick = () => {
    originalStart();
    meta = {};
    pending = {
      row: {
        id: `${id}-${run.cursor}`,
        run_id: id,
        mode: "participant",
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
        mock: false,
      },
      started_at: Date.now(),
      elapsed_ms: 0,
      actions: 0,
      corrections: 0,
      output: "",
      events: [],
    };
    if (!persist()) return;
    deadline = setTimeout(
      () => end("timeout", "제한 시간에 도달했습니다."),
      run.settings.limit_s * 1000,
    );
    tick = setInterval(() => {
      if (active) {
        document.getElementById("time").textContent =
          ((performance.now() - trial.started) / 1000).toFixed(1) + "초";
        snapshot();
      }
    }, 1000);
    render();
    status(
      `${step.item.target} — 제한 시간 ${run.settings.limit_s}초. 화면 키로 입력하고 문장을 종료해주세요.`,
    );
  };
  document.addEventListener(
    "click",
    (e) => {
      const b = e.target.closest("button");
      if (
        !active ||
        !pending ||
        !b ||
        b.disabled ||
        !b.matches(
          ".key,#lookup,#cancel,#literal,#undo,#finish,#abort,#manualFallback,#candidates button,#related button",
        )
      )
        return;
      pending.actions++;
      trial.actions = pending.actions;
      document.getElementById("actions").textContent = trial.actions;
      event("click", b.id || b.className, b.textContent.trim());
      queueMicrotask(() => {
        if (active && pending) snapshot();
      });
    },
    true,
  );
  // Preserve candidate versions and request failures without adding the reference sentence to requests.
  const originalFetch = window.fetch.bind(window);
  window.fetch = async function (url, options) {
    if (String(url) !== "/predict" || !pending)
      return originalFetch(url, options);
    event("request", "predict", options?.body || "");
    try {
      const response = await originalFetch(url, options);
      if (response.ok) {
        const d = await response.clone().json();
        for (const k of [
          "request_id",
          "generator_model",
          "ranker_model",
          "pipeline_version",
          "generator_prompt_version",
          "ranker_prompt_version",
        ])
          if (typeof d[k] === "string") meta[k] = d[k];
        meta.warnings = (d.warnings || [])
          .filter((x) => typeof x === "string")
          .slice(0, 100);
        meta.candidates = (d.candidates || [])
          .filter((x) => typeof x.text === "string")
          .map((x) => x.text)
          .slice(0, 20);
        meta.mock =
          meta.mock ||
          !!run.environment.mock ||
          /mock/i.test(meta.generator_model || "");
        if (d.fallback && d.fallback !== "none") meta.fallback = d.fallback;
        event(
          "response",
          "predict",
          JSON.stringify({
            model: d.generator_model,
            pipeline: d.pipeline_version,
            fallback: d.fallback,
            candidates: meta.candidates,
          }),
        );
      } else event("request_error", "predict", String(response.status));
      return response;
    } catch (e) {
      event("request_error", "predict", e.name);
      throw e;
    }
  };
  function end(outcome, error = "") {
    if (!pending) return;
    clearTimeout(deadline);
    clearInterval(tick);
    cancel();
    const elapsed = performance.now() - trial.started;
    active = false;
    const record = {
      ...pending.row,
      ...meta,
      outcome,
      duration_ms: Math.max(0, elapsed),
      actions: pending.actions,
      corrections: trial.corrections,
      requests: trial.requests,
      request_errors: trial.errors,
      cache_hits: trial.cache_hits,
      output:
        sentence +
        (outcome !== "completed" && document.getElementById("entry").value
          ? " " + document.getElementById("entry").value
          : ""),
      events: pending.events,
      error,
    };
    try {
      const latest = JSON.parse(localStorage.getItem(KEY)),
        current = latest.runs.find((r) => r.id === id);
      if (current.cursor !== run.cursor)
        throw Error("실험 순서가 바뀌었습니다.");
      latest.rows = C.upsert(latest.rows, record);
      current.pending = null;
      current.cursor++;
      if (current.cursor === current.plan.length) current.status = "completed";
      localStorage.setItem(KEY, JSON.stringify(latest));
      pending = null;
      locked("기록을 저장했습니다. 다음 문장으로 이동합니다.");
      window.parent.postMessage(
        { type: "bci-experiment-trial", run_id: id, stop: stopping },
        location.origin,
      );
    } catch (e) {
      locked(
        "결과 저장에 실패했습니다. 이 화면을 유지하고 저장 공간을 확인해주세요. " +
          e.message,
      );
    }
  }
  const originalFinish = finish;
  finish = function () {
    if (!active) return;
    originalFinish();
    if (!active) end("completed");
  };
  document.getElementById("finish").onclick = finish;
  document.getElementById("abort").onclick = () =>
    end("aborted", "참가자가 시행을 중단했습니다.");
  window.addEventListener("message", (e) => {
    if (
      e.origin === location.origin &&
      e.source === window.parent &&
      e.data?.type === "bci-experiment-stop" &&
      e.data.run_id === id
    ) {
      stopping = true;
      end("aborted", "실험 진행자가 실험을 중단했습니다.");
    }
  });
  status(
    `관리형 실험 · ${run.cursor + 1}/${run.plan.length} · ${step.item.target} · 준비되면 새 문장 시작을 누르세요.`,
  );
  render();
})();
