import {describe, expect, test} from 'vitest';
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

import type {BucketParameters, IndexedFeature} from '../data/bucket.ts';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {StyleImage} from '../style/style_image.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

// `symbol-min-distance` (the Basilical fork, as MapLibre Native's fork has it), through the real layout and placement:
// a symbol is left out where one of its layer with the same image and text is already placed within that many pixels.
// Icons and texts may overlap, so only the distance leaves any out. The camera looks straight down on 0, 0 at zoom 16,
// where a tile is 512 px wide: a tile unit is 1/16 px, and the tile on the right of the centre starts at the centre.

const right = new OverscaledTileID(16, 0, 16, 32768, 32768);
const left = new OverscaledTileID(16, 0, 16, 32767, 32768);

/** A mark, in pixels from its tile's top left corner. */
type Mark = {x: number; y: number; icon: string; name?: string};

function feature(mark: Mark, index: number): IndexedFeature {
    const geometry = [[new Point(mark.x * 16, mark.y * 16)]];
    return {
        feature: {
            extent: 8192,
            type: 1,
            id: index + 1,
            properties: {icon: mark.icon, name: mark.name ?? ''},
            loadGeometry: () => geometry
        },
        id: index + 1,
        index,
        sourceLayerIndex: 0
    } as unknown as IndexedFeature;
}

const image = (width: number, height: number) => ({data: new RGBAImage({width, height}), pixelRatio: 1, version: 0} as StyleImage);
const images: Record<string, StyleImage> = {a: image(8, 8), b: image(8, 8)};

function imagePositions(): Record<string, ImagePosition> {
    const positions: Record<string, ImagePosition> = {};
    let x = 0;
    for (const [name, img] of Object.entries(images)) {
        positions[name] = new ImagePosition({x, y: 0, w: img.data.width + 2, h: img.data.height + 2}, img);
        x += img.data.width + 2;
    }
    return positions;
}

/** The marks layer, `symbol-min-distance` set to `minDistance`, evaluated at `zoom`. */
function marksLayer(minDistance: unknown, zoom = 16): SymbolStyleLayer {
    const layer = new SymbolStyleLayer({
        id: 'marks',
        type: 'symbol',
        source: 'routes',
        layout: {
            'icon-image': ['get', 'icon'],
            'icon-allow-overlap': true,
            'text-field': ['get', 'name'],
            'text-font': ['Test'],
            'text-allow-overlap': true,
            'text-optional': true,
            'symbol-min-distance': minDistance
        }
    } as unknown as LayerSpecification, {});
    layer.recalculate({zoom, zoomHistory: {}} as EvaluationParameters, undefined);
    return layer;
}

/** A tile with the marks, laid out in a bucket of `layer`. */
function marksTile(tileID: OverscaledTileID, marks: Mark[], layer: SymbolStyleLayer): Tile {
    const collisionBoxArray = new CollisionBoxArray();
    const bucket = new SymbolBucket({overscaling: 1, zoom: 16, collisionBoxArray, layers: [layer]} as BucketParameters<SymbolStyleLayer>);
    bucket.populate(marks.map(feature), createPopulateOptions([]), tileID.canonical);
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
    tile.buckets = {marks: bucket};
    tile.collisionBoxArray = collisionBoxArray;
    return tile;
}

/** Lays out the marks of each tile and places the layer's symbols in one pass, as `PauseablePlacement` does. */
function place(layer: SymbolStyleLayer, tiles: Tile[], prevPlacement?: Placement, zoom = 16): Placement {
    const {projectedCamera} = createTestCamera({width: 512, height: 512, center: [0, 0], zoom});
    const placement = new Placement(projectedCamera, undefined, 300, true, prevPlacement);
    const seenCrossTileIDs = {};
    for (const tile of tiles) {
        const parts = [];
        placement.getBucketParts(parts, layer, tile, false);
        for (const part of parts) placement.placeLayerBucketPart(part, seenCrossTileIDs, false);
    }
    return placement;
}

/** For each tile, for each of its marks, whether its icon is placed. */
function shown(placement: Placement, tiles: Tile[]): boolean[][] {
    return tiles.map(tile => {
        const bucket = tile.buckets.marks as SymbolBucket;
        const result = [];
        for (let i = 0; i < bucket.symbolInstances.length; i++) {
            result.push(placement.placements[bucket.symbolInstances.get(i).crossTileID].icon);
        }
        return result;
    });
}

/** Tiles with `marks` (and `leftMarks` in the tile on the left), indexed across tiles as the map does. */
function tilesWith(layer: SymbolStyleLayer, marks: Mark[], leftMarks: Mark[] = []): Tile[] {
    const tiles = [marksTile(right, marks, layer)];
    if (leftMarks.length) tiles.push(marksTile(left, leftMarks, layer));
    new CrossTileSymbolIndex().addLayer(layer, tiles, 0);
    return tiles;
}

describe('symbol-min-distance', () => {
    const route: Mark[] = [
        {x: 100, y: 100, icon: 'a'},
        {x: 140, y: 100, icon: 'a'}, // 40 px from the first
        {x: 400, y: 100, icon: 'a'}, // 300 px from the first
    ];

    test('is off by default: every mark is placed', () => {
        const layer = marksLayer(undefined);
        expect(layer.layout.get('symbol-min-distance')).toBe(0);
        const tiles = tilesWith(layer, route);
        expect(shown(place(layer, tiles), tiles)).toEqual([[true, true, true]]);
    });

    test('leaves out the same mark within the distance of one already placed', () => {
        const layer = marksLayer(100);
        const tiles = tilesWith(layer, route);
        expect(shown(place(layer, tiles), tiles)).toEqual([[true, false, true]]);
    });

    test('keeps another route\'s mark: another image is another symbol', () => {
        const layer = marksLayer(100);
        const tiles = tilesWith(layer, [{x: 100, y: 100, icon: 'a'}, {x: 100, y: 120, icon: 'b'}, {x: 120, y: 100, icon: 'a'}]);
        expect(shown(place(layer, tiles), tiles)).toEqual([[true, true, false]]);
    });

    test('keeps a mark with another text: the image and the text together are what is the same', () => {
        const layer = marksLayer(100);
        const tiles = tilesWith(layer, [
            {x: 100, y: 100, icon: 'a', name: 'abc'},
            {x: 120, y: 100, icon: 'a', name: 'abd'},
            {x: 140, y: 100, icon: 'a', name: 'abc'}
        ]);
        const bucket = tiles[0].buckets.marks as SymbolBucket;
        expect(bucket.symbolInstances.get(0).identity).not.toBe(bucket.symbolInstances.get(1).identity);
        expect(bucket.symbolInstances.get(0).identity).toBe(bucket.symbolInstances.get(2).identity);
        expect(shown(place(layer, tiles), tiles)).toEqual([[true, true, false]]);
    });

    test('holds across tiles', () => {
        const layer = marksLayer(100);
        // 20 px on either side of the border between the two tiles.
        const tiles = tilesWith(layer, [{x: 20, y: 100, icon: 'a'}], [{x: 492, y: 100, icon: 'a'}]);
        expect(shown(place(layer, tiles), tiles)).toEqual([[true], [false]]);
    });

    test('follows the zoom the layer is evaluated at, not the zoom of the tile', () => {
        const byZoom = ['interpolate', ['linear'], ['zoom'], 14, 0, 16, 100];
        // 25 px at zoom 14.5: the marks 40 px apart both stay. The tiles are laid out for zoom 16 either way.
        const low = marksLayer(byZoom, 14.5);
        const lowTiles = tilesWith(low, route);
        expect(low.layout.get('symbol-min-distance')).toBeCloseTo(25, 6);
        expect(shown(place(low, lowTiles), lowTiles)).toEqual([[true, true, true]]);
        // 50 px at zoom 15: the second is left out.
        const high = marksLayer(byZoom, 15);
        const highTiles = tilesWith(high, route);
        expect(shown(place(high, highTiles), highTiles)).toEqual([[true, false, true]]);
    });

    test('a mark left out fades out as one hidden by a collision does', () => {
        const before = marksLayer(0);
        const tiles = tilesWith(before, route);
        const appearing = place(before, tiles);
        appearing.commit(0);
        // A fade duration (300 ms) on, the mark is fully shown.
        const shownFully = place(before, tiles, appearing);
        shownFully.commit(300);
        const id = (tiles[0].buckets.marks as SymbolBucket).symbolInstances.get(1).crossTileID;
        expect(shownFully.opacities[id].icon.opacity).toBe(1);

        // The same tiles, the distance turned on: the mark is left out, and from then on it fades, half gone half
        // the fade duration later, as a collision fades a symbol out.
        const after = marksLayer(100);
        for (const tile of tiles) (tile.buckets.marks as SymbolBucket).layers = [after];
        const leftOut = place(after, tiles, shownFully);
        leftOut.commit(300);
        expect(leftOut.placements[id].icon).toBe(false);
        expect(leftOut.opacities[id].icon.placed).toBe(false);
        expect(leftOut.opacities[id].icon.opacity).toBe(1);
        const fading = place(after, tiles, leftOut);
        fading.commit(450);
        expect(fading.opacities[id].icon.opacity).toBeCloseTo(0.5, 6);
        expect(fading.opacities[id].icon.isHidden()).toBe(false);
    });
});
