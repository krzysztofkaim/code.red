/** code.red browser-measured performance contract.
 * This validates recorded measurements; it does not infer FPS from build size,
 * speculate about hardware or claim that rAF submission equals presentation.
 */
export const DEFAULT_BUDGET = Object.freeze({
  minSubmittedFPS:118,
  maxFrameP95Ms:9.0,
  maxGpuPassMs:6.5,
  minDurationMs:3000,
  requireFullDPR:true
});

export function validatePerformanceReport(report, budget=DEFAULT_BUDGET) {
  if (!report || typeof report !== 'object') throw TypeError('Expected browser performance JSON object');
  const checks=[];
  const numeric = (name,value,predicate,required=true) => {
    const known=typeof value==='number' && Number.isFinite(value);
    checks.push({name,value:known?value:null,status:!known?(required?'unverified':'skipped'):predicate(value)?'pass':'fail'});
  };
  numeric('durationMs',report.durationMs,v=>v>=budget.minDurationMs);
  numeric('submittedFPS',report.submittedFPS,v=>v>=budget.minSubmittedFPS);
  numeric('frameP95Ms',report.frameP95Ms,v=>v<=budget.maxFrameP95Ms);
  numeric('gpuPassMs',report.gpuPassMs,v=>v<=budget.maxGpuPassMs);
  checks.push({name:'nativeDPR',value:report.nativeDPR===true,status:report.nativeDPR===true?'pass':report.nativeDPR===false?'fail':'unverified'});
  if (budget.requireFullDPR!==true) checks.pop();
  const status=checks.some(c=>c.status==='fail')?'fail':checks.some(c=>c.status==='unverified')?'unverified':'pass';
  return {status,checks,notes:[
    'submittedFPS measures browser rAF submissions, not independently verified monitor presentations.',
    'gpuPassMs is a sampled timestamp-query duration; unsupported hardware is unverified, not a pass.',
    'Native DPR does not guarantee identical browser compositing or 120 Hz output.'
  ]};
}
