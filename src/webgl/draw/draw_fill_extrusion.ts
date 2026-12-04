import {DepthMode} from '../depth_mode.ts';
import {StencilMode} from '../stencil_mode.ts';
import {ColorMode} from '../color_mode.ts';
import {CullFaceMode} from '../cull_face_mode.ts';
import {
    fillExtrusionUniformValues,
    fillExtrusionPatternUniformValues,
} from '../program/fill_extrusion_program.ts';
import {updatePatternPositionsInProgram} from '../../render/update_pattern_positions_in_program.ts';
import {translatePosition} from '../../util/util.ts';
import {type FillExtrusionBucket, TERRAIN_ANCHORED_CENTROID} from '../../data/bucket/fill_extrusion_bucket.ts';
import {EXTENT} from '../../data/extent.ts';
import {MercatorCoordinate} from '../../geo/mercator_coordinate.ts';
import {isSymbolStyleLayer} from '../../style/style_layer/symbol_style_layer.ts';

import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';
import type {Style} from '../../style/style.ts';
import type {Tile} from '../../tile/tile.ts';
import type {SymbolBucket} from '../../data/bucket/symbol_bucket.ts';

/**
 * Draws a fill-extrusion layer.
 * Extrusions at a constant opacity of 1 without a pattern are drawn in one pass. Otherwise they are drawn in two passes, so that only the closest surface is drawn.
 * The first pass writes only the depth buffer. The second colors the fragments with the same depth as the closest one,
 * and uses the stencil buffer to skip coincident polygons.
 */
export function drawFillExtrusion(tileManager: TileManager, layer: FillExtrusionStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    const opacity = layer.paint.get('fill-extrusion-opacity');
    if (opacity.constantOr(1) === 0) {
        return;
    }

    if (frameRenderContext.currentPass === 'translucent') {
        updateTerrainAnchors(tileManager, layer, coords, frameRenderContext);
        const depthMode = new DepthMode(frameRenderContext.context.gl.LEQUAL, DepthMode.ReadWrite, frameRenderContext.depthRangeFor3D);

        if (opacity.constantOr(0) === 1 && !layer.paint.get('fill-extrusion-pattern').constantOr(1 as any)) {
            const colorMode = frameRenderContext.colorModeForRenderPass();
            drawExtrusionTiles(tileManager, layer, coords, depthMode, StencilMode.disabled, colorMode, frameRenderContext);

        } else {
            drawExtrusionTiles(tileManager, layer, coords, depthMode,
                StencilMode.disabled,
                ColorMode.disabled, frameRenderContext);

            drawExtrusionTiles(tileManager, layer, coords, depthMode,
                frameRenderContext.stencilModeFor3D(),
                frameRenderContext.colorModeForRenderPass(), frameRenderContext);
        }
    }
}

/**
 * Where the symbols of `symbol-extrusion-anchor` stand, by the id of the extrusion each stands on, in world units; and
 * which symbol tiles that was read from, so that a frame with the same tiles keeps the same map.
 */
export type ExtrusionAnchorPoints = Map<string, [number, number]>;
type CollectedAnchorPoints = {tiles: string; points: ExtrusionAnchorPoints};

/**
 * The points the symbols of `symbol-extrusion-anchor` stand at, over the tiles loaded (`ExtrusionAnchorPoints`): the
 * previous frame's map, the same object, while the symbol tiles are the same, so that the extrusions look for their
 * symbols again only when those change.
 */
export function collectExtrusionAnchorPoints(style: Style, previous: CollectedAnchorPoints | undefined): CollectedAnchorPoints {
    const found: Array<{tile: Tile; bucket: SymbolBucket}> = [];
    for (const id of style._order) {
        const layer = style._layers[id];
        if (!isSymbolStyleLayer(layer) || !layer._unevaluatedLayout.hasValue('symbol-extrusion-anchor')) continue;
        const tileManager = style.tileManagers[layer.source];
        if (!tileManager) continue;
        for (const tileID of tileManager.getIds()) {
            const tile = tileManager.getTileByID(tileID);
            const bucket = tile?.getBucket(layer) as SymbolBucket;
            if (bucket?.extrusionAnchors?.length) found.push({tile, bucket});
        }
    }
    const tiles = found.map(({tile, bucket}) => `${tile.uid}/${bucket.layerIds[0]}`).join(' ');
    if (previous?.tiles === tiles) return previous;
    const points: ExtrusionAnchorPoints = new Map();
    for (const {tile, bucket} of found) {
        const {z, x, y} = tile.tileID.canonical;
        const scale = 1 / (EXTENT * 2 ** z), ox = x + tile.tileID.wrap * 2 ** z;
        for (const a of bucket.extrusionAnchors) {
            if (!points.has(a.key)) points.set(a.key, [(ox * EXTENT + a.x) * scale, (y * EXTENT + a.y) * scale]);
        }
    }
    return {tiles, points};
}

/** Per frame and source: the box round each feature that reaches past its tile, over the tiles loaded, in world units. */
type AnchorBox = {box: number[]; elevation?: number};
const anchorBoxes = new WeakMap<FrameRenderContext, Map<TileManager, Map<string, AnchorBox>>>();

/**
 * A feature within its tile that a symbol stands on (`symbol-extrusion-anchor`), raised by the ground under the symbol:
 * its vertices, as start and end pairs in `centroidVertexArray`, and their centroids as they were, put back when no
 * symbol stands on it any longer.
 */
type StandingAnchor = {key: string; ranges: number[]; centroids: Int16Array[]; written?: number};
type BucketOnTerrain = FillExtrusionBucket & {standing?: {points: ExtrusionAnchorPoints; anchors: StandingAnchor[]}};

/** In half metres, which reaches past the highest summit as the centroid attribute's 16 bits allow. */
const halfMetres = (elevation: number): number => Math.max(-32767, Math.min(32767, Math.round(elevation * 2)));

/**
 * Raises every piece of a feature that reaches past its tile by the same elevation (`TerrainAnchor`): the ground, as
 * drawn, under the middle of the box round all its pieces in the source's tiles loaded, at every zoom -- the box of a
 * piece and of the same building in its parent tile overlap, and the box round both is the same.
 *
 * A feature a symbol stands on (`symbol-extrusion-anchor`, by its id) is raised by the ground under that symbol
 * instead, within its tile or reaching past it: the symbol is raised by the ground there too, and a pin lifted to its
 * building's height stands on its roof. Raised by the ground under another point, the pins of Pest, on ground that
 * rises and falls by a few metres from one end of a palace to the other, stood up to four metres above their roofs or
 * sank as far into them.
 *
 * Written into the vertices only where it changed: as the terrain's tiles load, and as tiles come and go.
 */
export function updateTerrainAnchors(tileManager: TileManager, layer: FillExtrusionStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    const terrain = frameRenderContext.terrain;
    if (!terrain) return;
    const points = frameRenderContext.extrusionAnchorPoints;
    let bySource = anchorBoxes.get(frameRenderContext);
    if (!bySource) anchorBoxes.set(frameRenderContext, bySource = new Map());
    let boxes = bySource.get(tileManager);
    if (!boxes) {
        bySource.set(tileManager, boxes = new Map());
        for (const id of tileManager.getIds()) {
            const tile = tileManager.getTileByID(id);
            if (!tile?.buckets) continue;
            const {z, x, y} = tile.tileID.canonical;
            const scale = 1 / (EXTENT * 2 ** z), ox = x + tile.tileID.wrap * 2 ** z;
            for (const bucket of Object.values(tile.buckets) as FillExtrusionBucket[]) {
                for (const anchor of bucket.terrainAnchors ?? []) {
                    const b = anchor.box;
                    const world = [(ox * EXTENT + b[0]) * scale, (y * EXTENT + b[1]) * scale, (ox * EXTENT + b[2]) * scale, (y * EXTENT + b[3]) * scale];
                    const box = boxes.get(anchor.key)?.box;
                    if (!box) { boxes.set(anchor.key, {box: world}); continue; }
                    box[0] = Math.min(box[0], world[0]); box[1] = Math.min(box[1], world[1]);
                    box[2] = Math.max(box[2], world[2]); box[3] = Math.max(box[3], world[3]);
                }
            }
        }
    }
    const tileZoom = frameRenderContext.projectedCamera.tileZoom;
    const groundAt = (x: number, y: number) => halfMetres(terrain.getElevationForLngLat(new MercatorCoordinate(x, y).toLngLat(), tileZoom));
    // Per frame, as the boxes: the ground under each symbol stood on.
    const standingOn = new Map<string, number>();
    const elevationOf = (key: string): number | undefined => {
        const point = points?.get(key);
        if (point) {
            let elevation = standingOn.get(key);
            if (elevation === undefined) standingOn.set(key, elevation = groundAt(point[0], point[1]));
            return elevation;
        }
        const found = boxes.get(key);
        if (!found) return undefined;
        return found.elevation ??= groundAt((found.box[0] + found.box[2]) / 2, (found.box[1] + found.box[3]) / 2);
    };
    for (const coord of coords) {
        const bucket = tileManager.getTile(coord)?.getBucket(layer) as BucketOnTerrain;
        if (!bucket?.centroidVertexBuffer) continue;
        const array = bucket.centroidVertexArray;
        let changed = false;
        if (bucket.standing?.points !== (points ?? undefined)) changed = updateStanding(bucket, points);
        const write = (anchor: {key: string; ranges: number[]; written?: number}) => {
            const elevation = elevationOf(anchor.key);
            if (elevation === undefined || anchor.written === elevation) return;
            anchor.written = elevation;
            changed = true;
            for (let r = 0; r < anchor.ranges.length; r += 2) {
                for (let i = anchor.ranges[r]; i < anchor.ranges[r + 1]; i++) array.emplace(i, TERRAIN_ANCHORED_CENTROID, elevation);
            }
        };
        for (const anchor of bucket.terrainAnchors ?? []) write(anchor);
        for (const anchor of bucket.standing?.anchors ?? []) write(anchor);
        if (changed) bucket.centroidVertexBuffer.updateData(array);
    }
}

/**
 * Finds the features of a bucket within its tile that a symbol stands on, by their id (`promoteId`), and puts back the
 * centroids of those no symbol stands on any longer. A feature reaching past its tile is anchored already. Returns
 * whether any vertex changed.
 */
function updateStanding(bucket: BucketOnTerrain, points: ExtrusionAnchorPoints | null): boolean {
    const array = bucket.centroidVertexArray;
    const before = new Map((bucket.standing?.anchors ?? []).map((a) => [a.key, a]));
    const anchors: StandingAnchor[] = [];
    const featureMap = bucket.programConfigurations?._featureMap;
    if (points?.size && featureMap?.ids.length) {
        const reaching = new Set((bucket.terrainAnchors ?? []).map((a) => a.key));
        for (const key of points.keys()) {
            if (reaching.has(key)) continue;
            const kept = before.get(key);
            if (kept) { anchors.push(kept); before.delete(key); continue; }
            const ranges = featureMap.getPositions(key).filter((p) => p.end > p.start).flatMap((p) => [p.start, p.end]);
            if (!ranges.length) continue;
            const centroids: Int16Array[] = [];
            for (let r = 0; r < ranges.length; r += 2) centroids.push(array.int16.slice(ranges[r] * 2, ranges[r + 1] * 2));
            anchors.push({key, ranges, centroids});
        }
    }
    for (const gone of before.values()) {
        for (let r = 0; r < gone.ranges.length; r += 2) array.int16.set(gone.centroids[r / 2], gone.ranges[r] * 2);
    }
    bucket.standing = {points: points ?? undefined, anchors};
    return before.size > 0;
}

function drawExtrusionTiles(
    tileManager: TileManager,
    layer: FillExtrusionStyleLayer,
    coords: OverscaledTileID[],
    depthMode: DepthMode,
    stencilMode: Readonly<StencilMode>,
    colorMode: Readonly<ColorMode>,
    frameRenderContext: FrameRenderContext) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const fillPropertyName = 'fill-extrusion-pattern';
    const patternProperty = layer.paint.get(fillPropertyName);
    const image = patternProperty.constantOr(1 as any);
    const crossfade = layer.getCrossfadeParameters();
    const constantPattern = patternProperty.constantOr(null);
    const projectedCamera = frameRenderContext.projectedCamera;

    for (const coord of coords) {
        const tile = tileManager.getTile(coord);
        const bucket: FillExtrusionBucket = (tile.getBucket(layer) as any);
        if (!bucket) continue;

        const terrainData = frameRenderContext.getTerrainDataForTile(coord);
        const programConfiguration = bucket.programConfigurations.get(layer.id);
        const program = frameRenderContext.useProgram(image ? 'fillExtrusionPattern' : 'fillExtrusion', programConfiguration);

        if (image) {
            context.activeTexture.set(gl.TEXTURE0);
            tile.imageAtlasTexture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE);
            programConfiguration.updatePaintBuffers(crossfade);
        }

        const projectionData = frameRenderContext.getProjectionDataForTile(coord);
        updatePatternPositionsInProgram(programConfiguration, fillPropertyName, constantPattern, tile, layer);

        const translate = translatePosition(
            projectedCamera,
            tile,
            layer.paint.get('fill-extrusion-translate'),
            layer.paint.get('fill-extrusion-translate-anchor')
        );

        const shouldUseVerticalGradient = layer.paint.get('fill-extrusion-vertical-gradient');
        const uniformValues = image ?
            fillExtrusionPatternUniformValues(projectedCamera, frameRenderContext.data.light, shouldUseVerticalGradient, translate, coord, crossfade, tile) :
            fillExtrusionUniformValues(projectedCamera, frameRenderContext.data.light, shouldUseVerticalGradient, translate,
                frameRenderContext.data.pixelRatio);

        program.draw(context, context.gl.TRIANGLES, depthMode, stencilMode, colorMode, CullFaceMode.backCCW,
            uniformValues, terrainData, projectionData, layer.id, bucket.layoutVertexBuffer, bucket.indexBuffer,
            bucket.segments, layer.paint, frameRenderContext.projectedCamera.zoom,
            programConfiguration, frameRenderContext.terrain && bucket.centroidVertexBuffer);
    }
}
