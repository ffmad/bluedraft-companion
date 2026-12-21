import {Kit,palette,d,V,Q,seed,unit,Z,world,tau,PI,clip} from './geometry.mjs'
import { Color } from 'three'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {IcosahedronGeometry} from 'three'
const {sin,cos,pow,abs,min,max,hypot,exp}=Math

const rows=115,cols=240,spanX=2500,spanY=1100
const worldX=s=>(s-.45)*spanX,worldY=t=>(t-.5)*spanY

// Keep the dolly and body on a smooth grade. Feet and tires must follow
// the actual triangles, including the fine relief under the gravel.
export function ground(hash,terrain){
  const rise=terrain==='scree'?2.5:1.7,phase=hash%97/23,R=seed(hash)
  const guide=(x,y)=>-x*.024+rise*sin(x/83+phase)+.92*cos(y/44+x/160)+.42*sin(y/23)
  const heights=new Float32Array((rows+1)*(cols+1))
  for(let j=0;j<=rows;j++)for(let i=0;i<=cols;i++){
    const x=worldX(i/cols),y=worldY(j/rows)
    const noise=R()
    if(terrain==='dunes'){
      // A windward slope with a shorter lee face. The larger forms start
      // outside the path so the macro tracking camera stays unobstructed.
      const swell=clip((max(y,(x-550)*.75)-124)/314)
      const wave=sin(y/39+sin(x/147+phase)*1.5+x/124)+.28*sin(y/19+x/89)
      const ripple=sin(.18*y+.09*x+sin(x/53+phase)*2.1)
      heights[j*(cols+1)+i]=guide(x,y)+swell*swell*(65+37*wave)+.48*ripple-.12*noise
    }else heights[j*(cols+1)+i]=guide(x,y)-.18-.48*noise-.25*sin(x*.32+y*.7)
  }
  const sample=(x,y)=>{
    const gx=(x/spanX+.45)*cols,gy=(y/spanY+.5)*rows
    if(gx<0||gx>cols||gy<0||gy>rows)return guide(x,y)
    const i=min(cols-1,Math.floor(gx)),j=min(rows-1,Math.floor(gy))
    const u=gx-i,v=gy-j,a=j*(cols+1)+i
    // Kit.surface splits each cell along the lower-left to upper-right diagonal.
    return (1-max(u,v))*heights[a]+min(u,v)*heights[a+cols+2]+abs(u-v)*heights[a+(u>v?1:cols+1)]
  }
  return Object.assign(sample,{guide})
}
export function soilMesh(kit,elevation){
  kit.surface('soil3',rows,cols,(t,s)=>{
    const x=worldX(s),y=worldY(t)
    return V(x,y,elevation(x,y))
  })
}

function tint(a,b,w) {
  return new Color('#'+a).lerp(new Color('#'+b),w).getHexString()
}
export async function landscape(save,out,plan,b,hash,elevation) {
 const paletteTable={...palette}
 const kit=()=>new Kit(paletteTable)
 const plant=b.terrain==='meadow'||b.terrain==='tundra'
 const twilight=b.time==='dusk',sand=b.terrain==='dunes'
 const ridgeTint=sand?new Color('#'+b.earth).multiplyScalar(.68).toArray():[.155,.161,.10]
 const lightTint=new Color('#'+b.horizon).toArray()
// Radiance sky, parameterised by azimuth and altitude. Cool vaulted fill, dim amber horizon.
async function air(file){
 const w=1536,h=w/2,blocks=[Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y '+h+' +X '+w+'\n')]
 for(let y=0;y<h;y++){
  const line=Buffer.alloc(4*w)
  const alt=PI*(.5-(y+.5)/h)
  for(let x=0;x<w;x++){
   const a=x/w*tau
   const c=.52*sin(9*a+sin(alt*16)+.75*sin(a*7))+.35*cos(alt*35+3*sin(a*3))+.32*cos(a*18+alt*35)+.19*cos(alt*47-24*a)+.10*sin(alt*120+19*a)
   const haze=max(.09,.34+c*.223),dusk=clip(1-(alt+.15)*1.55),earth=clip((-alt-.055)*2.8)
   const d=dusk*dusk*(3-2*dusk),horizon=haze*(1-.84*earth)
   const sky=(.92+.15*c+.35*sin(a*2+.3))*(1-d)
   const rgb=[sky*.78+horizon*d*1.18,sky*.87+horizon*d*1.012,sky*1.06+horizon*d*.627]
   const ridge=.043+.026*sin(a*6+hash)+.021*cos(13*a)+.008*sin(22*a)+.003*sin(a*85)
   const hill=clip((ridge-alt)*60)
   for(let k=0;k<3;k++){
     const sun=rgb[k]*(.79+.64*lightTint[k])*(twilight?[.69,.78,1.06][k]:1)
     rgb[k]=sun*(1-hill)+hill*ridgeTint[k]*(.91+c*.20)
   }
   if(!rgb.every(n=>Number.isFinite(n)&&n>0))throw Error("Invalid sky")
   const e=Math.ceil(Math.log2(max(...rgb)))
   for(let k=0;k<3;k++)line[k*w+x]=min(255,rgb[k]*pow(2,8-e))
   line[3*w+x]=e+128
  }
  blocks.push(Buffer.from([2,2,w>>8,w&255]))
  for(let b=0;b<line.length;b+=128)blocks.push(Buffer.from([128]),line.subarray(b,b+128))
 }
 await writeFile(file,Buffer.concat(blocks))
}

const soil=['876849','726247','846e4a','535134','ad9970','a88051','695339','5a5231','af9361']
  .map(c=>tint(b.earth,c,b.terrain==='meadow'?.35:.12))
const straw=['997135','ac8b44','885831','847832','536132','50642b','c19b4f','b79a41','885126','a66226','a47038']
  .map((c,i)=>tint(b.foliage,c,.25+.051*i))
const petals=[b.petal,tint(b.petal,b.accent,.21),b.accent,tint(b.accent,'fffbe8',.32),b.petal,tint(b.petal,'ffb681',.21)]
soil.forEach((c,i)=>paletteTable['soil'+i]=[c,.57+(i%4)*.09])
straw.forEach((c,i)=>paletteTable['grass'+i]=[c,.55,.01,.52])
petals.forEach((c,i)=>paletteTable['petal'+i]=[c,.365,.015,.67])
Object.assign(paletteTable,{stem:['82713c',.65,0,.27],heart:['fcc740',.39,.09,.48],seedhead:['e7b564',.43,.02,.51]})
function stone(k,m,c,r,R){
 const g=new IcosahedronGeometry(1,r>7?1:0)
 const pos=g.attributes.position
 for(let i=0;i<pos.count;i++){
  const x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i)
  const f=r*(1+.13*sin(x*13-y*12+z*2))
  pos.setXYZ(i,x*f,y*f*.8,z*f*.63)
 }
 g.computeVertexNormals()
 k.mesh(m,g,c,Q(R(-12,12),R(-26,26),R(0,360)))
}
async function floor(save){
 const k=kit(), R=seed(hash^0x78ca13fa)
 soilMesh(k,elevation)
 if(sand){
  // Wind ripples and stepped ridgelines instead of a line of boulders.
  for(let i=0;i<3;i++){
    const rise=94+i*40
    k.surface('soil'+(2*i+1),20,175,(t,s)=>{
      const x=(s-.45)*5100,crest=740+i*453+97*sin(x/382+i)
      const wave=rise*(1+.22*cos(x/173+i*2)+.14*sin(x/289-i))
      return V(x,crest+580*(t-.5),-62+(wave+62)*sin(PI*t)**1.7)
    })
  }
 }
 for(let i=0;i<(sand?245+1550*b.density:3100+2150*b.density);i++){
  const x=R(-860,1160),y=R(-285,272)
  const verge=abs(y)>b.span+15
  const r=.68+R()**4*(verge?12:3)
  const lane=laneDistance(b,y)
  if(!verge&&(lane<10 || r>1.15+Math.min(lane*.12,4)))continue
  stone(k,'soil'+Math.floor(R(0,9)),V(x,y,elevation(x,y)-r*(verge?.155:.69)),r,R)
 }
 for(let j=0;j<(sand?14*b.density:255);j++){
  const x=R(-700,980),y=(R()<.5?-1:1)*R(135,260),r=R(3.8,16)
  for(let i=0;i<5;i++)stone(k,'soil'+Math.floor(R(0,9)),V(x+R(-11,11),y+R(-9,9),elevation(x,y)-r*.24),r*R(.36,1.2),R)
 }
 // Three off-contact strips cut across the field. Their rocks never enter a foot lane.
 if(!sand)for(const y0 of freeLanes(b)){
  for(let n=0;n<80+110*b.density;n++){
   const x=R(-800,840),y=y0+R(-12,12),h=elevation(x,y)
   const l=R(.4,1.28)
   stone(k,'soil'+Math.floor(R(0,9)),V(x,y,h-.25),l*R(2,9),R)
   if(plant&&abs(y)>30){
    const ext=y<0?R(9,40):R(11,50)
    for(let i=0;i<7;i++)blade(k,V(x,y,h-1),R,l*ext*R(.51,1.15),.65)
   }
  }
 }
 // Layer fine low vegetation around the track and distant scree past the flower bed.
 if(plant)for(let j=0;j<1400*b.density;j++){
   const x=R(-740,890),y=(R()<.5?-1:1)*R(b.span+6,208)
   for(let i=0;i<6;i++)blade(k,V(x,y,elevation(x,y)-.7),R,R(6,21),.61)
 }
 if(!sand)for(let i=0;i<360;i++){
   const x=R(-1290,780),y=R(320,660),r=R(8,58)
   stone(k,'soil'+Math.floor(R(0,9)),V(x,y,elevation(x,y)-r*.26),r,R)
 }
 await save('Ground',k)
}
function blade(k,p,R,h,thick=1){
 const a=R(0,tau),tilt=R(-.46,.63)*h,lift=R(.1,.44)*h,twist=R(-1.2,1.2),w=R(.34,1.08)*thick
 const root=p.clone().addScaledVector(unit(a),R(-2.4,2.4))
 const along=t=>root.clone().addScaledVector(unit(a),t*tilt+t*t*lift).addScaledVector(Z,h*t*(1-.31*t*t))
 const color='grass'+Math.floor(R(0,straw.length))
 k.surface(color,4,1,(t,u)=>along(t).addScaledVector(unit(a+PI*.5+t*twist),(2*u-1)*w*(1-t*.991)))
 if(R()<.043){
  const tip=along(1)
  for(let i=0;i<4;i++)k.ell('seedhead',tip.clone().addScaledVector(Z,i*1.9).addScaledVector(unit(a),i*1.1),[.52,.48,1.43],Q(0,27,a/d),5)
 }
}
function flower(k,p,R,h,pick){
 const dx=R(-.17,.18)*h,dy=R(-.15,.15)*h
 const at=t=>p.clone().add(V(dx*t**1.6,dy*t*t,h*t))
 k.surface('stem',6,5,(t,u)=>at(t).addScaledVector(unit(tau*u),.34+.37*(1-t)))
 const centre=at(1),a=R(0,tau),sz=R(5.8,10.7),count=R()>.52?5:6,q=Q(R(-37,34),R(-24,25),0)
 const color=pick??Math.floor(R(0,6))
 for(let i=0;i<count;i++){
  const ang=a+i*tau/count,rad=sz*R(.82,1.2),ax=unit(ang),wd=unit(ang+PI*.5),rise=R(.38,1.01)
  const m='petal'+(R()<.22?min(5,color+1):color)
  k.surface(m,5,4,(t,u)=>{
   const b=u*2-1
   return ax.clone().multiplyScalar(rad*(.044+t-.044*t*b*b)).addScaledVector(wd,rad*.321*b*sin(.2+2.85*t))
    .addScaledVector(Z,rad*(rise*t**1.37+.132*b*b*t+.08*sin(PI*t)+.026*sin(u*9)*t*t)).applyQuaternion(q).add(centre)
  })
 }
 k.ell('heart',centre,[1.7,1.7,2.4],q,8)
 for(let j=0;j<2;j++){
  const a=R(0,tau),base=at(.2+.22*j)
  k.surface('grass5',4,2,(t,u)=>base.clone().addScaledVector(unit(a),t*12).addScaledVector(unit(a+PI*.5),(u-.5)*3*sin(PI*t+.01)).addScaledVector(Z,18*t-4*t*t))
 }
}
// Each cell pivots at soil level. Slightly staggered neighbouring waves avoid coherent billboard motion.

 await air(join(out,'Daylight.hdr'))
 plan.env={path:'Daylight.hdr',ev:b.time==="noon"?-.35:-.81,bg_ev:-.12}
 await floor(save)
 for(const s of [-1,1]){
  if(!plant)continue
  for(let j=0;j<18;j++){
   const R=seed(hash+j*79+s*291),k=kit(),x0=-980+j*136,y0=s*232,z0=elevation(x0,y0)
   const p=(x,y)=>V(x-x0,y-y0,elevation(x,y)-z0-2.6)
   for(let i=0;i<85*b.density;i++){
    const x=x0+R(-67,68),y=s*(b.span+11+225*R()**1.4)
    const lift=.9+.22*sin(x*.028+y*.011)+.11*sin(1.13*x+23)
    const h=(s<0?R(22,64):R(65,162))*lift
    for(let u=0;u<7;u++)blade(k,p(x,y),R,h*R(.33,1.18))
   }
   for(let i=0;i<24*b.density;i++){
    const x=x0+R(-68,68),y=s*R(b.span+7,b.span+49)
    for(let u=0;u<5;u++)blade(k,p(x,y),R,R(21,66),.72)
   }
   const total=(s<0?2:14)*b.density*(b.terrain==="tundra"?.22:1)
   for(let i=0;i<total;i++){
    const x=x0+R(-60,60),y=s*R(142,s>0?325:250)
    const tall=s>0?R(78,159)+12*sin(x/75):R(18,43)
    flower(k,p(x,y),R,tall)
   }
   const phase=R(0,6),gust=t=>sin(x0*.009+.01*y0+t*1.63)+.49*sin(3.9*t+phase)
   await save((s>0?'Down':'Up')+'wind'+j,k,t=>[[x0,y0,z0],[b.wind*.76*gust(t),b.wind*3.8*gust(t),b.wind*.15*sin(phase+t)]],6)
  }
 }
 for(let j=0;j<18*b.pollen;j++){
  const k=kit(),R=seed(hash+63+j*173)
  for(let i=0;i<38;i++){
   const b=R(.091,.38)
   k.ell('grain',[R(-850,980),R(-139,400),R(72,265)],b,Q(),5)
  }
  await save('Drift'+j,k,t=>[[13*t+4*sin(t*1.32+j),4*cos(1.7*t+j)+3*t,8*sin(t*.6+3*j)+1.1*t],[0,0,0]],5)
 }
}

function laneDistance(b,y) {
  const tracks=b.motion==='walk'?Array.from({length:b.count/2},(_,j)=>b.span*Math.sin((j+.5)*Math.PI/(b.count/2))):[59]
  return Math.min(...tracks.map(t=>Math.abs(Math.abs(y)-t)))
}
function freeLanes(b){
  return [-79,-38,0,38,79].filter(y=>laneDistance(b,y)>23)
}
