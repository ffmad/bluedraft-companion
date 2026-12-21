// Sparse motion evidence on decoded pictures. A track is a hypothesis about
// a texture patch in screen space. No scene, object, camera or rig identity.
const W=480,H=270,R=6,waypoint=8
function luma(rgb){
  const out=new Uint8Array(W*H)
  for(let i=0,j=0;i<out.length;i++,j+=3)out[i]=(54*rgb[j]+183*rgb[j+1]+19*rgb[j+2])>>8
  return out
}
function candidates(image){
  // Spread features across the image so one highly textured subject can't
  // starve the surrounding action. Reject pure edges (aperture ambiguity).
  const tiles=new Map()
  for(let y=R+2;y<H-R-1;y+=4)for(let x=R+2;x<W-R-1;x+=4){
    let xx=0,xy=0,yy=0
    for(let j=-4;j<=4;j+=2)for(let i=-4;i<=4;i+=2){
      const o=(y+j)*W+x+i,dx=image[o+1]-image[o-1],dy=image[o+W]-image[o-W]
      xx+=dx*dx;xy+=dx*dy;yy+=dy*dy
    }
    const score=(xx*yy-xy*xy)/(xx+yy+1)
    if(score<1150)continue
    const cell=Math.floor(y/45)*8+Math.floor(x/60)
    if(!tiles.has(cell)||tiles.get(cell).score<score)tiles.set(cell,{x,y,score})
  }
  return [...tiles.values()]
}
function locate(a,b,x,y){
  const off=y*W+x
  let sx=0,sxx=0
  for(let j=-R;j<=R;j+=2)for(let i=-R;i<=R;i+=2){
    const xr=a[off+j*W+i]
    sx+=xr;sxx+=xr*xr
  }
  const count=49,va=count*sxx-sx*sx
  if(va<51200)return null
  let peak=.76,X,Y
  for(let v=Math.max(R,y-9);v<=Math.min(H-R-1,y+9);v++)for(let u=Math.max(R,x-9);u<=Math.min(W-R-1,x+9);u++){
    const pos=v*W+u
    let sy=0,syy=0,sxy=0
    for(let j=-R;j<=R;j+=2)for(let i=-R;i<=R;i+=2){
      const k=j*W+i,z=b[pos+k]
      sy+=z;syy+=z*z;sxy+=a[off+k]*z
    }
    const vb=count*syy-sy*sy
    if(vb<=0)continue
    const score=(count*sxy-sx*sy)/Math.sqrt(va*vb)
    if(score>peak){peak=score;X=u;Y=v}
  }
  return X==null||Math.abs(X-x)>=9||Math.abs(Y-y)>=9?null:{x:X,y:Y,score:peak}
}
function follow(before,after,path){
  const p=path.at(-1),q=locate(before,after,p.x,p.y)
  if(!q)return false
  const r=locate(after,before,q.x,q.y)
  if(!r||Math.hypot(p.x-r.x,p.y-r.y)>1.5)return false
  path.push(q)
  return true
}
function tracks(images){
  const out=[]
  for(const origin of candidates(images[0])){
    const path=[origin]
    for(let i=1;i<images.length;i++)if(!follow(images[i-1],images[i],path))break
    if(path.length!==images.length)continue
    const end=path.at(-1),mid=path[Math.floor((path.length-1)/2)]
    const dx=end.x-origin.x,dy=end.y-origin.y
    const certainty=Math.min(...path.slice(1).map(p=>p.score))
    const d=Math.hypot(dx,dy)
    out.push({x:origin.x,y:origin.y,dx,dy,mid:[mid.x,mid.y],d,certainty:Math.round(certainty*100)/100})
  }
  return out.sort((a,b)=>b.d-a.d)
}
export function motionTracks(movie,signal){
  const {times,pixels}=movie
  const evidence=[]
  let start=0
  while(start<times.length-1){
    signal.throwIfAborted()
    let end=start+1
    while(end<times.length-1&&times[end]-times[start]<.98)end++
    if(times.at(-1)-times[end]<.25)end=times.length-1
    const count=Math.min(end-start,Math.max(2,Math.ceil((times[end]-times[start])*12)))
    const samples=Array.from({length:count+1},(_,i)=>start+Math.round((end-start)*i/count))
    const paths=tracks(samples.map(i=>luma(pixels(i))))
    const selected=[]
    for(const p of paths){
      if(p.d<2||selected.some(q=>Math.hypot(p.x-q.x,p.y-q.y)<55))continue
      selected.push(p)
      if(selected.length>=waypoint)break
    }
    evidence.push({from:+times[start].toFixed(3),to:+times[end].toFixed(3),
      tracks:paths.length,anchors:paths.filter(p=>p.d<2).length,
      motion:selected.map(p=>[p.x,p.y,p.dx,p.dy,p.certainty])})
    start=end
  }
  return evidence
}
