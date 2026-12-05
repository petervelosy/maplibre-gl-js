import {describe, expect, test, vi} from 'vitest';
import Point from '@mapbox/point-geometry';
import {CollisionBoxArray} from '../data/array_types.g.ts';
import {SymbolBucket} from '../data/bucket/symbol_bucket.ts';
import {FeatureIndex} from '../data/feature_index.ts';
import {ImagePosition} from '../render/image_atlas.ts';
import {SubdivisionGranularitySetting} from '../render/subdivision_granularity_settings.ts';
import {SymbolStyleLayer} from '../style/style_layer/symbol_style_layer.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {Tile} from '../tile/tile.ts';
import {RGBAImage} from '../util/image.ts';
import {createTestCamera} from '../util/test/util.ts';
import {createPopulateOptions} from '../../test/unit/lib/tile.ts';
import {createGlyphMap} from '../../test/unit/lib/create_symbol_layer.ts';
import {CrossTileSymbolIndex} from './cross_tile_symbol_index.ts';
import {Placement} from './placement.ts';
import {performSymbolLayout} from './symbol_layout.ts';
import {localScaleAt, localScaleAtDepth, localScaleOf, type LocalScale} from './symbol_local_scale.ts';

import type {BucketParameters, IndexedFeature} from '../data/bucket.ts';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {StyleImage} from '../style/style_image.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

// `symbol-local-scale` and `symbol-local-scale-range` (the Basilical fork), through the real layout and placement. As in
// symbol_local_minzoom.test.ts, the camera looks at 0, 0 at zoom 16 tilted to 60°, and a point s pixels north of the
// centre is at depth c + s sin p along the view (c is `cameraToCenterDistance`): at s = c / sin p, twice the centre's
// distance, one zoom below the map's.

const zoom = 16;
const pitch = 60;
const sinPitch = Math.sin(pitch * Math.PI / 180);

/** A site `n` pixels north of the centre (south where negative) and `x` east of it. */
type Site = {x: number; n: number};

/** The row of tiles a site is in: south of the centre 32768, then 32767 and 32766 going north, 512 px each. */
const rowOf = (site: Site) => 32768 - Math.max(0, Math.ceil(site.n / 512));

function feature(site: Site, index: number): IndexedFeature {
    const y = (32768 - rowOf(site)) * 512 - site.n;
    const geometry = [[new Point(site.x * 16, y * 16)]];
    return {
        feature: {extent: 8192, type: 1, id: index + 1, properties: {name: 'ab'}, loadGeometry: () => geometry},
        id: index + 1,
        index,
        sourceLayerIndex: 0
    } as unknown as IndexedFeature;
}

const images: Record<string, StyleImage> = {pin: {data: new RGBAImage({width: 20, height: 20}), pixelRatio: 1, version: 0} as StyleImage};
const imagePositions = () => ({pin: new ImagePosition({x: 0, y: 0, w: 22, h: 22}, images.pin)});

function sitesLayer(layout: Record<string, unknown>): SymbolStyleLayer {
    const layer = new SymbolStyleLayer({
        id: 'sites',
        type: 'symbol',
        source: 'heritage',
        layout: {'icon-image': 'pin', 'text-field': ['get', 'name'], 'text-font': ['Test'], ...layout}
    } as unknown as LayerSpecification, {});
    layer.recalculate({zoom, zoomHistory: {}} as EvaluationParameters, undefined);
    return layer;
}

/** The tiles with the sites, a tile for each list of them, laid out and indexed across tiles as the map does. */
function tilesWith(layer: SymbolStyleLayer, ...lists: Site[][]): Tile[] {
    const tiles = lists.map(sites => {
        const tileID = new OverscaledTileID(16, 0, 16, 32768, rowOf(sites[0]));
        const collisionBoxArray = new CollisionBoxArray();
        const bucket = new SymbolBucket({overscaling: 1, zoom, collisionBoxArray, layers: [layer]} as BucketParameters<SymbolStyleLayer>);
        bucket.populate(sites.map(feature), createPopulateOptions([]), tileID.canonical);
        const glyphMap = createGlyphMap();
        performSymbolLayout({bucket, glyphMap, glyphPositions: glyphMap, imageMap: images, imagePositions: imagePositions(),
            canonical: tileID.canonical, subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision} as any);
        const tile = new Tile(tileID, 512);
        tile.latestFeatureIndex = new FeatureIndex(tileID);
        tile.buckets = {sites: bucket};
        tile.collisionBoxArray = collisionBoxArray;
        return tile;
    });
    new CrossTileSymbolIndex().addLayer(layer, tiles, 0);
    return tiles;
}

/** Places the tiles' symbols, returning the placement and every box placeCollisionBox worked out, in order. */
function place(layer: SymbolStyleLayer, tiles: Tile[], tilt = pitch) {
    const {projectedCamera} = createTestCamera({width: 512, height: 512, center: [0, 0], zoom, pitch: tilt, maxPitch: 85});
    const placement = new Placement(projectedCamera, undefined, 300, true);
    const boxes: number[][] = [];
    const placeCollisionBox = placement.collisionIndex.placeCollisionBox.bind(placement.collisionIndex);
    vi.spyOn(placement.collisionIndex, 'placeCollisionBox').mockImplementation((...args) => {
        const result = placeCollisionBox(...args);
        boxes.push(result.box);
        return result;
    });
    const seenCrossTileIDs = {};
    for (const tile of tiles) {
        const parts = [];
        placement.getBucketParts(parts, layer, tile, false);
        for (const part of parts) placement.placeLayerBucketPart(part, seenCrossTileIDs, false);
    }
    return {placement, boxes, c: projectedCamera.cameraToCenterDistance};
}

/** For each tile, for each site, whether its icon is placed. */
function iconsShown(placement: Placement, tiles: Tile[]): boolean[][] {
    return tiles.map(tile => {
        const bucket = tile.buckets.sites as SymbolBucket;
        const result = [];
        for (let i = 0; i < bucket.symbolInstances.length; i++) result.push(placement.placements[bucket.symbolInstances.get(i).crossTileID].icon);
        return result;
    });
}

const width = (box: number[]) => box[2] - box[0];
const height = (box: number[]) => box[3] - box[1];

const webScale: LocalScale = {scale: 0.6, from: 0.2, to: 1.4};

describe('localScaleAt', () => {
    test('is 1 nearer than the start, the factor beyond the end, and half way between at the middle', () => {
        expect(localScaleAt(-1, webScale)).toBe(1);
        expect(localScaleAt(0.2, webScale)).toBe(1);
        expect(localScaleAt(1.4, webScale)).toBeCloseTo(0.6, 12);
        expect(localScaleAt(3, webScale)).toBeCloseTo(0.6, 12);
        expect(localScaleAt(0.8, webScale)).toBeCloseTo(0.8, 12);
    });

    test('shrinks steadily with the distance, without a step or a kink: a symbol coming nearer grows smoothly', () => {
        const step = 1e-3;
        let previous = localScaleAt(-0.5, webScale);
        let previousRate = 0;
        let largestChangeOfRate = 0;
        for (let d = -0.5 + step; d <= 2.5; d += step) {
            const value = localScaleAt(d, webScale);
            expect(value).toBeLessThanOrEqual(previous);
            // The steepest slope of smoothstep is 1.5 times the mean: 0.4 over 1.2 zooms.
            expect(previous - value).toBeLessThan(1.5 * 0.4 / 1.2 * step + 1e-9);
            const rate = (previous - value) / step;
            largestChangeOfRate = Math.max(largestChangeOfRate, Math.abs(rate - previousRate));
            previous = value;
            previousRate = rate;
        }
        // The rate of shrinking changes gradually as well, also where the range begins and ends.
        expect(largestChangeOfRate).toBeLessThan(0.01);
    });

    test('goes by the depth over the centre\'s, as the local zoom does: one zoom below at twice the distance', () => {
        expect(localScaleAtDepth(1536, 768, webScale)).toBeCloseTo(localScaleAt(1, webScale), 12);
        expect(localScaleAtDepth(384, 768, webScale)).toBe(1);
        expect(localScaleAtDepth(1536, 768, null)).toBe(1);
        expect(localScaleAtDepth(0, 768, webScale)).toBe(1);
    });
});

describe('localScaleOf', () => {
    test('is null unset, at 1, and for symbols placed along lines', () => {
        expect(localScaleOf(sitesLayer({}).layout)).toBeNull();
        expect(localScaleOf(sitesLayer({'symbol-local-scale': 1}).layout)).toBeNull();
        expect(localScaleOf(sitesLayer({'symbol-local-scale': 0.6, 'symbol-placement': 'line'}).layout)).toBeNull();
    });

    test('is the factor and the range at the map\'s zoom, the range\'s default 0.5 to 2', () => {
        expect(localScaleOf(sitesLayer({'symbol-local-scale': 0.6}).layout)).toEqual({scale: 0.6, from: 0.5, to: 2});
        expect(localScaleOf(sitesLayer({'symbol-local-scale': ['interpolate', ['linear'], ['zoom'], 14, 1, 18, 0.5],
            'symbol-local-scale-range': [0.2, 1.4]}).layout)).toEqual({scale: 0.75, from: 0.2, to: 1.4});
    });

    test('an empty range is a step at its start, not undefined', () => {
        const {from, to} = localScaleOf(sitesLayer({'symbol-local-scale': 0.6, 'symbol-local-scale-range': [1, 1]}).layout);
        expect(from).toBe(1);
        expect(to).toBeGreaterThan(1);
    });
});

describe('symbol-local-scale in placement', () => {
    const layout = {'symbol-local-scale': 0.6, 'symbol-local-scale-range': [0.2, 1.4]};
    // 1000 px north: log2(1 + 1000 sin p / c) zooms below the map's.
    const far = [{x: 100, n: 1000}];
    const near = [{x: 100, n: -200}];

    test('a far symbol\'s boxes are as much smaller as the factor at its distance, on top of the perspective', () => {
        const plain = sitesLayer({});
        const scaled = sitesLayer(layout);
        const before = place(plain, tilesWith(plain, far));
        const after = place(scaled, tilesWith(scaled, far));
        const factor = localScaleAt(Math.log2(1 + 1000 * sinPitch / before.c), webScale);
        expect(factor).toBeLessThan(0.8);
        expect(after.boxes).toHaveLength(before.boxes.length);
        for (let i = 0; i < before.boxes.length; i++) {
            expect(width(after.boxes[i])).toBeCloseTo(width(before.boxes[i]) * factor, 6);
            expect(height(after.boxes[i])).toBeCloseTo(height(before.boxes[i]) * factor, 6);
        }
    });

    test('a symbol nearer than the range keeps its boxes, and on a flat map every symbol does', () => {
        const plain = sitesLayer({});
        const scaled = sitesLayer(layout);
        expect(place(scaled, tilesWith(scaled, near)).boxes).toEqual(place(plain, tilesWith(plain, near)).boxes);
        expect(place(scaled, tilesWith(scaled, far), 0).boxes).toEqual(place(plain, tilesWith(plain, far), 0).boxes);
    });

    test('two far symbols that collided both fit, while two near ones still collide', () => {
        // Icons alone. 1000 px north, 30 px of ground apart are 14.1 px on the screen, where a pin's box (20 px and
        // its padding) is 17.6 px at the perspective's 0.74 and 11.8 px at the factor's 0.67 on top of it. 100 px
        // south, 12 px apart are 13.5 px on the screen, and the boxes 25.5 px.
        const sites = (n: number, apart: number) => [{x: 100, n}, {x: 100 + apart, n}];
        const plain = sitesLayer({'text-field': ''});
        const scaled = sitesLayer({...layout, 'text-field': ''});
        const plainTiles = tilesWith(plain, sites(-100, 12), sites(1000, 30));
        const scaledTiles = tilesWith(scaled, sites(-100, 12), sites(1000, 30));
        expect(iconsShown(place(plain, plainTiles).placement, plainTiles)).toEqual([[true, false], [true, false]]);
        expect(iconsShown(place(scaled, scaledTiles).placement, scaledTiles)).toEqual([[true, false], [true, true]]);
    });

    test('the boxes are the same in every placement while the camera is still', () => {
        const scaled = sitesLayer(layout);
        const tiles = tilesWith(scaled, near, far);
        expect(place(scaled, tiles).boxes).toEqual(place(scaled, tiles).boxes);
    });

    test('a layer with an icon-offset, drawn without the perspective ratio, collides without it too', () => {
        // The shaders leave the perspective ratio out of such a layer's size (u_is_offset): a photo card is as large
        // far off as near, and only the factor makes it smaller.
        const offset = sitesLayer({'icon-offset': [0, -2], 'text-field': ''});
        const plain = sitesLayer({'text-field': ''});
        const scaled = sitesLayer({...layout, 'icon-offset': [0, -2], 'text-field': ''});
        const flat = place(plain, tilesWith(plain, far), 0).boxes[0];
        const tilted = place(plain, tilesWith(plain, far)).boxes[0];
        const perspective = 0.5 + 0.5 / (1 + 1000 * sinPitch / place(plain, tilesWith(plain, far)).c);
        expect(width(tilted)).toBeCloseTo(width(flat) * perspective, 6);
        expect(width(place(offset, tilesWith(offset, far)).boxes[0])).toBeCloseTo(width(flat), 6);
        const after = place(scaled, tilesWith(scaled, far));
        const factor = localScaleAt(Math.log2(1 + 1000 * sinPitch / after.c), webScale);
        expect(width(after.boxes[0])).toBeCloseTo(width(flat) * factor, 6);
    });
});
