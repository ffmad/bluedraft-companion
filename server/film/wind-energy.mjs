// A Film audit uses the returned samples, never a solver's pass flag. Keep the
// original point-in-time ratios visible alongside the Rev 3 energy screens.
const finite = Number.isFinite
const nonnegative = x => finite(x) && x >= 0
const close = (a,b) => finite(a) && finite(b) && Math.abs(a-b) <= 1e-12 + 1e-9*Math.max(Math.abs(a),Math.abs(b))
const aligned = n => Math.abs(n-Math.round(n)) <= 1e-9
const mean = a => a.reduce((s,x)=>s+x,0)/a.length

// Saved Rev 3 diagnostics use trapezoidal work. Rev 4 integrates forces
// over each displacement. Both expose the same signed energy balance.
const workRules = new Set(['trapezoidal_applied_power', 'midpoint_energy_momentum_applied_power'])

function checkBalance(b, samples) {
  if (!b || !workRules.has(b.work_quadrature)) return null
  const energy = (when, kinetic) => {
    const k=b[when+'_kinetic_energy_j'], g=b[when+'_gravity_potential_j'], u=b[when+'_elastic_potential_j']
    return close(k,kinetic) && nonnegative(k) && finite(g) && nonnegative(u) &&
      close(k+g+u,b[when+'_mechanical_energy_j'])
  }
  if (!energy('initial',samples[0]) || !energy('final',samples.at(-1)) ||
      b.initial_mechanical_energy_j!==0 || b.initial_gravity_potential_j!==0 ||
      b.projection_energy_delta_j!==0) return null
  const {positive_aero_body_work_j:positive, negative_aero_body_work_j:negative,
    total_internal_dissipation_j:loss, relative_air_dissipation_j:airLoss}=b
  if (![positive,negative,loss,airLoss].every(nonnegative) ||
      !close(positive-negative,b.net_aero_body_work_j)) return null
  // Relative-air dissipation is on the fluid side. Subtracting it again
  // from the moving bodies would double-count aerodynamic work.
  const residual=b.final_mechanical_energy_j-b.initial_mechanical_energy_j-(positive-negative-loss)
  if (!close(residual,b.signed_balance_residual_j)) return null
  const limit=1e-4*Math.max(positive,1e-3)
  return {residualJ:residual,limitJ:limit,passive:residual<=limit}
}

function windowStats(samples,start,count) {
  const values=samples.slice(start,start+count)
  return {start_index:start,end_index:start+count-1,count,mean_ke_j:mean(values)}
}
function sameWindow(a,b) {
  return b && a.start_index===b.start_index && a.end_index===b.end_index &&
    a.count===b.count && close(a.mean_ke_j,b.mean_ke_j)
}

function measureRelease(d, samples, request) {
  const {dt_s:dt, sample_hz:hz, duration_s:end, wind:{forcing_stop_s:stop}}=request
  const u=d.unforced_decay
  const unknown=reason=>({status:'unknown',reason})
  if (stop==null) return unknown('no_forcing_stop')
  const fade=stop+.05, count=hz/2
  if (stop<=0 || !aligned(stop*hz) || !aligned(fade/dt) || !Number.isInteger(count))
    return unknown('unaligned_stop')
  // Half-open time windows (start, end]. Never include a frame from the
  // 50 ms taper or round an off-clock stop into a passing measurement.
  const first=Math.floor(fade*hz+1e-9)+1, last=samples.length-count
  if (end-fade<1-1e-9 || first+count>last) return unknown('insufficient_release')
  const initial=windowStats(samples,first,count), final=windowStats(samples,last,count)
  if (initial.mean_ke_j<=1e-12) return unknown('degenerate_initial_window_ke')
  const ratio=final.mean_ke_j/initial.mean_ke_j
  if (u?.status!=='valid' || !sameWindow(initial,u.init_window) || !sameWindow(final,u.final_window) ||
      !close(ratio,u.window_ke_decay_ratio) || !close(fade,u.fade_end_time_s) ||
      !close(u.final_mechanical_energy_j,d.energy_budget?.final_mechanical_energy_j))
    return unknown('inconsistent_release_evidence')
  const drop=u.fade_end_mechanical_energy_j-u.final_mechanical_energy_j
  const work=u.unforced_net_aero_body_work_j, loss=u.unforced_internal_dissipation_j
  const residual=-drop-(work-loss)
  if (!finite(u.fade_end_mechanical_energy_j) || !close(drop,u.mechanical_energy_drop_j) ||
      !finite(work) || !nonnegative(loss) || !close(residual,u.unforced_signed_balance_residual_j))
    return unknown('inconsistent_release_budget')
  const limit=2.5e-3*Math.max(Math.abs(drop),1e-3)
  const fullWindow=end-stop>=2.5
  const failed=drop<0 || residual>limit || (fullWindow && ratio>.15)
  return {status:failed?'review':fullWindow?'within_limits':'short_release',
    ratio,dropJ:drop,residualJ:residual,limitJ:limit,initial,final}
}

function growth(samples) {
  const split=Math.floor(samples.length/3), next=Math.floor(2*samples.length/3)
  const mid=mean(samples.slice(split,next)), end=mean(samples.slice(next))
  return mid<1e-9 && end<1e-9 ? 1 : end/Math.max(1e-9,mid)
}

export function auditWindEnergy(subject,d,request,sixSecond) {
  const {dt_s:dt,sample_hz:hz,duration_s:end,wind}=request
  const samples=d.sampled_kinetic_energy_j, warnings=[]
  const stop=wind.forcing_stop_s
  const viscous=d.total_viscous_impulse_ns
  if (!Array.isArray(viscous) || viscous.length!==3 || !viscous.every(finite) ||
      (!subject.normal_viscous_speed_mps && viscous.some(x=>x!==0))) warnings.push('viscous_impulse')
  if (!Array.isArray(samples) || samples.length!==Math.round(end*hz)+1 ||
      !samples.every(nonnegative) || samples[0]!==0 || !close(samples.at(-1),d.final_kinetic_energy_j) ||
      !close(Math.max(...samples),d.peak_kinetic_energy_j) ||
      !finite(d.substep_peak_kinetic_energy_j) || d.substep_peak_kinetic_energy_j+1e-12<d.peak_kinetic_energy_j)
    return {dt,warnings:[...warnings,'invalid_energy_samples'],release:{status:'unknown',reason:'invalid_samples'}}
  const balance=checkBalance(d.energy_budget,samples)
  if (!balance) warnings.push('invalid_energy_budget')
  else if (!balance.passive) warnings.push('energy_gain')
  const release=measureRelease(d,samples,request)
  let instantRatio=null, sixSecondRatio=null
  if (stop!=null) {
    const atStop=aligned(stop*hz)?samples[Math.round(stop*hz)]:null
    if (stop>0 && stop<end && atStop>1e-12) instantRatio=samples.at(-1)/atStop
    if (instantRatio===null || release.status==='unknown') warnings.push('decay_unmeasured')
    if (instantRatio!==null && !close(instantRatio,d.decay_ratio_after_stop)) warnings.push('stop_energy_mismatch')
    if (release.status==='review') warnings.push('decay')
  } else if (end===6 || end===12) {
    sixSecondRatio=growth(samples.slice(0,6*hz+1))
    if (!close(growth(samples),d.energy_growth_ratio)) warnings.push('energy_growth_mismatch')
    if (!wind.gusts_enabled && sixSecondRatio>1.25) warnings.push('steady_growth')
    if (wind.gusts_enabled && end===12) {
      if (!sixSecond || !nonnegative(sixSecond.substep_peak_kinetic_energy_j) ||
          !close(sixSecond.peak_kinetic_energy_j,Math.max(...samples.slice(0,6*hz+1))) ||
          !close(sixSecondRatio,sixSecond.energy_growth_ratio) ||
          sixSecond.substep_peak_kinetic_energy_j<sixSecond.peak_kinetic_energy_j)
        warnings.push('missing_six_second_baseline')
      else if (growth(samples)>1.25 || d.peak_kinetic_energy_j>1.25*sixSecond.peak_kinetic_energy_j ||
          d.substep_peak_kinetic_energy_j>1.25*sixSecond.substep_peak_kinetic_energy_j)
        warnings.push('sustained_growth')
    }
  }
  return {dt,balance,release,warnings,legacy:{instantRatio,
    instantExceeded:instantRatio!==null && end-stop>=2.5 ? instantRatio>.15 : null,
    sixSecondRatio,sixSecondExceeded:sixSecondRatio===null?null:sixSecondRatio>1.25}}
}
