/** Gate telemetry: aggregate pass/fail/skipped per gate (shuohao .gates.jsonl idea, in-memory pure). */
export function summarizeGateRuns(runs=[]){
  const byGate={};
  for(const run of runs||[]){
    for(const c of run?.checks||run?.issues||[]){
      const id=c.id||c.category||'unknown';
      byGate[id]??={id,pass:0,fail:0,skipped:0,warning:0,total:0};
      byGate[id].total+=1;
      if(c.status==='skipped')byGate[id].skipped+=1;
      else if(c.severity==='warning')byGate[id].warning+=1;
      else if(c.ok===false||c.severity==='error')byGate[id].fail+=1;
      else byGate[id].pass+=1;
    }
  }
  const gates=Object.values(byGate).sort((a,b)=>b.fail-a.fail);
  return {gates,mostFailing:gates.filter(g=>g.fail>0).slice(0,10),
    neverFired:gates.filter(g=>g.fail===0&&g.warning===0),
    totalRuns:(runs||[]).length};
}
export function gateRunRecord(report={},meta={}){
  return {ts:meta.ts||new Date().toISOString(),gate:meta.gate||'unknown',
    ok:Boolean(report.ok),errorCount:report.errorCount??(report.issues||[]).filter(i=>i.severity==='error').length,
    warningCount:report.warningCount??(report.issues||[]).filter(i=>i.severity==='warning').length,
    checks:report.checks||report.issues||[]};
}
