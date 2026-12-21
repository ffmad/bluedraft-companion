// Decode presentation order, including every intervening frame. Reports
// describe measurements, not intent. Never infer a bad edit from low motion.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readFile,writeFile,mkdtemp,rm,realpath,lstat} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import sharp from 'sharp'
import {compareAudio} from '../../tools/film-qa/src/sound.mjs'
import {acousticCues} from './ear.mjs'
import {motionTracks} from './film-tracks.mjs'
import {digest} from './compile.mjs'

const exec=promisify(execFile)
const rate=24000,width=480,height=270,stride=width*height*3
const round=n=>Math.round(n*1000)/1000
const db=v=>Math.round(Math.max(-96,20*Math.log10(v||1e-9))*10)/10
const ffmpeg=()=>process.env.FFMPEG_BIN||'ffmpeg'
const verify=(v,m)=>{if(!v)throw Error(m)}
async function run(file,args,signal,maxBuffer=1024**2){
  signal.throwIfAborted()
  try{
    return (await exec(file,args,{encoding:'buffer',timeout:90000,maxBuffer,signal,killSignal:'SIGKILL'})).stdout
  }catch(e){
    signal.throwIfAborted()
    if(e.code==='ENOENT')throw Error('Install ffmpeg and ffprobe to review a cut.')
    throw Error('Could not decode the complete cut. Use a local MP4, H.264 and AAC, up to 30 seconds and 900 frames.')
  }
}
function wavHeader(pcm){
  const b=Buffer.alloc(44)
  b.write('RIFF');b.write('WAVEfmt ',8);b.write('data',36)
  for(const [i,v] of [[4,36+pcm.length],[16,16],[24,rate],[28,rate*4],[40,pcm.length]])b.writeUInt32LE(v,i)
  for(const [i,v] of [[20,1],[22,2],[32,4],[34,16]])b.writeUInt16LE(v,i)
  return b
}
async function soundEvents(pcm,dir,signal){
  if(process.platform!=='darwin'||!pcm.length)return []
  const tmp=await mkdtemp(join(dir,'.listen-'))
  try{
    const file=join(tmp,'track.wav')
    await writeFile(file,Buffer.concat([wavHeader(pcm),pcm]),{mode:0o600,flag:'wx'})
    const bin=join(dirname(process.execPath),'bd-director-sound')
    const script=fileURLToPath(new URL('../../native/mac/DirectorSound.swift',import.meta.url))
    const out=existsSync(bin)?await exec(bin,[file],{signal,timeout:30000}):
      await exec('/usr/bin/swift',[script,file],{signal,timeout:45000})
    return JSON.parse(out.stdout).map(r=>({at:round(r.time),duration:round(r.length),
      labels:r.candidates.map(k=>[k.name,round(k.confidence)])}))
  }catch{
    signal.throwIfAborted()
    return []
  }finally{await rm(tmp,{recursive:true,force:true})}
}
export function measureAudio(pcm){
  const floating=pcm instanceof Float32Array
  const samples=pcm.length/(floating?2:4)
  verify(Number.isInteger(samples)&&samples>0,'Missing or incomplete stereo samples.')
  const windows=[]
  // Independent channels prevent anti-phase audio being classified as silent.
  let peak=0,clipped=0,total=0,previous=-96
  const lp=[0,0],mid=[0,0]
  const a=1-Math.exp(-2*Math.PI*180/rate),b=1-Math.exp(-2*Math.PI*2600/rate)
  for(let start=0;start<samples;start+=rate/50){
    const end=Math.min(samples,start+rate/50),sums=[0,0]
    let low=0,high=0,ab=0
    for(let i=start;i<end;i++){
      const l=floating?pcm[2*i]:pcm.readInt16LE(i*4)/32768,r=floating?pcm[2*i+1]:pcm.readInt16LE(i*4+2)/32768
      ab+=l*r
      for(let k=0;k<2;k++){
        const x=k?r:l
        peak=Math.max(peak,Math.abs(x));clipped+=Math.abs(x)>=.99995?1:0
        lp[k]+=a*(x-lp[k]);mid[k]+=b*(x-mid[k])
        low+=lp[k]**2;high+=(x-mid[k])**2;sums[k]+=x*x
      }
    }
    const n=2*(end-start),e=sums[0]+sums[1],level=db(Math.sqrt(e/n))
    total+=e
    windows.push({at:round(start/rate),level,rise:round(level-previous),bass:db(Math.sqrt(low/n)),
      treble:db(Math.sqrt(high/n)),balance:round((sums[1]-sums[0])/(e||1)),
      phase:round(ab/(Math.sqrt(sums[0]*sums[1])||1))})
    previous=level
  }
  const accents=[]
  for(const r of windows.filter(r=>r.level>-52&&r.rise>=4).sort((a,b)=>b.rise-a.rise)){
    if(accents.every(t=>Math.abs(t-r.at)>.13))accents.push(r.at)
    if(accents.length>=24)break
  }
  return {samples,rate,duration:round(samples/rate),peak:db(peak),rms:db(Math.sqrt(total/(samples*2))),clipped,
    quiet:peak<.0001,accents:accents.sort((a,b)=>a-b),windows}
}
// A DC offset or subsonic drift can dwarf the music in a legacy master.
// Keep original peaks, clipping and full-band correlation for diagnostics.
// Analyse a separate stereo copy with a 20 Hz Butterworth high pass. The
// same causal filter on both sources preserves relative timing and avoids
// adding pre-echoes to the transient envelope. Never change the deliverable.
export function listeningEvidence(pcm){
  const raw=measureAudio(pcm)
  const original=new Float32Array(2*raw.samples)
  for(let i=0;i<original.length;i++)original[i]=pcm.readInt16LE(i*2)/32768
  const filtered=new Float32Array(original.length)
  const k=Math.tan(Math.PI*20/rate),b=1/(1+Math.SQRT2*k+k*k)
  const a1=2*(k*k-1)*b,a2=(1-Math.SQRT2*k+k*k)*b
  let maximum=1
  for(let c=0;c<2;c++){
    let x1=original[c],x2=x1,y1=0,y2=0
    for(let i=c;i<original.length;i+=2){
      const x=original[i],y=b*(x-2*x1+x2)-a1*y1-a2*y2
      filtered[i]=y
      maximum=Math.max(maximum,Math.abs(y))
      x2=x1;x1=x;y2=y1;y1=y
    }
  }
  const analysis=measureAudio(filtered),samples=Buffer.alloc(pcm.length)
  // Only the int16 classifier/FFT input needs headroom. All reported
  // levels, comparisons and timings use the unnormalised floats.
  for(let i=0;i<filtered.length;i++)samples.writeInt16LE(Math.round(32767*filtered[i]/maximum),2*i)
  const metrics={...analysis,rawRms:raw.rms,analysisPeak:analysis.peak,peak:raw.peak,clipped:raw.clipped,
    highPassHz:20,possibleDrift:raw.rms>-85&&raw.rms-analysis.rms>2}
  const signal=pcm=>({pcm,channels:2,rate,segments:[{t:0,count:raw.samples,index:0}]})
  return {metrics,samples,full:signal(original),band:signal(filtered)}
}
export function sameTimeAudio(a,b){
  const size=Math.min(a.length,b.length)
  let ab=0,aa=0,bb=0
  for(let i=0;i<size;i++){
    aa+=a[i]*a[i];bb+=b[i]*b[i];ab+=a[i]*b[i]
  }
  if(!size||Math.min(aa,bb)<size*1e-8)return null
  return round(ab/Math.sqrt(aa*bb))
}
function picture(pixels,last,at){
  let x=0,y=0,bright=0,l=0,delta=0,noise=0,edge=0
  const cells=new Uint8Array(120*67)
  for(let i=0;i<cells.length;i++){
    const u=i%120,v=Math.floor(i/120)
    const p=((4*v+2)*width+4*u+2)*3
    const c=(pixels[p]*54+pixels[p+1]*183+pixels[p+2]*19)>>8
    cells[i]=c;l+=c
    if(c>244)bright++
    if(last)delta+=Math.abs(c-last[i])
    if(v>0&&u>0){
      const g=Math.abs(c-cells[i-1])+Math.abs(c-cells[i-120])
      x+=u*g;y+=v*g;edge+=g
      if(g>140)noise++
    }
  }
  const n=cells.length
  return {cells,frame:{at:round(at),mean:round(l/n),change:round(delta/n),white:round(bright/n),edges:round(noise/n),
    edgeX:edge?round(x/edge/119):null,edgeY:edge?round(y/edge/66):null}}
}
function audioMap(audio,seconds){
  const rows=audio.windows
  return Array.from({length:Math.ceil(seconds*2)},(_,i)=>{
    const slice=rows.slice(i*25,i*25+25)
    if(!slice.length)return [i/2,null]
    const top=slice.reduce((a,b)=>a.level>b.level?a:b)
    return [i/2,top.level,top.bass,top.treble,top.balance,top.phase]
  })
}
function activity(records,seconds){
  const holds=[],jumps=[]
  let start
  const ds=records.map(f=>f.change).sort((a,b)=>a-b)
  const median=ds[Math.floor(ds.length/2)]
  for(const [i,f] of records.entries()){
    if(i&&f.change>Math.max(11,median*5))jumps.push(f.at)
    if(f.change<.18)start??=records[Math.max(i-1,0)].at
    if(start!=null&&(f.change>=.18||i===records.length-1)){
      const stop=f.change<.18?seconds:records[i-1].at
      if(stop-start>=.36)holds.push([start,stop])
      start=undefined
    }
  }
  return {medianChange:median,largeChanges:jumps.slice(0,20),nearStill:holds.slice(0,12)}
}
function nearest(stamps,t){
  let a=0,b=stamps.length-1
  while(b-a>1){const m=(a+b)>>1;if(stamps[m]<=t)a=m;else b=m}
  return Math.abs(stamps[a]-t)<=Math.abs(stamps[b]-t)?a:b
}
async function grid(items,cols,w,h,path){
  const rows=Math.ceil(items.length/cols)
  const labels=items.map(({label},i)=>'<text x="'+(i%cols*w+4)+'" y="'+(Math.floor(i/cols)*(h+19)+h+14)+'">'+label+'</text>').join('')
  // Fixed screen coordinates outside the picture for comparing displacement
  // without drawing a synthetic marker on top of the actual scene.
  const ticks=w===480?items.map((_,i)=>{
    const left=i%cols*w,bottom=Math.floor(i/cols)*(h+19)+h
    return [60,120,180,240,300,360,420].map(n=>'<path stroke="#90a0bb" d="M'+(left+n)+' '+bottom+'v4"/>'+(n>=180?'<text x="'+(left+n-9)+'" y="'+(bottom+15)+'" fill="#adbbce">'+n+'</text>':'')).join('')
  }).join(''):''
  const data={width:w*cols,height:rows*(h+19)}
  const overlay=Buffer.from('<svg width="'+data.width+'" height="'+data.height+'" xmlns="http://www.w3.org/2000/svg"><g font-family="Menlo,monospace" font-size="12" fill="white">'+labels+ticks+'</g></svg>')
  const tiles=items.map(({pixels},i)=>({input:pixels,raw:{width:w,height:h,channels:3},left:i%cols*w,top:Math.floor(i/cols)*(h+19)}))
  const bytes=await sharp({create:{...data,channels:3,background:'#101318'}}).composite([...tiles,{input:overlay}]).jpeg({quality:88}).toBuffer()
  await writeFile(path,bytes,{flag:'wx',mode:0o600})
}
export async function decodeMovie(file,dir,signal){
  verify(await realpath(file)===file,'Film path changed.')
  const s=await lstat(file)
  verify(s.isFile()&&s.size<=128*1024**2&&s.nlink===1,'Choose one MP4 under 128 MiB.')
  const input=['-v','error','-protocol_whitelist','file','-f','mov','-i',file]
  const probe=args=>run(process.env.FFPROBE_BIN||'ffprobe',[...input,...args,'-of','json'],signal,2**21).then(buf=>JSON.parse(buf))
  const meta=await probe(['-show_entries','stream=codec_type,codec_name,width,height,duration,start_time,nb_frames:format=duration'])
  const video=meta.streams.find(s=>s.codec_type==='video'),sound=meta.streams.find(s=>s.codec_type==='audio')
  const seconds=Number(video?.duration??meta.format.duration)
  verify(video&&seconds>=.2&&seconds<=30.01&&video.width>0&&video.height>0&&video.width*video.height<=9e6&&
    (!video.nb_frames||Number(video.nb_frames)<=900)&&['h264','hevc','av1','mpeg4','vp9'].includes(video.codec_name),
    'Use an MP4 with a video track of 0.2–30s and at most 900 frames.')
  const info=await probe(['-select_streams','v:0','-read_intervals','%+#920','-show_entries','frame=best_effort_timestamp_time'])
  const pts=info.frames.map(f=>Number(f.best_effort_timestamp_time))
  const times=pts.map(t=>t-pts[0])
  verify(times.length&&times.length<=900&&times.every((t,i)=>Number.isFinite(t)&&(!i||t>times[i-1]))&&
    (!video.nb_frames||times.length===Number(video.nb_frames))&&Math.abs(times.at(-1)-seconds)<.25,'Could not resolve every picture timestamp.')
  const buf=await run(ffmpeg(),['-nostdin','-xerror',...input,'-map','0:v:0','-an','-frames:v',String(times.length),
    '-fps_mode','passthrough','-vf','scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2,setsar=1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],signal,stride*times.length+64)
  verify(buf.length===stride*times.length,'Incomplete frame decode.')
  const pixels=i=>buf.subarray(i*stride,(i+1)*stride)
  const frames=[]
  let prev
  for(const [i,t] of times.entries()){
    const next=picture(pixels(i),prev,t);prev=next.cells;frames.push(next.frame)
  }
  let audio={present:false},signalAudio,bandAudio
  if(sound){
    const pcm=await run(ffmpeg(),['-nostdin','-xerror','-copyts',...input,'-map','0:a:0','-vn',
      '-af','asetpts=PTS-('+pts[0]+')/TB,aresample=24000:async=1:first_pts=0','-t',String(seconds),
      '-ar','24000','-ac','2','-f','s16le','pipe:1'],signal,4*rate*31)
    const {metrics:m,samples,full,band}=listeningEvidence(pcm)
    signalAudio=full
    bandAudio=band
    const cues=acousticCues(samples,m)
    const events=m.quiet?[]:await soundEvents(samples,dir,signal)
    audio={present:true,...m,cues,detector:events.length?'Apple SoundAnalysis':'signal only',events,
      offset:round((Number(sound.start_time)||0)-pts[0]),endGap:round(seconds-m.duration)}
  }
  const data={sha:digest(await readFile(file)),seconds:round(seconds),count:times.length,frames,activity:activity(frames,round(seconds)),audio}
  return {data,pixels,times,signalAudio,bandAudio}
}
export function playbackSummary({seconds,count,activity,audio}){
  if(!audio.present)return {seconds,count,activity,audio:{present:false}}
  const {windows,events,cues,...rest}=audio
  return {seconds,count,activity,audio:{...rest,cues:cues?.slice(0,12),halfSeconds:audioMap(audio,seconds),soundHypotheses:events.filter(e=>e.labels.length).map(e=>[e.at,...e.labels.slice(0,2)])}}
}

// Motion strips contain every decoded frame in order. Bigger pairs are for
// reading details in context. All timecodes come from actual presentation times.
export async function filmEvidence(dir,file,reference,signal){
  const cut=await decodeMovie(file,dir,signal)
  const ref=reference?await decodeMovie(reference,dir,signal):null
  if(ref)verify(Math.abs(ref.data.seconds-cut.data.seconds)<=.09,'Choose two aligned clips of equal duration (within two frames).')
  const audioMatch=cut.signalAudio&&ref?.signalAudio?compareAudio(cut.signalAudio,ref.signalAudio,
    [{start:0,end:Math.min(cut.data.seconds,ref.data.seconds),sourceStart:0}]):null
  const bandMatch=audioMatch?compareAudio(cut.bandAudio,ref.bandAudio,
    [{start:0,end:Math.min(cut.data.seconds,ref.data.seconds),sourceStart:0}]):null
  const filtered=bandMatch?{highPassHz:20,matched:bandMatch.matched,checked:bandMatch.checked,
    largestMs:bandMatch.maxAbsoluteLagMs,sameTimeCorrelation:sameTimeAudio(cut.bandAudio.pcm,ref.bandAudio.pcm),
    cutRms:cut.data.audio.rms,referenceRms:ref.data.audio.rms,possibleDrift:cut.data.audio.possibleDrift||ref.data.audio.possibleDrift}:null
  // Compare independent tracks, never assume pixel identity between editions.
  const tracks={cut:motionTracks(cut,signal),reference:ref?motionTracks(ref,signal):undefined}
  const names=[]
  const save=async(items,cols,w,h)=>{
    signal.throwIfAborted()
    const name='refs/screen'+(names.length+1)+'.jpg'
    await grid(items,cols,w,h,join(dir,name));names.push(name)
  }
  for(let start=0;start<cut.times.length;start+=144){
    const tiles=[]
    for(let i=start;i<Math.min(start+144,cut.times.length);i++){
      const pixels=await sharp(cut.pixels(i),{raw:{width,height,channels:3}}).resize(160,90).raw().toBuffer()
      tiles.push({label:i+'  '+round(cut.times[i])+'s',pixels})
    }
    await save(tiles,12,160,90)
  }
  const strips=names.length
  const detail=[]
  const step=Math.max(.25,cut.data.seconds/84)
  for(let t=0;t<cut.data.seconds;t+=step)detail.push(nearest(cut.times,t))
  detail.push(cut.times.length-1)
  for(const i of cut.data.activity.largeChanges)detail.push(nearest(cut.times,i))
  for(const i of cut.data.audio.accents??[])detail.push(nearest(cut.times,i))
  let items=[]
  for(const i of [...new Set(detail)].sort((a,b)=>a-b)){
    const t=cut.times[i]
    if(ref){
      const k=nearest(ref.times,t)
      items.push({label:'REFERENCE  '+round(ref.times[k])+'s',pixels:ref.pixels(k)})
    }
    items.push({label:'CUT  '+round(t)+'s',pixels:cut.pixels(i)})
    if(items.length>=24){await save(items,4,width,height);items=[]}
  }
  if(items.length)await save(items,4,width,height)
  const report={cut:cut.data,reference:ref?.data,images:names,strips,tracks,audioMatch,bandMatch,filtered}
  const paths=rows=>rows?.map(r=>[r.from,r.to,r.anchors,...r.motion.slice(0,5)])
  const alignment=audioMatch?{filtered,matched:audioMatch.matched,checked:audioMatch.checked,medianMs:audioMatch.medianLagMs,
    largestMs:audioMatch.maxAbsoluteLagMs,lagMsByTime:audioMatch.windows.map(w=>[w.time,w.state==='matched'?w.lagMs:w.state])}:null
  return {report,summary:{motionCut:paths(tracks.cut),motionReference:paths(tracks.reference),alignment,cut:playbackSummary(cut.data),reference:ref?playbackSummary(ref.data):null,strips,images:names.length}}
}

// Reuse the same native stage evaluator for every pose in the rehearsal.
// The small realtime print tests motion. Full-size PT tiles still judge finish.
export async function rehearsal(dir,number,session,tracks,score,signal) {
  const frames=[],sheets=[]
  let prev,items=[]
  for(const {pre,poses} of tracks){
    for(let i=0;i<poses.length;i++){
      signal.throwIfAborted()
      const sample=await session.renderFrame(pre,poses,{frame:i,engine:'realtime',width,height,spp:1})
      verify(sample.strictPass,'Realtime motion review failed at '+i)
      const pixels=await sharp(sample.image).removeAlpha().raw().toBuffer()
      verify(pixels.length===stride,'Unexpected motion study size')
      const k=frames.length,t=round(k/24)
      const row=picture(pixels,prev,t)
      frames.push(row.frame);prev=row.cells
      items.push({pixels:await sharp(sample.image).resize(160,90).removeAlpha().raw().toBuffer(),label:k+'  '+t+'s'})
      if(items.length===120)await save()
    }
  }
  async function save(){
    const name='refs/motion'+number+'_'+sheets.length+'.jpg'
    await grid(items,12,160,90,join(dir,name))
    sheets.push(name);items=[]
  }
  if(items.length)await save()
  const audioBytes=await readFile(score)
  const args=['-nostdin','-v','error','-f','wav','-i',score,'-ar',String(rate),'-ac','2','-f','s16le','pipe:1']
  const pcm=await run(ffmpeg(),args,signal,4*rate*11)
  const {metrics:m,samples}=listeningEvidence(pcm)
  const events=m.quiet?[]:await soundEvents(samples,dir,signal)
  const audio={present:true,...m,cues:acousticCues(samples,m),detector:events.length?'Apple SoundAnalysis':'signal only',events}
  const data={seconds:frames.length/24,count:frames.length,frames,activity:activity(frames,frames.length/24),audio,scoreHash:digest(audioBytes)}
  await writeFile(join(dir,'rehearsal'+number+'.json'),JSON.stringify(data))
  return {summary:{...playbackSummary(data),scoreHash:data.scoreHash},sheets}
}
export const soundKey='Audio measured from stereo PCM. All level, spectral, accent and RMS analysis uses a 20 Hz high pass, except rawRms, clipped and peak which measure the unaltered track. Levels in dBFS, not perceived loudness. Compare full-band alignment with alignment.filtered (both versions high-passed). sameTimeCorrelation compares both channels over the shared clock at zero lag. When possibleDrift is true, a raw level difference may be DC or subsonic. Never prescribe more bass or restore drift on that evidence. If filtered levels, correlations and events closely agree, protect the existing mix. A strong match does not prove perfect lip sync. halfSeconds rows are [start, loudest 20ms RMS, low-pass RMS, high-pass RMS, right balance -1..1, channel correlation]. Null means no coverage. accents are sharp rises, not guaranteed beats. For each strong cue, samples are [time, level, [[dominant Hz, approximate percent of energy],...]] from an 85ms spectrum in each channel. Look for sustained partials and frequency ratios across samples, not just a loud peak. drop20Ms is time from onset to the first sustained 20dB drop, null if masked, still present or inconclusive. Judge whether measured timing, pitch and decay serve the idea. These facts cannot prove emotional impact. Sound hypotheses are tentative local classifications with confidence. Do not invent dialogue or a source. No original sound samples supplied to this text/image model.'
