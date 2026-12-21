#!/usr/bin/env node
// Offline Film stage exporter. Only the bundled renderer and supplied GLB
// are served, to a fresh loopback-only browser on an ephemeral port.
import {build} from 'esbuild'
import {createServer} from 'node:http'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {spawn} from 'node:child_process'
import {parseArgs} from 'node:util'
import {tmpdir} from 'node:os'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {once} from 'node:events'
const {values:v,positionals:[file]}=parseArgs({allowPositionals:true,options:Object.fromEntries(['out','width','height','fps','start','end','sound','frames','samples','take'].map(k=>[k,{type:'string'}]))})
if(!file||!v.out)throw Error('node tools/film-stage.mjs scene.glb --out film.mp4 [--width 3840 --fps 24 --sound stage.wav] [--frames 0,1.5,3 --out still-prefix]')
const width=+(v.width||1920),height=+(v.height||width*9/16),fps=+(v.fps||24),start=+(v.start||0),samples=+(v.samples||1),alpha=v.out.endsWith('.webm')
const bytes=await readFile(file)
const doc=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)))
const take=Number(v.take||0)
const end=+(v.end||doc.accessors[doc.animations?.[take]?.samplers[0]?.input]?.max[0]||1)
if(![width,height,fps,samples].every(x=>Number.isInteger(x)&&x>0)||width>4096||height>4096||fps>120||samples>12||!(end>start&&start>=0&&end<=120))throw Error('Invalid render range')
const times=v.frames?v.frames.split(',').map(Number):Array.from({length:Math.round((end-start)*fps)},(_,i)=>start+i/fps)
if(!times.length||!times.every(Number.isFinite))throw Error('Invalid frames')
const folder=await mkdtemp(join(tmpdir(),'bd-film-'))
const secret=randomUUID()
const src=`import {filmStage} from './packages/viewer/filmStage.ts'
async function run(){
const file=await (await fetch('model')).arrayBuffer()
const movie=await filmStage(document.createElement('canvas'),file,${width},${height},${take},undefined,${alpha})
const scene=document.createElement('canvas');scene.width=${width};scene.height=${height}
const ctx=scene.getContext('2d')
for(const t of ${JSON.stringify(times)}){
    ctx.clearRect(0,0,scene.width,scene.height)
    for(let j=0;j<${samples};j++){
       const sample=movie.draw(t+((j+.5)/${samples}-.5)*.48/${fps})
       ctx.globalAlpha=1/(j+1);ctx.drawImage(sample,0,0)
    }
    const blob=await new Promise(ok=>scene.toBlob(ok,"${v.frames||alpha?'image/png':'image/jpeg'}",.985))
    if(!blob||!(await fetch('frame',{method:'POST',body:blob})).ok)throw Error("frame write failed")
}
movie.close()
}
run().catch(e=>fetch('error',{method:'POST',body:String(e.stack||e)}))`
const bundle=(await build({stdin:{contents:src,resolveDir:fileURLToPath(new URL('../',import.meta.url))},bundle:true,write:false,format:'esm'})).outputFiles[0].contents
let counter=0,chrome,encoder,encoded,done,fail
const complete=new Promise((res,rej)=>{done=res;fail=rej})
const timeout=setTimeout(()=>fail(Error('Render timeout')),1200000)
const server=createServer(async(req,res)=>{
 try{
   if(req.headers.host!=='127.0.0.1:'+server.address().port||!req.url.startsWith('/'+secret+'/')){res.writeHead(404);return res.end()}
   const key=req.url.slice(secret.length+2)
   if(!key){res.setHeader('Content-Type','text/html');return res.end('<script type=module src="render"></script>')}
   if(key==='render'){res.setHeader('Content-Type','text/javascript');return res.end(bundle)}
   if(key==='model')return res.end(bytes)
   if(!['frame','error'].includes(key)||req.method!=='POST'){res.writeHead(404);return res.end()}
   const chunks=[];let size=0
   for await(const b of req){if((size+=b.length)>96*1024*1024)throw Error('Frame budget');chunks.push(b)}
   const img=Buffer.concat(chunks)
   if(key==='error')throw Error(img.toString().slice(0,900))
   if(v.frames)await writeFile(v.out+'-'+String(counter).padStart(3,'0')+'.png',img,{flag:'wx'})
   else if(!encoder.stdin.write(img))await once(encoder.stdin,'drain')
   if(++counter%24===0||counter===times.length)console.log(counter+'/'+times.length)
   res.end('ok')
   if(counter===times.length)done()
 }catch(e){res.writeHead(500);res.end();fail(e)}
})
try{
 server.listen(0,'127.0.0.1');await once(server,'listening')
 if(!v.frames){
  // Optional embedded Soundstage cue mix. Never resolve paths supplied in a scene.
  const stage=doc.extras?.bluedraftFilm
  const wave=stage?.readings?.[doc.animations?.[take]?.name]?.soundtrack??stage?.soundtrack
  if(!alpha&&!v.sound&&typeof wave==='string'&&wave.length<16*1024*1024&&/^data:audio\/wav;base64,UklGR[a-z0-9+/]+=*$/i.test(wave)){
    v.sound=join(folder,'score.wav')
    await writeFile(v.sound,Buffer.from(wave.split(',')[1],'base64'),{flag:'wx'})
  }
  encoder=spawn(process.env.FFMPEG_BIN||'ffmpeg',['-nostdin','-n','-loglevel','error','-framerate',String(fps),'-f','image2pipe','-i','pipe:0',...(v.sound?['-ss',String(start),'-i',v.sound,'-c:a',alpha?'libopus':'aac','-b:a','224k']:[]),'-t',String(times.length/fps),
    ...(alpha?['-c:v','libvpx-vp9','-pix_fmt','yuva420p','-auto-alt-ref','0','-crf','21','-b:v','0','-row-mt','1']:['-c:v','libx264','-crf','14','-preset','fast','-pix_fmt','yuv420p','-movflags','+faststart']),v.out],{stdio:['pipe','ignore','inherit']})
  encoded=once(encoder,'close')
  encoder.stdin.on('error',fail);encoder.on('error',fail);encoder.on('close',c=>{if(c)fail(Error('Encoder stopped'))})
 }
 chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--user-data-dir='+folder,'--enable-logging=stderr','http://127.0.0.1:'+server.address().port+'/'+secret+'/'],{stdio:['ignore','ignore','pipe']})
 chrome.on('error',fail);chrome.on('close',()=>fail(Error('Renderer stopped')))
 chrome.stderr.on('data',x=>{if(/WebGL|CONSOLE|shader error/i.test(String(x)))process.stderr.write(String(x).slice(-1200))})
 await complete
 if(encoder){encoder.stdin.end();if((await encoded)[0])throw Error('Encoding failed')}
}finally{
 clearTimeout(timeout);server.close();server.closeAllConnections()
 if(chrome?.pid&&chrome.exitCode===null){const close=once(chrome,'close');chrome.kill();await close}
 if(encoder&&encoder.exitCode===null)encoder.kill()
 await rm(folder,{recursive:true,force:true,maxRetries:4})
}
