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
import {CrossTileSymbolIndex} from './cross_tile_symbol_index.ts';
import {Placement} from './placement.ts';
import {performSymbolLayout} from './symbol_layout.ts';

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
    performSymbolLayout({
        bucket,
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

describe('symbol-z-offset', () => {
    test('lifts a point symbol by its height in metres, kept with the symbol, its quads and its boxes', () => {
        const {bucket} = pinTile([{x: 0, y: 0, properties: {top: 42}}, {x: 100, y: 0}], {'symbol-z-offset': ['coalesce', ['get', 'top'], 0]});

        expect(bucket.symbolInstances.get(0).heightOffset).toBe(42);
        expect(bucket.symbolInstances.get(1).heightOffset).toBe(0);
        expect(bucket.icon.placedSymbolArray.get(0).heightOffset).toBe(42);
        // Every vertex of the pin's quad stands that high, for the shader.
        const vertices = bucket.icon.layoutVertexArray;
        for (let i = 0; i < 4; i++) expect(vertices.float32[(i * vertices.bytesPerElement + 24) / 4]).toBe(42);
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
