// Grabado por dos caras: la pieza se corta, se le da la vuelta como la página de un
// libro y se coloca en un hueco que la propia máquina corta en un cartón fijo.
import { contours, pieces, area } from './core.js';

const bounds = l => l.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);

// Contorno del hueco para una pieza de contours(). Mismos argumentos que se usaron al
// cortarla, más la holgura. Devuelve en el mismo sistema (mm, y hacia abajo):
// - loop: contorno del hueco, ya en espejo y ocupando el mismo sitio que la pieza
// - mirror(x): dónde cae, con la pieza girada, lo que antes estaba en x
export function jig(rgba, w, h, mm, opts, clearance = 0.1) {
  const cut = contours(rgba, w, h, mm, opts);
  if (!cut.length) throw new Error('La pieza no tiene contorno de corte');
  if (pieces(cut) > 1) throw new Error('La pieza sale en varios trozos sueltos. Sube la separación para unirlos');
  const ring = opts.ring && { ...opts.ring, w: opts.ring.w + clearance };
  const big = l => l.reduce((a, b) => (area(b) > area(a) ? b : a));
  const b = bounds(big(cut)), mirror = x => b[0] + b[2] - x;
  // Solo el borde exterior: los agujeros de la pieza no hacen falta en el molde
  const hole = big(contours(rgba, w, h, mm, { ...opts, ring, offset: (opts.offset || 0) + clearance }));
  return { loop: hole.map(([x, y]) => [mirror(x), y]).reverse(), mirror };
}

const inside = (poly, x, y) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
};
// Mayor escala (hasta 1) con la que unos puntos, relativos a su centro, caben dentro de poly
export function fitInside(points, [cx, cy], poly) {
  for (let k = 1; k > 0.1; k -= 0.02) if (points.every(([x, y]) => inside(poly, cx + x * k, cy + y * k))) return k;
  return 0.1;
}
