#!/usr/bin/env python3
"""Export Road Runner Mini's 15-body simulator GLB (MuJoCo Z-up metres, body-local frames)
directly from the smooth S72 STEP CAD assembly (biped_v02_S72.step).

Usage (run with OpenCascade CAD Python):
  /Users/mofe/dev/cardinal/orionProject/orionV2CAD/.cad-venv/bin/python \
    scripts/build-roadrunner-sim-glb.py \
    /Users/mofe/dev/roadrunner/roadrunner_mini/v1/cad/biped_v02/biped_v02_S72.step \
    public/sim/roadrunner/roadrunner-sim.glb
"""
import json
import math
import os
import re
import struct
import subprocess
import sys
from collections import defaultdict

import numpy as np
from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Tool
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.gp import gp_Pnt
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS

if len(sys.argv) < 3:
    raise SystemExit("usage: build-roadrunner-sim-glb.py <biped_v02_S72.step> <out.glb> [--no-pack]")

STEP_PATH = sys.argv[1]
OUT_GLB = sys.argv[2]
NO_PACK = "--no-pack" in sys.argv[3:]

# Replacement fuse holder box matching roadrunner2glb.py (CAD mm, world coordinates)
FUSE_BOX = ((-32.5, 50.2, 169.5), (32.5, 68.2, 194.5))
MIN_SMALL_HW_MM = 3.0

# Exact MuJoCo stand keyframe poses (world metres, Z-up) from roadrunner-physics.xml
Q_HF = -0.7388325212722737
Q_KF = 1.451765447316472
Q_HR = 0.7388325212722737
Q_KR = -1.451765447316472


def rot_y(theta: float) -> np.ndarray:
    c, s = math.cos(theta), math.sin(theta)
    return np.array([[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]], dtype=np.float64)


def build_stand_poses() -> dict[str, tuple[np.ndarray, float]]:
    torso_p = np.array([0.0, 0.0, 0.155])
    poses: dict[str, tuple[np.ndarray, float]] = {
        "torso": (torso_p, 0.0),
        "neck": (np.array([0.004, 0.0, 0.2847]), 0.0),
        "head": (np.array([0.004, 0.0, 0.3060]), 0.0),
    }
    r_f_up = rot_y(Q_HF)
    r_f_low = rot_y(Q_HF + Q_KF)
    r_r_up = rot_y(Q_HR)
    r_r_low = rot_y(Q_HR + Q_KR)

    for side, y_sign in (("L", 1.0), ("R", -1.0)):
        up_f_p = np.array([0.025, y_sign * 0.055, 0.155])
        low_f_p = up_f_p + r_f_up @ np.array([0.0, 0.0, -0.06])
        axle_p = low_f_p + r_f_low @ np.array([0.0, 0.0, -0.10])
        wheel_p = axle_p + np.array([0.0, y_sign * 0.0142, 0.0])

        up_r_p = np.array([-0.025, y_sign * 0.055, 0.155])
        low_r_p = up_r_p + r_r_up @ np.array([0.0, 0.0, -0.06])

        poses[f"up_f_{side}"] = (up_f_p, Q_HF)
        poses[f"low_f_{side}"] = (low_f_p, Q_HF + Q_KF)
        poses[f"axle_{side}"] = (axle_p, Q_HF + Q_KF)
        poses[f"wheel_{side}"] = (wheel_p, Q_HF + Q_KF)
        poses[f"up_r_{side}"] = (up_r_p, Q_HR)
        poses[f"low_r_{side}"] = (low_r_p, Q_HR + Q_KR)

    return poses


BODY_POSES = build_stand_poses()

# Solids completely enclosed inside the opaque torso shell — skip to keep sim GLB light
SKIP_INTERNAL = {
    "upper_deck",
    "imu_plate",
    "raspberry_pi5",
    "active_cooler",
    "imu_lsm6ds3",
    "bus_servo_adapter",
    "ubec_2",
    "ubec_pi_5v2",
    "battery_3S_5200",
    "xt60_splice",
    "hip_servo_front_L",
    "hip_servo_front_L_idler_horn",
    "hip_servo_front_R",
    "hip_servo_front_R_idler_horn",
    "hip_servo_rear_L",
    "hip_servo_rear_L_idler_horn",
    "hip_servo_rear_R",
    "hip_servo_rear_R_idler_horn",
}

side_body = lambda prefix: (lambda y: f"{prefix}_{'L' if y > 0 else 'R'}")

# STEP base solid name -> (body_name_or_fn, role, tol_key)
PART_MAP: dict[str, tuple[object, str, str]] = {
    # Torso exterior & visible hip drive horns / yaw servo
    "chassis_lower": ("torso", "printed", "printed"),
    "chassis_upper": ("torso", "printed", "printed"),
    "tray": ("torso", "printed", "printed"),
    "lid": ("torso", "printed", "printed"),
    "fuse_holder_10A": ("torso", "hw", "hw"),
    "hip_servo_front_L_drive_horn": ("torso", "hw", "hw"),
    "hip_servo_front_R_drive_horn": ("torso", "hw", "hw"),
    "hip_servo_rear_L_drive_horn": ("torso", "hw", "hw"),
    "hip_servo_rear_R_drive_horn": ("torso", "hw", "hw"),
    "yaw_servo": ("torso", "hw", "hw"),
    "yaw_servo_drive_horn": ("torso", "hw", "hw"),
    "yaw_servo_idler_horn": ("torso", "hw", "hw"),
    # Neck (moves with head_yaw)
    "pitch_bracket": ("neck", "printed", "printed"),
    "head_servo": ("neck", "hw", "hw"),
    # Head (moves with head_yaw + head_pitch)
    "head": ("head", "printed", "printed"),
    "oak_d_lite": ("head", "hw", "board"),
    "head_servo_drive_horn": ("head", "hw", "hw"),
    "head_servo_idler_horn": ("head", "hw", "hw"),
    # Legs & wheels (left/right selected by CAD Y sign)
    "upper_front": (side_body("up_f"), "printed", "printed"),
    "lower_front_plate": (side_body("low_f"), "printed", "printed"),
    "screw_M3_knee_f": (side_body("low_f"), "hw", "hw"),
    "upper_rear": (side_body("up_r"), "printed", "printed"),
    "lower_rear": (side_body("low_r"), "printed", "printed"),
    "screw_M3_knee_r": (side_body("low_r"), "hw", "hw"),
    "wheel_servo": (side_body("axle"), "hw", "hw"),
    "wheel_servo_idler_horn": (side_body("axle"), "hw", "hw"),
    "wheel": (side_body("wheel"), "wheel", "wheel"),
    "hub": (side_body("wheel"), "printed", "printed"),
    "wheel_servo_drive_horn": (side_body("wheel"), "hw", "hw"),
}

TOLS = {
    "printed": (0.12, 0.30, 0.05),
    "wheel": (0.30, 0.45, 0.25),
    "board": (0.60, 0.70, 0.80),
    "hw": (0.60, 0.70, 0.80),
}


def bbox(shape):
    b = Bnd_Box()
    BRepBndLib.Add_s(shape, b)
    lo, hi = b.CornerMin(), b.CornerMax()
    return np.array([lo.X(), lo.Y(), lo.Z()]), np.array([hi.X(), hi.Y(), hi.Z()])


def tessellate(shape, lin: float, ang: float) -> np.ndarray:
    """Return triangles (n, 3, 3) in CAD millimetres with outward winding."""
    BRepMesh_IncrementalMesh(shape, lin, False, ang, True)
    out = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = TopoDS.Face(exp.Current())
        exp.Next()
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        if tri is None:
            continue
        trsf = loc.Transformation()
        pts = np.array([[*tri.Node(i).Transformed(trsf).Coord()] for i in range(1, tri.NbNodes() + 1)])
        tris = np.array([tri.Triangle(i).Get() for i in range(1, tri.NbTriangles() + 1)], dtype=np.int64) - 1
        if face.Orientation() == TopAbs_REVERSED:
            tris = tris[:, [0, 2, 1]]
        out.append(pts[tris])
    return np.concatenate(out) if out else np.zeros((0, 3, 3), dtype=np.float64)


def world_mm_to_body_m(T_mm: np.ndarray, body_name: str) -> np.ndarray:
    """Convert world CAD mm (Z-up) to MuJoCo body-local metres (Z-up) at stand pose."""
    pos_m, theta_y = BODY_POSES[body_name]
    R = rot_y(theta_y)
    P_m = T_mm * 0.001
    return (P_m - pos_m) @ R


def index_mesh(T: np.ndarray, grid_m: float):
    q = np.round(T.reshape(-1, 3) / grid_m).astype(np.int64)
    keys, inv = np.unique(q, axis=0, return_inverse=True)
    P = keys.astype(np.float64) * grid_m
    I = inv.reshape(-1, 3)
    I = I[(I[:, 0] != I[:, 1]) & (I[:, 1] != I[:, 2]) & (I[:, 0] != I[:, 2])]
    fn = np.cross(P[I[:, 1]] - P[I[:, 0]], P[I[:, 2]] - P[I[:, 0]])
    N = np.zeros_like(P)
    for k in range(3):
        np.add.at(N, I[:, k], fn)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    return P.astype(np.float32), N.astype(np.float32), I.astype(np.uint32).ravel()


# ---- Read STEP & classify solids ----
reader = STEPControl_Reader()
if reader.ReadFile(STEP_PATH) != IFSelect_RetDone:
    raise SystemExit(f"cannot read {STEP_PATH}")
reader.TransferRoots()
shape = reader.OneShape()
tr = reader.WS().TransferReader()
model = reader.WS().Model()

named_solids = []
for i in range(1, model.NbEntities() + 1):
    e = model.Value(i)
    if e.DynamicType().Name() in ("StepShape_ManifoldSolidBrep", "StepShape_BrepWithVoids"):
        s = tr.ShapeResult(e)
        if not s.IsNull():
            named_solids.append((e.Name().ToCString(), s))


def solid_name(solid) -> str:
    ent = tr.EntityFromShapeResult(solid, -1)
    if ent is not None and ent.DynamicType().Name() in ("StepShape_ManifoldSolidBrep", "StepShape_BrepWithVoids"):
        return ent.Name().ToCString()
    for name, s in named_solids:
        if s.IsPartner(solid):
            return name
    if ent is not None and ent.DynamicType().Name() == "StepRepr_ShapeRepresentationRelationship":
        found = []
        for rep in (ent.Rep1(), ent.Rep2()):
            for k in range(1, rep.NbItems() + 1):
                it = rep.ItemsValue(k)
                if it.DynamicType().Name() in ("StepShape_ManifoldSolidBrep", "StepShape_BrepWithVoids"):
                    found.append(it.Name().ToCString())
        if len(found) == 1:
            return found[0]
    return "?"


# body -> role -> [(solid, tol_key)]
buckets: dict[str, dict[str, list[tuple[object, str]]]] = {
    b: defaultdict(list) for b in BODY_POSES
}
dropped = defaultdict(int)
unknown = defaultdict(int)

exp = TopExp_Explorer(shape, TopAbs_SOLID)
while exp.More():
    solid = exp.Current()
    exp.Next()
    raw = solid_name(solid)
    base = re.sub(r" \(\d+\)$", "", raw)
    if base.startswith("keepout_") or base in SKIP_INTERNAL:
        dropped[base] += 1
        continue
    if base not in PART_MAP:
        lo, hi = bbox(solid)
        unknown[f"{raw} at {lo.round().tolist()}..{hi.round().tolist()}"] += 1
        continue

    body_spec, role, tol_key = PART_MAP[base]
    lo, hi = bbox(solid)
    keep_tiny = base in ("screw_M3_knee_f", "screw_M3_knee_r")
    if tol_key in ("board", "hw") and not keep_tiny and np.linalg.norm(hi - lo) < MIN_SMALL_HW_MM:
        dropped["(tiny hw solid)"] += 1
        continue
    y = float((lo[1] + hi[1]) / 2.0)
    body_name = body_spec(y) if callable(body_spec) else body_spec
    if base == "fuse_holder_10A":
        solid = BRepPrimAPI_MakeBox(gp_Pnt(*FUSE_BOX[0]), gp_Pnt(*FUSE_BOX[1])).Shape()
    buckets[body_name][role].append((solid, tol_key))

print("dropped:", dict(dropped))
if unknown:
    raise SystemExit(f"unmapped solids: {dict(unknown)}")

# ---- Assemble glTF in MuJoCo body hierarchy ----
gltf = {
    "asset": {"version": "2.0", "generator": "vulkan-research build-roadrunner-sim-glb"},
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


body_node_indices = []
total_tris = 0

for body_name in BODY_POSES:
    roles = buckets[body_name]
    if not roles:
        raise SystemExit(f"body {body_name} has no mapped solids")
    child_indices = []
    for role in ("printed", "hw", "wheel"):
        items = roles.get(role)
        if not items:
            continue
        tris_parts = []
        grid_mm = max(TOLS[tk][2] for _, tk in items)
        for solid, tk in items:
            lin, ang, _ = TOLS[tk]
            t = tessellate(solid, lin, ang)
            if len(t):
                tris_parts.append(t)
        if not tris_parts:
            continue
        T_world_mm = np.concatenate(tris_parts)
        T_local_m = world_mm_to_body_m(T_world_mm, body_name)
        P, N, I = index_mesh(T_local_m, grid_mm * 0.001)
        vp, vn, vi = add_view(P.tobytes(), 34962), add_view(N.tobytes(), 34962), add_view(I.tobytes(), 34963)
        a0 = len(gltf["accessors"])
        gltf["accessors"] += [
            {"bufferView": vp, "componentType": 5126, "count": len(P), "type": "VEC3", "min": P.min(0).tolist(), "max": P.max(0).tolist()},
            {"bufferView": vn, "componentType": 5126, "count": len(N), "type": "VEC3"},
            {"bufferView": vi, "componentType": 5125, "count": len(I), "type": "SCALAR"},
        ]
        mesh_name = f"part__{role}__{body_name}"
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

raw_glb = OUT_GLB if NO_PACK else "/tmp/rr-sim-raw.glb"
os.makedirs(os.path.dirname(os.path.abspath(raw_glb)), exist_ok=True)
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

if NO_PACK:
    print(f"Wrote uncompressed S72 sim GLB ({len(BODY_POSES)} bodies, {total_tris} tris -> {os.path.getsize(raw_glb)/1024:.0f} KB) -> {raw_glb}")
else:
    os.makedirs(os.path.dirname(os.path.abspath(OUT_GLB)), exist_ok=True)
    subprocess.run(["npx", "-y", "gltfpack", "-i", raw_glb, "-o", OUT_GLB, "-cc", "-kn"], check=True)
    print(f"Wrote compressed S72 sim GLB ({len(BODY_POSES)} bodies, {total_tris} tris -> {os.path.getsize(OUT_GLB)/1024:.0f} KB) -> {OUT_GLB}")
