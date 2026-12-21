// A local section through a measured point. Each segment is interpolated on
// one actual triangle of a named solid. No silhouette guesses or gap filling.
// Coordinates are in mm, with the witness at the origin and +Y upwards.
export function claySection(previous,current,point,center,gap) {
  if(!point||!Number.isFinite(gap)||gap<=0)return;
  const norm=v=>v.map(c=>c/Math.hypot(...v));
  const r=point.map((p,i)=>p-center[i]);
  const x=Math.hypot(r[0],r[2])>1e-6?norm([r[0],0,r[2]]):[1,0,0];
  const extent=Math.max(1.5,gap*6);
  function profile(tris){
    const lines=[];
    for(let i=0;i<tris.length;i+=9){
      const dist=k=>(tris[i+k]-point[0])*x[2]-(tris[i+k+2]-point[2])*x[0];
      const a=dist(0),b=dist(3),c=dist(6);
      if(Math.max(a,b,c)<0||Math.min(a,b,c)>=0)continue;
      const cuts=[];
      function edge(j,k,start,end){
        if((start<0)===(end<0))return;
        const f=start/(start-end);
        const axis=n=>tris[i+j+n]-point[n]+(tris[i+k+n]-tris[i+j+n])*f;
        cuts.push([axis(0)*x[0]+axis(2)*x[2],axis(1)]);
      }
      edge(0,3,a,b);edge(3,6,b,c);edge(6,0,c,a);
      if(cuts.length!==2)continue;
      const [[u,v],[s,t]]=cuts;
      // Clip both orthogonal intervals to the same diagram window.
      let lo=0,hi=1;
      for(const [p,d,w] of [[u,s-u,extent],[v,t-v,.56*extent]]){
        if(Math.abs(d)<1e-10){
          if(Math.abs(p)>w)hi=-1;
        }else{
          const l=(-w-p)/d,h=(w-p)/d;
          lo=Math.max(lo,Math.min(l,h));hi=Math.min(hi,Math.max(l,h));
        }
      }
      if(hi-lo<=1e-9)continue;
      const endpoints=[u+(s-u)*lo,v+(t-v)*lo,u+(s-u)*hi,v+(t-v)*hi];
      if(endpoints.every(Number.isFinite))lines.push(endpoints.map(n=>Number(n.toFixed(4))));
      if(lines.length>160)return;
    }
    return lines.length?lines:undefined;
  }
  const before=profile(previous),after=profile(current);
  if(before&&after)return {before,after,extent};
}
