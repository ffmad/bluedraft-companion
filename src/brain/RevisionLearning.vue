<script setup lang="ts">
import {ref,watch,onBeforeUnmount} from "vue";
import {tr} from "../i18n";
const props=defineProps<{projectId:string}>();
const emit=defineEmits<{learned:[]}>();
type Review={image:string;token:string;model:string;reference:string;parts:{id:number;role:string;color:string}[]};
const review=ref<Review>(),busy=ref(false),note=ref(""),agreed=ref(false);
let epoch=0;
function reset(){++epoch;review.value=undefined;agreed.value=false;busy.value=false;note.value=""}
watch(()=>props.projectId,reset);
onBeforeUnmount(reset);
async function request(save=false){
  if(busy.value||save&&(!review.value||!agreed.value))return;
  const key=++epoch;
  busy.value=true;note.value="";
  try{
    const res=await fetch("/api/brain/part-memory/"+(save?"learn":"review"),{method:"POST",cache:"no-store",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({projectId:props.projectId,
        ...(save?{consent:true,token:review.value!.token}:{})})});
    const value=await res.json();
    if(key!==epoch)return;
    if(!res.ok)throw Error(value.error);
    if(save){
      review.value=undefined;note.value=tr("Saved to this project. Use Forget below to remove it.");emit("learned");
    }else review.value=value;
  }catch(e){
    if(key===epoch){review.value=undefined;note.value=e instanceof Error?e.message:tr("Unable to open the reviewed photo.")}
  }finally{if(key===epoch){busy.value=false;agreed.value=false}}
}
</script>
<template>
  <details class="teach" @toggle="!($event.target as HTMLDetailsElement).open&&reset()">
    <summary>{{tr("Teach from this version")}}</summary>
    <p>{{tr("For approved Studio models, check the original photo labels before letting this project reuse them. Only local visual features and labels are learned.")}}</p>
    <template v-if="review">
      <img :src="review.image" :alt="review.reference" />
      <small>{{review.reference}} · {{tr("Model")}} {{review.model.slice(0,12)}}</small>
      <div class="legend"><span v-for="part in review.parts" :key="part.id"><i :style="{background:'rgb('+part.color+')'}"/>{{part.role}} {{part.id}}</span></div>
      <label><input v-model="agreed" type="checkbox" :disabled="busy" /> {{tr("The highlighted shapes and labels match this approved version.")}}</label>
      <button :disabled="busy||!agreed" @click="request(true)">{{tr("Remember in this project")}}</button>
      <button :disabled="busy" @click="reset">{{tr("Cancel")}}</button>
    </template>
    <button v-else :disabled="busy" @click="request()">{{tr(busy?"Preparing…":"Review photo labels")}}</button>
    <p v-if="note" role="status">{{note}}</p>
  </details>
</template>
<style scoped>
.teach{font-size:13px;line-height:1.5;margin:12px 0;padding:10px 14px;border:1px solid color-mix(in srgb,currentColor 15%,transparent);border-radius:14px}
summary{cursor:pointer;font-weight:600}img{width:100%;max-height:42vh;object-fit:contain;border-radius:8px}
.legend{display:flex;flex-wrap:wrap;gap:6px 12px;padding:8px 0}i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:5px}
button{font:inherit;cursor:pointer;color:inherit;background:color-mix(in srgb,currentColor 9%,transparent);padding:7px 12px;border-radius:10px;margin:8px 5px 0 0}button:disabled{opacity:.55}label{display:block}
</style>
