// A window on actual playback, never a deduction from the written score.
// Hann-windowed radix-2 spectrum. Analyse left/right separately so signals
// with opposite phase remain audible. Frequency peaks need not be pitches.
const size=2048,rate=24000
const wnd=Float64Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(size-1)))
function band(pcm,start,c){
  const re=new Float64Array(size),im=new Float64Array(size)
  for(let i=0,j=0;i<size;i++){
    const k=(start+i)*4+2*c
    if(k>=0&&k+1<pcm.length)re[j]=wnd[i]*pcm.readInt16LE(k)/32768
    let bit=size>>1
    for(;j&bit;bit>>=1)j^=bit
    j|=bit
  }
  for(let n=2;n<=size;n*=2){
    const x=Math.cos(-2*Math.PI/n),y=Math.sin(-2*Math.PI/n)
    for(let i=0;i<size;i+=n){
      let a=1,b=0
      for(let j=i;j<i+n/2;j++){
        const k=j+n/2,u=a*re[k]-b*im[k],v=a*im[k]+b*re[k]
        re[k]=re[j]-u;im[k]=im[j]-v;re[j]+=u;im[j]+=v
        const t=a*x-b*y
        b=a*y+b*x;a=t
      }
    }
  }
  return Float64Array.from({length:size/2},(_,i)=>re[i]**2+im[i]**2)
}
function partials(pcm,start){
  const left=band(pcm,start,0),right=band(pcm,start,1)
  const p=left.map((v,i)=>(v+right[i])/2),peaks=[]
  let energy=0
  for(let i=1;i<p.length-1;i++){
    energy+=p[i]
    if(i<4||p[i]<1e-6||p[i]<=p[i-1]||p[i]<p[i+1])continue
    const a=Math.log(p[i-1]+1e-12),b=Math.log(p[i]),c=Math.log(p[i+1]+1e-12)
    const hz=Math.round((i+.5*(a-c)/(a-2*b+c))*rate/size)
    peaks.push({hz,energy:p[i]+p[i-1]+p[i+1]})
  }
  return peaks.sort((a,b)=>b.energy-a.energy).filter(k=>k.energy>.04*energy)
    .slice(0,4).map(k=>[k.hz,Math.round(100*k.energy/energy)])
}
export function acousticCues(pcm,signal){
  if(signal.quiet)return []
  const times=signal.accents.slice()
  // With no clear transients, include the loudest sustained passage.
  if(!times.length)times.push(signal.windows.reduce((a,b)=>a.level>b.level?a:b).at)
  return times.map((t,i)=>{
    const start=Math.round(t*50)
    const rows=signal.windows.slice(start,Math.min(start+60,Math.round((times[i+1]??Infinity)*50)))
    const peak=rows.slice(0,6).reduce((m,r)=>Math.max(m,r.level),-96)
    const fell=rows.findIndex((r,j)=>j>0&&r.level<=peak-20&&rows[j+1]?.level<=peak-20)
    const samples=[0,7,17,30].filter(k=>k<rows.length).map(k=>{
      const sample=start+k
      return [rows[k].at,rows[k].level,partials(pcm,sample*480)]
    })
    return {at:t,peak,drop20Ms:fell>0?fell*20:null,samples}
  })
}
