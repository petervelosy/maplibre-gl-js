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
import {localZoomAt, Placement} from './placement.ts';
import {performSymbolLayout} from './symbol_layout.ts';

import type {BucketParameters, IndexedFeature} from '../data/bucket.ts';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {StyleImage} from '../style/style_image.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

// `symbol-local-minzoom` and `text-local-minzoom` (the Basilical fork), through the real layout and placement. The
// camera looks at 0, 0 at zoom 16, where a tile is 512 px wide, tilted to 60°: what stands up the screen is north of
// the centre and farther off. Icons and texts may overlap, so only the local zoom leaves any out.
//
// Seen from the side, the camera stands c sin(pitch) south of the centre and c cos(pitch) above it (c is
// `cameraToCenterDistance`), looking along (sin pitch, -cos pitch). A point on the ground s pixels north of the centre
// is at depth w = (s + c sin p) sin p + c cos² p = c + s sin p along the view, and so at local zoom
// 16 - log2(1 + s sin p / c): at s = c / sin p, twice the centre's distance, zoom 15. Raised by H pixels, it is
// H cos p nearer.

const zoom = 16;
const pitch = 60;
const sinPitch = Math.sin(pitch * Math.PI / 180);
const cosPitch = Math.cos(pitch * Math.PI / 180);
/** Metres per pixel at the equator at zoom 16, for `symbol-z-offset`. */
const metresPerPixel = 2 * Math.PI * 6378137 / (512 * 2 ** zoom);

/**
 * A site `n` pixels north of the centre (south where negative) and `x` east of it, with its local minimum zooms and
 * its height in metres.
 */
type Site = {x: number; n: number; min?: number; textMin?: number; top?: number};

/** The row of tiles a site is in: south of the centre 32768, then 32767 and 32766 going north, 512 px each. */
const rowOf = (site: Site) => 32768 - Math.max(0, Math.ceil(site.n / 512));

function feature(site: Site, index: number): IndexedFeature {
    const y = (32768 - rowOf(site)) * 512 - site.n;
    const geometry = [[new Point(site.x * 16, y * 16)]];
    const properties: Record<string, unknown> = {name: 'ab', top: site.top ?? 0};
    if (site.min !== undefined) properties.min = site.min;
    if (site.textMin !== undefined) properties.textMin = site.textMin;
    return {
        feature: {extent: 8192, type: 1, id: index + 1, properties, loadGeometry: () => geometry},
        id: index + 1,
        index,
        sourceLayerIndex: 0
    } as unknown as IndexedFeature;
}

const images: Record<string, StyleImage> = {pin: {data: new RGBAImage({width: 8, height: 8}), pixelRatio: 1, version: 0} as StyleImage};
const imagePositions = () => ({pin: new ImagePosition({x: 0, y: 0, w: 10, h: 10}, images.pin)});

function sitesLayer(layout: Record<string, unknown>): SymbolStyleLayer {
    const layer = new SymbolStyleLayer({
        id: 'sites',
        type: 'symbol',
        source: 'heritage',
        layout: {
            'icon-image': 'pin',
            'icon-allow-overlap': true,
            'text-field': ['get', 'name'],
            'text-font': ['Test'],
            'text-allow-overlap': true,
            'symbol-z-offset': ['get', 'top'],
            ...layout
        }
    } as unknown as LayerSpecification, {});
    layer.recalculate({zoom, zoomHistory: {}} as EvaluationParameters, undefined);
    return layer;
}

function sitesTile(tileID: OverscaledTileID, sites: Site[], layer: SymbolStyleLayer): Tile {
    const collisionBoxArray = new CollisionBoxArray();
    const bucket = new SymbolBucket({overscaling: 1, zoom, collisionBoxArray, layers: [layer]} as BucketParameters<SymbolStyleLayer>);
    bucket.populate(sites.map(feature), createPopulateOptions([]), tileID.canonical);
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
    tile.buckets = {sites: bucket};
    tile.collisionBoxArray = collisionBoxArray;
    return tile;
}

function camera(tilt = pitch): ProjectedCamera {
    return createTestCamera({width: 512, height: 512, center: [0, 0], zoom, pitch: tilt, maxPitch: 85}).projectedCamera;
}

function place(layer: SymbolStyleLayer, tiles: Tile[], tilt = pitch, prevPlacement?: Placement): Placement {
    const placement = new Placement(camera(tilt), undefined, 300, true, prevPlacement);
    const seenCrossTileIDs = {};
    for (const tile of tiles) {
        const parts = [];
        placement.getBucketParts(parts, layer, tile, false);
        for (const part of parts) placement.placeLayerBucketPart(part, seenCrossTileIDs, false);
    }
    return placement;
}

/** For each tile, for each site, what of it is placed: 'both', 'icon', 'text' or 'none'. */
function shown(placement: Placement, tiles: Tile[]): string[][] {
    return tiles.map(tile => {
        const bucket = tile.buckets.sites as SymbolBucket;
        const result = [];
        for (let i = 0; i < bucket.symbolInstances.length; i++) {
            const p = placement.placements[bucket.symbolInstances.get(i).crossTileID];
            result.push(p.icon && p.text ? 'both' : p.icon ? 'icon' : p.text ? 'text' : 'none');
        }
        return result;
    });
}

/** The tiles with the sites, a tile for each list of them, indexed across tiles as the map does. */
function tilesWith(layer: SymbolStyleLayer, ...lists: Site[][]): Tile[] {
    const tiles = lists.map(sites => {
        if (new Set(sites.map(rowOf)).size !== 1) throw new Error('one tile\'s sites are in one row of tiles');
        return sitesTile(new OverscaledTileID(16, 0, 16, 32768, rowOf(sites[0])), sites, layer);
    });
    new CrossTileSymbolIndex().addLayer(layer, tiles, 0);
    return tiles;
}
const c = camera().cameraToCenterDistance;
/** At twice the centre's distance: local zoom 15. */
const twice = c / sinPitch;

describe('localZoomAt', () => {
    test('is the map\'s zoom at the centre\'s distance, one lower at twice it, one higher at half', () => {
        expect(localZoomAt(16, 768, 768)).toBe(16);
        expect(localZoomAt(16, 768, 1536)).toBe(15);
        expect(localZoomAt(16, 768, 384)).toBe(17);
        expect(localZoomAt(16, 768, 0)).toBe(-Infinity);
        expect(localZoomAt(16, 768, -10)).toBe(-Infinity);
    });

    test('goes with the distance along the view as the tiles\' level of detail does', () => {
        // createCalculateTileZoomFunction: the centre's zoom + scaleZoom(distanceToCenter3D / distanceToTile3D), and
        // scaleZoom is log2.
        for (const ratio of [0.5, 1, 1.7, 2, 3.3]) expect(localZoomAt(16, 768, 768 * ratio)).toBeCloseTo(16 - Math.log2(ratio), 10);
    });

    test('is worked out where the symbol is drawn, by the projection placement uses', () => {
        const layer = sitesLayer({'symbol-local-minzoom': 0});
        const tiles = tilesWith(layer, [{x: 100, n: -200}], [{x: 100, n: twice}],
            [{x: 100, n: 300}, {x: 100, n: 300, top: 300 * metresPerPixel}]);
        const placement = place(layer, tiles);
        const localZoom = (tile: Tile, i: number) => {
            const parts = [];
            placement.getBucketParts(parts, layer, tile, false);
            const context = {...parts[0].parameters, getElevation: undefined, heightAnchorGround: true,
                simpleProjectionMatrix: undefined};
            const instance = (tile.buckets.sites as SymbolBucket).symbolInstances.get(i);
            return placement._localZoom(context, instance, instance.heightOffset);
        };
        // 200 px south: nearer than the centre.
        expect(localZoom(tiles[0], 0)).toBeCloseTo(16 - Math.log2(1 - 200 * sinPitch / c), 3);
        expect(localZoom(tiles[1], 0)).toBeCloseTo(15, 3);
        expect(localZoom(tiles[2], 0)).toBeCloseTo(16 - Math.log2(1 + 300 * sinPitch / c), 3);
        // Raised by 300 px, 300 cos p nearer.
        expect(localZoom(tiles[2], 1)).toBeCloseTo(16 - Math.log2(1 + (300 * sinPitch - 300 * cosPitch) / c), 3);
    });
});

describe('symbol-local-minzoom', () => {
    // At 15.0 and 15.6 local zoom, up the screen.
    const farSites: Site[] = [{x: 100, n: twice, min: 15.5}, {x: 300, n: twice, min: 14.5}];
    const nearSites: Site[] = [{x: 100, n: -200, min: 15.5}, {x: 300, n: -200, min: 16}];

    test('is off unset: every site is placed', () => {
        const layer = sitesLayer({});
        const tiles = tilesWith(layer, nearSites, farSites);
        expect(shown(place(layer, tiles), tiles)).toEqual([['both', 'both'], ['both', 'both']]);
    });

    test('leaves out a site far up a tilted view, and keeps a near one', () => {
        const layer = sitesLayer({'symbol-local-minzoom': ['get', 'min']});
        const tiles = tilesWith(layer, nearSites, farSites);
        // Near: local zoom above 16, so even the one from 16 stays. Far: 15, so the one from 15.5 goes.
        expect(shown(place(layer, tiles), tiles)).toEqual([['both', 'both'], ['none', 'both']]);
    });

    test('changes nothing on a flat map, where every site is at the map\'s zoom', () => {
        const layer = sitesLayer({'symbol-local-minzoom': ['get', 'min']});
        const tiles = tilesWith(layer, nearSites, [{x: 100, n: 300, min: 15.5}, {x: 300, n: 300, min: 16}]);
        expect(shown(place(layer, tiles, 0), tiles)).toEqual([['both', 'both'], ['both', 'both']]);
    });

    test('a site raised by symbol-z-offset is as near as where it is drawn', () => {
        // 300 px north on the ground: 15.73. Raised 600 px, it is 300 px nearer, and 15.86.
        const layer = sitesLayer({'symbol-local-minzoom': 15.8});
        const tiles = tilesWith(layer, [{x: 100, n: 300}, {x: 300, n: 300, top: 600 * metresPerPixel}]);
        expect(shown(place(layer, tiles), tiles)).toEqual([['none', 'both']]);
    });

    test('a site left out takes no room: one that would have collided with it is placed', () => {
        const layer = sitesLayer({'symbol-local-minzoom': ['get', 'min'], 'icon-allow-overlap': false, 'text-allow-overlap': false});
        const tiles = tilesWith(layer, [{x: 100, n: twice, min: 15.5}, {x: 102, n: twice, min: 14}]);
        expect(shown(place(layer, tiles), tiles)).toEqual([['none', 'both']]);
        // Both from 14, the second collides with the first.
        const control = sitesLayer({'symbol-local-minzoom': 14, 'icon-allow-overlap': false, 'text-allow-overlap': false});
        const controlTiles = tilesWith(control, [{x: 100, n: twice}, {x: 102, n: twice}]);
        expect(shown(place(control, controlTiles), controlTiles)).toEqual([['both', 'none']]);
    });

    test('a site left out as the map tilts fades out as one hidden by a collision does', () => {
        // 200 px north: 16 flat, 15.71 tilted.
        const layer = sitesLayer({'symbol-local-minzoom': 15.8});
        const tiles = tilesWith(layer, [{x: 100, n: 200}]);
        const first = place(layer, tiles, 0);
        first.commit(0);
        const settled = place(layer, tiles, 0, first);
        settled.commit(300);
        const id = (tiles[0].buckets.sites as SymbolBucket).symbolInstances.get(0).crossTileID;
        expect(settled.opacities[id].icon.opacity).toBe(1);

        const leftOut = place(layer, tiles, pitch, settled);
        leftOut.commit(300);
        expect(leftOut.placements[id].icon).toBe(false);
        expect(leftOut.opacities[id].icon.opacity).toBe(1);
        const fading = place(layer, tiles, pitch, leftOut);
        fading.commit(450);
        expect(fading.opacities[id].icon.opacity).toBeCloseTo(0.5, 6);
        expect(fading.opacities[id].text.opacity).toBeCloseTo(0.5, 6);
    });
});

describe('symbol-local-maxzoom', () => {
    test('leaves out the near sites and keeps the far ones, so that two layers share the sites between them', () => {
        const full = sitesLayer({'symbol-local-minzoom': 15.5});
        const less = sitesLayer({'symbol-local-maxzoom': 15.5});
        const sites = [{x: 100, n: -200}, {x: 300, n: -200}];
        const farSites = [{x: 100, n: twice}, {x: 300, n: twice}];
        const fullTiles = tilesWith(full, sites, farSites);
        const lessTiles = tilesWith(less, sites, farSites);
        expect(shown(place(full, fullTiles), fullTiles)).toEqual([['both', 'both'], ['none', 'none']]);
        expect(shown(place(less, lessTiles), lessTiles)).toEqual([['none', 'none'], ['both', 'both']]);
    });

    test('is off unset, and leaves out nothing on a flat map below the map\'s zoom', () => {
        const layer = sitesLayer({'symbol-local-maxzoom': ['get', 'min']});
        const tiles = tilesWith(layer, [{x: 100, n: -200}, {x: 300, n: -200, min: 17}], [{x: 100, n: twice, min: 15.5}]);
        expect(shown(place(layer, tiles, 0), tiles)).toEqual([['both', 'both'], ['none']]);
        // Tilted, the near one with 17 is nearer than the centre but not at 17; the far one, at 15, is kept.
        expect(shown(place(layer, tiles), tiles)).toEqual([['both', 'both'], ['both']]);
    });
});

describe('text-local-minzoom', () => {
    test('drops the name of a site far up the view and keeps its icon, and the near one\'s name', () => {
        const layer = sitesLayer({'symbol-local-minzoom': ['get', 'min'], 'text-local-minzoom': ['get', 'textMin']});
        const tiles = tilesWith(layer, [{x: 100, n: -200, min: 15, textMin: 16}],
            [{x: 100, n: twice, min: 14.5, textMin: 15.5}, {x: 300, n: twice, min: 15.5, textMin: 16}]);
        expect(shown(place(layer, tiles), tiles)).toEqual([['both'], ['icon', 'none']]);
    });

    test('drops the name whatever text-optional and the overlap settings say', () => {
        const layer = sitesLayer({'text-local-minzoom': 15.5, 'text-optional': false});
        const tiles = tilesWith(layer, [{x: 100, n: -200}], [{x: 100, n: twice}]);
        expect(shown(place(layer, tiles), tiles)).toEqual([['both'], ['icon']]);
    });

    test('a dropped name takes no room', () => {
        const layer = sitesLayer({'text-local-minzoom': ['get', 'textMin'], 'icon-allow-overlap': false, 'text-allow-overlap': false,
            'text-optional': true});
        // 20 px to the east, the second's icon stands in the first's name ('ab' in the test glyphs, centred on the
        // anchor), clear of its icon: with the name, the second is left out (text-optional, its own name collides too).
        const sites = (textMin?: number) => [{x: 100, n: twice, textMin}, {x: 120, n: twice, textMin}];
        const tiles = tilesWith(layer, sites(15.5));
        expect(shown(place(layer, tiles), tiles)).toEqual([['icon', 'icon']]);
        const control = tilesWith(layer, sites());
        expect(shown(place(layer, control), control)).toEqual([['both', 'none']]);
    });
});
