import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { useStore, spaceAt, SpaceKey, SPACES } from "../store";
import { introFlight } from "../lib/introFlight";

// Camera scrubs a spline through the eight spaces, one control point per space.
// Composition is deliberately off-center at the threshold (the Sun sits on a
// third, black breathing above); the path then flies from the Sun at the origin
// down to the Room far along -Z, so the light literally travels to the wall.
// Sun at origin; Earth at (3,-2,9) and the home at (2.5,-2.5,13) — both on the
// VIEWER side (+Z). The camera pulls back toward the viewer to reveal Earth,
// then settles into the home: "coming back to Earth, where I am", never diving
// behind the Sun.
const POS: [number, number, number][] = [
  [1.5, 0.95, 9.0], // threshold — larger Sun, pulled toward center-left to close the dead gulf under the headline
  [0, 0, 7.4], // aperture — pull back so the wheel reads as a full ring, clear of the title
  [3.0, -1.2, 34.0], // crossing — pulled back toward the viewer: Sun small+far, Earth near, beam
  [5.5, -5.9, 42.0], // sky — standing back in the field, the whole log cabin in view
  [5.8, -6.3, 27.5], // darkroom — dolly right up to the cabin's warm, lit window
  [5.2, -6.4, 25.5], // room — just inside the (dissolved) window, a proper viewing distance from the print
  [5.45, -6.35, 26.6], // gift — settle, still on the ground floor
  [11.5, -6.2, 31.5], // gallery — pull back to fit the whole product display (frames + object shelf)
];
const TGT: [number, number, number][] = [
  [0.72, 0.46, 0], // sun sits on the lower-left third, but nearer center so it and the headline read as one composition
  [0, 0, 0], // aperture — the wheel around the Sun
  [5.7, -3.8, 17], // crossing — frame Earth's sun-facing limb (where we descend), Sun off to the side
  [5.4, -6.7, 24.6], // sky — the cabin sitting in the field, mountains behind
  [6.7, -6.5, 22], // darkroom — the glowing window we zoom into
  [6.3, -6.8, 22], // room — the print on the wall where the light lands
  [6.3, -6.75, 22], // gift
  [12.0, -7.1, 21.6], // gallery — look slightly down so the object shelf sits in frame below the wall art
];

const REACT: Record<SpaceKey, number> = {
  threshold: 0.3,
  crossing: 0.1,
  aperture: 0.18, // keep the wheel centered/stable, not drifting with the cursor
  sky: 0.15, // a gentle up-look; too much parallax here reads as a wobble
  darkroom: 0.3,
  room: 0.08,
  gift: 0.08,
  gallery: 0.35,
};

// The intro's flight (Gilly, 2026-12-15, Option B of the intro-transition
// scope): instead of a CSS picture of the Sun dissolving into this scene, the
// intro hands over while the Sun is still small and THIS camera flies the rest
// of the way in. introFlight.pull (0..1) slides the camera back along the
// opening shot's own line of sight, far enough that the Sun's disc is
// INTRO_SUN_VMIN across, the size the intro draws it. Applied after the spline,
// so progress stays 0 and the date hold, detents and wheel fit never see it.
// Every other object (Earth, cabin, room, gallery, spacecraft) is gated off at
// progress 0, so nothing else is in the shot on the way in.
const SUN_R = 1.6; // Sun.tsx
const INTRO_SUN_VMIN = 10; // .pro-sun width in styles.css
const HOME = new THREE.Vector3(...POS[0]).sub(new THREE.Vector3(...TGT[0]));
const HOME_LEN = HOME.length();
const HOME_DIR = HOME.clone().normalize();

function introPull(cam: THREE.PerspectiveCamera, size: { width: number; height: number }) {
  const rPx = (INTRO_SUN_VMIN / 200) * Math.min(size.width, size.height);
  const far = (SUN_R * (size.height / 2)) / (rPx * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
  return Math.max(0, far - HOME_LEN);
}

const smooth = (f: number) => f * f * (3 - 2 * f); // cine dwell: slow at both ends

// Remap raw scroll into an eased curve parameter that HOLDS at each space and
// moves quickly between them — film cutting, not linear scrubbing.
function easedParam(progress: number) {
  const n = SPACES.length; // one control point per space
  let i = 0;
  for (let k = 0; k < n; k++) if (progress >= SPACES[k].start) i = k;
  if (i >= n - 1) return 1;
  const start = SPACES[i].start;
  const end = SPACES[i + 1].start;
  const f = THREE.MathUtils.clamp((progress - start) / (end - start), 0, 1);
  return (i + smooth(f)) / (n - 1);
}

// Wheel framing. The aperture shot centres the wavelength wheel in the whole
// frame, but the HUD (date, readout, wavelength chips, Look) sits over the
// bottom of the frame, so the lower wedges (304, 335) were hidden behind it
// (Gilly, 2026-12-01). During the wheel beat only, scale and lift the picture
// in screen space (camera zoom + view offset, both 2D, so the composition and
// the click raycast stay exact) to fit the wheel between the top chrome (and,
// on phones, the beat title above it) and the top of the HUD. Off the beat
// both are back at identity, so no other shot changes.
const WHEEL_R = 3.0; // Heliograph OUTER
const WHEEL_Z = -1.0; // Heliograph WHEEL_Z
const TOP_PAD = 60; // px: clear of Start over / Skip to the store
const GAP = 10; // px between the wheel and what bounds it

function fitWheel(
  cam: THREE.PerspectiveCamera,
  size: { width: number; height: number },
  progress: number,
  cur: { zoom: number; dy: number }
) {
  // same window as the wheel's own fade (Heliograph.tsx)
  const w = THREE.MathUtils.clamp(
    Math.min((progress - 0.205) / 0.03, (0.3 - progress) / 0.04),
    0,
    1
  );
  let zoom = 1;
  let dy = 0;
  if (w > 0 && typeof document !== "undefined") {
    const H = size.height;
    const W = size.width;
    let top = TOP_PAD;
    let bottom = H - GAP;
    const hud = document.querySelector(".hud");
    if (hud) bottom = Math.min(bottom, hud.getBoundingClientRect().top - GAP);
    // phones put the beat title above the wheel; desktop puts it to the side
    const title = document.querySelector(".overlay-line--top");
    if (title) {
      const r = title.getBoundingClientRect();
      if (r.height > 0 && r.left < W / 2 && r.right > W / 2) top = Math.max(top, r.bottom + GAP);
    }
    // never shrink the wheel to a sliver: below this it may run up behind
    // the title, which is the lesser loss than wedges hidden by the HUD
    const minR = Math.min(W, H) * 0.3;
    if ((bottom - top) / 2 < minR) top = Math.max(TOP_PAD, bottom - 2 * minR);
    const d = Math.max(0.1, cam.position.z - WHEEL_Z);
    const r0 = (WHEEL_R / (d * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2))) * (H / 2);
    const r1 = Math.max(0, (bottom - top) / 2);
    const z1 = Math.min(1, r1 / Math.max(1, r0));
    // move only as far as needed: a wheel that already fits stays centred
    const r = r0 * z1;
    const cy = THREE.MathUtils.clamp(H / 2, top + r, Math.max(top + r, bottom - r));
    zoom = 1 + (z1 - 1) * w;
    dy = (H / 2 - cy) * w;
  }
  if (Math.abs(zoom - cur.zoom) < 1e-4 && Math.abs(dy - cur.dy) < 0.05) return;
  cur.zoom = zoom;
  cur.dy = dy;
  cam.zoom = zoom;
  if (zoom === 1 && dy === 0) cam.clearViewOffset();
  else cam.setViewOffset(size.width, size.height, 0, dy, size.width, size.height);
  cam.updateProjectionMatrix();
}

export default function CameraRig() {
  const posCurve = useMemo(() => {
    const c = new THREE.CatmullRomCurve3(POS.map((p) => new THREE.Vector3(...p)));
    c.curveType = "centripetal"; // no overshoot across the big Sun->Room jump
    return c;
  }, []);
  const tgtCurve = useMemo(() => {
    const c = new THREE.CatmullRomCurve3(TGT.map((p) => new THREE.Vector3(...p)));
    c.curveType = "centripetal";
    return c;
  }, []);
  const pos = useRef(new THREE.Vector3(...POS[0]));
  const tgt = useRef(new THREE.Vector3(...TGT[0]));
  const parallax = useRef(new THREE.Vector2());
  const drift = useRef(0);
  const scratch = useRef(new THREE.Vector3());
  const fit = useRef({ zoom: 1, dy: 0 });

  useFrame((state, dt) => {
    const { progress, reducedMotion } = useStore.getState();
    const t = easedParam(progress);
    posCurve.getPoint(t, pos.current);
    tgtCurve.getPoint(t, tgt.current);

    const gate = reducedMotion ? 0 : REACT[spaceAt(progress)];
    // dt-corrected ease (was a fixed 0.05/frame lerp, tied to frame rate); τ≈0.32
    // matches the old 60fps feel while staying correct at any frame rate.
    const aParallax = 1 - Math.exp(-dt / 0.32);
    parallax.current.x += (state.pointer.x * gate - parallax.current.x) * aParallax;
    parallax.current.y += (state.pointer.y * gate - parallax.current.y) * aParallax;

    const cam = state.camera;
    scratch.current.copy(pos.current);
    scratch.current.x += parallax.current.x * 0.5;
    scratch.current.y += parallax.current.y * 0.35;

    // Autonomous drift.
    //
    // The film is only in motion while someone is scrolling; stop, and every
    // frame is frozen. A slow camera drift keeps the scene alive when the
    // visitor is reading, and — unlike spinning the Sun — it invents nothing:
    // it is the observer moving, not the data changing. Two incommensurate
    // periods so it never visibly loops, small enough to read as breathing
    // rather than as a wobble, and scaled by the beat's own parallax appetite
    // so the tightly-composed shots (the wheel, the print on the wall) stay
    // composed. Reduced motion switches it off with everything else.
    if (!reducedMotion) {
      drift.current += dt;
      const d = drift.current;
      const amp = 0.055 + gate * 0.09;
      scratch.current.x += Math.sin(d / 8.3) * amp;
      scratch.current.y += Math.sin(d / 11.7 + 1.3) * amp * 0.7;
      scratch.current.z += Math.sin(d / 14.1 + 2.6) * amp * 0.5;
    }
    if (introFlight.pull > 0) {
      const extra = introPull(state.camera as THREE.PerspectiveCamera, state.size);
      introFlight.home = HOME_LEN;
      introFlight.far = HOME_LEN + extra;
      scratch.current.addScaledVector(HOME_DIR, extra * introFlight.pull);
    }
    // reduced motion: snap (no inertial glide); otherwise damped follow.
    // dt-corrected ease (was a fixed 0.1/frame lerp: ~22 frames to converge
    // regardless of frame rate, so a fast scroll flick left the camera far
    // behind the spline target until the user scrolled back). τ≈0.15.
    const aPos = 1 - Math.exp(-dt / 0.15);
    cam.position.lerp(scratch.current, reducedMotion ? 1 : aPos);
    cam.lookAt(tgt.current);
    fitWheel(cam as THREE.PerspectiveCamera, state.size, progress, fit.current);
  });

  return null;
}
