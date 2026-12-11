import { useEffect, useRef } from 'react';
import { useNearViewport } from './useNearViewport.js';
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  HemisphereLight,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { chartPixelRatio, niceTicks } from './chartUtils.js';

const DEG = Math.PI / 180;
const AZ0 = -32 * DEG;
const EL0 = 26 * DEG;
const CYAN = new Color('#38bdf8');
const PURPLE = new Color('#8f9cff');
const SLATE = new Color('#1e293b');
const RED = new Color('#f0555b');
const AMBER = 0xf2a93b;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

function node(className, text) {
  const n = document.createElement('div');
  n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function createSimilarityScene(host, { blocks, nBlocks, metric, thresholdPct, singlePaperData, viewMode, height, onSelectPair }) {
  const media = (q) => Boolean(window.matchMedia?.(q).matches);
  const reduce = media('(prefers-reduced-motion: reduce)');
  const finePointer = media('(pointer: fine)');

  const canvas = document.createElement('canvas');
  const labels = node('chart3d-labels');
  const tip = node('chart3d-tip');
  const tipTitle = node('chart3d-tip-title');
  const tipValue = node('chart3d-tip-value');
  tip.append(tipTitle, tipValue);
  tip.hidden = true;
  labels.setAttribute('aria-hidden', 'true');
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas, labels, tip);

  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch {
    canvas.remove();
    labels.remove();
    tip.remove();
    return null;
  }
  renderer.setPixelRatio(chartPixelRatio());
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(30, 1, 0.1, 600);
  const owned = [];
  const own = (o) => {
    owned.push(o);
    return o;
  };

  const isSingle = viewMode === 'paper' && singlePaperData?.top_peers?.length > 0;
  const span = isSingle ? 8.4 : 9.0;
  const x0 = -span / 2 - 0.5;
  const x1 = span / 2 + 0.5;
  const zBack = -span / 2 - 0.5;
  const zFront = span / 2 + 0.5;

  const yMax = Math.max(30, thresholdPct + 8);
  const H = 3.8;
  const yScale = H / yMax;
  const thrY = thresholdPct * yScale;

  scene.add(new HemisphereLight(0xe4eefa, 0x0b0f15, 1.75));
  const key = new DirectionalLight(0xffffff, 2.2);
  key.position.set(-6, 12, 8);
  scene.add(key);
  const rim = new DirectionalLight(0x8fb8ff, 0.75);
  rim.position.set(7, 5, -7);
  scene.add(rim);

  const floor = new Mesh(
    own(new PlaneGeometry(x1 - x0, zFront - zBack)),
    own(new MeshStandardMaterial({ color: 0x121821, roughness: 1, metalness: 0 })),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.002;
  scene.add(floor);

  const ticks = niceTicks(yMax, 4);
  const pts = [];
  for (const t of ticks) {
    const y = t * yScale;
    pts.push(x0, y, zBack, x1, y, zBack, x1, y, zBack, x1, y, zFront);
  }
  pts.push(x0, 0, zBack, x0, H, zBack, x1, 0, zBack, x1, H, zBack);
  pts.push(x0, 0, zFront, x1, 0, zFront, x1, 0, zFront, x1, 0, zBack, x1, 0, zBack, x0, 0, zBack, x0, 0, zBack, x0, 0, zFront);
  const gridGeo = own(new BufferGeometry());
  gridGeo.setAttribute('position', new Float32BufferAttribute(pts, 3));
  scene.add(new LineSegments(gridGeo, own(new LineBasicMaterial({ color: 0x2a3443 }))));

  // Threshold plane at 25%
  const planeGeo = own(new PlaneGeometry(x1 - x0, zFront - zBack));
  const thrPlane = new Mesh(
    planeGeo,
    own(new MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0.14, side: DoubleSide, depthWrite: false })),
  );
  thrPlane.rotation.x = -Math.PI / 2;
  thrPlane.position.y = thrY;
  thrPlane.renderOrder = 2;
  scene.add(thrPlane);
  const planeEdge = new LineSegments(
    own(new EdgesGeometry(planeGeo)),
    own(new LineBasicMaterial({ color: AMBER, transparent: true, opacity: 0.8 })),
  );
  planeEdge.rotation.x = -Math.PI / 2;
  planeEdge.position.y = thrY;
  scene.add(planeEdge);

  const interactives = [];
  let instMesh = null;
  let records = [];

  if (!isSingle && Array.isArray(blocks) && blocks.length > 0) {
    const dim = Math.max(1, nBlocks || 50);
    const cellStep = span / dim;
    const colGeo = own(new BoxGeometry(cellStep * 0.84, 1, cellStep * 0.84));
    colGeo.translate(0, 0.5, 0);
    const colMat = own(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.38, metalness: 0.08 }));
    instMesh = new InstancedMesh(colGeo, colMat, blocks.length);
    const mat4 = new Matrix4();
    const scaleVec = new Vector3();
    const posVec = new Vector3();
    const idQuat = new Quaternion();
    const color = new Color();

    blocks.forEach((blk, idx) => {
      const val = metric === 'jaccard' ? Number(blk.max_jaccard || 0) : Number(blk.max_overlap || 0);
      const px = ((blk.bi + 0.5) / dim - 0.5) * span;
      const pz = (0.5 - (blk.bj + 0.5) / dim) * span;
      const sy = Math.max(0.025, val * yScale);
      posVec.set(px, 0, pz);
      scaleVec.set(1, sy, 1);
      mat4.compose(posVec, idQuat, scaleVec);
      instMesh.setMatrixAt(idx, mat4);

      const v1Side = blk.bi < dim / 2 && blk.bj < dim / 2;
      const v2Side = blk.bi >= dim / 2 && blk.bj >= dim / 2;
      if (val > thresholdPct) color.copy(RED);
      else if (v1Side) color.copy(CYAN);
      else if (v2Side) color.copy(PURPLE);
      else color.copy(SLATE);
      instMesh.setColorAt(idx, color);
      records.push({
        type: 'block',
        pos: new Vector3(px, sy, pz),
        data: blk,
        val,
      });
    });
    instMesh.instanceMatrix.needsUpdate = true;
    if (instMesh.instanceColor) instMesh.instanceColor.needsUpdate = true;
    scene.add(instMesh);
    interactives.push(instMesh);
  } else if (isSingle) {
    // Focused 3D grid of top peer papers around selected Paper (c, v)
    const peers = singlePaperData.top_peers.slice(0, 30);
    const cols = 6;
    const rows = Math.ceil(peers.length / cols);
    const colGeo = own(new BoxGeometry(0.92, 1, 0.92));
    colGeo.translate(0, 0.5, 0);
    const colMat = own(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.38, metalness: 0.08 }));
    instMesh = new InstancedMesh(colGeo, colMat, peers.length);
    const mat4 = new Matrix4();
    const scaleVec = new Vector3();
    const posVec = new Vector3();
    const idQuat = new Quaternion();
    const color = new Color();

    peers.forEach((p, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const px = (c - (cols - 1) / 2) * 1.25;
      const pz = ((rows - 1) / 2 - r) * 1.25;
      const val = metric === 'jaccard' ? Number(p.jaccard_pct || 0) : Number(p.overlap_pct || 0);
      const sy = Math.max(0.03, val * yScale);
      posVec.set(px, 0, pz);
      scaleVec.set(1, sy, 1);
      mat4.compose(posVec, idQuat, scaleVec);
      instMesh.setMatrixAt(idx, mat4);
      if (val > thresholdPct) color.copy(RED);
      else if (p.version === 1) color.copy(CYAN);
      else color.copy(PURPLE);
      instMesh.setColorAt(idx, color);
      records.push({
        type: 'peer',
        pos: new Vector3(px, sy, pz),
        data: p,
        val,
      });
    });
    instMesh.instanceMatrix.needsUpdate = true;
    if (instMesh.instanceColor) instMesh.instanceColor.needsUpdate = true;
    scene.add(instMesh);
    interactives.push(instMesh);
  }

  const axisXStart = labels.appendChild(node('chart3d-label col', isSingle ? 'Top Peers Rank 1–6' : 'Paper A: v1 (#1–500)'));
  const axisXEnd = labels.appendChild(node('chart3d-label col', isSingle ? 'Peers Rank 25–30' : 'Paper A: v2 (#501–1000)'));
  const axisZStart = labels.appendChild(node('chart3d-label row', isSingle ? singlePaperData.paper : 'Paper B: v1'));
  const axisZEnd = labels.appendChild(node('chart3d-label row', isSingle ? '30 Closest Peers' : 'Paper B: v2'));
  const tickEls = ticks.map((t) => labels.appendChild(node('chart3d-label tick', `${Math.round(t)}%`)));
  const thrEl = labels.appendChild(node('chart3d-label threshold', `Cap ${thresholdPct}%`));

  const cam = { az: AZ0, el: EL0, zoom: 1.0 };
  let camTween = null;
  const target = new Vector3(0, H * 0.35, 0);
  const corners = [];
  for (const x of [x0, x1]) for (const y of [0, H]) for (const z of [zBack, zFront]) corners.push(new Vector3(x, y, z));
  const tmp = new Vector3();

  const place = (dist) => {
    const eff = dist / cam.zoom;
    const ce = Math.cos(cam.el);
    camera.position.set(
      target.x + eff * Math.sin(cam.az) * ce,
      target.y + eff * Math.sin(cam.el),
      target.z + eff * Math.cos(cam.az) * ce,
    );
    camera.lookAt(target);
    camera.updateMatrixWorld();
  };
  const fits = (dist) => {
    const ce = Math.cos(cam.el);
    camera.position.set(
      target.x + dist * Math.sin(cam.az) * ce,
      target.y + dist * Math.sin(cam.el),
      target.z + dist * Math.cos(cam.az) * ce,
    );
    camera.lookAt(target);
    camera.updateMatrixWorld();
    for (const p of corners) {
      tmp.copy(p).project(camera);
      if (tmp.z < -1 || tmp.z > 1 || tmp.x < -0.84 || tmp.x > 0.72 || tmp.y > 0.84 || tmp.y < -0.78) return false;
    }
    return true;
  };
  const frameCamera = () => {
    let lo = 0.5;
    let hi = 400;
    for (let i = 0; i < 24; i += 1) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    place(hi);
  };

  let W = 1;
  const Hpx = height;
  const toScreen = (x, y, z) => {
    tmp.set(x, y, z).project(camera);
    return [(tmp.x + 1) * 0.5 * W, (1 - tmp.y) * 0.5 * Hpx];
  };
  const put = (n, [x, y], anchor) => {
    n.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) ${anchor}`;
  };

  const updateLabels = () => {
    put(axisXStart, toScreen(-span * 0.28, 0, zFront + 0.15), 'translate(-50%, 6px)');
    put(axisXEnd, toScreen(span * 0.28, 0, zFront + 0.15), 'translate(-50%, 6px)');
    put(axisZStart, toScreen(x0 - 0.1, 0, span * 0.28), 'translate(-100%, -50%)');
    put(axisZEnd, toScreen(x0 - 0.1, 0, -span * 0.28), 'translate(-100%, -50%)');
    tickEls.forEach((n, i) => put(n, toScreen(x0, ticks[i] * yScale, zBack), 'translate(calc(-100% - 6px), -50%)'));
    put(thrEl, toScreen(x1, thrY, zFront), 'translate(8px, -50%)');
  };

  const ray = new Raycaster();
  const ndc = new Vector2();
  let hoveredRec = null;

  const pickRec = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(interactives, false)[0];
    if (!hit || hit.instanceId == null) return null;
    return records[hit.instanceId] || null;
  };

  const updateTip = () => {
    if (!hoveredRec) {
      tip.hidden = true;
      return;
    }
    if (hoveredRec.type === 'block') {
      const b = hoveredRec.data;
      tipTitle.textContent = `Papers ${b.range_a} × ${b.range_b} (${b.pair_count} pairs)`;
      tipValue.textContent = `Max Overlap ${b.max_overlap.toFixed(1)}% · Mean ${b.mean_overlap.toFixed(1)}% · Max Jaccard ${b.max_jaccard.toFixed(1)}%`;
    } else {
      const p = hoveredRec.data;
      tipTitle.textContent = `${singlePaperData.paper} × ${p.paper}`;
      tipValue.textContent = `${p.shared_questions}/90 shared · Overlap ${p.overlap_pct.toFixed(2)}% · Jaccard ${p.jaccard_pct.toFixed(2)}%`;
    }
    tip.hidden = false;
    const [sx, sy] = toScreen(hoveredRec.pos.x, hoveredRec.pos.y, hoveredRec.pos.z);
    const half = tip.offsetWidth / 2;
    const cx = clamp(sx, half + 6, W - half - 6);
    const cy = Math.max(sy, tip.offsetHeight + 14);
    tip.style.transform = `translate(${cx.toFixed(1)}px, ${cy.toFixed(1)}px) translate(-50%, calc(-100% - 10px))`;
  };

  let raf = 0;
  let disposed = false;
  const frame = (now) => {
    raf = 0;
    if (disposed) return;
    let moving = false;
    if (camTween) {
      const t = reduce ? 1 : clamp((now - camTween.t0) / camTween.dur, 0, 1);
      const k = easeInOut(t);
      cam.az = camTween.az0 + (camTween.az1 - camTween.az0) * k;
      cam.el = camTween.el0 + (camTween.el1 - camTween.el0) * k;
      cam.zoom = camTween.z0 + (camTween.z1 - camTween.z0) * k;
      if (t >= 1) camTween = null;
      else moving = true;
    }
    frameCamera();
    renderer.render(scene, camera);
    updateLabels();
    if (hoveredRec) updateTip();
    if (moving) raf = requestAnimationFrame(frame);
  };
  function invalidate() {
    if (!raf && !disposed) raf = requestAnimationFrame(frame);
  }

  let drag = null;
  let movedDist = 0;
  // Hover picks at most once per frame and never re-renders WebGL: the tooltip is HTML.
  let hoverRaf = 0;
  let hoverXY = null;
  const scheduleHover = (x, y) => {
    hoverXY = [x, y];
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      if (disposed || drag || !hoverXY) return;
      hoveredRec = pickRec(hoverXY[0], hoverXY[1]);
      updateTip();
    });
  };
  host.dataset.drag = finePointer ? 'idle' : 'off';

  const onDown = (e) => {
    if (e.pointerType === 'touch' || !finePointer || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, az: cam.az, el: cam.el };
    movedDist = 0;
    camTween = null;
    canvas.setPointerCapture(e.pointerId);
    host.dataset.drag = 'active';
  };
  const onMove = (e) => {
    if (drag) {
      movedDist += Math.hypot(e.clientX - drag.x, e.clientY - drag.y);
      cam.az = clamp(drag.az - (e.clientX - drag.x) * 0.006, AZ0 - 80 * DEG, AZ0 + 80 * DEG);
      cam.el = clamp(drag.el + (e.clientY - drag.y) * 0.005, 6 * DEG, 68 * DEG);
      hoveredRec = null;
      tip.hidden = true;
      invalidate();
      return;
    }
    if (e.pointerType !== 'touch') scheduleHover(e.clientX, e.clientY);
  };
  const onUp = (e) => {
    if (drag) {
      const clickOnly = movedDist < 5;
      drag = null;
      host.dataset.drag = 'idle';
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (clickOnly) {
        const rec = pickRec(e.clientX, e.clientY);
        if (rec) onSelectPair?.(rec.data);
      }
      return;
    }
    if (e.pointerType === 'touch') {
      hoveredRec = pickRec(e.clientX, e.clientY);
      if (hoveredRec) onSelectPair?.(hoveredRec.data);
      updateTip();
    }
  };
  const onLeave = () => {
    hoverXY = null;
    if (!drag) {
      hoveredRec = null;
      tip.hidden = true;
    }
  };
  const onDbl = () => {
    camTween = { az0: cam.az, el0: cam.el, z0: cam.zoom, az1: AZ0, el1: EL0, z1: 1.0, t0: performance.now(), dur: 550 };
    invalidate();
  };
  const onWheel = (e) => {
    e.preventDefault();
    camTween = null;
    cam.zoom = clamp(cam.zoom * (e.deltaY < 0 ? 1.1 : 0.91), 0.55, 2.6);
    invalidate();
  };

  const zoomBar = node('chart3d-zoom-bar');
  const mkBtn = (txt, label, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chart3d-zoom-btn';
    b.textContent = txt;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      fn();
    });
    return b;
  };
  zoomBar.append(
    mkBtn('+', 'Zoom in similarity chart', () => {
      camTween = null;
      cam.zoom = clamp(cam.zoom * 1.18, 0.55, 2.6);
      invalidate();
    }),
    mkBtn('−', 'Zoom out similarity chart', () => {
      camTween = null;
      cam.zoom = clamp(cam.zoom * 0.85, 0.55, 2.6);
      invalidate();
    }),
    mkBtn('Reset', 'Reset similarity camera', onDbl),
  );
  host.append(zoomBar);

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('dblclick', onDbl);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  const resize = () => {
    W = Math.max(1, host.clientWidth);
    renderer.setSize(W, Hpx, false);
    camera.aspect = W / Hpx;
    camera.updateProjectionMatrix();
    invalidate();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  return {
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(hoverRaf);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('dblclick', onDbl);
      canvas.removeEventListener('wheel', onWheel);
      owned.forEach((o) => o.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      labels.remove();
      tip.remove();
      zoomBar.remove();
      delete host.dataset.drag;
    },
  };
}

export default function Similarity3DCanvas(props) {
  const hostRef = useRef(null);
  const { blocks, nBlocks, metric, thresholdPct, singlePaperData, viewMode, height = 310, ariaLabel, onUnsupported, onSelectPair } = props;
  // Callbacks live in a ref so a parent re-render never rebuilds the WebGL scene.
  const callbacks = useRef({ onUnsupported, onSelectPair });
  useEffect(() => {
    callbacks.current = { onUnsupported, onSelectPair };
  });
  const near = useNearViewport(hostRef);

  useEffect(() => {
    if (!near) return undefined;
    const api = createSimilarityScene(hostRef.current, {
      blocks,
      nBlocks,
      metric,
      thresholdPct,
      singlePaperData,
      viewMode,
      height,
      onSelectPair: (item) => callbacks.current.onSelectPair?.(item),
    });
    if (!api) {
      callbacks.current.onUnsupported?.();
      return undefined;
    }
    return () => api.dispose();
  }, [near, blocks, nBlocks, metric, thresholdPct, singlePaperData, viewMode, height]);

  return <div ref={hostRef} className="chart3d" style={{ height }} role="img" aria-label={ariaLabel} />;
}
