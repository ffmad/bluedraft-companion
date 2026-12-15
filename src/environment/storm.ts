// Manual preview and timed playback use exactly the same profile. No
// flash on a normal load, with reduced motion, or outside the event.
export function strokeLight(strength: number, intervals: boolean, t: number, still: boolean) {
  if (!intervals) return strength;
  if (still || strength <= 0) return 0;
  const k = (t % 18) - 8;
  if (Math.abs(k) > 0.86) return 0;
  const q = k < 0 ? k / 0.36 : k / 0.82;
  return strength * Math.pow(Math.max(0, 1 - q * q), 3);
}

export const stormSource = /* wgsl */ `
fn gust(t:f32) -> f32 {
  return .14*sNoise(vec2f(4.8*t+81.,4.3))+.086*sNoise(vec2f(12.6*t-32.,3.26))
        +.041*sNoise(vec2f(38.5*t+13.3,7.5))+.021*sNoise(vec2f(98.*t,.84))
        +.008*sNoise(vec2f(299.*t-3.82,6.73))-.149;
}
fn filament(coord:f32, w:f32) -> f32 {
  let d=abs(coord)/w;
  return 9.*exp(-d*1.07)+.42*exp(-d*.134)+.047*exp(-d*.032);
}
fn flashSky(ray:vec3f,eye:vec3f,stormDir:vec2f,skyScale:f32,baseLevel:f32,
    clouds3D:texture_3d<f32>,cloudSampler:sampler,wind:f32,time:f32) -> vec3f {
  // Intersect a vertical plane beyond the horizon, independent of framing.
  let d=dot(ray.xz,stormDir);
  if (d<=.001 || ray.y<=0.) { return vec3f(0.); }
  let travel=(1.81-dot(eye.xz/skyScale,stormDir))/d;
  if (travel<=0.) { return vec3f(0.); }
  let p=(eye-vec3f(0.,baseLevel,0.))/skyScale+ray*travel;
  let x=dot(p.xz,vec2f(-stormDir.y,stormDir.x));
  let y=p.y;
  let diffuse=exp(-3.9*length(vec2f(x,y-.92)))*2.8;
  if (abs(x)>.74 || y>1.93) { return vec3f(.49,.73,.88)*diffuse; }
  let trunk=x+.17*(y-.44)+gust(y);
  let w=clamp(.00073+.00066*y,.00072,.0021);
  let core=filament(trunk,w);
  var branch=0.;
  for (var j=0; j<4; j++) {
    let root=.429+f32(j)*.203;
    let f=(root-y)*2.96;
    if (f<0. || f>1.) { continue; }
    let side=f32(j%2)*2.-1.;
    let off=x+.17*(root-.44)+gust(root)+side*(.24*f+.47*(gust(root-f*1.38)-gust(root)));
    branch+=filament(off,w*.67)*(1.-f)*.27;
  }
  let plume=exp(-14.*abs(trunk));
  let cloud=textureSampleLevel(clouds3D,cloudSampler,p*vec3f(.47,.82,.42)-wind*time*vec3f(.006,0.,.002),0.).r;
  let visible=smoothstep(-.1,.29,y)*(1.-smoothstep(.81,1.29,y+.18*(cloud-.5)));
  return vec3f(.43,.81,1.)*((core+branch+.41*plume)*visible+diffuse*(.42+1.32*cloud));
}
`;
