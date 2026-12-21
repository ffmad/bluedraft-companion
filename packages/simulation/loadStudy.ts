// A dimensioned response fit for one construction and one grip, never an
// inferred material identity or an estimate of absolute strap mass.
export type LoadTrace={grams:number; sagMm:number[]};
export type Response={returnRate:number; retention:number};
export const standardResponse:Response={returnRate:178,retention:.958};
export function validResponse(v:Response){
  return v&&Number.isFinite(v.returnRate)&&Number.isFinite(v.retention)&&
    v.returnRate>=80&&v.returnRate<=330&&v.retention>=.9&&v.retention<=.982;
}

// The caller owns the simulator. Only training weights can influence the
// choice. The separate validation trace can veto but never select a fit.
export function fitLoadResponse(training:LoadTrace[],replay:(r:Response,grams:number)=>number[],noiseMm=.25){
  const valid=(s:LoadTrace)=>Number.isFinite(s.grams)&&s.grams>=0&&s.grams<=1000&&
    s.sagMm.length>=5&&s.sagMm.length<=600&&s.sagMm.every(x=>Number.isFinite(x)&&Math.abs(x)<2000);
  if(!Number.isFinite(noiseMm)||noiseMm<=0||training.length<2||training.length>8||
      !training.every(valid)||new Set(training.map(s=>s.grams)).size<2)
    return {status:"needs_load",request:"Measure the same point under two different known loads."} as const;
  function error(params:Response,trace:LoadTrace){
    const out=replay({...params},trace.grams);
    if(out.length!==trace.sagMm.length||out.some(x=>!Number.isFinite(x)))return Infinity;
    return Math.sqrt(out.reduce((sum,x,i)=>sum+(x-trace.sagMm[i])**2,0)/out.length);
  }
  const results=[80,120,178,235,310].flatMap(returnRate=>[.91,.94,.958,.975].map(retention=>{
    const params={returnRate,retention};
    return {params,score:Math.max(...training.map(s=>error(params,s)))};
  })).sort((a,b)=>a.score-b.score);
  const [best,other]=results;
  if(best.score>noiseMm*3||other.score-best.score<noiseMm)
    return {status:"ambiguous",request:"Record a longer release or a more distinct load."} as const;
  const used=new Set(training.map(s=>s.grams));
  return {status:"candidate",trainingErrorMm:best.score,verify(holdout:LoadTrace){
    if(!valid(holdout)||used.has(holdout.grams))return {status:"needs_independent_load"} as const;
    const baseline=error(standardResponse,holdout),candidate=error(best.params,holdout);
    return Number.isFinite(baseline)&&candidate<=noiseMm*3&&candidate+noiseMm<baseline
      ? {status:"improved",response:{...best.params},baseline,candidate} as const
      : {status:"no_improvement",baseline,candidate} as const;
  }} as const;
}
