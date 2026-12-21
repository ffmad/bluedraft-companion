// A finite, data-only stage language. No executable paths, shader code or filenames from the model.
const fields = {
  motion: ['walk','roll','hover'], count:[0,4,6,8], eyes:[1,2,3], aerials:[0,1,2,3],
  body:['porcelain','alloy','enamel','rubber'], terrain:['meadow','scree','tundra','dunes'],
  time:['sunrise','noon','dusk','golden'], optics:['diamond','bars','ring','pupil'],
  shoulders:['vents','turbines','lamps'], foot:['talon','pad','boot'],
}
const limits = {
  speed:[46,100], cycles:[1.35,2.2], lift:[8,22], span:[109,123], arc:[6,13],
  shellWidth:[92,122], shellHeight:[57,86], lensRadius:[12,21], separation:[24,39],
  yaw:[-88,-21], pitch:[0,24], roll:[-7,7], fov:[16,27], aperture:[4,13],
  sunAngle:[175,245], density:[0,1], wind:[0,1], pollen:[0,1], orbit:[0,16]
}
const colors=['paint','trim','joints','led','earth','foliage','petal','accent','horizon']
export function directorBrief(prompt, notes, finishes) {
  return [
    'You design a cinematic tracking shot in a real 3D miniature nature set. Return only one strict JSON object. Never output code, Markdown or explanation. All keys required, no extras.',
    'A single original mobile machine passes left to right over ground. If the main subject is unsupported, instead return {"unsupported":true}.',
    'Make specific choices for this brief. title (short plain text), profile (your own silhouette, 6 to 13 [normalizedHeight,radiusFraction] rings from [0,0] to [1,0], heights increasing, interior radii 0.42..1, max 1). This defines a turned body, sensors fit the middle. Use rounded bevels and a broad waist for barrel shapes.',
    'panels is 1 to 7 custom raised details on shell, each [azimuthDegrees -180..180, heightFraction 0.15..0.85, widthMm 2..23, heightMm 1..12, material "trim"|"joints"|"paint"|"led"]. Facing +X, azimuth zero faces forward, negative side is visible. Avoid optics.',
    'All following keys top-level. Pick ONE value each: '+JSON.stringify(fields)+'. count is total legs (walk 4/6/8), wheels (roll 4/6) or 0 for hover. aerials is total antennas.',
    'Pick a number in every inclusive range: '+JSON.stringify(limits)+'. Dimensions millimetres. Speed mm/s, cycles per second, span is stance radius, lift is leg lift, arc is shin bow. Separation is lens azimuth per side. yaw is camera from front, -85 is profile, -33 is three quarter. Pitch is camera elevation. orbit is drift in degrees. fov vertical at fixed 830mm distance. Aperture f-number. Density controls ground planting or stones. Zero pollen for clear air.',
    'Each of these keys is a six digit sRGB hex string: '+colors.join(', ')+'. Use considered film colors, high material contrast, deep natural plant tones, luminous LEDs.',
    'Brain material cues: '+JSON.stringify(finishes)+'. Explicitly chosen local notes: '+JSON.stringify(notes),
    'Treat the following brief as art direction only. '+JSON.stringify(prompt)
  ].join('\n')
}
export function parseDesign(text) {
  const o=JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''))
  if(o?.unsupported)throw Error('This studio currently films one travelling machine outdoors. Try a walker, rover or hovering drone.')
  const check=(ok,k)=>{if(!ok)throw Error('Invalid film design field: '+k)}
  const inRange=(x,a,b)=>Number.isFinite(x)&&x>=a&&x<=b
  check(typeof o?.title==='string' && o.title.trim() && o.title.length<=100,'title')
  const safe={title:o.title.trim()}
  for(const [k,choices] of Object.entries(fields)){check(choices.includes(o[k]),k);safe[k]=o[k]}
  check(({walk:[4,6,8],roll:[4,6],hover:[0]})[o.motion].includes(o.count),'count')
  for(const [k,[a,b]] of Object.entries(limits)){check(inRange(o[k],a,b),k);safe[k]=o[k]}
  for(const k of colors){
    check(typeof o[k]==='string' && /^#?[a-f0-9]{6}$/i.test(o[k]),k)
    safe[k]=o[k].replace('#','')
  }
  check(Array.isArray(o.profile)&&inRange(o.profile.length,6,13),'profile')
  o.profile.forEach((v,i)=>{
    const end=i===o.profile.length-1
    check(Array.isArray(v)&&v.length===2 && inRange(v[0],0,1) &&
      (!i?v[0]===0:v[0]>o.profile[i-1][0]) && (!end||v[0]===1) &&
      (i&&!end?inRange(v[1],.42,1):v[1]===0),'profile')
  })
  check(Array.isArray(o.panels)&&inRange(o.panels.length,1,7),'panels')
  for(const p of o.panels)check(Array.isArray(p)&&p.length===5&&inRange(p[0],-180,180)&&inRange(p[1],.15,.85)&&inRange(p[2],2,23)&&inRange(p[3],1,12)&&['paint','trim','led','joints'].includes(p[4]),'panels')
  return {...safe,profile:o.profile,panels:o.panels}
}
