// The environment document remains portable. Its attested dependency DAG is
// append-only and committed in the same SQLite transaction as each version.
import { randomUUID, randomBytes, createHmac } from "node:crypto";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { parseDocument } from "../src/environment/document.ts";
import { catalogFor, digest, pinStatus, sameDomain } from "./project-pins.mjs";
import { previewScene } from "./project-compatibility.mjs";

function check(ok, message, status=400) {
  if (!ok) throw Object.assign(new Error(message), {status});
}
const changed = "This scene changed elsewhere. Refresh the project map and review it again.";
const stale = "A model or assembly changed. Restore the pinned files before editing this scene.";
const normalize = input => parseDocument(JSON.stringify(input));
function index(doc) {
  const counts = new Map();
  for (const p of doc.stage.objects) counts.set(p.project,(counts.get(p.project)||0)+1);
  return JSON.stringify([...counts].map(([build,count])=>({build,count})));
}
function environment(raw) {
  check(raw && typeof raw.id==="string" && raw.id.length && raw.id.length<1024 &&
    typeof raw.title==="string" && raw.title.trim() && raw.title.length<=180, "Pick an environment.");
  return {id:raw.id,title:raw.title.trim()};
}

export function projectScenes(dir,groupFor,models) {
  const path=join(dir,"project-scenes.sqlite"), secret=randomBytes(32);
  const cached=new Map();
  const sign=value=>createHmac("sha256",secret).update(JSON.stringify(value)).digest("hex");
  function run(scope,fn) {
    const group=typeof scope==="string"&&groupFor(scope);
    check(group,"Unknown project.",404);
    mkdirSync(dir,{recursive:true});
    const {DatabaseSync}=process.getBuiltinModule("node:sqlite");
    const db=new DatabaseSync(path);
    try {
      db.exec('PRAGMA busy_timeout=1200;'+
        'CREATE TABLE IF NOT EXISTS scene(workspace TEXT NOT NULL,id TEXT PRIMARY KEY,locked INTEGER DEFAULT 0,head INTEGER DEFAULT 0,base TEXT NOT NULL);'+
        'CREATE INDEX IF NOT EXISTS by_project ON scene(workspace);'+
        'CREATE TABLE IF NOT EXISTS snapshot(id TEXT NOT NULL,n INTEGER NOT NULL,name TEXT NOT NULL,updated INTEGER NOT NULL,note TEXT NOT NULL,placements TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(id,n)) WITHOUT ROWID;'+
        'CREATE TABLE IF NOT EXISTS scene_pins(id TEXT NOT NULL,n INTEGER NOT NULL,sha TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(id,n)) WITHOUT ROWID;'+
        'CREATE TABLE IF NOT EXISTS scene_epoch(workspace TEXT PRIMARY KEY,n INTEGER NOT NULL);'+
        'CREATE TABLE IF NOT EXISTS scene_lock(id TEXT PRIMARY KEY,epoch INTEGER NOT NULL);');
      return fn(db,group);
    } finally {db.close()}
  }
  function list(db,scope,extended=false){
    const result=db.prepare("SELECT s.id,s.locked,s.base,v.n,v.name,v.updated,v.note,v.placements,p.sha AS pinHash "+
      "FROM scene s JOIN snapshot v ON s.id=v.id AND s.head=v.n LEFT JOIN scene_pins p ON p.id=v.id AND p.n=v.n "+
      "WHERE s.workspace=? ORDER BY updated DESC,s.id").all(scope);
    return result.map(x=>{
      const item={...x,locked:!!x.locked,base:JSON.parse(x.base),placements:JSON.parse(x.placements)};
      if(extended)item.pins=readPins(db,scope,x);
      return item;
    });
  }
  function readPins(db,scope,{id,n,pinHash}) {
    if(!pinHash)return null; // Do not infer legacy pins from today's catalog.
    const key=JSON.stringify([scope,id,n,pinHash]);
    if(cached.has(key))return cached.get(key);
    const value=db.prepare("SELECT payload FROM scene_pins WHERE id=? AND n=? AND sha=?").get(id,n,pinHash);
    const payload=JSON.parse(value.payload);
    check(digest(payload)===pinHash,"Invalid dependency ledger.",409);
    if(cached.size>=512)cached.delete(cached.keys().next().value);
    cached.set(key,payload);
    return payload;
  }
  function getVersion(db,scope,id,n) {
    check(typeof id==="string"&&Number.isSafeInteger(n)&&n>0,"Choose a scene version.");
    const row=db.prepare("SELECT v.id,v.n,v.body,s.locked,s.base,p.sha AS pinHash,COALESCE(l.epoch,0) AS epoch "+
      "FROM snapshot v JOIN scene s ON s.id=v.id LEFT JOIN scene_pins p ON p.id=v.id AND p.n=v.n "+
      "LEFT JOIN scene_lock l ON s.id=l.id WHERE s.workspace=? AND v.id=? AND v.n=?").get(scope,id,n);
    check(row,"Scene version unavailable.",404);
    const {body,...info}=row;
    return {...info,base:JSON.parse(row.base),locked:!!row.locked,doc:parseDocument(body),pins:readPins(db,scope,row)};
  }
  function get(scope,id,n) {
    return run(scope,db=>{
      if(!id)return list(db,scope);
      if(n!=null)return getVersion(db,scope,id,Number(n)).doc;
      return db.prepare("SELECT v.n,v.name,v.updated,v.note FROM snapshot v JOIN scene s ON s.id=v.id "+
        "WHERE s.workspace=? AND v.id=? ORDER BY v.n DESC").all(scope,id);
    });
  }
  function write(scope,cmd) {
    return run(scope,(db,group)=>{
      let catalog;
      const live=()=>catalog??=catalogFor(group,models(),{force:true});
      function current({id,n},allowLocked=false) {
        check(typeof id==="string","Choose a scene.");
        const row=db.prepare("SELECT head,locked FROM scene WHERE workspace=? AND id=?").get(scope,id);
        check(row&&row.head===n,changed,409);
        check(allowLocked||!row.locked,"Unlock the scene to make changes.",409);
        return row;
      }
      function verified(scene) {
        const status=pinStatus(scene.pins,live());
        check(status.state==="current"&&scene.pins.document===digest(scene.doc),
          status.state==="unknown"?status.reasons.join(". "):stale,409);
      }
      function prepare(input,base,previous,mode) {
        const doc=normalize(input);
        const old=new Map(previous?.instances.map(o=>[o.id,o]));
        for(const o of doc.stage.objects) {
          const prior=old.get(o.id);
          if(prior&&mode==="save")
            check(prior.project===o.project&&prior.asset===o.asset,"Use Review update to change a model binding.",409);
          const ref=live().source(o.project,o.asset);
          check(mode==="bind"||!o.revision||o.revision===ref.revision||
            (prior&&prior.revision===o.revision&&prior.revisionPin===live().pin(o.project,o.asset).revision),
            "A model changed on disk. Review its replacement before saving.",409);
          o.revision=ref.revision;
        }
        // Reparse once after assigning transport revisions for a stable wire shape.
        const normalized=normalize(doc);
        const pins=live().snapshot(normalized,base,previous?.template);
        check(!previous?.scope||!pins.scope||sameDomain(previous.scope,pins.scope),"The scene scope changed.",409);
        pins.scope??=previous?.scope||null;
        const status=pinStatus(pins,live());
        check(status.state==="current",status.reasons.join(". "),409);
        const body=JSON.stringify(normalized),payload=JSON.stringify(pins);
        check(Buffer.byteLength(body)<=8388608&&Buffer.byteLength(payload)<=16777216,"Scene too large.");
        return {doc:normalized,pins,body,payload};
      }
      function append(id,head,prepared,note) {
        const {doc,pins,body,payload}=prepared;
        db.prepare("INSERT INTO snapshot VALUES(?,?,?,?,?,?,?)").run(id,head+1,doc.title,Date.now(),note,index(doc),body);
        db.prepare("INSERT INTO scene_pins VALUES(?,?,?,?)").run(id,head+1,digest(pins),payload);
        db.prepare("UPDATE scene SET head=? WHERE id=?").run(head+1,id);
      }
      function plan() {
        check(Array.isArray(cmd.selection)&&cmd.selection.length>0&&cmd.selection.length<=500,"Select 1–500 scenes.");
        const seen=new Set(),selected=[];
        for(const item of cmd.selection) {
          current(item);
          check(!seen.has(item.id),changed,409);
          seen.add(item.id);
          selected.push(getVersion(db,scope,item.id,item.n));
        }
        const target=live().pin(cmd.to),to=live().source(cmd.to);
        const family=live().rows.get(cmd.to).a;
        const reports=selected.map(s=>previewScene(group,live(),s,s.doc,cmd.to));
        const key=sign(["update",scope,to,target.revision,family.build.id,group.sceneLimits,
          selected.map(s=>[s.id,s.n,s.epoch,s.pinHash]),reports]);
        const blocked=reports.some(s=>s.blocked);
        return {selected,family,to,preview:{scenes:reports,revision:to.revision,target:target.revision,blocked,key:blocked?null:key}};
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        let id=cmd.id,result;
        if(cmd.action==="create") {
          id=randomUUID();
          const base=environment(cmd.base);
          db.prepare("INSERT INTO scene(workspace,id,base) VALUES(?,?,?)").run(scope,id,JSON.stringify(base));
          append(id,0,prepare(cmd.doc,base,null,"create"),"Created scene");
        }else if(cmd.action==="lock") {
          const row=current(cmd,true);
          check(typeof cmd.locked==="boolean"&&cmd.locked!==!!row.locked,changed,409);
          db.prepare("UPDATE scene SET locked=? WHERE id=?").run(+cmd.locked,id);
          db.prepare("INSERT INTO scene_lock VALUES(?,1) ON CONFLICT(id) DO UPDATE SET epoch=epoch+1").run(id);
        }else if(cmd.action==="save"||cmd.action==="restore"||cmd.action==="inspect") {
          current(cmd,cmd.action==="inspect");
          const restore=cmd.action==="restore";
          const scene=getVersion(db,scope,id,restore?cmd.from:cmd.n);
          verified(scene);
          if(cmd.action==="inspect"){
            // A touch or exact byte restoration can change transport hints.
            // Synchronize only the editor copy after verifying every hash.
            for(const o of scene.doc.stage.objects)Object.assign(o,live().source(o.project,o.asset));
            result={doc:scene.doc,pins:structuredClone(scene.pins),locked:scene.locked};
          }
          else append(id,cmd.n,prepare(restore?scene.doc:cmd.doc,scene.base,scene.pins,cmd.action),
            restore?"Restored V"+cmd.from:"Edited scene");
        }else if(cmd.action==="preview-bind"||cmd.action==="bind") {
          current(cmd);
          const old=getVersion(db,scope,id,cmd.n);
          check(!old.pins,"This scene already has content pins.",409);
          const prepared=prepare(old.doc,old.base,null,"bind");
          const key=sign(["bind",scope,id,old.n,old.epoch,prepared.pins]);
          if(cmd.action==="preview-bind")result={key,pins:prepared.pins};
          else{
            check(cmd.key===key,changed,409);
            append(id,old.n,prepared,"Reviewed and pinned current files");
          }
        }else if(cmd.action==="preview"||cmd.action==="update") {
          const {selected,family,to,preview}=plan();
          if(cmd.action==="preview")result=preview;
          else{
            check(to.revision===cmd.revision,"The selected model changed. Review the new version.",409);
            check(!preview.blocked,preview.scenes.flatMap(r=>r.reasons).slice(0,6).join(". "),409);
            check(cmd.key&&cmd.key===preview.key,"The compatibility preview changed. Review the update again.",409);
            const versions=new Set(family.versions.map(v=>v.id));
            for(const scene of selected){
              verified(scene);
              let count=0;
              for(const o of scene.doc.stage.objects)if(versions.has(o.project)&&o.project!==cmd.to){
                Object.assign(o,to);
                count++;
              }
              check(count>0,changed,409);
              append(scene.id,scene.n,prepare(scene.doc,scene.base,scene.pins,"update"),
                "Updated "+count+" × "+(family.build.iteration?.title||family.build.displayName||family.build.name));
            }
          }
        }else check(false,"Unknown scene action.");
        if(!result){
          db.prepare("INSERT INTO scene_epoch VALUES(?,1) ON CONFLICT(workspace) DO UPDATE SET n=n+1").run(scope);
          result={id,scenes:list(db,scope)};
        }
        db.exec("COMMIT");
        return result;
      }catch(e){
        db.exec("ROLLBACK");
        throw e;
      }
    });
  }
  const epoch=scope=>run(scope,db=>db.prepare("SELECT n FROM scene_epoch WHERE workspace=?").get(scope)?.n||0);
  return {get,write,epoch,index:scope=>run(scope,db=>list(db,scope,true))};
}
