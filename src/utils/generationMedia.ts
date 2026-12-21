// Use local decoding for both drag/drop and the Mac file picker. Send the actual
// reviewed frames, never the original movie, its audio or embedded GPS metadata.
export type ReferenceIntent={refId?:string;role?:string;view?:string;group?:string;region?:number[];clipId?:string;sourceSize?:number[];alpha?:boolean};
function id(){return "ref_"+Array.from(crypto.getRandomValues(new Uint8Array(12)),x=>x.toString(16).padStart(2,"0")).join("")}
export type ReferenceFrame=ReferenceIntent & {name:string;dataUrl:string;video?:{file:File;time:number;duration:number}};
// The File is retained only in the open draft to allow a different frame.
// Never serialize the source file or the movie's metadata as a reference.
export function chooseMoment(video:HTMLVideoElement,source:ReferenceFrame){
  if(!source.video||video.seeking||video.readyState<2)throw Error("Wait for this frame to finish loading.");
  return {...source,region:undefined,name:source.video.file.name+" · "+video.currentTime.toFixed(1)+"s",
    dataUrl:sample(video,video.videoWidth,video.videoHeight),
    video:{...source.video,time:video.currentTime}};
}
function ready(element:HTMLMediaElement,event:string,begin:()=>void){
  return new Promise<void>((resolve,reject)=>{
    function finish(error?:Error){
      clearTimeout(timeout);
      element.removeEventListener(event,ok);
      element.removeEventListener("error",bad);
      if(error)reject(error);else resolve();
    }
    const ok=()=>finish(),bad=()=>finish(Error("Could not read this video. Try a shorter MP4 or MOV file."));
    const timeout=setTimeout(bad,16000);
    element.addEventListener(event,ok);
    element.addEventListener("error",bad);
    try{begin()}catch{bad()}
  });
}
function sample(src:CanvasImageSource,w:number,h:number,alpha=false){
  if(!w||!h||w*h>100000000)throw Error("Choose a smaller photo or video.");
  const canvas=document.createElement("canvas"),ratio=Math.min(1,1600/Math.max(w,h));
  canvas.width=Math.max(1,Math.round(w*ratio));
  canvas.height=Math.max(1,Math.round(h*ratio));
  const ctx=canvas.getContext("2d");
  if(!ctx)throw Error("Could not read the reference.");
  if(!alpha){ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height)}
  ctx.drawImage(src,0,0,canvas.width,canvas.height);
  const result=alpha?canvas.toDataURL("image/webp",0.95):canvas.toDataURL("image/jpeg",0.93);
  if(!/^data:image\/(webp|png|jpeg);/.test(result))throw Error("Could not save a preview of this reference.");
  return result;
}
export async function referenceFrames(files:File[],available:number,progress?:(count:number,total:number)=>void):Promise<ReferenceFrame[]>{
  if(files.length>available)throw Error("Use up to four reference views. Remove a view to make room.");
  const result:ReferenceFrame[]=[];
  const videoCount=files.filter(f=>f.type.startsWith("video/")).length;
  const perVideo=videoCount?Math.floor((available-files.length+videoCount)/videoCount):0;
  const planned=files.length-videoCount+perVideo*videoCount;
  progress?.(0,planned);
  for(const f of files){
    const isVideo=f.type.startsWith("video/");
    if(!isVideo&&!/^image\/(jpeg|png|webp|heic|heif|avif)$/i.test(f.type))throw Error("Choose a photo or a video file.");
    if(f.size>(isVideo?500:40)*1024*1024)throw Error("Use photos under 40 MB or a video under 500 MB.");
    const url=URL.createObjectURL(f);
    try{
      if(!isVideo){
        const image=new Image();image.src=url;
        try{await image.decode()}catch{throw Error("Could not decode this photo. Try a JPEG or PNG.")}
        const alpha=/^image\/(png|webp|avif)$/i.test(f.type);
        result.push({refId:id(),sourceSize:[image.naturalWidth,image.naturalHeight],alpha,name:f.name,dataUrl:sample(image,image.naturalWidth,image.naturalHeight,alpha)});progress?.(result.length,planned);
      }else{
        const video=document.createElement("video");
        video.muted=true;video.playsInline=true;video.preload="auto";
        try{
          await ready(video,"loadeddata",()=>{video.src=url;video.load()});
          if(!Number.isFinite(video.duration)||video.duration<=0)throw Error("Choose a recorded clip with a finite duration.");
          const clipId=id();
          const n=Math.max(1,Math.min(perVideo,Math.ceil(video.duration*2)));
          for(let i=0;i<n;i++){
            const time=video.duration*(i+0.5)/n;
            await ready(video,"seeked",()=>{video.currentTime=time});
            result.push({refId:id(),clipId,sourceSize:[video.videoWidth,video.videoHeight],name:f.name+" · "+time.toFixed(1)+"s",dataUrl:sample(video,video.videoWidth,video.videoHeight),video:{file:f,time,duration:video.duration}});progress?.(result.length,planned);
          }
        }finally{video.removeAttribute("src");video.load()}
      }
    }finally{URL.revokeObjectURL(url)}
  }
  if(result.reduce((n,x)=>n+x.dataUrl.length,0)>16*1024*1024)throw Error("Use fewer or smaller references.");
  return result;
}
