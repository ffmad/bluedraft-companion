<script setup lang="ts">
import {ref, watch, onBeforeUnmount} from "vue";
import {photoInk} from "../utils/photoInk";

const props=defineProps<{source:string;opacity:number;peek:boolean}>();
const error=ref(false), ready=ref(false), plane=ref<HTMLCanvasElement>();
let rev=0;
watch(()=>props.source,async source=>{
  const current=++rev;
  error.value=false;ready.value=false;
  try{
    if(!source.startsWith("blob:"))throw Error();
    const image=new Image();
    image.src=source;
    await image.decode();
    if(rev!==current)return;
    const out=photoInk(image,true);
    const dest=plane.value;
    if(!out||!dest)throw Error();
    dest.width=out.width;
    dest.height=out.height;
    const g=dest.getContext("2d");
    if(!g)throw Error();
    g.drawImage(out,0,0);
    ready.value=true;
  }catch{
    if(rev===current)error.value=true;
  }
},{immediate:true});
onBeforeUnmount(()=>{rev++});
</script>
<template>
  <div class="photo-edges" :data-ready="ready">
    <img v-if="peek" :src="source" alt="Original reference"/>
    <canvas ref="plane" v-show="!peek&&ready" :style="{opacity:opacity/100}" aria-label="Edges in the photo"/>
    <span v-if="error" role="alert">Can’t read this photo. Try another view.</span>
  </div>
</template>
<style scoped>
.photo-edges{pointer-events:none;overflow:hidden}
canvas,img{display:block;height:100%;width:100%;object-fit:contain}
canvas{filter:drop-shadow(0 0 1px #731d0ab3)}
span{display:block;color:white;background:#5d2a2b;padding:10px}
</style>
