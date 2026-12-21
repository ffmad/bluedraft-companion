import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// The local session owns the files. Clients get only direct, approved image
// children of refs/. Accept user filenames including spaces and non-ASCII text.
export function readRefImage(dir,rel){
  const invalid=()=>Error("Invalid reference image.");
  if(typeof rel!=="string"||!/^refs\/[^./\\\x00-\x1f\x7f][^/\\\x00-\x1f\x7f]*$/u.test(rel))throw invalid();
  const mimeType={".png":"image/png",".jpeg":"image/jpeg",".jpg":"image/jpeg",".webp":"image/webp"}[path.extname(rel).toLowerCase()];
  const file=path.join(dir,rel);
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!mimeType||!st?.isFile()||st.nlink!==1||fs.realpathSync(file)!==path.join(fs.realpathSync(dir),rel))throw invalid();
  return {mimeType,data:fs.readFileSync(file)};
}

export function codexEnv(){
  const env={HOME:os.homedir(),TMPDIR:os.tmpdir(),LANG:"en_US.UTF-8",NO_COLOR:"1",
    PATH:["/usr/bin","/bin","/usr/sbin","/sbin",path.dirname(process.execPath),"/opt/homebrew/bin","/usr/local/bin"].join(":")};
  if(process.env.CODEX_HOME&&path.isAbsolute(process.env.CODEX_HOME))env.CODEX_HOME=process.env.CODEX_HOME;
  return env;
}
