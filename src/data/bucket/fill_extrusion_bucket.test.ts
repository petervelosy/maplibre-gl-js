import {beforeAll, describe, test, expect} from 'vitest';
import Point from '@mapbox/point-geometry';
import {FillExtrusionBucket, TERRAIN_ANCHORED_CENTROID} from './fill_extrusion_bucket.ts';
import {EXTENT} from '../extent.ts';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {updateTerrainAnchors} from '../../webgl/draw/draw_fill_extrusion.ts';
import {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import {type CreateBucketParameters, createPopulateOptions, getFeaturesFromLayer, loadVectorTile} from '../../../test/unit/lib/tile.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import type {ZoomHistory} from '../../style/zoom_history.ts';
import type {BucketParameters} from '../bucket.ts';
import type {VectorTileLayerLike} from '@maplibre/vt-pbf';
import type {IndexedFeature} from '../bucket.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {FrameRenderContext} from '../../render/frame_render_context.ts';

function createFillExtrusionBucket({id, layout, paint, globalState, availableImages}: CreateBucketParameters): FillExtrusionBucket {
    const layer = new FillExtrusionStyleLayer({
        id,
        type: 'fill-extrusion',
        layout,
        paint
    } as LayerSpecification, globalState);
    layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters,
        availableImages);

    return new FillExtrusionBucket({layers: [layer]} as BucketParameters<FillExtrusionStyleLayer>);
}

describe('FillExtrusionBucket', () => {
    let sourceLayer: VectorTileLayerLike;
    beforeAll(() => {
        // Load fill extrusion features from fixture tile.
        sourceLayer = loadVectorTile().layers.water;
    });

    test('FillExtrusionBucket fill-pattern with global-state', () => {
        const availableImages = [];
        const bucket = createFillExtrusionBucket({id: 'test',
            paint: {'fill-extrusion-pattern': ['coalesce', ['get', 'pattern'], ['global-state', 'pattern']]},
            globalState: {pattern: 'test-pattern'},
            availableImages
        });

        bucket.populate(getFeaturesFromLayer(sourceLayer), createPopulateOptions(availableImages), undefined);

        expect(bucket.features.length).toBeGreaterThan(0);
        expect(bucket.features[0].patterns).toEqual({
            test: {min: 'test-pattern', mid: 'test-pattern', max: 'test-pattern'}
        });
    });

    test('FillExtrusionBucket populates vertices with fill-extrusion-rounded-corner-distance layout property', () => {
        const bucketWithoutRounding = createFillExtrusionBucket({
            id: 'test-no-rounding',
            layout: {'fill-extrusion-rounded-corner-distance': 0},
            paint: {'fill-extrusion-height': 10}
        });
        const bucketWithRounding = createFillExtrusionBucket({
            id: 'test-rounding',
            layout: {'fill-extrusion-rounded-corner-distance': 5},
            paint: {'fill-extrusion-height': 10}
        });

        const features = getFeaturesFromLayer(sourceLayer);
        const populateOptions = createPopulateOptions([]);

        bucketWithoutRounding.populate(features, populateOptions, {x: 0, y: 0, z: 14} as any);
        bucketWithRounding.populate(features, populateOptions, {x: 0, y: 0, z: 14} as any);

        expect(bucketWithoutRounding.layoutVertexArray.length).toBeGreaterThan(0);
        expect(bucketWithRounding.layoutVertexArray.length).toBeGreaterThan(bucketWithoutRounding.layoutVertexArray.length);
    });

    describe('a building reaching past its tile on terrain', () => {
        const layout = {'fill-extrusion-edge-group': ['coalesce', ['get', 'edgeGroup'], 0]};
        const paint = {'fill-extrusion-height': ['get', 'height']};
        /** A footprint in tile units, as the tiler cut it out: it may reach into the buffer, past 0 and EXTENT. */
        const feature = (index: number, id: string | undefined, ring: number[][], properties: Record<string, unknown> = {}): IndexedFeature => ({
            feature: {type: 3, id, extent: EXTENT, properties: {height: 6, ...properties},
                loadGeometry: () => [ring.map(([x, y]) => new Point(x, y))]} as any,
            id, index, sourceLayerIndex: 0
        });
        const populate = (features: IndexedFeature[], x: number) => {
            const bucket = createFillExtrusionBucket({id: 'buildings', layout, paint});
            bucket.populate(features, createPopulateOptions([]), {z: 18, x, y: 0} as any);
            return bucket;
        };
        // A wall running east over the edge between two tiles: each holds its own piece, and the buffer past it.
        const westOfEdge = [[7000, 100], [8400, 100], [8400, 300], [7000, 300], [7000, 100]];
        const eastOfEdge = [[-200, 100], [3000, 100], [3000, 300], [-200, 300], [-200, 100]];

        test('is anchored by its id in each tile; one within its tile, or without an id, is not', () => {
            const west = populate([feature(0, 'way/1', westOfEdge), feature(1, 'way/2', [[100, 100], [500, 100], [500, 500], [100, 100]]),
                feature(2, undefined, westOfEdge)], 0);
            expect(west.terrainAnchors.map((a) => a.key)).toEqual(['way/1']);
            expect(west.terrainAnchors[0].box).toEqual([7000, 100, 8400, 300]);
            const [start, end] = west.terrainAnchors[0].ranges;
            expect(end - start).toBeGreaterThan(0);
            expect(populate([feature(0, 'way/1', eastOfEdge)], 1).terrainAnchors.map((a) => a.key)).toEqual(['way/1']);
        });

        test('a building in pieces is anchored by its edge group, over the box round all its pieces in the tile', () => {
            const bucket = populate([feature(0, 'way/3', [[7000, 100], [7600, 100], [7600, 300], [7000, 300], [7000, 100]], {edgeGroup: 9}),
                feature(1, 'way/4', [[7600, 100], [8400, 100], [8400, 300], [7600, 300], [7600, 100]], {edgeGroup: 9})], 0);
            expect(bucket.terrainAnchors.map((a) => [a.key, a.box])).toEqual([['edge-group 9', [7000, 100, 8400, 300]]]);
            expect(bucket.terrainAnchors[0].ranges).toHaveLength(2);   // the two pieces' vertices follow one another
        });

        test('every piece is raised by the ground under the middle of the box round all of them', () => {
            const west = populate([feature(0, 'way/1', westOfEdge)], 0);
            const east = populate([feature(0, 'way/1', eastOfEdge)], 1);
            const tiles = [west, east].map((bucket, x) => ({tileID: new OverscaledTileID(18, 0, 18, x, 0), buckets: {buildings: bucket},
                getBucket: () => bucket}));
            for (const {buckets: {buildings}} of tiles) (buildings as any).centroidVertexBuffer = {updateData: () => {}};
            const tileManager = {getIds: () => ['0', '1'], getTileByID: (id: string) => tiles[+id],
                getTile: (coord: OverscaledTileID) => tiles[coord.canonical.x]} as unknown as TileManager;
            const asked: number[] = [];
            const terrain = {getElevationForLngLat: (lngLat: {lng: number}) => { asked.push(lngLat.lng); return 160.3; }};
            const context = {terrain, projectedCamera: {tileZoom: 18}} as unknown as FrameRenderContext;
            updateTerrainAnchors(tileManager, west.layers[0], tiles.map((t) => t.tileID), context);

            // The middle of the wall, from x 7000 in the west tile to 3000 in the east, asked once for both.
            const middle = ((7000 + EXTENT + 3000) / 2 / EXTENT) / 2 ** 18 * 360 - 180;
            expect(asked).toHaveLength(1);
            expect(asked[0]).toBeCloseTo(middle, 9);
            for (const bucket of [west, east]) {
                const [start, end] = bucket.terrainAnchors[0].ranges;
                for (let i = start; i < end; i++) {
                    expect(bucket.centroidVertexArray.int16[i * 2]).toBe(TERRAIN_ANCHORED_CENTROID);
                    expect(bucket.centroidVertexArray.int16[i * 2 + 1]).toBe(321);   // 160.3 m to the half metre
                }
            }
        });
    });
});
