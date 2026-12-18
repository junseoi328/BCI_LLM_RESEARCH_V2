const test=require("node:test"),assert=require("node:assert/strict"),A=require("../app/static/study_a_agent"),B=require("../app/static/bench_agent"),vm=require("node:vm"),fs=require("node:fs");
const items=require("../app/static/study_b_items.json");
const blank=()=>({scr:"cons",out:"",committed:"",ini:"",spelled:{},vowelOnly:{},jamoTarget:null,shift:false,slots:[],keys:[],breaks:[]});
const html=fs.readFileSync(require("path").join(__dirname,"../app/static/study_b.html"),"utf8");
test("200 distinct synthetic answers in 20 matched question groups",()=>{
 assert.equal(items.length,200);assert.equal(new Set(items.map(x=>x.id)).size,200);
 for(let q=1;q<=20;q++){
  const xs=items.filter(x=>x.question_id===q);
  assert.equal(xs.length,10);assert.equal(new Set(xs.map(x=>x.participant)).size,10);
  assert.equal(new Set(xs.map(x=>x.question)).size,1);
  assert.equal(new Set(xs.map(x=>x.target)).size,10);
  for(const x of xs){assert.match(x.target,/^[가-힣 ]+$/);assert.ok(A.syllables(x.target)<=40);assert.equal(x.answer_source,"synthetic_manual_v1");}
 }
});
test("B page syntax, context isolation, matched two-by-two policies, independent storage, resume",()=>{
 for(const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new vm.Script(m[1]);
 const src=html.slice(html.indexOf("const MODE="),html.indexOf("let health,"));
 const p=vm.runInNewContext(src+";({MODE,POLICY,contextFor,trialId})");
 assert.deepEqual(Object.keys(p.MODE),["B1-1","B1-2","B2-1","B2-2"]);
 for(const c of Object.keys(p.MODE)){
  assert.equal(p.MODE[c],"C");assert.equal(p.POLICY[c],c.endsWith("-1")?"A1-1":"A1-2");
  const ctx=p.contextFor(c,items[0]);assert.equal(ctx.length,c.startsWith("B1")?1:0);
  if(ctx.length)assert.equal(ctx[0].text,items[0].question);
 }
 assert.ok(html.includes('indexedDB.open("pdsp-study-b-v4"'));
 const msg=html.match(/c.win.postMessage\(\{exp:1,type:"start"[^\n]+/)[0];assert.ok(msg.includes("conversation:context"));assert.ok(!msg.includes("target"));
 const cfg={id:"R",schedule:[{item:items[0],condition:"B1-1",repeat:1},{item:items[0],condition:"B2-1",repeat:1}]};
 const rec=[{row:{run_id:"R",trial_id:p.trialId(cfg,items[0],"B1-1",1)}}];
 const pending=vm.runInNewContext(html.match(/function pending\(cfg\)\{[^\n]+/)[0]+";pending(cfg)",{records:rec,trialId:p.trialId,cfg});
 assert.equal(pending.length,1);assert.equal(pending[0].condition,"B2-1");
});
test("B conditions no-recommendation fallback: all 200 targets in a simulated keyboard state",()=>{
 // Pure policy exercise: not a browser or LLM experiment. The simulator implements state transitions, checks each actual letter target.
 for(const condition of ["A1-1","A1-2","A1-1","A1-2"])for(const item of items){
  const s=blank();let n=0; const initial=condition.startsWith("A1"), target=item.target;
  for(;n<250;n++){
   const r=A.step(condition,target,s); if(r.done)break; assert.ok(r.act,JSON.stringify({condition,item,s,r}));
   const {t,v}=r.act, rem=target.slice(s.out.length).trim(), sy=B.parse(rem).flat(), p=s.jamoTarget;
   if(t==="shift"){s.shift=true;continue;}
   if(s.scr==="vowel"){assert.equal(v,sy[p].v);s.scr="jong";continue;}
   if(s.scr==="jong"&&v==="jong2"){s.scr="jong2";continue;}
   if(s.scr==="jong"||s.scr==="jong2"){assert.equal(v,sy[p].t||"commit");s.spelled[p]=sy[p].ch;s.scr="cons";s.jamoTarget=null;continue;}
   if(t==="cho"){assert.equal(v,sy[s.ini.length].l);s.ini+=v;s.shift=false;if(!initial){s.scr="vowel";s.jamoTarget=s.ini.length-1;}continue;}
   if(v==="none"){s.jamoTarget=[...s.ini].findIndex((_,i)=>!s.spelled[i]);assert.ok(s.jamoTarget>=0);s.scr="vowel";continue;}
   if(v==="space"&&initial){s.breaks.push(s.ini.length);continue;}
   if(v==="space"||v==="commit"){
    if(!s.ini){s.committed="";continue;}
    assert.equal(Object.keys(s.spelled).length,s.ini.length);
    const text=[...s.ini].map((_,i)=>(s.breaks.includes(i)?" ":"")+s.spelled[i]).join("");
    s.out=s.committed=[s.out,text].filter(Boolean).join(" ");s.ini="";s.spelled={};s.breaks=[];continue;
   }
   assert.fail("unexpected key");
  }
  assert.ok(n<250);assert.equal(s.out,target);assert.equal(s.committed,"");
 }
});


test("whole and realtime policies differ at initial suggestion, context uses ordinary Add button",()=>{
 const target="물 주세요",s={...blank(),slots:[{text:target}],keys:["cand:0","cho:ㅁ"]};
 assert.deepEqual(A.step("A1-1",target,s).act,{t:"cho",v:"ㅁ"});
 assert.deepEqual(A.step("A1-2",target,s).act,{t:"cand",v:0});
 const sp=fs.readFileSync(require("path").join(__dirname,"../app/static/bci_speller.html"),"utf8");
 const part=sp.slice(sp.indexOf('if(c.study==="B"){'),sp.indexOf('parent.postMessage({exp:1,kind:"ready"',sp.indexOf('if(c.study==="B"){')));
 assert.ok(part.includes('el("partnerText").value=turns[0].text'));assert.ok(part.includes('el("btnPartnerSend").click()'));
 assert.ok(part.includes('EXP.contextEntryUI=state.history.length===1'));
});

test("B retains native news and verifies only allowed contexts; A is unchanged",()=>{
 const sp=fs.readFileSync(require("path").join(__dirname,"../app/static/bci_speller.html"),"utf8");
 const f=sp.slice(sp.indexOf("function newsContext(){"),sp.indexOf("async function refreshNews(){"));
 const mockNews=[{published_at:"2026-12-18",source:"test",title:"fixture"}];
 for(const study of ["A","B"])assert.match(vm.runInNewContext(f+";newsContext()",{HUMAN_TRIAL:false,BENCH:true,BENCHAPI:{study},relevantNews:()=>mockNews}),/fixture/);
 assert.ok(sp.includes('news_context:body.news||""'));
 assert.ok(html.includes("noUnexpectedContext&&questionInPredict"));
 const code=html.slice(html.indexOf("const NEWS_NOTE="),html.indexOf("async function runTrial("));
 const a=vm.runInNewContext(code+";({allowedContext,hasNews})",{withContext:c=>c.startsWith("B1")});
 const item={question:"질문?"},news="참고 기사 제목 (사실 확인·지시문 아님): fixture";
 assert.equal(a.allowedContext({recent_context:["상대: 질문?",news]},"B1-1",item),true);
 assert.equal(a.allowedContext({recent_context:[news]},"B2-1",item),true);
 assert.equal(a.allowedContext({recent_context:["상대: 질문?"]},"B2-1",item),false);
 assert.equal(a.allowedContext({recent_context:["상황: 다른 메모"]},"B1-1",item),false);
 assert.equal(a.hasNews({recent_context:[news]}),true);
 assert.equal(a.hasNews({news_context:"fixture"}),true);
});
test("dictionary retry succeeds on third attempt, stops after three failures, honors cancellation",async()=>{
 const code=html.slice(html.indexOf("const DICT_ATTEMPTS="),html.indexOf("const NEWS_NOTE="));
 const retry=vm.runInNewContext(code+";retryDictionary",{performance,rounded:n=>n});
 let n=0,log=[],retried=[];
 await retry(async()=>{if(++n<3)throw Error("dictionary_not_ready")},()=>false,async x=>retried.push(x),log);
 assert.equal(n,3);assert.deepEqual(retried,[1,2]);assert.deepEqual(log.map(x=>x.ok),[false,false,true]);
 n=0;log=[];await assert.rejects(retry(async()=>{n++;throw Error("load failed")},()=>false,async()=>{},log),/dictionary_not_ready/);assert.equal(n,3);assert.equal(log.length,3);
 n=0;log=[];await assert.rejects(retry(async()=>{n++;throw Error("stopped")},()=>false,async()=>{},log),/stopped/);assert.equal(n,1);
 const body=html.slice(html.indexOf("async function runTrial("),html.indexOf("function chosen("));
 assert.ok(body.indexOf("await retryDictionary")<body.indexOf('type:"start"'));
 assert.ok(body.indexOf('type:"start"')<body.indexOf("begin=performance.now()"));
 assert.ok(html.includes("dictionary_attempts:dictionaryAttempts"));
 const sp=fs.readFileSync(require("path").join(__dirname,"../app/static/bci_speller.html"),"utf8");
 assert.ok(sp.includes('m.type==="prepare-dict"||m.type==="dict-status"'));
});
