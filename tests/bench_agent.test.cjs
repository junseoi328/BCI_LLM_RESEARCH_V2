/* 자동 실험 에이전트 검증: 30문장 × Direct/AutoToggle — 키열을 실제 키 클릭으로 재생해 출력==목표, 선택 횟수==계획 키 수 확인.
   실행: BASE=http://localhost:8000 node tests/bench_agent.test.cjs */
const { chromium } = require('playwright'); const fs = require('fs'); const A = require('../app/static/bench_agent.js');
const BASE = process.env.BASE || 'http://localhost:8767', S = JSON.parse(fs.readFileSync(__dirname + '/../app/static/bench_sentences.json', 'utf8'));
(async () => { const b = await chromium.launch(); let bad = 0, n = 0;
  for (const cond of ['D', 'A']) { const p = await b.newPage({ viewport: { width: 1920, height: 1080 } }); p.on('pageerror', e => { console.log('ERR', e.message); bad++; });
    await p.goto(BASE + '/speller?exp=1&bench=1'); await p.evaluate(() => { window.got = []; addEventListener('message', e => { if (e.data && e.data.kind) got.push(e.data); }); });
    const act = (t, v) => p.evaluate(([t, v]) => new Promise(r => { const id = Math.random(); const h = e => { if (e.data && e.data.kind === 'ack' && e.data.data.id === id) { removeEventListener('message', h); r(e.data.data); } }; addEventListener('message', h); postMessage({ exp: 1, type: 'act', id, act: { t, v } }, location.origin); }), [t, v]);
    for (const s of S.slice(0, +(process.env.N||30))) { await p.evaluate(() => { got.length = 0; });
      await p.evaluate(c => postMessage({ exp: 1, type: 'start', cfg: c }, location.origin), { cond, bench: 1, accuracy: 1, selectionMs: 0, seed: 1, errModel: 'neighbour', participant_id: 'T', trial_id: 'x' + s.sentence_id + cond, partner: 'family', situation: 'general' });
      await p.waitForFunction(() => got.some(m => m.kind === 'ready'));
      const keys = cond === 'D' ? A.directKeys(s.target) : A.autoKeys(s.target); let fail = null;
      for (const k of keys) { const a = await act(k.t, k.v); if (!a.ok) { fail = `${k.t}:${k.v} ${a.err}`; break; } }
      const snap = await p.evaluate(() => benchSnap()), ev = await p.evaluate(() => got.filter(m => m.kind === 'event').length);
      const ok = !fail && A.nrm(snap.out) === A.nrm(s.target) && ev === keys.length; n++;
      if (!ok) { bad++; console.log('FAIL', cond, s.sentence_id, s.target, '->', snap.out, fail || '', 'events', ev, 'keys', keys.length); } }
    await p.close(); }
  console.log(`bench_agent: ${n - bad}/${n} OK`); await b.close(); process.exit(bad ? 1 : 0); })();
