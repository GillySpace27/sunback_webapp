// How far back the film's camera is pulled for the intro's flight to the Sun,
// 0 (home, the film's first frame) to 1 (far enough that the Sun is the size
// of the intro's own Sun, 10vmin across). Written by ui/Prologue.tsx, read
// every frame by three/CameraRig.tsx. A plain object like sunOnScreen, so the
// prologue can drive it per frame without pulling in three.js or re-rendering
// anything through the store.
// home and far are the camera's distances from the opening shot's aim point
// (0.86 units from the Sun's centre, so about its distance from the Sun) at
// pull 0 and 1, kept current by CameraRig, so the prologue can ease the
// flight in log distance.
export const introFlight = { pull: 0, home: 0, far: 0 };
