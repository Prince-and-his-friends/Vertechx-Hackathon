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
  Raycaster,
  Scene,
  IcosahedronGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { chartPixelRatio, niceTicks } from './chartUtils.js';

const DEG = Math.PI / 180;
const AZ0 = -28 * DEG;
const EL0 = 24 * DEG;
const CYAN = new Color('#38bdf8');
const PURPLE = new Color('#8f9cff');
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

const RATING_NAME = { 1: 'Easy (1)', 2: 'Medium (2)', 3: 'Hard (3)' };

function createDifficultyScene(host, { grid, points, topics, mode, height, onSelect }) {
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
  const camera = new PerspectiveCamera(30, 1, 0.1, 500);
  const owned = [];
  const own = (o) => {
    owned.push(o);
    return o;
  };

  const nRows = 3; // Teacher categories 1, 2, 3 -> X
  const nCols = grid?.bin_labels?.length || 8; // Calibrated bins 1..3 -> Z depth
  const COL_GAP = 1.0;
  const ROW_GAP = 1.9;
  const width = (nRows - 1) * ROW_GAP + 1.0;
  const depth = (nCols - 1) * COL_GAP + 0.8;
  const isCloud = mode === 'cloud';
  const countsFlat = grid?.counts?.flat() || [1];
  const maxCount = Math.max(10, ...countsFlat);
  const yMax = isCloud ? 2.0 : maxCount * 1.15;
  const H = 3.8;
  const yScale = H / yMax;

  const pad = 0.65;
  const x0 = -width / 2 - pad;
  const x1 = width / 2 + pad;
  const zBack = -depth / 2 - pad;
  const zFront = depth / 2 + pad;

  const xTeacher = (tVal) => (tVal - 2) * ROW_GAP;
  const zCalBin = (binIdx) => (nCols - 1) / 2 * COL_GAP - binIdx * COL_GAP;
  const zCalContinuous = (cal) => ((2.0 - cal) / 2.0) * ((nCols - 1) * COL_GAP);

  scene.add(new HemisphereLight(0xe4eefa, 0x0b0f15, 1.75));
  const key = new DirectionalLight(0xffffff, 2.2);
  key.position.set(-5, 10, 7);
  scene.add(key);
  const rim = new DirectionalLight(0x8fb8ff, 0.7);
  rim.position.set(6, 4, -6);
  scene.add(rim);

  // Floor & walls grid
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

  // Ideal Calibration Reference Diagonal (Teacher Rating == Calibrated Score)
  const xLow = xTeacher(1);
  const zLow = zCalContinuous(1.0);
  const xHigh = xTeacher(3);
  const zHigh = zCalContinuous(3.0);
  const diagLen = Math.hypot(xHigh - xLow, zHigh - zLow);
  const diagGeo = own(new PlaneGeometry(diagLen, H * 0.92));
  const diagPlane = new Mesh(
    diagGeo,
    own(new MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0.14, side: DoubleSide, depthWrite: false })),
  );
  diagPlane.position.set((xLow + xHigh) / 2, (H * 0.92) / 2, (zLow + zHigh) / 2);
  diagPlane.rotation.y = -Math.atan2(zHigh - zLow, xHigh - xLow);
  diagPlane.renderOrder = 2;
  scene.add(diagPlane);

  const diagEdge = new LineSegments(
    own(new EdgesGeometry(diagGeo)),
    own(new LineBasicMaterial({ color: AMBER, transparent: true, opacity: 0.78 })),
  );
  diagEdge.position.copy(diagPlane.position);
  diagEdge.rotation.copy(diagPlane.rotation);
  scene.add(diagEdge);

  const interactives = [];
  const barMeta = [];
  let pointInst = null;

  if (!isCloud) {
    // 3x8 Grouped 3D Columns (Teacher Category x Calibrated Bin x Question Count)
    const barGeo = own(new BoxGeometry(0.9, 1, 0.62));
    barGeo.translate(0, 0.5, 0);
    for (let tIdx = 0; tIdx < 3; tIdx += 1) {
      for (let bIdx = 0; bIdx < nCols; bIdx += 1) {
        const count = Number(grid?.counts?.[tIdx]?.[bIdx] || 0);
        const flagged = Number(grid?.flagged?.[tIdx]?.[bIdx] || 0);
        if (count === 0) continue;
        const binMid = 1.0 + (bIdx + 0.5) * (2.0 / nCols);
        const dist = Math.abs(binMid - (tIdx + 1));
        const col = flagged > 0 && dist >= 0.7 ? RED : dist <= 0.45 ? CYAN : PURPLE;
        const mat = own(new MeshStandardMaterial({ color: col, roughness: 0.42, metalness: 0.08 }));
        const mesh = new Mesh(barGeo, mat);
        mesh.position.set(xTeacher(tIdx + 1), 0, zCalBin(bIdx));
        mesh.scale.y = Math.max(0.03, count * yScale);
        mesh.userData = { barIdx: barMeta.length };
        scene.add(mesh);
        interactives.push(mesh);
        barMeta.push({
          tLabel: RATING_NAME[tIdx + 1],
          binLabel: grid.bin_labels[bIdx],
          count,
          flagged,
          color: col,
          mat,
          mesh,
          h: count,
        });
      }
    }
  } else {
    // 3,000-Question Individual 3D Point Cloud rendered in a single GPU InstancedMesh
    const validPts = Array.isArray(points) ? points : [];
    if (validPts.length > 0) {
      const sphGeo = own(new IcosahedronGeometry(0.056, 0)); // 20 faces: reads as a dot at this size
      const sphMat = own(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.1 }));
      pointInst = new InstancedMesh(sphGeo, sphMat, validPts.length);
      const dummy = new Matrix4();
      const tmpColor = new Color();

      validPts.forEach((pt, idx) => {
        // [q_id, setter, teacher_rating, d_setter, d_system, calibrated_score, predicted_rating, abs_diff, requires_review, topic_idx]
        const qid = pt[0];
        const tVal = pt[2];
        const cal = pt[5];
        const predVal = pt[6];
        const absDiff = pt[7];
        const reqRev = Boolean(pt[8]);
        const jitterX = (((qid * 73) % 100) / 100 - 0.5) * 0.72;
        const px = xTeacher(tVal) + jitterX;
        const pz = zCalContinuous(cal);
        const py = Math.max(0.08, clamp(absDiff, 0, yMax) * yScale);
        dummy.makeTranslation(px, py, pz);
        pointInst.setMatrixAt(idx, dummy);
        if (reqRev) tmpColor.copy(RED);
        else if (predVal === tVal) tmpColor.copy(CYAN);
        else tmpColor.copy(PURPLE);
        pointInst.setColorAt(idx, tmpColor);
      });
      pointInst.instanceMatrix.needsUpdate = true;
      if (pointInst.instanceColor) pointInst.instanceColor.needsUpdate = true;
      scene.add(pointInst);
      interactives.push(pointInst);
    }
  }

  // Labels
  const tLabels = [1, 2, 3].map((v) => labels.appendChild(node('chart3d-label col', RATING_NAME[v])));
  const calLabels = [0, 3, 7].map((bi) =>
    labels.appendChild(node('chart3d-label row', `Cal ${grid?.bin_labels?.[bi] || ''}`)),
  );
  const tickEls = ticks.map((t) =>
    labels.appendChild(node('chart3d-label tick', isCloud ? `|Δ| ${t.toFixed(1)}` : String(Math.round(t)))),
  );
  const thrEl = labels.appendChild(node('chart3d-label threshold', 'Ideal Agreement (Y=X)'));

  const cam = { az: AZ0, el: EL0, zoom: 1.0 };
  let camTween = null;
  const target = new Vector3(0, H * 0.38, 0);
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
      if (tmp.z < -1 || tmp.z > 1 || tmp.x < -0.85 || tmp.x > 0.72 || tmp.y > 0.85 || tmp.y < -0.78) return false;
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
    tLabels.forEach((n, i) => put(n, toScreen(xTeacher(i + 1), 0, zFront + 0.15), 'translate(-50%, 6px)'));
    [0, 3, 7].forEach((bi, idx) => put(calLabels[idx], toScreen(x0 - 0.1, 0, zCalBin(bi)), 'translate(-100%, -50%)'));
    tickEls.forEach((n, i) => put(n, toScreen(x0, ticks[i] * yScale, zBack), 'translate(calc(-100% - 6px), -50%)'));
    put(thrEl, toScreen(xHigh + 0.25, H * 0.85, zHigh), 'translate(6px, -50%)');
  };

  const ray = new Raycaster();
  const ndc = new Vector2();
  let hoveredHit = null;

  const inspectHit = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(interactives, false)[0];
    if (!hit) return null;
    if (!isCloud) {
      const meta = barMeta[hit.object.userData.barIdx];
      return meta ? { type: 'bar', meta, pos: hit.point } : null;
    }
    if (hit.instanceId != null && points?.[hit.instanceId]) {
      return { type: 'point', pt: points[hit.instanceId], pos: hit.point };
    }
    return null;
  };

  const updateTip = () => {
    if (!hoveredHit) {
      tip.hidden = true;
      return;
    }
    if (hoveredHit.type === 'bar') {
      const m = hoveredHit.meta;
      tipTitle.textContent = `${m.tLabel} · Cal ${m.binLabel}`;
      tipValue.textContent = `${m.count} questions${m.flagged ? ` (${m.flagged} flagged review)` : ''}`;
    } else {
      const pt = hoveredHit.pt;
      const tTopic = topics?.[pt[9]] || 'Question';
      tipTitle.textContent = `Q#${pt[0]} · ${tTopic} · S${pt[1]}`;
      tipValue.textContent = `Teacher ${pt[2]} · Raw ${pt[4].toFixed(2)} -> Cal ${pt[5].toFixed(2)} (|Δ| ${pt[7].toFixed(2)})`;
    }
    tip.hidden = false;
    const [sx, sy] = toScreen(hoveredHit.pos.x, hoveredHit.pos.y, hoveredHit.pos.z);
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
    if (hoveredHit) updateTip();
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
      hoveredHit = inspectHit(hoverXY[0], hoverXY[1]);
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
      cam.el = clamp(drag.el + (e.clientY - drag.y) * 0.005, 6 * DEG, 65 * DEG);
      hoveredHit = null;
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
        const hit = inspectHit(e.clientX, e.clientY);
        if (hit?.type === 'point') onSelect?.(hit.pt);
      }
      return;
    }
    if (e.pointerType === 'touch') {
      hoveredHit = inspectHit(e.clientX, e.clientY);
      if (hoveredHit?.type === 'point') onSelect?.(hoveredHit.pt);
      updateTip();
    }
  };
  const onLeave = () => {
    hoverXY = null;
    if (!drag) {
      hoveredHit = null;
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
    mkBtn('+', 'Zoom in difficulty chart', () => {
      camTween = null;
      cam.zoom = clamp(cam.zoom * 1.18, 0.55, 2.6);
      invalidate();
    }),
    mkBtn('−', 'Zoom out difficulty chart', () => {
      camTween = null;
      cam.zoom = clamp(cam.zoom * 0.85, 0.55, 2.6);
      invalidate();
    }),
    mkBtn('Reset', 'Reset difficulty camera', onDbl),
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

export default function Difficulty3DCanvas(props) {
  const hostRef = useRef(null);
  const { grid, points, topics, mode, height = 300, ariaLabel, onUnsupported, onSelectQuestion } = props;
  // Callbacks live in a ref so a parent re-render never rebuilds the WebGL scene.
  const callbacks = useRef({ onUnsupported, onSelectQuestion });
  useEffect(() => {
    callbacks.current = { onUnsupported, onSelectQuestion };
  });
  const near = useNearViewport(hostRef);

  useEffect(() => {
    if (!near) return undefined;
    const api = createDifficultyScene(hostRef.current, {
      grid,
      points,
      topics,
      mode,
      height,
      onSelect: (pt) => callbacks.current.onSelectQuestion?.(pt),
    });
    if (!api) {
      callbacks.current.onUnsupported?.();
      return undefined;
    }
    return () => api.dispose();
  }, [near, grid, points, topics, mode, height]);

  return <div ref={hostRef} className="chart3d" style={{ height }} role="img" aria-label={ariaLabel} />;
}
