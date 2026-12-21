/** Make a playback copy of a Film assembly. Retain every accessor, image and BIN
 * offset. Unused samples stay in the binary so this is not an asset redaction tool. */
export function playbackTake(bytes: ArrayBuffer, selected: number, expectedClip: string): ArrayBuffer {
  const view = new DataView(bytes)
  if (bytes.byteLength < 28 || view.getUint32(0,true) !== 0x46546c67 ||
      view.getUint32(4,true) !== 2 || view.getUint32(8,true) !== bytes.byteLength ||
      view.getUint32(16,true) !== 0x4e4f534a) throw Error('Expected a GLB 2 scene')
  const length = view.getUint32(12,true), bin = 20 + length
  if (length % 4 || bin + 8 > bytes.byteLength ||
      view.getUint32(bin+4,true) !== 0x004e4942 ||
      bin + 8 + view.getUint32(bin,true) !== bytes.byteLength) throw Error('Incomplete scene')
  const doc = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(bytes,20,length)))
  const clips = doc.animations
  if (!Array.isArray(clips) || clips[0]?.name !== 'Performance' ||
      !Number.isInteger(selected) || !expectedClip || clips[selected]?.name !== expectedClip ||
      clips.filter(c=>c.name===expectedClip).length !== 1 ||
      !clips[selected]?.channels?.length || doc.extensionsUsed?.includes('KHR_animation_pointer'))
    throw Error('This scene cannot be separated into takes')
  doc.animations = [clips[selected]]
  const stage=doc.extras?.bluedraftFilm
  const track=stage?.readings?.[expectedClip]
  if(track){
    stage.camera=track.camera
    stage.soundtrack=track.soundtrack
    stage.cues=track.cues
    delete stage.readings
  }
  const json = new TextEncoder().encode(JSON.stringify(doc))
  const padded = Math.ceil(json.length/4)*4
  const output = new ArrayBuffer(20+padded+bytes.byteLength-bin)
  const header = new DataView(output)
  const result = new Uint8Array(output)
  result.set(new Uint8Array(bytes,0,20))
  header.setUint32(8,output.byteLength,true)
  header.setUint32(12,padded,true)
  result.set(json,20)
  result.fill(32,20+json.length,20+padded)
  result.set(new Uint8Array(bytes,bin),20+padded)
  return output
}
