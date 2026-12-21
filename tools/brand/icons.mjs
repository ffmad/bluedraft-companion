// Run node tools/brand/icons.mjs after replacing switch.png with a new BlueDraft export.
import sharp from 'sharp'
import {mkdir, writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join,resolve} from 'node:path'
const master=fileURLToPath(new URL('./switch.png',import.meta.url))
const render=size=>sharp(master).resize(size,size,{fit:'contain',background:'white'}).flatten({background:'white'}).png().toBuffer()
async function square(size,content) {
  return sharp({create:{width:size,height:size,channels:3,background:'white'}})
    .composite([{input:await render(content),gravity:'centre'}]).png().toBuffer()
}
export async function webIcons(dir) {
  await mkdir(dir,{recursive:true})
  for(const n of [192,512,180,32]){
    const name=n===180?'apple-touch-icon':n===32?'switch-32':'icon-'+n
    await writeFile(join(dir,name+'.png'),await render(n))
  }
  // Keep both ears and the extended leg inside the circular safe area.
  await writeFile(join(dir,'icon-maskable.png'),await square(512,320))
  const png=(await render(160)).toString('base64')
  await writeFile(join(dir,'bluedraft-mark.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><clipPath id="t"><rect width="160" height="160" rx="34"/></clipPath><image width="160" height="160" clip-path="url(#t)" href="data:image/png;base64,'+png+'"/></svg>\n')
}
export async function macIcons(dir) {
  await mkdir(dir,{recursive:true})
  const mask=Buffer.from('<svg width="824" height="824" xmlns="http://www.w3.org/2000/svg"><path fill="white" d="M412 0H278C76 0 0 76 0 278V546C0 748 76 824 278 824H546C748 824 824 748 824 546V278C824 76 748 0 546 0Z"/></svg>')
  const tile=await sharp(await square(824,754)).composite([{input:mask,blend:'dest-in'}]).png().toBuffer()
  const canvas=await sharp({create:{width:1024,height:1024,channels:4,background:'#00000000'}})
    .composite([{input:tile,top:100,left:100}]).png().toBuffer()
  for(const n of [16,32,128,256,512])for(const ratio of [1,2]){
    const edge=n*ratio
    await sharp(canvas).resize(edge).png().toFile(join(dir,'icon_'+n+'x'+n+(ratio===2?'@2x':'')+'.png'))
  }
}
if (process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) await webIcons(fileURLToPath(new URL('../../public/icons/',import.meta.url)))

