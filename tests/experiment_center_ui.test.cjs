const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const C = require("../app/static/experiment/core.js");
const dataset = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "../app/static/experiment/sentences.json"),
    "utf8",
  ),
);
const KEY = "bci_experiment_center_v1";

test("JSON import preserves pending trials as interrupted and repeated imports do not duplicate records", async () => {
  const { browser, page, errors } = await setup((r) =>
    r.fulfill({ json: { candidates: [] } }),
  );
  try {
    const row = {
      id: "import-run-0",
      run_id: "import-run",
      mode: "candidate",
      condition: "fast",
      item_id: "S01",
      group: "short",
      target: "물 주세요",
      candidates: [],
      output: "",
    };
    const backup = {
      version: 1,
      dataset,
      runs: [
        {
          id: "import-run",
          created_at: "2026-12-01T00:00:00Z",
          settings: { mode: "candidate" },
          plan: [],
          cursor: 0,
          status: "running",
          pending: { row, elapsed_ms: 120, actions: 2, events: [] },
        },
      ],
      rows: [],
    };
    const file = {
      name: "backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(backup)),
    };
    await page.locator("#importFile").setInputFiles(file);
    await page.waitForFunction(
      (k) => JSON.parse(localStorage.getItem(k)).rows.length === 1,
      KEY,
    );
    let s = await state(page);
    assert.equal(s.rows[0].outcome, "interrupted");
    assert.equal(s.rows[0].duration_ms, 120);
    assert.equal(s.runs[0].status, "archived");
    await page.locator("#importFile").setInputFiles(file);
    await page.waitForFunction(
      () => document.getElementById("importFile").value === "",
    );
    s = await state(page);
    assert.equal(s.rows.length, 1);
    assert.equal(s.runs.length, 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
async function setup(predict) {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.BCI_TEST_BROWSER
      ? { executablePath: process.env.BCI_TEST_BROWSER }
      : {}),
  });
  const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p === "/predict") return predict(route);
    if (p === "/speller/experiment/config")
      return route.fulfill({
        json: {
          mock: false,
          generator_model: "test-model",
          release: "test",
          asset_hashes: {},
        },
      });
    let name =
      p === "/speller/experiment"
        ? "experiment/index.html"
        : p === "/speller/research"
          ? "research_speller.html"
          : p.startsWith("/speller/experiment/")
            ? "experiment/" + p.split("/").pop()
            : null;
    if (name) {
      const body = fs.readFileSync(path.join(__dirname, "../app/static", name));
      return route.fulfill({
        body,
        contentType: name.endsWith(".js")
          ? "text/javascript"
          : name.endsWith(".json")
            ? "application/json"
            : name.endsWith(".css")
              ? "text/css"
              : "text/html",
      });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("http://bci.test/speller/experiment");
  await page.waitForFunction(() => !document.getElementById("start").disabled);
  return { browser, page, errors };
}
async function state(page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
}
async function singleDataset(page) {
  await page.locator("#datasetFile").setInputFiles({
    name: "one.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ ...dataset, items: [dataset.items[0]] }),
    ),
  });
  await page.waitForFunction(
    () => document.querySelectorAll("#sentences tr").length === 1,
  );
}

test("one click runs all 30 texts under both conditions, without target leakage; reports exact denominators", async () => {
  const bodies = [];
  const { browser, page, errors } = await setup((route) => {
    const body = route.request().postDataJSON();
    bodies.push(body);
    const item = dataset.items.find(
      (i) => C.initials(i.target) === body.bci_input,
    );
    return route.fulfill({
      json: {
        candidates: [
          {
            text: body.latency_strategy === "fast" ? item.target : "다른 문장",
          },
        ],
        generator_model: "test-model",
        fallback: "none",
        pipeline_version: "test-v1",
      },
    });
  });
  try {
    await page.locator("#start").click();
    await page.waitForFunction(
      (k) =>
        JSON.parse(localStorage.getItem(k)).runs[0]?.status === "completed",
      KEY,
    );
    const s = await state(page);
    assert.equal(s.rows.length, 60);
    assert.equal(new Set(s.rows.map((r) => r.item_id)).size, 30);
    assert.equal(bodies.length, 60);
    assert.ok(
      bodies.every(
        (b) =>
          !("target" in b) &&
          b.recent_context.length === 0 &&
          !/[가-힣]/.test(b.bci_input),
      ),
    );
    const summary = C.summarize(s.rows);
    assert.equal(summary.length, 6);
    assert.ok(
      summary.every(
        (s) => s.n === 10 && s.hit3 === (s.condition === "fast" ? 1 : 0),
      ),
    );
    assert.equal(await page.locator("#accuracyChart svg").count(), 1);
    assert.equal(await page.locator("#raw tr").count(), 60);
    assert.deepEqual(errors, []);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
  } finally {
    await browser.close();
  }
});

test("cancellation is a failed trial; resume runs remaining steps once; refresh preserves an interrupted trial", async () => {
  let first = true;
  const { browser, page } = await setup((route) => {
    if (first) {
      first = false;
      return;
    }
    return route.fulfill({ json: { candidates: [], fallback: "none" } });
  });
  try {
    await singleDataset(page);
    await page.locator("#start").click();
    await page.waitForFunction(
      (k) => !!JSON.parse(localStorage.getItem(k)).runs[0]?.pending,
      KEY,
    );
    await page.locator("#stop").click();
    await page.waitForFunction(
      (k) => JSON.parse(localStorage.getItem(k)).rows.length === 1,
      KEY,
    );
    assert.equal((await state(page)).rows[0].outcome, "cancelled");
    await page.locator("#resume").click();
    await page.waitForFunction(
      (k) => JSON.parse(localStorage.getItem(k)).runs[0].status === "completed",
      KEY,
    );
    let s = await state(page);
    assert.equal(s.rows.length, 2);
    assert.equal(new Set(s.rows.map((r) => r.id)).size, 2);
    await page.evaluate((k) => {
      const s = JSON.parse(localStorage.getItem(k)),
        run = s.runs[0];
      run.cursor = 1;
      run.status = "running";
      s.rows = s.rows.slice(0, 1);
      run.pending = {
        row: { ...s.rows[0], id: run.id + "-1", condition: "balanced" },
        started_at: Date.now() - 100000,
        elapsed_ms: 120,
        output: "",
      };
      localStorage.setItem(k, JSON.stringify(s));
    }, KEY);
    await page.reload();
    await page.waitForFunction(
      () => !document.getElementById("start").disabled,
    );
    s = await state(page);
    assert.equal(s.rows[1].outcome, "interrupted");
    assert.equal(s.rows[1].duration_ms, 120);
    assert.equal(
      C.summarize(s.rows).reduce((n, s) => n + s.n, 0),
      2,
    );
  } finally {
    await browser.close();
  }
});

test("guided participant task fixes its target and logs actual screen selections once, including finish", async () => {
  const { browser, page, errors } = await setup((route) =>
    route.fulfill({ json: { candidates: [] } }),
  );
  try {
    await singleDataset(page);
    await page.locator("#mode").selectOption("participant");
    await page.locator("[name=condition][value=fast]").uncheck();
    await page.locator("[name=condition][value=balanced]").uncheck();
    await page.locator("[name=condition][value=direct]").check();
    await page.locator("#person").fill("P01");
    await page.locator("#start").click();
    const frame = page.frameLocator("#runner");
    await frame.locator("#start").click();
    assert.equal(await frame.locator("#target").isDisabled(), true);
    assert.equal(await frame.locator("#entry").getAttribute("readonly"), "");
    for (const key of [
      "ㅁ",
      "ㅜ",
      "ㄹ",
      "공백",
      "ㅈ",
      "ㅜ",
      "ㅅ",
      "ㅔ",
      "ㅇ",
      "ㅛ",
    ])
      await frame.getByRole("button", { name: key, exact: true }).click();
    assert.equal(await frame.locator("#entry").inputValue(), "물 주세요");
    await frame.locator("#literal").click();
    await frame.locator("#finish").click();
    await page.waitForFunction(
      (k) => JSON.parse(localStorage.getItem(k)).runs[0].status === "completed",
      KEY,
    );
    const s = await state(page);
    assert.equal(s.rows.length, 1);
    assert.equal(s.rows[0].output, "물 주세요");
    assert.equal(s.rows[0].actions, 12);
    assert.equal(s.rows[0].events.filter((e) => e.kind === "click").length, 12);
    assert.equal(C.summarize(s.rows)[0].completion_rate, 1);
    assert.equal(C.summarize(s.rows)[0].mean_cer, 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("participant deadline records a failed trial and preserves incomplete screen input", async () => {
  const { browser, page, errors } = await setup((route) =>
    route.fulfill({ json: { candidates: [] } }),
  );
  try {
    await page.clock.install();
    await singleDataset(page);
    await page.locator("#mode").selectOption("participant");
    await page.locator("[name=condition][value=fast]").uncheck();
    await page.locator("[name=condition][value=balanced]").uncheck();
    await page.locator("[name=condition][value=direct]").check();
    await page.locator("#person").fill("P02");
    await page.locator("#limit").fill("10");
    await page.locator("#start").click();
    const frame = page.frameLocator("#runner");
    await frame.locator("#start").click();
    await frame.getByRole("button", { name: "ㅁ", exact: true }).click();
    await page.clock.fastForward(11000);
    await page.waitForFunction(
      (k) => JSON.parse(localStorage.getItem(k)).runs[0].status === "completed",
      KEY,
    );
    const s = await state(page);
    assert.equal(s.rows[0].outcome, "timeout");
    assert.equal(s.rows[0].actions, 1);
    assert.ok(s.rows[0].output.includes("ㅁ"));
    assert.equal(C.summarize(s.rows)[0].completion_rate, 0);
    assert.equal(C.summarize(s.rows)[0].median_time, null);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
