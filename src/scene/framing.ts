import { orbitOf, fromOrbit } from "../../packages/viewer/cameraPath.ts";
export { corners, framePoints, shotDirection } from "../../packages/viewer/framing.ts";
import { type Aspect, type Reel, screenRatio } from "./timeline.ts";
export function changedFormat(reel: Reel, aspect: Aspect): Reel {
  if (aspect === reel.aspect) return reel;
  // The current authored lens and distance are relative to the short edge.
  // Compensate the camera distance symmetrically when crossing vertical.
  if (reel.eyeLevel) {
    const from = Math.min(1, screenRatio(reel.aspect)),
      to = Math.min(1, screenRatio(aspect));
    return {
      ...reel,
      aspect,
      shots: reel.shots.map((s) => ({
        ...s,
        camera: {
          ...s.camera,
          fov: Math.min(129, (Math.atan((Math.tan((s.camera.fov * Math.PI) / 360) * from) / to) * 360) / Math.PI),
        },
      })),
    };
  }
  const factor = Math.min(1, screenRatio(reel.aspect)) / Math.min(1, screenRatio(aspect));
  return {
    ...reel,
    aspect,
    shots: reel.shots.map((s) => {
      const o = orbitOf(s.camera);
      o.radius *= factor;
      return { ...s, camera: fromOrbit(s.camera.target, o, s.camera.fov) };
    }),
  };
}
