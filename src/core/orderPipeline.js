import {checkVideoDispatch,checkImageQuota,checkWardrobeLock,checkFinalQc} from './dispatchGates.js';
// 聊天派活→ReelNode订单→门禁→外部agent任务单→回填→QC→拼接
export function createOrder(pkg={}){
  const gates=[checkVideoDispatch(pkg),checkWardrobeLock(pkg.characters,pkg.shots)];
  const errors=gates.flatMap(g=>g.errors||[]);
  if(errors.length) return {ok:false,code:'ORDER_GATE_BLOCKED',errors};
  const tasks=[];
  for(const seg of pkg.segments) tasks.push({type:'video',engine:'flow',segmentId:seg.id,firstFrame:seg.firstFrame,dialogue:seg.shots.map(s=>s.dialogueVerbatim||s.dialogue),status:'pending'});
  return {ok:true,order:{id:pkg.id||'order',status:'dispatched',tasks}};
}
export function planImages(pkg={},pools=[]){
  const q=checkImageQuota(pools,(pkg.images||[]).length);
  if(!q.ok) return {ok:false,code:'QUOTA_BLOCKED',errors:q.errors};
  return {ok:true,tasks:(pkg.images||[]).map(i=>({type:'image',engine:i.engine||'gemini',id:i.id,status:'pending'}))};
}
export function acceptResult(order,taskId,artifact){
  const t=order.tasks.find(x=>x.segmentId===taskId||x.id===taskId);
  if(!t) return {ok:false,errors:['任务不存在']};
  t.status='done';t.artifact=artifact;
  order.status=order.tasks.every(x=>x.status==='done')?'qc':'running';
  return {ok:true,order};
}
export function finishOrder(order,qc={}){
  const g=checkFinalQc(qc);
  if(!g.ok) return {ok:false,code:g.code,errors:g.errors};
  order.status='stitched';return {ok:true,order};
}
