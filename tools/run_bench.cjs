/* 원격 자동 실험 실행기 — 연구자 화면(/experiment/bench)을 헤드리스 브라우저로 그대로 조작한다(같은 에이전트·같은 측정·같은 저장).
   GitHub Actions(.github/workflows/bench.yml)나 아무 PC에서:
     BASE=https://esimjeonsim-bci-speller.onrender.com TOKEN=… EXP=1 RUN=R1217 MODE=pilot node tools/run_bench.cjs
   MODE=pilot : 파일럿(PILOT_N 문장)만 돌리고 검증표·예상 호출 수를 낸다.
   MODE=full  : 파일럿 → 검증 통과 시에만 전체. MAX_CALLS(연구자가 승인한 전체 호출 상한) 필수 — 예상 호출이 넘으면 시작하지 않는다.
   그 밖: REPEAT(1) PILOT_N(3) CONDS(쉼표, 기본 전부) SENTENCES(쉼표 ID, 기본 30문장) SEL_SEC(3) AI_EVERY(2) PRICE(원/호출) CTX_FILE(실험 3 문맥 JSON) OUT(bench_out)
   결과: OUT/results.json(이 run_id 의 서버 저장분 전체) · OUT/summary.md · 종료 코드(0 성공, 1 실패·잠김). */
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path');
const E = process.env, BASE = (E.BASE || 'https://esimjeonsim-bci-speller.onrender.com').replace(/\/$/, ''), OUT = E.OUT || 'bench_out';
const need = k => { if (!E[k]) { console.error(`환경 변수 ${k} 가 필요합니다`); process.exit(1); } return E[k]; };
const TOKEN = need('TOKEN'), RUN = need('RUN'), EXP = E.EXP || '1', MODE = E.MODE || 'pilot';
if (!/^[A-Za-z0-9_.-]{1,38}$/.test(RUN)) { console.error('RUN 은 영문·숫자·_.- 38자 이내'); process.exit(1); }
if (MODE === 'full' && !+E.MAX_CALLS) { console.error('MODE=full 에는 MAX_CALLS(승인한 전체 호출 상한)가 필요합니다'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
const md = []; const say = s => { console.log(s); md.push(s); };
const fail = s => { say(`\n**중단:** ${s}`); fs.writeFileSync(path.join(OUT, 'summary.md'), md.join('\n')); process.exit(1); };

(async () => {
  // 1) 서버 깨우기(무료 인스턴스는 첫 요청에 수십 초)
  let H = null;
  for (let i = 0; i < 6 && !H; i++) { try { const r = await fetch(BASE + '/health', { signal: AbortSignal.timeout(90000) }); if (r.ok) H = await r.json(); } catch (e) { console.log('서버 깨우는 중…', e.message); } }
  if (!H) fail('서버 /health 응답 없음');
  say(`# 자동 실험 ${RUN} · 실험 ${EXP} · ${MODE}\n\n- 서버 ${BASE} · v${H.release} · 추천 모델 ${H.generator_model} (${H.generator_prompt_version || ''})${H.mock_mode ? ' · **mock 모드(실제 LLM 아님)**' : ''}`);
  if (H.mock_mode && MODE === 'full') fail('mock 서버에서는 전체 실행을 하지 않습니다');

  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 } });
  p.on('pageerror', e => console.log('페이지 오류:', e.message)); p.on('dialog', d => d.dismiss());
  await p.goto(BASE + '/experiment/bench', { timeout: 120000 }); await p.waitForFunction(() => typeof SENT !== 'undefined' && SENT.length > 0 && HEALTH.release, null, { timeout: 120000 });
  await p.fill('#tok', TOKEN); await p.dispatchEvent('#tok', 'change'); await p.waitForFunction(() => /인증됨|맞지|설정되지/.test(document.querySelector('#tokst').textContent), null, { timeout: 60000 });
  if (!/인증됨/.test(await p.textContent('#tokst'))) fail('연구자 토큰 인증 실패(' + (await p.textContent('#tokst')) + ')');
  await p.fill('#run', RUN); await p.dispatchEvent('#run', 'change'); await p.selectOption('#exp', EXP); await p.selectOption('#mode', 'auto');
  for (const [id, v] of [['rep', E.REPEAT], ['pn', E.PILOT_N], ['selsec', E.SEL_SEC], ['aiev', E.AI_EVERY], ['price', E.PRICE], ['tcap', E.MAX_CALLS]]) if (v) await p.fill('#' + id, String(v));
  await p.evaluate(() => loadServer());                                           // 이 run_id 의 서버 기록(재개·실험 3 선정용)
  if (EXP === '3') {
    if (E.CTX_FILE) { await p.fill('#ctxjson', fs.readFileSync(E.CTX_FILE, 'utf8')); await p.dispatchEvent('#ctxjson', 'change'); }
    await p.click('#selBtn'); if (!(await p.$eval('#apprBtn', e => e.disabled))) await p.click('#apprBtn');
    const st = await p.evaluate(() => ({ appr: !!(SEL3 && SEL3.appr), n: SEL3 ? SEL3.items.length : 0, msg: document.querySelector('#selst').textContent }));
    say(`- 실험 3 선정: ${st.n}문장 · ${st.msg}`); if (!st.appr) fail('실험 3 문장이 승인되지 않았습니다(같은 run_id 의 실험 1·2 결과와 CTX_FILE 문맥이 필요)');
  }
  if (E.CONDS) await p.evaluate(c => document.querySelectorAll('.cc').forEach(x => x.checked = c.includes(x.value)), E.CONDS.split(','));
  if (E.SENTENCES) await p.evaluate(c => document.querySelectorAll('.sc').forEach(x => x.checked = c.includes(x.value)), E.SENTENCES.split(','));
  const conds = await p.evaluate(() => chosenConds()), nS = await p.evaluate(() => chosenSents().length);
  say(`- 입력 방식 ${conds.join(', ')} · 문장 ${nS} · 반복 ${E.REPEAT || 1}`);

  const watch = setInterval(async () => { try { console.log(await p.textContent('#prog'), '|', await p.textContent('#err')); } catch (e) {} }, 30000);
  const waitRun = ms => p.waitForFunction(() => !running, null, { timeout: ms, polling: 1000 });
  // 2) 파일럿
  await p.click('#pilot'); await p.waitForTimeout(500); await waitRun(60 * 60000);
  const pil = await p.evaluate(() => ({ P: PILOT, rows: ROWS.filter(r => r.pilot && r.run_id === val('run') + '-p').map(r => ({ id: r.trial_id, st: r.status, ok: r.success, sel: r.selection_count, ev: r.select_events, ag: r.agent_actions, el: r.elapsed_sec, w: r.ai_wait_sec, bci: r.estimated_bci_sec, api: r.api_calls, v: r.verify })) }));
  say(`\n## 파일럿 검증 (${pil.rows.length}시행)\n\n| 시행 | 상태 | 선택 | 이벤트 | 에이전트 | 경과(s) | AI 대기(s) | 예상 BCI(s) | API | 검증 |\n|---|---|---|---|---|---|---|---|---|---|`);
  pil.rows.forEach(r => say(`| ${r.id} | ${r.st}${r.ok ? ' ✓' : ''} | ${r.sel} | ${r.ev ?? ''} | ${r.ag ?? ''} | ${(+r.el).toFixed(2)} | ${(+r.w).toFixed(2)} | ${(+r.bci).toFixed(1)} | ${r.api} | ${r.v.ok ? '일치' : r.v.notes.join('; ')} |`));
  await p.check('#okcost'); await p.dispatchEvent('#okcost', 'change');
  const gate = (await p.textContent('#gate')).replace(/\s+/g, ' '); say(`\n- 게이트: ${gate}`);
  if (!pil.P || !pil.P.okv) fail('파일럿 검증 미통과 — 위 표의 검증 열을 확인하세요');

  // 3) 전체
  if (MODE === 'full') {
    const est = +((gate.match(/예상 추천 호출 약 (\d+)/) || [])[1] || 0);
    if (est > +E.MAX_CALLS) fail(`예상 호출 ${est}회가 승인 상한 MAX_CALLS=${E.MAX_CALLS} 를 넘습니다`);
    if (await p.$eval('#full', e => e.disabled)) fail('전체 실행이 잠겨 있습니다: ' + gate);
    await p.click('#full'); await p.waitForTimeout(500); await waitRun(330 * 60000);
    say(`\n## 전체 실행\n\n- ${await p.textContent('#prog')}${(await p.textContent('#err')) ? ' · ' + (await p.textContent('#err')) : ''}`);
  }
  clearInterval(watch);
  await p.waitForFunction(() => PEND.length === 0, null, { timeout: 120000 }).catch(() => say('- **경고:** 서버 전송 대기분이 남았습니다(같은 run_id 로 다시 돌리면 이어서 저장)'));
  // 4) 이 run_id 의 서버 저장분 내려받기 → 워크플로가 tools/export_results.py 로 XLSX·Figure 생성
  const res = await p.evaluate(async run => (await fetch('/experiment/bench/data?run=' + encodeURIComponent(run), { headers: hdr() })).json(), RUN);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(res));
  const bad = res.trials.filter(t => t.verify_ok === false).length;
  say(`- 서버 저장: 시행 ${res.trials.length} · 이벤트 ${res.events.length} · API 호출 ${res.api.length}${bad ? ` · 검증 불일치 ${bad}` : ''}`);
  fs.writeFileSync(path.join(OUT, 'summary.md'), md.join('\n')); await b.close();
  process.exit(bad ? 1 : 0);
})().catch(e => fail('실행 오류: ' + e.message));
