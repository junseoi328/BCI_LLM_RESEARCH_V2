/* 자동 실험 에이전트 — 목표 문장을 알고, 실제 Speller 화면(키·후보)만 보고 다음 키를 고른다.
   목표 문장은 이 파일(컨트롤러)에만 있고 Speller·추천 엔진에는 가지 않는다. 가상의 추천을 만들지 않는다:
   후보는 화면에 실제로 뜬 것만 보고, 목표와 맞지 않는 후보는 고르지 않는다.
   모드: Direct(두벌식 자모 직접) · AutoToggle(자음→모음→받침 자동 전환, 추천 없음) · Initial(초성열+추천, ‘없음’ 없음) · Hybrid(Initial + 실패 시 ‘없음’으로 왼쪽 음절부터 모음/받침 보완) */
(function(root,factory){ if(typeof module==="object"&&module.exports) module.exports=factory(); else root.BenchAgent=factory(); })(typeof self!=="undefined"?self:this,function(){
  const L=[..."ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"], V=[..."ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ"];
  const T=["","ㄱ","ㄲ","ㄳ","ㄴ","ㄵ","ㄶ","ㄷ","ㄹ","ㄺ","ㄻ","ㄼ","ㄽ","ㄾ","ㄿ","ㅀ","ㅁ","ㅂ","ㅄ","ㅅ","ㅆ","ㅇ","ㅈ","ㅊ","ㅋ","ㅌ","ㅍ","ㅎ"];
  const TENSE={"ㄲ":"ㄱ","ㄸ":"ㄷ","ㅃ":"ㅂ","ㅆ":"ㅅ","ㅉ":"ㅈ"};
  const CV={"ㅘ":["ㅗ","ㅏ"],"ㅙ":["ㅗ","ㅐ"],"ㅚ":["ㅗ","ㅣ"],"ㅝ":["ㅜ","ㅓ"],"ㅞ":["ㅜ","ㅔ"],"ㅟ":["ㅜ","ㅣ"],"ㅢ":["ㅡ","ㅣ"]};
  const CT={"ㄳ":["ㄱ","ㅅ"],"ㄵ":["ㄴ","ㅈ"],"ㄶ":["ㄴ","ㅎ"],"ㄺ":["ㄹ","ㄱ"],"ㄻ":["ㄹ","ㅁ"],"ㄼ":["ㄹ","ㅂ"],"ㄽ":["ㄹ","ㅅ"],"ㄾ":["ㄹ","ㅌ"],"ㄿ":["ㄹ","ㅍ"],"ㅀ":["ㄹ","ㅎ"],"ㅄ":["ㅂ","ㅅ"]};
  const JONG_MAIN=new Set([..."ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ"]);                 // 받침판 본판 14키. 나머지(쌍·겹받침)는 ‘쌍·겹받침’ 키 뒤
  const nrm=s=>String(s||"").normalize("NFC").replace(/\s|[.,!?。！？]/gu,"");
  const isJamo=s=>/[ㄱ-ㅎㅏ-ㅣ]/.test(s);

  /** 문장 → 어절[ 음절{ch,l,v,t,w(어절 첫 음절 여부)} ]. 한글 음절이 아닌 글자(문장부호)는 버린다. */
  function parse(text){
    const words=String(text).normalize("NFC").trim().split(/\s+/).map(w=>[...w].filter(c=>c>="가"&&c<="힣")).filter(w=>w.length);
    return words.map(w=>w.map((ch,i)=>{ const a=ch.charCodeAt(0)-0xAC00; return {ch,l:L[Math.floor(a/588)],v:V[Math.floor(a%588/28)],t:T[a%28],w:i===0}; }));
  }
  const flat=words=>words.flat();

  const sh=()=>({t:"shift",v:"shift"});
  /* 키열 구성 — Direct(40키 두벌식): 모든 자모를 하나씩. 된소리·ㅒ·ㅖ는 ⇧ 다음 키, 겹모음·겹받침은 두 키. 어절 사이 띄어쓰기. 확정 키 없음 */
  function directKeys(text){
    const k=[]; const ws=parse(text);
    const cons=c=>{ if(TENSE[c]){ k.push(sh(),{t:"cho",v:c}); } else k.push({t:"cho",v:c}); };
    const vow=v=>{ if(CV[v]) CV[v].forEach(x=>k.push({t:"jung",v:x})); else if(v==="ㅒ"||v==="ㅖ") k.push(sh(),{t:"jung",v}); else k.push({t:"jung",v}); };
    ws.forEach((w,wi)=>{ if(wi) k.push({t:"fn",v:"space"}); w.forEach(s=>{ cons(s.l); vow(s.v); if(s.t) (CT[s.t]||[s.t]).forEach(cons); }); });
    return k;
  }
  /* AutoToggle(피그마 Auto-toggle): 자음(+⇧) → 모음 1키 → 받침(없으면 ✓, 쌍·겹받침은 ‘쌍·겹받침’ 뒤 1키) → 자음판. 어절 사이 띄어쓰기, 끝에 ✓로 글자 확정, ✓로 문장 확정 */
  function autoKeys(text){
    const k=[]; const ws=parse(text);
    const cons=c=>{ if(TENSE[c]) k.push(sh(),{t:"cho",v:c}); else k.push({t:"cho",v:c}); };
    ws.forEach((w,wi)=>{ if(wi) k.push({t:"fn",v:"space"}); w.forEach(s=>{ cons(s.l); k.push({t:"jung",v:s.v}); k.push(...jongKeys(s.t)); }); });
    k.push({t:"fn",v:"commit"},{t:"fn",v:"commit"});     // 마지막 글자 확정 + 문장 확정
    return k;
  }
  function jongKeys(t){ return !t?[{t:"fn",v:"commit"}]:JONG_MAIN.has(t)?[{t:"cho",v:t}]:[{t:"fn",v:"jong2"},{t:"cho",v:t}]; }

  /** 후보가 목표의 남은 부분과 맞는가(접두 일치). 자모가 섞인(미완성) 후보는 거른다. */
  /* ends: 고를 수 있는 끝 위치(rem 기준 음절 수) — 목표의 어절 경계. 후보를 고르면 그 말이 한 단어로 확정되므로,
     어절 중간에서 끝나는 후보(‘주세요’의 ‘주’)를 고르면 남은 ‘세요’를 이어 칠 수 없어 시행이 막힌다. */
  function validCands(snap,rem,ends){
    const out=[]; snap.slots.forEach((s,i)=>{ const n=nrm(s.text); if(n&&!isJamo(s.text)&&rem.startsWith(n)&&(!ends||ends.has(n.length))&&snap.keys.includes("cand:"+i)) out.push({i,len:n.length,src:s.src}); });
    return out.sort((a,b)=>b.len-a.len||a.i-b.i);
  }
  /**
   * Initial/Hybrid 한 걸음. snap = Speller 상태(benchSnap). mem = 시행 동안 유지되는 메모(mem.waited 등).
   * 반환: {act:{t,v}} | {wait:"ai"} | {done:true} | {fail:"diverged"|"no_candidate"|"stuck"}
   */
  function step(mode,text,snap,mem,cfg){
    cfg=cfg||{}; mem.waited=mem.waited||{};
    const target=nrm(text), out=nrm(snap.out);
    if(!target.startsWith(out)) return {fail:"diverged"};
    const rem=target.slice(out.length);
    if(!rem&&!snap.ini) return snap.committed?{act:{t:"fn",v:"commit"}}:{done:true};     // 마지막 확정(✓) — 문장 후보를 골랐으면 이미 확정됨
    const remSyl=flat(parse(text)).slice(flat(parse(text)).length-rem.length);
    const n=[...snap.ini].length, busy=snap.ai.inflight>0||snap.ai.debounce;
    const ends=new Set(); { let k=0; for(const w of parse(text)){ k+=w.length; if(k>out.length) ends.add(k-out.length); } }
    const best=snap.scr==="cons"?validCands(snap,rem,ends)[0]:null;
    if(best) return {act:{t:"cand",v:best.i}};
    if(n<rem.length){                                              // 아직 칠 초성이 남음
      if(cfg.aiEvery&&n>0&&n%cfg.aiEvery===0&&busy&&!mem.waited["m"+n+"|"+snap.ini]) return {wait:"ai",key:"m"+n+"|"+snap.ini};
      if(snap.scr!=="cons") return {fail:"stuck"};
      const s=remSyl[n];
      if(s.w&&n>0&&!snap.breaks.includes(n)) return {act:{t:"fn",v:"space"}};            // 어절 경계: 앞 어절 초성이 남아 있으면 띄어쓰기
      const c=s.l; if(TENSE[c]) return snap.shift?{act:{t:"cho",v:c}}:{act:sh()};
      return {act:{t:"cho",v:c}};
    }
    if(busy&&!mem.waited["e"+snap.ini]) return {wait:"ai",key:"e"+snap.ini};                // 초성을 다 쳤다 — 더 칠 입력이 없으니 AI 응답을 기다린다(차단 대기)
    if(mode==="Initial") return {fail:"no_candidate"};
    // Hybrid: 왼쪽 음절부터 모음/받침 보완(‘없음’)
    const idx=[...Array(n).keys()].find(i=>!snap.spelled[i]);
    if(snap.scr==="vowel"){ const s=remSyl[idx??0]; return {act:{t:"jung",v:s.v}}; }
    if(snap.scr==="jong"||snap.scr==="jong2"){
      const s=remSyl[idx??0], tj=s.t;
      if(snap.scr==="jong"&&!tj) return {act:{t:"fn",v:"commit"}};
      if(snap.scr==="jong"&&!JONG_MAIN.has(tj)) return {act:{t:"fn",v:"jong2"}};
      return {act:{t:"cho",v:tj}};
    }
    if(idx===undefined) return {act:{t:"fn",v:"commit"}};         // 모든 글자를 채웠다 — ✓ 확정
    return {act:{t:"fn",v:"none"}};
  }
  return {parse,nrm,directKeys,autoKeys,step,validCands,jongKeys,TENSE,CV,CT};
});
