import { useMemo, useRef, useState } from "react";
import { useFrame, ThreeEvent } from "@react-three/fiber";
import { Html } from "@react-three/drei";
import * as THREE from "three";
import { useStore } from "../store";
import { CHANNELS, DEFAULT_CHANNEL } from "../data/wavelengths";
import { useWheelTextures } from "../hooks/useWheelTextures";

// The filter wheel: the day's Sun in every wavelength, as a clean palette. A
// ring of real pie slices (one per wavelength, Ångström-labelled) fans around a
// TRANSPARENT center — the actual 3D Sun sphere (the current selection) shines
// through the hole; click a slice to change it. The heading lives outside it.
const INNER = 1.6; // ring hole sits OUTSIDE the 3D Sun's silhouette (whole disk + a gap)
const OUTER = 3.0;
const DISC_UV = 0.31; // solar-disk radius in the thumb's UV space (FOV ~3072")
const WHEEL_Z = -1.0; // in front of the 3D sphere, which shows through the hole
// The beat shuffles through the channels until the visitor picks one.
//
// Restored 2026-12-15 (Gilly: "re-enable the randomly selecting different
// wavelengths for effect, that settles when one is clicked"). It was removed
// in 0d8d393 by an unreviewed WIP checkpoint, not by a decision. The original
// reason still holds: with the sphere fixed on one wavelength the beat says
// "one Sun, eight kinds of light" while showing one.
//
// Random, not in wheel order, and never the same channel twice in a row.
// It runs on stageChannel, NOT setChannel: this is the film showing the
// options, not the visitor choosing one, so it must not silence the "pick a
// light" nudge or masquerade as a preference. The first real pick
// (setChannel, from the wheel or the radio group) sets channelChosen and the
// shuffle stops on that pick.
const CYCLE_SECONDS = 1.35;

function ringWedge(a0: number, a1: number) {
  const shape = new THREE.Shape();
  shape.moveTo(Math.cos(a0) * INNER, Math.sin(a0) * INNER);
  shape.lineTo(Math.cos(a0) * OUTER, Math.sin(a0) * OUTER);
  shape.absarc(0, 0, OUTER, a0, a1, false);
  shape.lineTo(Math.cos(a1) * INNER, Math.sin(a1) * INNER);
  shape.absarc(0, 0, INNER, a1, a0, true);
  const g = new THREE.ShapeGeometry(shape, 40);
  // UV maps each slice to the matching disk region, so the ring reads as one Sun
  const p = g.getAttribute("position");
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = (p.getX(i) / OUTER) * DISC_UV + 0.5;
    uv[i * 2 + 1] = (p.getY(i) / OUTER) * DISC_UV + 0.5;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
}

function makeLabel(text: string) {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 144;
  const g = c.getContext("2d")!;
  // the loaded variable family, not bare "Inter" — the wheel only appears well
  // after fonts.ready, so the print label renders in Inter, not a fallback
  g.font = '600 64px "Inter Variable", Inter, system-ui, sans-serif';
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "rgba(0,0,0,0.65)";
  g.fillText(text, 258, 76);
  g.fillStyle = "#fff";
  g.fillText(text, 256, 72);
  return new THREE.CanvasTexture(c);
}

export default function Heliograph() {
  const group = useRef<THREE.Group>(null!);
  const hovered = useRef(-1);
  // hovered wedge for the tooltip (state → re-render only on hover change)
  const [hoverIdx, setHoverIdx] = useState(-1);
  const meshes = useRef<THREE.Mesh[]>([]);
  const date = useStore((s) => s.date);
  const time = useStore((s) => s.time);
  const texes = useWheelTextures(date, time);

  const wedges = useMemo(() => {
    const n = CHANNELS.length;
    const gap = 0.018;
    return CHANNELS.map((ch, i) => {
      const a0 = (i / n) * Math.PI * 2 + gap;
      const a1 = ((i + 1) / n) * Math.PI * 2 - gap;
      const mid = (a0 + a1) / 2;
      const r = (INNER + OUTER) / 2;
      return {
        geometry: ringWedge(a0, a1),
        label: makeLabel(ch.label),
        labelPos: [Math.cos(mid) * r, Math.sin(mid) * r, 0.02] as [number, number, number],
        tint: new THREE.Color(ch.tint),
      };
    });
  }, []);

  const cycleT = useRef(0);
  useFrame((_, dt) => {
    const { channel: ch, progress } = useStore.getState();
    // the camera only frames the wheel centered near the aperture dwell (~0.22–
    // 0.26); show it there and clear it before the camera flies to the crossing,
    // so it never sits half-off-frame (matches Overlay's aperture window)
    const fade = THREE.MathUtils.clamp(
      Math.min((progress - 0.205) / 0.03, (0.30 - progress) / 0.04),
      0,
      1
    );
    // dt-corrected eases (were fixed 0.15/0.2-per-frame, so a fast scroll flick
    // left the wedges mid-fade/mid-slide well past the aperture beat)
    const aOp = 1 - Math.exp(-dt / 0.1);
    const aZ = 1 - Math.exp(-dt / 0.08);
    for (let i = 0; i < meshes.current.length; i++) {
      const m = meshes.current[i];
      if (!m) continue;
      const mat = m.material as THREE.MeshBasicMaterial;
      // texture arrives async per wavelength; assign it imperatively instead of
      // swapping the material by key (which reset opacity to the JSX default
      // and caused nine independent flickers as each texture landed)
      if (texes[i] && mat.map !== texes[i]) {
        mat.map = texes[i];
        mat.color.set("#ffffff");
        mat.needsUpdate = true;
        // this wedge's own image just landed (arrival order varies per
        // fetch, not group-wide): dip it back to a present-but-loading
        // floor and let the aOp ease below carry it back up, so the reveal
        // reads as this wedge finishing, not a hard pop-in
        mat.opacity = Math.min(mat.opacity, 0.15);
      }
      // outside the aperture window: SNAP to rest instead of easing toward it,
      // so a fast scroll past-and-back never re-enters mid-fade
      if (fade === 0) {
        mat.opacity = 0;
        m.position.z = 0;
        continue;
      }
      const selected = i === ch;
      const hot = i === hovered.current;
      const target = fade * (selected ? 1 : hot ? 0.98 : 0.9);
      mat.opacity += (target - mat.opacity) * aOp;
      const z = (selected ? 0.14 : hot ? 0.08 : 0) * fade;
      m.position.z += (z - m.position.z) * aZ;
    }
    // Shuffle only while the wheel is up, nobody has chosen, motion is
    // welcome, and the look is Original. All eight wheel thumbs are already in
    // memory (useWheelTextures loads them at mount), so a step is a texture
    // swap. Enhanced is excluded because every channel change there asks the
    // origin to render an RHEF preview, and a shuffle would queue eight.
    const st = useStore.getState();
    if (fade > 0.9 && !st.channelChosen && !st.reducedMotion && st.look === "raw") {
      cycleT.current += dt;
      if (cycleT.current >= CYCLE_SECONDS) {
        cycleT.current = 0;
        const n = CHANNELS.length;
        st.stageChannel((ch + 1 + Math.floor(Math.random() * (n - 1))) % n);
      }
    } else {
      cycleT.current = 0;
      // Left the beat without choosing? Put it back where the film staged it,
      // so the wavelength (a real purchase parameter) is never whatever the
      // shuffle happened to show when they scrolled away.
      if (fade <= 0.01 && !st.channelChosen && ch !== DEFAULT_CHANNEL) {
        st.stageChannel(DEFAULT_CHANNEL);
      }
    }
    group.current.visible = fade > 0.01;
    // the invisible wheel is still raycast by R3F, so clear any hover that
    // lingers (or fires) once we've left the aperture beat — no tooltip in the
    // crossing/cabin/gallery scenes
    if (fade <= 0.01 && hovered.current !== -1) {
      hovered.current = -1;
      setHoverIdx(-1);
      document.body.style.cursor = "auto";
    }
  });

  // is the wheel actually on screen? (matches the fade window above)
  const wheelActive = () => {
    const p = useStore.getState().progress;
    return Math.min((p - 0.205) / 0.03, (0.3 - p) / 0.04) > 0.01;
  };

  const pick = (i: number) => (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (!wheelActive()) return; // ignore clicks on the invisible off-beat wheel
    useStore.getState().setChannel(i);
  };
  const enter = (i: number) => (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (!wheelActive()) return; // no hover/tooltip once the wheel has left screen
    hovered.current = i;
    setHoverIdx(i);
    document.body.style.cursor = "pointer";
  };
  const leave = () => {
    hovered.current = -1;
    setHoverIdx(-1);
    document.body.style.cursor = "auto";
  };

  return (
    <group ref={group} position={[0, 0, WHEEL_Z]}>
      {wedges.map((w, i) => (
        <group key={i}>
          <mesh
            ref={(el) => (meshes.current[i] = el!)}
            geometry={w.geometry}
            onClick={pick(i)}
            onPointerOver={enter(i)}
            onPointerOut={leave}
          >
            <meshBasicMaterial
              color={w.tint}
              transparent
              opacity={0}
              side={THREE.DoubleSide}
              toneMapped={false}
            />
          </mesh>
          <mesh position={w.labelPos} raycast={() => null}>
            <planeGeometry args={[1.1, 0.31]} />
            <meshBasicMaterial map={w.label} transparent depthWrite={false} toneMapped={false} />
          </mesh>
        </group>
      ))}
      {/* "what it sees" tooltip on hover — identical copy + style to the toast's
          swatch tooltips */}
      {hoverIdx >= 0 && (
        <Html
          position={[
            wedges[hoverIdx].labelPos[0],
            wedges[hoverIdx].labelPos[1] - 0.42,
            wedges[hoverIdx].labelPos[2],
          ]}
          center
          distanceFactor={8}
          zIndexRange={[20, 0]}
        >

          <span className="swatch-tip wheel-tip" role="tooltip">
            {CHANNELS[hoverIdx].sees}
          </span>
        </Html>
      )}
      {/* center is left open — the 3D Sun sphere shows through the hole */}
    </group>
  );
}
