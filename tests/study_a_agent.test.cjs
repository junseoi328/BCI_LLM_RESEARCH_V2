const test=require("node:test"), assert=require("node:assert/strict"), A=require("../app/static/study_a_agent"), B=require("../app/static/bench_agent");
const items=require("../app/static/study_a_sentences.json");
const blank=()=>({scr:"cons",out:"",committed:"",ini:"",spelled:{},vowelOnly:{},jamoTarget:null,shift:false,slots:[],keys:[],breaks:[]});
test("exact 60 supplied items, 20 per group, jamo count",()=>{
 assert.equal(items.length,60);assert.deepEqual(items.map(x=>x.id),Array.from({length:60},(_,i)=>i+1));
 for(const g of ["Short","Medium","Long"])assert.equal(items.filter(x=>x.group===g).length,20);
 assert.equal(A.count("초밥 먹고 싶어요"),19);assert.equal(A.syllables("물 주세요"),4);
});
test("only exact visible whole-word candidates, A3 never recommends",()=>{
 const s={...blank(),ini:"ㅈ",out:"물",slots:[{text:"주"},{text:"주세요"},{text:"주세요!"}],keys:["cand:0","cand:1","cand:2"]};
 for(const c of ["A1","A1-2","A2"])assert.deepEqual(A.step(c,"물 주세요",s).act,{t:"cand",v:1});
 assert.notEqual(A.step("A3","물 주세요",s).act.t,"cand");
 assert.equal(A.step("A1","물 주세요",{...s,out:"물주"}).fail,"output_mismatch");
 assert.deepEqual(A.step("A1","물 주세요",{...blank(),out:"물 주세요",committed:"물 주세요"}).act,{t:"fn",v:"commit"});
});
test("Four conditions no-recommendation fallback: all 60 targets in a simulated keyboard state",()=>{
 // Pure policy exercise: not a browser or LLM experiment. The simulator implements state transitions, checks each actual letter target.
 for(const condition of ["A1-1","A1-2","A2","A3"])for(const item of items){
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

test("whole initials condition cannot select even the exact sentence until all initials and spaces entered",()=>{
 const target="물 주세요", candidate={text:target,kind:"sent"};
 const s={...blank(),slots:[candidate,{text:"물",kind:"word"}],keys:["cand:0","cand:1","cho:ㅁ","fn:space","cho:ㅈ","cho:ㅅ","cho:ㅇ","fn:none"]};
 assert.deepEqual(A.step("A1-1",target,s).act,{t:"cho",v:"ㅁ"});
 s.ini="ㅁ";assert.deepEqual(A.step("A1-1",target,s).act,{t:"fn",v:"space"});
 s.breaks=[1];assert.deepEqual(A.step("A1-1",target,s).act,{t:"cho",v:"ㅈ"});
 s.ini="ㅁㅈ";assert.deepEqual(A.step("A1-1",target,s).act,{t:"cho",v:"ㅅ"});
 s.ini="ㅁㅈㅅ";assert.deepEqual(A.step("A1-1",target,s).act,{t:"cho",v:"ㅇ"});
 s.ini="ㅁㅈㅅㅇ";assert.deepEqual(A.step("A1-1",target,s).act,{t:"cand",v:0});
 assert.deepEqual(A.step("A1-2",target,{...s,ini:"ㅁ",breaks:[]}).act,{t:"cand",v:0});
 s.slots=[{text:"물"},{text:target,partial:1}];assert.deepEqual(A.step("A1-1",target,s).act,{t:"fn",v:"none"});
 s.spelled={0:"물"};s.slots=[candidate];assert.deepEqual(A.step("A1-1",target,s).act,{t:"cand",v:0});
 s.out=target;s.committed=target;s.ini="";assert.deepEqual(A.step("A1-1",target,s).act,{t:"fn",v:"commit"});
});
test("page has exactly four selected conditions and legacy result summary",()=>{
 const html=require("fs").readFileSync(require("path").join(__dirname,"../app/static/study_a.html"),"utf8");
 const conditions=html.slice(html.indexOf('id="conditions"'),html.indexOf('id="groups"'));
 assert.deepEqual([...conditions.matchAll(/value="(A[^"]+)" checked/g)].map(x=>x[1]),["A1-1","A1-2","A2","A3"]);
 assert.ok(html.includes('[...Object.keys(MODE),"A1"]'));
 for(const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new(require("vm").Script)(m[1]);
});
