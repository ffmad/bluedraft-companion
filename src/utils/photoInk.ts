// A local view of image gradients. This is a photo study, never a CAD trace
// or a segmentation mask. Keep both sampling and memory bounded.
export function inkPlane(bytes: Uint8ClampedArray, w: number, h: number, inkOnly=false) {
  const len = w*h;
  if (!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<3||
      Math.max(w,h)>640||bytes.length!==len*4) return;
  const grey = new Float32Array(len);
  const temp = new Float32Array(len);
  const edge = new Float32Array(len);
  const nx = new Int8Array(len);
  const ny = new Int8Array(len);
  for(let p=0,i=0;p<len;p++,i+=4)
    grey[p]=(.213*bytes[i]+.715*bytes[i+1]+.072*bytes[i+2])*bytes[i+3]/255;
  for(let pass=0;pass<2;pass++){
    for(let y=0;y<h;y++)for(let x=0,p=y*w;x<w;x++,p++)
      temp[p]=(grey[x?p-1:p]+2*grey[p]+grey[x<w-1?p+1:p])*.25;
    for(let p=0;p<len;p++)
      grey[p]=(temp[p>=w?p-w:p]+2*temp[p]+temp[p<len-w?p+w:p])*.25;
  }
  for(let y=1;y<h-1;y++)for(let x=1,p=y*w+1;x<w-1;x++,p++){
    const a=grey[p+w+1]-grey[p-w-1], b=grey[p-w+1]-grey[p+w-1];
    const u=.25*(a+b+2*(grey[p+1]-grey[p-1]));
    const v=.25*(a-b+2*(grey[p+w]-grey[p-w]));
    const d=Math.sqrt(u*u+v*v);
    if(d>3){
      edge[p]=d;
      nx[p]=Math.round(u/d);
      ny[p]=Math.round(v/d);
    }
  }
  // Thin the ridges, leaving a quieter shoulder for subpixel lines.
  for(let p=0,i=0;p<len;p++,i+=4){
    const offset=nx[p]+ny[p]*w;
    const peak=edge[p]>=edge[p+offset] && edge[p]>edge[p-offset];
    const line=Math.min(1,Math.sqrt(Math.max(0,edge[p]-3)/42))*(peak?1:.22);
    if(inkOnly){
      // Transparent high-frequency study in the original image plane. The
      // weaker shoulders remain translucent even at 100% to retain context.
      bytes[i]=255;bytes[i+1]=64;bytes[i+2]=29;
      bytes[i+3]=Math.round(255*line**1.3);
      continue;
    }
    const wash=grey[p]/255;
    const grid=(Math.floor(p/w)%32===0 || p%w%32===0)?7:0;
    bytes[i]=7+wash*12+line*132;
    bytes[i+1]=36+grid+wash*33+line*190;
    bytes[i+2]=62+grid+wash*44+line*179;
    bytes[i+3]=255;
  }
  return bytes;
}
export function photoInk(image:HTMLImageElement,inkOnly=false) {
  // Hash-checked blobs are owned by useCreationPhotos/CreationSequence.
  if(!image.currentSrc.startsWith("blob:") || !image.naturalWidth || !image.naturalHeight)return;
  const scale=Math.min(1,640/Math.max(image.naturalWidth,image.naturalHeight));
  const w=Math.round(image.naturalWidth*scale),h=Math.round(image.naturalHeight*scale);
  if(Math.min(w,h)<3)return;
  const canvas=document.createElement("canvas");
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  if(!ctx)return;
  ctx.drawImage(image,0,0,w,h);
  const data=ctx.getImageData(0,0,w,h);
  if(!inkPlane(data.data,w,h,inkOnly))return;
  ctx.putImageData(data,0,0);
  return canvas;
}
