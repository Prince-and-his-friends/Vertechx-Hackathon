import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/**
 * Atmospheric WebGL backdrop (desktop /hq, /forensics, /audit only — see ambientMode.js).
 * Deep starfield + orbital telemetry ring with an amber marker + planet-limb glow,
 * ACES Filmic tone mapping and a selective (high-threshold) bloom.
 * Sits behind the UI (pointer-events: none) and never competes with text.
 *
 * Budget: DPR ≤ 1.5, paused when the tab is hidden, auto-throttles to 30 fps,
 * reports failure (→ CSS fallback) if the first second runs below 30 fps.
 * Everything is disposed on unmount (geometries, materials, targets, context).
 */
export default function SpaceCanvas({ onReady, onFail, probe = true }) {
  const hostRef = useRef(null);
  const readyRef = useRef(onReady);
  const failRef = useRef(onFail);
  const probeRef = useRef(probe);

  useEffect(() => {
    readyRef.current = onReady;
    failRef.current = onFail;
  }, [onReady, onFail]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch {
      failRef.current?.('no-webgl');
      return undefined;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(dpr);
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#05070b');

    const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 400);
    camera.position.set(0, 0, 30);

    // ---- Nebula backdrop (full-screen gradient quad far behind everything) ----
    const nebulaMat = new THREE.ShaderMaterial({
      depthWrite: false,
      uniforms: { uTime: { value: 0 }, uAspect: { value: window.innerWidth / window.innerHeight } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.9999, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform float uTime;
        uniform float uAspect;
        float blob(vec2 p, vec2 c, vec2 r) { vec2 d = (p - c) / r; return exp(-dot(d, d)); }
        void main() {
          vec2 p = vec2(vUv.x * uAspect, vUv.y);
          float t = uTime * 0.03;
          vec3 col = vec3(0.012, 0.018, 0.03);
          col += vec3(0.06, 0.22, 0.36) * 0.55 * blob(p, vec2(0.78 * uAspect + sin(t) * 0.04, 1.05), vec2(0.55 * uAspect, 0.45));
          col += vec3(0.04, 0.2, 0.18) * 0.35 * blob(p, vec2(0.08 * uAspect, -0.05 + cos(t) * 0.03), vec2(0.45 * uAspect, 0.4));
          col += vec3(0.35, 0.2, 0.02) * 0.10 * blob(p, vec2(0.3 * uAspect, 1.0), vec2(0.3 * uAspect, 0.25));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const nebula = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), nebulaMat);
    nebula.frustumCulled = false;
    nebula.renderOrder = -10;
    scene.add(nebula);

    // ---- Starfield (custom points shader: size attenuation + twinkle) ----
    const STAR_COUNT = 3200;
    const positions = new Float32Array(STAR_COUNT * 3);
    const colors = new Float32Array(STAR_COUNT * 3);
    const sizes = new Float32Array(STAR_COUNT);
    const phases = new Float32Array(STAR_COUNT);
    const palette = [new THREE.Color('#f8fafc'), new THREE.Color('#bae6fd'), new THREE.Color('#67e8f9'), new THREE.Color('#fcd34d')];
    for (let i = 0; i < STAR_COUNT; i += 1) {
      const r = 45 + Math.random() * 140;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.7;
      positions[i * 3 + 2] = -Math.abs(r * Math.cos(phi)) - 10;
      const roll = Math.random();
      const c = roll < 0.72 ? palette[0] : roll < 0.88 ? palette[1] : roll < 0.97 ? palette[2] : palette[3];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
      sizes[i] = Math.random() < 0.04 ? 2.6 + Math.random() * 1.6 : 0.7 + Math.random() * 1.2;
      phases[i] = Math.random() * Math.PI * 2;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    const starMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      uniforms: { uTime: { value: 0 }, uPixelRatio: { value: dpr } },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aPhase;
        uniform float uTime;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vTwinkle;
        void main() {
          vColor = color;
          vTwinkle = 0.65 + 0.35 * sin(uTime * 1.3 + aPhase);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uPixelRatio * (60.0 / -mv.z);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vTwinkle;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d);
          gl_FragColor = vec4(vColor * vTwinkle, a * vTwinkle);
        }
      `,
    });
    const stars = new THREE.Points(starGeo, starMat);
    scene.add(stars);

    // ---- Orbital telemetry system ----
    const orbit = new THREE.Group();
    orbit.position.set(9, -2, -6);
    orbit.rotation.set(-1.15, 0.18, 0.32);
    scene.add(orbit);

    const ringRadius = 16;
    const ringPts = [];
    for (let i = 0; i <= 256; i += 1) {
      const a = (i / 256) * Math.PI * 2;
      ringPts.push(new THREE.Vector3(Math.cos(a) * ringRadius, Math.sin(a) * ringRadius, 0));
    }
    const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
    const ringMat = new THREE.LineBasicMaterial({ color: new THREE.Color('#38bdf8'), transparent: true, opacity: 0.42 });
    const ring = new THREE.Line(ringGeo, ringMat);
    orbit.add(ring);

    const outerGeo = new THREE.BufferGeometry().setFromPoints(ringPts.map((p) => p.clone().multiplyScalar(1.32)));
    const outerMat = new THREE.LineDashedMaterial({ color: new THREE.Color('#67e8f9'), dashSize: 0.5, gapSize: 0.9, transparent: true, opacity: 0.18 });
    const outer = new THREE.Line(outerGeo, outerMat);
    outer.computeLineDistances();
    orbit.add(outer);

    // tick marks on the inner ring
    const tickPts = [];
    for (let i = 0; i < 72; i += 1) {
      const a = (i / 72) * Math.PI * 2;
      const len = i % 6 === 0 ? 0.9 : 0.4;
      tickPts.push(
        new THREE.Vector3(Math.cos(a) * ringRadius, Math.sin(a) * ringRadius, 0),
        new THREE.Vector3(Math.cos(a) * (ringRadius + len), Math.sin(a) * (ringRadius + len), 0),
      );
    }
    const tickGeo = new THREE.BufferGeometry().setFromPoints(tickPts);
    const tickMat = new THREE.LineBasicMaterial({ color: new THREE.Color('#38bdf8'), transparent: true, opacity: 0.3 });
    orbit.add(new THREE.LineSegments(tickGeo, tickMat));

    // amber marker (HDR colour so only it blooms) + fading trail
    const markerGeo = new THREE.SphereGeometry(0.22, 20, 20);
    const markerMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(4.2, 2.4, 0.45) });
    const marker = new THREE.Mesh(markerGeo, markerMat);
    orbit.add(marker);

    const haloGeo = new THREE.RingGeometry(0.42, 0.5, 40);
    const haloMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#fbbf24'), transparent: true, opacity: 0.55, side: THREE.DoubleSide });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    orbit.add(halo);

    const TRAIL = 64;
    const trailPos = new Float32Array(TRAIL * 3);
    const trailCol = new Float32Array(TRAIL * 3);
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
    trailGeo.setAttribute('color', new THREE.BufferAttribute(trailCol, 3));
    const trailMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    const trail = new THREE.Line(trailGeo, trailMat);
    orbit.add(trail);

    // ---- Planet limb (fresnel rim, only the top arc is visible at the bottom) ----
    const planetGeo = new THREE.SphereGeometry(60, 96, 96);
    const planetMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color('#38bdf8') } },
      vertexShader: /* glsl */ `
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          float f = pow(1.0 - max(dot(vNormal, vView), 0.0), 3.2);
          vec3 base = vec3(0.008, 0.012, 0.02);
          gl_FragColor = vec4(base + uColor * f * 1.35, 1.0);
        }
      `,
    });
    const planet = new THREE.Mesh(planetGeo, planetMat);
    planet.position.set(-6, -91, -30);
    scene.add(planet);

    // ---- Post: render → selective bloom → output (ACES + sRGB) ----
    const composer = new EffectComposer(renderer);
    composer.setPixelRatio(dpr);
    composer.setSize(window.innerWidth, window.innerHeight);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth / 2, window.innerHeight / 2), 0.55, 0.55, 0.82);
    composer.addPass(bloom);
    const outputPass = new OutputPass();
    composer.addPass(outputPass);

    // ---- Interaction: damped cursor parallax ----
    const target = { x: 0, y: 0 };
    const current = { x: 0, y: 0 };
    const onPointer = (e) => {
      target.x = (e.clientX / window.innerWidth) * 2 - 1;
      target.y = (e.clientY / window.innerHeight) * 2 - 1;
    };
    window.addEventListener('pointermove', onPointer, { passive: true });

    const onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      bloom.resolution.set(w / 2, h / 2);
      nebulaMat.uniforms.uAspect.value = w / h;
    };
    window.addEventListener('resize', onResize);

    // ---- Loop with visibility pause, FPS probe and 30 fps throttle ----
    let raf = 0;
    let running = true;
    let disposed = false;
    let last = performance.now();
    let elapsed = 0;
    let probeFrames = 0;
    let probeStart = last;
    let probeDone = false;
    let slowSince = 0;
    let throttle = false;
    let skip = false;
    let readySent = false;
    const angleScratch = new THREE.Vector3();

    const frame = (now) => {
      if (disposed || !running) return;
      raf = requestAnimationFrame(frame);
      const dt = Math.min((now - last) / 1000, 0.1);
      const frameMs = now - last;
      last = now;

      if (throttle) {
        skip = !skip;
        if (skip) return;
      }

      // FPS probe over the first second → fall back to CSS when the GPU is too slow
      if (!probeDone) {
        probeFrames += 1;
        if (now - probeStart >= 1000) {
          probeDone = true;
          const fps = (probeFrames * 1000) / (now - probeStart);
          host.dataset.fps = fps.toFixed(1);
          if (fps < 30 && probeRef.current) {
            failRef.current?.('slow-gpu');
            return;
          }
        }
      } else if (frameMs > 20) {
        slowSince = slowSince || now;
        if (!throttle && now - slowSince > 2000) throttle = true;
      } else {
        slowSince = 0;
      }

      elapsed += dt;
      current.x += (target.x - current.x) * 0.06;
      current.y += (target.y - current.y) * 0.06;

      camera.position.x = current.x * 1.6;
      camera.position.y = -current.y * 1.0;
      camera.lookAt(0, 0, -20);

      stars.rotation.y = elapsed * 0.004 + current.x * 0.02;
      stars.rotation.x = current.y * 0.015;
      starMat.uniforms.uTime.value = elapsed;
      nebulaMat.uniforms.uTime.value = elapsed;

      orbit.rotation.z = 0.32 + elapsed * 0.02;
      const a = elapsed * 0.32;
      marker.position.set(Math.cos(a) * ringRadius, Math.sin(a) * ringRadius, 0);
      halo.position.copy(marker.position);
      halo.lookAt(camera.position.clone().applyMatrix4(orbit.matrixWorld.clone().invert()));
      halo.scale.setScalar(1 + 0.25 * Math.sin(elapsed * 3));
      for (let i = 0; i < TRAIL; i += 1) {
        const ta = a - i * 0.018;
        angleScratch.set(Math.cos(ta) * ringRadius, Math.sin(ta) * ringRadius, 0);
        trailPos[i * 3] = angleScratch.x;
        trailPos[i * 3 + 1] = angleScratch.y;
        trailPos[i * 3 + 2] = 0;
        const fade = 1 - i / TRAIL;
        trailCol[i * 3] = 1.6 * fade;
        trailCol[i * 3 + 1] = 0.95 * fade;
        trailCol[i * 3 + 2] = 0.2 * fade;
      }
      trailGeo.attributes.position.needsUpdate = true;
      trailGeo.attributes.color.needsUpdate = true;

      composer.render(dt);

      if (!readySent) {
        readySent = true;
        readyRef.current?.();
      }
    };
    raf = requestAnimationFrame(frame);

    const onVisibility = () => {
      if (document.hidden) {
        running = false;
        cancelAnimationFrame(raf);
      } else if (!running && !disposed) {
        running = true;
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const onContextLost = (e) => {
      e.preventDefault();
      failRef.current?.('context-lost');
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    return () => {
      disposed = true;
      running = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);

      scene.traverse((obj) => {
        obj.geometry?.dispose?.();
        const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
        mats.forEach((m) => {
          Object.values(m.uniforms || {}).forEach((u) => u?.value?.isTexture && u.value.dispose());
          m.map?.dispose?.();
          m.dispose();
        });
      });
      bloom.dispose();
      outputPass.dispose?.();
      composer.renderTarget1?.dispose();
      composer.renderTarget2?.dispose();
      composer.dispose?.();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={hostRef} className="space-canvas-host-inner" style={{ position: 'absolute', inset: 0 }} />;
}
