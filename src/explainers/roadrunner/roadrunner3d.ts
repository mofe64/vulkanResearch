/**
 * Ink-style Three.js 3D viewer for the live Road Runner Mini MuJoCo-WASM simulator.
 * Loads /sim/roadrunner/roadrunner-sim.glb and poses all 15 MuJoCo bodies directly
 * from data.xpos / data.xquat inside a Z-up -> Y-up world group.
 */
import type * as THREE_NS from "three";
import { BODY_NAMES, type BodyName, type BodyPose } from "./sim";

const SIM_GLB = "/sim/roadrunner/roadrunner-sim.glb";
const INK = 0x3b3632;

export interface RoadRunnerView {
  update(bodies: Record<BodyName, BodyPose>, shoving: boolean, shoveDir?: 1 | -1): void;
  setCameraPreset(preset: "three-quarter" | "side" | "front"): void;
  dispose(): void;
}

export function hasWebGL(): boolean {
  try {
    return !!document.createElement("canvas").getContext("webgl2");
  } catch {
    return false;
  }
}

export async function createRoadRunnerView(host: HTMLElement): Promise<RoadRunnerView> {
  const [THREE, { GLTFLoader }, { OrbitControls }, { MeshoptDecoder }] = await Promise.all([
    import("three"),
    import("three/addons/loaders/GLTFLoader.js"),
    import("three/addons/controls/OrbitControls.js"),
    import("three/addons/libs/meshopt_decoder.module.js"),
  ]);

  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(SIM_GLB);
  const model = gltf.scene;

  const matPrinted = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const matHw = new THREE.MeshLambertMaterial({
    color: 0xcfd0d2,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const matWheel = new THREE.MeshLambertMaterial({
    color: 0x3b3632,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const lineMat = new THREE.LineBasicMaterial({ color: INK });
  const wheelLineMat = new THREE.LineBasicMaterial({ color: 0x8a847c });

  model.traverse((o) => {
    const mesh = o as THREE_NS.Mesh;
    if (!mesh.isMesh) return;
    const tag = `${mesh.name} ${mesh.parent?.name ?? ""}`;
    if (tag.includes("__wheel__")) {
      mesh.material = matWheel;
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 35), wheelLineMat));
    } else if (tag.includes("__hw__")) {
      mesh.material = matHw;
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 30), lineMat));
    } else {
      mesh.material = matPrinted;
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 30), lineMat));
    }
  });

  const bodyNodes = {} as Record<BodyName, THREE_NS.Object3D>;
  for (const name of BODY_NAMES) {
    const node = model.getObjectByName(name);
    if (!node) throw new Error(`Missing body node "${name}" in ${SIM_GLB}`);
    bodyNodes[name] = node;
  }

  const scene = new THREE.Scene();

  // MuJoCo uses Z-up (+X forward, +Y left, +Z up); rotate -90 deg around X -> Three.js Y-up
  const worldGroup = new THREE.Group();
  worldGroup.rotation.x = -Math.PI / 2;
  worldGroup.add(model);
  scene.add(worldGroup);

  // Crisp subtle floor grid positioned just beneath the S72 CAD tyre outer radius (-2.9 mm)
  const grid = new THREE.GridHelper(3.2, 16, 0xd8d4cc, 0xebe8e2);
  grid.position.y = -0.0029;
  scene.add(grid);

  // Brief orange arrow shown on torso during a shove
  const shoveArrow = new THREE.ArrowHelper(
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 0.16, 0),
    0.16,
    0xd0592a,
    0.04,
    0.025,
  );
  shoveArrow.visible = false;
  scene.add(shoveArrow);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xd9d6cf, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 0.85);
  sun.position.set(2, 3, 2);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(32, 4 / 3, 0.02, 20);
  const target = new THREE.Vector3(0, 0.17, 0);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.domElement.className = "robot-canvas";
  host.append(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(target);
  controls.enableZoom = false;
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;

  const setPreset = (preset: "three-quarter" | "side" | "front") => {
    const dir =
      preset === "side"
        ? new THREE.Vector3(0, 0.25, 1)
        : preset === "front"
          ? new THREE.Vector3(1, 0.28, 0.18)
          : new THREE.Vector3(0.68, 0.42, 0.72);
    dir.normalize().multiplyScalar(0.82);
    camera.position.copy(controls.target).add(dir);
    controls.update();
  };
  setPreset("three-quarter");

  const resize = () => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  let shoveUntil = 0;
  let lastRobotX = 0;
  let lastRobotZ = 0;

  const renderFrame = () => {
    controls.update();
    if (shoveArrow.visible && performance.now() > shoveUntil) {
      shoveArrow.visible = false;
    }
    renderer.render(scene, camera);
  };

  let running = false;
  const io = new IntersectionObserver(([e]) => {
    running = e.isIntersecting;
    renderer.setAnimationLoop(running ? renderFrame : null);
  });
  io.observe(host);

  return {
    update(bodies, shoving, shoveDir = 1) {
      for (const name of BODY_NAMES) {
        const p = bodies[name];
        const node = bodyNodes[name];
        node.position.set(p.x, p.y, p.z);
        node.quaternion.set(p.qx, p.qy, p.qz, p.qw);
      }

      // Convert torso MuJoCo (x, y, z) -> Three.js (x, z, -y) for chase camera & floor grid
      const t = bodies.torso;
      const rx = t.x;
      const rz = -t.y;
      const dx = rx - lastRobotX;
      const dz = rz - lastRobotZ;
      lastRobotX = rx;
      lastRobotZ = rz;

      camera.position.x += dx;
      camera.position.z += dz;
      controls.target.set(rx, Math.max(0.12, t.z + 0.02), rz);

      const step = 0.2;
      grid.position.x = Math.round(rx / step) * step;
      grid.position.z = Math.round(rz / step) * step;

      if (shoving) {
        shoveUntil = performance.now() + 380;
        shoveArrow.visible = true;
        shoveArrow.position.set(rx - shoveDir * 0.2, Math.max(0.14, t.z), rz);
        shoveArrow.setDirection(new THREE.Vector3(shoveDir, 0, 0));
      }
      if (!running) renderFrame();
    },
    setCameraPreset: setPreset,
    dispose() {
      renderer.setAnimationLoop(null);
      io.disconnect();
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
