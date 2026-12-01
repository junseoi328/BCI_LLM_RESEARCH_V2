// 실험 모드(?exp=1) 훅: 조건별 기능 분리, 시드 재현, intended/decoded 기록. /speller 를 부모 없이 직접 연다(parent===window).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const HTML = fs.readFileSync(path.join(__dirname, '../app/static/bci_speller.html'), 'utf8').replace('__DICT_V__', 'x');
const launch = () => chromium.launch({});

async function open(browser, cfg) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', r => r.fulfill(new URL(r.request().url()).pathname === '/speller'
    ? { contentType: 'text/html', body: HTML } : { json: { status: 'healthy' } }));
  await page.goto('http://bci.test/speller?exp=1');
  await page.evaluate(() => { window.got = []; addEventListener('message', e => { if (e.data && e.data.kind) got.push(e.data); }); });
  await page.evaluate(c => postMessage({ exp: 1, type: 'start', cfg: c }, location.origin),
    { accuracy: 1, selectionMs: 0, seed: 7, errModel: 'neighbour', participant_id: 'T1', trial_id: 'X-m1', partner: 'family', situation: 'general', ...cfg });
  await page.waitForFunction(() => got.some(m => m.kind === 'ready'));
  return { page, errors };
}
const events = page => page.evaluate(() => got.filter(m => m.kind === 'event').map(m => m.data));

test('조건 A: Auto Toggle 키보드, 후보·학습 없음', { timeout: 60000 }, async () => {
  const b = await launch();
  try {
    const { page, errors } = await open(b, { cond: 'A' });
    assert.equal(await page.evaluate(() => spellerType), 'auto');
    await page.click('#keyboard .key[data-v="ㅁ"]'); await page.click('#keyboard .key[data-v="ㅜ"]'); await page.click('#keyboard .key[data-v="ㄹ"]');
    await page.waitForFunction(() => expOutput() === '' && state.spelled[0] === '물');
    assert.equal(await page.evaluate(() => slots.length), 0, 'A 는 후보 없음');
    await page.waitForFunction(() => got.filter(m => m.kind === 'event').length >= 3);
    const ev = await events(page);
    assert.equal(ev.length, 3);
    assert.deepEqual(ev.map(e => e.intended.v), ['ㅁ', 'ㅜ', 'ㄹ']);
    assert.ok(ev.every(e => e.misdecode === 0 && e.decoded.v === e.intended.v));
    assert.ok(ev.every((e, i) => i === 0 || e.seq > ev[i - 1].seq && e.t_ms >= ev[i - 1].t_ms), '순번·시각은 증가(후보 기록과 한 순번을 공유)');
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});

test('조건 B: 초성열 + LLM 후보만 — 없음 키·로컬 사전 없음', { timeout: 60000 }, async () => {
  const b = await launch();
  try {
    const { page } = await open(b, { cond: 'B' });
    assert.equal(await page.evaluate(() => spellerType), 'cho');
    assert.equal(await page.locator('#keyboard .key[data-v="none"]').isVisible(), false);
    await page.click('#keyboard .key[data-v="ㅁ"]'); await page.click('#keyboard .key[data-v="ㅈ"]');
    assert.deepEqual(await page.evaluate(() => [localWords(5).length, localPhrases(5).length, slots.length]), [0, 0, 0], 'LLM 응답 전에는 후보가 없다');
  } finally { await b.close(); }
});

test('Pseudo-online: 같은 시드는 같은 오판독, 정확도 100%는 오판독 0', { timeout: 90000 }, async () => {
  const b = await launch();
  try {
    const keys = ['ㅁ', 'ㅈ', 'ㅂ', 'ㅅ', 'ㄱ', 'ㄴ', 'ㅇ', 'ㅎ', 'ㄷ', 'ㅊ', 'ㅍ', 'ㅌ'];
    const run = async cfg => {
      const { page } = await open(b, { cond: 'B', ...cfg });
      for (const k of keys) { await page.click(`#keyboard .key[data-v="${k}"]`).catch(() => {}); await page.waitForTimeout(40); await page.evaluate(() => { state.initials = ''; renderBuffer(); }); }
      await page.waitForTimeout(400);
      return (await events(page)).map(e => `${e.intended.v}>${e.decoded.v}:${e.misdecode}`);
    };
    const a = await run({ accuracy: 0.5, seed: 11 }), a2 = await run({ accuracy: 0.5, seed: 11 }), c = await run({ accuracy: 1 });
    assert.deepEqual(a, a2, '같은 시드 → 같은 선택·오판독');
    assert.ok(a.some(x => x.endsWith(':1')), '50% 에서는 오판독이 생긴다');
    assert.ok(a.filter(x => x.endsWith(':1')).every(x => x.split('>')[0] !== x.split('>')[1].split(':')[0]), '오판독은 다른 키');
    assert.ok(c.every(x => x.endsWith(':0')), '100% 는 오판독 없음');
  } finally { await b.close(); }
});

test('조건 D: 두벌식 자모 직접 입력 — 겹모음·겹받침·받침 이동·삭제, 후보 없음', { timeout: 60000 }, async () => {
  const b = await launch();
  try {
    const { page, errors } = await open(b, { cond: 'D' });
    const press = async seq => { for (const v of seq) { await page.click(`#keyboard .key[data-v="${v}"]`); } };
    const want = async v => { await page.waitForFunction(x => expOutput() === x, v, { timeout: 3000 }).catch(() => {}); return page.evaluate(() => expOutput()); };
    await press(['ㅁ', 'ㅜ', 'ㄹ', 'space', 'ㅈ', 'ㅗ', 'ㅁ']); assert.equal(await want('물 좀'), '물 좀');
    await press(['space', 'ㅇ', 'ㅗ', 'ㅏ']); assert.equal(await want('물 좀 와'), '물 좀 와');            // 겹모음 ㅗ+ㅏ
    await press(['space', 'ㄷ', 'ㅏ', 'ㄹ', 'ㄱ']); assert.equal(await want('물 좀 와 닭'), '물 좀 와 닭');     // 겹받침 ㄹ+ㄱ
    await press(['ㅇ', 'ㅣ']); assert.equal(await want('물 좀 와 닭이'), '물 좀 와 닭이');                          // 받침 ㄱ 이 다음 글자 초성으로 이동
    await press(['back']); assert.equal(await want('물 좀 와 닭ㅇ'), '물 좀 와 닭ㅇ');   // 지우기는 자모 하나씩
    await press(['back', 'space', 'ㄱ', 'ㅏ', 'ㅇ', 'ㅓ']); assert.equal(await want('물 좀 와 닭 가어'), '물 좀 와 닭 가어');
    assert.equal(await page.evaluate(() => slots.length), 0, 'D 는 후보 없음');
    assert.deepEqual(errors, []);
  } finally { await b.close(); }
});
