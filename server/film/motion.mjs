import {Color} from 'three'
import {Kit,palette,d,V,Q,Euler,unit,Z,X,Y,world,tau,PI,clip} from './geometry.mjs'
const {cos,sin,abs,atan2,hypot}=Math
const sole=2.85
function shell(k,b){
  const h=b.shellHeight,r=b.shellWidth/2
  // Fair the profile at high resolution, keeping every supplied outline station.
  const points=b.profile.map(([z,w])=>[(z-.5)*h,r*w])
  const radius=z=>{
    const j=Math.max(1,points.findIndex(([a])=>a>=z))
    const [x,u]=points[j-1],[y,v]=points[j]
    return u+(v-u)*clip((z-x)/(y-x))
  }
  k.lathe('paint',[0,0,0],points,Q(),96)
  for(const [level,mat,w] of [[-.018,'joints',.68],[-.39,'edge',.63],[.365,'linen',.48]]){
    k.hoop(mat,[0,0,h*level],Z,radius(h*level),w,96)
  }
  const side=(a,z,off=0)=>unit(a).multiplyScalar(radius(z)+off).addScaledVector(Z,z)
  const lensR=Math.min(b.lensRadius,h*.26,b.eyes===3?r*.255:r*.353)
  const spacing=Math.max(b.separation,Math.asin(lensR*1.14/r)/d)
  const angles=b.eyes===1?[Math.min(0,b.yaw+44)]:b.eyes===2?[-spacing,spacing]:[-2*spacing,0,2*spacing]
  for(const angle of angles){
    const a=angle*d,l=lensR,q=Q(0,0,angle)
    const p=(x,y=0,z=0)=>world(side(a,h*.05),q,[x,y,z])
    k.tube('joints',p(-l*.62),p(2),l*1.08,l,64)
    k.hoop('edge',p(2),unit(a),l*.96,.85,64)
    k.hoop('onix',p(2.7),unit(a),l*.85,1.3)
    k.ell('glass',p(2),[l*.235,l*.89,l*.89],q,56)
    for(let j=-6;j<=6;j++)for(let i=-6;i<=6;i++){
      const rho=hypot(i,j)
      const show=b.optics==='diamond'?abs(i)+abs(j)<=6:b.optics==='bars'?abs(i)%2===0&&abs(j)<5-abs(i)*.48:
        b.optics==='ring'?rho<6&&rho>=4:rho<4
      if(show){
        const v=l*.089
        k.ell('led',p(2+l*.235*Math.sqrt(1-(rho*.1)**2)+.12,i*v,j*v),[.23,v*.31,v*.31],q,8)
      }
    }
    k.ell('frost',p(2+l*.196,-l*.47,l*.33),[.19,.44,.72],q,10)
  }
  for(const s of [-1,1]){
    const a=s*106*d,v=unit(a),at=x=>side(a,0,x)
    k.tube('edge',at(-9),at(2),16,15,48)
    k.hoop('trim',at(2),v,14.7,1)
    k.tube('joints',at(2),at(3),13.6)
    k.tube(b.shoulders==='lamps'?'led':'trim',at(2),at(4),4)
    for(let j=0;j<16;j++){
      const u=tau*j/16
      k.box('nickel',world(at(3),Q(0,0,a/d),[0,9*cos(u),9*sin(u)]),[1.4,6,1.4],.4,Q(u/d+(b.shoulders==='turbines'?26:0),0,a/d))
    }
  }
  for(const [a,z,w,l,m] of b.panels){
    k.box('joints',side(a*d,h*(z-.5),-1),[5,w+1,l+1],.64,Q(0,0,a))
    k.box(m,side(a*d,h*(z-.5),1.5),[1,w,l],.42,Q(0,0,a))
  }
  for(let i=0;i<b.aerials;i++){
    const side=i-(b.aerials-1)/2,base=V(-r*.19,side*r*.59,h*.33)
    const tip=base.clone().add(V(-4-i,side*6,28+(i%2)*7))
    k.tube('edge',base,tip,.82,.39)
    k.tube('joints',base,base.clone().lerp(tip,.42),2.7,1.6)
    k.ell('trim',tip,1.25)
    k.ell('lamp',tip.addScaledVector(Z,.92),.62)
  }
  const eye=side(d*angles[0],h*.05,4)
  return [eye.x,eye.z,-eye.y].map(v=>v/1000)
}

export function mechanism(b,seconds,terrain){
  const paint={porcelain:[.26,.05,.085],alloy:[.29,.78,0],enamel:[.21,.12,0],rubber:[.72,.01,0]}
  const materials={...palette,paint:[b.paint,...paint[b.body]],joints:[b.joints,.34,.26],trim:[b.trim,.27,.63],
    led:[b.led,.2,.18,0,new Color('#'+b.led).multiplyScalar(1.22).toArray()]}
  // Recall is bound to part_shell, never to the running gear.
  const kit=()=>new Kit(materials)
  const head=new Kit({...materials,paint:[b.paint,b.roughness??paint[b.body][0],...paint[b.body].slice(1)]})
  const base=kit(),anchor=shell(head,b)
  const forward=t=>(t-seconds/2)*b.speed,phase=t=>tau*t*b.cycles
  const guide=terrain.guide||terrain
  const centre=t=>{
    const x=forward(t),p=phase(t),lift=b.motion==='walk'?1.47*sin(p*2-.5):b.motion==='hover'?13+6*sin(p*.32):-14
    const grade=atan2(guide(x+34,0)-guide(x-34,0),68)
    return {p:V(x,b.motion==='walk'?1.5*sin(p):0,guide(x,0)+55+lift),
      q:Q(b.motion==='walk'?1.43*sin(p):0,-grade/d+.7*cos(p*2),1.5*sin(p))}
  }
  const headPose=t=>{
    const {p,q}=centre(t)
    return [world(p,q,[0,0,15+b.shellHeight*.5]),Euler(q.multiply(Q(0,1.24*sin(phase(t)-.5),3*sin(t*1.66)-2)))]
  }
  base.lathe('joints',[0,0,0],[[-19,0],[-19,22],[-16,32],[-7,41],[6,43],[13,36],[18,29],[18,0]])
  for(const z of [-12,-8,9,13])base.hoop(z===-12?'trim':'edge',[0,0,z],Z,z===9?40:36,.8)
  for(let i=0;i<25;i++)base.box('dark',unit(i*tau/25).multiplyScalar(39),[5,5.6,13],1.25,Q(0,0,i*360/25))
  const duty=.61,U=55,L=79,contacts=[]
  function leg(t,i){
    const m=b.count/2,j=i%m,s=i<m?-1:1
    const a=s*PI*(j+.5)/m,{p,q}=centre(t)
    const hip=world(p,q,[38*cos(a),38*sin(a),0])
    const f=t*b.cycles+((j+(s>0?1:0))%2)*.5+.017*sin(i*2),u=f-Math.floor(f)
    const v=clip((u-duty)/(1-duty)),ease=v**3*(10-15*v+6*v*v)
    const x=forward(t+(duty*.5-u+ease)/b.cycles)+b.span*cos(a),y=b.span*sin(a)
    const toe=V(x,y,terrain(x,y)+sole+b.lift*sin(PI*v)**2)
    const dir=toe.clone().sub(hip),r=dir.length(),yaw=atan2(dir.y,dir.x)
    const angle=atan2(dir.z,hypot(dir.x,dir.y))+Math.acos((r*r+U*U-L*L)/(2*r*U))
    const knee=hip.clone().addScaledVector(unit(yaw),U*cos(angle)).addScaledVector(Z,U*sin(angle))
    const lower=toe.clone().sub(knee)
    if(!Number.isFinite(angle))throw Error('Foot target exceeds reach')
    return {hip,knee,toe,planted:u<=duty,upper:[0,-angle/d,yaw/d],lower:[0,-atan2(lower.z,hypot(lower.x,lower.y))/d,yaw/d]}
  }
  async function emit(save){
    await save('Canopy',head,headPose)
    await save('Drive',base,t=>{const {p,q}=centre(t);return [p,Euler(q)]})
    if(b.motion==='walk'){
      const top=kit(),shin=kit()
      top.ell('joints',[0,0,0],10.7)
      top.tube('nickel',[0,0,0],[U,0,0],5.2)
      top.sweep('paint',U,[[.09,0],[.09,8],[.15,10.2],[.32,11.2],[.71,8.65],[.79,7.4],[.79,0]],2)
      for(const x of [.19,.72])top.hoop(x===.19?'trim':'joints',[x*U,0,1.33],X,x===.19?10.4:8.4,.73)
      top.ell('joints',[U,0,0],8.8)
      top.tube('trim',[U,-9,0],[U,9,0],4.7)
      shin.ell('edge',[0,0,0],7.1)
      shin.tube('nickel',[0,0,0],[14,0,0],5)
      const bow=Math.min(b.arc,13)
      shin.sweep('paint',L,[[0,0],[.04,6],[.1,8.7],[.23,9.65],[.52,8.1],[.8,5.4],[.93,3.3],[.94,0]],bow,.88)
      shin.tube(b.foot==='boot'?'trim':'rubber',[L*.851,0,.5*bow],[L,0,0],b.foot==='talon'?3.2:4,2.43)
      shin.ell('rubber',[L,0,0],sole,Q(),16)
      for(let i=0;i<b.count;i++){
        await save('Link'+i,top,t=>{const l=leg(t,i);return [l.hip,l.upper]})
        await save('Toe'+i,shin,t=>{const l=leg(t,i);return [l.knee,l.lower]})
        for(let n=-2;n<=seconds*240;n++){
          const t=n/240
          if(!leg(t-1/240,i).planted&&leg(t,i).planted)contacts.push(t)
        }
      }
    }else if(b.motion==='hover'){
      // A hollow duct cradles a separately rotating impeller. Opposite
      // corners rotate together. Keep struts clear of the swept blades.
      const duct=kit(),arm=kit()
      duct.lathe('paint',[0,0,0],[[-7,20],[-7,22.5],[-6,23.5],[4.8,24],[7,22.5],[7,20.5],[5,19],[-5,19],[-7,20]],Q(),64)
      duct.hoop('edge',[0,0,6.5],Z,20.1,1)
      duct.hoop('trim',[0,0,-6],Z,22.8,.86)
      duct.hoop('led',[0,0,-4.3],Z,23.5,.47)
      duct.tube('joints',[0,0,-6.4],[0,0,-1.8],5.1,4.1)
      for(let i=0;i<3;i++){
        const a=i*tau/3
        duct.box('edge',[12*cos(a),12*sin(a),-4.5],[16,2.4,1.7],.4,Q(0,0,a/d))
      }
      arm.tube('joints',[0,0,0],[1,0,0],.5,.36)
      const fans=[-1,1].map(sign=>{
        const fan=kit()
        fan.tube('nickel',[0,0,-1.9],[0,0,3.6],4.5,4)
        fan.ell('trim',[0,0,3.6],[4,4,1.9])
        for(let j=0;j<7;j++){
          const a=j*tau/7
          fan.box('dark',[10.8*cos(a),10.8*sin(a),1.6],[14.1,4.9,1.15],.45,Q(26*sign,0,a/d))
        }
        return fan
      })
      for(let i=0;i<4;i++){
        const x=i%2?46:-46,y=i<2?-61:61,sign=x*y>0?1:-1
        const pose=t=>{const {p,q}=centre(t);return [world(p,q,[x,y,-12]),q]}
        await save('Axle'+i,arm,t=>{
          const a=centre(t).p,v=pose(t)[0].sub(a)
          return [a,[0,-atan2(v.z,hypot(v.x,v.y))/d,atan2(v.y,v.x)/d],[v.length()-21,12,12]]
        })
        await save('Pod'+i,duct,t=>{const [p,q]=pose(t);return [p,Euler(q)]})
        await save('Rotor'+i,fans[sign>0?1:0],t=>{
          const [p,q]=pose(t)
          return [p,Euler(q.multiply(Q(0,0,sign*(i*27+t*1175+6*sin(t*4)))))]
        })
      }
    }else{
      const m=b.count/2,wheel=kit()
      wheel.tube('edge',[0,-11,0],[0,11,0],18)
      wheel.hoop('rubber',[0,0,0],Y,19,6)
      for(const s of [-1,1]){
        wheel.tube('trim',[0,10*s,0],[0,12*s,0],14)
        wheel.tube('joints',[0,12*s,0],[0,13*s,0],11)
        for(let j=0;j<6;j++)wheel.box('nickel',[7*cos(j*PI/3),13*s,7*sin(j*PI/3)],[7,1.5,2],.52,Q(0,-60*j,0))
      }
      for(let i=0;i<2*m;i++){
        const x=(i%m-(m-1)/2)*59,y=(i<m?-1:1)*59
        const at=t=>{const {p,q}=centre(t),w=world(p,q,[x,y,-14]);w.z=terrain(w.x,w.y)+25;return w}
        const axle=kit();axle.tube('joints',[0,0,0],[1,0,0],.5)
        await save('Axle'+i,axle,t=>{const a=centre(t).p,v=at(t).sub(a);return [a,[0,-atan2(v.z,hypot(v.x,v.y))/d,atan2(v.y,v.x)/d],[v.length(),15,15]]})
        await save('Pod'+i,wheel,t=>[at(t),[0,t*b.speed/25/d,0]])
      }
    }
  }
  return {centre,headPose,forward,emit,leg,contacts,anchor,lower:L,upper:U,sole}
}
