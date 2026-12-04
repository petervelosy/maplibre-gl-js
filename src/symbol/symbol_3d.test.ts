import {describe, expect, test, vi} from 'vitest';
import Point from '@mapbox/point-geometry';
import {CollisionBoxArray, type SymbolLayoutArray} from '../data/array_types.g.ts';
import {STEM, SymbolBucket} from '../data/bucket/symbol_bucket.ts';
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
import {symbolLiftMetresPerDepth} from './symbol_elevation.ts';
import {projectCamera} from '../camera/project_camera.ts';
import {moveCenterToElevation} from '../camera/camera_updates.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';

import type {BucketParameters, IndexedFeature} from '../data/bucket.ts';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {StyleImage} from '../style/style_image.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

// The Basilical fork's symbols in 3D, as MapLibre Native's fork draws them: `symbol-z-offset`, `symbol-occlusion-opacity`,
// `symbol-z-order: viewport-y` with a sort key, `symbol-stem-base` and `symbol-z-lift`.

/** A z16 tile whose top left corner is at 0, 0: the centre of the test camera's view. */
const tileID = new OverscaledTileID(16, 0, 16, 32768, 32768);

type Site = {x: number; y: number; properties?: Record<string, unknown>; line?: boolean};

function feature(site: Site, index: number): IndexedFeature {
    const geometry = site.line ? [[new Point(site.x, site.y), new Point(site.x + 4000, site.y)]] : [[new Point(site.x, site.y)]];
    return {
        feature: {
            extent: 8192,
            type: site.line ? 2 : 1,
            id: index + 1,
            properties: {icon: 'pin', ...site.properties},
            loadGeometry: () => geometry
        },
        id: index + 1,
        index,
        sourceLayerIndex: 0
    } as unknown as IndexedFeature;
}

/** A symbol layer's layout, the fork's properties included, which the spec's types do not know. */
type Layout = Record<string, unknown>;

const image = (width: number, height: number) => ({data: new RGBAImage({width, height}), pixelRatio: 1, version: 0} as StyleImage);

/** A pin's image, and the stem's and the foot's that `symbol-stem-base` asks for. */
const images: Record<string, StyleImage> = {
    'pin': image(20, 20),
    'symbol-stem': image(3, 4),
    'symbol-stem-foot': image(8, 8)
};

function imagePositions(): Record<string, ImagePosition> {
    const positions: Record<string, ImagePosition> = {};
    let x = 0;
    for (const [name, img] of Object.entries(images)) {
        positions[name] = new ImagePosition({x, y: 0, w: img.data.width + 2, h: img.data.height + 2}, img);
        x += img.data.width + 2;
    }
    return positions;
}

function iconLayer(layout: Layout): SymbolStyleLayer {
    const layer = new SymbolStyleLayer({
        id: 'pins',
        type: 'symbol',
        source: 'sites',
        layout: {'icon-image': ['get', 'icon'], ...layout}
    } as unknown as LayerSpecification, {});
    layer.recalculate({zoom: 16, zoomHistory: {}} as EvaluationParameters, undefined);
    return layer;
}

/** A tile holding a pin at each site, laid out in a bucket of a layer with `layout`. */
function pinTile(sites: Site[], layout: Layout, collisionBoxArray = new CollisionBoxArray()) {
    const layer = iconLayer(layout);
    const bucket = new SymbolBucket({
        overscaling: 1,
        zoom: 16,
        collisionBoxArray,
        layers: [layer]
    } as BucketParameters<SymbolStyleLayer>);
    const options = createPopulateOptions([]);
    bucket.populate(sites.map(feature), options, tileID.canonical);
    const glyphMap = createGlyphMap();
    performSymbolLayout({
        bucket,
        glyphMap,
        glyphPositions: glyphMap,
        imageMap: images,
        imagePositions: imagePositions(),
        canonical: tileID.canonical,
        subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision
    } as any);
    const tile = new Tile(tileID, 512);
    tile.latestFeatureIndex = new FeatureIndex(tileID);
    tile.buckets = {pins: bucket};
    tile.collisionBoxArray = collisionBoxArray;
    new CrossTileSymbolIndex().addLayer(layer, [tile], 0);
    return {tile, bucket, layer, iconDependencies: options.iconDependencies};
}

/** Places the tile's symbols as seen by a camera pitched over the tile's corner, returning each icon box placed. */
function place(tile: Tile, layer: SymbolStyleLayer, camera: {pitch?: number; bearing?: number} = {pitch: 60}) {
    const {projectedCamera} = createTestCamera({width: 512, height: 512, center: [0, 0], zoom: 16, ...camera});
    const placement = new Placement(projectedCamera, undefined, 0, true);
    const placed: number[][] = [];
    const placeCollisionBox = placement.collisionIndex.placeCollisionBox.bind(placement.collisionIndex);
    vi.spyOn(placement.collisionIndex, 'placeCollisionBox').mockImplementation((...args) => {
        const result = placeCollisionBox(...args);
        placed.push(result.box);
        return result;
    });
    const parts = [];
    placement.getBucketParts(parts, layer, tile, false);
    for (const part of parts) placement.placeLayerBucketPart(part, {}, false);
    return {placement, placed};
}

/** A symbol vertex's `a_height_offset`: the height it stands at, and what it is of a symbol on a stem. */
function heightAndStem(vertices: SymbolLayoutArray, i: number): [number, number] {
    const at = i * vertices.bytesPerElement / 4 + 6;
    return [vertices.float32[at], vertices.float32[at + 1]];
}

describe('symbol-z-offset', () => {
    test('lifts a point symbol by its height in metres, kept with the symbol, its quads and its boxes', () => {
        const {bucket} = pinTile([{x: 0, y: 0, properties: {top: 42}}, {x: 100, y: 0}], {'symbol-z-offset': ['coalesce', ['get', 'top'], 0]});

        expect(bucket.symbolInstances.get(0).heightOffset).toBe(42);
        expect(bucket.symbolInstances.get(1).heightOffset).toBe(0);
        expect(bucket.icon.placedSymbolArray.get(0).heightOffset).toBe(42);
        // Every vertex of the pin's quad stands that high, for the shader.
        const vertices = bucket.icon.layoutVertexArray;
        for (let i = 0; i < 4; i++) expect(heightAndStem(vertices, i)).toEqual([42, 0]);
        expect(bucket.maxHeightOffset).toBe(42);
    });

    test('adds to symbol-height-offset', () => {
        const {bucket} = pinTile([{x: 0, y: 0}], {'symbol-z-offset': 30, 'symbol-height-offset': 5});
        expect(bucket.symbolInstances.get(0).heightOffset).toBe(35);
    });

    test('is ignored by symbols placed along lines', () => {
        const {bucket} = pinTile([{x: 0, y: 1000, line: true}], {'symbol-z-offset': 30, 'symbol-placement': 'line'});
        expect(bucket.symbolInstances.length).toBeGreaterThan(0);
        expect(bucket.symbolInstances.get(0).heightOffset).toBe(0);
    });

    test('collides where the lifted symbol is drawn: higher on the screen', () => {
        const ground = pinTile([{x: 0, y: 0}], {});
        const lifted = pinTile([{x: 0, y: 0}], {'symbol-z-offset': 50});
        const [groundBox] = place(ground.tile, ground.layer).placed;
        const [liftedBox] = place(lifted.tile, lifted.layer).placed;

        expect(liftedBox[0] + liftedBox[2]).toBeCloseTo(groundBox[0] + groundBox[2], 3);
        expect(groundBox[1] - liftedBox[1]).toBeGreaterThan(20);
    });
});

describe('symbol-z-order: viewport-y with a symbol-sort-key', () => {
    // Three pins down the screen, the farthest (top) the least important: key order differs from screen order.
    const sites: Site[] = [
        {x: 0, y: 100, properties: {rank: 2}},
        {x: 0, y: 300, properties: {rank: 0}},
        {x: 0, y: 200, properties: {rank: 1}}
    ];
    const byKey = {'symbol-sort-key': ['get', 'rank'], 'symbol-z-order': 'viewport-y', 'icon-allow-overlap': true};

    test('lays the symbols out in key order, in one segment drawn by the screen', () => {
        const {bucket} = pinTile(sites, byKey);
        expect(bucket.placesByKey).toBe(true);
        expect(bucket.sortFeaturesByY).toBe(true);
        expect(bucket.sortFeaturesByKey).toBe(false);
        expect([0, 1, 2].map(i => bucket.symbolInstances.get(i).anchorY)).toEqual([300, 200, 100]);
        expect(bucket.icon.segments.get()).toHaveLength(1);
        expect(bucket.sortKeyRanges).toHaveLength(0);
    });

    test('draws the farthest first, so that the nearest is on top', () => {
        const {bucket} = pinTile(sites, byKey);
        bucket.sortFeatures(0);
        // Features by their index in the source: the one at y 100 (index 0) at the back, the one at 300 in front.
        expect(bucket.featureSortOrder).toEqual([0, 2, 1]);
    });

    test('places the symbols in key order', () => {
        const {tile, layer} = pinTile(sites, byKey);
        const {placed} = place(tile, layer, {pitch: 0});
        // The boxes are on the screen: the order they were placed in, down the screen, is the key's.
        const ys = placed.map(box => (box[1] + box[3]) / 2);
        expect(ys[0]).toBeGreaterThan(ys[1]);
        expect(ys[1]).toBeGreaterThan(ys[2]);
    });

    test('of two that collide, the one with the lower key takes its place, wherever it is on the screen', () => {
        // The farther one (higher on the screen) is the more important: upstream placed the nearer first.
        const colliding: Site[] = [{x: 0, y: 100, properties: {rank: 0}}, {x: 0, y: 110, properties: {rank: 1}}];
        const keyed = pinTile(colliding, {'symbol-sort-key': ['get', 'rank'], 'symbol-z-order': 'viewport-y'});
        const keyedPlacement = place(keyed.tile, keyed.layer, {pitch: 0}).placement;
        const placedAt = (bucket: SymbolBucket, placement: Placement) =>
            [0, 1].filter(i => placement.placements[bucket.symbolInstances.get(i).crossTileID].icon).map(i => bucket.symbolInstances.get(i).anchorY);
        expect(placedAt(keyed.bucket, keyedPlacement)).toEqual([100]);

        const upstream = pinTile(colliding, {'symbol-z-order': 'viewport-y'});
        const upstreamPlacement = place(upstream.tile, upstream.layer, {pitch: 0}).placement;
        expect(placedAt(upstream.bucket, upstreamPlacement)).toEqual([110]);
    });
});

describe('symbol-stem-base', () => {
    const stems = {'symbol-z-offset': ['+', ['get', 'top'], 30], 'symbol-stem-base': ['get', 'top']};

    test('asks for the stem\'s and the foot\'s images', () => {
        expect(pinTile([{x: 0, y: 0}], stems).iconDependencies).toMatchObject({'pin': true, 'symbol-stem': true, 'symbol-stem-foot': true});
        expect(pinTile([{x: 0, y: 0}], {}).iconDependencies).toEqual({'pin': true});
    });

    test('stands a symbol on a stem from its base up to it, with a foot at the base', () => {
        const {bucket} = pinTile([{x: 0, y: 0, properties: {top: 12}}], stems);
        const instance = bucket.symbolInstances.get(0);
        // The stem and its foot go before the pin's own quad, under it, and are placed and faded with it.
        expect(instance.numIconVertices).toBe(12);
        expect(bucket.icon.placedSymbolArray.get(0).numGlyphs).toBe(3);
        const vertices = bucket.icon.layoutVertexArray;
        const quad = (q: number) => [0, 1, 2, 3].map(v => heightAndStem(vertices, q * 4 + v));
        // The stem: its top row up with the pin, its bottom row at the base.
        expect(quad(0)).toEqual([[42, STEM.top], [42, STEM.top], [12, STEM.bottom], [12, STEM.bottom]]);
        // The foot, all of it at the base.
        expect(quad(1)).toEqual([[12, STEM.foot], [12, STEM.foot], [12, STEM.foot], [12, STEM.foot]]);
        // The pin up on its stem.
        expect(quad(2)).toEqual([[42, STEM.symbol], [42, STEM.symbol], [42, STEM.symbol], [42, STEM.symbol]]);
        // It still collides as itself, 42 m up.
        expect(instance.heightOffset).toBe(42);
    });

    test('the stem is a line with no height of its own, at its image\'s width; the foot is its image', () => {
        const {bucket} = pinTile([{x: 0, y: 0, properties: {top: 12}}], stems);
        const vertices = bucket.icon.layoutVertexArray;
        // a_pos_offset: the corner's offset from the anchor, times 32.
        const offset = (v: number) => [vertices.int16[v * vertices.bytesPerElement / 2 + 2] / 32, vertices.int16[v * vertices.bytesPerElement / 2 + 3] / 32];
        expect([0, 1, 2, 3].map(offset)).toEqual([[-2.5, 0], [2.5, 0], [-2.5, 0], [2.5, 0]]);
        expect([4, 5, 6, 7].map(offset)).toEqual([[-5, -5], [5, -5], [-5, 5], [5, 5]]);
    });

    test('its text stands up on the stem with it', () => {
        const {bucket} = pinTile([{x: 0, y: 0, properties: {top: 12}}], {...stems, 'text-field': 'abc', 'text-font': ['Test']});
        const vertices = bucket.text.layoutVertexArray;
        expect(vertices.length).toBeGreaterThan(0);
        for (let i = 0; i < vertices.length; i++) expect(heightAndStem(vertices, i)).toEqual([42, STEM.symbol]);
    });

    test('a symbol with no stem images stands on none', () => {
        const stem = images['symbol-stem'];
        delete images['symbol-stem'];
        try {
            const {bucket} = pinTile([{x: 0, y: 0, properties: {top: 12}}], stems);
            expect(bucket.symbolInstances.get(0).numIconVertices).toBe(4);
            expect(heightAndStem(bucket.icon.layoutVertexArray, 0)).toEqual([42, STEM.none]);
        } finally {
            images['symbol-stem'] = stem;
        }
    });

    test('is for point symbols only', () => {
        const {bucket} = pinTile([{x: 0, y: 1000, line: true}], {...stems, 'symbol-placement': 'line'});
        expect(bucket.hasStems).toBe(false);
    });
});

describe('symbol-extrusion-anchor', () => {
    test('records the extrusion each point symbol stands on, by id, and where its anchor is', () => {
        const {bucket} = pinTile([{x: 100, y: 200, properties: {id: 'way/1'}}, {x: 300, y: 400}],
            {'symbol-extrusion-anchor': ['coalesce', ['get', 'id'], '']});
        expect(bucket.extrusionAnchors).toEqual([{key: 'way/1', x: 100, y: 200}]);
    });

    test('is for point symbols only', () => {
        const {bucket} = pinTile([{x: 0, y: 1000, line: true, properties: {id: 'way/1'}}],
            {'symbol-extrusion-anchor': ['get', 'id'], 'symbol-placement': 'line'});
        expect(bucket.symbolInstances.length).toBeGreaterThan(0);
        expect(bucket.extrusionAnchors).toEqual([]);
    });
});

describe('symbol-z-lift', () => {
    test('is a length on the screen in metres per unit of a symbol\'s depth: a pixel is 1 / pixelsPerMeter metres at the centre', () => {
        const {projectedCamera} = createTestCamera({width: 512, height: 512, center: [16.37, 48.21], zoom: 16, pitch: 60});
        expect(symbolLiftMetresPerDepth(projectedCamera, 40)).toBeCloseTo(40 / projectedCamera.pixelsPerMeter / projectedCamera.cameraToCenterDistance, 12);
        expect(symbolLiftMetresPerDepth(projectedCamera, 40) * projectedCamera.cameraToCenterDistance).toBeCloseTo(40 / projectedCamera.pixelsPerMeter, 9);
        expect(symbolLiftMetresPerDepth(projectedCamera, 0)).toBe(0);
    });

    // Ported from the native fork's TerrainCamera.AStemKeepsItsLengthWhenAGestureEnds. A pin's stem is `symbol-z-lift`
    // long on the screen, turned into metres for the view. The centre moved onto the ground at a gesture's end changes
    // the zoom without moving the camera; turned into metres by the zoom alone, the stem then grew or shrank on the
    // screen as the camera came to rest. Per unit of the symbol's depth it is the same before and after.
    test('a stem keeps its length when the centre moves onto the ground with the camera where it is', () => {
        const {state, context} = createTestCamera({width: 512, height: 512, center: [11.4041, 47.27], zoom: 14, pitch: 60});
        // A pin on the slope a little ahead of the centre, 600 m up.
        const pin = new OverscaledTileID(14, 0, 14, 8711, 5744).toUnwrapped();
        const stemMetres = (view: typeof state) => {
            const camera = projectCamera(view, context);
            const clip = getCameraMath(camera).projectTileCoordinates(camera, 500, 3000, pin, 600);
            return symbolLiftMetresPerDepth(camera, 40) * clip.signedDistanceFromCamera;
        };
        const zoomOnly = (view: typeof state) => 40 / projectCamera(view, context).pixelsPerMeter;

        const moved = moveCenterToElevation(state, context, 900);
        expect(moved.zoom).not.toBeCloseTo(state.zoom, 2);
        expect(stemMetres(state)).toBeGreaterThan(0);
        expect(Math.abs(stemMetres(moved) - stemMetres(state))).toBeLessThan(stemMetres(state) * 0.005);
        // The zoom alone would have changed it: the centre did move.
        expect(Math.abs(zoomOnly(moved) - zoomOnly(state))).toBeGreaterThan(zoomOnly(state) * 0.05);
    });

    test('a lifted symbol collides where it is drawn: as high as the same height in metres', () => {
        const camera = {pitch: 60};
        const {projectedCamera} = createTestCamera({width: 512, height: 512, center: [0, 0], zoom: 16, ...camera});
        const lifted = pinTile([{x: 0, y: 0}], {'symbol-z-lift': 40});
        const [liftedBox] = place(lifted.tile, lifted.layer, camera).placed;
        // The pin stands at the view's centre, on the ground: its depth is the camera's distance to the centre.
        const metres = symbolLiftMetresPerDepth(projectedCamera, 40) * projectedCamera.cameraToCenterDistance;
        const standing = pinTile([{x: 0, y: 0}], {'symbol-z-offset': metres});
        const [standingBox] = place(standing.tile, standing.layer, camera).placed;
        const ground = pinTile([{x: 0, y: 0}], {});
        const [groundBox] = place(ground.tile, ground.layer, camera).placed;

        for (let i = 0; i < 4; i++) expect(liftedBox[i]).toBeCloseTo(standingBox[i], 2);
        expect(groundBox[1] - liftedBox[1]).toBeGreaterThan(10);
    });

    test('is for point symbols only', () => {
        const lifted = pinTile([{x: 0, y: 1000, line: true}], {'symbol-z-lift': 40, 'symbol-placement': 'line'});
        const ground = pinTile([{x: 0, y: 1000, line: true}], {'symbol-placement': 'line'});
        expect(place(lifted.tile, lifted.layer).placed).toEqual(place(ground.tile, ground.layer).placed);
    });
});
