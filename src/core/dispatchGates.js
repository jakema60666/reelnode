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
export function estimateDialogueSeconds(text='',mood='normal'){
  const rate={slow:3,normal:4.5,fast:5.5}[mood]||4.5;
  const chars=[...String(text)].filter(c=>!/[\s，。！？、；：,.!?;:]/.test(c)).length;
  const pause=(String(text).match(/[，、；,;]/g)||[]).length*0.15+(String(text).match(/[。！？.!?]/g)||[]).length*0.3;
  return +(0.5+chars/rate+pause).toFixed(2);
}
export function planSegmentDuration(seg={},options=[6,8,10,12]){
  const need=Math.max(...(seg.shots||[{dialogue:''}]).map(s=>estimateDialogueSeconds(s.dialogueVerbatim||s.dialogue||'',s.mood)),2);
  const total=(seg.shots||[]).reduce((a,s)=>a+estimateDialogueSeconds(s.dialogueVerbatim||s.dialogue||'',s.mood),0);
  const dur=options.find(o=>o>=total)||null;
  return {need:+total.toFixed(2),duration:dur,ok:!!dur,errors:dur?[]:[`${seg.id} 台词需${total.toFixed(1)}s超最大档，拆段`]};
}
export function checkSeamMode(seg={}){
  const mode=seg.seamMode||'hardcut';
  if(mode==='tail_relay'&&seg.referenceImages?.length) return {ok:false,errors:[`${seg.id} 尾帧接力与参考图互斥`]};
  if(mode==='first_frame_lock') return {ok:false,errors:[`${seg.id} 禁首帧锁构图，改硬切多参或尾帧接力`]};
  return {ok:true,mode};
}
