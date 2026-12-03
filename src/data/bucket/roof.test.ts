// Roof regression set: the roof code of roof.ts on the footprints of real buildings it once drew wrong, each against
// what the reference renderers draw. A port of test/roofs/roof_test.cpp in the MapLibre Native fork; the fixtures are
// its fixtures.txt, unchanged.
import {describe, test, expect} from 'vitest';
import fs from 'fs';
import path from 'path';
import {EXTENT} from '../extent.ts';
import {area2, buildRoof, metersPerTileUnit, onOutline, openSides, signedArea,
    type Point, type RoofMesh, type RoofShape, type Ring} from './roof.ts';

const shapes: Record<string, RoofShape> = {
    'flat': 'flat', 'gabled': 'gabled', 'hipped': 'hipped', 'half-hipped': 'half-hipped', 'pyramidal': 'pyramidal',
    'dome': 'dome', 'onion': 'onion', 'cone': 'cone', 'skillion': 'skillion', 'gambrel': 'gambrel',
    'mansard': 'mansard', 'round': 'round', 'gabled_height_moved': 'gabled_height_moved', 'saltbox': 'saltbox',
    'side_hipped': 'side_hipped', 'side_half-hipped': 'side_half-hipped', 'hipped-and-gabled': 'hipped-and-gabled',
    'bellcast_gable': 'bellcast_gable', 'crosspitched': 'crosspitched', 'sawtooth': 'sawtooth',
    'butterfly': 'butterfly', 'concave': 'concave', 'many': 'many'
};

/// Compass bearing of a direction in tile units (x east, y south).
function bearing(dx: number, dy: number): number {
    return (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
}
function axisDiff(a: number, b: number): number { // two axes, 0..90
    const d = Math.abs(a - b) % 180;
    return Math.min(d, 180 - d);
}
function angleDiff(a: number, b: number): number {
    const d = Math.abs(a - b) % 360;
    return Math.min(d, 360 - d);
}

/// std::getline over a delimiter: a trailing empty field is not one.
function fields(s: string, delimiter: string): string[] {
    if (s === '') return [];
    const out = s.split(delimiter);
    if (out[out.length - 1] === '') out.pop();
    return out;
}

const f1 = (v: number) => v.toFixed(1);

/// The problems with one fixture's roof; none when it is drawn as the reference renderers draw it.
function check(col: string[]): string[] {
    const [z, , ty] = col[2].trim().split(/\s+/).map(Number);
    const tile = {z, y: ty};
    const nums = col[7].trim().split(/\s+/).filter(s => s !== '').map(Number);
    const ring: Ring = [];
    for (let i = 0; i + 1 < nums.length; i += 2) ring.push({x: nums[i] * EXTENT / 4096, y: nums[i + 1] * EXTENT / 4096});
    const mpu = metersPerTileUnit(tile);
    if (!(col[3] in shapes)) throw new Error(`unknown shape ${col[3]}`);
    const mesh = buildRoof(ring, shapes[col[3]], parseFloat(col[4]), parseFloat(col[5]), mpu);

    let maxRise = 0;
    for (const v of mesh.vertices) maxRise = Math.max(maxRise, v.rise);
    const problems: string[] = [];
    const flat = col[3] === 'flat' || col[3] === 'many';
    if (mesh.triangles.length === 0 && !flat) problems.push('no roof at all');
    if (mesh.triangles.length !== 0 && flat) problems.push('a roof on a flat top');
    // Every roof covers its footprint: no holes, nothing twice, nothing outside it. (Domes and onions overhang,
    // and are left out.) A piece filled across a bend in the footprint is both twice and outside: the
    // Stadtbahn station Oberdöbling, and the sliver over the light well of Sackstraße's way 156268905 in Graz.
    const inside = (p: Point) => {
        let isIn = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
            if ((ring[i].y > p.y) !== (ring[j].y > p.y) &&
                p.x < (ring[j].x - ring[i].x) * (p.y - ring[i].y) / (ring[j].y - ring[i].y) + ring[i].x)
                isIn = !isIn;
        return isIn;
    };
    if (!flat && col[3] !== 'dome' && col[3] !== 'onion') {
        let roofArea = 0, outside = 0;
        for (const t of mesh.triangles) {
            const a = mesh.vertices[t[0]], b = mesh.vertices[t[1]], c = mesh.vertices[t[2]];
            const ar = Math.abs(area2(a, b, c)) / 2;
            if (ar < 1e-9) continue;
            roofArea += ar;
            const G = 12;
            let n = 0, o = 0;
            for (let i = 0; i < G; i++)
                for (let j = 0; i + j < G; j++, n++) {
                    const u = (i + 1.0 / 3) / G, v = (j + 1.0 / 3) / G;
                    const qx = a.x + (b.x - a.x) * u + (c.x - a.x) * v;
                    const qy = a.y + (b.y - a.y) * u + (c.y - a.y) * v;
                    if (!inside({x: qx, y: qy})) o++;
                }
            outside += ar * o / n;
        }
        const footprint = Math.abs(signedArea(ring));
        if (Math.abs(roofArea - footprint) > 0.001 * footprint) {
            problems.push(`roof covers ${(100 * roofArea / footprint).toFixed(2)}% of the footprint`);
        }
        if (outside > 1e-4 * footprint) {
            problems.push(`${(100 * outside / footprint).toFixed(2)}% of the roof lies outside the footprint`);
        }
    }
    const riseAt = (p: Point) => {
        for (const t of mesh.triangles) {
            const a = mesh.vertices[t[0]], b = mesh.vertices[t[1]], c = mesh.vertices[t[2]];
            const d = area2(a, b, c);
            if (Math.abs(d) < 1e-9) continue;
            const wa = area2(p, b, c) / d, wb = area2(a, p, c) / d, wc = 1 - wa - wb;
            if (wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) return wa * a.rise + wb * b.rise + wc * c.rise;
        }
        return 0.0;
    };
    for (const chk of fields(col[6], ';')) {
        const eq = chk.indexOf('=');
        const key = eq < 0 ? chk : chk.substring(0, eq), val = eq < 0 ? '' : chk.substring(eq + 1);
        if (key === 'maxRise') {
            const want = parseFloat(val);
            if (Math.abs(maxRise - want) > Math.max(0.3, 0.03 * want)) {
                problems.push(`highest point ${f1(maxRise)} m, want ${f1(want)} m`);
            }
        } else if (key === 'ridge') {
            // The ridge: the highest vertices, and the axis they lie along.
            const top: Point[] = [];
            for (const v of mesh.vertices)
                if (v.rise >= 0.97 * maxRise) top.push(v);
            let best = 0, axis = 0;
            for (let i = 0; i < top.length; i++)
                for (let j = i + 1; j < top.length; j++) {
                    const dx = top[j].x - top[i].x, dy = top[j].y - top[i].y, l = dx * dx + dy * dy;
                    if (l > best) { best = l; axis = bearing(dx, dy); }
                }
            const want = parseFloat(val);
            if (best === 0 || axisDiff(axis, want) > 6) {
                problems.push(`ridge runs ${axis.toFixed(0)}°, want ${want.toFixed(0)}°`);
            }
        } else if (key === 'downhill') {
            // Where the roof faces: its sloping triangles' normals, weighted by area.
            let nx = 0, ny = 0;
            for (const t of mesh.triangles) {
                const a = mesh.vertices[t[0]], b = mesh.vertices[t[1]], c = mesh.vertices[t[2]];
                const ar = Math.abs(area2(a, b, c));
                if (ar < 1e-9 || a.n[2] > 0.999) continue;
                nx += a.n[0] * ar; ny += a.n[1] * ar;
            }
            const got = bearing(nx, ny), want = parseFloat(val);
            if (angleDiff(got, want) > 10) {
                problems.push(`slopes down towards ${got.toFixed(0)}°, want ${want.toFixed(0)}°`);
            }
        } else if (key === 'ridgeSpan' || key === 'ridgeNarrow') {
            // ridgeSpan=B:L -- the top of the roof (above 90%) reaches at least L metres along bearing B.
            // ridgeNarrow=B:L -- and at most L metres: one ridge, not a roof of little ridges.
            const [bs, ls] = val.split(':');
            const b = parseFloat(bs) * Math.PI / 180, want = parseFloat(ls);
            let lo = 1e300, hi = -1e300;
            for (const v of mesh.vertices)
                if (v.rise >= 0.9 * maxRise) {
                    const a = (v.x * Math.sin(b) - v.y * Math.cos(b)) * mpu;
                    lo = Math.min(lo, a); hi = Math.max(hi, a);
                }
            if (key === 'ridgeSpan' ? hi - lo < want : hi - lo > want) {
                problems.push(`top of the roof spans ${f1(hi - lo)} m along ${bs}°, want ${key === 'ridgeSpan' ? 'at least' : 'at most'} ${want.toFixed(0)} m`);
            }
        } else if (key === 'riseAt') {
            // riseAt=X:Y:R -- the roof stands R metres above the walls at X Y (MVT units of 4096, as the
            // footprint), where the wiki or OSM2World puts it: a saltbox's ridge, a butterfly's valley.
            const [x, y, want] = val.split(':').map(Number);
            const got = riseAt({x: x * EXTENT / 4096, y: y * EXTENT / 4096});
            if (Math.abs(got - want) > Math.max(0.15, 0.03 * want)) {
                problems.push(`at ${x.toFixed(0)} ${y.toFixed(0)} the roof rises ${got.toFixed(2)} m, want ${want.toFixed(2)} m`);
            }
        } else if (key === 'closed') {
            // Nothing open under the roof's edge: along the footprint, the walls end at the eaves and the gables
            // and the high side of a skillion are the roof's own vertical faces, which reach up to its edge. Their
            // area is the roof's rise integrated along the footprint (the Minoritenkirche had no gables). Steps
            // inside the roof (gabled_height_moved, a hipped-and-gabled roof's little gable) are not under its
            // edge.
            let want = 0, got = 0;
            for (let i = 0; i < ring.length; i++) {
                const a = ring[i], b = ring[(i + 1) % ring.length];
                const len = Math.hypot(b.x - a.x, b.y - a.y) * mpu;
                const n = 64;
                for (let k = 0; k < n; k++) {
                    // Just off the edge on either side: the roof is on the inner one, and nothing on the outer.
                    const t = (k + 0.5) / n, ex = (b.x - a.x) / len * mpu, ey = (b.y - a.y) / len * mpu;
                    const q = {x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t};
                    want += Math.max(riseAt({x: q.x - ey * 1e-3, y: q.y + ex * 1e-3}), riseAt({x: q.x + ey * 1e-3, y: q.y - ex * 1e-3})) * len / n;
                }
            }
            for (const t of mesh.triangles) {
                const a = mesh.vertices[t[0]], b = mesh.vertices[t[1]], c = mesh.vertices[t[2]];
                if (Math.abs(area2(a, b, c)) * mpu * mpu > 1e-3) continue;
                const lo = Math.hypot(b.x - a.x, b.y - a.y) > 1e-6 ? b : c;
                if (!onOutline(ring, a, lo)) continue;
                const ux = (b.x - a.x) * mpu, uy = (b.y - a.y) * mpu, uz = b.rise - a.rise;
                const vx = (c.x - a.x) * mpu, vy = (c.y - a.y) * mpu, vz = c.rise - a.rise;
                got += Math.sqrt(Math.pow(uy * vz - uz * vy, 2) + Math.pow(uz * vx - ux * vz, 2) + Math.pow(ux * vy - uy * vx, 2)) / 2;
            }
            if (Math.abs(got - want) > Math.max(1.0, 0.03 * want)) {
                problems.push(`walls under the roof's edge cover ${got.toFixed(0)} m², want ${want.toFixed(0)} m²`);
            }
        } else if (key === 'open') {
            // Open at the sides (`fill-extrusion-walls` 0): no vertical face is left under the roof, and the
            // roof still covers the footprint. The Eiffel Tower's legs stood as solid wedges in their arches.
            const opened: RoofMesh = {vertices: mesh.vertices, triangles: mesh.triangles.slice()};
            openSides(opened);
            let area = 0;
            let vertical = 0;
            for (const t of opened.triangles) {
                const a = opened.vertices[t[0]], b = opened.vertices[t[1]], c = opened.vertices[t[2]];
                if (Math.abs(area2(a, b, c)) * mpu * mpu < 1e-3) vertical++;
                else area += Math.abs(area2(a, b, c)) / 2;
            }
            const footprint = Math.abs(signedArea(ring));
            if (vertical > 0) {
                problems.push(`${vertical} vertical faces left on an open roof`);
            }
            if (Math.abs(area - footprint) > 0.001 * footprint) {
                problems.push(`the open roof covers ${(100 * area / footprint).toFixed(2)}% of the footprint`);
            }
        } else {
            problems.push(`unknown check ${key}`);
        }
    }
    return problems;
}

// name | osm | z x y | shape | roofHeight | roofDirection | checks | ring (x y ..., MVT units of 4096)
const fixtures = fs.readFileSync(path.join(__dirname, '../../../test/roofs/fixtures.txt'), 'utf8')
    .split('\n')
    .filter(line => line !== '' && line[0] !== '#')
    .map(line => fields(line, '|'));

describe('roofs as the reference renderers draw them', () => {
    test('every fixture line is well formed', () => {
        for (const col of fixtures) expect(col).toHaveLength(8);
        expect(fixtures).toHaveLength(58);
    });

    test.each(fixtures.map(col => [`${col[0]} (${col[1]})`, col] as const))('%s', (_name, col) => {
        expect(check(col)).toEqual([]);
    });
});
