import earcut from 'earcut';
import {EXTENT} from '../extent.ts';

// A port of MapLibre Native's `namespace roof` (src/mln/renderer/buckets/fill_extrusion_bucket.cpp) and of its
// straight skeleton (src/mln/renderer/buckets/roof_skeleton.hpp), function for function. The regression set is
// test/roofs/fixtures.txt, run by roof.test.ts as test/roofs/roof_test.cpp runs it in the native fork.

/// Roof shapes for `fill-extrusion-roof-shape` (OpenStreetMap Simple 3D Buildings). The roof replaces the flat top of
/// the extrusion: a mesh whose vertices carry a rise above the building height (metres) and a lighting normal. The
/// building's walls are still drawn to `fill-extrusion-height`; where a roof edge rises above that (gable ends, the
/// high side of a skillion) a vertical "skirt" closes the gap.
export type RoofShape =
    'flat' | 'gabled' | 'hipped' | 'half-hipped' | 'pyramidal' | 'dome' | 'onion' | 'cone' | 'skillion' | 'gambrel' |
    'mansard' | 'round' | 'gabled_height_moved' | 'saltbox' | 'side_hipped' | 'side_half-hipped' |
    'hipped-and-gabled' | 'bellcast_gable' | 'crosspitched' | 'sawtooth' | 'butterfly' | 'concave' | 'many' |
    'tree' | 'tree-conifer' | 'tree-pine';

export type Point = {x: number; y: number};
export type Ring = Point[];
export type Normal = [number, number, number];

export type RoofVertex = {x: number; y: number; rise: number; n: Normal};
export type RoofMesh = {
    vertices: RoofVertex[];
    triangles: [number, number, number][];
};

/// A line `dot(p, n) = k` in tile units, used to cut the footprint into planar roof faces.
type Line = {n: Point; k: number};
function side(line: Line, p: Point): number { return p.x * line.n.x + p.y * line.n.y - line.k; }

export const onLineEps = 0.05; // tile units

// The standard library's semantics, where they differ from Math's (NaN, and which of two equal values is returned).
function min(a: number, b: number): number { return b < a ? b : a; }
function max(a: number, b: number): number { return a < b ? b : a; }
function clamp(v: number, lo: number, hi: number): number { return v < lo ? lo : hi < v ? hi : v; }
/// std::lround: halfway cases away from zero (Math.round rounds them up).
function lround(v: number): number { return v < 0 ? -Math.round(-v) : Math.round(v); }

/// mapbox::earcut on one ring: the indices of its triangles.
function earcutRing(ring: Ring): number[] {
    const flat: number[] = [];
    for (const p of ring) flat.push(p.x, p.y);
    return earcut(flat);
}

function emptyMesh(): RoofMesh { return {vertices: [], triangles: []}; }

export function signedArea(r: Ring): number {
    let a = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j].x + r[i].x) * (r[j].y - r[i].y);
    return a / 2;
}

export function centroid(r: Ring): Point {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const f = r[j].x * r[i].y - r[i].x * r[j].y;
        a += f;
        cx += (r[j].x + r[i].x) * f;
        cy += (r[j].y + r[i].y) * f;
    }
    if (Math.abs(a) < 1e-9) {
        for (const p of r) {
            cx += p.x;
            cy += p.y;
        }
        return {x: cx / r.length, y: cy / r.length};
    }
    return {x: cx / (3 * a), y: cy / (3 * a)};
}

/// Whether the segment a→b lies along the ring's outline: both ends and its middle on one of the ring's edges.
export function onOutline(ring: Ring, a: Point, b: Point): boolean {
    const near = (p: Point, s: Point, e: Point) => {
        const dx = e.x - s.x, dy = e.y - s.y, l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? clamp(((p.x - s.x) * dx + (p.y - s.y) * dy) / l2, 0.0, 1.0) : 0.0;
        return Math.hypot(p.x - (s.x + dx * t), p.y - (s.y + dy * t)) < onLineEps * 4;
    };
    const m = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2};
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        if (near(a, ring[j], ring[i]) && near(b, ring[j], ring[i]) && near(m, ring[j], ring[i])) return true;
    }
    return false;
}

/// Sutherland–Hodgman against one half-plane: the part of `ring` with `side <= 0` (left) and `side >= 0` (right).
export function split(ring: Ring, line: Line): {left: Ring; right: Ring} {
    let left: Ring = [], right: Ring = [];
    const n = ring.length;
    for (let i = 0; i < n; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        const sa = side(line, a), sb = side(line, b);
        if (sa <= onLineEps) left.push(a);
        if (sa >= -onLineEps) right.push(a);
        if ((sa < -onLineEps && sb > onLineEps) || (sa > onLineEps && sb < -onLineEps)) {
            const t = sa / (sa - sb);
            const x = {x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t};
            left.push(x);
            right.push(x);
        }
    }
    const clean = (r: Ring): Ring => {
        const out: Ring = [];
        for (const p of r) {
            if (out.length === 0 || Math.abs(out[out.length - 1].x - p.x) > 1e-6 || Math.abs(out[out.length - 1].y - p.y) > 1e-6)
                out.push(p);
        }
        if (out.length > 1 && Math.abs(out[0].x - out[out.length - 1].x) < 1e-6 &&
            Math.abs(out[0].y - out[out.length - 1].y) < 1e-6)
            out.pop();
        if (out.length < 3 || Math.abs(signedArea(out)) < 1e-3) return [];
        return out;
    };
    left = clean(left);
    right = clean(right);
    return {left, right};
}

export function area2(a: Point, b: Point, c: Point): number {
    return (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
}

/// The footprint in convex pieces, each wound as the footprint is (Hertel–Mehlhorn: its triangles, merged across
/// every diagonal that leaves both corners convex). A line cuts a convex piece in two pieces; it cuts a footprint that
/// bends back on itself into several, and `split` hands those over as one ring joined by seams along the line, which
/// earcut then fills across: the Stadtbahn station Oberdöbling in Vienna, a crescent, had its round roof drawn over
/// the courtyard its curve wraps (109% of the footprint), and a house in Graz's Sackstraße (way 156268905) a sliver of
/// roof over the light well cut into its back.
export function convexParts(ring: Ring): Ring[] {
    const n = ring.length;
    const s = signedArea(ring) < 0 ? -1 : 1;
    const reflex = (a: Point, b: Point, c: Point) => s * area2(a, b, c) < -1e-9;
    let convex = true;
    for (let i = 0; i < n && convex; i++) convex = !reflex(ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n]);
    if (convex) return [ring];
    const idx = earcutRing(ring);
    if (idx.length < 3) return [ring];
    const parts: number[][] = [];
    for (let i = 0; i + 2 < idx.length; i += 3) {
        const t = [idx[i], idx[i + 1], idx[i + 2]];
        if (s * area2(ring[t[0]], ring[t[1]], ring[t[2]]) < 0) [t[1], t[2]] = [t[2], t[1]];
        parts.push(t);
    }
    // directed edge -> the part it bounds (a std::map in the C++: its keys are walked in order below)
    const key = (a: number, b: number) => a * 4294967296 + b;
    const owner = new Map<number, number>();
    for (let k = 0; k < parts.length; k++)
        for (let i = 0; i < 3; i++) owner.set(key(parts[k][i], parts[k][(i + 1) % 3]), k);
    const diagonals: [number, number][] = [];
    for (const e of owner.keys()) {
        const first = Math.floor(e / 4294967296), second = e % 4294967296;
        if (first < second && owner.has(key(second, first))) diagonals.push([first, second]);
    }
    diagonals.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    for (const [a, b] of diagonals) {
        const ia = owner.get(key(a, b)), ib = owner.get(key(b, a));
        if (ia === undefined || ib === undefined || ia === ib) continue;
        const P = ia, Q = ib;
        // P runs b .. a (a→b closes it), Q runs a .. b; together, without the diagonal, b .. a .. b.
        const rotate = (v: number[], at: number) => {
            const i = v.indexOf(at);
            return i < 0 ? v.slice() : v.slice(i).concat(v.slice(0, i));
        };
        const p = rotate(parts[P], b), q = rotate(parts[Q], a);
        const m = p.concat(q.slice(1, q.length - 1));
        const ai = p.length - 1, mn = m.length;
        if (reflex(ring[m[mn - 1]], ring[m[0]], ring[m[1]]) || reflex(ring[m[ai - 1]], ring[m[ai]], ring[m[ai + 1]]))
            continue;
        owner.delete(key(a, b));
        owner.delete(key(b, a));
        for (let i = 0; i + 1 < q.length; i++) owner.set(key(q[i], q[i + 1]), P);
        parts[P] = m;
        parts[Q] = [];
    }
    const out: Ring[] = [];
    for (const part of parts) {
        if (part.length === 0) continue;
        out.push(part.map(i => ring[i]));
    }
    return out;
}

/// The footprint cut along `lines` into pieces that tile it exactly, nothing twice and nothing outside it.
export function cut(ring: Ring, lines: Line[]): Ring[] {
    if (lines.length === 0) return [ring];
    const out: Ring[] = [];
    for (const part of convexParts(ring)) {
        let pieces: Ring[] = [part];
        for (const line of lines) {
            const next: Ring[] = [];
            for (const piece of pieces) {
                const {left: l, right: r} = split(piece, line);
                if (l.length) next.push(l);
                if (r.length) next.push(r);
            }
            pieces = next;
            if (pieces.length > 400) break; // pathological footprint: stop refining
        }
        for (const piece of pieces) out.push(piece);
    }
    return out;
}

/// Winding of the flat top as the existing code emits it (earcut indices i0, i2, i1): every non-vertical roof
/// triangle must have the same 2D orientation so that face culling treats it as front-facing.
export function topOrientation(ring: Ring): number {
    const idx = earcutRing(ring);
    if (idx.length < 3) return 1;
    const a = area2(ring[idx[0]], ring[idx[2]], ring[idx[1]]);
    return a < 0 ? -1 : 1;
}

class Builder {
    mesh: RoofMesh = emptyMesh();
    metersPerUnit: number;
    orientation: number; // from topOrientation

    constructor(metersPerUnit: number, orientation: number) {
        this.metersPerUnit = metersPerUnit;
        this.orientation = orientation;
    }

    add(p: Point, rise: number, n: Normal): number {
        this.mesh.vertices.push({x: p.x, y: p.y, rise, n: [n[0], n[1], n[2]]});
        return this.mesh.vertices.length - 1;
    }
    /// A surface triangle (not vertical): orientation enforced. `underside` for faces that overhang the walls
    /// (an onion's bulge seen from below): they must face down and out, or back-face culling removes them and the
    /// bulb looks detached from the tower.
    tri(a: number, b: number, c: number, underside = false) {
        const v = this.mesh.vertices;
        const s = area2(v[a], v[b], v[c]);
        if (Math.abs(s) < 1e-9) return;
        if (((s < 0 ? -1 : 1) === this.orientation) !== underside) {
            this.mesh.triangles.push([a, b, c]);
        } else {
            this.mesh.triangles.push([a, c, b]);
        }
    }
    faceNormal(a: RoofVertex, b: RoofVertex, c: RoofVertex): Normal {
        const mpu = this.metersPerUnit;
        const ux = (b.x - a.x) * mpu, uy = (b.y - a.y) * mpu, uz = b.rise - a.rise;
        const vx = (c.x - a.x) * mpu, vy = (c.y - a.y) * mpu, vz = c.rise - a.rise;
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        if (nz < 0) {
            nx = -nx;
            ny = -ny;
            nz = -nz;
        }
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (l < 1e-12) return [0, 0, 1];
        return [nx / l, ny / l, nz / l];
    }
    /// A vertical face between the wall top (rise 0) and the roof edge, in the wall's own winding: the same pattern
    /// as the extruded walls for a ring edge a→b, so it faces the same way they do.
    skirt(a: Point, ra: number, b: Point, rb: number) { this.wall(a, 0, ra, b, 0, rb); }
    /// The same between two heights of the roof: a step inside it, seen from the lower side, for an edge a→b of the
    /// higher piece (wound as the footprint).
    wall(a: Point, la: number, ra: number, b: Point, lb: number, rb: number) {
        if (ra - la < 0.01 && rb - lb < 0.01) return;
        let nx = -(b.y - a.y), ny = (b.x - a.x);
        const l = Math.sqrt(nx * nx + ny * ny);
        if (l < 1e-9) return;
        nx /= l;
        ny /= l;
        const n: Normal = [nx, ny, 0];
        const b0 = this.add(b, lb, n), a0 = this.add(a, la, n), bt = this.add(b, rb, n), at = this.add(a, ra, n);
        this.mesh.triangles.push([b0, a0, bt]);
        this.mesh.triangles.push([bt, a0, at]);
    }
}

function vertex(p: Point, rise: number): RoofVertex { return {x: p.x, y: p.y, rise, n: [0, 0, 0]}; }

/// Local frame of a footprint: unit axis `u` (the ridge direction), `v` across it, extents around the centre.
class Frame {
    c: Point = {x: 0, y: 0};
    u: Point = {x: 0, y: 0};
    v: Point = {x: 0, y: 0};
    a0 = 0; d0 = 0; hl = 0; hw = 0; // centre and half extents along u / v
    a(p: Point): number { return (p.x - this.c.x) * this.u.x + (p.y - this.c.y) * this.u.y - this.a0; }
    d(p: Point): number { return (p.x - this.c.x) * this.v.x + (p.y - this.c.y) * this.v.y - this.d0; }
    /// The line  alpha*a' + beta*d' = gamma  as a cut line in tile coordinates.
    line(alpha: number, beta: number, gamma: number): Line {
        const u = this.u, v = this.v, c = this.c;
        const n = {x: alpha * u.x + beta * v.x, y: alpha * u.y + beta * v.y};
        const k = gamma + alpha * this.a0 + beta * this.d0 + n.x * c.x + n.y * c.y;
        return {n, k};
    }
}

/// The long side of the smallest rectangle around the footprint whose long side lies along one of its walls: where
/// OSM2World puts the ridge of a roof that gives no direction (`roof:orientation=along`, its default), and so do we.
/// Not the longest single edge: a church's longest edge can be a side chapel's, or the diagonal of a chamfered corner.
/// And along a wall, where OSM2World takes any edge of the hull: on two blocks set off from each other (the
/// Éneklőkanonoki ház in Veszprém) the smallest rectangle lay along the hull's edge across the step, and the ridge
/// ran diagonally over both, parallel to no wall. On a rectangle the two are the same.
export function longSideDirection(r: Ring): Point {
    let bestArea = 1e300, fallbackArea = 1e300;
    let dir = {x: 1, y: 0}, fallback = {x: 1, y: 0};
    for (let i = 0; i < r.length; i++) {
        const a = r[i];
        const b = r[(i + 1) % r.length];
        const dx = b.x - a.x, dy = b.y - a.y, l = Math.sqrt(dx * dx + dy * dy);
        if (l < 1e-9) continue;
        const u = {x: dx / l, y: dy / l};
        let amin = 1e300, amax = -1e300, dmin = 1e300, dmax = -1e300;
        for (const p of r) {
            const pa = p.x * u.x + p.y * u.y, pd = -p.x * u.y + p.y * u.x;
            amin = min(amin, pa); amax = max(amax, pa); dmin = min(dmin, pd); dmax = max(dmax, pd);
        }
        // The ridge along this wall: the footprint as long along it as across it at least, or the ridge would be
        // square to it and, where the walls are not quite square to each other, parallel to none of them.
        const area = (amax - amin) * (dmax - dmin);
        if (amax - amin >= dmax - dmin && area < bestArea) { bestArea = area; dir = u; }
        if (amax - amin < dmax - dmin && area < fallbackArea) { fallbackArea = area; fallback = {x: -u.y, y: u.x}; }
    }
    return bestArea < 1e300 ? dir : fallback;
}

export function frame(ring: Ring, u: Point): Frame {
    const f = new Frame();
    f.c = centroid(ring);
    f.u = u;
    f.v = {x: -u.y, y: u.x};
    let amin = 1e300, amax = -1e300, dmin = 1e300, dmax = -1e300;
    f.a0 = 0;
    f.d0 = 0;
    for (const p of ring) {
        const a = f.a(p), d = f.d(p);
        amin = min(amin, a);
        amax = max(amax, a);
        dmin = min(dmin, d);
        dmax = max(dmax, d);
    }
    f.a0 = (amin + amax) / 2;
    f.d0 = (dmin + dmax) / 2;
    f.hl = max((amax - amin) / 2, 1e-3);
    f.hw = max((dmax - dmin) / 2, 1e-3);
    return f;
}

/// Compass degrees (0 = north, 90 = east) to a unit vector in tile coordinates (y down).
export function compass(degrees: number): Point {
    const r = degrees * Math.PI / 180;
    return {x: Math.sin(r), y: -Math.cos(r)};
}

/// Whether a footprint is built of wings: square corners only, and not one rectangle. A nave with an apse or a
/// chapel at an angle is not (OSM2World's one ridge suits it: the Franziskanerkirche, the Stadtpfarrkirche in Graz),
/// nor a house that is nearly a rectangle with a notch or a bay (the Gemaltes Haus), whose skeleton is a hipped roof
/// with nothing to stand up.
export function onWings(ring: Ring): boolean {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
        const a = ring[(i + n - 1) % n], p = ring[i], c = ring[(i + 1) % n];
        const ux = p.x - a.x, uy = p.y - a.y, vx = c.x - p.x, vy = c.y - p.y;
        const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
        if (lu < 1e-9 || lv < 1e-9) continue;
        const cosine = (ux * vx + uy * vy) / (lu * lv);
        if (cosine > 0.94) continue;                 // straight on, or a bend of up to 20°
        if (Math.abs(cosine) > 0.34) return false;   // more than 20° off square
    }
    const fr = frame(ring, longSideDirection(ring));
    return Math.abs(signedArea(ring)) < 0.9 * 4 * fr.hw * fr.hl;
}

/// The straight skeleton of a footprint: the roof every edge would make if it rose at the same pitch, which is what a
/// hipped roof is on any footprint, and what a gabled one is once its hip ends are stood up as gable walls. UrbanEye3D
/// (the JOSM plugin mappers check their 3D buildings with) roofs every non-rectangular hipped footprint this way, so a
/// church mapped as one cross-shaped part gets its nave and transept ridges crossing, and an L-shaped house gets a
/// ridge that turns the corner.
///
/// The wavefront is simulated event by event: at each step every candidate event is computed afresh from the current
/// wavefront and the earliest one is applied, so no event can go stale (footprints are tens of vertices, so the
/// quadratic step is cheap). Building footprints are full of exact coincidences -- two wings of the same width,
/// integer tile coordinates -- which a straight skeleton handles badly, so the vertices are first nudged by a
/// hundred-thousandth of the footprint's size: every tie becomes two events a hair apart, and the roof is the same to
/// the eye. Anything that still goes wrong (an event that cannot be resolved, faces that do not add up to the
/// footprint) returns nothing, and the caller falls back to its own roof.
export namespace skeleton {
    export type V2 = {x: number; y: number};
    export function add(a: V2, b: V2): V2 { return {x: a.x + b.x, y: a.y + b.y}; }
    export function sub(a: V2, b: V2): V2 { return {x: a.x - b.x, y: a.y - b.y}; }
    export function mul(a: V2, s: number): V2 { return {x: a.x * s, y: a.y * s}; }
    export function dot(a: V2, b: V2): number { return a.x * b.x + a.y * b.y; }
    export function cross(a: V2, b: V2): number { return a.x * b.y - a.y * b.x; }

    /// One roof face: the region one footprint edge sweeps. `pts[0] -> pts[1]` is that edge; the rest climbs the roof
    /// and comes back down to `pts[0]`. `t` is each point's distance from the edge's line, so its rise is `t * pitch`.
    export type Face = {
        pts: V2[];
        t: number[];
        along: V2[]; // the footprint's corners the edge was straightened through (bends under 1°), in order
        hip: V2[];   // a half-hipped end: the wall's two top corners, the ridge's end above (`standGables`)
    };
    export type Result = {
        faces: Face[];
        maxT: number; // the highest point's distance from its edge: the ridge
    };

    type Edge = {
        a: V2; b: V2; d: V2; n: V2; // d along, n inward
        k: number;                  // n . x = k + t is the edge's line at time t
    };
    type Vertex = {
        o: V2;      // where it was born
        t0: number; // when
        s: V2;      // velocity
        eL: number; eR: number;
        prev: number; next: number;
        alive: boolean; reflex: boolean;
    };
    function at(v: Vertex, t: number): V2 { return add(v.o, mul(v.s, t - v.t0)); }
    type Arc = {a: V2; b: V2; e1: number; e2: number};

    function signedArea(r: V2[]): number {
        let a = 0;
        for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += cross(r[j], r[i]);
        return a / 2;
    }

    /// Velocity of the vertex between two edges' lines as both move inward at unit speed.
    function velocity(a: Edge, b: Edge): V2 | null {
        const det = cross(a.n, b.n);
        if (Math.abs(det) < 1e-12) {
            if (dot(a.n, b.n) > 0) return a.n; // collinear: moves with them
            return null;                       // a spike
        }
        return {x: (b.n.y - a.n.y) / det, y: (a.n.x - b.n.x) / det};
    }

    export function compute(input: V2[]): Result | null {
        let ring = input.slice();
        // Clean: no repeated points, no straight-through vertices (they would only split a face in two).
        let minX = 1e300, minY = 1e300, maxX = -1e300, maxY = -1e300;
        for (const p of ring) {
            minX = min(minX, p.x); minY = min(minY, p.y); maxX = max(maxX, p.x); maxY = max(maxY, p.y);
        }
        const size = Math.hypot(maxX - minX, maxY - minY);
        if (!(size > 0) || ring.length < 3) return null;
        if (signedArea(ring) < 0) ring.reverse();
        // A corner dropped is kept with the next one, so that the face of the edge it was on can follow it again.
        const dropped: V2[][] = ring.map(() => []);
        for (let changed = true; changed && ring.length >= 3;) {
            changed = false;
            for (let i = 0; i < ring.length && ring.length >= 3; i++) {
                const a = ring[(i + ring.length - 1) % ring.length], p = ring[i], b = ring[(i + 1) % ring.length];
                const u = sub(p, a), v = sub(b, p);
                const lu = Math.hypot(u.x, u.y), lv = Math.hypot(v.x, v.y);
                if (lu < 1e-7 * size || lv < 1e-7 * size || (Math.abs(cross(u, v)) < 0.017 * lu * lv && dot(u, v) > 0)) {
                    const next = dropped[(i + 1) % ring.length];
                    const before = dropped[i];
                    before.push(p);
                    next.unshift(...before);
                    ring.splice(i, 1);
                    dropped.splice(i, 1);
                    changed = true;
                    break;
                }
            }
        }
        const n = ring.length;
        if (n < 3) return null;
        const area = signedArea(ring);
        if (Math.abs(area) < 1e-9 * size * size) return null;
        // Nudge every vertex by a deterministic hair, so no two events are exactly simultaneous. The faces get the
        // footprint's own corners back at the end: a gable stands on its edge, and a hair's gap shows under it.
        const corners = ring.slice();
        const nudge = 1e-5 * size;
        ring = ring.slice();
        for (let i = 0; i < n; i++) {
            // uint32_t arithmetic, as in the C++
            let h = (Math.imul(i, 2654435761) + 12345) >>> 0;
            h = (h ^ (h >>> 13)) >>> 0;
            h = Math.imul(h, 0x5bd1e995) >>> 0;
            h = (h ^ (h >>> 15)) >>> 0;
            const a = (h & 0xffff) / 65535.0 * 2 * Math.PI;
            ring[i] = add(ring[i], mul({x: Math.cos(a), y: Math.sin(a)}, nudge));
        }

        const E: Edge[] = [];
        for (let i = 0; i < n; i++) {
            const a = ring[i], b = ring[(i + 1) % n], v = sub(b, a);
            const l = Math.hypot(v.x, v.y);
            const d = mul(v, 1 / l), nn = {x: -d.y, y: d.x};
            E.push({a, b, d, n: nn, k: dot(nn, a)});
        }
        const V: Vertex[] = [];
        for (let i = 0; i < n; i++) {
            const eL = (i + n - 1) % n, eR = i;
            const s = velocity(E[eL], E[eR]);
            if (!s) return null;
            V.push({o: ring[i], t0: 0, s, eL, eR, prev: (i + n - 1) % n, next: (i + 1) % n, alive: true,
                reflex: cross(E[eL].d, E[eR].d) < 0});
        }
        const arcs: Arc[] = [];
        const eps = 1e-9 * size;
        let now = 0;

        const lavSize = (v: number) => {
            let c = 1;
            for (let x = V[v].next; x !== v; x = V[x].next) {
                if (++c > V.length) return -1;
            }
            return c;
        };
        const kill = (v: number, p: V2) => {
            arcs.push({a: V[v].o, b: p, e1: V[v].eL, e2: V[v].eR});
            V[v].alive = false;
        };
        /// A wavefront of two vertices has no area left: the two edges between them meet along the line joining them.
        const collapseIfTwo = (v: number) => {
            if (lavSize(v) !== 2) return;
            const w = V[v].next;
            const pv = at(V[v], now), pw = at(V[w], now);
            kill(v, pv);
            kill(w, pw);
            arcs.push({a: pv, b: pw, e1: V[v].eL, e2: V[v].eR});
        };
        const born = (o: V2, eL: number, eR: number, prev: number, next: number): number => {
            const s = velocity(E[eL], E[eR]);
            if (!s) return -1;
            V.push({o, t0: now, s, eL, eR, prev, next, alive: true, reflex: cross(E[eL].d, E[eR].d) < 0});
            const z = V.length - 1;
            V[prev].next = z;
            V[next].prev = z;
            return z;
        };

        const None = 0, EdgeEv = 1, SplitEv = 2;
        for (let iter = 0; ; iter++) {
            if (iter > 8 * n + 20) return null;
            let type = None;
            let bestT = 1e300;
            let bu = -1, bw = -1;
            for (let u = 0; u < V.length; u++) {
                if (!V[u].alive) continue;
                // Edge event: the edge between u and its successor shrinks to nothing.
                const w = V[u].next;
                const d = E[V[u].eR].d;
                const c1 = dot(d, sub(V[w].s, V[u].s));
                if (c1 < -1e-12) {
                    const L = dot(d, sub(at(V[w], now), at(V[u], now)));
                    const t = now + max(L, 0.0) / -c1;
                    if (t < bestT - eps || (type === SplitEv && t < bestT + eps)) {
                        bestT = t; type = EdgeEv; bu = u; bw = w;
                    }
                }
                // Split event: a reflex vertex runs into an edge on the far side.
                if (!V[u].reflex) continue;
                for (let x = V[u].next; x !== u; x = V[x].next) {
                    const y = V[x].next;
                    const e = V[x].eR;
                    if (e === V[u].eL || e === V[u].eR || y === u) continue;
                    const g0 = dot(E[e].n, at(V[u], now)) - E[e].k - now;
                    const gp = dot(E[e].n, V[u].s) - 1;
                    if (g0 < -eps || gp > -1e-12) continue;
                    const t = now + max(g0, 0.0) / -gp;
                    if (t >= bestT - eps) continue;
                    const h = at(V[u], t);
                    const a = dot(E[e].d, at(V[x], t)), b = dot(E[e].d, at(V[y], t)), c = dot(E[e].d, h);
                    if (b < a - eps || c < a - eps || c > b + eps) continue;
                    bestT = t; type = SplitEv; bu = u; bw = x;
                }
            }
            if (type === None) break;
            now = bestT;
            if (type === EdgeEv) {
                const u = bu, w = bw;
                const X = mul(add(at(V[u], now), at(V[w], now)), 0.5);
                if (lavSize(u) === 3) {
                    const z = V[w].next;
                    kill(u, X); kill(w, X); kill(z, X);
                    continue;
                }
                const prev = V[u].prev, next = V[w].next;
                kill(u, X); kill(w, X);
                const z = born(X, V[u].eL, V[w].eR, prev, next);
                if (z < 0) return null;
                collapseIfTwo(z);
            } else {
                const v = bu, x = bw, y = V[x].next, e = V[x].eR;
                const H = at(V[v], now);
                const vp = V[v].prev, vn = V[v].next;
                kill(v, H);
                const v1 = born(H, V[v].eL, e, vp, y);
                if (v1 < 0) return null;
                const v2 = born(H, e, V[v].eR, x, vn);
                if (v2 < 0) return null;
                collapseIfTwo(v1);
                if (V[v2].alive) collapseIfTwo(v2);
            }
        }
        for (const v of V) {
            if (v.alive) return null;
        }

        // Faces: each edge's own arcs, walked from the edge's end back round to its start.
        const res: Result = {faces: [], maxT: 0};
        let faceArea = 0;
        // A std::multimap keyed by the point in the C++: equal keys in insertion order. -0 and 0 are one key there, and
        // one string here.
        const keyOf = (p: V2) => `${p.x},${p.y}`;
        for (let e = 0; e < n; e++) {
            const segs: [V2, V2][] = [];
            for (const a of arcs) {
                if ((a.e1 === e || a.e2 === e) && (a.a.x !== a.b.x || a.a.y !== a.b.y)) {
                    segs.push([a.a, a.b]);
                }
            }
            const atPoint = new Map<string, number[]>();
            const insert = (k: string, i: number) => {
                const list = atPoint.get(k);
                if (list) list.push(i);
                else atPoint.set(k, [i]);
            };
            for (let i = 0; i < segs.length; i++) {
                insert(keyOf(segs[i][0]), i);
                insert(keyOf(segs[i][1]), i);
            }
            const used: boolean[] = segs.map(() => false);
            const f: Face = {pts: [E[e].a, E[e].b], t: [], along: [], hip: []};
            let cur = E[e].b;
            for (let steps = 0; ; steps++) {
                if (steps > segs.length) return null;
                const range = atPoint.get(keyOf(cur)) ?? [];
                let pick = segs.length;
                for (const i of range) {
                    if (!used[i]) {
                        pick = i;
                        break;
                    }
                }
                if (pick === segs.length) return null;
                used[pick] = true;
                const nxt = (segs[pick][0].x === cur.x && segs[pick][0].y === cur.y) ? segs[pick][1] : segs[pick][0];
                if (nxt.x === E[e].a.x && nxt.y === E[e].a.y) break;
                f.pts.push(nxt);
                cur = nxt;
            }
            f.pts[0] = corners[e];
            f.pts[1] = corners[(e + 1) % n];
            f.along = dropped[(e + 1) % n].slice();
            for (const p of f.pts) {
                const t = max(0.0, dot(E[e].n, p) - E[e].k);
                f.t.push(t);
                res.maxT = max(res.maxT, t);
            }
            faceArea += signedArea(f.pts);
            res.faces.push(f);
        }
        if (Math.abs(faceArea - Math.abs(area)) > 1e-3 * Math.abs(area) || !(res.maxT > 0)) return null;
        return res;
    }

    /// The hip ends of the skeleton stood up as gables: the end of every wing, a triangle on an edge between two square
    /// corners, becomes a wall, and the ridge runs on straight to it at its own height, taking the two side faces with
    /// it -- they then cover exactly the triangle between them, also where the corners are a few degrees off square. A
    /// corner cut off at 45° keeps its hip, as does an apex other faces meet at too (a square wing's two ends). The faces
    /// stood up, in `faces` order.
    ///
    /// `clip`: the share of the way from the wall to the old apex the ridge stops short by, for a half-hipped roof
    /// (OSM2World's HalfHippedRoof: a third, the hip beginning at 2/3 of the height). The wall stands up to where the hip
    /// begins, `Face::hip` holds its two top corners and the ridge's end, and the side faces turn at those corners. The
    /// face's own apex is the point on the wall the ridge runs to, whichever it is.
    export function standGables(r: Result, clip = 0): number[] {
        const n = r.faces.length;
        const out: number[] = [];
        if (n < 4) return out;
        const dir = (e: number) => {
            const v = sub(r.faces[e].pts[1], r.faces[e].pts[0]);
            return mul(v, 1 / Math.hypot(v.x, v.y));
        };
        // within 20° of square, and turning inward
        const square = (e1: number, e2: number) => {
            const a = dir(e1), b = dir(e2);
            return cross(a, b) > 0 && Math.abs(dot(a, b)) < 0.34;
        };
        const same = (a: V2, b: V2) => a.x === b.x && a.y === b.y;
        for (let e = 0; e < n; e++) {
            const f = r.faces[e];
            if (f.pts.length !== 3 || !square((e + n - 1) % n, e) || !square(e, (e + 1) % n)) continue;
            const c = f.pts[2];
            let meets = 0;
            for (const g of r.faces) {
                for (const p of g.pts) meets += same(p, c) ? 1 : 0;
            }
            if (meets !== 3) continue;
            const sidePts = r.faces[(e + n - 1) % n].pts;
            let atIndex = sidePts.length;
            for (let i = 0; i < sidePts.length; i++) {
                if (same(sidePts[i], c)) atIndex = i;
            }
            if (atIndex === sidePts.length) continue;
            const before = sidePts[(atIndex + sidePts.length - 1) % sidePts.length], after = sidePts[(atIndex + 1) % sidePts.length];
            const from = same(before, f.pts[0]) ? after : before; // the ridge's other end
            const run = sub(c, from), d = dir(e);
            const across = cross(d, run);
            if (Math.abs(across) < 1e-9 * Math.hypot(run.x, run.y)) continue;
            const to = add(c, mul(run, cross(sub(c, f.pts[0]), d) / across));
            const along = dot(sub(to, f.pts[0]), d);
            if (along <= 0 || along >= dot(sub(f.pts[1], f.pts[0]), d)) continue;
            const apex = add(to, mul(sub(c, to), clip)), a = f.pts[0], b = f.pts[1];
            const left = add(a, mul(sub(to, a), 1 - clip)), right = add(b, mul(sub(to, b), 1 - clip));
            for (let k = 0; k < n; k++) {
                if (k === e) continue;
                const g = r.faces[k];
                for (let j = 0; j < g.pts.length; j++) {
                    if (!same(g.pts[j], c)) continue;
                    g.pts[j] = apex;
                    if (clip <= 0) continue;
                    // The side face turns at the wall's top corner, between the corner it shares with the end and
                    // the ridge's end: its distance from its own eaves there, as everywhere on the face.
                    const m = g.pts.length, prev = (j + m - 1) % m, next = (j + 1) % m;
                    const dn = sub(g.pts[1], g.pts[0]);
                    const len = Math.hypot(dn.x, dn.y);
                    const t = (p: V2) => Math.abs(cross(dn, sub(p, g.pts[0]))) / len;
                    if (same(g.pts[prev], a) || same(g.pts[prev], b)) {
                        const w = same(g.pts[prev], a) ? left : right;
                        g.pts.splice(j, 0, w); g.t.splice(j, 0, t(w));
                    } else if (same(g.pts[next], a) || same(g.pts[next], b)) {
                        const w = same(g.pts[next], a) ? left : right;
                        g.pts.splice(j + 1, 0, w); g.t.splice(j + 1, 0, t(w));
                    }
                    break;
                }
            }
            f.pts[2] = to;
            if (clip > 0) f.hip = [left, right, apex];
            out.push(e);
        }
        return out;
    }
}

/// A hipped roof on the footprint's straight skeleton (see `skeleton`): every face at one pitch, the highest
/// point at `height` (<= 0: a plausible one). With `gables`, the end of every wing is a gable (skeleton.standGables),
/// and a `direction` (>= 0) is the main gable's: the way the most ridge runs has to lie across it, within 30°.
/// `knee`: the share of the height reached half way from the eaves to the ridge, where the pitch breaks -- 0.5 for
/// one pitch, 0.7 for a mansard (two pitches on every side), 0.65 for a gambrel (two pitches and gables), as on a
/// rectangle. The break is at half the widest wing's depth, so a narrower wing rises at the lower pitch only.
/// `clip`: the gables' tops hipped, a half-hipped roof (skeleton.standGables).
/// Nothing when the skeleton cannot be made, or the wings do not run as the direction says: the caller draws its own
/// roof.
function skeletonRoof(b: Builder, ring: Ring, height: number, gables = false,
    direction = -1, knee = 0.5, clip = 0): RoofMesh | null {
    const {dot, cross, add, sub, mul} = skeleton;
    const sk = skeleton.compute(ring.map(p => ({x: p.x, y: p.y})));
    if (!sk) return null;
    const gable: boolean[] = sk.faces.map(() => false);
    if (gables) {
        // Every wing at least 3 m wide, and two of them at least: a buttress or a pilaster is no wing, and its own
        // little gable would stand up from the eaves like a fin.
        const stood = skeleton.standGables(sk, clip);
        if (stood.length < 2) return null;
        for (const e of stood) {
            const f = sk.faces[e];
            if (Math.hypot(f.pts[1].x - f.pts[0].x, f.pts[1].y - f.pts[0].y) * b.metersPerUnit < 3) return null;
            gable[e] = true;
        }
        if (direction >= 0) {
            // The ridges: level stretches of the faces' upper edges, each counted once per face (twice in all). Level
            // to within 3°: the skeleton's tie-breaking nudge tilts them by a hair.
            const ridges: [number, number][] = []; // axis (radians, 0..pi), length
            for (const f of sk.faces) {
                for (let j = 2; j < f.pts.length; j++) {
                    const p = f.pts[j - 1], q = f.pts[j];
                    const len = Math.hypot(q.x - p.x, q.y - p.y);
                    if (f.t[j - 1] <= 0 || len < 1e-9 || Math.abs(f.t[j] - f.t[j - 1]) > 0.05 * len) continue;
                    ridges.push([(Math.atan2(q.y - p.y, q.x - p.x) + 2 * Math.PI) % Math.PI, len]);
                }
            }
            const apart = (a: number, c: number) => {
                const d = Math.abs(a - c) % Math.PI;
                return min(d, Math.PI - d);
            };
            let main = 0, most = -1;
            for (const [axis] of ridges) {
                let along = 0;
                for (const [other, l] of ridges) along += apart(axis, other) < Math.PI / 9 ? l : 0;
                if (along > most) { most = along; main = axis; }
            }
            const dir = compass(direction);
            if (most > 0 && apart(main, Math.atan2(dir.x, -dir.y)) > Math.PI / 6) return null;
        }
    }
    const ridgeM = sk.maxT * b.metersPerUnit;
    const H = min(height > 0 ? height : clamp(ridgeM * 0.55, 1.5, 15.0), 600.0);
    // The rise at a distance t (tile units) from the eaves: up to the break at `knee` of the height, then the rest.
    const tb = sk.maxT / 2;
    const rise = (t: number) => {
        return t <= tb ? H * knee * t / tb : H * (knee + (1 - knee) * min(1.0, (t - tb) / tb));
    };
    // The skeleton winds its faces' edges the other way round from a ring of positive area here: the gable walls
    // have to be wound as the footprint's own walls are.
    const reversed = signedArea(ring) > 0;
    for (let i = 0; i < sk.faces.length; i++) {
        const f = sk.faces[i];
        if (gable[i]) {
            // The wall's top follows the roof across the wing: from each corner up to the ridge, broken where the
            // pitch breaks (the side faces' distance from their eaves grows evenly from the corner to the ridge),
            // and the wall's foot follows the footprint through the corners the skeleton straightened.
            // A half-hipped end stands only up to where its hip begins (`Face.hip`): between the wall's two top
            // corners the wall's top is level, and the hip rises from it to the ridge's end.
            const s = f.pts[0], e = f.pts[1], top = f.pts[2];
            const d = sub(e, s);
            const len2 = dot(d, d), at = dot(sub(top, s), d) / len2, tTop = f.t[2];
            const hipped = f.hip.length === 3;
            const uL = hipped ? dot(sub(f.hip[0], s), d) / len2 : at;
            const uR = hipped ? dot(sub(f.hip[1], s), d) / len2 : at;
            const riseAt = (u: number) => { // u: 0 at s, 1 at e
                if (u <= uL) return rise(tTop * u / at);
                if (u >= uR) return rise(tTop * (1 - u) / (1 - at));
                const l = uL / at, r = (1 - uR) / (1 - at);
                return rise(tTop * (l + (u - uL) / (uR - uL) * (r - l)));
            };
            const foot: [number, skeleton.V2][] = [[0, s], [1, e]];
            if (hipped) { foot.push([uL, f.hip[0]]); foot.push([uR, f.hip[1]]); } else foot.push([at, top]);
            for (const p of f.along) foot.push([dot(sub(p, s), d) / len2, p]);
            if (tTop > tb && at * tb / tTop < uL) {
                foot.push([at * tb / tTop, add(s, mul(d, at * tb / tTop))]);
                foot.push([1 - (1 - at) * tb / tTop, add(s, mul(d, 1 - (1 - at) * tb / tTop))]);
            }
            if (hipped) {
                const l = {x: f.hip[0].x, y: f.hip[0].y}, r = {x: f.hip[1].x, y: f.hip[1].y}, a = {x: f.hip[2].x, y: f.hip[2].y};
                const vl = vertex(l, riseAt(uL)), vr = vertex(r, riseAt(uR)), va = vertex(a, rise(tTop));
                const n = b.faceNormal(vl, vr, va);
                b.tri(b.add(l, vl.rise, n), b.add(r, vr.rise, n), b.add(a, va.rise, n));
            }
            foot.sort((x, c) => x[0] - c[0]);
            // The footprint itself: the corners, and the straightened ones between them.
            const mapped: [number, skeleton.V2][] = [[0, s]];
            for (const p of f.along) mapped.push([dot(sub(p, s), d) / len2, p]);
            mapped.push([1, e]);
            mapped.sort((x, c) => x[0] - c[0]);
            const onFootprint = (u: number): skeleton.V2 => {
                for (let m = 0; m + 1 < mapped.length; m++) {
                    const [u0, p0] = mapped[m];
                    const [u1, p1] = mapped[m + 1];
                    if (u > u1 && m + 2 < mapped.length) continue;
                    return u1 > u0 ? add(p0, mul(sub(p1, p0), (u - u0) / (u1 - u0))) : p0;
                }
                return s;
            };
            let outline: [Point, number][] = [];
            for (const [u] of foot) {
                const q = onFootprint(u);
                outline.push([{x: q.x, y: q.y}, riseAt(u)]);
            }
            // Where the footprint bends, the strip between its wall and the straight edge the side faces end on is
            // roofed at the wall's height, so that the roof meets the wall's top: out along the footprint, back
            // along the edge through the ridge and the breaks.
            const onEdge = (p: skeleton.V2) => {
                return Math.abs(cross(sub(p, s), d)) <= 1e-9 * len2;
            };
            if (f.along.length) {
                const strip: Ring = [];
                const rises: number[] = [];
                for (const [point, r] of outline) { strip.push(point); rises.push(r); }
                for (let it = foot.length - 1; it >= 0; it--) {
                    if (foot[it][0] > 0 && foot[it][0] < 1 && onEdge(foot[it][1])) {
                        strip.push({x: foot[it][1].x, y: foot[it][1].y}); rises.push(riseAt(foot[it][0]));
                    }
                }
                const ids: number[] = [];
                for (let m = 0; m < strip.length; m++) ids.push(b.add(strip[m], rises[m], [0, 0, 1]));
                const idx = earcutRing(strip);
                for (let m = 0; m + 2 < idx.length; m += 3) {
                    b.tri(ids[idx[m]], ids[idx[m + 2]], ids[idx[m + 1]]);
                }
            }
            if (reversed) outline = outline.reverse();
            for (let j = 0; j + 1 < outline.length; j++) {
                b.wall(outline[j][0], 0, outline[j][1], outline[j + 1][0], 0, outline[j + 1][1]);
            }
            continue;
        }
        // Below the break and above it: the face cut along the line its distance from the eaves is `tb` on (that
        // distance is even across a face), each piece flat.
        const pieces: [skeleton.V2, number][][] = [];
        // The face's eaves through the corners the skeleton straightened, so that it covers the footprint itself.
        const face: [skeleton.V2, number][] = [[f.pts[0], f.t[0]]];
        for (const p of f.along) face.push([p, 0]);
        for (let j = 1; j < f.pts.length; j++) face.push([f.pts[j], f.t[j]]);
        if (knee === 0.5) {
            pieces.push(face);
        } else {
            for (const side of [-1, 1]) {
                const piece: [skeleton.V2, number][] = [];
                for (let j = 0; j < face.length; j++) {
                    const [p, tp] = face[j];
                    const [q, tq] = face[(j + 1) % face.length];
                    const a = (tp - tb) * side, c = (tq - tb) * side;
                    if (a >= 0) piece.push([p, tp]);
                    if ((a < 0) !== (c < 0) && a !== c) piece.push([add(p, mul(sub(q, p), a / (a - c))), tb]);
                }
                if (piece.length >= 3) pieces.push(piece);
            }
        }
        for (const piece of pieces) {
            const pts: Ring = [];
            const rises: number[] = [];
            for (const [p, t] of piece) {
                pts.push({x: p.x, y: p.y});
                rises.push(rise(t));
            }
            // Newell's normal over the face.
            let nx = 0, ny = 0, nz = 0;
            for (let j = 0; j < pts.length; j++) {
                const l = (j + 1) % pts.length;
                const ax = pts[j].x * b.metersPerUnit, ay = pts[j].y * b.metersPerUnit, az = rises[j];
                const bx = pts[l].x * b.metersPerUnit, by = pts[l].y * b.metersPerUnit, bz = rises[l];
                nx += (ay - by) * (az + bz);
                ny += (az - bz) * (ax + bx);
                nz += (ax - bx) * (ay + by);
            }
            if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
            const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
            const n: Normal = l > 1e-12 ? [nx / l, ny / l, nz / l] : [0, 0, 1];
            const ids: number[] = [];
            for (let j = 0; j < pts.length; j++) ids.push(b.add(pts[j], rises[j], n));
            const idx = earcutRing(pts);
            for (let j = 0; j + 2 < idx.length; j += 3) b.tri(ids[idx[j]], ids[idx[j + 2]], ids[idx[j + 1]]);
        }
    }
    return b.mesh;
}

/// Metres per tile unit at the middle of a tile.
export function metersPerTileUnit(id: {z: number; y: number}): number {
    const n = Math.pow(2.0, id.z);
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (id.y + 0.5) / n)));
    return 2 * Math.PI * 6378137.0 * Math.cos(lat) / (n * EXTENT);
}

/// Roof vertices: rise above the extrusion height in centimetres (0..655 m) and the surface normal packed as two
/// bytes (x: high byte, y: low byte, each `round(n * 127) + 128`); a packed value of 0 means "flat top".
/// (fill_extrusion_bucket.hpp in the native fork.)
export function packRoof(riseMeters: number, nx: number, ny: number): [number, number] {
    const rise = clamp(lround(riseMeters * 100.0), 0, 65535);
    if (nx === 0.0 && ny === 0.0) return [rise, 0];
    const bx = clamp(lround(nx * 127.0) + 128, 1, 255);
    const by = clamp(lround(ny * 127.0) + 128, 1, 255);
    return [rise, bx * 256 + by];
}

/// A roof vertex's `roof` attribute; straight up is given explicitly, as an outline vertex also packs as "no normal".
export function packRoofVertex(rise: number, nx: number, ny: number): [number, number] {
    const packed = packRoof(rise, nx, ny);
    if (packed[1] === 0) packed[1] = 128 * 256 + 128;
    return packed;
}

export function isTree(shape: RoofShape): boolean {
    return shape === 'tree' || shape === 'tree-conifer' || shape === 'tree-pine';
}

/// A tree's crown (`tree`, `tree-conifer`, `tree-pine`), standing on the extrusion's height: as wide as the footprint,
/// `height` metres tall, and a closed mesh with no walls. `seed` (the roof direction, in degrees) turns it and shapes
/// its lumps, so that a row of limes is not one lime repeated. `far`: fewer vertices, for the tiles that reach to the
/// horizon. The normals are smooth, so the crown is shaded as a mass of leaves and not as facets; under its widest
/// point they lie flat, as a roof's normal cannot point down, and the crown is lit there as a wall is.
export function tree(outer: Ring, shape: RoofShape, height: number, seed: number, metersPerUnit: number,
    far: boolean): RoofMesh {
    const empty = emptyMesh();
    if (outer.length < 3 || height <= 0) return empty;
    let minX = 1e300, minY = 1e300, maxX = -1e300, maxY = -1e300;
    for (const p of outer) {
        minX = min(minX, p.x); maxX = max(maxX, p.x); minY = min(minY, p.y); maxY = max(maxY, p.y);
    }
    const c = {x: (minX + maxX) / 2, y: (minY + maxY) / 2};
    const R = max(maxX - minX, maxY - minY) / 2;   // tile units
    if (R <= 0) return empty;
    const rM = R * metersPerUnit;
    const b = new Builder(metersPerUnit, topOrientation(outer));
    const ph = seed * Math.PI / 180.0;
    const jitter = (k: number) => Math.sin(ph * (k + 1.37) + k * 2.11 + 0.5);
    const at = (rho: number, theta: number): Point => {
        return {x: c.x + rho * Math.cos(theta), y: c.y + rho * Math.sin(theta)};
    };
    // A face wound to show its outside, away from `(c, zMiddle)`, the crown's middle, whichever way it faces. A
    // face's 2D winding matches the flat top's when its normal points out and up, and the other way when it points
    // out and down (Builder.tri): so the order is kept when the cross product of its sides, against the way out,
    // has the flat top's sign.
    const face = (i: number, j: number, k: number, zMiddle: number) => {
        const v = b.mesh.vertices;
        const ux = (v[j].x - v[i].x) * metersPerUnit, uy = (v[j].y - v[i].y) * metersPerUnit,
            uz = v[j].rise - v[i].rise;
        const wx = (v[k].x - v[i].x) * metersPerUnit, wy = (v[k].y - v[i].y) * metersPerUnit,
            wz = v[k].rise - v[i].rise;
        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
        const ox = ((v[i].x + v[j].x + v[k].x) / 3 - c.x) * metersPerUnit,
            oy = ((v[i].y + v[j].y + v[k].y) / 3 - c.y) * metersPerUnit,
            oz = (v[i].rise + v[j].rise + v[k].rise) / 3 - zMiddle;
        const out = nx * ox + ny * oy + nz * oz;
        if (Math.abs(out) < 1e-12) return;
        if ((out > 0) === (b.orientation > 0)) b.mesh.triangles.push([i, j, k]);
        else b.mesh.triangles.push([i, k, j]);
    };
    // Smooth normals; under the crown's widest ring a roof's normal cannot point down, so it is tilted a little up
    // instead, lit about as the sides are. Flat, it was lit as a wall, a hard dark band under every crown.
    const normal = (x: number, y: number, z: number): Normal => {
        if (z < 0.2) z = 0.2;
        const l = Math.sqrt(x * x + y * y + z * z);
        return l < 1e-12 ? [0, 0, 1] : [x / l, y / l, z / l];
    };

    if (shape === 'tree-conifer') {
        // Whorls of branches, each a cone, overlapping, narrowing to the top.
        const whorls = far ? 2 : 4, K = far ? 6 : 9;
        for (let w = 0; w < whorls; w++) {
            const zb = height * w / (whorls + 0.6);
            const zt = w === whorls - 1 ? height : min(height, zb + height * 0.5);
            const r = R * (1.0 - w / (whorls + 0.4)) * (1 + 0.06 * jitter(w));
            const rise = (zt - zb), rm = r * metersPerUnit;
            const apex = b.add(c, zt, [0, 0, 1]);
            const ring: number[] = [];
            for (let k = 0; k < K; k++) {
                const th = 2 * Math.PI * k / K + ph + w * 0.7;
                const rr = r * (1 + 0.08 * jitter(w * K + k));
                ring.push(b.add(at(rr, th), zb, normal(Math.cos(th) * rise, Math.sin(th) * rise, rm)));
            }
            for (let k = 0; k < K; k++) face(ring[k], ring[(k + 1) % K], apex, zb - (zt - zb));
        }
        return b.mesh;
    }

    // A round crown: an ellipsoid with lumps, its bottom flatter than its top; a pine's is broad and flat on top.
    const pine = shape === 'tree-pine';
    const J = far ? 4 : 6, K = far ? 7 : 11;
    const zc = height * (pine ? 0.45 : 0.5), a = height / 2;
    const lumps = pine ? 0.2 : 0.14;
    const rings: number[][] = [];
    for (let j = 1; j < J; j++) {
        const phi = -Math.PI / 2 + Math.PI * j / J;
        const vs = phi < 0 ? 0.9 : (pine ? 0.75 : 1.0);   // how far it reaches down, and up
        const ring: number[] = [];
        for (let k = 0; k < K; k++) {
            const th = 2 * Math.PI * k / K + ph * 0.3 + j * 0.45;
            const lump = 1 + lumps * Math.sin(3 * th + ph + 1.3 * j) * Math.cos(phi) +
                0.09 * Math.sin(5 * th - 2 * ph + 2.1 * j) + 0.06 * jitter(j * K + k);
            const rho = R * Math.cos(phi) * lump;
            const z = clamp(zc + a * Math.sin(phi) * vs * (1 + 0.08 * jitter(j * K + k + 50)), 0.0, height);
            // The ellipsoid's own normal, bent by the lump it is on, so each lump catches the light.
            const bend = 0.35 * lumps * Math.cos(3 * th + ph + 1.3 * j);
            ring.push(b.add(at(rho, th), z,
                normal(Math.cos(phi) * Math.cos(th + bend) / rM, Math.cos(phi) * Math.sin(th + bend) / rM,
                    Math.sin(phi) / max(a * vs, 0.1))));
        }
        rings.push(ring);
    }
    const bottom = b.add(c, max(zc - a * 0.9, 0.0), [1, 0, 0]);
    const top = b.add(at(R * 0.05, ph), zc + a * (pine ? 0.75 : 1.0), [0, 0, 1]);
    const middle = zc;
    const first = rings[0];
    const last = rings[rings.length - 1];
    for (let k = 0; k < K; k++) face(bottom, first[(k + 1) % K], first[k], middle);
    for (let j = 0; j + 1 < rings.length; j++) {
        const lo = rings[j];
        const hi = rings[j + 1];
        for (let k = 0; k < K; k++) {
            const k1 = (k + 1) % K;
            face(lo[k], lo[k1], hi[k1], middle);
            face(lo[k], hi[k1], hi[k], middle);
        }
    }
    for (let k = 0; k < K; k++) face(last[k], last[(k + 1) % K], top, middle);
    return b.mesh;
}

/// Builds the roof mesh for one outer ring. `height` in metres (<= 0: a plausible default for the shape).
/// (`roof::build` in the native fork.)
export function buildRoof(input: Ring, shape: RoofShape, height: number, direction: number,
    metersPerUnit: number): RoofMesh {
    // Clean ring: no closing duplicate, no repeated points.
    const ring: Ring = [];
    for (const p of input) {
        if (ring.length === 0 || Math.abs(ring[ring.length - 1].x - p.x) > 1e-6 || Math.abs(ring[ring.length - 1].y - p.y) > 1e-6)
            ring.push({x: p.x, y: p.y});
    }
    if (ring.length > 1 && Math.abs(ring[0].x - ring[ring.length - 1].x) < 1e-6 &&
        Math.abs(ring[0].y - ring[ring.length - 1].y) < 1e-6)
        ring.pop();
    const empty = emptyMesh();
    // `many`: the roof is modelled in building parts, and the outline holding them is drawn flat (Tag:roof:shape=many:
    // "roofs with this value are rendered as flat").
    if (ring.length < 3 || shape === 'flat' || shape === 'many') return empty;
    const areaUnits = Math.abs(signedArea(ring));
    if (areaUnits < 1e-3) return empty;
    const radiusM = Math.sqrt(areaUnits / Math.PI) * metersPerUnit;

    const b = new Builder(metersPerUnit, topOrientation(ring));

    const hasDirection = direction >= 0;
    // A hipped roof on anything but four corners follows the footprint, as UrbanEye3D draws it: a church mapped as
    // one cross-shaped part (St. Othmar, Vienna) has its nave and transept ridges crossing. A gabled roof keeps one
    // ridge, as OSM2World draws it, unless it is built of wings: on a nave with buttresses and side chapels (the
    // Franziskanerkirche and the Stadtpfarrkirche in Graz) the skeleton gives every bump a roof of its own.
    // A mansard is a hipped roof broken in two pitches, on every side: on more than four corners, the skeleton too
    // (the Dubniczay-palota and the Bíró-Giczey-ház in Veszprém). On the rectangle it was cut from, one roof
    // spanned their yards.
    if (ring.length > 4 && (shape === 'hipped' || shape === 'mansard')) {
        const knee = shape === 'mansard' ? 0.7 : 0.5;
        const m = skeletonRoof(b, ring, height, false, -1, knee);
        if (m) return m;
    }
    // A gabled roof on wings -- an L, a T, a U, a house round three sides of a yard -- has a ridge down each wing and
    // a gable at each wing's end, as the Bíró-Giczey-ház and the court in Veszprém's castle have. One ridge through
    // the middle of it all put one big gable across the whole thing. A roof:direction is the main gable's: the wings
    // stand where it agrees with them (the Bíró-Giczey-ház, `roof:orientation=across`: its arms are its long sides),
    // and where it does not, the one ridge runs as it says.
    // A gambrel is a gabled roof broken in two pitches, and goes on wings the same way; so does a half-hipped roof,
    // its gables clipped by a hip (the Wekerletelep's house types Á.K.III., F.V. and S.É.IV., double houses with
    // their wings to the street, were one half-hipped roof across the rectangle round each).
    const gabledKind = shape === 'gabled' || shape === 'gambrel' || shape === 'half-hipped';
    if (ring.length > 4 && gabledKind && onWings(ring)) {
        const knee = shape === 'gambrel' ? 0.65 : 0.5;
        const clip = shape === 'half-hipped' ? 1.0 / 3 : 0;
        const m = skeletonRoof(b, ring, height, true, hasDirection ? direction : -1, knee, clip);
        if (m) return m;
    }
    let u = longSideDirection(ring);
    if (hasDirection) {
        // The ridge runs across the direction the roof faces; a skillion's and a concave roof's slope, and a
        // side-hipped roof's ridge, run along it (OSM2World's SideHippedRoof: the hip is on the side roof:direction
        // points to).
        const dir = compass(direction);
        const along = shape === 'skillion' || shape === 'concave' || shape === 'side_hipped' ||
            shape === 'side_half-hipped';
        u = along ? dir : {x: -dir.y, y: dir.x};
    }
    const fr = frame(ring, u);
    const hwM = fr.hw * metersPerUnit, hlM = fr.hl * metersPerUnit;

    let H = height;
    if (H <= 0) {
        switch (shape) {
            case 'dome':
            case 'onion':
                H = clamp(radiusM * (shape === 'onion' ? 1.3 : 0.8), 1.5, 60.0);
                break;
            case 'pyramidal':
            case 'cone':
                H = clamp(radiusM * 0.9, 2.0, 60.0);
                break;
            case 'skillion':
            case 'concave':
            case 'sawtooth':
            case 'butterfly':
                // Low roofs: a skillion's one face spans the building, a butterfly's two faces and a sawtooth's
                // teeth are no steeper.
                H = clamp(min(hwM, hlM) * 0.3, 1.0, 12.0);
                break;
            default:
                H = clamp(hwM * 0.55, 1.5, 15.0);
        }
    }
    H = min(H, 600.0);

    // ---- Faceted shapes: a rise field f(p) cut into planar pieces along its creases.
    let lines: Line[] = [];
    let f: ((p: Point) => number) | null = null;
    let stepped = false; // f jumps along some of the lines: a wall stands there, and each side keeps its own height
    const hw = fr.hw, hl = fr.hl;
    const clamp01 = (t: number) => max(0.0, min(1.0, t));
    switch (shape) {
        case 'gabled': {
            // OSM2World's gabled roof (RoofWithRidge, AbstractGabledRoof): the ridge runs through the footprint's
            // centroid and ends where that line leaves the footprint, and a point's rise falls with its distance
            // from the ridge, to nothing at the footprint's farthest corner. On a rectangle it is the plain gable.
            // On a nave with a chapel or a cloister wing on one side (the Franziskanerkirche in Graz) the ridge stays
            // on the nave, where the middle of everything around it would put it over the wing.
            const c = centroid(ring);
            let smin = 1e300, smax = -1e300;
            for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
                const a = ring[j], e = {x: ring[i].x - ring[j].x, y: ring[i].y - ring[j].y};
                const den = u.x * e.y - u.y * e.x;
                if (Math.abs(den) < 1e-12) continue;
                const ax = a.x - c.x, ay = a.y - c.y;
                const s = (ax * e.y - ay * e.x) / den, t = (ax * u.y - ay * u.x) / den;
                if (t >= 0 && t <= 1) { smin = min(smin, s); smax = max(smax, s); }
            }
            if (smin > smax) { smin = -hl; smax = hl; }
            const r1 = {x: c.x + u.x * smin, y: c.y + u.y * smin}, r2 = {x: c.x + u.x * smax, y: c.y + u.y * smax};
            const uu = u, sMin = smin, sMax = smax;
            const fromRidge = (p: Point) => {
                const s = clamp((p.x - c.x) * uu.x + (p.y - c.y) * uu.y, sMin, sMax);
                return Math.hypot(p.x - (c.x + uu.x * s), p.y - (c.y + uu.y * s));
            };
            let maxD = 1e-3;
            for (const p of ring) maxD = max(maxD, fromRidge(p));
            if (height <= 0) H = min(clamp(maxD * metersPerUnit * 0.55, 1.5, 15.0), 600.0);
            const maxDist = maxD;
            f = (p: Point) => H * clamp01(1 - fromRidge(p) / maxDist);
            const nv = {x: -u.y, y: u.x};
            lines = [{n: nv, k: nv.x * c.x + nv.y * c.y}, {n: u, k: u.x * r1.x + u.y * r1.y}, {n: u, k: u.x * r2.x + u.y * r2.y}];
            break;
        }
        case 'hipped':
        case 'mansard': {
            const mansard = shape === 'mansard';
            f = (p: Point) => {
                const t = clamp01(min((hw - Math.abs(fr.d(p))) / hw, (hl - Math.abs(fr.a(p))) / hw));
                if (!mansard) return H * t;
                return H * (t < 0.5 ? 0.7 * (t / 0.5) : 0.7 + 0.3 * ((t - 0.5) / 0.5));
            };
            // The hips, where the end faces meet the sides: |a| - |d| = hl - hw. (They were drawn through the middle of
            // the end walls, so no ridge was ever cut: every roof on four corners lay flat, a mansard at 0.7 of its
            // height.)
            lines = [fr.line(0, 1, 0), fr.line(1, 1, hl - hw), fr.line(1, -1, hl - hw), fr.line(1, 1, -(hl - hw)),
                fr.line(1, -1, -(hl - hw))];
            if (mansard) {
                lines.push(fr.line(0, 1, hw / 2));
                lines.push(fr.line(0, 1, -hw / 2));
                lines.push(fr.line(1, 0, hl - hw / 2));
                lines.push(fr.line(1, 0, -(hl - hw / 2)));
            }
            break;
        }
        case 'half-hipped':
        case 'side_half-hipped':
        case 'side_hipped': {
            // OSM2World's HalfHippedRoof: a gable whose top is clipped by a hip at the gable's pitch, down to 2/3 of
            // the height (the ridge stops a third of the half width short of the wall). A side-hipped roof is half of a
            // hipped one, a side-half-hipped roof half of a half-hipped one: the gable at the back, the hip on the side
            // roof:direction points to, or with no direction the far end of the long side (OSM2World takes that end
            // from the neighbouring building, which a tile does not know).
            const both = shape === 'half-hipped';
            const top = shape === 'side_hipped' ? 0 : 2.0 / 3; // where the hip meets the end wall
            f = (p: Point) => {
                const a = both ? Math.abs(fr.a(p)) : fr.a(p);
                return H * clamp01(min(1 - Math.abs(fr.d(p)) / hw, top + (hl - a) / hw));
            };
            const k = hl - (1 - top) * hw; // the hips: a - |d| = k
            lines = [fr.line(0, 1, 0), fr.line(1, 1, k), fr.line(1, -1, k)];
            if (both) {
                lines.push(fr.line(1, 1, -k));
                lines.push(fr.line(1, -1, -k));
            }
            break;
        }
        case 'hipped-and-gabled': {
            // A hipped roof up to half its height and a gable above (a Dutch gable): the hip at the end rises at the
            // pitch of the sides to half the height, half a half width in from the end wall, and there the little
            // gable stands up to the ridge. Neither OSM2World nor the wiki give the proportions; the wiki's picture.
            const setback = min(hw / 2, hl);
            f = (p: Point) => {
                const g = 1 - Math.abs(fr.d(p)) / hw, ea = hl - Math.abs(fr.a(p));
                return H * clamp01(ea >= setback ? g : min(g, ea / hw));
            };
            stepped = true;
            lines = [fr.line(0, 1, 0), fr.line(1, 0, hl - setback), fr.line(1, 0, -(hl - setback)),
                fr.line(0, 1, hw / 2), fr.line(0, 1, -hw / 2), fr.line(1, 1, hl - hw),
                fr.line(1, -1, hl - hw), fr.line(1, 1, -(hl - hw)), fr.line(1, -1, -(hl - hw))];
            break;
        }
        case 'saltbox': {
            // OSM2World's SaltboxRoof: a gabled roof with its ridge 0.7 of the way to the back, both faces at one
            // pitch, falling to nothing at the front -- the side roof:direction faces -- so the back eaves stand
            // higher, at 4/7 of the height. (d runs to the back: v is the reverse of the direction.)
            const ridge = 0.4 * hw;
            f = (p: Point) => {
                return H * clamp01(1 - Math.abs(fr.d(p) - ridge) / (hw + ridge));
            };
            lines = [fr.line(0, 1, ridge)];
            break;
        }
        case 'gabled_height_moved': {
            // The wiki's picture (OSM-4D's roof 2.1; no renderer draws it): a gable whose two halves stand at different
            // heights, with a wall between them along the ridge. The face looking the way of roof:direction is the
            // lower, reaching half the height; the back face reaches all of it.
            f = (p: Point) => {
                const d = fr.d(p);
                return H * clamp01(d < 0 ? 0.5 * (1 + d / hw) : 1 - d / hw);
            };
            stepped = true;
            lines = [fr.line(0, 1, 0)];
            break;
        }
        case 'bellcast_gable': {
            // Tag:roof:shape=bellcast_gable: the slope "changes to a short, shallower pitch near the eaves". The break
            // at 0.8 of the half width, the pitch below it half the pitch above.
            f = (p: Point) => {
                const x = Math.abs(fr.d(p)) / hw;
                return H * clamp01(x < 0.8 ? 1 - (8.0 / 9) * (x / 0.8) : (1.0 / 9) * (1 - x) / 0.2);
            };
            lines = [fr.line(0, 1, 0), fr.line(0, 1, 0.8 * hw), fr.line(0, 1, -0.8 * hw)];
            break;
        }
        case 'crosspitched':
            // "Two gabled roof sections put together at right angles": one ridge along each axis, crossing in the
            // middle, a gable on every side and a valley to every corner (UrbanEye3D's crosspitched).
            f = (p: Point) => {
                return H * clamp01(max(1 - Math.abs(fr.d(p)) / hw, 1 - Math.abs(fr.a(p)) / hl));
            };
            lines = [fr.line(0, 1, 0), fr.line(1, 0, 0), fr.line(hw, hl, 0), fr.line(hw, -hl, 0)];
            break;
        case 'butterfly':
            // Tag:roof:shape=butterfly: two faces meeting at their lowest point, a valley where a gabled roof has its
            // ridge; roof:height is how deep the valley is below the eaves.
            f = (p: Point) => H * clamp01(Math.abs(fr.d(p)) / hw);
            lines = [fr.line(0, 1, 0)];
            break;
        case 'sawtooth': {
            // OSM2World's SawtoothRoof: ridges along the ridge direction, as many teeth as make them 45 degrees (two at
            // least), each falling over 95% of its width towards roof:direction to a twentieth of the height and
            // rising again over the last 5%; the last tooth falls to the eaves.
            // static_cast<int>(std::lround(...)): towards zero is a no-op on a whole number.
            const n = max(2, Math.trunc(lround(2 * hwM / H)));
            const tooth = (p: Point) => (hw - fr.d(p)) / (2 * hw) * n;
            f = (p: Point) => {
                const s = clamp(tooth(p), 0.0, n);
                const k = min(n - 1, Math.trunc(Math.floor(s)));
                const last = k === n - 1;
                const r = s - k, down = last ? 1.0 : 0.95, bottom = last ? 0.0 : 0.05;
                return H * max(bottom, r < down ? 1 - r / down : (r - down) / (1 - down));
            };
            for (let k = 0; k < n; k++) {
                if (k > 0) lines.push(fr.line(0, 1, hw - 2 * hw * k / n));
                if (k < n - 1) lines.push(fr.line(0, 1, hw - 2 * hw * (k + 0.95) / n));
            }
            break;
        }
        case 'concave': {
            // Tag:roof:shape=concave: a skillion whose slope is a concave curve, high (and steep) at the back and level
            // at the front, the side roof:direction faces. A quarter of an ellipse, cut in bands of equal angle.
            const along = (p: Point) => {
                return hasDirection ? (fr.a(p) + hl) / (2 * hl) : (fr.d(p) + hw) / (2 * hw);
            };
            f = (p: Point) => {
                const t = 1 - clamp01(along(p));
                return H * (1 - Math.sqrt(max(0.0, 1 - t * t)));
            };
            const K = 8;
            for (let k = 1; k < K; k++) {
                const t = 1 - Math.cos(Math.PI / 2 * k / K);
                lines.push(hasDirection ? fr.line(1, 0, 2 * hl * t - hl) : fr.line(0, 1, 2 * hw * t - hw));
            }
            break;
        }
        case 'gambrel':
            f = (p: Point) => {
                const x = Math.abs(fr.d(p)) / hw; // 0 at the ridge, 1 at the eaves
                return H * clamp01(x < 0.5 ? 1 - 0.35 * (x / 0.5) : 0.65 * (1 - (x - 0.5) / 0.5));
            };
            lines = [fr.line(0, 1, 0), fr.line(0, 1, hw / 2), fr.line(0, 1, -hw / 2)];
            break;
        case 'skillion':
            // Slopes down towards `direction` (or across the footprint's short side when none is given).
            f = (p: Point) => {
                const t = hasDirection ? (fr.a(p) + hl) / (2 * hl) : (fr.d(p) + hw) / (2 * hw);
                return H * clamp01(1 - t);
            };
            break;
        case 'round': {
            f = (p: Point) => {
                const x = fr.d(p) / hw;
                return H * Math.sqrt(max(0.0, 1 - x * x));
            };
            const K = 6;
            for (let k = -K + 1; k < K; k++) lines.push(fr.line(0, 1, hw * k / K));
            break;
        }
        default:
            break;
    }

    if (f) {
        const rf = f;
        const towards = (p: Point, q: Point, by: number): Point => {
            const dx = q.x - p.x, dy = q.y - p.y, dl = Math.hypot(dx, dy);
            return dl < 1e-9 ? p : {x: p.x + dx / dl * by, y: p.y + dy / dl * by};
        };
        const pieces = cut(ring, lines);
        for (const piece of pieces) {
            // Normal from the rise field's gradient at the piece centre (each piece is planar).
            const pc = centroid(piece);
            const dlt = 0.25;
            const fx = (rf({x: pc.x + dlt, y: pc.y}) - rf({x: pc.x - dlt, y: pc.y})) / (2 * dlt) / metersPerUnit;
            const fy = (rf({x: pc.x, y: pc.y + dlt}) - rf({x: pc.x, y: pc.y - dlt})) / (2 * dlt) / metersPerUnit;
            let nx = -fx, ny = -fy;
            const nz = 1;
            const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
            nx /= l;
            ny /= l;
            // Where the roof steps, a corner on the step has two heights: this piece's is the one just inside it.
            const rises: number[] = [];
            for (const p of piece) rises.push(stepped ? rf(towards(p, pc, 1e-3)) : rf(p));
            const ids: number[] = [];
            for (let i = 0; i < piece.length; i++) ids.push(b.add(piece[i], rises[i], [nx, ny, nz / l]));
            const idx = earcutRing(piece);
            for (let i = 0; i + 2 < idx.length; i += 3) b.tri(ids[idx[i]], ids[idx[i + 2]], ids[idx[i + 1]]);
            // A step inside the roof: the higher piece stands its wall down to the lower one's height.
            for (let i = 0; stepped && i < piece.length; i++) {
                const j = (i + 1) % piece.length;
                const pa = piece[i];
                const pb = piece[j];
                if (onOutline(ring, pa, pb)) continue;
                const m = {x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2};
                let out = {x: -(pb.y - pa.y), y: pb.x - pa.x};
                if (out.x * (m.x - pc.x) + out.y * (m.y - pc.y) < 0) out = {x: -out.x, y: -out.y};
                const oa = {x: pa.x + out.x, y: pa.y + out.y}, ob = {x: pb.x + out.x, y: pb.y + out.y};
                const la = rf(towards(towards(pa, pb, 1e-3), oa, 1e-3));
                const lb = rf(towards(towards(pb, pa, 1e-3), ob, 1e-3));
                if (rises[i] >= la && rises[j] >= lb) b.wall(pa, la, rises[i], pb, lb, rises[j]);
            }
        }
        // Skirts along the footprint's outline, from the corners of the pieces standing on each of its edges. On the
        // outline, rather than off the cut lines: a gable end square to the ridge lies on the line the roof is cut
        // along at the ridge's end, and was taken for a cut and left open (the Minoritenkirche in Vienna). And once
        // per edge rather than once per piece: where a cut passes a hair from a corner, two pieces both run along
        // the wall there, and both stood a skirt on it (the Gemaltes Haus in Graz).
        const corners: Point[] = [];
        for (const piece of pieces) corners.push(...piece);
        for (let i = 0; i < ring.length; i++) {
            const ra = ring[i];
            const rb = ring[(i + 1) % ring.length];
            const ex = rb.x - ra.x, ey = rb.y - ra.y, l2 = ex * ex + ey * ey;
            if (l2 < 1e-12) continue;
            const along: [number, Point][] = [[0, ra], [1, rb]];
            for (const p of corners) {
                const t = ((p.x - ra.x) * ex + (p.y - ra.y) * ey) / l2;
                if (t <= 0 || t >= 1) continue;
                if (Math.hypot(p.x - (ra.x + ex * t), p.y - (ra.y + ey * t)) < onLineEps * 4) along.push([t, p]);
            }
            along.sort((x, y) => x[0] - y[0]);
            const minDt = 1e-6 / Math.sqrt(l2);
            for (let k = 0; k + 1 < along.length; k++) {
                if (along[k + 1][0] - along[k][0] < minDt) continue;
                const p0 = along[k][1], p1 = along[k + 1][1];
                // Where a step meets the wall, each side of it stands to its own height.
                const r0 = stepped ? rf(towards(p0, p1, 1e-3)) : rf(p0);
                const r1 = stepped ? rf(towards(p1, p0, 1e-3)) : rf(p1);
                b.skirt(p0, r0, p1, r1);
            }
        }
        return b.mesh;
    }

    // ---- Point-topped shapes: fans and rings towards the centroid.
    const c = fr.c;
    if (shape === 'pyramidal' || shape === 'cone') {
        // Every wall has to be seen from the apex, or its face folds back over the outside of the building: on a
        // long, bent school in Kőbánya (Lechner's, `way/516150865`) most of the roof hung in the air, and 134 of
        // 745 pyramidal footprints of more than four corners in six cities did the same. There the roof follows the
        // skeleton, every face sloping as a pyramid's do, at the height OSM gives or as high as its wings' width
        // makes it: a height from the whole footprint's radius stood narrow wings up as spikes. (roofRise takes the
        // pyramid's, never lower.)
        const turn = signedArea(ring) > 0 ? 1 : -1;
        let seen = true;
        for (let i = 0; i < ring.length && seen; i++) {
            seen = area2(c, ring[i], ring[(i + 1) % ring.length]) * turn < 0;
        }
        if (!seen) {
            const m = skeletonRoof(b, ring, height);
            if (m) return m;
        }
        const apex = b.add(c, H, [0, 0, 1]);
        for (let i = 0; i < ring.length; i++) {
            const pa = ring[i];
            const pb = ring[(i + 1) % ring.length];
            const va = vertex(pa, 0), vb = vertex(pb, 0), vc = vertex(c, H);
            const n = b.faceNormal(va, vb, vc);
            const ia = b.add(pa, 0, n), ib = b.add(pb, 0, n);
            b.mesh.vertices[apex].n = [0, 0, 1];
            const ic = b.add(c, H, n);
            b.tri(ia, ib, ic);
        }
        return b.mesh;
    }
    if (shape === 'dome' || shape === 'onion') {
        const K = shape === 'onion' ? 9 : 5;
        const levels: Point[][] = [];
        const rises: number[] = [], radii: number[] = [];
        for (let k = 0; k < K; k++) {
            const t = k / K;
            let r: number, z: number;
            if (shape === 'dome') {
                r = Math.cos(t * Math.PI / 2);
                z = Math.sin(t * Math.PI / 2);
            } else {
                // Bulb wider than the walls, concave neck, point: the classic onion, also on square footprints
                // (the footprint is scaled, so a square tower gets a square onion).
                r = (1 - Math.pow(t, 2.2)) * (1 + 0.35 * Math.sin(Math.PI * t));
                z = t;
            }
            const lvl: Point[] = [];
            for (const p of ring) lvl.push({x: c.x + (p.x - c.x) * r, y: c.y + (p.y - c.y) * r});
            levels.push(lvl);
            rises.push(H * z);
            radii.push(r);
        }
        const n = ring.length;
        for (let k = 0; k + 1 < K; k++) {
            // Ring k+1 wider than ring k: this band overhangs the walls and is seen from below.
            const underside = radii[k + 1] > radii[k] + 1e-9;
            for (let i = 0; i < n; i++) {
                const j = (i + 1) % n;
                const a = vertex(levels[k][i], rises[k]), bb = vertex(levels[k][j], rises[k]),
                    cc = vertex(levels[k + 1][j], rises[k + 1]), d = vertex(levels[k + 1][i], rises[k + 1]);
                const nrm = b.faceNormal(a, bb, cc);
                const ia = b.add(a, a.rise, nrm), ib = b.add(bb, bb.rise, nrm), ic = b.add(cc, cc.rise, nrm),
                    id = b.add(d, d.rise, nrm);
                b.tri(ia, ib, ic, underside);
                b.tri(ia, ic, id, underside);
            }
        }
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const a = vertex(levels[K - 1][i], rises[K - 1]), bb = vertex(levels[K - 1][j], rises[K - 1]), apex = vertex(c, H);
            const nrm = b.faceNormal(a, bb, apex);
            b.tri(b.add(a, a.rise, nrm), b.add(bb, bb.rise, nrm), b.add(c, H, nrm));
        }
        return b.mesh;
    }
    return empty;
}

/// A roof open at the sides (`fill-extrusion-walls` 0): its own vertical faces go with the walls -- the gables, the
/// skirt under a skillion's high side, the steps inside it -- and only the roof's surface is left.
export function openSides(mesh: RoofMesh): void {
    mesh.triangles = mesh.triangles.filter(tri => !(mesh.vertices[tri[0]].n[2] === 0.0));
}
