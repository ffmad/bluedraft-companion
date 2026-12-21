// A seeded planting, in metres. Geometry is shared by instances. Wind and
// airborne pollen are sampled in world space at every shutter sample.
import {Document,NodeIO} from '@gltf-transform/core';
import {KHRMaterialsDiffuseTransmission} from '@gltf-transform/extensions';
import {Vector3,Quaternion,BufferGeometry,Float32BufferAttribute} from 'three';
const tau=Math.PI*2, up=new Vector3(0,1,0);
const v=(x,y,z)=>new Vector3(x,y,z);
const unit=(a)=>v(Math.cos(a),0,Math.sin(a));

export async function makeMeadow(cfg,file){
  let seed=cfg.seed>>>0;
  const rand=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296};
  const between=(lo,hi)=>lo+(hi-lo)*rand();
  const doc=new Document(),scene=doc.createScene('Field'), buffer=doc.createBuffer();
  const trans=doc.createExtension(KHRMaterialsDiffuseTransmission);
  const mat=(name,rgb,amount)=>{
    const m=doc.createMaterial(name).setBaseColorFactor([...rgb,1]).setRoughnessFactor(.68).setMetallicFactor(0).setDoubleSided(true);
    if(amount)m.setExtension('KHR_materials_diffuse_transmission',trans.createDiffuseTransmission().setDiffuseTransmissionFactor(amount));
    return m;
  };
  const leaf=[mat('sage',[.082,.191,.046],.38),mat('fern',[.124,.224,.042],.4),
    mat('bentgrass',[.31,.33,.093],.39),mat('wheat',[.53,.34,.092],.4)];
  const petals=[mat('porcelain',[.98,.89,.67],.58),mat('peach',[.98,.43,.21],.62),mat('buttercup',[.93,.57,.084],.55)];
  const pollen=mat('pollen',[1,.52,.07],.26);
  const dust=mat('motes',[.93,.73,.4],.36).setEmissiveFactor([.84,.55,.15]);
  const acc=(type,a)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(a);
  function species(name,draw){
    const mesh=doc.createMesh(name), bins=new Map();
    function surface(m,rows,cols,point){
      if(!bins.has(m))bins.set(m,{p:[],i:[]});
      const {p,i}=bins.get(m);
      for(let j=0;j<=rows;j++)for(let k=0;k<=cols;k++){
        const n=p.length/3; p.push(...point(j/rows,k/cols).toArray());
        if(j&&k)i.push(n-cols-2,n-cols-1,n,n-cols-2,n,n-1);
      }
    }
    function seedHead(m,c,r){
      surface(m,5,9,(t,u)=>c.clone().addScaledVector(unit(tau*u),r*Math.sin(Math.PI*t)).addScaledVector(up,r*.69*Math.cos(Math.PI*t)));
    }
    draw(surface,seedHead);
    for(const [m,{p,i}] of bins){
      const geo=new BufferGeometry().setIndex(i).setAttribute('position',new Float32BufferAttribute(p,3));
      geo.computeVertexNormals();
      mesh.addPrimitive(doc.createPrimitive().setMaterial(m).setIndices(acc('SCALAR',new Uint16Array(i)))
        .setAttribute('POSITION',acc('VEC3',geo.attributes.position.array))
        .setAttribute('NORMAL',acc('VEC3',geo.attributes.normal.array)));
      geo.dispose();
    }
    return mesh;
  }
  function grass(index){
    return species('tuft_'+index,(surface)=>{
      const m=leaf[index%4];
      for(let j=0;j<8;j++){
        const a=rand()*tau,axis=unit(a),root=axis.clone().multiplyScalar(rand()*.008);
        const h=between(.027,.106),bend=h*between(.22,.75),width=between(.0008,.0021),twist=rand()*1.4;
        surface(m,5,2,(t,u)=>root.clone().addScaledVector(axis,t*t*bend)
          .addScaledVector(up,h*(1.4*t-.53*t*t*t)+Math.abs(2*u-1)*width*.21*(1-t))
          .addScaledVector(unit(a+Math.PI*.5+t*twist),width*(2*u-1)*(1-.99*t*t)));
      }
    });
  }
  const bloomHeights=[];
  function flower(index){
    return species('bloom_'+index,(surface,seedHead)=>{
      const h=between(.135,.235),tilt=between(-.026,.026);
      bloomHeights[index]=h;
      const stem=t=>v(tilt*t*t,h*t,.007*Math.sin(4*t));
      surface(leaf[0],9,5,(t,u)=>stem(t).addScaledVector(unit(u*tau),.0012-.0006*t));
      for(let j=0;j<4;j++){
        const a=j*2.39,root=stem(.15+.145*j);
        surface(leaf[1],6,2,(t,u)=>root.clone().addScaledVector(unit(a),.04*t)
          .addScaledVector(up,.031*Math.sin(1.7*t)-.002*Math.sin(Math.PI*u))
          .addScaledVector(unit(a+Math.PI*.5),.007*(u*2-1)*Math.sin(Math.PI*t)));
      }
      const q=new Quaternion().setFromAxisAngle(v(1,0,0),between(.35,1.18));
      const center=stem(1),count=5+index%4,r=between(.014,.026);
      for(let j=0;j<count;j++){
        const a=tau*j/count,crinkle=between(.14,.49),len=r*between(.82,1.12);
        surface(petals[index%3],6,6,(t,u)=>{
          const w=u*2-1;
          return unit(a).multiplyScalar(len*(.08+t*(1-.17*w*w)))
            .addScaledVector(unit(a+Math.PI*.5),len*.46*w*Math.sin(t*2.55))
            .addScaledVector(up,len*(t*t*crinkle+w*w*.13*t+.035*Math.cos(10*w)*t**5))
            .applyQuaternion(q).add(center);
        });
      }
      seedHead(pollen,center,.0043);
      for(let k=0;k<8;k++) seedHead(pollen,unit(k*tau/8).multiplyScalar(.0039).addScaledVector(up,.002).applyQuaternion(q).add(center),.0011);
    });
  }
  const tufts=Array.from({length:8},(_,j)=>grass(j)),blooms=Array.from({length:9},(_,j)=>flower(j));
  const grain=species('airborne',(_,seedHead)=>seedHead(dust,v(0,0,0),.00067));
  const instances=[],angle=cfg.direction*Math.PI/180;
  function plant(mesh,x,y,z,scale,kind){
    const id='__field_'+instances.length, yaw=rand()*tau;
    const loc=v(x,z,-y).applyAxisAngle(up,angle).add(v(cfg.center[0],cfg.center[2],-cfg.center[1]));
    // The near verge can be mown for a low tracking shot. Taller stalks
    // still enter the bottom of frame without hiding the whole performer.
    const verge=y<0&&kind!=='dust'&&kind!=='accent'?(cfg.nearHeight??1):1;
    const size=scale*cfg.scale*verge;
    scene.addChild(doc.createNode(id).setMesh(mesh).setTranslation(loc.toArray()).setScale([size,size,size])
      .setExtras({blueDraftPlacementId:id}));
    instances.push({id,kind,loc,size,yaw,phase:rand()*tau,rot:new Quaternion().setFromAxisAngle(up,yaw)});
  }
  const s=cfg.scale;
  for(let j=0;j<440*cfg.density;j++){
    const x=between(-.5,.5)*cfg.length,y=between(-.5,.5)*cfg.depth;
    if(Math.abs(y)<cfg.pathWidth*.5)continue;
    const edge=(Math.abs(y)-cfg.pathWidth*.5)/s;
    for(let k=0;k<4;k++)plant(tufts[Math.floor(rand()*8)],x+s*between(-.032,.032),y,-.002*s,
      between(.43,1.34)*Math.min(1,edge*3+.45),'grass');
    if(rand()<.54 && (y>0||edge>.34)) plant(blooms[Math.floor(rand()*9)],x,y,-.001*s,between(.6,1.46),'flower');
  }
  // Low border and irregular flowering groups along the path.
  for(let sign of [-1,1]){
    for(let j=0;j<100*cfg.density;j++){
      const x=between(-.5,.5)*cfg.length,y=sign*(cfg.pathWidth*.5+between(.012,.13)*s);
      plant(tufts[Math.floor(rand()*8)],x,y,-.001*s,between(.26,.91),'grass');
      if(sign===1&&rand()<.46) plant(blooms[Math.floor(rand()*9)],x,y,0,between(.54,1.1),'flower');
    }
  }
  for(let j=0;j<Math.ceil(cfg.length*.84/s);j++)
    plant(blooms[(j*3)%9],(j+.38)*cfg.length/Math.ceil(cfg.length*.84/s)-cfg.length/2,-cfg.pathWidth*.5-.052*s,0,between(.52,.84),'flower');
  for(let j=0;j<cfg.motes;j++)
    plant(grain,between(-.32,.32)*cfg.length,between(-.23,.35)*cfg.depth,between(.032,.35)*s,between(.35,1.38),'dust');
  // Art-directed flowers share the wind field. Add them after random
  // planting so edits never reshuffle the rest of the meadow.
  for(const {at,height,variant} of cfg.accents??[])
    plant(blooms[variant],...at,height/(bloomHeights[variant]*s),'accent');
  await new NodeIO().registerExtensions([KHRMaterialsDiffuseTransmission]).write(file,doc);
  return function posesAt(t){
    const actors=Object.create(null);
    for(const {id,kind,loc,size,phase,rot} of instances){
      const gust=cfg.wind*(.72*Math.sin(t*2.7-loc.x*6/s+loc.z*4/s)+.28*Math.sin(t*5.4+phase));
      const pos=loc.clone(),q=rot.clone();
      if(kind==='dust')pos.addScaledVector(v(.031*Math.sin(t*1.6+phase),.024*Math.cos(phase+t),.013*Math.sin(phase+3*t)),cfg.wind*s);
      else q.premultiply(new Quaternion().setFromAxisAngle(v(.28,0,.96),gust*(kind==='grass'?.22:.145)));
      actors[id]={rotation:q.toArray(),translation:pos.toArray(),scale:size};
    }
    return actors;
  };
}
