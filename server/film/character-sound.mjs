// The same procedural voices and room as Editorial. Accent times follow the
// solved material contacts and the actual take clock, including retimes.
import {render,pcm24} from '../../tools/film-qa/src/stage/mix.mjs'
export function mixCharacter(seconds,events,deck,pan){
  const sounds=[]
  function play(at,voice,pitch_hz,gain_db,len,x=0){
    const duration=Math.min(len,seconds-at-.004)
    if(duration<.005||at<0)return
    sounds.push({id:'f'+sounds.length,at,duration,voice,gain_db,pitch_hz,position:[x,0,-2]})
  }
  const notes=[293.66,369.99,440,554.37,659.25,739.99,880]
  const cues=[]
  for(const [i,e] of events.entries()){
    const a=e.start/48,b=e.end/48,t=(e.frame??(e.start+e.end)*.5)/48
    const dur=b-a,pitch=notes[i%notes.length]
    cues.push({event:e.kind,frame:e.frame??Math.round(t*48),t})
    if(e.kind==='look'&&e.focus==='camera'){
      const wink=e.wink_frame/48
      play(a+.07,'air',730,-23,Math.min(.36,dur*.4))
      if(Number.isFinite(wink)){play(wink,'wood',698,-16,.093);play(wink+.021,'glass',1760,-24,.35)}
    }else if(e.kind==='hesitate'){
      play(a+.38*dur,'wood',418,-21,.12)
      play(a+.64*dur,'wood',386,-25,.1)
    }else if(['tap','reach'].includes(e.kind)){
      play(t,'polymer',438,-8,.17,pan)
      play(t+.009,'glass',1174.66,-13,.63,pan)
      for(let j=0;j<4;j++)play(t+.09+j*.083,'ceramic',notes[j+2]*1.5,-21,.47,pan-.24*j)
    }else if(e.kind==='jump'){
      play(a+.11*dur,'air',230,-17,dur*.58,pan)
      play(a+.29*dur,'slide',710,-20,dur*.38,-.5)
      play(t,'wood',133,-6,.24,-pan);play(t+.018,'polymer',223,-12,.24,-pan)
      if(deck)play(t+.046,'glass',738,-20,.7,-pan)
    }else if(e.kind==='recoil'||e.kind==='crouch'){
      play(a+.02,'air',340,-19,.31,pan);play(a+.07,'wood',246,-20,.14)
    }else{
      play(a+.04,'ceramic',pitch*1.5,-17,.56,pan)
      play(a+dur*.32,'glass',pitch*2,-23,.58,-pan)
    }
    if(i%2===0)for(const [j,n] of [1,1.5,2.5].entries())play(a+.06*j,'tone',notes[(i/2)%3]*.5*n,-27-j,dur*1.1,(j-1)*.7)
  }
  for(const [i,hz] of [440,659.25,880,1108.7].entries())play(seconds-.64+i*.061,'glass',hz,-22,.52,(i-2)*.35)
  const spec={schema:'bluedraft.soundstage.v1',title:'Character score',duration:seconds,seed:195,
    listener:{position:[0,0,0],right:[1,0,0]},room:{min:[-8,-4,-9],max:[7,6,6],decay_s:.82,tail_db:-19},reference_m:2,events:sounds}
  const {l,r,report}=render(spec,new Map())
  return {audio:'data:audio/wav;base64,'+pcm24(l,r).toString('base64'),spec,report,cues}
}
