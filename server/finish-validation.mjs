import {boundRecipeSource} from "./bound-recipe.mjs";
import fs from "node:fs";
import {createHash} from "node:crypto";
import {localFile} from "./agent-source.mjs";
import path from "node:path";
import {runTool} from "./build-input.mjs";

// A cached native pass may have run on another computer, or with no glTF
// validator at all. Check the exact final bytes once on the host before copy.
export async function validateFinalModel(file,signal,expectedHash,options={}){
  const {validator=process.env.GLTF_VALIDATOR_BIN,run=runTool}=options;
  const host=!!validator&&path.isAbsolute(validator);
  let raw;
  try{
    raw=await run(host?validator:"gltf_validator",["-o","-m",file],path.dirname(file),signal,"",30000);
  }catch(e){
    signal.throwIfAborted();
    if(!host&&/Could not start gltf_validator \(ENOENT\)/.test(e.message)){
      return {status:"unavailable",model:expectedHash};
    }
    throw Error("The glTF validator could not confirm this export. "+String(e.message).slice(-400));
  }
  let result;
  try{result=JSON.parse(raw)}catch{ /* A tool existing on PATH is not proof. */ }
  const {numErrors,numWarnings}=result?.issues??{};
  if(numErrors!==0||!Number.isSafeInteger(numWarnings)||numWarnings<0)
    throw Error("The glTF validation report is missing or contains errors. Check the final model.");
  return {status:"checked",model:expectedHash,errors:0,warnings:numWarnings};
}

// All workflows build in private directories. Dates can change during
// transfers. Bind the actual sources and painted assets to this output.
export function finishedInputs(work,model,art=[]) {
  const inputs=Object.create(null);
  for(const f of fs.readdirSync(work,{recursive:true,withFileTypes:true})){
    if(!f.isFile())continue;
    const rel=path.relative(work,path.join(f.parentPath,f.name)).split(path.sep).join("/");
    if(rel.startsWith(".")||rel.endsWith("solved_params.sculta"))continue;
    const sibling=boundRecipeSource(rel);
    if(sibling && fs.lstatSync(path.join(work,sibling),{throwIfNoEntry:false})?.isFile())continue;
    if(!/\.(bp\.toml|sculta)$/.test(rel)&&rel!=="bake_config.json"&&!art.includes(rel)&&
       !/^(?:studio\.(?:art|model|surfaces)\.json|(?:textures|assets|materials|decals)\/.*\.(?:png|webp|jpe?g))$/i.test(rel))continue;
    inputs[rel]=createHash("sha256").update(fs.readFileSync(localFile(work,rel))).digest("hex");
  }
  return {model,inputs};
}
