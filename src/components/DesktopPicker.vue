<template>
  <div class="model-controls" :class="{first:invite}">
  <button type="button" ref="trigger" class="model-trigger" :disabled="disabled" aria-haspopup="dialog"
    :title="display" :aria-label="tr('Choose an app and model')+' · '+display" @click="open">
    <img v-if="catalog.icon(catalog.provider)" :src="catalog.icon(catalog.provider)" alt="">
    <span v-else class="letter" aria-hidden="true">{{catalog.provider[0] || '✦'}}</span>
    <span class="model-summary">
      <small v-if="pendingChoice" class="provider-caption">{{tr("Checking…")}}</small>
      <small v-else-if="!invite" class="provider-caption">{{tr('Build with')}}{{catalog.model?' '+catalog.provider:''}}</small>
      <strong>{{invite&&!state.initializing?tr("Choose AI model"):compactName||display}}</strong>
      <small v-if="selectedAvail && selectedAvail.state!=='unknown'" class="trigger-avail" :data-state="selectedAvail.state">
        {{tr(availabilityBadge(selectedAvail))}}{{selectedAvail.stale?' · '+tr('Saved'):''}}
      </small>
    </span>
    <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true"><path d="m6 8 4-4 4 4m-8 4 4 4 4-4"/></svg>
  </button>
  <button v-if="catalog.model?.efforts.length||pendingChoice?.effort" ref="effortTrigger" type="button" class="effort-trigger" :disabled="disabled||!catalog.model"
    aria-haspopup="dialog" :aria-label="tr('Reasoning effort')+' · '+tr(effortLabel(displayEffort))" @click="catalog.model&&openEfforts(catalog.model,true)">
    <span class="effort-meter" aria-hidden="true">
      <i v-for="k in 5" :key="k" :class="{lit:k<=intensity}" :style="{height:(4+k*3)+'px'}"/>
    </span>
    <span class="model-summary">
      <small class="effort-caption">{{tr('Effort')}}</small>
      <strong>{{catalog.invalidEffort?tr('Choose'):tr(effortLabel(displayEffort))}}</strong>
    </span>
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true"><path d="m6 8 4-4 4 4m-8 4 4 4 4-4"/></svg>
  </button>
  </div>
  <Teleport to="body">
    <dialog ref="popup" class="app-picker" aria-labelledby="app-picker-title" @close="restoreFocus" @keydown.stop
      @cancel="state.saving && $event.preventDefault()" @click.self="close">
      <div class="picker-window">
        <header>
          <h2 id="app-picker-title">{{tr(levelModel?'Reasoning effort':'Choose an app and model')}}</h2>
          <button v-if="levelModel" type="button" class="refresh" @click="browse(active)">‹ {{tr('Models')}}</button>
          <button v-else type="button" :disabled="!!state.pending||state.saving||!!state.installing" class="refresh" @click="refresh">
            <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/></svg>
            {{tr('Refresh')}}
          </button>
          <button type="button" class="close" :aria-label="tr('Close')" :disabled="state.saving" @click="close">×</button>
        </header>
        <div class="columns">
          <aside :aria-label="tr('Apps on this Mac')">
            <section v-for="group in groups" :key="group.title">
              <h3>{{tr(group.title)}}</h3>
              <button v-for="name in group.names" :key="name" type="button" :data-app="name" :aria-pressed="catalog.group(active)===name"
                :disabled="state.saving" @click="browse(name)">
                <img v-if="catalog.icon(name)" :src="catalog.icon(name)" alt="">
                <span v-else class="letter" aria-hidden="true">{{name[0]}}</span>
                <span>{{name}}</span>
                <i v-if="name===catalog.group(catalog.provider) && catalog.model" :aria-label="tr('Selected')" />
              </button>
            </section>
          </aside>
          <section class="choices" aria-live="polite">
            <template v-if="levelModel">
              <div class="level-title">{{levelModel.name}}</div>
              <div class="levels" ref="levels" @keydown.down.prevent="stepLevel(1)" @keydown.up.prevent="stepLevel(-1)">
                <button type="button" v-for="option in levelModel.efforts" :key="option.id" :data-effort="option.id"
                  :disabled="state.saving" :aria-pressed="level(levelModel)===option.id"
                  @click="select(active,option.modelId||levelModel.id,option.id)">
                  <span><strong>{{tr(effortLabel(option.id))}}</strong>
                    <small v-if="option.description">{{option.description}}</small>
                  </span>
                  <svg v-if="level(levelModel)===option.id" viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.1" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg>
                </button>
              </div>
            </template>
            <div v-else-if="earlier" class="connections">
              <button type="button" class="refresh" @click="browse('Grok Build')">‹ Grok Build</button>
              <h4>{{tr('Earlier connections')}}</h4>
              <p>{{tr('Use an existing sign-in for text requests. Choose Grok Build for photos.')}}</p>
              <button v-for="name in state.legacy" :key="name" type="button" :data-legacy="name"
                :disabled="state.saving" @click="browse(name)">{{name==='Grok'?'Grok CLI 1.x':name}} <span aria-hidden="true">›</span></button>
            </div>
            <div v-else-if="loading" class="empty" role="status">
              <span class="spinner" />{{tr('Checking models in')}} {{active || tr('your apps')}}…
            </div>
            <div v-else-if="installing && listing?.update" class="empty" role="status">
              <span class="spinner" />{{tr('Updating Claude Code…')}}
            </div>
            <div v-else-if="!catalog.hostBrowser&&listing&&listing.state!=='ready'" class="empty">
              <p>{{tr("Connect this provider on your Mac, then refresh here.")}}</p>
            </div>
            <div v-else-if="listing?.installVersion || installing" class="empty install">
              <img v-if="catalog.icon(active)" :src="catalog.icon(active)" alt="">
              <h4>{{tr('Build with')}} {{active}}</h4>
              <p>{{tr(isGrok
                ?'Install the Grok Build CLI for Bluedraft, then sign in with your account. Existing tools stay in place.'
                :isClaude?'Install Anthropic’s command-line tool on this Mac. You’ll sign in with Anthropic and choose a model here.'
                :'Install Google’s command-line tool to use your Antigravity account in Bluedraft. No Gemini API key needed.')}}</p>
              <button type="button" class="pick-action" :data-install="isGrok?'grok':isClaude?'claude':'agy'" :disabled="!!state.installing" @click="catalog.installClient(active)">
                <span v-if="installing" class="spinner" aria-hidden="true" />
                {{tr(installing?'Installing and verifying…':isGrok?'Install Grok Build':isClaude?'Install Claude Code':'Install agy')}}
              </button>
              <small v-if="isGrok">Grok {{listing?.installVersion}} · xAI · {{tr('This Mac only')}}</small>
              <small v-else>{{isClaude?'claude':'agy'}} {{listing?.installVersion}} · {{isClaude?'Anthropic PBC':tr('Google LLC')}} · ~/.local/bin</small>
            </div>
            <div v-else-if="!listing || listing.state!=='ready'" class="empty">
              <img v-if="catalog.icon(active)" :src="catalog.icon(active)" alt="">
              <h4>{{active}}</h4>
              <p v-if="active==='Gemini'&&!catalog.nativeKey">{{tr('The browser uses a Gemini connection configured on the host. To use your Mac keychain, connect Gemini in the Mac app.')}}</p>
              <p v-else-if="active==='Antigravity' && listing?.state==='signedOut'">{{tr('Sign in with Google to use the models on your Antigravity plan.')}}</p>
              <p v-else-if="isGrok && listing?.state==='signedOut'">{{tr('Sign in through your browser to see the models and effort levels available to your Grok Build account.')}}</p>
              <p v-else-if="isClaude && listing?.state==='signedOut'">{{tr('Sign in with Anthropic in your browser. Claude Code manages your account on this Mac.')}}</p>
              <p v-else-if="listing?.state==='signedOut'">{{tr(active==='Gemini'
                ?'Connect a Google AI Studio key to see Gemini models. The key stays in your Mac keychain.'
                :'Sign in to see the models available to your account.')}}</p>
              <p v-else-if="listing?.state==='missing'">{{tr('The previous app is no longer installed. Choose another app or refresh after reinstalling.')}}</p>
              <p v-else>{{tr(active==='Claude Code'?'Claude Code didn’t return a model list. Check your connection and refresh, or update Claude Code.':'Couldn’t read the model list. Check your connection and refresh.')}}</p>
              <button v-if="active==='Gemini'?catalog.nativeKey:listing?.state==='signedOut'" type="button" class="pick-action"
                :disabled="!!state.signingIn" @click="catalog.connect(active)">
                {{tr(state.signingIn===active?'Waiting for sign-in…':active==='Gemini'?'Connect Gemini':'Sign in to')}} {{state.signingIn!==active && active!=='Gemini'?active:''}}
              </button>
            </div>
            <template v-else>
              <label class="search">
                <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
                <input ref="search" v-model="query" type="search" :aria-label="tr('Search models')" :placeholder="tr('Search')+' '+active+' '+tr('models')"
                  autocomplete="off" spellcheck="false" @keydown.down.prevent="move(1)" @keydown.enter.prevent="first">
              </label>
              <div class="result-count">
                <span>{{results.length}} {{tr(results.length===1?'model':'models')}} {{listing.cached?'· '+tr('Saved list'):''}}</span>
                <span v-if="photos && results.length && results.every(m=>!m.images)">{{tr('Choose another app for photos')}}</span>
                <span v-else-if="results.some(m=>m.efforts.length)">{{tr('Effort')}}</span>
              </div>
              <div v-if="listing.loadingUsage&&!providerAvail" class="avail-bar" role="status">{{tr('Checking remaining usage…')}}</div>
              <div v-else-if="providerAvail" class="avail-bar" role="status" :data-state="providerAvail.state">
                <template v-if="providerAvail.state==='ready' && providerAvail.pools.length">
                  <span v-for="pool in providerAvail.pools" :key="pool.id" class="pool-chip" :data-state="pool.state"
                    :title="poolSummary(pool)">
                    <strong>{{pool.label}}</strong>
                    <span>{{pool.exhausted?tr('Limit reached'):pool.remainingPct!==null?`${pool.remainingPct}%`+' '+tr('left'):tr('Unknown')}}{{pool.limitingWindow?' · '+pool.limitingWindow:''}}</span>
                    <em v-if="pool.resetAt">{{tr('Resets in')}} {{formatResetCountdown(pool.resetAt)}}</em>
                  </span>
                  <span v-if="providerAvail.stale" class="stale-note">{{tr('Saved · may be outdated')}}</span>
                </template>
                <span v-else-if="providerAvail.state==='unavailable'" class="stale-note">{{tr('Account usage temporarily unavailable')}}</span>
              </div>
              <div ref="rows" class="model-list" @keydown.up.prevent="move(-1)" @keydown.down.prevent="move(1)">
                <div v-for="item in results" :key="item.id" class="model-row" :class="{picked:selected(item)}"
                  :data-exhausted="modelAvail(item)?.exhausted?'true':undefined">
                <button type="button" :data-model="item.id"
                  :disabled="state.saving || (photos && !item.images)" :aria-pressed="selected(item)"
                  :title="availabilityTooltip(modelAvail(item)) || undefined"
                  @click="select(active,item.id,level(item))">
                  <span class="row-name">{{item.name}}
                    <small v-if="item.default">{{tr('Default')}}</small>
                    <small v-if="modelAvail(item)" class="avail-pill" :data-state="modelAvail(item)?.state"
                      :aria-label="availabilityTooltip(modelAvail(item))">
                      {{tr(availabilityBadge(modelAvail(item)))}}{{modelAvail(item)?.exhausted && modelAvail(item)?.resetAt?' · '+formatResetCountdown(modelAvail(item)?.resetAt):''}}
                    </small>
                  </span>
                  <span class="kind" v-if="!item.images">{{tr('Text only')}}</span>
                  <svg v-if="selected(item)" viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.1" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg>
                </button>
                <button v-if="item.efforts.length" class="row-effort" type="button"
                  :aria-label="item.name+' · '+tr('Effort')+' · '+tr(effortLabel(level(item)))"
                  :disabled="state.saving || (photos && !item.images)" @click="openEfforts(item)">
                  {{tr(effortLabel(level(item)))}}
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>
                </button>
                </div>
                <p v-if="!results.length" class="no-result">{{tr('No models match this search.')}}</p>
              </div>
            </template>
          </section>
        </div>
        <footer v-if="catalog.hostBrowser && isClaude && listing?.update && !levelModel && !installing && !state.signingIn && !state.error" class="update-bar">
          <span>{{tr('Claude Code on this Mac')}} · {{listing.update.from}} → {{listing.update.to}}</span>
          <button type="button" class="refresh" data-update="claude" :disabled="!!state.installing || loading || state.saving" @click="catalog.installClient(active,true)">{{tr('Update Claude Code')}}</button>
        </footer>
        <footer v-else-if="catalog.group(active)==='Grok Build' && state.legacy.length && !levelModel && !earlier && !installing && !state.signingIn && !state.error" class="update-bar">
          <span>{{isGrok?tr('Already signed in to an earlier app?'):active+' · '+tr('Earlier connection')}}</span>
          <button v-if="isGrok" type="button" class="refresh" data-earlier @click="earlier=true">{{tr('Earlier connections')}} ›</button>
          <button v-else type="button" class="refresh" @click="browse('Grok Build')">‹ Grok Build</button>
        </footer>
        <footer v-else :role="state.error?'alert':'status'">{{state.error || tr(hint)}}</footer>
      </div>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import {computed,nextTick,ref} from "vue";
import {tr} from "../i18n";
import type {DesktopCatalog} from "../utils/desktopModels";
import {availabilityBadge,availabilityTooltip,effortLabel,formatResetCountdown,selectedEffort,type DesktopModel,type ModelAvailability,type PoolAvailability,type ProviderAvailability} from "../utils/modelOptions";
const props=defineProps<{catalog:DesktopCatalog;disabled:boolean;photos:boolean;invite?:boolean}>();
const emit=defineEmits<{change:[]}>();
const {catalog}=props;
const state=catalog.state;
// Keep the saved selection visible while the provider is starting. Never
// make it runnable until the current account has confirmed that exact choice.
const pendingChoice=computed(()=>!catalog.model&&state.choice&&state.pending===state.choice.provider?state.choice:null);
const displayEffort=computed(()=>pendingChoice.value?.effort||catalog.effort);
const pendingName=computed(()=>{
  const id=pendingChoice.value?.id;
  if(!id)return "";
  return id.replace(/^claude-(\w+)-(\d+)-(\d+)$/i,"$1 $2.$3")
    .replace(/^gpt-(\d+(?:\.\d+)?)-astra$/i,"Astra $1")
    .replace(/^gemini-(\d+)-(\w+)$/i,"$2 $1")
    .replace(/^\w/,c=>c.toUpperCase());
});
const compactName=computed(()=>pendingName.value||catalog.model?.name.replace(/^(?:ChatGPT|Codex|Claude Code|Claude|Grok Build)\s+(?=\S)/i,"").replace(/^Gemini (\d+(?:\.\d+)?) (Neon|Carbon|Hydrogen)$/i,"$2 $1").replace(/^GPT-(\d+(?:\.\d+)?) Astra$/i,"Astra $1"));
const intensity=computed(()=>{
  const value=displayEffort.value?.toLowerCase();
  if(!value||catalog.invalidEffort)return 0;
  return ({none:0,minimal:1,low:1,medium:2,high:3,xhigh:4,extra:4,max:5,ultra:5} as Record<string,number>)[value]??0;
});
const trigger=ref<HTMLButtonElement>(),popup=ref<HTMLDialogElement>(),search=ref<HTMLInputElement>(),rows=ref<HTMLDivElement>();
const query=ref(""),active=ref("");
const levelModel=ref<DesktopModel>(),levels=ref<HTMLElement>(),effortTrigger=ref<HTMLButtonElement>();
let viaEffort=false;
function level(m:DesktopModel){
  const id=selectedEffort(m,state.choice);
  return m.efforts.some(o=>o.id===id)?id:m.defaultEffort||"";
}
function stepLevel(dir:number){
  const buttons=Array.from(levels.value?.querySelectorAll("button")||[]);
  const current=buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[current+dir]?.focus();
}
async function openEfforts(item:DesktopModel,fromTrigger=false){
  viaEffort=fromTrigger;
  levelModel.value=item;
  active.value=item.provider;
  if(!popup.value?.open)popup.value?.showModal();
  await nextTick();
  (levels.value?.querySelector<HTMLButtonElement>("[aria-pressed=true]")||levels.value?.querySelector("button"))?.focus();
}
function restoreFocus(){
  (viaEffort?effortTrigger.value:trigger.value)?.focus();
  levelModel.value=undefined;
  earlier.value=false;
}
const groups=computed(()=>[
  {title:"Build in Bluedraft",names:state.providers.filter(p=>p!=="Gemini")},
  {title:"API connection",names:state.providers.filter(p=>p==="Gemini")}
].filter(g=>g.names.length));
const display=computed(()=>state.initializing?tr("Finding apps…"):
  pendingChoice.value?pendingName.value+" · "+tr("Checking…"):(catalog.model?catalog.provider+" · "+catalog.model.name:tr("Choose app & model")));
const listing=computed(()=>state.listings[active.value]);
const providerAvail=computed<ProviderAvailability|null>(()=>{
  const a=listing.value?.availability;
  return a?.supported?a:null;
});
const selectedAvail=computed<ModelAvailability|null>(()=>{
  if(!catalog.model)return null;
  const a=state.listings[catalog.provider]?.availability;
  return a?.supported?(a.byModel?.[catalog.model.id]??null):null;
});
function modelAvail(item:DesktopModel):ModelAvailability|null{
  return providerAvail.value?.byModel?.[item.id]??null;
}
function poolSummary(pool:PoolAvailability){
  const parts=pool.windows.map(w=>`${w.window}: ${w.remainingPct}% left${w.resetAt?` (resets in ${formatResetCountdown(w.resetAt)})`:""}`);
  return `${pool.label} (${pool.scope.replace("_"," ")}) — ${parts.join(", ")||"unknown"}`;
}
const earlier=ref(false);
const isGrok=computed(()=>active.value==="Grok Build");
const isClaude=computed(()=>active.value==="Claude Code");
const installing=computed(()=>!!active.value&&state.installing===active.value);
const hint=computed(()=>{
  if(!catalog.hostBrowser&&listing.value?.state!=="ready")return "Connect accounts on the Mac that runs Bluedraft.";
  if(state.installing&&!installing.value)return "Another installation is in progress.";
  if((isClaude.value||isGrok.value||active.value==="Antigravity")&&listing.value?.state==="signedOut")
    return "Sign-in opens your browser. Return here to choose a model.";
  if(listing.value?.installVersion||installing.value)return "Installation leaves your brief and photos on this Mac.";
  if(levelModel.value)return "Higher effort may take longer and use more of your allowance.";
  if(earlier.value)return "Changing connections keeps your brief and references.";
  if(listing.value?.state==="ready" && listing.value.availability?.state==="unsupported")
    return "You can choose a model and effort here. Remaining account usage is unavailable.";
  return "Choose a model or change its effort. Bluedraft remembers your choice on this computer.";
});
const loading=computed(()=>state.initializing||state.pending===active.value);
const selected=(m:DesktopModel)=>catalog.provider===m.provider && catalog.model?.id===m.id;
const results=computed(()=>{
  const q=query.value.trim().toLowerCase().split(/\s+/);
  return catalog.options(active.value).filter(m=>q.every(t=>(m.name+" "+m.id+" "+m.efforts.map(e=>e.id).join(" ")).toLowerCase().includes(t)));
});
function move(step:number){
  const options=Array.from(rows.value?.querySelectorAll<HTMLButtonElement>("[data-model]:enabled")||[]);
  const index=options.indexOf(document.activeElement as HTMLButtonElement);
  if(index+step<0){search.value?.focus();return}
  options[index+step]?.focus();
}
function first(){rows.value?.querySelector<HTMLButtonElement>("button:enabled")?.click()}
async function browse(name:string,reload=false){
  levelModel.value=undefined;
  earlier.value=false;
  active.value=name;
  catalog.state.error="";
  query.value="";
  await nextTick();
  if(active.value!==name)return;
  popup.value?.querySelector<HTMLElement>("aside [aria-pressed=true]")?.scrollIntoView({block:"nearest",inline:"nearest"});
  await catalog.refresh(name,reload);
  if(active.value!==name)return;
  await nextTick();
  if(!matchMedia("(pointer:coarse)").matches)search.value?.focus();
  if(rows.value){
    rows.value.scrollTop=0;
    rows.value.querySelector("[aria-pressed=true]")?.scrollIntoView({block:"nearest"});
  }
}
async function refresh(){
  const name=active.value;
  if(!state.providers.includes(catalog.group(name)))return browse(state.providers[0]||"");
  await browse(name,true);
}
function open(){
  viaEffort=false;
  popup.value?.showModal();
  browse(state.providers.includes(catalog.group(catalog.provider))?catalog.provider:state.providers[0]||"");
}
function close(){if(!state.saving)popup.value?.close()}
async function select(provider:string,id:string,effort?:string){
  if(await catalog.choose(provider,id,effort)){emit("change");close()}
}
defineExpose({open});
</script>

<style scoped>
.model-controls,.app-picker{
  --edge:color-mix(in srgb,var(--text-muted) 20%,transparent);
  --wash:color-mix(in srgb,var(--cyan) 8%,var(--bg-panel));
  --quiet:color-mix(in srgb,var(--text-main) 5%,transparent);
  font:500 13px/1.35 var(--font-sans);color:var(--text-main);
}
button{display:flex;align-items:center;gap:9px;background:transparent;cursor:pointer;color:inherit;border:0;border-radius:9px;text-align:left;padding:0;font:inherit}
button:hover:enabled{background:var(--quiet)}
button:disabled{opacity:.52;cursor:default}
button:focus-visible{outline:2px solid var(--cyan);outline-offset:-2px}
img,.letter{width:26px;height:26px;object-fit:contain;flex-shrink:0}
.letter{display:grid;place-items:center;background:var(--wash);font-weight:650;color:var(--cyan);border-radius:7px}
.model-controls{display:flex;gap:6px;min-width:0;max-width:360px}
.model-trigger,.effort-trigger{background:var(--bg-panel);border:1px solid var(--edge);padding:6px 10px;border-radius:12px;min-height:48px;min-width:0}
.model-trigger{flex:1;min-width:148px}
.effort-trigger{flex:none;min-width:83px;justify-content:space-between;gap:5px;background:color-mix(in srgb,var(--bg-panel) 75%,var(--wash))}
.effort-trigger svg,.model-trigger svg{color:var(--text-muted)}
.effort-trigger:enabled:hover{border-color:var(--cyan);background:var(--wash)}
.model-trigger:hover:enabled{background:var(--wash);border-color:color-mix(in srgb,var(--cyan) 46%,transparent)}
.model-trigger svg{color:var(--text-muted);flex:none;margin-left:auto}
.model-summary{display:grid;min-width:0;gap:1px}
.model-summary small{font-size:11px;line-height:1.2;color:var(--text-muted)}
.model-summary strong{font-size:13px;font-weight:620;overflow-wrap:anywhere;line-height:1.22}
dialog.app-picker{position:fixed;inset:0;margin:auto;width:min(698px,calc(100vw - 28px));max-width:none;height:min(580px,calc(100dvh - 28px));max-height:none;padding:0;overflow:hidden;background:var(--bg-panel);border:1px solid var(--edge);border-radius:19px;box-shadow:0 32px 90px -16px #07153556,0 0 0 1px #06193d09}
.app-picker:not([open]){display:none}
.app-picker::backdrop{background:rgba(16,27,53,.24);backdrop-filter:blur(3px)}
.picker-window{display:grid;grid-template-rows:auto minmax(0,1fr) auto;height:100%}
header,.refresh,.close,.search,.row-name,.result-count{display:flex;align-items:center}
header{padding:15px 18px 15px 22px;border-bottom:1px solid var(--edge);gap:12px}
h2,h3,h4,p{margin:0;color:inherit;line-height:1.35}
h2{font-size:18px;font-weight:660;letter-spacing:-.034em}
.refresh{margin-left:auto;color:var(--cyan);font-weight:550;padding:6px 8px;gap:5px}
.close{justify-content:center;background:var(--quiet);width:28px;height:28px;border-radius:50%;font-size:21px;color:var(--text-muted)}
.columns{display:grid;min-height:0;grid-template-columns:220px minmax(0,1fr)}
aside{padding:14px 11px 15px;background:color-mix(in srgb,var(--bg-root) 85%,var(--bg-panel));border-right:1px solid var(--edge);overflow:auto}
aside section+section{margin-top:14px}
h3{color:var(--text-muted);font-size:11.5px;letter-spacing:0;font-weight:570;padding:0 9px 4px}
aside button{width:100%;font-weight:530;padding:6px 9px;min-height:39px;line-height:1.15;gap:8px}
aside button i{width:6px;height:6px;background:var(--cyan);margin-left:auto;border-radius:50%}
button[aria-pressed=true],button[aria-pressed=true]:hover:enabled{background:var(--wash);color:var(--cyan)}
.choices{display:flex;flex-direction:column;min-width:0;min-height:0;padding:17px 13px 9px}
.connections{overflow:auto;display:grid;gap:10px;padding:0 8px 12px}
.connections .refresh{margin:0 0 6px -8px;justify-self:start}
.connections h4{font-size:17px}
.connections p{color:var(--text-muted);line-height:1.45;margin-bottom:6px}
.connections [data-legacy]{padding:10px 14px;min-height:44px;border:1px solid var(--edge);justify-content:space-between;font-size:14px}
.connections [data-legacy] span{font-size:19px;color:var(--cyan)}
.search{flex:none;gap:8px;padding:8px 11px;color:var(--text-muted);border:1px solid var(--edge);margin:0 5px;background:var(--bg-root);border-radius:10px}
.search:focus-within{border-color:color-mix(in srgb,var(--cyan) 55%,var(--edge));box-shadow:0 0 0 2px var(--wash)}
.search input{background:none;flex:1;border:0;outline:none;box-shadow:none;padding:0;min-width:0;color:var(--text-main);font:inherit;font-size:14px}
.search input::placeholder{color:var(--text-muted)}
.result-count{margin:13px 9px 6px;color:var(--text-muted);font-size:12px;justify-content:space-between;gap:6px}
.model-list{min-height:0;overflow:auto;overscroll-behavior:contain;scroll-padding:4px}
.model-row{display:flex;align-items:center;border-radius:9px;padding-right:5px;gap:6px}
.model-row.picked{background:var(--wash);color:var(--cyan)}
.model-row button[data-model]{flex:1;min-width:0;padding:9px 8px 9px 11px;min-height:40px;font-size:14px;gap:8px}
.model-row.picked button[data-model]{background:transparent}
.row-effort{font-size:12px;color:var(--text-muted);justify-content:flex-end;padding:6px 5px 6px 10px;gap:5px;font-weight:500;min-width:68px}
.picked .row-effort{color:var(--cyan);background:var(--bg-panel)}
.level-title{font-weight:630;font-size:15px;margin:1px 12px 11px}
.levels{overflow:auto;min-height:0}
.levels button{width:100%;justify-content:space-between;padding:9px 13px;min-height:44px}
.levels strong,.levels small{display:block}
.levels strong{font-size:14px;font-weight:590}
.levels small{font-size:12px;color:var(--text-muted);margin-top:3px;line-height:1.34;font-weight:440}
.levels svg,.model-list svg{flex:none}
.row-name{gap:9px;font-weight:550;overflow-wrap:anywhere;text-align:left;margin-right:auto;flex-wrap:wrap}
.kind,.row-name small{font-size:11px;font-weight:500;flex:none;color:var(--text-muted)}
.row-name small{border-radius:6px;background:var(--quiet);padding:2px 6px}
.trigger-avail{font-size:10.5px;font-weight:560;color:var(--text-muted)}
.trigger-avail[data-state=low]{color:var(--text-main)}
.trigger-avail[data-state=exhausted]{color:var(--red)}
.avail-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:2px 8px 8px;padding:6px 9px;border-radius:9px;background:var(--quiet);font-size:11.5px;color:var(--text-muted)}
.pool-chip{display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:6px;background:var(--bg-panel);border:1px solid var(--edge)}
.pool-chip strong{font-weight:600;color:var(--text-main)}
.pool-chip em{font-style:normal;opacity:.85}
.pool-chip[data-state=low]{border-color:color-mix(in srgb,#d97706 45%,var(--edge));color:#b76e00}
.pool-chip[data-state=exhausted]{border-color:color-mix(in srgb,var(--red) 45%,var(--edge));color:var(--red)}
.stale-note{font-size:11px;opacity:.85}
.avail-pill[data-state=low]{background:color-mix(in srgb,#d97706 14%,transparent);color:#b76e00}
.avail-pill[data-state=exhausted]{background:color-mix(in srgb,var(--red) 14%,transparent);color:var(--red)}
.model-row[data-exhausted=true] button[data-model]{opacity:.72}
.empty,.no-result{display:flex;align-items:center;justify-content:center;text-align:center;height:100%;justify-content:safe center;flex-direction:column;gap:11px;margin:auto;color:var(--text-muted);font-weight:450;line-height:1.5;max-width:305px;padding:10px;overflow:auto}
.empty img{width:52px;height:52px;flex:none}
.empty h4{font-size:18px;font-weight:620;letter-spacing:-.02em;color:var(--text-main)}
.install{height:auto;max-height:100%;justify-content:safe center}
.install p{max-width:275px}
.install small{font-size:11px}
.install .spinner{border-color:#ffffff58;border-top-color:#fff}
.pick-action{flex:none;min-height:44px;padding:10px 18px;color:white;background:#1951df;font-weight:560;margin-top:3px}
.pick-action:enabled:hover{background:#103fc2}
.spinner{width:19px;height:19px;border-radius:50%;border:2px solid var(--edge);border-top-color:var(--cyan);animation:spin 1s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
footer{border-top:1px solid var(--edge);font-weight:440;color:var(--text-muted);padding:12px 20px;font-size:12px}
.update-bar{display:flex;align-items:center;justify-content:space-between;gap:4px 12px;flex-wrap:wrap;padding-block:7px}
.update-bar .refresh{min-height:34px;font-size:13px}
footer[role=alert]{color:var(--red)}
@media(max-width:750px){.model-controls{grid-column:1/-1;width:100%;max-width:none}.model-trigger{min-width:0}.columns{grid-template-columns:192px minmax(0,1fr)}aside{padding-inline:6px}}
@media(max-width:550px){
  .install{padding:4px;gap:8px}
  .columns{grid-template-columns:100%;grid-template-rows:auto minmax(0,1fr)}
  header{padding:12px;gap:5px}h2{font-size:16px}
  aside{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);padding:6px 4px;gap:2px;border-bottom:1px solid var(--edge);border-right:0}
  aside section{display:contents}
  aside h3{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  aside button{position:relative;min-width:0;min-height:58px;flex-direction:column;padding:6px 0;gap:4px;text-align:center;font-size:11px;overflow-wrap:anywhere}
  aside button i{position:absolute;top:7px;right:7px}
  aside img,aside .letter{width:23px;height:23px}
  .model-list button{min-height:45px}.row-effort{min-width:0}.model-row{gap:1px}.row-name{font-size:13px}.row-name small{display:none}.choices{padding:12px 8px}.model-trigger{padding:6px;gap:4px}
  .model-summary strong{font-size:12px}
  .row-name small.avail-pill{display:inline-block;padding:1px 5px;font-size:10px}
  .row-name{gap:4px}
  .pool-chip{flex-wrap:wrap;column-gap:7px;row-gap:2px;line-height:1.3}
  .pool-chip em{font-size:10.5px}
  .avail-bar{padding:6px;font-size:11px;gap:4px}
  .pool-chip strong{font-size:11px}
}
.effort-meter{display:flex;align-items:flex-end;gap:2px;flex:none}
.effort-meter i{width:3px;border-radius:4px;background:color-mix(in srgb,currentColor 15%,transparent)}
.effort-meter i.lit{background:var(--cyan,#325bea)}
.model-controls .effort-trigger{gap:7px}
.effort-trigger .effort-caption,.effort-trigger>svg,.model-controls .provider-caption{display:none}
.model-controls .model-trigger img{object-fit:contain;flex:none}
</style>
