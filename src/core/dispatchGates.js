// 派发门：生视频前逐字台词+每段首帧齐全；生图前额度双池；服装锁；成片QC门
export function checkVideoDispatch(pkg={}){
  const errors=[];
  for(const seg of pkg.segments||[]){
    if(!seg.firstFrame) errors.push(`${seg.id||'SEG'} 缺首帧`);
    for(const shot of seg.shots||[]){
      if(shot.dialogue && !shot.dialogueVerbatim) errors.push(`${shot.id} 台词未逐字锁定`);
    }
  }
  if(!(pkg.segments||[]).length) errors.push('无段规划');
  return {ok:!errors.length,errors,code:errors.length?'DISPATCH_GATE_BLOCKED':null};
}
export function checkImageQuota(pools=[],needed=0){
  const total=pools.reduce((s,p)=>s+(p.remaining||0),0);
  return {ok:total>=needed,total,needed,errors:total>=needed?[]:[`额度不足 ${total}<${needed} 先查双池`]};
}
export function checkWardrobeLock(characters=[],shots=[]){
  const errors=[];const lock=Object.fromEntries(characters.map(c=>[c.name,c.wardrobe]));
  for(const s of shots) for(const [name,w] of Object.entries(s.wardrobe||{}))
    if(lock[name]&&w!==lock[name]) errors.push(`${s.id} ${name} 服装 ${w}≠卡 ${lock[name]}`);
  return {ok:!errors.length,errors};
}
export function checkFinalQc(qc={}){
  const errors=[];
  if(!qc.transcriptChecked) errors.push('未转写对台词');
  if(!qc.framesChecked) errors.push('未抽帧QC');
  if(!qc.continuityChecked) errors.push('未查尾帧接力断点');
  return {ok:!errors.length,errors,code:errors.length?'FINAL_QC_BLOCKED':null};
}
export function checkVoiceLock(characters=[]){
  const errors=characters.filter(c=>!c.referenceAudio&&!c.ttsVoiceId).map(c=>`${c.name} 声线未锁（缺参考音/TTS ID）`);
  return {ok:!errors.length,errors};
}
export function checkTranscriptNumbers(transcript='',script=''){
  const nums=s=>[...String(s).matchAll(/\d+(?:\.\d+)?/g)].map(m=>m[0]);
  const missing=nums(script).filter(n=>!nums(transcript).includes(n));
  return {ok:!missing.length,missing,errors:missing.map(n=>`台词数字 ${n} 未在成片转写出现，拦截重跑`)};
}
