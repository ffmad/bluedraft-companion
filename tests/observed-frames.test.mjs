import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import sharp from 'sharp'
const native=process.env.BLUEDRAFT_BIN
const run=req=>JSON.parse(execFileSync(native,['motion'],{input:JSON.stringify(req)}))
const bg=[[24,25],[218,24],[24,157],[213,157]]
async function observed(mode){
  const frames=[],hinge=mode==='lever',w=252,h=186
  const marker_px=hinge?[170,91]:[83,91]
  for(let i=0;i<30;i++){
    const frame=Buffer.alloc(w*h,49)
    const stamp=(x,y,id)=>{
      for(let u=-5;u<=5;u++)for(let v=-5;v<=5;v++){
        frame[(y+v)*w+x+u]=((u+8)*(v+12)*151+id*195+(u-4)*41)&255
      }
    }
    const pan=Math.round(6*Math.sin(i*.27)),vertical=hinge?Math.round(7*Math.cos(i*.36))-7:0
    bg.forEach(([x,y],j)=>stamp(x+pan+(j===1&&mode==='parallax'?Math.floor(i/2):0),y+vertical,j))
    if(mode!=='occluded'||i!==18){
      if(hinge)stamp(120+Math.round(50*Math.cos(.04*i))+pan,91-Math.round(50*Math.sin(.04*i))+vertical,7)
      else stamp(83+pan+(mode==='pan'?0:2*i)+(mode==='adjust'&&i>=20?i-19:0),91,7)
    }
    const raw=sharp(frame,{raw:{width:w,height:h,channels:1}})
    frames.push(await (hinge?raw.jpeg({quality:91}):raw.png()).toBuffer())
  }
  return {op:'observe_frames',background_px:bg,marker_px,joint:'n7',...(hinge?
    {calibration:{kind:'hinge',pivot_px:[120,91],clockwise_positive:false},
      mjpeg_base64:Buffer.concat(frames).toString('base64'),fps:30}:
    {calibration:{kind:'slide',axis_px:[1,0],pixels_per_m:1000},
      frames:frames.map((s,i)=>({time_s:i/30,png_base64:s.toString('base64')}))})}
}
test('calibrated slide with a reversing camera and independent holdout',{skip:!native},async()=>{
  const input=await observed('slide')
  const pass=run(input)
  assert.equal(pass.status,'ok',pass.reason)
  assert.ok(pass.heldout_rms_px<=1&&Math.abs(pass.fitted_axes[0].rate_per_s-.06)<.001)
  assert.equal(run({...input,calibration:{...input.calibration,axis_px:[0,1]}}).reason,'off_axis_motion')
  for(const mode of ['pan','parallax','adjust','occluded']){
    const r=run(await observed(mode))
    assert.equal(r.status,'abstained',mode)
    assert.equal(r.fitted_axes.length,0)
  }
})
test('opposite-view lever in a raw JPEG stream under two-axis camera movement',{skip:!native},async()=>{
  const result=run(await observed('lever'))
  assert.equal(result.status,'ok',result.reason)
  const h=result.fitted_axes[0]
  console.log('lever rate (rad/s), held-out RMS (deg)',h.rate_per_s,h.heldout_rms*180/Math.PI)
  assert.ok(h.heldout_start===20&&h.heldout_rms*180/Math.PI<=1.5)
  assert.ok(Math.abs(h.rate_per_s-1.2)<.03)
  assert.ok(h.predicted_delta.slice(20).every((x,i)=>Math.abs(x-(20+i)*.04)<.026))
})
