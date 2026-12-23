#!/usr/bin/env python3
"""
Export Road Runner Mini physics XML, body-grouped visual GLB, and RL brains
from ~/dev/roadrunner/roadrunner_mini/v1 into webapp/public/sim/roadrunner/.

Usage (from webapp/):
  python3 scripts/build-roadrunner-sim.py ~/dev/roadrunner/roadrunner_mini/v1 [--skip-glb]
"""
import base64
import json
import os
import re
import struct
import subprocess
import sys
import numpy as np

RR_ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/dev/roadrunner/roadrunner_mini/v1")
WEBAPP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(WEBAPP, "public", "sim", "roadrunner")
BRAINS_OUT = os.path.join(OUT_DIR, "brains")
os.makedirs(BRAINS_OUT, exist_ok=True)

# ---------------------------------------------------------------------------
# 1. Physics-only MuJoCo XML (strips <mesh>, <texture>, <material>, visual geoms)
# ---------------------------------------------------------------------------
xml_src = os.path.join(RR_ROOT, "sim", "roadrunner_mini.xml")
with open(xml_src, "r", encoding="utf-8") as fh:
    xml = fh.read()

xml = re.sub(r'\s+meshdir="[^"]*"', "", xml)
xml = xml.replace('timestep="0.001"', 'timestep="0.002"')
xml = re.sub(r'\s*<mesh\b[^>]*/>\n?', "\n", xml)
xml = re.sub(r'\s*<texture\b[^>]*/>\n?', "\n", xml)
xml = re.sub(r'\s*<material\b[^>]*/>\n?', "\n", xml)
xml = re.sub(r'\s*<geom\s+class="visual"[^>]*/>\n?', "\n", xml)
xml = re.sub(r'\s*material="grid"', "", xml)
xml = re.sub(r'\s*<asset>\s*</asset>\n?', "\n", xml)

xml_out = os.path.join(OUT_DIR, "roadrunner-physics.xml")
with open(xml_out, "w", encoding="utf-8") as fh:
    fh.write(xml.strip() + "\n")
print(f"Wrote physics XML ({os.path.getsize(xml_out)} B) -> {xml_out}")

# ---------------------------------------------------------------------------
# 2. Body-grouped visual GLB in MuJoCo local body coordinates (Z-up, metres)
# ---------------------------------------------------------------------------
glb_out = os.path.join(OUT_DIR, "roadrunner-sim.glb")
cad_step = os.path.join(RR_ROOT, "cad", "biped_v02", "biped_v02_S72.step")
cad_python = os.environ.get("CAD_PYTHON", os.path.expanduser("~/dev/cardinal/orionProject/orionV2CAD/.cad-venv/bin/python"))
cad_glb_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "build-roadrunner-sim-glb.py")

if "--skip-glb" in sys.argv:
    pass  # sync-robots builds the STEP model separately, without the mesh fallback.
elif os.path.exists(cad_step) and os.path.exists(cad_python) and os.path.exists(cad_glb_script):
    subprocess.run([cad_python, cad_glb_script, cad_step, glb_out], check=True)
else:
    BODIES = {
        "torso": [("torso_shell", "printed"), ("torso_parts", "hw"), ("torso_pi", "hw"), ("yaw_servo", "hw")],
        "neck": [("neck", "printed")],
        "head": [("head", "printed"), ("oak", "hw")],
        "up_f_L": [("up_f_L", "printed")],
        "low_f_L": [("low_f_L", "printed")],
        "axle_L": [("axle_L", "hw")],
        "wheel_L": [("wheel_L", "wheel")],
        "up_r_L": [("up_r_L", "printed")],
        "low_r_L": [("low_r_L", "printed")],
        "up_f_R": [("up_f_R", "printed")],
        "low_f_R": [("low_f_R", "printed")],
        "axle_R": [("axle_R", "hw")],
        "wheel_R": [("wheel_R", "wheel")],
        "up_r_R": [("up_r_R", "printed")],
        "low_r_R": [("low_r_R", "printed")],
    }


    def load_binary_stl(path: str) -> np.ndarray:
        with open(path, "rb") as fh:
            fh.read(80)
            count = struct.unpack("<I", fh.read(4))[0]
            raw = fh.read(count * 50)
        dt = np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("attr", "<u2")])
        arr = np.frombuffer(raw, dtype=dt, count=count)
        return arr["v"].astype(np.float64)


    def index_mesh(tris: np.ndarray, grid: float = 0.0002):
        q = np.round(tris.reshape(-1, 3) / grid).astype(np.int64)
        keys, inv = np.unique(q, axis=0, return_inverse=True)
        pos = keys.astype(np.float64) * grid
        idx = inv.reshape(-1, 3)
        idx = idx[(idx[:, 0] != idx[:, 1]) & (idx[:, 1] != idx[:, 2]) & (idx[:, 0] != idx[:, 2])]
        fn = np.cross(pos[idx[:, 1]] - pos[idx[:, 0]], pos[idx[:, 2]] - pos[idx[:, 0]])
        nrm = np.zeros_like(pos)
        for k in range(3):
            np.add.at(nrm, idx[:, k], fn)
        nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
        return pos.astype(np.float32), nrm.astype(np.float32), idx.astype(np.uint32).ravel()


    gltf = {
        "asset": {"version": "2.0", "generator": "vulkan-research build-roadrunner-sim"},
        "scene": 0,
        "scenes": [{"nodes": []}],
        "nodes": [],
        "meshes": [],
        "accessors": [],
        "bufferViews": [],
        "buffers": [],
        "materials": [
            {"name": "printed", "pbrMetallicRoughness": {"baseColorFactor": [0.95, 0.94, 0.92, 1], "metallicFactor": 0, "roughnessFactor": 0.65}},
            {"name": "hw", "pbrMetallicRoughness": {"baseColorFactor": [0.76, 0.77, 0.78, 1], "metallicFactor": 0.2, "roughnessFactor": 0.5}},
            {"name": "wheel", "pbrMetallicRoughness": {"baseColorFactor": [0.22, 0.22, 0.23, 1], "metallicFactor": 0.1, "roughnessFactor": 0.8}},
        ],
    }
    MAT_IDX = {"printed": 0, "hw": 1, "wheel": 2}
    blob = bytearray()


    def add_view(data: bytes, target: int) -> int:
        while len(blob) % 4:
            blob.append(0)
        gltf["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target})
        blob.extend(data)
        return len(gltf["bufferViews"]) - 1


    mesh_dir = os.path.join(RR_ROOT, "sim", "meshes")
    body_node_indices = []
    total_tris = 0

    for body_name, parts in BODIES.items():
        child_indices = []
        for stl_stem, role in parts:
            stl_path = os.path.join(mesh_dir, f"{stl_stem}.stl")
            tris = load_binary_stl(stl_path)
            P, N, I = index_mesh(tris, 0.00025 if role == "hw" else 0.0001)
            vp, vn, vi = add_view(P.tobytes(), 34962), add_view(N.tobytes(), 34962), add_view(I.tobytes(), 34963)
            a0 = len(gltf["accessors"])
            gltf["accessors"] += [
                {"bufferView": vp, "componentType": 5126, "count": len(P), "type": "VEC3", "min": P.min(0).tolist(), "max": P.max(0).tolist()},
                {"bufferView": vn, "componentType": 5126, "count": len(N), "type": "VEC3"},
                {"bufferView": vi, "componentType": 5125, "count": len(I), "type": "SCALAR"},
            ]
            mesh_name = f"part__{role}__{stl_stem}"
            gltf["meshes"].append({
                "name": mesh_name,
                "primitives": [{"attributes": {"POSITION": a0, "NORMAL": a0 + 1}, "indices": a0 + 2, "material": MAT_IDX[role]}],
            })
            gltf["nodes"].append({"name": mesh_name, "mesh": len(gltf["meshes"]) - 1})
            child_indices.append(len(gltf["nodes"]) - 1)
            total_tris += len(I) // 3
        gltf["nodes"].append({"name": body_name, "children": child_indices})
        body_node_indices.append(len(gltf["nodes"]) - 1)

    gltf["nodes"].append({"name": "RoadRunnerSim", "children": body_node_indices})
    gltf["scenes"][0]["nodes"] = [len(gltf["nodes"]) - 1]
    gltf["buffers"].append({"byteLength": len(blob)})

    raw_glb = "/tmp/rr-sim-raw.glb"
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    while len(blob) % 4:
        blob.append(0)
    with open(raw_glb, "wb") as fh:
        fh.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)))
        fh.write(struct.pack("<II", len(js), 0x4E4F534A))
        fh.write(js)
        fh.write(struct.pack("<II", len(blob), 0x004E4942))
        fh.write(blob)

    subprocess.run(["npx", "-y", "gltfpack", "-i", raw_glb, "-o", glb_out, "-cc", "-kn"], check=True)
    print(f"Wrote compressed GLB ({total_tris} tris -> {os.path.getsize(glb_out)/1024:.0f} KB) -> {glb_out}")

# ---------------------------------------------------------------------------
# 3. Export RL brains (.npz -> compact JSON + base64 Float32 weights)
# ---------------------------------------------------------------------------
BRAIN_CATALOG = [
    {
        "id": "drive_039",
        "label": "drive_039 · Graduated",
        "badge": "Fixed",
        "summary": "Trained with 2 cm hold dead-zone, clipped pitch wobble, stepped commands, and 50/50 report-card survival.",
    },
    {
        "id": "drive_026",
        "label": "drive_026 · Deadband Hunt",
        "badge": "Bug",
        "summary": "Before the 2 cm hold flat-zone: tries to reach 0.000 m and hunts +/-5 cm across the 0.04 wheel deadband.",
    },
    {
        "id": "drive_023",
        "label": "drive_023 · Slow Creep",
        "badge": "Bug",
        "summary": "Early driving checkpoint before hold-penalty & wobble tuning; watch drift and rocking on hardware disturbances.",
    },
    {
        "id": "drive_031",
        "label": "drive_031 · Pre-Timing Fix",
        "badge": "Checkpoint",
        "summary": "Trained before two-tap hip-velocity timing and stepped command stairs were added in drive_038/039.",
    },
]

def b64_f32(arr: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(arr, dtype="<f4").tobytes()).decode("ascii")

for entry in BRAIN_CATALOG:
    bid = entry["id"]
    npz_path = os.path.join(RR_ROOT, "robot", "brains", f"brain_{bid}.npz")
    z = np.load(npz_path)
    n_layers = int(z["n_layers"])
    meta = {
        "run": str(z["run"].item()),
        "n_layers": n_layers,
        "n_obs": int(z["n_obs"]),
        "n_act": int(z["n_act"]),
        "history": int(z["history"]),
        "mirror": int(z["mirror"]),
        "policy_hz": float(z["policy_hz"]),
        "wheel_r": float(z["wheel_r"]),
        "hip_range": float(z["hip_range"]),
        "hip_max_speed": float(z["hip_max_speed"]),
        "gyro_lp": float(z["gyro_lp"]) if "gyro_lp" in z else 0.0,
        "gyro_notch": float(z["gyro_notch"]) if "gyro_notch" in z else 0.0,
        "gyro_notch_q": float(z["gyro_notch_q"]) if "gyro_notch_q" in z else 1.0,
        "imu_tau": float(z["imu_tau"]) if "imu_tau" in z else 0.0,
        "wheel_posdiff": int(z["wheel_posdiff"]) if "wheel_posdiff" in z else 1,
        "speed_max": float(z["speed_max"]),
        "reverse_max": float(z["reverse_max"]),
        "turn_max": float(z["turn_max"]),
        "height_normal": float(z["height_normal"]),
        "height_range": [float(x) for x in z["height_range"]],
        "lag_max": float(z["lag_max"]),
        "heading_lag_max": float(z["heading_lag_max"]),
        "leak": float(z["leak"]),
        "hold_max": float(z["hold_max"]) if "hold_max" in z else None,
    }
    layers = [
        {"shape": [int(z[f"w{i}"].shape[0]), int(z[f"w{i}"].shape[1])], "w": b64_f32(z[f"w{i}"]), "b": b64_f32(z[f"b{i}"])}
        for i in range(n_layers)
    ]
    payload = {
        "id": bid,
        "label": entry["label"],
        "badge": entry["badge"],
        "summary": entry["summary"],
        "meta": meta,
        "pose_h": [round(float(x), 6) for x in z["pose_h"]],
        "pose_hips": [[round(float(v), 6) for v in row] for row in z["pose_hips"]],
        "layers": layers,
    }
    out_json = os.path.join(BRAINS_OUT, f"{bid}.json")
    with open(out_json, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, separators=(",", ":"))
    print(f"Exported {bid} ({os.path.getsize(out_json)/1024:.0f} KB) -> {out_json}")

index_out = os.path.join(BRAINS_OUT, "index.json")
with open(index_out, "w", encoding="utf-8") as fh:
    json.dump(BRAIN_CATALOG, fh, indent=2)
print(f"Wrote brain index -> {index_out}")
