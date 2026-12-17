/* benchmark_logger.ts 의 브라우저 포팅(PDSP 자동 실험). 필드·계산은 원본과 같고, 이 앱에 맞게 다음만 더했다:
   · 시각은 performance.now() 단조 시계(시작 = iframe 'ready'), 이벤트에 절대 시각(abs_ms)도 같이 저장
   · api[] : 추천 엔진 호출의 요청/응답 시각·상태·모델·후보 전체(가상 응답 없음)
   · finish 상태에 'no_candidate' 추가(초성을 다 쳤는데 목표와 맞는 후보가 없음 — Hybrid 아닌 모드의 정상 실패) */
(function(root,factory){ if(typeof module==="object"&&module.exports) module.exports=factory(); else root.TrialLogger=factory(); })(typeof self!=="undefined"?self:this,function(){
  const norm=s=>String(s||"").normalize("NFC").replace(/\s|[.,!?。！？]/gu,"");
  class TrialLogger{
    constructor(meta,clock){ this.meta=meta; this.clock=clock||(()=>performance.now()); this.events=[]; this.api=[]; this.start=this.clock(); this.done=false; this.waitStart=null; this.waitMs=0; this.t0abs=(typeof performance!=="undefined"?performance.timeOrigin:Date.now())+this.start; }
    log(action,selection,before="",after="",detail=null,absMs=null){
      if(this.done) throw Error("Trial already ended");
      const t=this.clock(); this.events.push({trial_id:this.meta.trial_id,seq:this.events.length+1,elapsed_ms:t-this.start,abs_ms:absMs,action,selection:!!selection,before,after,detail});
    }
    beginBlockedWait(){ if(this.waitStart===null) this.waitStart=this.clock(); }
    endBlockedWait(){ if(this.waitStart!==null){ this.waitMs+=this.clock()-this.waitStart; this.waitStart=null; } }
    logApi(a){ this.api.push({trial_id:this.meta.trial_id,...a}); }
    finish(output,status,selectionSec=3,extra={},endClock=null){
      if(this.done) throw Error("Trial already ended");
      this.endBlockedWait(); const elapsed_sec=((endClock??this.clock())-this.start)/1000;   // endClock: 수동 모드에서 마지막 선택이 기록된 시각(완료 감지 지연 제외)
      const sels=this.events.filter(e=>e.selection), selection_count=sels.length;
      const typing_sec=sels.length?Math.max(0,elapsed_sec-sels[0].elapsed_ms/1000):null;   // 첫 입력(첫 선택)부터 마지막 완성까지 — 화면이 뜬 뒤 첫 키까지의 준비 시간을 뺀 값
      const success=status==="submitted"&&norm(output)===norm(this.meta.target);
      this.done=true;
      return {...this.meta,...extra,output,status,success,selection_count,elapsed_sec,typing_sec,ai_wait_sec:this.waitMs/1000,selection_sec:selectionSec,estimated_bci_sec:selection_count*selectionSec+this.waitMs/1000,
              api_calls:this.api.length,api_errors:this.api.filter(a=>!a.ok&&!a.aborted).length};
    }
  }
  TrialLogger.norm=norm;
  return TrialLogger;
});
