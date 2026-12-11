import { useEffect, useRef } from 'react';
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { DEFAULT_COLORS, niceTicks } from './chartUtils.js';

/*
 * Interactive 3D bar chart (three.js). Loaded lazily by <Chart3D>, so three.js stays out of
 * every other page. Renders on demand only: frames run while bars or the camera are moving,
 * never in the background. Off-screen and hidden tabs render nothing.
 *
 *  - Bars grow in once when the chart scrolls into view; data changes tween smoothly.
 *  - Mouse: hover for exact values, drag to rotate, double-click to reset the view.
 *  - Touch: tap a bar for its value; vertical page scrolling is never captured.
 *  - Reduced motion: no intro, no tweens; one static frame per change.
 */

const DEG = Math.PI / 180;
const BAR = 0.6;
const COL_GAP = 1;
const ROW_GAP = 1.25;
const AZ0 = -24 * DEG;
const EL0 = 20 * DEG;
const DIM_TOWARD = new Color('#141a21');
const OVER = new Color('#f0555b');
const AMBER = 0xf2a93b;
const BLACK = new Color(0x000000);

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const easeOut = (t) => 1 - (1 - t) ** 3;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

function node(className, text) {
  const n = document.createElement('div');
  n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function createChart(host, cfg) {
  const { nRows, nCols, yMax, threshold, thresholdLabel, showValues, height, tickFormat } = cfg;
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
  labels.style.visibility = 'hidden'; // until the first real frame positions them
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
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(30, 1, 0.1, 500);
  const owned = [];
  const own = (o) => {
    owned.push(o);
    return o;
  };

  // ---- Layout (world units) ----
  const width = (nCols - 1) * COL_GAP + BAR;
  const depth = (nRows - 1) * ROW_GAP + BAR;
  const H = clamp(width * 0.34, 2.2, 6);
  const yScale = H / yMax;
  const xAt = (c) => (c - (nCols - 1) / 2) * COL_GAP;
  const zAt = (r) => ((nRows - 1) / 2 - r) * ROW_GAP; // first row in front
  const pad = 0.45;
  const x0 = -width / 2 - pad;
  const x1 = width / 2 + pad;
  const zBack = -depth / 2 - pad;
  const zFront = depth / 2 + pad;
  const thrY = threshold * yScale;

  scene.add(new HemisphereLight(0xe4eefa, 0x0b0f15, 1.7));
  const key = new DirectionalLight(0xffffff, 2.3);
  key.position.set(-5, 10, 7);
  scene.add(key);
  const rim = new DirectionalLight(0x8fb8ff, 0.7);
  rim.position.set(6, 4, -6);
  scene.add(rim);

  // Floor plate
  const floor = new Mesh(
    own(new PlaneGeometry(x1 - x0, zFront - zBack)),
    own(new MeshStandardMaterial({ color: 0x121821, roughness: 1, metalness: 0 })),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.002;
  scene.add(floor);

  // Back and right walls: value grid lines, plus the floor outline
  const ticks = niceTicks(yMax);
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

  // Threshold plane (target / cap)
  const planeGeo = own(new PlaneGeometry(x1 - x0, zFront - zBack));
  const plane = new Mesh(
    planeGeo,
    own(new MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0.14, side: DoubleSide, depthWrite: false })),
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = thrY;
  plane.renderOrder = 2;
  scene.add(plane);
  const planeEdge = new LineSegments(
    own(new EdgesGeometry(planeGeo)),
    own(new LineBasicMaterial({ color: AMBER, transparent: true, opacity: 0.8 })),
  );
  planeEdge.rotation.x = -Math.PI / 2;
  planeEdge.position.y = thrY;
  scene.add(planeEdge);

  // Bars
  const barGeo = own(new BoxGeometry(BAR, 1, BAR));
  barGeo.translate(0, 0.5, 0);
  const bars = [];
  for (let r = 0; r < nRows; r += 1) {
    for (let c = 0; c < nCols; c += 1) {
      const mat = own(new MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.08 }));
      const mesh = new Mesh(barGeo, mat);
      mesh.position.set(xAt(c), 0, zAt(r));
      mesh.scale.y = 0.0001;
      mesh.userData.index = bars.length;
      scene.add(mesh);
      bars.push({
        r,
        c,
        mesh,
        mat,
        value: 0,
        h: 0,
        from: 0,
        to: 0,
        t0: 0,
        dur: 1,
        delay: 0,
        color: new Color(0x2a3443),
        fromColor: new Color(0x2a3443),
        toColor: new Color(0x2a3443),
        dim: false,
        z: zAt(r),
        zFrom: zAt(r),
        zTo: zAt(r),
      });
    }
  }
  const barMeshes = bars.map((b) => b.mesh);

  // HTML labels, positioned by projecting world points each frame
  const colEls = Array.from({ length: nCols }, () => labels.appendChild(node('chart3d-label col')));
  const rowEls = Array.from({ length: nRows }, () => labels.appendChild(node('chart3d-label row')));
  const tickEls = ticks.map((t) => labels.appendChild(node('chart3d-label tick', tickFormat(t))));
  const thrEl = labels.appendChild(node('chart3d-label threshold', thresholdLabel));
  const valEls = showValues ? bars.map(() => labels.appendChild(node('chart3d-label value'))) : null;

  // ---- Camera ----
  const cam = { az: AZ0, el: EL0, zoom: 1.0 };
  let camTween = null;
  const target = new Vector3(0, H * 0.4, 0);
  const corners = [];
  for (const x of [x0, x1]) for (const y of [0, H]) for (const z of [zBack, zFront]) corners.push(new Vector3(x, y, z));
  const tmp = new Vector3();

  const place = (dist) => {
    const effDist = dist / cam.zoom;
    const ce = Math.cos(cam.el);
    camera.position.set(
      target.x + effDist * Math.sin(cam.az) * ce,
      target.y + effDist * Math.sin(cam.el),
      target.z + effDist * Math.cos(cam.az) * ce,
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
      if (tmp.z < -1 || tmp.z > 1 || tmp.x < -0.84 || tmp.x > 0.7 || tmp.y > 0.84 || tmp.y < -0.78) return false;
    }
    return true;
  };
  // Closest distance that keeps the whole chart framed at the current angle.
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

  // ---- Sizing ----
  let W = 1;
  const Hpx = height;
  const resize = () => {
    W = Math.max(1, host.clientWidth);
    renderer.setSize(W, Hpx, false);
    camera.aspect = W / Hpx;
    camera.updateProjectionMatrix();
    invalidate(); // eslint-disable-line no-use-before-define
  };

  const toScreen = (x, y, z) => {
    tmp.set(x, y, z).project(camera);
    return [(tmp.x + 1) * 0.5 * W, (1 - tmp.y) * 0.5 * Hpx];
  };
  const put = (n, [x, y], anchor) => {
    n.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) ${anchor}`;
  };

  const updateLabels = () => {
    const zCol = zFront + 0.2;
    const a = toScreen(xAt(0), 0, zCol)[0];
    const b = toScreen(xAt(nCols - 1), 0, zCol)[0];
    const spacing = nCols > 1 ? Math.abs(b - a) / (nCols - 1) : Infinity;
    const step = spacing < 30 ? Math.ceil(30 / spacing) : 1;
    colEls.forEach((n, c) => {
      put(n, toScreen(xAt(c), 0, zCol), 'translate(-50%, 4px)');
      n.style.visibility = c % step === 0 ? '' : 'hidden';
    });
    // Rows seen nearly edge-on would stack their labels: keep the selected row's label
    // (or the front one) and hide any that collide with it. The legend names every row.
    const rowPos = rowEls.map((n, r) => toScreen(x0, 0, bars[r * nCols].z));
    const order = rowEls.map((_, r) => r).sort((a, b) => Number(rowEls[b].dataset.dim !== '1') - Number(rowEls[a].dataset.dim !== '1') || bars[b * nCols].z - bars[a * nCols].z);
    const shownY = [];
    order.forEach((r) => {
      put(rowEls[r], rowPos[r], 'translate(calc(-100% - 8px), -50%)');
      const clash = shownY.some((y) => Math.abs(y - rowPos[r][1]) < 14);
      rowEls[r].style.visibility = clash ? 'hidden' : '';
      if (!clash) shownY.push(rowPos[r][1]);
    });
    tickEls.forEach((n, i) => put(n, toScreen(x0, ticks[i] * yScale, zBack), 'translate(calc(-100% - 6px), -50%)'));
    put(thrEl, toScreen(x1, thrY, zFront), 'translate(8px, -50%)');
    if (valEls) {
      bars.forEach((bar, i) => {
        put(valEls[i], toScreen(bar.mesh.position.x, bar.h * yScale, bar.mesh.position.z), 'translate(-50%, calc(-100% - 6px))');
      });
    }
  };

  // ---- Hover / tap ----
  const ray = new Raycaster();
  const ndc = new Vector2();
  let hovered = -1;
  let data = { rowLabels: [], colLabelsFor: () => [], format: String, overLabel: '' };

  const pick = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(barMeshes, false)[0];
    return hit ? hit.object.userData.index : -1;
  };

  const updateTip = () => {
    if (hovered < 0) {
      tip.hidden = true;
      return;
    }
    const bar = bars[hovered];
    tipTitle.textContent = `${data.rowLabels[bar.r] ?? ''} · ${data.colLabelsFor(bar.r)[bar.c] ?? ''}`;
    tipValue.textContent =
      bar.value > threshold + 1e-9 && data.overLabel ? `${data.format(bar.value)} · ${data.overLabel}` : data.format(bar.value);
    tip.hidden = false;
    const [x, y] = toScreen(bar.mesh.position.x, Math.max(bar.h * yScale, 0.02), bar.mesh.position.z);
    const half = tip.offsetWidth / 2;
    const cx = clamp(x, half + 4, W - half - 4);
    const cy = Math.max(y, tip.offsetHeight + 14);
    tip.style.transform = `translate(${cx.toFixed(1)}px, ${cy.toFixed(1)}px) translate(-50%, calc(-100% - 10px))`;
  };

  const setHovered = (i) => {
    if (i === hovered) return;
    hovered = i;
    bars.forEach((bar, j) => bar.mat.emissive.copy(j === i ? bar.color : BLACK).multiplyScalar(j === i ? 0.32 : 0));
    updateTip();
    invalidate(); // eslint-disable-line no-use-before-define
  };

  // ---- Render loop (on demand) ----
  let raf = 0;
  let inView = false;
  let started = false;
  let disposed = false;

  const frame = (now) => {
    raf = 0;
    if (!started) return;
    let moving = false;
    for (const bar of bars) {
      const t = reduce ? 1 : clamp((now - bar.t0 - bar.delay) / bar.dur, 0, 1);
      const k = easeOut(t);
      bar.h = bar.from + (bar.to - bar.from) * k;
      bar.mesh.scale.y = Math.max(bar.h * yScale, 0.02);
      bar.z = bar.zFrom + (bar.zTo - bar.zFrom) * easeInOut(t);
      bar.mesh.position.z = bar.z;
      bar.color.copy(bar.fromColor).lerp(bar.toColor, k);
      bar.mat.color.copy(bar.color);
      if (t < 1) moving = true;
    }
    if (hovered >= 0) bars[hovered].mat.emissive.copy(bars[hovered].color).multiplyScalar(0.32);
    if (camTween) {
      const t = reduce ? 1 : clamp((now - camTween.t0) / camTween.dur, 0, 1);
      const k = easeInOut(t);
      cam.az = camTween.az0 + (camTween.az1 - camTween.az0) * k;
      cam.el = camTween.el0 + (camTween.el1 - camTween.el0) * k;
      if (camTween.z0 != null && camTween.z1 != null) {
        cam.zoom = camTween.z0 + (camTween.z1 - camTween.z0) * k;
      }
      if (t >= 1) camTween = null;
      else moving = true;
    }
    frameCamera();
    renderer.render(scene, camera);
    updateLabels();
    if (hovered >= 0) updateTip();
    if (moving && inView && !document.hidden) raf = requestAnimationFrame(frame);
  };

  function invalidate() {
    if (!raf && !disposed) raf = requestAnimationFrame(frame);
  }

  const start = () => {
    started = true;
    labels.style.visibility = '';
    const now = performance.now();
    if (!reduce) {
      const stagger = Math.min(60, 520 / nCols);
      bars.forEach((bar) => {
        bar.from = 0;
        bar.h = 0;
        bar.fromColor.copy(bar.toColor);
        bar.t0 = now;
        bar.dur = 900;
        bar.delay = bar.c * stagger + bar.r * 90;
      });
      camTween = { az0: AZ0 - 30 * DEG, el0: EL0 + 14 * DEG, az1: AZ0, el1: EL0, t0: now, dur: 1400 };
    }
    invalidate();
  };

  const setData = (next, animate) => {
    data = next;
    const now = performance.now();
    const hl = next.highlightRow;
    const slots = Array.from({ length: nRows }, (_, r) => r);
    if (hl != null && hl >= 0 && hl < nRows) {
      slots.splice(slots.indexOf(hl), 1);
      slots.unshift(hl);
    }
    bars.forEach((bar, i) => {
      const zGoal = zAt(slots.indexOf(bar.r));
      const v = Number(next.values?.[bar.r]?.[bar.c] ?? 0);
      const over = v > threshold + 1e-9;
      const dim = next.highlightRow != null && next.highlightRow !== bar.r;
      const goal = over ? OVER.clone() : new Color(next.colors[bar.r % next.colors.length]);
      if (dim) goal.lerp(DIM_TOWARD, 0.6);
      bar.value = v;
      bar.dim = dim;
      if (animate && started) {
        bar.from = bar.h;
        bar.fromColor.copy(bar.color);
        bar.zFrom = bar.z;
      } else {
        bar.from = v;
        bar.h = started ? v : bar.h;
        bar.fromColor.copy(goal);
        if (started) bar.color.copy(goal);
        bar.zFrom = zGoal;
        bar.z = zGoal;
        bar.mesh.position.z = zGoal;
      }
      bar.zTo = zGoal;
      bar.to = v;
      bar.toColor.copy(goal);
      bar.t0 = now;
      bar.dur = bar.zFrom !== bar.zTo ? 700 : 520;
      bar.delay = 0;
      if (valEls) {
        valEls[i].textContent = next.format(v);
        valEls[i].classList.toggle('dim', dim);
        valEls[i].classList.toggle('over', over);
      }
    });
    rowEls.forEach((n, r) => {
      const dimRow = next.highlightRow != null && next.highlightRow !== r;
      n.textContent = next.rowLabels[r] ?? '';
      n.classList.toggle('dim', dimRow);
      n.dataset.dim = dimRow ? '1' : '0';
    });
    const colLabels = next.colLabelsFor(next.highlightRow ?? 0);
    colEls.forEach((n, c) => {
      n.textContent = colLabels[c] ?? '';
    });
    if (hovered >= 0) updateTip();
    invalidate();
  };

  // ---- Pointer input ----
  let drag = null;
  let tapTimer = 0;
  host.dataset.drag = finePointer ? 'idle' : 'off';

  const onDown = (e) => {
    if (e.pointerType === 'touch' || !finePointer || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, az: cam.az, el: cam.el };
    camTween = null;
    canvas.setPointerCapture(e.pointerId);
    host.dataset.drag = 'active';
  };
  const onMove = (e) => {
    if (drag) {
      cam.az = clamp(drag.az - (e.clientX - drag.x) * 0.006, AZ0 - 70 * DEG, AZ0 + 70 * DEG);
      cam.el = clamp(drag.el + (e.clientY - drag.y) * 0.005, 6 * DEG, 62 * DEG);
      setHovered(-1);
      invalidate();
      return;
    }
    if (e.pointerType !== 'touch') setHovered(pick(e.clientX, e.clientY));
  };
  const onUp = (e) => {
    if (drag) {
      drag = null;
      host.dataset.drag = 'idle';
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      return;
    }
    if (e.pointerType === 'touch') {
      setHovered(pick(e.clientX, e.clientY));
      clearTimeout(tapTimer);
      tapTimer = setTimeout(() => setHovered(-1), 2800);
    }
  };
  const onLeave = () => {
    if (!drag) setHovered(-1);
  };
  const onDbl = () => {
    camTween = { az0: cam.az, el0: cam.el, z0: cam.zoom, az1: AZ0, el1: EL0, z1: 1.0, t0: performance.now(), dur: 600 };
    invalidate();
  };
  const onWheel = (e) => {
    e.preventDefault();
    camTween = null;
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    cam.zoom = clamp(cam.zoom * factor, 0.55, 2.6);
    if (hovered >= 0) updateTip();
    invalidate();
  };
  const zoomBy = (factor) => {
    camTween = null;
    cam.zoom = clamp(cam.zoom * factor, 0.55, 2.6);
    if (hovered >= 0) updateTip();
    invalidate();
  };
  const resetView = () => {
    onDbl();
  };

  // Native Three.js HUD zoom/reset controls inside viewport
  const zoomBar = node('chart3d-zoom-bar');
  const zInBtn = document.createElement('button');
  zInBtn.type = 'button';
  zInBtn.className = 'chart3d-zoom-btn';
  zInBtn.textContent = '+';
  zInBtn.title = 'Zoom in';
  zInBtn.setAttribute('aria-label', 'Zoom in 3D view');
  zInBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    zoomBy(1.18);
  });

  const zOutBtn = document.createElement('button');
  zOutBtn.type = 'button';
  zOutBtn.className = 'chart3d-zoom-btn';
  zOutBtn.textContent = '−';
  zOutBtn.title = 'Zoom out';
  zOutBtn.setAttribute('aria-label', 'Zoom out 3D view');
  zOutBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    zoomBy(0.85);
  });

  const zResetBtn = document.createElement('button');
  zResetBtn.type = 'button';
  zResetBtn.className = 'chart3d-zoom-btn';
  zResetBtn.textContent = 'Reset';
  zResetBtn.title = 'Reset camera (or double-click)';
  zResetBtn.setAttribute('aria-label', 'Reset 3D camera');
  zResetBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    resetView();
  });

  zoomBar.append(zInBtn, zOutBtn, zResetBtn);
  host.append(zoomBar);

  const onLost = (e) => e.preventDefault();
  const onRestored = () => invalidate();

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('dblclick', onDbl);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  const io = new IntersectionObserver(
    ([entry]) => {
      inView = entry.isIntersecting;
      if (!inView) return;
      if (!started) start();
      else invalidate();
    },
    { threshold: 0.25 },
  );
  io.observe(host);

  const onVisibility = () => {
    if (!document.hidden) invalidate();
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    setData,
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      clearTimeout(tapTimer);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('dblclick', onDbl);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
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

function toData(p) {
  return {
    values: p.values,
    highlightRow: p.highlightRow ?? null,
    rowLabels: p.rows,
    colLabelsFor: (r) => (p.colLabels ? p.colLabels[r] ?? p.cols : p.cols),
    format: p.format,
    overLabel: p.overLabel,
    colors: p.colors,
  };
}

export default function Bars3D(props) {
  const {
    rows,
    cols,
    yMax,
    threshold,
    thresholdLabel = '',
    showValues = false,
    height = 280,
    ariaLabel,
    onUnsupported,
  } = props;
  const p = {
    format: String,
    colors: DEFAULT_COLORS,
    ...props,
  };
  const hostRef = useRef(null);
  const apiRef = useRef(null);
  const propsRef = useRef(p);
  const unsupportedRef = useRef(onUnsupported);

  useEffect(() => {
    propsRef.current = p;
    unsupportedRef.current = onUnsupported;
  });

  const shape = `${rows.length}x${cols.length}|${yMax}|${threshold}|${thresholdLabel}|${showValues}|${height}`;

  useEffect(() => {
    const current = propsRef.current;
    const api = createChart(hostRef.current, {
      nRows: rows.length,
      nCols: cols.length,
      yMax,
      threshold,
      thresholdLabel,
      showValues,
      height,
      tickFormat: current.tickFormat || current.format,
    });
    if (!api) {
      unsupportedRef.current?.();
      return undefined;
    }
    api.setData(toData(current), false);
    apiRef.current = api;
    return () => {
      api.dispose();
      apiRef.current = null;
    };
    // The scene is rebuilt only when its shape changes; data changes tween in place below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);

  useEffect(() => {
    apiRef.current?.setData(toData(p), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.values, p.highlightRow, p.rows, p.cols, p.colLabels, p.format, p.overLabel, p.colors]);

  return <div ref={hostRef} className="chart3d" style={{ height }} role="img" aria-label={ariaLabel} />;
}
