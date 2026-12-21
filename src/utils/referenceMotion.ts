// Draw outside the clipped thumbnail buttons. Reposition a lightweight copy
// of the decoded image, preserving its aspect and letting the crop change.
type Card = {box:DOMRect; radius:string};
function card(el:Element):Card {
  return {box:el.getBoundingClientRect(),radius:getComputedStyle(el.closest(".image")??el).borderTopLeftRadius};
}
function visible({box}:Card,scrollport?:DOMRect){
  const top=Math.max(0,scrollport?.top??0),bottom=Math.min(innerHeight,scrollport?.bottom??innerHeight);
  return box.width>0&&box.height>0&&box.top>=top-1&&box.bottom<=bottom+1&&box.left>=-1&&box.right<=innerWidth+1;
}
const style=({box,radius}:Card)=>({
  left:box.left+"px",top:box.top+"px",width:box.width+"px",height:box.height+"px",borderRadius:radius
});
const ease="cubic-bezier(.2,.8,.22,1)";
export function referenceMotion(){
  let cancel:undefined|(()=>void);
  const stop=()=>{cancel?.();cancel=undefined};
  function prepare(host?:HTMLElement){
    stop();
    if(!host||!host.animate||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
    const review=host.classList.contains("reviewing");
    const fields=[".composer form",".brief-review .sheet"];
    const photos=[".composer figure img",".photo-strip img"];
    const panel=host.querySelector(fields[+review]);
    if(!panel)return;
    const origin=card(panel);
    const area=host.querySelector(".answers")?.getBoundingClientRect();
    const from=Array.from(host.querySelectorAll(photos[+review]),card);
    return ()=>{
      if(!host.isConnected||review===host.classList.contains("reviewing"))return;
      const dest=host.querySelector(fields[+!review]);
      if(!dest)return;
      const end=card(dest);
      const bounds=host.querySelector(".answers")?.getBoundingClientRect();
      const targets=Array.from(host.querySelectorAll<HTMLImageElement>(photos[+!review]),(img,i)=>({img,a:from[i],b:card(img)}));
      const effects:Animation[]=[];
      const ghosts:HTMLElement[]=[];
      const abort=new AbortController();
      cancel=()=>{
        abort.abort();
        for(const el of ghosts)el.remove();
        for(const effect of effects)effect.cancel();
      };
      for(const event of ["pointerdown","keydown","resize","wheel","touchmove"])
        window.addEventListener(event,stop,{signal:abort.signal,passive:true,capture:true});

      // The sheet grows out of the input, including on text-only briefs.
      if(visible(origin,area)&&visible(end,bounds)){
        const paper=document.createElement("div");
        paper.setAttribute("aria-hidden","true");
        paper.style.cssText="position:fixed;pointer-events:none;z-index:-1;background:var(--bg-panel);box-shadow:0 16px 65px #21428114";
        host.appendChild(paper);
        ghosts.push(paper);
        effects.push(paper.animate([{...style(origin),opacity:.96},{...style(end),opacity:0}],{duration:430,easing:ease}));
      }
      effects.push(dest.animate([{opacity:.1},{opacity:1}],{duration:310,easing:ease}));
      if(review){
        const title=host.querySelector(".composer h1");
        if(title)effects.push(title.animate([{opacity:0,transform:"translateY(6px)"},{opacity:1,transform:"none"}],{
          delay:180,duration:260,easing:ease,fill:"backwards"
        }));
      }
      const order=targets.filter(({img,a,b})=>a&&visible(a,area)&&visible(b,bounds)&&img.complete&&img.naturalWidth);
      // Lead with the frame closest to the destination so the stack never crosses itself.
      if(order.length&&order[0].b.box.left>order[0].a.box.left)order.reverse();
      for(const [index,{img,a,b}] of order.entries()){
        const overlay=document.createElement("img");
        overlay.alt="";
        overlay.setAttribute("aria-hidden","true");
        overlay.style.cssText="position:fixed;pointer-events:none;object-fit:cover;z-index:20;box-shadow:0 3px 9px #07193522;max-width:none";
        overlay.src=img.currentSrc||img.src;
        document.body.appendChild(overlay);
        ghosts.push(overlay);
        const delay=Math.min(index,4)*17,duration=420;
        effects.push(img.animate([{opacity:0},{opacity:0}],{duration:delay+duration}));
        effects.push(overlay.animate([style(a),style(b)],{duration,delay,easing:ease,fill:"backwards"}));
      }
      const endMotion=cancel;
      void Promise.allSettled(effects.map(effect=>effect.finished)).then(()=>{if(cancel===endMotion)stop()});
    };
  }
  return {prepare,stop};
}
