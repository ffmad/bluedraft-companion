<script setup lang="ts">
import {computed,ref} from "vue";
import {tr} from "../i18n";
import {saveFile} from "@bluedraft/project-runtime/blueprint.ts";
const props=defineProps<{id:string}>();
const emit=defineEmits<{busy:[value:boolean]}>();
const publishing = ref(false);
const publishError = ref<string | null>(null);
const folder=ref(""), downloading=ref("");
const publishResult = ref<{
  notes?:string[];
  passed: boolean;
  out_dir: string;
  artifacts: Array<{
    role: string;
    path: string;
    sha256?: string;
    format: string;
    bytes: number;
    triangles?: number | null;
    validator_errors?: number | null;
  }>;
} | null>(null);

const partial=computed(()=>publishResult.value?.notes?.some(n=>/unavailable|not found|skipped|fallback/i.test(n)));
function relative(absolute:string){
  const prefix=publishResult.value?.out_dir+"/";
  if(!absolute?.startsWith(prefix))return;
  const parts=absolute.slice(prefix.length).split("/");
  if(parts.some(p=>!p||p.startsWith(".")||/[\\\x00-\x1f]/.test(p))||!/[.](glb|ktx2|3mf|stl|step|gltf|bin|obj|png|webp)$/i.test(absolute))return;
  return parts.map(encodeURIComponent).join("/");
}
async function download(a:{path:string;bytes:number;sha256?:string}){
  const file=relative(a.path);
  if(!file||publishing.value||downloading.value)return;
  downloading.value=a.path;publishError.value=null;
  emit("busy",true);
  try{
    const r=await fetch("/api/file/"+encodeURIComponent(props.id)+"/dist/"+folder.value+"/"+file,{cache:"no-store",redirect:"error"});
    if(!r.ok)throw Error("Create this export again to download the file.");
    const blob=await r.blob();
    const changed=Error("The file has changed. Create a fresh export.");
    if(blob.size!==a.bytes)throw changed;
    if(a.sha256 && crypto.subtle){
      const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
      const hash=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
      if(hash!==a.sha256)throw changed;
    }
    saveFile(blob,a.path.split('/').pop()!);
  }catch(e){publishError.value=e instanceof Error?e.message:String(e)}
  finally{downloading.value="";emit("busy",false)}
}
async function runPublish(target: "threejs" | "print" | "all", ktx2: boolean) {
  if (publishing.value||downloading.value) return;
  folder.value=target;
  publishing.value = true;
  emit("busy",true);
  publishResult.value = null;
  publishError.value = null;
  try {
    const res = await fetch(`/api/publish/${encodeURIComponent(props.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target, ktx2, meshopt: true }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    publishResult.value = data;
  } catch (err) {
    publishError.value = err instanceof Error ? err.message : String(err);
  } finally {
    publishing.value = false;
    emit("busy",false);
  }
}

</script>
<template>
  <b>{{tr("Game and print")}}</b>
  <p>{{tr("Check the model, then download the formats you need. Copies stay in the project folder.")}}</p>
  <div>
    <button :disabled="publishing||!!downloading" @click="runPublish('threejs',true)" title="GLB · LOD + KTX2 when available">{{tr("Game")}} · GLB</button>
    <button :disabled="publishing||!!downloading" @click="runPublish('print',false)">{{tr("3D print")}} · 3MF + STL</button>
    <button :disabled="publishing||!!downloading" @click="runPublish('all',true)">{{tr("All")}}</button>
  </div>
  <p v-if="publishing" role="status">{{tr("Checking geometry, textures and GLB…")}}</p>
  <p v-if="publishError" role="alert">{{publishError}}</p>
  <template v-if="publishResult">
    <p role="status">{{tr(!publishResult.passed?'Check failed':partial?'Some formats are unavailable':'Files ready')}}</p>
    <p v-if="partial">{{tr("Only the files listed here were created. Extra game compression requires optional tools.")}}</p>
    <div v-if="publishResult.passed">
      <template v-for="a in publishResult.artifacts" :key="a.path">
        <button v-if="relative(a.path)" class="save" :disabled="!!downloading" @click="download(a)">
          <span>{{a.path.split('/').pop()}}</span><span>{{downloading===a.path?'…':(a.bytes/1048576).toFixed(1)+' MB ↓'}}</span>
        </button>
      </template>
    </div>
    <details>
      <summary>{{tr("Technical details")}}</summary>
      <p>{{publishResult.out_dir}}</p>
      <p v-for="n in publishResult.notes">{{n}}</p>
      <p v-for="a in publishResult.artifacts" :key="a.path">{{a.role}} · {{(a.bytes/1024).toFixed(0)}} KB
        <template v-if="a.triangles!=null"> · {{a.triangles.toLocaleString()}} {{tr('triangles')}}</template>
        <template v-if="a.validator_errors!=null"> · {{a.validator_errors}} err</template>
      </p>
    </details>
  </template>
</template>
<style scoped>
div{display:flex;gap:7px;flex-wrap:wrap}
p,details{font-size:13px;color:var(--text-muted);overflow-wrap:anywhere}
button.save{display:flex;justify-content:space-between;width:100%;gap:6px;font-size:13px;align-items:center;color:var(--cyan)}
.save span:first-child{overflow-wrap:anywhere;min-width:0;text-align:left;white-space:normal}
.save span:last-child{flex:none}
summary{cursor:pointer;padding:12px 0}
p[role=alert]{color:var(--orange)}
button{font:inherit;cursor:pointer;padding:8px 12px;background:var(--bg-hover);color:inherit;border-radius:12px;border:1px solid var(--border);min-height:44px;font-weight:600}
</style>
