/* 자동 실험 화면 검증(mock 서버에서): 자동 파일럿(Direct·Auto·Initial·Hybrid)의 측정 일치, 재개 중복 제거, mock 전체실행 잠금, 수동=자동 일치, 실험 3 문맥 누출 거부.
   실행: EXPERIMENT_ADMIN_TOKEN=secret BASE=http://localhost:8767 node tests/bench_ui.test.cjs */
const { chromium } = require('playwright'); const A = require('../app/static/bench_agent.js');
const BASE = process.env.BASE || 'http://localhost:8767'; let bad = 0; const ok = (c, m) => { if (!c) { bad++; console.log('FAIL', m); } else console.log('ok  ', m); };
(async () => { const b = await chromium.launch(); const open = async () => { const p = await b.newPage({ viewport: { width: 1500, height: 1000 } }); p.on('dialog', d => d.accept()); p.on('pageerror', e => { bad++; console.log('ERR', e.message); });
    await p.goto(BASE + '/experiment/bench'); await p.waitForFunction(() => SENT.length === 30 && HEALTH.release); await p.fill('#tok', 'secret'); await p.dispatchEvent('#tok', 'change'); return p; };
  const runPilot = async (p, exp, run, n = 3) => { await p.fill('#run', run); await p.selectOption('#exp', exp); await p.fill('#pn', String(n)); await p.click('#pilot'); await p.waitForFunction(() => !running && ROWS.length > 0, null, { timeout: 240000 }); await p.waitForTimeout(300); };
  // 1) 실험 1 자동 파일럿
  let p = await open(); await runPilot(p, '1', 'U1'); let rows = await p.evaluate(() => ROWS);
  ok(rows.length === 9 && rows.every(r => r.pilot && r.verify.ok), `실험1 파일럿 9시행 · 검증 전부 일치 (${rows.filter(r => r.verify.ok).length}/9)`);
  ok(rows.filter(r => /Direct|AutoToggle/.test(r.speller)).every(r => r.status === 'submitted' && r.success && r.selection_count === r.select_events && r.select_events === r.agent_actions && r.agent_actions === r.plan_keys), 'Direct/AutoToggle: 성공 · 선택 수 = 이벤트 수 = 에이전트 동작 = 계획 키 수');
  ok(rows.every(r => r.experiment === (r.speller === 'Direct' ? '1' : '1,2')), 'experiment 필드: Direct=1, Initial/Auto=1,2');
  ok(rows.every(r => r.mock === true) && await p.evaluate(() => PEND.length === 0), 'mock 서버: 시행에 mock 표시 · 서버로 보내지 않음');
  ok(await p.$eval('#full', e => e.disabled), 'mock 에서는 전체 실행 잠김');
  const gl = rows.find(r => r.speller === 'AutoToggle'); ok(Math.abs(gl.estimated_bci_sec - (gl.selection_count * 3 + gl.ai_wait_sec)) < 1e-6, '예상 BCI 시간 = 선택 수 × 3초 + AI 대기');
  const n0 = rows.length; await runPilot(p, '1', 'U1'); ok((await p.evaluate(() => ROWS.length)) === n0, '같은 run_id 재실행: 완료 시행 건너뜀(중복 없음)');
  // 2) 실험 2(Hybrid) 자동 파일럿
  await p.click('#clr'); await runPilot(p, '2', 'U2'); rows = await p.evaluate(() => ROWS);
  ok(rows.some(r => r.speller === 'Hybrid') && rows.filter(r => r.speller === 'Hybrid').every(r => r.verify.ok && r.api_errors === 0), 'Hybrid 파일럿: 검증 일치 · API 오류 없음 (없음 복구 요청 포함)');
  // 3) 수동 모드 = 자동 계획과 같은 선택 수
  await p.click('#clr'); await p.fill('#run', 'U3'); await p.selectOption('#exp', '1'); await p.selectOption('#mode', 'manual'); await p.evaluate(() => document.querySelectorAll('.cc').forEach(x => x.checked = x.value === 'AutoToggle')); await p.fill('#pn', '3'); await p.click('#pilot');
  for (let i = 0; i < 3; i++) { await p.waitForFunction(() => cur && cur.log && cur.snap, null, { timeout: 30000 }); const tgt = await p.evaluate(() => cur.it.s.target); const fr = p.frames().find(f => /speller/.test(f.url()));
    for (const k of A.autoKeys(tgt)) { await fr.click(`#keyboard .key[data-t="${k.t}"][data-v="${k.v}"]`); await p.waitForTimeout(170); } await p.waitForFunction(n => ROWS.length > n, i, { timeout: 30000 }); }
  await p.waitForFunction(() => !running); rows = await p.evaluate(() => ROWS);
  console.log(JSON.stringify(rows.map(r=>({m:r.mode,s:r.success,st:r.status,sel:r.selection_count,pk:A.autoKeys(r.target).length,v:r.verify,o:r.output,n:r.note})))); ok(rows.length === 3 && rows.every(r => r.mode === 'manual' && r.success && r.selection_count === A.autoKeys(r.target).length && r.verify.ok), '수동 입력 3문장: 성공 · 선택 수 = 자동 계획 키 수');
  // 4) 실험 3 문맥 누출 거부
  await p.selectOption('#exp', '3'); await p.fill('#ctxjson', JSON.stringify([{ sentence_id: 'S01', conversation: [{ who: 'partner', text: '물 주세요 라고 하세요' }], situation: 'meal' }])); await p.dispatchEvent('#ctxjson', 'change');
  ok(/거부/.test(await p.textContent('#selst')), '실험 3: 정답 문구가 들어간 문맥은 거부');
  // 5) 서버 저장 경로: 화면의 mock 표시만 끄고(이 서버는 임시 DB·mock 추천기이므로 값은 시험용) 파일럿 → 게이트 → 전체 실행 → 서버 저장·Excel
  await p.click('#clr'); await p.evaluate(() => { HEALTH.mock_mode = false; }); await p.fill('#run', 'U5'); await p.selectOption('#mode', 'auto'); await p.selectOption('#exp', '1'); await p.fill('#pn', '3');
  await p.evaluate(() => document.querySelectorAll('.cc').forEach(x => x.checked = x.value !== 'Initial')); await p.click('#pilot'); await p.waitForFunction(() => !running && ROWS.length === 6, null, { timeout: 240000 });
  await p.waitForFunction(() => PEND.length === 0, null, { timeout: 20000 }); const srv = await p.evaluate(async () => (await (await fetch('/experiment/bench/data?run=U5', { headers: hdr() })).json()));
  ok(srv.trials.length === 6 && srv.events.length > 100 && srv.trials.every(t => t.pilot), '서버 저장: 시행 6건·이벤트 전부 저장(파일럿 표시)');
  ok(await p.$eval('#full', e => e.disabled), '체크 전에는 전체 실행 잠김'); await p.check('#okcost'); await p.dispatchEvent('#okcost', 'change');
  ok(!(await p.$eval('#full', e => e.disabled)), '파일럿 검증 통과 + 확인 체크 후 전체 실행 열림');
  await p.evaluate(() => document.querySelectorAll('.sc').forEach((x, i) => x.checked = i < 2)); await p.click('#full'); await p.waitForFunction(() => !running && ROWS.length === 10, null, { timeout: 240000 });
  rows = await p.evaluate(() => ROWS.filter(r => !r.pilot)); ok(rows.length === 4 && rows.every(r => !r.pilot && r.run_id === 'U5' && r.verify.ok), '전체 실행 4시행(2문장×2방식) 완료 · 파일럿과 구분');
  const x = await p.evaluate(async () => { const r = await fetch('/experiment/bench/build/benchmark_results.xlsx', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: 'secret', data: JSON.stringify(data(ROWS)) }) }); return [r.status, (await r.arrayBuffer()).byteLength]; });
  ok(x[0] === 200 && x[1] > 3000, 'Excel 다운로드(관리자)'); ok((await p.$$('#figs svg')).length >= 4, 'Figure 자동 생성(실험 1 지표 4종)');
  // 6) 실험 3: 실험 1·2 결과에서 문장 선정 → 문맥 업로드 → 승인 → Hybrid × 문맥 4조건. 요청 본문에 문맥은 들어가고 정답 문구는 절대 들어가지 않는다.
  const bodies = []; p.on('request', r => { if (r.method() === 'POST' && /\/(predict|choose|session)/.test(r.url())) bodies.push(r.postData() || ''); });
  const ids = await p.evaluate(() => [...new Set(ROWS.filter(r => !r.pilot).map(r => r.sentence_id))]); const tg = await p.evaluate(i => i.map(x => SENT.find(s => s.sentence_id === x).target), ids);
  await p.selectOption('#exp', '3'); await p.fill('#ctxjson', JSON.stringify(ids.map(i => ({ sentence_id: i, conversation: [{ who: 'partner', text: '오늘 컨디션은 어떠세요 ' + i }], situation: 'home' })))); await p.dispatchEvent('#ctxjson', 'change');
  await p.click('#selBtn'); const items = await p.evaluate(() => SEL3.items); ok(items.length === ids.length && items.every(x => /failed|high_burden/.test(x.group)), `실험 3 선정: 실험 1·2 결과의 ${items.length}문장 (분류 기록)`);
  await p.click('#apprBtn'); await p.waitForFunction(() => SEL3.appr); await p.fill('#run', 'U6'); await p.fill('#pn', '3'); await p.click('#pilot'); await p.waitForFunction(() => !running && ROWS.some(r => r.experiment === '3'), null, { timeout: 280000 });
  rows = await p.evaluate(() => ROWS.filter(r => r.experiment === '3')); ok(rows.length === items.length * 4 && rows.every(r => r.speller === 'Hybrid' && r.verify.ok), `실험 3 파일럿: Hybrid × 4 문맥조건 ${rows.length}시행 · 검증 일치`);
  ok(bodies.length > 0 && bodies.every(b => !tg.some(t => b.includes(t))), '요청 본문 어디에도 목표 문장 없음(' + bodies.length + '건)');
  ok(bodies.some(b => b.includes('오늘 컨디션은 어떠세요')), '대화 문맥은 전달됨'); ok(rows.filter(r => r.context_condition === 'None').length > 0, 'context_condition 기록(None/Conversation/Situation/Both)');
  await b.close(); console.log(bad ? `bench_ui: ${bad} 실패` : 'bench_ui: 전부 통과'); process.exit(bad ? 1 : 0); })();
