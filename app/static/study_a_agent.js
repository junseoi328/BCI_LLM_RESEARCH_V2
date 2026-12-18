/* Study A: target known only to the controller. Decisions use exposed keyboard and candidate state. */
(function(root,factory){
 if(typeof module==="object"&&module.exports) module.exports=factory(require("./bench_agent.js"));
 else root.StudyA=factory(root.BenchAgent);
})(typeof self!=="undefined"?self:this,function(B){
 const norm=t=>String(t||"").normalize("NFC").trim().replace(/\s+/g," ");
 const count=t=>[...norm(t)].reduce((n,c)=>{const a=c.charCodeAt(0)-44032;return n+(a>=0&&a<11172?(a%28?3:2):1)},0);
 const syllables=t=>B.parse(t).flat().length;
 const act=(t,v)=>({act:{t,v}});
 const prefix=(whole,part)=>!part||whole===part||whole.startsWith(part+" ");
 function step(condition,target,s){
   target=norm(target); const out=norm(s.out);
   if(!prefix(target,out)) return {fail:"output_mismatch"};
   if(s.busy) return {wait:"commit"};
   const rem=out?target.slice(out.length).trim():target, ws=B.parse(rem), flat=ws.flat(), n=[...s.ini].length;
   if(!rem&&!n) return s.committed?act("fn","commit"):{done:true};
   if(!flat.length||n>flat.length) return {fail:"invalid_buffer"};
   const whole=condition==="A1-1", initial=whole||condition==="A1-2"||condition==="A1";
   // A1-1: never consume a prediction before entering ALL target initials and explicit
   // spaces. Afterwards only the complete remaining sentence is eligible, not a prefix.
   const allEntered=n===flat.length&&flat.every((syl,i)=>!i||!syl.w||s.breaks.includes(i));
   if(condition!=="A3"&&(!whole||allEntered)){
     const hits=s.slots.map((c,i)=>({c,i,text:norm(c.text)})).filter(x=>x.text&&
       (whole?x.text===rem&&!x.c.partial:prefix(rem,x.text)&&(!x.c.partial||initial))&&
       s.keys.includes("cand:"+x.i)&&!/[ㄱ-ㅎㅏ-ㅣ]/.test(x.text));
     hits.sort((a,b)=>b.text.length-a.text.length||a.i-b.i);
     if(hits.length) return act("cand",hits[0].i);
   }
   const pos=s.jamoTarget??(initial?[...Array(n).keys()].find(i=>!s.spelled[i]||s.vowelOnly?.[i]):n-1);
   if(s.scr!=="cons"){
     const sy=flat[pos];if(!sy)return {fail:"invalid_recovery"};
     if(s.scr==="vowel") return act("jung",sy.v);
     if(s.scr==="jong2") return act("cho",sy.t);
     if(s.scr==="jong"){const k=B.jongKeys(sy.t)[0];return act(k.t,k.v);}
     return {fail:"unknown_screen"};
   }
   if(initial){
     if(n<flat.length){
       if(n&&flat[n].w&&!s.breaks.includes(n))return act("fn","space");
       const c=flat[n].l; return B.TENSE[c]&&!s.shift?act("shift","shift"):act("cho",c);
     }
     return pos===undefined?act("fn","commit"):act("fn","none");
   }
   if(n===ws[0].length) return act("fn",ws.length>1?"space":"commit");
   if(n>ws[0].length)return {fail:"auto_buffer_overflow"};
   const c=ws[0][n].l;return B.TENSE[c]&&!s.shift?act("shift","shift"):act("cho",c);
 }
 return {norm,count,syllables,step};
});
