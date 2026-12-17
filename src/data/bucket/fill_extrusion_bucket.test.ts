import {beforeAll, describe, test, expect} from 'vitest';
import Point from '@mapbox/point-geometry';
import {FillExtrusionBucket, TERRAIN_ANCHORED_CENTROID} from './fill_extrusion_bucket.ts';
import {EXTENT} from '../extent.ts';
import {tree, metersPerTileUnit} from './roof.ts';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {updateTerrainAnchors, collectExtrusionAnchorPoints, type ExtrusionAnchorPoints} from '../../webgl/draw/draw_fill_extrusion.ts';
import {MercatorCoordinate} from '../../geo/mercator_coordinate.ts';
import {FeaturePositionMap} from '../feature_position_map.ts';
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
import type {Style} from '../../style/style.ts';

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

    describe('a tree', () => {
        // A tree's footprint as data/src/trees.ts writes it: a small square round the trunk, its crown's roof shape.
        const square = [[4000, 4000], [4040, 4000], [4040, 4040], [4000, 4040], [4000, 4000]];
        const feature = (roofShape: string): IndexedFeature => ({
            feature: {type: 3, id: 1, extent: EXTENT, properties: {roofShape, roofHeight: 6, height: 9, base: 3},
                loadGeometry: () => [square.map(([x, y]) => new Point(x, y))]} as any,
            id: 1, index: 0, sourceLayerIndex: 0
        });
        const populate = (roofShape: string, z: number) => {
            const bucket = createFillExtrusionBucket({id: 'trees',
                layout: {'fill-extrusion-roof-shape': ['get', 'roofShape'], 'fill-extrusion-roof-height': ['get', 'roofHeight'],
                    'fill-extrusion-roof-direction': 40},
                paint: {'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': ['get', 'base']}});
            bucket.populate([feature(roofShape)], createPopulateOptions([]), {z, x: 0, y: 0} as any);
            return bucket;
        };

        test.each(['tree', 'tree-conifer', 'tree-pine'])('a %s is its crown and nothing else: no walls, no flat top', (shape) => {
            const ring = square.slice(0, 4).map(([x, y]) => ({x, y}));
            for (const z of [16, 18]) {
                const crown = tree(ring, shape as any, 6, 40, metersPerTileUnit({z, x: 0, y: 0} as any), z < 17);
                const bucket = populate(shape, z);
                expect(crown.vertices.length).toBeGreaterThan(10);
                expect(bucket.layoutVertexArray.length).toBe(crown.vertices.length);
                expect(bucket.indexArray.length).toBe(crown.triangles.length);
                expect(bucket.centroidVertexArray.length).toBe(crown.vertices.length);
            }
        });

        test('a flat crown is still the box it was', () => {
            const bucket = populate('flat', 18);
            // Four walls of four vertices and a top of four.
            expect(bucket.layoutVertexArray.length).toBe(20);
        });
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

        describe('symbol-extrusion-anchor', () => {
            /** The ground rises 10 m eastwards across each z18 tile. */
            const ground = (lngLat: {lng: number; lat: number}) => 100 + MercatorCoordinate.fromLngLat(lngLat).x * 2 ** 18 * 10;
            const world = (tileX: number, x: number, y: number): [number, number] => [(tileX * EXTENT + x) / EXTENT / 2 ** 18, y / EXTENT / 2 ** 18];
            /** Draws the buckets, one per tile from x 0 eastwards, with the symbols standing at `points`. */
            const draw = (buckets: FillExtrusionBucket[], points: ExtrusionAnchorPoints | null) => {
                const tiles = buckets.map((bucket, x) => ({tileID: new OverscaledTileID(18, 0, 18, x, 0), buckets: {buildings: bucket}, getBucket: () => bucket}));
                const tileManager = {getIds: () => tiles.map((_, i) => String(i)), getTileByID: (id: string) => tiles[+id],
                    getTile: (coord: OverscaledTileID) => tiles[coord.canonical.x]} as unknown as TileManager;
                const context = {terrain: {getElevationForLngLat: ground}, projectedCamera: {tileZoom: 18}, extrusionAnchorPoints: points} as unknown as FrameRenderContext;
                updateTerrainAnchors(tileManager, buckets[0].layers[0], tiles.map((t) => t.tileID), context);
            };
            const populated = (features: IndexedFeature[], x: number) => {
                const bucket = populate(features, x);
                (bucket as any).centroidVertexBuffer = {updateData: () => {}};
                // As the main thread has it: indexed by id.
                const {programConfigurations} = bucket;
                programConfigurations._featureMap = FeaturePositionMap.deserialize(FeaturePositionMap.serialize(programConfigurations._featureMap, []));
                return bucket;
            };
            const centroids = (bucket: FillExtrusionBucket, id: string) => bucket.programConfigurations._featureMap.getPositions(id)
                .flatMap(({start, end}) => Array.from(bucket.centroidVertexArray.int16.slice(start * 2, end * 2)));
            const square = [[100, 100], [500, 100], [500, 500], [100, 500], [100, 100]];

            test('the symbols stand where their anchors are, over the tiles loaded; the same map while the tiles are the same', () => {
                const pins = {id: 'pins', type: 'symbol', source: 'sites', _unevaluatedLayout: {hasValue: (name: string) => name === 'symbol-extrusion-anchor'}};
                const bucket = {layerIds: ['pins'], extrusionAnchors: [{key: 'way/2', x: 400, y: 450}]};
                const tile = {uid: 7, tileID: new OverscaledTileID(18, 0, 18, 1, 0), getBucket: () => bucket};
                const style = {_order: ['pins'], _layers: {pins}, tileManagers: {sites: {getIds: () => ['a'], getTileByID: () => tile}}} as unknown as Style;
                const collected = collectExtrusionAnchorPoints(style, undefined);
                expect([...collected.points]).toEqual([['way/2', world(1, 400, 450)]]);
                expect(collectExtrusionAnchorPoints(style, collected)).toBe(collected);
            });

            test('a feature within its tile is raised by the ground under the symbol that stands on it, and as before when none does', () => {
                const bucket = populated([feature(0, 'way/2', square)], 0);
                const before = centroids(bucket, 'way/2');
                expect(before[0]).toBe(300);   // its own centroid

                draw([bucket], new Map([['way/2', world(0, 400, 450)]]));
                const standing = centroids(bucket, 'way/2');
                const half = Math.round(ground(new MercatorCoordinate(...world(0, 400, 450)).toLngLat()) * 2);
                for (let i = 0; i < standing.length; i += 2) expect([standing[i], standing[i + 1]]).toEqual([TERRAIN_ANCHORED_CENTROID, half]);

                draw([bucket], new Map());
                expect(centroids(bucket, 'way/2')).toEqual(before);
            });

            test('a feature reaching past its tile is raised in every tile by the ground under the symbol, not the middle of its box', () => {
                const west = populated([feature(0, 'way/1', westOfEdge)], 0);
                const east = populated([feature(0, 'way/1', eastOfEdge)], 1);
                const point = world(1, 2500, 200);
                draw([west, east], new Map([['way/1', point]]));
                const half = Math.round(ground(new MercatorCoordinate(...point).toLngLat()) * 2);
                for (const bucket of [west, east]) expect(bucket.terrainAnchors[0].written).toBe(half);

                draw([west, east], null);
                const middle = Math.round(ground(new MercatorCoordinate(...world(0, (7000 + EXTENT + 3000) / 2, 200)).toLngLat()) * 2);
                for (const bucket of [west, east]) expect(bucket.terrainAnchors[0].written).toBe(middle);
            });
        });
    });
});
