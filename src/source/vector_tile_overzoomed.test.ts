import {describe, test, expect} from 'vitest';
import fs from 'fs';
import path from 'path';
import Point from '@mapbox/point-geometry';
import {PbfReader} from 'pbf';
import {VectorTile} from '@mapbox/vector-tile';
import {sliceVectorTileLayer} from './vector_tile_overzoomed.ts';
import {CanonicalTileID} from '../tile/tile_id.ts';
import {loadGeometry} from '../data/load_geometry.ts';
import {buildRoof, metersPerTileUnit} from '../data/bucket/roof.ts';

import type {VectorTileLayerLike} from '@maplibre/vt-pbf';

/// The Pakkhús in Ólafsvík (way/236145110): a gabled house of four corners, 13.5 by 9 m, a metre over the edge between
/// the z16 tiles 28451 and 28452 (row 17099), and so whole in both, as the buildings archive keeps every footprint.
function buildings(x: number): VectorTileLayerLike {
    const data = fs.readFileSync(path.join(__dirname, `../../test/unit/assets/buildings-16-${x}-17099.mvt`));
    return new VectorTile(new PbfReader(data)).layers.buildings;
}
const pakkhus = 236145110;

/// The footprint in a sliced z18 tile, in world units of z18 at EXTENT, so that the tiles can be compared.
function footprintIn(layer: VectorTileLayerLike, tile: CanonicalTileID): Array<{x: number; y: number}> | undefined {
    for (let i = 0; i < layer.length; i++) {
        const feature = layer.feature(i);
        if (feature.properties.osmId !== pakkhus) continue;
        return loadGeometry(feature)[0].map(p => ({x: p.x + tile.x * 8192, y: p.y + tile.y * 8192}));
    }
    return undefined;
}

/// Its gabled roof, as the bucket builds it in that tile: the ends of the ridge, in the same world units.
function ridgeIn(layer: VectorTileLayerLike, tile: CanonicalTileID): string {
    for (let i = 0; i < layer.length; i++) {
        const feature = layer.feature(i);
        if (feature.properties.osmId !== pakkhus) continue;
        const ring = loadGeometry(feature)[0].map(p => ({x: p.x, y: p.y}));
        const roof = buildRoof(ring, 'gabled', 0, -1, metersPerTileUnit(tile));
        const top = Math.max(...roof.vertices.map(v => v.rise));
        const ends = new Set(roof.vertices.filter(v => v.rise > top - 0.01)
            .map(v => `${Math.round(v.x + tile.x * 8192)},${Math.round(v.y + tile.y * 8192)}`));
        return `${top.toFixed(2)} m ${[...ends].sort().join(' ')}`;
    }
    return 'none';
}

// The four z18 tiles the house reaches into, each sliced from the z16 tile it lies in.
const children = [[113807, 68398], [113807, 68399], [113808, 68398], [113808, 68399]]
    .map(([x, y]) => ({parent: new CanonicalTileID(16, x >> 2, 17099), tile: new CanonicalTileID(18, x, y)}));

describe('sliceVectorTileLayer', () => {
    test('clips a footprint at the edge of the tile it is sliced to', () => {
        const {parent, tile} = children[0];
        const ring = footprintIn(sliceVectorTileLayer(buildings(parent.x), parent, tile), tile);
        // The tile's southern edge is at 68399 * 8192; with the buffer of 256 the piece stops there.
        expect(Math.max(...ring.map(p => p.y))).toBe(68399 * 8192 + 256);
    });

    test('keeps a footprint whole for an extruded layer, so every tile builds the same roof on it', () => {
        const rings = children.map(({parent, tile}) => footprintIn(sliceVectorTileLayer(buildings(parent.x), parent, tile, true), tile));
        for (const ring of rings) expect(ring).toEqual(rings[0]);
        expect(rings[0]).toHaveLength(5);
        const roofs = children.map(({parent, tile}) => ridgeIn(sliceVectorTileLayer(buildings(parent.x), parent, tile, true), tile));
        expect(new Set(roofs).size).toBe(1);
        // One ridge along the long side, as at z16. Clipped, three tiles built three roofs: one along the house and
        // two smaller ones across it, 1.5 m high.
        const clipped = children.map(({parent, tile}) => ridgeIn(sliceVectorTileLayer(buildings(parent.x), parent, tile), tile));
        expect(new Set(clipped.filter(r => r !== 'none')).size).toBe(3);
    });

    test('still clips a polygon whose coordinates would not fit in 16 bits, and leaves out one that does not reach the tile', () => {
        const square = (x0: number, y0: number, x1: number, y1: number) =>
            [[new Point(x0, y0), new Point(x1, y0), new Point(x1, y1), new Point(x0, y1), new Point(x0, y0)]];
        const shapes = [square(-1000, -1000, 3000, 3000), square(0, 0, 4096 * 6, 100), square(4096 * 3, 4096 * 3, 4096 * 3 + 50, 4096 * 3 + 50)];
        const layer = {
            name: 'buildings', extent: 4096, version: 2, length: shapes.length,
            feature: (i: number) => ({type: 3 as const, id: i, properties: {}, extent: 4096, loadGeometry: () => shapes[i]})
        } as unknown as VectorTileLayerLike;
        // z0 to z2: the target is the top-left quarter of the top-left quarter, so the source scales by 4.
        const sliced = sliceVectorTileLayer(layer, new CanonicalTileID(0, 0, 0), new CanonicalTileID(2, 0, 0), true);
        expect(sliced).toHaveLength(2);
        const [whole, long] = [0, 1].map(i => sliced.feature(i).loadGeometry()[0]);
        expect(whole).toHaveLength(5);
        expect(Math.min(...whole.map(p => p.x))).toBe(-4000);
        // 24,576 units long at z0 is 98,304 at z2, past the 16,383 a tile of 4096 can hold: clipped at the buffer.
        expect(Math.max(...long.map(p => p.x))).toBe(4096 + 128);
    });
});
