import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {join} from 'node:path'
import sharp from 'sharp'

// A clean pass followed by an animated, frame-synchronous comparison.
export async function reveal(pt,rt,dir,{size:[width,height],frames,edits,score="footsteps.wav"},signal){
  const duration=frames/24
  const args=['-nostdin','-y','-v','error','-f','rawvideo','-pix_fmt','rgb24','-s',width+'x'+height,'-r','24','-i','pipe:0',
    '-stream_loop','1','-i',join(dir,score),'-map','0:v','-map','1:a','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-c:v','libx264','-crf','14','-preset','veryfast','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709',
    '-c:a','aac','-b:a','256k','-t',String(2*duration),'-movflags','+faststart',join(dir,'reveal.mp4')]
  const label=async(w,title)=>sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="48"><rect width="${w}" height="48" rx="24" fill="#11151a" fill-opacity=".74"/><text x="50%" y="32" fill="white" font-size="22" font-family="Arial,sans-serif" text-anchor="middle">${title}</text></svg>`)).png().toBuffer()
  const live=await label(210,'Realtime viewport'),beauty=await label(154,'Path traced')
  const read=(folder,i)=>{
    if(edits){
      const e=edits.findLast(v=>i>=v.start)
      folder=e[folder];i-=e.start
    }
    return sharp(join(folder,'frames','frame_'+String(i).padStart(6,'0')+'.png')).removeAlpha().raw().toBuffer()
  }
  if(edits){pt="pt";rt="rt"}
  async function compose(i){
    if(i<frames)return read(pt,i)
    const j=i-frames,t=j/(frames-1)
    const u=Math.max(0,Math.min(1,(t-.07)/.91))
    const x=Math.round(width*(1-(.5-.5*Math.cos(Math.PI*u)**3)))
    const [a,b]=await Promise.all([read(pt,j),read(rt,j)])
    for(let y=0;y<height;y++){
      const start=y*width*3
      b.copy(a,start,start,start+x*3)
      if(x>0&&x<width-1)a.fill(255,start+x*3,start+x*3+6)
    }
    const layers=[]
    if(x>0)layers.push({input:live,left:x-226,top:height-85})
    if(x<width)layers.push({input:beauty,left:x+16,top:height-85})
    return sharp(a,{raw:{width,height,channels:3}}).composite(layers).removeAlpha().raw().toBuffer()
  }
  const child=spawn(process.env.FFMPEG_BIN||'ffmpeg',args,{signal,stdio:['pipe','ignore','inherit']})
  const end=once(child,'close').then(([code])=>code,()=>-1)
  child.stdin.on('error',()=>{})
  try{
    for(let i=0;i<frames*2;i+=4){
      signal.throwIfAborted()
      const batch=await Promise.all(Array.from({length:4},(_,j)=>compose(i+j)))
      for(const frame of batch){
        if(frame.length!==width*height*3)throw Error('Unexpected frame format')
        await new Promise((resolve,reject)=>child.stdin.write(frame,e=>e?reject(e):resolve()))
      }
    }
    child.stdin.end()
    if(await end!==0)throw Error('Could not encode comparison')
  }finally{if(child.exitCode==null)child.kill()}
}
