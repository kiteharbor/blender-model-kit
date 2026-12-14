// Reads a GLB's JSON chunk and sums up what the catalogue shows without loading the mesh:
// triangles, parts (the nodes that carry a mesh), materials, the bounding box in metres and
// the glTF extensions it uses. Node's own fs only.
//
//   import { summarizeGlb } from "./glb.mjs";
//   const s = summarizeGlb("assets/models/crate.glb");
//   // { triangles, parts: [{ name, triangles, materials }], materials: [names],
//   //   size: [x, y, z], min: [...], max: [...], extensions: [...] }
import fs from "node:fs";

const GLTF_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"

export function readGlbJson(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 20 || buf.readUInt32LE(0) !== GLTF_MAGIC) {
    throw new Error(`${file}: not a GLB file`);
  }
  const chunkLength = buf.readUInt32LE(12);
  const chunkType = buf.readUInt32LE(16);
  if (chunkType !== CHUNK_JSON) throw new Error(`${file}: first chunk is not JSON`);
  return JSON.parse(buf.toString("utf8", 20, 20 + chunkLength));
}

function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

// Column-major 4x4 multiply, a * b.
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  }
  return o;
}

function nodeMatrix(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) return node.matrix.slice();
  const [tx, ty, tz] = node.translation || [0, 0, 0];
  const [qx, qy, qz, qw] = node.rotation || [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale || [1, 1, 1];
  const xx = qx * qx,
    yy = qy * qy,
    zz = qz * qz;
  const xy = qx * qy,
    xz = qx * qz,
    yz = qy * qz;
  const wx = qw * qx,
    wy = qw * qy,
    wz = qw * qz;
  return [
    (1 - 2 * (yy + zz)) * sx,
    2 * (xy + wz) * sx,
    2 * (xz - wy) * sx,
    0,
    2 * (xy - wz) * sy,
    (1 - 2 * (xx + zz)) * sy,
    2 * (yz + wx) * sy,
    0,
    2 * (xz + wy) * sz,
    2 * (yz - wx) * sz,
    (1 - 2 * (xx + yy)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

function apply(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

function primitiveTriangles(json, prim) {
  const mode = prim.mode === undefined ? 4 : prim.mode;
  let count;
  if (prim.indices !== undefined) count = json.accessors[prim.indices].count;
  else if (prim.attributes && prim.attributes.POSITION !== undefined) {
    count = json.accessors[prim.attributes.POSITION].count;
  } else return 0;
  if (mode === 4) return Math.floor(count / 3);
  if (mode === 5 || mode === 6) return Math.max(0, count - 2);
  return 0;
}

export function summarizeGlbJson(json) {
  const materialNames = (json.materials || []).map((m, i) => m.name || `material_${i}`);
  const parts = [];
  const used = new Set();
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;

  const visit = (index, parent) => {
    const node = json.nodes[index];
    const world = mul(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      const mesh = json.meshes[node.mesh];
      let tris = 0;
      const mats = new Set();
      for (const prim of mesh.primitives || []) {
        tris += primitiveTriangles(json, prim);
        if (prim.material !== undefined) {
          mats.add(materialNames[prim.material]);
          used.add(materialNames[prim.material]);
        }
        const posIndex = prim.attributes ? prim.attributes.POSITION : undefined;
        const acc = posIndex !== undefined ? json.accessors[posIndex] : null;
        if (acc && acc.min && acc.max) {
          for (let c = 0; c < 8; c++) {
            const p = [
              c & 1 ? acc.max[0] : acc.min[0],
              c & 2 ? acc.max[1] : acc.min[1],
              c & 4 ? acc.max[2] : acc.min[2],
            ];
            const w = apply(world, p);
            for (let a = 0; a < 3; a++) {
              if (w[a] < min[a]) min[a] = w[a];
              if (w[a] > max[a]) max[a] = w[a];
            }
          }
        }
      }
      triangles += tris;
      parts.push({
        name: node.name || mesh.name || `node_${index}`,
        triangles: tris,
        materials: [...mats],
      });
    }
    for (const child of node.children || []) visit(child, world);
  };

  const sceneIndex = json.scene || 0;
  const scene = (json.scenes || [])[sceneIndex];
  const roots = scene ? scene.nodes || [] : (json.nodes || []).map((_, i) => i);
  for (const r of roots) visit(r, identity());

  const ok = Number.isFinite(min[0]);
  const round = (v) => Math.round(v * 1000) / 1000;
  return {
    triangles,
    parts,
    materials: [...used].sort(),
    min: ok ? min.map(round) : null,
    max: ok ? max.map(round) : null,
    size: ok ? max.map((v, a) => round(v - min[a])) : null,
    extensions: json.extensionsUsed || [],
  };
}

export function summarizeGlb(file) {
  return summarizeGlbJson(readGlbJson(file));
}
