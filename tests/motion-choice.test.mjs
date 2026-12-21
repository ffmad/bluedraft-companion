import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DesignBrain} from '@bluedraft/brain'
import {resolvePartMemoryScope} from '../server/brain-studio-plan.mjs'
import {preferredMotion,motionChoice} from '../server/film/motion-choice.mjs'
import {digest} from '../server/film/compile.mjs'

test('a reviewed performance choice is consented, scoped, reversible and bound to the export',async t=>{
  const root=await mkdtemp(join(tmpdir(),'film-learning-'))
  const brain=new DesignBrain(join(root,'brain'),{modelDir:'off'})
  t.after(async()=>{brain.close();await rm(root,{recursive:true,force:true})})
  const id='film-from',dir=join(root,id),domain={workspace:'gallery',edition:'remake',branch:'main'}
  const content=Buffer.from('export digest fixture'),hash=digest(content),actor='rover',take='take_alert'
  const target={id:'film-independent',domain}
  await mkdir(dir)
  await writeFile(join(dir,'scene.glb'),content)
  await writeFile(join(dir,'.prompt-result.json'),JSON.stringify({id,status:'ready',performanceHash:hash,
    actions:[{actor,options:[{id:'take_measured'},{id:take}]}],domain}))
  const call=x=>motionChoice({root,brain},{id,hash,action:'saveMotion',actor,take,consent:true,...x})
  assert.equal(preferredMotion(brain,target,true),null)
  for(const bad of [{consent:false},{hash:'wrong'},{actor:'other'},{take:'other'}])await assert.rejects(call(bad))
  const {choices}=await call({})
  assert.equal(choices.length,1)
  assert.equal(choices[0].take,take)
  assert.equal(preferredMotion(brain,target,true),take)
  assert.equal(preferredMotion(brain,target,false),null)
  for(const alt of [{workspace:'outside'},{edition:'original'},{branch:'draft'}])
    assert.equal(preferredMotion(brain,{...target,domain:{...domain,...alt}},true),null)
  const scope=resolvePartMemoryScope({scope:domain.workspace,branch:domain.branch,edition:domain.edition})
  brain.partMemory.setEnabled(scope,false)
  assert.equal(preferredMotion(brain,target,true),null)
  assert.deepEqual(await call({action:'forgetMotion',choice:choices[0].id}),{choices:[]})
  brain.partMemory.setEnabled(scope,true)
  assert.equal(preferredMotion(brain,target,true),null)
  await writeFile(join(dir,'scene.glb'),'changed')
  await assert.rejects(call({}),/changed/i)
})
