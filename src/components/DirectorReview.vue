<template>
  <section class="screen" aria-label="Screening">
    <div class="byline">{{tr('Director’s notes')}} <span>{{review.practices.map(craft).join(' / ')}}</span></div>
    <p class="lead">{{review.judgment}}</p>
    <div class="strip" :aria-label="tr('Screening timeline')">
      <div v-if="review.audio?.envelope" class="levels"><em v-for="(level,i) in review.audio.envelope" :key="i" :style="{height:Math.max(1,32+level*.48)+'px'}"/></div>
      <i v-for="accent in review.audio?.accents" :key="accent" :style="{left:pos(accent)}"/>
      <span v-for="(n,i) in review.notes" :key="i" :data-mark="n.priority"
        :style="{left:pos(n.at),width:pos(n.until-n.at),top:5+6*(i%3)+'px'}"></span>
      <b :style="{left:pos(time)}"></b>
      <input type="range" min="0" :max="review.seconds" step="0.01" :value="time" :aria-label="tr('Seek cut')" @input="emit('seek',Number(($event.target as HTMLInputElement).value))"/>
    </div>
    <div class="clock"><time>{{time.toFixed(2)}}s</time><span>{{review.frames}} {{tr('frames')}} · {{review.audio?.quiet?tr('Silent track'):review.audio?.detector||tr('No audio track')}}</span></div>
    <p><strong>{{tr('Protect')}}</strong> {{review.protect}}</p>
    <p><strong>{{tr('Sound')}}</strong> {{review.sound}}</p>
    <details>
      <summary>{{tr('What the director could assess')}}</summary>
      <p>{{review.limits}}</p>
      <p v-if="review.audio">{{review.audio.samples.toLocaleString()}} {{tr('samples per channel')}} · {{review.audio.rate/1000}} kHz · {{review.audio.peak}} dBFS {{tr('peak')}} · {{review.audio.windows}} {{tr('sound classification windows')}}</p>
      <details v-if="review.audio?.cues?.length">
        <summary>{{tr('Listen to measured accents')}}</summary>
        <p>{{tr('Strong frequencies and time to fade by 20 dB. Background sound can mask a fade.')}}</p>
        <button v-for="c in review.audio.cues" :key="c.at" class="tone" type="button" @click="emit('listen',Math.max(0,c.at-.18))">
          ▶ {{c.at.toFixed(2)}}s · {{c.peak}} dBFS
          <span v-if="c.samples[0]?.[2]?.length">{{c.samples[0][2].map(p=>p[0]).join(' / ')}} Hz</span>
          <span v-if="c.drop20Ms">↘ {{c.drop20Ms}} ms</span>
        </button>
      </details>
      <p v-if="review.alignment">{{tr('Audio match')}} · {{review.alignment.matched}} / {{review.alignment.checked}} {{tr('windows')}} <template v-if="review.alignment.matched"> · {{tr('Largest offset')}} {{review.alignment.largestMs}} ms</template></p>
      <p v-if="review.alignment?.filtered">
        {{tr('Above')}} {{review.alignment.filtered.highPassHz}} Hz · {{review.alignment.filtered.matched}} / {{review.alignment.filtered.checked}} {{tr('windows')}} ·
        {{tr('Cut')}} {{review.alignment.filtered.cutRms}} / {{tr('Reference')}} {{review.alignment.filtered.referenceRms}} dBFS RMS.
        <strong v-if="review.alignment.filtered.possibleDrift">{{tr('Very low frequencies may distort the full-band comparison.')}}</strong>
      </p>
      <p>{{tr('The model reviews ordered frame sheets and measurements. Sound labels are estimates. It cannot audition the original audio directly.')}}</p>
      <p v-for="pref in review.memories" :key="pref.instruction">{{tr('Direction supplied')}} · {{pref.policy}} · {{pref.instruction}}</p>
    </details>
    <a class="local" :href="'/?screening='+encodeURIComponent(id)" target="_blank" rel="noopener">{{tr('Open saved review in a new tab')}}</a>
    <div class="cuts">
      <article v-for="(n,i) in review.notes" :key="i" :data-active="time>=n.at&&time<n.until">
        <button type="button" class="cue" @click="emit('select',i)"><span>▶ {{n.at.toFixed(2)}}s – {{n.until.toFixed(2)}}s</span> {{craft(n.practice)}} <b :data-mark="n.priority">{{tr(n.priority)}}</b></button>
        <p>{{n.seen}}</p>
        <p><strong>{{n.change}}</strong></p>
        <button class="respond" type="button" @click="reply(n)">{{tr('Give direction here')}}</button>
      </article>
    </div>
    <button type="button" class="save" @click="reply()">{{tr('Add my direction')}} · {{time.toFixed(2)}}s</button>
    <a :href="textLink" download="director-notes.txt">{{tr('Save notes')}}</a>
    <section v-if="draft" class="compose">
      <strong>{{tr('Your decision')}} · {{draft.at.toFixed(2)}}s</strong>
      <div>
        <select v-model="draft.policy" aria-label="Choice"><option value="keep">{{tr('Keep')}}</option><option value="avoid">{{tr('Avoid')}}</option></select>
        <select v-model="draft.practice" aria-label="Discipline"><option v-for="k in practices" :key="k" :value="k">{{craft(k)}}</option></select>
        <select v-model="draft.topic" aria-label="Topic"><option v-for="k in topics" :key="k" :value="k">{{tr(k)}}</option></select>
      </div>
      <textarea ref="edit" v-model="draft.instruction" rows="3" maxlength="360" :placeholder="tr('What should we do next time, and why?')" :aria-label="tr('Your direction')"/>
      <div>
        <select v-model="draft.scope" aria-label="Scope"><option value="project">{{tr('This project')}}</option><option value="personal">{{tr('Across my projects')}}</option></select>
        <button type="button" class="save" :disabled="pending||!draft.instruction.trim()" @click="remember">{{tr('Remember')}}</button>
        <button type="button" @click="draft=null">{{tr('Cancel')}}</button>
      </div>
      <small>{{tr('Stored locally when you choose Remember. Replaces this cut’s earlier choice for the same discipline and topic. The next brief takes priority.')}}</small>
    </section>
    <p v-if="message" role="status">{{message}}</p>
    <details v-if="saved.length" class="choices" :open="!!message">
      <summary>{{tr('My saved direction')}} · {{saved.length}}</summary>
      <div v-for="c in saved" :key="c.origin+c.practice+c.topic" class="choice">
        <small>{{c.scope}} · {{craft(c.practice)}} · {{c.topic}} · {{c.at}}s</small>
        <p>{{tr(c.policy)}} · {{c.instruction}}</p>
        <button type="button" :disabled="pending" @click="update('forgetDirection',c)">{{tr('Forget')}}</button>
      </div>
    </details>
  </section>
</template>
<script lang="ts">
type Cue={practice:string;at:number;until:number;priority:string;seen:string;change:string}
type Preference={scope:string;topic:string;policy:string;practice:string;instruction:string}
type Choice=Preference&{at:number;origin:string;hash:string;touched:number}
export type Screening={alignment?:null|{matched:number;checked:number;largestMs:number|null;filtered?:{matched:number;checked:number;possibleDrift:boolean;cutRms:number;referenceRms:number;highPassHz:number}};verdict?:string;sha:string;referenceSha?:string;practices:string[];judgment:string;protect:string;sound:string;limits:string;frames:number;seconds:number;notes:Cue[];memories:Preference[];audio:null|{cues?:{at:number;peak:number;drop20Ms:number|null;samples:[number,number,[number,number][]][]}[];envelope?:number[];detector:string;quiet:boolean;samples:number;rate:number;peak:number;windows:number;accents:number[]}}
</script>
<script setup lang="ts">
import {ref,onMounted,nextTick,computed} from 'vue'
import {tr} from '../i18n'
const {review,id,time}=defineProps<{review:Screening;id:string;time:number}>()
const emit=defineEmits<{seek:[seconds:number];listen:[seconds:number];select:[index:number]}>()
const practices=['performance','advertising','narrative','action','space','explanation','material','graphic','continuity','editing','sound','custom']
const topics=['overall','staging','camera','acting','light','editing','sound']
const craft=(k:string)=>tr(k==='performance'?'Character animation':k==='custom'?'General':k.slice(0,1).toUpperCase()+k.slice(1))
const pos=(s:number)=>Math.min(100,100*s/review.seconds)+'%'
const saved=ref<Choice[]>([]),pending=ref(false),message=ref(''),edit=ref<HTMLTextAreaElement>()
const draft=ref<(Preference&{at:number})|null>(null)
const textLink=computed(()=>'data:text/plain;charset=utf-8,'+encodeURIComponent([review.verdict,review.judgment,review.protect,review.sound,
  ...review.notes.map(n=>[n.at+'–'+n.until+'s · '+n.practice+' · '+n.priority,n.seen,n.change].join('\n')),review.limits,review.sha].join('\n\n')))
async function reply(cue?:Cue){
  const practice=cue?.practice||review.practices[0]
  const at=Math.min(cue?.at??time,review.seconds-.001)
  draft.value={at,practice,scope:'project',policy:'keep',topic:practice==='sound'?'sound':'overall',instruction:''}
  if(cue)emit('seek',cue.at)
  await nextTick()
  edit.value?.focus()
  edit.value?.scrollIntoView({block:'center'})
}
async function update(action:string,value:object={}){
  pending.value=true
  try{
    const r=await fetch('/api/prompt-film',{method:'POST',headers:{'Content-Type':'application/json','X-BlueDraft-Build':'1'},
      body:JSON.stringify({action,id,consent:action!=='listDirection',...value})})
    const data=await r.json()
    if(!r.ok)throw Error(data.error||tr('Could not save direction'))
    saved.value=data.choices
    if(action==='rememberDirection'){message.value=tr('Saved. Choose Use saved creative preferences on the next brief.');draft.value=null}
    if(action==='forgetDirection')message.value=tr('Forgotten for future briefs.')
  }catch(e){message.value=(e as Error).message}finally{pending.value=false}
}
function remember(){if(draft.value)return update('rememberDirection',{...draft.value,hash:review.sha})}
onMounted(()=>update('listDirection'))
</script>
<style scoped>
.screen{margin-top:20px;font-size:14px;line-height:1.5;overflow-wrap:anywhere}.byline,.clock,.compose div,.cue{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:space-between}.byline,.clock,small{font-size:12px;color:var(--text-muted)}.byline{border-top:1px solid var(--ring);padding-top:18px;font-weight:630}.lead{font-size:17px;font-weight:540;letter-spacing:-.015em}
.screen .local{padding:0;margin:0;background:transparent;font-size:13px;text-decoration:underline}.levels{display:flex;align-items:end;gap:1px;position:absolute;inset:24px 0 0 0}.levels em{flex:1;background:var(--text-muted);opacity:.44}
.tone{display:flex;flex-wrap:wrap;gap:8px;margin:4px 0;width:100%;font-variant-numeric:tabular-nums}.strip{position:relative;height:58px;background:var(--ring);border-radius:9px;overflow:hidden;margin:0 0 6px}.strip b,.strip i,.strip span{position:absolute;display:block}.strip i{bottom:0;width:2px;background:var(--text-main);height:11px}.strip span{border-radius:4px;height:5px}.strip b{background:var(--text-main);width:2px;inset-block:0}.strip input{width:100%;height:100%;margin:0;position:absolute;inset:0;opacity:0;cursor:ew-resize}.strip:focus-within{outline:2px solid #417fff}
[data-mark=fix]{background:#ffb39b}[data-mark=try]{background:#95bcff}[data-mark=keep]{background:#7de0bd}.clock,time,.cue{font-variant-numeric:tabular-nums}
button,select,textarea,a{color:inherit;font:inherit;font-weight:550;border:0;border-radius:12px;padding:10px 12px;background:var(--ring);cursor:pointer;min-height:42px}select{max-width:100%}button:disabled{opacity:.5}summary{cursor:pointer}details{font-size:13px;color:var(--text-muted);padding:7px 0}.cuts{margin-block:14px}.cuts article{padding:12px;border-top:1px solid var(--ring)}.cuts article[data-active=true]{background:var(--ring);border-radius:15px}.cue{width:100%;font-size:13px;text-align:left;justify-content:flex-start}.cue b{color:#112137;margin-left:auto;font-size:11px;padding:2px 7px;text-transform:uppercase;border-radius:6px}.cuts p,.choice p{margin-block:8px}.respond{background:transparent;font-size:13px;text-decoration:underline;padding:4px 0}.save{background:#194eec;color:white}a{margin-left:7px;display:inline-flex;align-items:center;box-sizing:border-box;text-decoration:none}.compose,.choice{margin-top:10px;padding:12px;border:1px solid var(--ring);border-radius:14px}.compose div{justify-content:start;margin-block:9px}textarea{width:100%;box-sizing:border-box;font-size:16px;cursor:text;font-weight:400}
</style>
