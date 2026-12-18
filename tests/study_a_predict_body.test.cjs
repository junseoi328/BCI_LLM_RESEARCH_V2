const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const html=fs.readFileSync(path.join(__dirname,"../app/static/bci_speller.html"),"utf8");
const section=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
const ctx=vm.createContext({state:{initials:"",spelled:{},vowelOnly:{},breaks:[],history:[],committed:""},el:id=>({value:({candidateCount:"3",latencyStrategy:"fast",context:""})[id]}),candidateSplit:()=>({sentN:3}),HUMAN_TRIAL:true,EXP_ON:true,newsContext:()=>""});
vm.runInContext(section("function syncBreaks(){","/* 문장의 어절 경계")+section("function fullSpelled(){","function sylOk(")+section("function personalCtx(){","/* 띄어 친 초성"),ctx);
function body(ini,spelled,vowelOnly,breaks=[]){
 Object.assign(ctx.state,{initials:ini,spelled,vowelOnly,breaks});
 return JSON.parse(vm.runInContext('JSON.stringify(predictBody(state.initials,Object.keys(fullSpelled()).length?{spelled_syllables:fullSpelled()}:{}))',ctx));
}
test("Auto-toggle vowel-only states use pure initials; do not pin incomplete syllables",()=>{
 for(const [ini,word] of [["ㅇ","아"],["ㅇ","오"],["ㅈ","저"],["ㅈㄹ","저려"],["ㅎ","히"],["ㄷ","드"],["ㄷㅇ","들어"],["ㄷㅇㄱ","들어가"]]){
   const chars=[...word], spelled=Object.fromEntries(chars.map((c,i)=>[i,c])),vo={[chars.length-1]:true};
   const req=body(ini,spelled,vo);
   assert.equal(req.bci_input,ini);assert.equal(req.spelled_syllables?.[chars.length-1],undefined);
   for(let i=0;i<chars.length-1;i++)assert.equal(req.spelled_syllables[i],chars[i]);
   assert.equal(vm.runInContext("spacedInitials(state.initials)",ctx),word);
 }
});
test("completed syllables remain exactly pinned; explicit spaces preserved; prefetch not pinned",()=>{
 const req=body("ㅁㅈ",{0:"물",1:"주"},{},[1]);
 assert.equal(req.bci_input,"ㅁ ㅈ");assert.deepEqual(req.spelled_syllables,{0:"물",1:"주"});
 assert.equal(vm.runInContext("spacedInitials(state.initials)",ctx),"물 주");
 const pf=JSON.parse(vm.runInContext('JSON.stringify(predictBody("ㅁㅈㅅ",{}))',ctx));assert.equal(pf.bci_input,"ㅁㅈㅅ");assert.equal(pf.spelled_syllables,undefined);
});
