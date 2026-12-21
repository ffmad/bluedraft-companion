import type {Beat} from "./creationTrack.ts";

// One equal-width slot per visual chapter. During a live build the scrubber
// can only travel through recorded slots. History retains the raw event clock
// because revisions can return to a previous chapter any number of times.
export function creationRail(list:Beat[],history:boolean,assembly=false) {
  const chronological=history||list.some((b,i)=>i>0&&b.chapter<list[i-1].chapter);
  const total=list.reduce((s,b)=>s+b.ms,0);
  const counts=Array<number>(6).fill(0);
  for(const item of list)counts[item.chapter-1]+=item.ms;
  const ends:number[]=[];
  let elapsed=0;
  for(const b of list){
    elapsed+=b.ms;
    ends.push(elapsed);
  }
  // The assembly choreography takes the second half of the clay beat.
  // It is a view of the same saved GLB, never a new historical event.
  const boundary=(n:number)=>(n+(assembly&&n>=3?1:0))*1000;
  const onePercent=boundary(6)/100;
  const min=chronological?0:boundary(list[0].chapter-1);
  const max=chronological?total:boundary(list.at(-1)!.chapter);
  let progress=0;
  const slots=list.map((b,i)=>{
    const chapter=b.chapter-1;
    if(list[i-1]?.chapter!==b.chapter)progress=0;
    const from=boundary(chapter),size=boundary(chapter+1)-from;
    const start=chronological?ends[i]-b.ms:from+progress*size/counts[chapter];
    progress+=b.ms;
    const end=chronological?ends[i]:from+progress*size/counts[chapter];
    return {start,end};
  });
  return {
    counts,min,max,total,
    left:chronological?0:min/onePercent,
    width:chronological?100:(max-min)/onePercent,
    position(i:number,at:number){
      const {start,end}=slots[i];
      return start+(end-start)*at;
    },
    seek(value:number){
      for(const [i,{start,end}] of slots.entries()){
        if(value<=end)return {index:i,at:Math.max(0,(value-start)/(end-start))};
      }
      return {index:list.length-1,at:1};
    }
  };
}
