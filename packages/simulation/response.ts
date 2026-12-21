// SI time, mm lengths, degrees. Keep prediction independent of the fitting data.
// These are effective responses for declared setups, not universal material constants.
export type Domain = "swing" | "slide" | "strap" | "surface";
export type Params = Record<string,number>;
export type Features = Record<string,string|number>;
export type Trace = {input:number, x:number[], y:number[]};
export const standards: Record<Domain,Params> = {
  swing:{damping:.35}, slide:{friction:.6,damping:.16},
  strap:{returnRate:178,retention:.958}, surface:{roughness:.5},
};
const gravity=9806.65;
export function position(v:number,t:number,p:Params){
  const k=p.damping, a=gravity*p.friction;
  if(k<1e-7){
    const dt=a>0?Math.min(t,v/a):t;
    return v*dt-.5*a*dt*dt;
  }
  const dt=a>0?Math.min(t,Math.log1p(k*v/a)/k):t;
  return -(v+a/k)*Math.expm1(-k*dt)/k-a*dt/k;
}
export function swingAngle(deg:number,t:number,p:Params,lengthMm:number){
  const g=gravity/lengthMm,h=p.damping/2,q=g-h*h,w=Math.sqrt(Math.abs(q));
  if(w<1e-7)return deg*Math.exp(-h*t)*(1+h*t);
  return q>0?deg*Math.exp(-h*t)*(Math.cos(w*t)+h*Math.sin(w*t)/w):
    deg*.5*((1+h/w)*Math.exp((w-h)*t)+(1-h/w)*Math.exp((-w-h)*t));
}
export function predict(domain:Domain,p:Params,input:number,x:number[],replay?:(p:Params,grams:number)=>number[]){
  if(domain==="strap"){
    if(!replay)throw Error("A webbing replay is required.");
    return replay(p,input);
  }
  return x.map(t=>{
    if(domain==="swing")return input*Math.exp(-p.damping*t/2);
    if(domain==="slide")return position(input,t,p);
    // GGX NDF at a known half-angle, normalized by its specular peak.
    const a4=p.roughness**4;
    return (a4/(1+(a4-1)*Math.cos(t*Math.PI/180)**2))**2;
  });
}
export function rms(a:number[],b:number[]){
  if(!a.length||a.length!==b.length)throw Error("Sample counts differ.");
  return Math.sqrt(a.reduce((s,v,i)=>s+(v-b[i])**2,0)/a.length);
}

// Alternating lobes suppress zero offsets and noisy double peaks.
// Angle in radians. No use of labels, velocities or precomputed peak flags.
export function swingTrace(times:number[],angle:number[],lengthMm:number){
  const half=Math.PI*Math.sqrt(lengthMm/gravity);
  const lobes:{i:number,v:number}[]=[];
  let sign=0;
  for(let i=0;i<angle.length;i++){
    const v=angle[i];
    if(Math.abs(v)<.003)continue;
    if(Math.sign(v)!==sign){lobes.push({i,v}); sign=Math.sign(v)}
    else if(Math.abs(v)>Math.abs(lobes.at(-1)!.v))lobes[lobes.length-1]={i,v};
  }
  const peaks=lobes.slice(1,-1);
  if(peaks.length<5)throw Error("Record at least three full swings across the resting position.");
  const points=peaks.slice(1).map(({i,v},j)=>({
    t:(times[i]+times[peaks[j].i])/2,
    value:Math.abs(v-peaks[j].v)*90/Math.PI,
    gap:times[i]-times[peaks[j].i],
  })).filter((a,_,all)=>a.t-all[0].t<=12);
  if(points.length<4||points.some(p=>p.gap<half*.55||p.gap>half*1.65))
    throw Error("Check the pivot length, time scale and resting angle.");
  return {input:points[0].value,x:points.map(p=>p.t-points[0].t),y:points.map(p=>p.value),start:times[peaks[0].i],initial:peaks[0].v*180/Math.PI};
}

// Signed trajectories for a passive physical pendulum, released from rest.
// The offset is an effective length for this pivot family. Never move an anchor.
export function swingSeries(degrees:number,times:number[],p:Params,lengthMm:number){
  const length=lengthMm+(p.pivotOffsetMm??0);
  if(!(length>=35&&length<=10020)||times.length>4000)throw Error("Check the effective pivot length.");
  const g=gravity/length, drag=p.damping;
  const a=(q:number,v:number)=>-g*Math.sin(q)-drag*v;
  let q=degrees*Math.PI/180,v=0,t=0;
  return times.map(end=>{
    if(!Number.isFinite(end)||end<t||end>120)throw Error("Use increasing times up to 120 seconds.");
    const n=Math.max(1,Math.ceil((end-t)*400)),h=(end-t)/n;
    for(let i=0;i<n;i++){
      const k1=a(q,v),u2=v+h*k1/2,k2=a(q+h*v/2,u2);
      const u3=v+h*k2/2,k3=a(q+h*u2/2,u3),u4=v+h*k3,k4=a(q+h*u3,u4);
      q+=h*(v+2*u2+2*u3+u4)/6;
      v+=h*(k1+2*k2+2*k3+k4)/6;
    }
    t=end;
    return q*180/Math.PI;
  });
}

// Timestamp plateau centres, then refine the measured extremum locally.
// Only the initial turning point sets the initial state.
export function signedTrial(x:number[],y:number[],lengthMm:number){
  const peak=swingTrace(x,y,lengthMm);
  const j=x.indexOf(peak.start),direction=Math.sign(y[j]);
  let last=j;
  while(last+1<x.length&&y[last+1]===y[j])last++;
  const middle=(x[j]+x[last])/2;
  let shift=0;
  const w=Math.min(.09,Math.sqrt(lengthMm/gravity)*.42);
  // Least-squares quadratic timing near the tip of the first measured lobe.
  let s0=0,s1=0,s2=0,s3=0,s4=0,b0=0,b1=0,b2=0;
  x.forEach((time,i)=>{
    const t=time-middle;if(Math.abs(t)>w)return;
    const z=direction*y[i];
    s0++;s1+=t;s2+=t*t;s3+=t**3;s4+=t**4;b0+=z;b1+=z*t;b2+=z*t*t;
  });
  const A=s2-s1*s1/s0,B=s3-s1*s2/s0,C=s4-s2*s2/s0;
  const D=b1-b0*s1/s0,E=b2-b0*s2/s0;
  const vertex=-(D*C-B*E)/(2*(A*E-B*D));
  if(s0>=6&&Math.abs(vertex)<w/2&&A*E<B*D)shift=vertex;
  const t0=middle+shift,xx:number[]=[],yy:number[]=[];
  for(let i=j;i<x.length&&x[i]-t0<=12;i++)if(x[i]>=t0){xx.push(x[i]-t0);yy.push(y[i]*180/Math.PI)}
  if(xx.length<50||xx.at(-1)!<2)throw Error("Record a longer swing at a higher frame rate.");
  return {initial:peak.initial,x:xx,y:yy};
}
