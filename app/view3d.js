// Vista previa 3D interactiva para el generador de cajas (Three.js offline).
import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';

export class BoxViewer3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.disposed = false;
    this.explode = 0;
    this.items = []; // { group, basePos, normal, factor }
    this.boxSize = { w: 100, d: 80, h: 60 };
    this.hasFramed = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x11141c);

    this.camera = new THREE.PerspectiveCamera(40, 1, 1, 5000);
    this.camera.up.set(0, 0, 1);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'default' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 20;
    this.controls.maxDistance = 1500;

    // Iluminación cálida de estudio para resaltar la madera y los dientes sobre fondo oscuro
    this.scene.add(new THREE.AmbientLight(0xf7f3ec, 0.68));
    const key = new THREE.DirectionalLight(0xfff0d8, 1.08);
    key.position.set(165, -215, 265);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xc2d6ff, 0.48);
    fill.position.set(-185, 190, 130);
    this.scene.add(fill);
    const bottom = new THREE.DirectionalLight(0xffe7c8, 0.24);
    bottom.position.set(20, 120, -200);
    this.scene.add(bottom);

    // Rejilla de referencia sutil en el plano Z=0 (girada porque GridHelper está en XZ)
    this.grid = new THREE.GridHelper(320, 16, 0x2a3040, 0x1d222e);
    this.grid.rotation.x = Math.PI / 2;
    this.scene.add(this.grid);

    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.woodMat = new THREE.MeshStandardMaterial({
      color: 0xddb786,
      roughness: 0.74,
      metalness: 0.03,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.edgeMat = new THREE.LineBasicMaterial({ color: 0x593a1c });
    this.textures = [];
    this.extraMats = [];

    this._onResize = () => this.resize();
    this.ro = new ResizeObserver(this._onResize);
    this.ro.observe(canvas.parentElement || canvas);
    this.resize();

    const tick = () => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(tick);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    this.raf = requestAnimationFrame(tick);
  }

  resize() {
    if (this.disposed) return;
    const host = this.canvas.parentElement || this.canvas;
    const w = Math.max(10, host.clientWidth);
    const h = Math.max(10, host.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  setWood([r, g, b]) {
    this.woodMat.color.setRGB(r / 255, g / 255, b / 255);
  }

  _clearMeshes() {
    this.root.traverse(obj => {
      if (obj.geometry) obj.geometry.dispose();
    });
    this.root.clear();
    for (const m of this.extraMats) m.dispose();
    for (const t of this.textures) t.dispose();
    this.extraMats = [];
    this.textures = [];
    this.items = [];
  }

  // panels: salida de makeBox(...)
  // engrave: { bmp, faces: Set<string> } | null
  setPanels(panels, engrave = null, resetCamera = false) {
    if (this.disposed) return;
    this._clearMeshes();
    if (!panels || !panels.length) return;

    // Calcular caja envolvente de la caja montada para centrarla
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const tmp = new THREE.Vector3();

    const built = panels.map(p => {
      const u = new THREE.Vector3(...p.u);
      const v = new THREE.Vector3(...p.v);
      const n = new THREE.Vector3().crossVectors(u, v);
      const o = new THREE.Vector3(...p.o);
      for (const [lx, ly] of p.loop) {
        for (const lz of [0, p.t]) {
          tmp.copy(o).addScaledVector(u, lx).addScaledVector(v, ly).addScaledVector(n, lz);
          if (tmp.x < minX) minX = tmp.x; if (tmp.x > maxX) maxX = tmp.x;
          if (tmp.y < minY) minY = tmp.y; if (tmp.y > maxY) maxY = tmp.y;
          if (tmp.z < minZ) minZ = tmp.z; if (tmp.z > maxZ) maxZ = tmp.z;
        }
      }
      return { p, u, v, n, o };
    });

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = minZ;
    const bw = Math.max(10, maxX - minX);
    const bd = Math.max(10, maxY - minY);
    const bh = Math.max(10, maxZ - minZ);
    this.boxSize = { w: bw, d: bd, h: bh };
    this.root.position.set(-cx, -cy, -cz);

    let engraveTex = null;
    if (engrave && engrave.bmp) {
      // Convertir el dibujo a textura con tono madera quemada sobre fondo transparente
      const src = engrave.bmp;
      const cw = Math.min(512, src.width), ch = Math.min(512, src.height);
      const c = document.createElement('canvas');
      c.width = Math.max(1, cw);
      c.height = Math.max(1, ch);
      const ctx = c.getContext('2d');
      ctx.drawImage(src, 0, 0, c.width, c.height);
      const im = ctx.getImageData(0, 0, c.width, c.height);
      const d = im.data;
      for (let i = 0; i < d.length; i += 4) {
        const a = d[i + 3] / 255;
        if (a < 0.05) { d[i + 3] = 0; continue; }
        const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
        const dark = Math.max(0, 1 - lum) * a;
        d[i] = 48; d[i + 1] = 28; d[i + 2] = 12;
        d[i + 3] = dark < 0.04 ? 0 : Math.round(dark * 235);
      }
      ctx.putImageData(im, 0, 0);
      engraveTex = new THREE.CanvasTexture(c);
      engraveTex.colorSpace = THREE.SRGBColorSpace;
      this.textures.push(engraveTex);
    }

    const hasLiftInsert = panels.some(p => p.name === 'Encaje de la tapa');

    for (const { p, u, v, n, o } of built) {
      const shape = new THREE.Shape();
      p.loop.forEach(([lx, ly], i) => {
        if (i === 0) shape.moveTo(lx, ly);
        else shape.lineTo(lx, ly);
      });
      shape.closePath();

      const geo = new THREE.ExtrudeGeometry(shape, { depth: p.t, bevelEnabled: false, steps: 1 });
      const mesh = new THREE.Mesh(geo, this.woodMat);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 15), this.edgeMat);

      const group = new THREE.Group();
      group.add(mesh, edges);

      // Imagen grabada en la cara exterior (z = p.t)
      if (engraveTex && engrave.faces.has(p.name)) {
        const iw = engrave.bmp.width || 1, ih = engrave.bmp.height || 1;
        const scale = Math.min((p.w * 0.7) / iw, (p.h * 0.7) / ih);
        const pw = iw * scale, ph = ih * scale;
        const pGeo = new THREE.PlaneGeometry(pw, ph);
        const pMat = new THREE.MeshBasicMaterial({ map: engraveTex, transparent: true, depthWrite: false });
        this.extraMats.push(pMat);
        const decal = new THREE.Mesh(pGeo, pMat);
        decal.position.set(p.w / 2, p.h / 2, p.t + 0.15);
        group.add(decal);
      }

      const basis = new THREE.Matrix4().makeBasis(u, v, n);
      group.quaternion.setFromRotationMatrix(basis);
      group.position.copy(o);
      this.root.add(group);

      // Si hay tapa suelta con encaje, separar un poco más la tapa para que se distinga el encaje
      let factor = 1;
      if (hasLiftInsert && p.name === 'Tapa') factor = 1.45;
      else if (p.name === 'Encaje de la tapa') factor = 0.85;

      this.items.push({ group, basePos: o.clone(), normal: n.clone(), factor });
    }

    this.setExplode(this.explode);

    if (!this.hasFramed || resetCamera) {
      const diag = Math.hypot(bw, bd, bh);
      const dist = Math.max(80, diag * 1.35);
      this.camera.position.set(dist * 0.72, -dist * 0.82, dist * 0.58);
      this.controls.target.set(0, 0, bh / 2);
      this.controls.update();
      this.hasFramed = true;
    }
  }

  setExplode(value) {
    this.explode = Math.max(0, Math.min(1, value));
    const maxDim = Math.max(this.boxSize.w, this.boxSize.d, this.boxSize.h);
    const dist = maxDim * 0.42 * this.explode;
    for (const it of this.items) {
      it.group.position.copy(it.basePos).addScaledVector(it.normal, dist * it.factor);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this._clearMeshes();
    this.woodMat.dispose();
    this.edgeMat.dispose();
    this.grid.geometry.dispose();
    if (Array.isArray(this.grid.material)) this.grid.material.forEach(m => m.dispose());
    else this.grid.material.dispose();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
