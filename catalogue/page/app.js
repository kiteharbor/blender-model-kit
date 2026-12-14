// The model catalogue page. It talks only to the server it came from: the local server
// (server.mjs) or the hosted Worker (cloud/worker.js), which answer the same API. three.js comes
// from a pinned CDN version (the import map in index.html); the look is Workbench UI, copied into
// vendor/ by scripts/update-workbench-ui.mjs.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { currentTheme, wireThemeToggles } from "/vendor/workbench-ui/js/theme.js";
import { wireLayout } from "/vendor/workbench-ui/js/layout.js";
import { showToast } from "/vendor/workbench-ui/js/toast.js";
import { confirmDialog } from "/vendor/workbench-ui/js/dialog.js";
import { formatMoment } from "/vendor/workbench-ui/js/format.js";
import { icon } from "/vendor/workbench-ui/js/icons.js";

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const NBSP = " ";
const num = (n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? "" : Number(n).toLocaleString("en-GB"));
const size3 = (s) => (s ? `${s.map((v) => v.toFixed(2)).join(" × ")}${NBSP}m` : "");
const plural = (n, one, many = `${one}s`) => `${num(n)}${NBSP}${n === 1 ? one : many}`;
const narrow = () => window.matchMedia("(max-width: 899px)").matches;

// The four statuses, each with its word, the Workbench state colour and what it means.
const STATUS = {
  final: { word: "Final", mark: "ok", why: "The new model is the one the game keeps." },
  "not-final": { word: "Not final", mark: "warn", why: "Needs another pass. Say what to change in a note." },
  "in-work": { word: "In work", mark: "planned", why: "Someone is building it now." },
  "no-idea": { word: "No idea yet", mark: "none", why: "Not judged yet." },
};
const STATUS_ORDER = ["final", "not-final", "in-work", "no-idea"];
const statusOf = (id) => STATUS[id] || STATUS["no-idea"];

const state = {
  cat: null,
  props: null,
  tab: "models",
  modelId: null,
  propId: null,
  q: "",
  status: "",
  material: "",
  view: "both",
  selected: null, // { side, name }
  doc: null, // the notes document of what is open
  turning: true,
  yaw: 0.6,
  pitch: 0.32,
  zoom: 1,
  human: true,
  author: localStorage.getItem("catalogue.author") || "owner",
  editing: null, // the id of the note being edited
  pending: null, // spots tapped for the next note: { side, part, points: [[x, y, z]] } in file space
  focus: null, // the number of the note whose marks are shown, from its link or a tap
  linkNote: null, // the note number the address asked for, shown once the model is open
  cut: 1, // the share of each model's height that is drawn; below 1 the top is cut away
  front: 0, // the share of each model's depth cut away on the side facing the camera
  gateSpot: null, // [x, y, z] of the gate finding shown on the new model, file space
};

const MAX_MARKS = 12;

// ---------------------------------------------------------------- the server

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { "X-Requested-With": "XMLHttpRequest", ...(opts.body ? { "Content-Type": "application/json" } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && state.cat?.host === "cloud") {
    throw new Error("The sign-in has ended. Open the page again in a new tab to sign in, then try again.");
  }
  let j;
  try {
    j = await res.json();
  } catch {
    throw new Error(`The server answered ${res.status} without data.`);
  }
  if (!res.ok || j.error) throw new Error(j.error || res.statusText);
  return j;
}

const failed = (what) => (err) => showToast(`${what}: ${err.message}`, { kind: "error" });

// ---------------------------------------------------------------- the address is the state

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  state.tab = h.get("tab") === "props" ? "props" : "models";
  state.modelId = h.get("model") || state.modelId;
  state.propId = h.get("prop") || state.propId;
  state.q = h.get("q") || "";
  state.status = STATUS[h.get("status")] ? h.get("status") : "";
  state.material = h.get("material") || "";
  state.view = ["old", "new"].includes(h.get("view")) ? h.get("view") : "both";
  state.linkNote = Number.parseInt(h.get("note"), 10) || null;
  const cut = Number.parseFloat(h.get("cut"));
  state.cut = cut > 0 && cut < 1 ? Math.max(0.05, cut) : 1;
  const front = Number.parseFloat(h.get("front"));
  state.front = front > 0 ? Math.min(0.95, front) : 0;
  return h.get("part") ? { side: h.get("side") === "old" ? "old" : "new", name: h.get("part") } : null;
}

function writeHash() {
  const h = new URLSearchParams();
  if (state.tab === "props") {
    h.set("tab", "props");
    if (state.propId) h.set("prop", state.propId);
  } else if (state.modelId) h.set("model", state.modelId);
  if (state.q) h.set("q", state.q);
  if (state.status) h.set("status", state.status);
  if (state.material && state.tab === "models") h.set("material", state.material);
  if (state.view !== "both" && state.tab === "models") h.set("view", state.view);
  if (state.selected && state.tab === "models") {
    h.set("part", state.selected.name);
    if (state.selected.side === "old") h.set("side", "old");
  }
  if (state.focus && state.tab === "models") h.set("note", String(state.focus));
  if (state.cut < 1) h.set("cut", state.cut.toFixed(2));
  if (state.front > 0) h.set("front", state.front.toFixed(2));
  const text = h.toString();
  history.replaceState(null, "", text ? `#${text}` : location.pathname + location.search);
}

// ---------------------------------------------------------------- 3D

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

const PICKED = new THREE.Color(1.0, 0.5, 0.08);
const MATERIAL = new THREE.Color(0.15, 0.55, 1.0);
const SCENE = {
  dark: { bg: 0x1f2633, grid: 0x3b4559, grid2: 0x2b3343, figure: 0x8fa6be },
  light: { bg: 0xe6eaf0, grid: 0xb9c1ce, grid2: 0xcfd5de, figure: 0x7c90a6 },
};

let dirty = true;
const markDirty = () => {
  dirty = true;
};
let loading = 0; // GLB loads for the views in flight: thumbnails wait for them

function makeHuman() {
  // A 1.8 m figure: a capsule body and a head, the top of the head at 1.8.
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: SCENE.dark.figure, roughness: 0.8 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 1.18, 6, 16), mat);
  body.position.y = 0.19 + 1.18 / 2;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 20, 14), mat);
  head.position.y = 1.8 - 0.125;
  g.add(body, head);
  g.userData.material = mat;
  return g;
}

function addLights(scene) {
  scene.add(new THREE.HemisphereLight(0xeef3ff, 0x4a4036, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(4, 8, 6);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xbfd4ff, 0.6);
  fill.position.set(-6, 3, -4);
  scene.add(fill);
}

function disposeTree(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    for (const m of [].concat(o.userData.origMat || o.material)) {
      for (const v of Object.values(m)) if (v && v.isTexture) v.dispose();
      m.dispose?.();
    }
  });
}

class Viewer {
  constructor(figure) {
    this.figure = figure;
    this.side = figure.dataset.side;
    this.canvas = figure.querySelector("canvas");
    this.overlay = figure.querySelector(".mc-viewer__overlay");
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // A phone may take the GPU away (memory, a tab in the background); three.js uploads the
    // scene again when it comes back, and this draws it.
    this.canvas.addEventListener("webglcontextrestored", () => markDirty());
    // The cut: everything above this plane is not drawn (see setCut).
    this.renderer.localClippingEnabled = true;
    this.clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6);
    // The side cut: everything nearer the camera than this plane is not drawn. The camera
    // looks along -z and the model turns under it, so the side facing the viewer goes.
    this.clipFront = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e6);
    this.clips = [this.clip, this.clipFront];
    this.front = 0;
    this.halfX = 0.5;
    this.halfZ = 0.5;
    // Marks: numbered buttons over the canvas, placed on their 3D points at every frame.
    this.marksLayer = document.createElement("div");
    this.marksLayer.className = "mc-marks";
    figure.insertBefore(this.marksLayer, this.overlay);
    this.marksLayer.addEventListener("click", (e) => {
      const b = e.target.closest(".mc-spot");
      if (b) tapMark(this.side, b);
    });
    this.markList = [];
    this.marks = [];
    this.ray = new THREE.Raycaster();
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 500);
    addLights(this.scene);
    this.grid = null;
    this.turntable = new THREE.Group();
    this.scene.add(this.turntable);
    this.human = makeHuman();
    this.scene.add(this.human);
    this.model = null;
    this.root = null; // the glTF scene: its local space is the file's own
    this.parts = new Map(); // part name -> { meshes, triangles, materials }
    this.radius = 1;
    this.height = 1;
    this.token = 0;
    this.empty = true;
    this.theme();
    new ResizeObserver(markDirty).observe(this.canvas);
  }

  theme() {
    const c = SCENE[currentTheme()] || SCENE.dark;
    this.scene.background = new THREE.Color(c.bg);
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      this.grid.material.dispose();
    }
    this.grid = new THREE.GridHelper(40, 40, c.grid, c.grid2);
    this.scene.add(this.grid);
    this.human.userData.material.color.setHex(c.figure);
    markDirty();
  }

  clear() {
    if (this.model) {
      this.turntable.remove(this.model);
      disposeTree(this.model);
    }
    this.model = null;
    this.root = null;
    this.parts = new Map();
    this.empty = true;
    this.marksLayer.replaceChildren();
    this.marks = [];
    markDirty();
  }

  // Shows a message over the view instead of a model: what is missing and how to get it.
  message(html) {
    this.overlay.hidden = !html;
    this.overlay.className = "mc-viewer__overlay";
    this.overlay.innerHTML = html || "";
  }

  busy(on) {
    clearTimeout(this.busyTimer);
    if (!on) {
      if (this.overlay.classList.contains("is-busy")) this.message("");
      return;
    }
    // A short load shows no spinner at all; a slow one shows it in place, not a blank view.
    this.busyTimer = setTimeout(() => {
      this.overlay.hidden = false;
      this.overlay.className = "mc-viewer__overlay is-busy";
      this.overlay.innerHTML = `<span class="wb-spinner" aria-hidden="true"></span><span>Loading the model</span>`;
    }, 180);
  }

  async load(url, scale) {
    const token = ++this.token;
    this.clear();
    this.message("");
    if (!url) return null;
    this.busy(true);
    loading++;
    let gltf;
    try {
      gltf = await loader.loadAsync(url);
    } finally {
      loading--;
      if (token === this.token) this.busy(false);
    }
    if (token !== this.token) {
      disposeTree(gltf.scene);
      return null;
    }
    const root = gltf.scene;
    root.scale.setScalar(scale);
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const center = box.getCenter(new THREE.Vector3());
    root.position.set(-center.x, -box.min.y, -center.z);
    const holder = new THREE.Group();
    holder.add(root);
    this.turntable.add(holder);
    this.model = holder;
    this.root = root;
    this.empty = false;
    const size = box.getSize(new THREE.Vector3());
    this.radius = Math.max(0.3, Math.hypot(size.x, size.z) / 2);
    this.height = size.y;
    this.halfX = size.x / 2;
    this.halfZ = size.z / 2;
    root.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) {
        m.clippingPlanes = this.clips;
        m.userData.side0 = m.side;
      }
    });
    this.setCut(state.cut, state.front);

    // Parts: the nearest glTF node above each mesh.
    const json = gltf.parser.json;
    const assoc = gltf.parser.associations;
    root.traverse((o) => {
      if (!o.isMesh) return;
      let n = o;
      let nodeIndex;
      while (n) {
        const a = assoc.get(n);
        if (a && a.nodes !== undefined) {
          nodeIndex = a.nodes;
          break;
        }
        n = n.parent;
      }
      const name = nodeIndex !== undefined ? json.nodes[nodeIndex].name || `node_${nodeIndex}` : o.name || "mesh";
      o.userData.part = name;
      const g = o.geometry;
      const tris = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
      if (!this.parts.has(name)) this.parts.set(name, { meshes: [], triangles: 0, materials: new Set() });
      const p = this.parts.get(name);
      p.meshes.push(o);
      p.triangles += Math.round(tris);
      for (const m of [].concat(o.material)) p.materials.add(m.name || "(unnamed)");
    });
    this.setMarks(this.markList);
    return { size };
  }

  // Draws only what is below `share` of the model's height, both faces of every wall, so a
  // house shows its rooms. 1 draws the whole model as the game does, front faces only.
  setCut(share, front = 0) {
    this.front = this.empty ? 0 : front;
    const on = (share < 1 || front > 0) && !this.empty;
    this.clip.constant = share < 1 && !this.empty ? this.height * share + 0.002 : 1e6;
    const each = (m) => {
      const side = on ? THREE.DoubleSide : (m.userData.side0 ?? THREE.FrontSide);
      if (m.side !== side) {
        m.side = side;
        m.needsUpdate = true;
      }
    };
    this.model?.traverse((o) => {
      if (!o.isMesh) return;
      [].concat(o.material).forEach(each);
      if (o.userData.origMat) [].concat(o.userData.origMat).forEach(each);
    });
    markDirty();
  }

  // A world point the cuts leave drawn.
  kept(p, eps = 0) {
    return p.y <= this.clip.constant + eps && p.z <= this.clipFront.constant + eps;
  }

  // The marks to show: [{ label, points, no?, pending?, active?, gate? }], points in file space.
  setMarks(list) {
    this.markList = list;
    this.marksLayer.replaceChildren();
    this.marks = [];
    if (!this.root) return;
    for (const m of list) {
      m.points.forEach((p, i) => {
        const el = document.createElement("button");
        el.type = "button";
        el.className = "mc-spot";
        el.textContent = m.label;
        if (m.pending) {
          el.dataset.pending = "";
          el.dataset.index = String(i);
          el.setAttribute("aria-label", `Mark ${i + 1} of the new note: tap to take it away`);
        } else {
          el.dataset.no = String(m.no);
          el.setAttribute("aria-label", `Note ${m.no}: show it`);
        }
        if (m.active) el.dataset.active = "";
        if (m.gate) {
          el.dataset.gate = "";
          el.setAttribute("aria-label", "Where the gate found it");
        }
        this.marksLayer.appendChild(el);
        this.marks.push({ el, local: new THREE.Vector3(...p) });
      });
    }
    markDirty();
  }

  // Puts every mark on its point; a mark behind the model fades, one cut away or off the view hides.
  placeMarks() {
    if (!this.marks.length || !this.root) return;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const eps = Math.max(0.004, this.radius * 0.01);
    for (const m of this.marks) {
      const world = this.root.localToWorld(m.local.clone());
      const ndc = world.clone().project(this.camera);
      const hidden = !this.kept(world, eps) || ndc.z > 1 || Math.abs(ndc.x) > 1.02 || Math.abs(ndc.y) > 1.02;
      m.el.hidden = hidden;
      if (hidden) continue;
      const dir = world.clone().sub(this.camera.position);
      const dist = dir.length();
      this.ray.set(this.camera.position, dir.normalize());
      this.ray.far = dist - eps;
      const behind = this.ray
        .intersectObject(this.model, true)
        .some((hit) => hit.object.isMesh && this.kept(hit.point));
      m.el.toggleAttribute("data-behind", behind);
      m.el.style.transform = `translate(${((ndc.x + 1) / 2) * w}px, ${((1 - ndc.y) / 2) * h}px) translate(-50%, -50%)`;
    }
  }

  // Tints the picked part orange and every mesh in the filtered material blue.
  setHighlight(partName, materialName) {
    for (const [name, p] of this.parts) {
      for (const mesh of p.meshes) {
        const base = mesh.userData.origMat || mesh.material;
        const usesMaterial = materialName && [].concat(base).some((m) => m.name === materialName);
        const color = name === partName ? PICKED : usesMaterial ? MATERIAL : null;
        if (mesh.userData.origMat) {
          for (const m of [].concat(mesh.material)) m.dispose();
          mesh.material = mesh.userData.origMat;
          delete mesh.userData.origMat;
        }
        if (!color) continue;
        mesh.userData.origMat = mesh.material;
        const tinted = [].concat(mesh.material).map((m) => {
          const c = m.clone();
          c.clippingPlanes = this.clips;
          if (c.emissive) {
            c.emissive = color.clone();
            c.emissiveIntensity = 0.6;
            c.emissiveMap = null;
          }
          return c;
        });
        mesh.material = tinted.length === 1 ? tinted[0] : tinted;
      }
    }
    markDirty();
  }

  // The part and the point under a tap, the point in the file's own space; what the cut took
  // away is not hit.
  pick(clientX, clientY) {
    if (!this.model) return null;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    this.ray.far = Infinity;
    const hit = this.ray.intersectObject(this.model, true).find((h) => h.object.isMesh && this.kept(h.point));
    if (!hit) return null;
    const p = this.root.worldToLocal(hit.point.clone());
    return { part: hit.object.userData.part, point: [p.x, p.y, p.z].map((v) => Math.round(v * 1000) / 1000) };
  }

  visible() {
    return this.figure.offsetParent !== null && !this.figure.hidden;
  }

  render(view) {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    const pr = this.renderer.getPixelRatio();
    if (this.canvas.width !== Math.floor(w * pr) || this.canvas.height !== Math.floor(h * pr))
      this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.turntable.rotation.y = view.yaw;
    this.human.visible = view.human && !this.empty;
    this.human.position.set(view.humanX, 0, 0);
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const d = Math.max(view.halfH / t, view.halfW / (t * this.camera.aspect)) * 1.08 * view.zoom;
    // Near and far follow the distance: a fixed 0.01 m near plane left so little depth precision
    // at a house's distance that walls close together flickered.
    this.camera.near = Math.max(0.005, d * 0.02);
    this.camera.far = d * 4 + 60;
    this.camera.updateProjectionMatrix();
    const target = new THREE.Vector3(view.centerX, view.targetY, 0);
    this.camera.position.set(view.centerX, target.y + Math.sin(view.pitch) * d, Math.cos(view.pitch) * d);
    this.camera.lookAt(target);
    // The model's depth towards the camera at this turn, cut from the near side.
    const reach = this.halfX * Math.abs(Math.sin(view.yaw)) + this.halfZ * Math.abs(Math.cos(view.yaw));
    this.clipFront.constant = this.front > 0 ? reach - this.front * 2 * reach : 1e6;
    this.renderer.render(this.scene, this.camera);
    this.placeMarks();
  }
}

const viewers = { old: new Viewer($("#old-viewer")), new: new Viewer($("#new-viewer")) };

// Both views share one camera, so they turn and zoom together, at one scale.
function framing() {
  const list = Object.values(viewers).filter((v) => !v.empty && v.visible());
  let radius = 0.3;
  let height = 0.3;
  for (const v of list) {
    radius = Math.max(radius, v.radius);
    height = Math.max(height, v.height);
  }
  const humanX = -(radius + 0.45);
  const left = state.human ? humanX - 0.25 : -radius;
  const top = state.human ? Math.max(height, 1.8) : height;
  return {
    yaw: state.yaw,
    pitch: state.pitch,
    zoom: state.zoom,
    human: state.human,
    humanX,
    centerX: (left + radius) / 2,
    halfW: (radius - left) / 2,
    halfH: top / 2 + radius * Math.sin(state.pitch) * 0.5,
    targetY: top * 0.45,
  };
}

let last = performance.now();
let gesture = null;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state.turning && !gesture && !document.hidden) {
    state.yaw += dt * 0.45;
    dirty = true;
  }
  if (dirty) {
    dirty = false;
    const view = framing();
    for (const v of Object.values(viewers)) if (v.visible()) v.render(view);
  }
  requestAnimationFrame(frame);
}

// Drag turns and tilts both views; two fingers pinch to zoom; a tap that did not move picks a part.
const pointers = new Map();
function attachControls(viewer) {
  const c = viewer.canvas;
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  c.addEventListener("pointerdown", (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    c.setPointerCapture(e.pointerId);
    if (pointers.size === 1) gesture = { moved: 0, pinch: null };
    else if (pointers.size === 2 && gesture) {
      gesture.pinch = spread();
      gesture.moved += 10;
    }
  });
  c.addEventListener("pointermove", (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev || !gesture) return;
    const cur = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, cur);
    if (pointers.size === 1) {
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      gesture.moved += Math.abs(dx) + Math.abs(dy);
      state.yaw += dx * 0.01;
      state.pitch = THREE.MathUtils.clamp(state.pitch + dy * 0.006, -0.2, 1.45);
    } else if (pointers.size === 2) {
      const d = spread();
      if (gesture.pinch && d > 0) state.zoom = THREE.MathUtils.clamp((state.zoom * gesture.pinch) / d, 0.15, 4);
      gesture.pinch = d;
    }
    markDirty();
  });
  const end = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size > 0) {
      if (gesture) gesture.pinch = null;
      return;
    }
    const g = gesture;
    gesture = null;
    if (e.type === "pointerup" && g && g.moved < 6 && state.tab === "models") {
      const hit = viewer.pick(e.clientX, e.clientY);
      if (hit) addMark(viewer.side, hit);
    }
  };
  c.addEventListener("pointerup", end);
  c.addEventListener("pointercancel", end);
  c.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      state.zoom = THREE.MathUtils.clamp(state.zoom * Math.exp(e.deltaY * 0.001), 0.15, 4);
      markDirty();
    },
    { passive: false },
  );
}
attachControls(viewers.old);
attachControls(viewers.new);

// ---------------------------------------------------------------- thumbnails in the list

// One small renderer draws a picture of each new model as its row comes into view, one at a time
// and only while the views load nothing. Pictures are kept in the browser (IndexedDB) under the
// file's address and size, so a model is drawn again only when its file changed.
const thumbs = {
  db: null,
  queue: [],
  running: false,
  renderer: null,
  observer: null,
  urls: new Map(),

  open() {
    if (this.db) return this.db;
    this.db = new Promise((resolve) => {
      try {
        const req = indexedDB.open("model-catalogue", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("thumbs");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.db;
  },

  async get(key) {
    const db = await this.open();
    if (!db) return null;
    return new Promise((resolve) => {
      const req = db.transaction("thumbs").objectStore("thumbs").get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  },

  async put(key, blob) {
    const db = await this.open();
    if (!db) return;
    db.transaction("thumbs", "readwrite").objectStore("thumbs").put(blob, key);
  },

  watch(list) {
    this.observer?.disconnect();
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          this.observer.unobserve(e.target);
          this.show(e.target);
        }
      },
      { root: list, rootMargin: "120px" },
    );
    $$(".mc-thumb[data-url]", list).forEach((el) => this.observer.observe(el));
  },

  async show(el) {
    const key = el.dataset.key;
    if (this.urls.has(key)) return this.paint(el, this.urls.get(key));
    const blob = await this.get(key);
    if (blob) return this.paint(el, this.remember(key, blob));
    this.queue.push(el);
    this.run();
  },

  remember(key, blob) {
    const url = URL.createObjectURL(blob);
    this.urls.set(key, url);
    return url;
  },

  paint(el, url) {
    el.style.backgroundImage = `url("${url}")`;
    el.classList.add("has-picture");
  },

  async run() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length) {
      if (loading > 0) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      const el = this.queue.shift();
      const key = el.dataset.key;
      if (this.urls.has(key)) {
        this.paint(el, this.urls.get(key));
        continue;
      }
      try {
        const blob = await this.draw(el.dataset.url);
        if (blob) {
          this.put(key, blob);
          const url = this.remember(key, blob);
          $$(`.mc-thumb[data-key="${CSS.escape(key)}"]`).forEach((e) => this.paint(e, url));
        }
      } catch {
        el.classList.add("no-picture");
      }
    }
    this.running = false;
  },

  async draw(url) {
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(112, 112, false);
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.setClearColor(0x000000, 0);
      // A lost context is not brought back: the next picture makes a new renderer.
      this.renderer.domElement.addEventListener("webglcontextlost", () => {
        this.renderer = null;
      });
      this.scene = new THREE.Scene();
      addLights(this.scene);
      this.camera = new THREE.PerspectiveCamera(30, 1, 0.01, 500);
    }
    const gltf = await loader.loadAsync(url);
    const root = gltf.scene;
    const box = new THREE.Box3().setFromObject(root);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    root.position.sub(sphere.center);
    root.rotation.y = 0.6;
    this.scene.add(root);
    const d = (sphere.radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.02;
    this.camera.position.set(0, Math.sin(0.4) * d, Math.cos(0.4) * d);
    this.camera.lookAt(0, 0, 0);
    this.renderer.render(this.scene, this.camera);
    const blob = await new Promise((r) => this.renderer.domElement.toBlob(r, "image/png"));
    this.scene.remove(root);
    disposeTree(root);
    return blob;
  },
};

// ---------------------------------------------------------------- lists

const items = () => (state.tab === "props" ? state.props?.props || [] : state.cat?.models || []);
const currentModel = () => state.cat?.models.find((m) => m.id === state.modelId) || null;
const currentProp = () => state.props?.props.find((p) => p.id === state.propId) || null;
const current = () => (state.tab === "props" ? currentProp() : currentModel());
const modelMaterials = (m) => new Set(m.new?.summary?.materials || []);

function matches(item) {
  if (state.status && item.status !== state.status) return false;
  if (state.tab === "models" && state.material && !modelMaterials(item).has(state.material)) return false;
  if (!state.q) return true;
  const hay = `${item.name} ${item.id} ${item.group || ""} ${item.fn || ""}`.toLowerCase();
  return state.q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

const shownItems = () => items().filter(matches);

// ---------------------------------------------------------------- the gate, in plain words

// The gate (check_model.py) writes its findings for a 3D artist. Each one is read here into a
// short sentence for whoever approves the model, with how much it matters in the game:
//   seen:   likely seen in the game (a piece hanging in the air, too many triangles)
//   close:  seen only up close, or rarely
//   hidden: not seen in the game
// and where it is, as a point in the new GLB's space (the gate measures in Blender, Z up).
const GATE_LEVEL = {
  seen: { word: "Seen", mark: "warn", order: 0 },
  close: { word: "Close", mark: "planned", order: 1 },
  hidden: { word: "Hidden", mark: "ok", order: 2 },
};
const NUM = "(-?[\\d.]+|-?inf|nan)";
const fromBlender = (x, y, z) => [x, z, -y].map(Number);
const cmText = (n) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} cm`;

// where: the part's name, given only when the model has more than one part.
function gateFinding(text, where) {
  const inPart = (node) => (where ? ` in ${node}` : "");
  let m = text.match(
    new RegExp(
      `^floating: (\\d+) pieces?, (\\d+) triangles, in (.+) at \\(${NUM}, ${NUM}, ${NUM}\\), lowest ${NUM} m, ${NUM} cm from the nearest piece that stands$`,
    ),
  );
  if (m) {
    const [, , tris, node, x, y, z, lowest, gapText] = m;
    const gap = Number(gapText);
    const point = fromBlender(x, y, z);
    const what = Number(tris) <= 40 ? "A small piece" : "A piece";
    if (Number(lowest) < 0.03)
      return {
        level: "hidden",
        point,
        text: `${what}${inPart(node)} lies loose on the ground; it looks as if it stands.`,
      };
    if (!Number.isFinite(gap))
      return { level: "seen", point, text: `Nothing${inPart(node)} touches the ground: it hangs in the air.` };
    if (gap < 1) return { level: "hidden", point, text: `${what}${inPart(node)} is ${cmText(gap)} off the rest.` };
    if (gap < 5) return { level: "close", point, text: `${what}${inPart(node)} hangs ${cmText(gap)} off the rest.` };
    return {
      level: "seen",
      point,
      float: true,
      text: `${what}${inPart(node)} hangs in the air, ${cmText(gap)} from the rest.`,
    };
  }
  if ((m = text.match(/^floating: (\d+) groups in all, (\d+) pieces$/))) {
    return { level: "close", text: `${m[2]} loose pieces in all; only the farthest are listed.` };
  }
  if ((m = text.match(new RegExp(`^below ground: node (.+) reaches ${NUM} m under the ground$`)))) {
    const depth = Number(m[2]) * 100;
    return depth < 5
      ? { level: "hidden", text: `${where ? m[1] : "The model"} dips ${cmText(depth)} into the ground.` }
      : {
          level: "close",
          text: `${where ? m[1] : "The model"} goes ${cmText(depth)} under the ground: fine for a foundation or a hull in the water.`,
        };
  }
  if ((m = text.match(new RegExp(`^degenerate triangle in (.+) at \\(${NUM}, ${NUM}, ${NUM}\\)$`)))) {
    return {
      level: "close",
      point: fromBlender(m[2], m[3], m[4]),
      text: `A broken, paper-thin triangle${inPart(m[1])}: at worst a dark speck or a flicker.`,
    };
  }
  if ((m = text.match(/^degenerate triangles: (\d+) in all$/))) {
    return { level: "close", text: `${m[1]} broken, paper-thin triangles in all.` };
  }
  if ((m = text.match(/^triangles: (\d+) over the limit of (\d+)$/))) {
    return {
      level: "seen",
      text: `Too many triangles: ${num(Number(m[1]))}, the limit is ${num(Number(m[2]))}. It can slow the game on phones.`,
    };
  }
  return { level: "close", text };
}

// The findings that matter most first; the worst level of a model's check.
function gateFindings(c) {
  if (!c || c.error) return [];
  const where = (c.parts || 1) > 1;
  return (c.problems || [])
    .map((p, i) => ({ ...gateFinding(p, where), raw: p, i }))
    .sort((a, b) => GATE_LEVEL[a.level].order - GATE_LEVEL[b.level].order || a.i - b.i);
}

const worstLevel = (list) =>
  list.reduce((w, f) => (GATE_LEVEL[f.level].order < GATE_LEVEL[w].order ? f.level : w), "hidden");

// The list's mark: a warning only for what is seen in the game, and never on a model already
// approved (Final): the person has seen it and kept it.
function gateMark(m) {
  const c = m.check;
  if (!c || m.status === "final") return "";
  if (c.error || worstLevel(gateFindings(c)) === "seen") {
    return `<span class="mc-gate" data-mark="warn" title="The gate found something seen in the game">${icon("alert")}<span class="wb-visually-hidden">gate: look at it</span></span>`;
  }
  return `<span class="mc-gate" data-mark="ok" title="Nothing the gate found shows in the game">${icon("check")}<span class="wb-visually-hidden">gate passed</span></span>`;
}

function rowHtml(item) {
  const s = statusOf(item.status);
  const isModel = state.tab === "models";
  const tris = isModel ? item.new?.summary?.triangles : item.triangles;
  const url = isModel ? (item.new?.exists ? item.new.url : null) : item.glb;
  const key = url ? `${url}|${isModel ? item.new?.summary?.bytes : item.triangles}|${tris}` : "";
  const active = isModel ? item.id === state.modelId : item.id === state.propId;
  return `<div class="mc-row" role="option" id="row-${esc(item.id)}" data-id="${esc(item.id)}" data-status="${s.mark}" aria-selected="${active}">
    <span class="mc-thumb" ${url ? `data-url="${esc(url)}" data-key="${esc(key)}"` : ""} aria-hidden="true"></span>
    <span class="mc-row__name" title="${esc(item.name)}">${esc(item.name)}</span>
    <span class="mc-row__tris">${tris ? `${num(tris)}<span class="wb-visually-hidden"> triangles</span>` : ""}</span>
    <span class="mc-row__meta">
      <span class="mc-word" data-status="${s.mark}">${esc(s.word)}</span>
      ${isModel ? gateMark(item) : item.usedIn?.length ? `<span class="mc-used">in ${plural(item.usedIn.length, "model")}</span>` : ""}
      ${item.noteCount ? `<span class="wb-count" data-mark="warn" title="${plural(item.noteCount, "open note")}">${item.noteCount}</span><span class="wb-visually-hidden"> open notes</span>` : ""}
    </span>
  </div>`;
}

function renderList() {
  const list = $("#list");
  const all = items();
  const shown = shownItems();
  const isModel = state.tab === "models";
  list.setAttribute("aria-label", isModel ? "Models" : "Props");
  if (!shown.length) {
    list.innerHTML = `<div class="wb-empty mc-list-empty"><strong>${all.length ? `No ${isModel ? "model" : "prop"} matches.` : `No ${isModel ? "models" : "props"} listed yet.`}</strong>
      <p>${all.length ? "Clear the search and the filters to see every one." : isModel ? "Add models to the game's models.json." : "List the props in models.json or its props file."}</p>
      ${all.length ? `<button type="button" class="wb-btn" id="empty-clear"><span>Show every ${isModel ? "model" : "prop"}</span></button>` : ""}</div>`;
    $("#empty-clear")?.addEventListener("click", clearFilters);
  } else {
    // Group by what the game calls them (sea, home, decor), in the order they come.
    const groups = new Map();
    for (const it of shown) {
      const g = isModel ? it.group || "" : "";
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(it);
    }
    const many = groups.size > 1 || [...groups.keys()][0] !== "";
    list.innerHTML = [...groups.entries()]
      .map(
        ([g, rows]) => `<div class="mc-group" role="group" aria-label="${esc(g || "Other")}">
      ${many ? `<p class="mc-group__title">${esc(g || "Other")} <span>${rows.length}</span></p>` : ""}
      ${rows.map(rowHtml).join("")}</div>`,
      )
      .join("");
  }
  const activeId = isModel ? state.modelId : state.propId;
  list.setAttribute("aria-activedescendant", activeId && $(`#row-${CSS.escape(activeId)}`) ? `row-${activeId}` : "");
  $$(".mc-row", list).forEach((row) =>
    row.addEventListener("click", () => {
      openItem(row.dataset.id);
      if (narrow() && document.documentElement.dataset.left === "on") $('[data-wb-panel-toggle="left"]').click();
    }),
  );
  thumbs.watch(list);

  // "3 of 26" and Clear show only while a search or a filter is on.
  const filtered = state.q || state.status || (isModel && state.material);
  $("#search-info").hidden = !filtered;
  $("#shown").textContent = shown.length;
  $("#total").textContent = all.length;
}

// One chip a status, every status always there (a 0 shows nothing is in it), and All. A chip
// is a filter: the list, its arrows and [ ] keep to it.
function renderTally() {
  const all = items();
  const counts = {};
  for (const it of all) counts[it.status] = (counts[it.status] || 0) + 1;
  const chip = (
    id,
    word,
    mark,
    n,
  ) => `<button type="button" class="wb-chip mc-chip" data-s="${id}" ${mark ? `data-status="${mark}"` : ""}
    aria-pressed="${state.status === id}" ${!n && state.status !== id ? "disabled" : ""}>${esc(word)} <span class="wb-chip__count">${n}</span></button>`;
  $("#tally").innerHTML =
    chip("", "All", "", all.length) +
    STATUS_ORDER.map((id) => chip(id, STATUS[id].word, STATUS[id].mark, counts[id] || 0)).join("");
  $$("#tally button").forEach((b) =>
    b.addEventListener("click", () => {
      state.status = b.dataset.s;
      refreshList();
    }),
  );
}

function renderMaterialPick() {
  const box = $("#material-pick");
  box.hidden = state.tab !== "models";
  if (box.hidden) return;
  const uses = new Map();
  for (const m of state.cat.models) for (const mat of modelMaterials(m)) uses.set(mat, (uses.get(mat) || 0) + 1);
  const rows = [...uses.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const sel = $("#material");
  const button = sel.querySelector("button");
  sel.innerHTML = "";
  if (button) sel.appendChild(button);
  sel.insertAdjacentHTML(
    "beforeend",
    `<option value="">Any material</option>${rows.map(([name, n]) => `<option value="${esc(name)}">${esc(name)} (${n})</option>`).join("")}`,
  );
  sel.value = state.material;
}

function refreshList() {
  renderTally();
  renderList();
  writeHash();
  applyHighlight();
  if (state.tab === "models") renderDetails();
}

function clearFilters() {
  state.q = "";
  state.status = "";
  state.material = "";
  $("#q").value = "";
  $("#material").value = "";
  refreshList();
}

function stepItem(delta) {
  const list = shownItems();
  if (!list.length) return;
  const id = state.tab === "props" ? state.propId : state.modelId;
  const i = list.findIndex((it) => it.id === id);
  const next = list[(i + delta + list.length) % list.length];
  openItem(next.id);
  $(`#row-${CSS.escape(next.id)}`)?.scrollIntoView({ block: "nearest" });
}

// ---------------------------------------------------------------- opening a model or a prop

function oldScaleOf(m) {
  if (typeof m.oldScale === "number") return m.oldScale;
  const so = m.old?.summary?.size;
  const sn = m.new?.summary?.size;
  if (!so || !sn) return 1;
  const a = Math.max(...so);
  const b = Math.max(...sn);
  return a > 0 ? b / a : 1;
}

function footHtml(side, entry) {
  if (!entry || !entry.exists) return "";
  const s = entry.summary;
  if (!s || s.error) return `<span class="mc-bad">${esc(s?.error || "Cannot read the file")}</span>`;
  return `<b>${num(s.triangles)}</b>${NBSP}triangles · ${plural(s.parts?.length || 0, "part")} · ${size3(s.size)}`;
}

function missingHtml(side, m) {
  const entry = m[side];
  if (!entry) {
    return side === "old"
      ? `<strong>No old model.</strong><p>This model is new: there is nothing to compare it with.</p>`
      : `<strong>No new model yet.</strong><p>Build it with its script, then reload.</p>`;
  }
  return `<strong>The ${side} file is missing.</strong><p><code>${esc(entry.path)}</code>${side === "old" && entry.from && state.cat.host === "local" ? ". Start the server again to write it from git." : ""}</p>`;
}

async function loadSide(side, m, scale) {
  const v = viewers[side];
  const entry = m[side];
  $(`#${side}-foot`).innerHTML = footHtml(side, entry);
  if (!entry || !entry.exists) {
    await v.load(null);
    v.message(missingHtml(side, m));
    return;
  }
  try {
    await v.load(entry.url, scale);
  } catch (err) {
    v.message(`<strong>The ${side} model did not load.</strong><p>${esc(err.message)}</p>`);
  }
}

function setStageTitle(item) {
  $("#model-name").textContent = item ? item.name : state.tab === "props" ? "No prop" : "No model";
  const pill = $("#model-pill");
  pill.hidden = !item;
  if (item) {
    const s = statusOf(item.status);
    pill.dataset.status = s.mark;
    pill.textContent = s.word;
  }
  for (const sel of ["#notes-toggle-count", "#open-notes-count"]) {
    const count = $(sel);
    count.hidden = !item?.noteCount;
    count.textContent = item?.noteCount || "";
  }
}

async function openModel(id, part = null) {
  const m = state.cat.models.find((x) => x.id === id);
  if (!m) return;
  state.modelId = id;
  state.selected = null;
  state.editing = null;
  state.doc = null;
  state.pending = null;
  state.focus = null;
  state.gateSpot = null;
  renderMarks();
  setStageTitle(m);
  renderList();
  writeHash();
  renderDetails();
  const scale = oldScaleOf(m);
  $("#old-sub").textContent =
    m.old?.exists && Math.abs(scale - 1) > 0.02
      ? `shown ${scale.toFixed(2)} times ${scale > 1 ? "larger" : "smaller"}, to the new size`
      : "";
  $("#new-sub").textContent = "";
  $("#new-label").textContent = "New";
  const notes = api(`/api/model/${encodeURIComponent(id)}/notes`)
    .then((d) => {
      if (state.modelId === id && state.tab === "models") {
        state.doc = d;
        renderDetails();
        renderMarks();
      }
    })
    .catch(failed("The notes did not load"));
  await Promise.all([loadSide("old", m, scale), loadSide("new", m, 1), notes]);
  if (state.modelId !== id || state.tab !== "models") return;
  if (part) selectPart(part);
  else applyHighlight();
  renderDetails();
}

async function openProp(id) {
  const p = state.props.props.find((x) => x.id === id);
  if (!p) return;
  state.propId = id;
  state.doc = null;
  state.editing = null;
  renderMarks();
  setStageTitle(p);
  renderList();
  writeHash();
  renderDetails();
  $("#new-label").textContent = "Prop";
  $("#new-sub").textContent = p.fn ? `props.${p.fn}()` : "";
  $("#new-foot").innerHTML = p.triangles
    ? `<b>${num(p.triangles)}</b>${NBSP}triangles${p.size ? ` · ${size3(p.size)}` : ""}`
    : "";
  const notes = api(`/api/prop/${encodeURIComponent(id)}/notes`)
    .then((d) => {
      if (state.propId === id && state.tab === "props") {
        state.doc = d;
        renderDetails();
      }
    })
    .catch(failed("The notes did not load"));
  viewers.old.clear();
  if (p.glb) {
    await viewers.new
      .load(p.glb, 1)
      .catch((err) => viewers.new.message(`<strong>The prop did not load.</strong><p>${esc(err.message)}</p>`));
  } else {
    await viewers.new.load(null);
    viewers.new.message(
      `<strong>No file for this prop.</strong><p>It is drawn in code${p.fn ? ` by <code>props.${esc(p.fn)}()</code>` : ""} inside the models that use it. Open one of them to see it.</p>`,
    );
  }
  await notes;
}

function openItem(id) {
  return state.tab === "props" ? openProp(id) : openModel(id);
}

// ---------------------------------------------------------------- the details panel

function noteHtml(n) {
  const no = !n.no
    ? ""
    : n.marks?.length
      ? `<button type="button" class="mc-note-no" data-show="${n.no}" title="Show ${n.marks.length === 1 ? "its mark" : "its marks"} on the model">${n.no}</button>`
      : `<span class="mc-note-no" data-plain title="Note ${n.no}">${n.no}</span>`;
  const part = n.part
    ? `<button type="button" class="mc-part-chip" data-side="${esc(n.side || "new")}" data-part="${esc(n.part)}" title="Pick this part">${n.side === "old" ? "old: " : ""}${esc(n.part)}</button>`
    : "";
  const editing = state.editing === n.id;
  return `<li class="mc-note${n.done ? " is-done" : ""}${state.focus && n.no === state.focus ? " is-focus" : ""}" data-id="${esc(n.id)}" data-no="${n.no || ""}">
    <label class="mc-note__done" title="${n.done ? "Open it again" : "Mark it done"}"><input type="checkbox" class="done" ${n.done ? "checked" : ""}><span class="wb-visually-hidden">Done</span></label>
    <div class="mc-note__body">
      ${
        editing
          ? `<textarea class="wb-input mc-note__edit" rows="3" aria-label="The note's text">${esc(n.text)}</textarea>
           <div class="wb-btn-row"><button type="button" class="wb-btn wb-btn--primary save"><span>Save</span></button><button type="button" class="wb-btn cancel"><span>Cancel</span></button></div>`
          : `<p class="mc-note__text">${no}${part}${esc(n.text)}</p>`
      }
      <p class="mc-note__meta">${esc(n.author)} · ${esc(formatMoment(n.created))}${n.done && n.doneAt ? ` · done ${esc(formatMoment(n.doneAt))}` : ""}${n.no ? ` · <button type="button" class="mc-text-btn copy-link">Copy link</button>` : ""}</p>
    </div>
    <div class="mc-note__actions">
      ${editing ? "" : `<button type="button" class="wb-btn wb-btn--icon edit" aria-label="Edit the note" title="Edit the note">${icon("pencil")}</button>`}
      <button type="button" class="wb-btn wb-btn--icon mc-danger del" aria-label="Delete the note" title="Delete the note">${icon("close")}</button>
    </div>
  </li>`;
}

function statusPickHtml(item, kind) {
  const changed = state.doc?.statusChanged;
  return `<section class="mc-sec">
    <div class="mc-sec__head"><h3 id="status-title">Status</h3>${changed ? `<span class="wb-stamp">changed ${esc(formatMoment(changed))}</span>` : ""}</div>
    <div class="mc-status-pick" role="radiogroup" aria-labelledby="status-title">
      ${STATUS_ORDER.map((id) => `<label class="mc-status-opt" data-status="${STATUS[id].mark}"><input type="radio" name="status" value="${id}" ${item.status === id ? "checked" : ""}><span>${STATUS[id].word}</span></label>`).join("")}
    </div>
    <p class="mc-why">${esc(statusOf(item.status).why)}${kind === "model" && item.status !== "final" ? " Pick <b>Final</b> to approve it." : ""}</p>
  </section>`;
}

function notesHtml(kind) {
  const doc = state.doc;
  const sel = kind === "model" ? state.selected : null;
  const pend = kind === "model" && state.pending?.points.length ? state.pending : null;
  const open = doc ? doc.notes.filter((n) => !n.done) : [];
  const done = doc ? doc.notes.filter((n) => n.done) : [];
  return `<section class="mc-sec" id="notes-sec">
    <div class="mc-sec__head"><h3>Notes ${open.length ? `<span class="wb-count" data-mark="warn">${open.length}</span>` : ""}</h3></div>
    <form class="mc-compose" id="compose">
      <label class="wb-visually-hidden" for="note-text">A new note</label>
      <textarea class="wb-input" id="note-text" rows="3" placeholder="What should the next pass change? For example: the posts look too thin next to the old pier."></textarea>
      <div class="mc-compose__row">
        ${
          pend
            ? `<span class="mc-pending"><span class="mc-spot" data-pending aria-hidden="true">${nextNoteNo()}</span>${plural(pend.points.length, "mark")} on the ${pend.side} model <button type="button" class="mc-text-btn" id="clear-marks">Clear</button></span>`
            : sel
              ? `<label class="wb-check mc-pin"><input type="checkbox" id="pin" checked> Pin to <b>${esc(sel.side === "old" ? "old: " : "")}${esc(sel.name)}</b></label>`
              : `<span class="mc-hint-line">${kind === "model" ? "Tap the model to mark the spot." : ""}</span>`
        }
        <button type="submit" class="wb-btn wb-btn--primary" id="add-note"><span>Add note</span></button>
      </div>
    </form>
    ${
      doc === null
        ? `<p class="mc-muted"><span class="wb-spinner" aria-hidden="true"></span> Loading the notes</p>`
        : open.length
          ? `<ul class="mc-notes">${open.map(noteHtml).join("")}</ul>`
          : `<p class="mc-muted">${done.length ? "Every note is done." : "No notes yet."}</p>`
    }
    ${done.length ? `<details class="wb-disclosure mc-done"><summary>Done<span class="wb-count">${done.length}</span></summary><div class="wb-disclosure__body"><ul class="mc-notes">${done.map(noteHtml).join("")}</ul></div></details>` : ""}
  </section>`;
}

function delta(a, b) {
  if (a == null || b == null) return "";
  const d = b - a;
  if (!d) return `<span class="mc-muted">same</span>`;
  const pct = a ? ` (${d > 0 ? "+" : ""}${Math.round((d / a) * 100)}%)` : "";
  return `<span class="${d > 0 ? "mc-up" : "mc-down"}">${d > 0 ? "+" : ""}${num(d)}${pct}</span>`;
}

function numbersHtml(m) {
  const so = m.old?.summary;
  const sn = m.new?.summary;
  const kb = (s) => (s?.bytes ? Math.round(s.bytes / 1024) : null);
  const row = (label, a, b, change = true) =>
    `<tr><th scope="row">${label}</th><td class="wb-num">${num(a)}</td><td class="wb-num">${num(b)}</td><td class="wb-num">${change ? delta(a, b) : ""}</td></tr>`;
  return `<section class="mc-sec">
    <div class="mc-sec__head"><h3>Old and new</h3></div>
    <div class="wb-table-scroll"><table class="wb-table mc-numbers">
      <thead><tr><th></th><th class="wb-num">Old</th><th class="wb-num">New</th><th class="wb-num">Change</th></tr></thead>
      <tbody>
        ${row("Triangles", so?.triangles, sn?.triangles)}
        ${row("Parts", so?.parts?.length, sn?.parts?.length)}
        ${row("Materials", so?.materials?.length, sn?.materials?.length, false)}
        ${row("File, KB", kb(so), kb(sn))}
      </tbody>
    </table></div>
    ${sn?.size ? `<p class="mc-muted mc-small">New size ${esc(size3(sn.size))}</p>` : ""}
  </section>`;
}

function gateHtml(m) {
  const c = m.check;
  let pill;
  let body;
  if (!c) {
    pill = `<span class="wb-pill" data-status="none">Not checked</span>`;
    body = `<p class="mc-muted">${state.cat.canCheck ? "Run the gate to check the new file." : "The gate runs on the computer that builds the models; its answer comes here with the model."}</p>`;
  } else if (c.error) {
    pill = `<span class="wb-pill" data-status="fail">Cannot read</span>`;
    body = `<p class="mc-bad">${esc(c.error)}</p>`;
  } else {
    const found = gateFindings(c);
    const seen = found.filter((f) => f.level === "seen");
    const rest = found.filter((f) => f.level !== "seen");
    const final = m.status === "final";
    pill = !seen.length
      ? `<span class="wb-pill" data-status="ok">${found.length ? "Nothing seen" : "Passed"}</span>`
      : final
        ? `<span class="wb-pill" data-status="none">Approved</span>`
        : `<span class="wb-pill" data-status="warn">${seen.length} to check</span>`;
    const floats = seen.some((f) => f.float)
      ? ` Fine if ${seen.length === 1 ? "it is" : "they are"} meant to float (smoke, a flame, a light).`
      : "";
    const lead = !found.length
      ? "The new file passed: no loose pieces, nothing under the ground, no broken triangles."
      : !seen.length
        ? "Nothing that shows in the game."
        : `${seen.length === 1 ? "One thing" : `${seen.length} things`} may show in the game.${floats} Tap Show to see ${seen.length === 1 ? "where" : "each"}.${final ? " You approved the model: send it back only if one bothers you." : ""}`;
    const row = (f) => `<li class="mc-finding" data-level="${f.level}">
        <span class="mc-finding__level" data-status="${GATE_LEVEL[f.level].mark}">${GATE_LEVEL[f.level].word}</span>
        <span class="mc-finding__text">${esc(f.text)}</span>
        ${f.point ? `<button type="button" class="mc-text-btn mc-finding__show" data-point="${f.point.join(",")}" aria-pressed="${state.gateSpot?.join(",") === f.point.join(",")}">Show</button>` : ""}
      </li>`;
    const list = (items) => `<ul class="mc-findings">${items.map(row).join("")}</ul>`;
    body = `<p class="mc-why">${lead}</p>
      ${seen.length ? list(seen) : ""}
      ${
        rest.length && seen.length
          ? `<details class="wb-disclosure mc-gate-more"><summary>${plural(rest.length, "small thing")}, seen only up close or not at all</summary><div class="wb-disclosure__body">${list(rest)}</div></details>`
          : rest.length
            ? list(rest)
            : ""
      }
      <details class="wb-disclosure mc-gate-raw">
        <summary>For the 3D artist</summary>
        <div class="wb-disclosure__body">
          ${found.length ? `<ul class="mc-problems">${c.problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}
          <dl class="wb-facts mc-facts">
            <dt>Triangles</dt><dd>${num(c.triangles)}</dd>
            <dt>Parts</dt><dd>${num(c.parts)}</dd>
            <dt>Islands</dt><dd>${num(c.islands)}</dd>
            <dt>Materials</dt><dd>${num(c.materials)}</dd>
          </dl>
          <p class="mc-muted mc-small">Checked ${esc(formatMoment(c.checkedAt))}. Points are in Blender's space (Z up).</p>
        </div>
      </details>`;
  }
  return `<section class="mc-sec" id="gate-sec">
    <div class="mc-sec__head"><h3>Gate</h3>${pill}</div>
    ${body}
    ${state.cat.canCheck ? `<button type="button" class="wb-btn" data-tint="amber" id="run-gate"><span>Run the gate</span></button>` : ""}
  </section>`;
}

function partsHtml() {
  const v = viewers.new;
  const rows = [...v.parts.entries()].sort((a, b) => b[1].triangles - a[1].triangles);
  if (!rows.length) return "";
  const sel = state.selected;
  return `<details class="wb-disclosure mc-sec" ${sel ? "open" : ""}>
    <summary>Parts<span class="wb-count">${rows.length}</span><span class="wb-disclosure__summary">${sel ? esc(sel.name) : "of the new model"}</span></summary>
    <div class="wb-disclosure__body">
      ${sel ? partCardHtml(sel) : ""}
      <ul class="mc-pick-list">${rows.map(([name, p]) => `<li><button type="button" data-part="${esc(name)}" aria-pressed="${sel?.side === "new" && sel.name === name}"><span>${esc(name)}<small>${esc([...p.materials].join(", "))}</small></span><span class="wb-num">${num(p.triangles)}</span></button></li>`).join("")}</ul>
    </div>
  </details>`;
}

function partCardHtml(sel) {
  const p = viewers[sel.side].parts.get(sel.name);
  return `<div class="mc-part-card">
    <div class="mc-part-card__head"><b>${esc(sel.name)}</b><span class="mc-muted">${sel.side} model</span>
      <button type="button" class="wb-close" id="unpick" aria-label="Let go of the part" title="Let go of the part">${icon("close")}</button></div>
    <p class="mc-muted mc-small">${p ? `${plural(p.triangles, "triangle")} · ${esc([...p.materials].join(", "))}` : ""}</p>
  </div>`;
}

function materialsHtml(m) {
  const mats = [...modelMaterials(m)];
  if (!mats.length) return "";
  const uses = (name) => state.cat.models.filter((x) => modelMaterials(x).has(name)).length;
  return `<details class="wb-disclosure mc-sec" ${state.material ? "open" : ""}>
    <summary>Materials<span class="wb-count">${mats.length}</span><span class="wb-disclosure__summary">${state.material ? `showing ${esc(state.material)}` : "tap one to light it"}</span></summary>
    <div class="wb-disclosure__body">
      <ul class="mc-pick-list">${mats.map((name) => `<li><button type="button" data-material="${esc(name)}" aria-pressed="${state.material === name}"><span>${esc(name)}</span><span class="mc-muted">in ${plural(uses(name), "model")}</span></button></li>`).join("")}</ul>
      <p class="mc-muted mc-small">A lit material also filters the list to the models that use it.</p>
    </div>
  </details>`;
}

function filesHtml(m) {
  const link = m.script
    ? `<a href="${esc(m.scriptUrl || `/script/${encodeURIComponent(m.id)}`)}" target="_blank" rel="noopener">${esc(m.script)}</a>`
    : "none";
  return `<details class="wb-disclosure mc-sec">
    <summary>Files</summary>
    <div class="wb-disclosure__body">
      <dl class="wb-facts mc-facts mc-paths">
        <dt>Script</dt><dd>${link}</dd>
        <dt>New</dt><dd><code>${esc(m.new?.path || "none")}</code></dd>
        <dt>Old</dt><dd><code>${esc(m.old?.path || "none")}</code>${m.old?.from ? ` <span class="mc-muted">from <code>${esc(m.old.from)}</code></span>` : ""}</dd>
        ${m.checkPath ? `<dt>Gate</dt><dd><code>${esc(m.checkPath)}</code></dd>` : ""}
      </dl>
    </div>
  </details>`;
}

function propFactsHtml(p) {
  const name = (id) => state.cat.models.find((m) => m.id === id)?.name || id;
  return `<section class="mc-sec">
    <div class="mc-sec__head"><h3>About it</h3></div>
    ${p.description ? `<p>${esc(p.description)}</p>` : ""}
    <dl class="wb-facts mc-facts">
      <dt>Triangles</dt><dd>${num(p.triangles) || "not counted"}</dd>
      <dt>Size</dt><dd>${esc(size3(p.size)) || "not measured"}</dd>
      <dt>Materials</dt><dd>${esc((p.materials || []).join(", ") || "none listed")}</dd>
      <dt>Function</dt><dd>${p.fn ? `<code>props.${esc(p.fn)}()</code>` : "none"}</dd>
    </dl>
    <h4 class="mc-subhead">Used in</h4>
    ${p.usedIn.length ? `<div class="mc-used-in">${p.usedIn.map((u) => `<button type="button" class="mc-model-chip" data-model="${esc(u)}">${esc(name(u))}</button>`).join("")}</div>` : `<p class="mc-muted">No model uses it yet.</p>`}
  </section>`;
}

function renderDetails() {
  const box = $("#details");
  const item = current();
  const keep = $("#note-text")?.value || "";
  const focusCompose = document.activeElement?.id === "note-text";
  if (!item) {
    box.innerHTML = `<div class="wb-empty"><strong>Nothing open.</strong><p>Pick ${state.tab === "props" ? "a prop" : "a model"} in the list.</p></div>`;
    return;
  }
  const kind = state.tab === "props" ? "prop" : "model";
  box.innerHTML =
    kind === "model"
      ? statusPickHtml(item, kind) +
        notesHtml(kind) +
        numbersHtml(item) +
        gateHtml(item) +
        partsHtml() +
        materialsHtml(item) +
        filesHtml(item)
      : statusPickHtml(item, kind) + notesHtml(kind) + propFactsHtml(item);
  const text = $("#note-text");
  text.value = keep;
  if (focusCompose) text.focus();
  wireDetails(item, kind);
}

function wireDetails(item, kind) {
  const base = `/api/${kind}/${encodeURIComponent(item.id)}`;
  const box = $("#details");
  const applyDoc = (doc) => {
    state.doc = doc;
    item.status = doc.status;
    item.noteCount = doc.notes.filter((n) => !n.done).length;
    setStageTitle(item);
    renderTally();
    renderList();
    renderDetails();
    renderTabCounts();
    renderMarks();
  };

  $$('input[name="status"]', box).forEach((r) =>
    r.addEventListener("change", async () => {
      const was = item.status;
      try {
        const doc = await api(`${base}/status`, { method: "PUT", body: { status: r.value } });
        applyDoc(doc);
        showToast(`${item.name}: ${statusOf(doc.status).word.toLowerCase()}.`, { kind: "ok" });
      } catch (err) {
        item.status = was;
        renderDetails();
        failed("The status was not saved")(err);
      }
    }),
  );

  const compose = $("#compose", box);
  const add = async (e) => {
    e?.preventDefault();
    const text = $("#note-text").value.trim();
    if (!text) {
      $("#note-text").focus();
      showToast("Write the note first.", { kind: "warn" });
      return;
    }
    const pend = kind === "model" && state.pending?.points.length ? state.pending : null;
    const sel = pend
      ? { side: pend.side, name: pend.part }
      : kind === "model" && $("#pin")?.checked
        ? state.selected
        : null;
    const body = { text, author: state.author, part: sel?.name || null, side: sel?.side || null };
    if (pend)
      Object.assign(body, {
        marks: pend.points,
        view: { yaw: state.yaw, pitch: state.pitch, zoom: state.zoom, cut: state.cut, front: state.front },
      });
    const button = $("#add-note");
    button.disabled = true;
    try {
      const doc = await api(`${base}/notes`, { method: "POST", body });
      $("#note-text").value = "";
      if (pend) state.pending = null;
      applyDoc(doc);
      showToast("Note added.", { kind: "ok" });
    } catch (err) {
      failed("The note was not added")(err);
    } finally {
      button.disabled = false;
    }
  };
  compose.addEventListener("submit", add);
  $("#clear-marks")?.addEventListener("click", () => {
    state.pending = null;
    renderMarks();
    renderDetails();
  });
  $("#note-text").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) add(e);
  });

  $$(".mc-note", box).forEach((el) => {
    const id = el.dataset.id;
    el.querySelector(".done").addEventListener("change", async (e) => {
      try {
        applyDoc(
          await api(`${base}/notes/${encodeURIComponent(id)}`, { method: "PATCH", body: { done: e.target.checked } }),
        );
      } catch (err) {
        e.target.checked = !e.target.checked;
        failed("The note was not changed")(err);
      }
    });
    el.querySelector(".del").addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "Delete this note?",
        body: "It goes for good. Mark it done instead to keep it in the list of done notes.",
        confirm: "Delete",
        danger: true,
      });
      if (!ok) return;
      try {
        applyDoc(await api(`${base}/notes/${encodeURIComponent(id)}`, { method: "DELETE" }));
        showToast("Note deleted.", { kind: "ok" });
      } catch (err) {
        failed("The note was not deleted")(err);
      }
    });
    el.querySelector(".edit")?.addEventListener("click", () => {
      state.editing = id;
      renderDetails();
      $(".mc-note__edit")?.focus();
    });
    el.querySelector(".cancel")?.addEventListener("click", () => {
      state.editing = null;
      renderDetails();
    });
    el.querySelector(".save")?.addEventListener("click", async () => {
      const text = el.querySelector(".mc-note__edit").value.trim();
      if (!text) return showToast("A note cannot be empty. Delete it instead.", { kind: "warn" });
      try {
        state.editing = null;
        applyDoc(await api(`${base}/notes/${encodeURIComponent(id)}`, { method: "PATCH", body: { text } }));
      } catch (err) {
        state.editing = id;
        failed("The note was not saved")(err);
      }
    });
    el.querySelector(".mc-part-chip")?.addEventListener("click", (e) =>
      selectPart({ side: e.currentTarget.dataset.side, name: e.currentTarget.dataset.part }),
    );
    el.querySelector("[data-show]")?.addEventListener("click", (e) =>
      showNote(Number(e.currentTarget.dataset.show), { camera: true }),
    );
    el.querySelector(".copy-link")?.addEventListener("click", async () => {
      const no = Number(el.dataset.no);
      const url = `${location.origin}${location.pathname}#${kind}=${encodeURIComponent(item.id)}${kind === "prop" ? "&tab=props" : ""}&note=${no}`;
      try {
        await navigator.clipboard.writeText(url);
        showToast(`Link to note ${no} copied. Paste it in the chat.`, { kind: "ok" });
      } catch {
        showToast(url, { kind: "info", timeout: 12000 });
      }
    });
  });

  if (kind === "model") {
    $("#run-gate")?.addEventListener("click", async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      b.querySelector("span").textContent = "Running the gate";
      try {
        const r = await api(`${base}/check`, { method: "POST" });
        item.check = r.check;
        const n = r.check?.problems?.length || 0;
        showToast(n ? `The gate found ${plural(n, "problem")}.` : "The gate passed.", { kind: n ? "warn" : "ok" });
      } catch (err) {
        failed("The gate did not run")(err);
      }
      renderDetails();
      renderList();
    });
    $$(".mc-finding__show", box).forEach((b) =>
      b.addEventListener("click", () => {
        const p = b.dataset.point.split(",").map(Number);
        const same = state.gateSpot?.join(",") === p.join(",");
        state.gateSpot = same ? null : p;
        if (!same) {
          setTurning(false);
          if (state.view === "old") $('#view input[value="both"]').click();
          if (narrow() && document.documentElement.dataset.right === "on") $('[data-wb-panel-toggle="right"]').click();
        }
        renderMarks();
        renderDetails();
      }),
    );
    $("#unpick")?.addEventListener("click", () => selectPart(null));
    $$("[data-part]", box).forEach(
      (b) =>
        b.tagName === "BUTTON" &&
        !b.classList.contains("mc-part-chip") &&
        b.addEventListener("click", () => selectPart({ side: "new", name: b.dataset.part })),
    );
    $$("[data-material]", box).forEach((b) =>
      b.addEventListener("click", () => setMaterial(state.material === b.dataset.material ? "" : b.dataset.material)),
    );
  } else {
    $$("[data-model]", box).forEach((b) =>
      b.addEventListener("click", () => {
        state.modelId = b.dataset.model;
        showTab("models");
      }),
    );
  }
}

function renderTabCounts() {
  const open = (list) => (list || []).reduce((n, it) => n + (it.noteCount || 0), 0);
  for (const [tab, list] of [
    ["models", state.cat?.models],
    ["props", state.props?.props],
  ]) {
    const el = $(`#tab-count-${tab}`);
    const n = open(list);
    el.hidden = !n;
    el.textContent = n || "";
    el.title = n ? plural(n, "open note") : "";
  }
}

function applyHighlight() {
  for (const side of ["old", "new"]) {
    viewers[side].setHighlight(
      state.selected?.side === side ? state.selected.name : null,
      state.tab === "models" ? state.material : "",
    );
  }
}

function selectPart(sel) {
  state.selected = sel && viewers[sel.side]?.parts.has(sel.name) ? sel : null;
  applyHighlight();
  writeHash();
  renderDetails();
  if (state.selected && narrow() && document.documentElement.dataset.right !== "on") {
    showToast(`Picked ${state.selected.name}. Open the notes to pin a note to it.`, { kind: "info" });
  }
}

// ---------------------------------------------------------------- marks and the cut

const nextNoteNo = () => (state.doc?.notes || []).reduce((m, n) => Math.max(m, n.no || 0), 0) + 1;

function renderMarks() {
  for (const side of ["old", "new"]) {
    const list = [];
    if (state.tab === "models" && state.doc) {
      for (const n of state.doc.notes) {
        if (!n.marks?.length || (n.side || "new") !== side || (n.done && n.no !== state.focus)) continue;
        list.push({ no: n.no, label: String(n.no), points: n.marks, active: n.no === state.focus });
      }
    }
    if (state.tab === "models" && state.pending?.side === side)
      list.push({ pending: true, label: String(nextNoteNo()), points: state.pending.points });
    if (state.tab === "models" && side === "new" && state.gateSpot)
      list.push({ gate: true, label: "!", points: [state.gateSpot] });
    viewers[side].setMarks(list);
  }
}

// A tap on the model marks the spot for the next note; marks on the other model start again.
function addMark(side, hit) {
  let p = state.pending;
  if (!p || p.side !== side) p = state.pending = { side, part: hit.part, points: [] };
  if (p.points.length >= MAX_MARKS) {
    showToast(`A note takes up to ${MAX_MARKS} marks.`, { kind: "warn" });
    return;
  }
  p.points.push(hit.point);
  state.focus = null;
  renderMarks();
  renderDetails();
  writeHash();
  if (narrow() && document.documentElement.dataset.right !== "on" && p.points.length === 1) {
    showToast("Marked. Tap more spots if you like, then Notes to say what is wrong there.", { kind: "info" });
  } else if (!narrow()) $("#note-text")?.focus({ preventScroll: true });
}

function tapMark(side, el) {
  if (el.hasAttribute("data-gate")) {
    state.gateSpot = null;
    renderMarks();
    renderDetails();
    return;
  }
  if (el.hasAttribute("data-pending")) {
    state.pending?.points.splice(Number(el.dataset.index), 1);
    if (!state.pending?.points.length) state.pending = null;
    renderMarks();
    renderDetails();
    return;
  }
  showNote(Number(el.dataset.no), { reveal: true });
}

// Shows a note's marks: with `camera`, from where they were made (and the cut then); with
// `reveal`, its place in the notes.
function showNote(no, { camera = false, reveal = false } = {}) {
  const n = state.doc?.notes.find((x) => x.no === no);
  if (!n) {
    showToast(`This model has no note ${no}.`, { kind: "warn" });
    return;
  }
  state.focus = no;
  if (camera && n.marks?.length) {
    if (n.view) {
      state.yaw = n.view.yaw;
      state.pitch = n.view.pitch;
      state.zoom = n.view.zoom;
      state.front = n.view.front ?? 0;
      setCut(n.view.cut ?? 1);
    }
    setTurning(false);
    const side = n.side || "new";
    if (state.view !== "both" && state.view !== side) $('#view input[value="both"]').click();
    if (narrow() && document.documentElement.dataset.right === "on") $('[data-wb-panel-toggle="right"]').click();
  }
  renderMarks();
  renderDetails();
  writeHash();
  markDirty();
  if (reveal) {
    if (narrow() && document.documentElement.dataset.right !== "on") $('[data-wb-panel-toggle="right"]').click();
    const li = $(`.mc-note[data-no="${no}"]`);
    li?.closest("details")?.setAttribute("open", "");
    li?.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}

function applyCuts(write) {
  for (const viewer of Object.values(viewers)) viewer.setCut(state.cut, state.front);
  $$(".mc-cut__range").forEach((r) => {
    r.value = String(state.cut);
  });
  $$(".mc-front__range").forEach((r) => {
    r.value = String(state.front);
  });
  $(".mc-app").dataset.cut = state.cut < 1 ? "on" : "off";
  $(".mc-app").dataset.front = state.front > 0 ? "on" : "off";
  if (write) writeHash();
}

function setCut(share, { write = false } = {}) {
  const v = Number(share);
  state.cut = v > 0 && v < 0.995 ? Math.max(0.05, v) : 1;
  applyCuts(write);
}

// The side cut: 0 draws the whole model, 0.5 takes away the half facing the camera.
function setFront(share, { write = false } = {}) {
  const v = Number(share);
  state.front = v > 0.005 ? Math.min(0.95, v) : 0;
  applyCuts(write);
}

function setMaterial(name) {
  state.material = name;
  $("#material").value = name;
  refreshList();
}

// ---------------------------------------------------------------- tabs and the shell

async function showTab(tab) {
  // Another tab starts with no status filter; the first one keeps the address's.
  if (state.tab !== tab) state.status = "";
  state.tab = tab;
  state.selected = null;
  document.querySelector(".mc-app").dataset.tab = tab;
  $$(".mc-tabs a").forEach((a) => a.setAttribute("aria-current", a.dataset.tab === tab ? "page" : "false"));
  $("#q").placeholder = tab === "props" ? "Find a prop" : "Find a model";
  $("#q").setAttribute(
    "aria-label",
    tab === "props" ? "Find a prop by name or function" : "Find a model by name, id or group",
  );
  $("#pair").dataset.view = tab === "props" ? "prop" : state.view;
  $("#hint").textContent =
    tab === "props"
      ? "Drag to turn, wheel or pinch to zoom."
      : "Drag to turn both, pinch or wheel to zoom. Tap the model to mark a spot for a note; slide Cut down or Side across to look inside.";
  if (tab === "props" && !state.props) {
    try {
      state.props = await api("/api/props");
    } catch (err) {
      state.props = { source: "", props: [] };
      failed("The props did not load")(err);
    }
    renderTabCounts();
  }
  renderMaterialPick();
  renderTally();
  const list = items();
  const id = tab === "props" ? state.propId : state.modelId;
  const first = list.find((it) => it.id === id) || list[0];
  if (first) await openItem(first.id);
  else {
    setStageTitle(null);
    renderList();
    renderDetails();
  }
}

function renderWho() {
  const who = $("#who");
  who.hidden = false;
  if (state.cat.host === "cloud") {
    const name = state.cat.user?.name || "Signed in";
    who.innerHTML = `<span class="mc-person" title="Notes you write carry this name"><span class="mc-person__dot" aria-hidden="true">${esc(name.slice(0, 1).toUpperCase())}</span><span class="mc-person__name">${esc(name)}</span></span>
      <a class="wb-btn wb-btn--ghost mc-signout" href="/cdn-cgi/access/logout"><span>Sign out</span></a>`;
  } else {
    who.innerHTML = `<label class="mc-author"><span>Notes by</span>
      <select class="wb-input wb-select" id="author"><button type="button" class="wb-select__button"><selectedcontent></selectedcontent></button><option value="owner">owner</option><option value="lead">lead</option></select></label>`;
    $("#author").value = state.author;
    $("#author").addEventListener("change", (e) => {
      state.author = e.target.value;
      localStorage.setItem("catalogue.author", state.author);
    });
  }
}

function setTurning(on) {
  state.turning = on;
  $("#turn").setAttribute("aria-pressed", String(on));
  $("#turn").setAttribute("aria-label", on ? "Stop turning" : "Turn the models");
  $("#turn").title = on ? "Stop turning (T)" : "Turn the models (T)";
}

function resetView() {
  state.yaw = 0.6;
  state.pitch = 0.32;
  state.zoom = 1;
  state.front = 0;
  setCut(1, { write: true });
  markDirty();
}

function wireShell() {
  wireThemeToggles();
  wireLayout();
  document.addEventListener("wb:theme", () => {
    for (const v of Object.values(viewers)) v.theme();
  });
  $$(".mc-tabs a").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      if (state.tab !== a.dataset.tab) showTab(a.dataset.tab);
    }),
  );
  $("#home").addEventListener("click", (e) => {
    e.preventDefault();
    clearFilters();
    state.modelId = state.cat.models[0]?.id || null;
    if (state.tab !== "models") showTab("models");
    else if (state.modelId) openModel(state.modelId);
  });
  $("#search-form").addEventListener("submit", (e) => e.preventDefault());
  $("#q").addEventListener("input", (e) => {
    state.q = e.target.value.trim();
    renderList();
    writeHash();
  });
  $("#q").addEventListener("keydown", (e) => {
    if (e.key === "Escape" && e.target.value) {
      e.preventDefault();
      clearFilters();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      $("#list").focus();
    }
  });
  $("#clear").addEventListener("click", (e) => {
    e.preventDefault();
    clearFilters();
  });
  $("#material").addEventListener("change", (e) => setMaterial(e.target.value));
  $("#open-notes").addEventListener("click", () => {
    if (document.documentElement.dataset.right !== "on") $('[data-wb-panel-toggle="right"]').click();
    $("#note-text")?.focus({ preventScroll: true });
  });
  $("#prev").addEventListener("click", () => stepItem(-1));
  $("#next").addEventListener("click", () => stepItem(1));
  $("#list").addEventListener("keydown", (e) => {
    const keys = { ArrowDown: 1, ArrowUp: -1 };
    if (keys[e.key]) {
      e.preventDefault();
      stepItem(keys[e.key]);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const list = shownItems();
      if (list.length) openItem((e.key === "Home" ? list[0] : list[list.length - 1]).id);
    }
  });
  $$('#view input[name="view"]').forEach((r) =>
    r.addEventListener("change", () => {
      state.view = r.value;
      $("#pair").dataset.view = state.view;
      writeHash();
      markDirty();
    }),
  );
  $$(".mc-cut__range").forEach((r) => {
    r.addEventListener("input", () => setCut(r.value));
    r.addEventListener("change", () => setCut(r.value, { write: true }));
  });
  // A side cut that turns with the model is hard to follow: moving it stops the turning.
  $$(".mc-front__range").forEach((r) => {
    r.addEventListener("input", () => {
      if (state.turning) setTurning(false);
      setFront(r.value);
    });
    r.addEventListener("change", () => setFront(r.value, { write: true }));
  });
  $("#turn").addEventListener("click", () => setTurning(!state.turning));
  $("#reset").addEventListener("click", resetView);
  $("#human").addEventListener("change", (e) => {
    state.human = e.target.checked;
    markDirty();
  });
  // Keys away from fields: [ and ] step through the list, T turns, R resets the view.
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable], dialog")) return;
    if (e.key === "[") stepItem(-1);
    else if (e.key === "]") stepItem(1);
    else if (e.key === "t" || e.key === "T") setTurning(!state.turning);
    else if (e.key === "r" || e.key === "R") resetView();
    else if (e.key === "c" || e.key === "C") setCut(state.cut < 1 ? 1 : 0.5, { write: true });
    else if (e.key === "v" || e.key === "V") {
      if (state.turning) setTurning(false);
      setFront(state.front > 0 ? 0 : 0.5, { write: true });
    } else return;
    e.preventDefault();
  });
  window.addEventListener("hashchange", () => {
    const part = readHash();
    $("#q").value = state.q;
    const linked = state.linkNote;
    setCut(state.cut);
    showTab(state.tab).then(() => {
      if (part) selectPart(part);
      if (linked && state.tab === "models") showNote(linked, { camera: true, reveal: !narrow() });
    });
  });
  new ResizeObserver(markDirty).observe($("#pair"));
}

async function start() {
  wireShell();
  const part = readHash();
  $("#q").value = state.q;
  const view = $(`#view input[value="${state.view}"]`);
  if (view) view.checked = true;
  state.cat = await api("/api/catalogue");
  document.title = state.cat.title;
  $("#title").textContent = state.cat.title;
  renderWho();
  renderTabCounts();
  requestAnimationFrame(frame);
  if (!state.cat.models.some((m) => m.id === state.modelId)) {
    state.modelId = (state.cat.models.find(matches) || state.cat.models[0])?.id || null;
  }
  await showTab(state.tab);
  if (part && state.tab === "models") selectPart(part);
  setCut(state.cut);
  if (state.linkNote && state.tab === "models") showNote(state.linkNote, { camera: true, reveal: !narrow() });
  if (state.cat.host === "cloud" && state.cat.updated) {
    $("#hint").textContent += ` Models pushed ${formatMoment(state.cat.updated)}.`;
  }
  // A link with a filter opens on a phone with the list out, so the filter is seen.
  if (narrow() && (state.q || state.status) && document.documentElement.dataset.left !== "on") {
    $('[data-wb-panel-toggle="left"]').click();
  }
  window.catalogue = { state, viewers };
  window.catalogueReady = true;
}

start().catch((e) => {
  const stage = $(".mc-stage");
  stage.innerHTML = `<div class="wb-failure mc-start-failure" role="alert"><strong>The catalogue did not open.</strong>
    <p>${esc(e.message)}</p>
    <p class="wb-failure__cause"><span>Likely cause</span> the server stopped or the models.json it reads is broken. Start it again and reload this page.</p></div>`;
  window.catalogueReady = true;
});
