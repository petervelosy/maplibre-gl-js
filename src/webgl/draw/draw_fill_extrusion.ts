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

import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';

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

/** Per frame and source: the box round each feature that reaches past its tile, over the tiles loaded, in world units. */
type AnchorBox = {box: number[]; elevation?: number};
const anchorBoxes = new WeakMap<FrameRenderContext, Map<TileManager, Map<string, AnchorBox>>>();

/**
 * Raises every piece of a feature that reaches past its tile by the same elevation (`TerrainAnchor`): the ground, as
 * drawn, under the middle of the box round all its pieces in the source's tiles loaded, at every zoom -- the box of a
 * piece and of the same building in its parent tile overlap, and the box round both is the same. Written into the
 * vertices only where it changed: as the terrain's tiles load, and as tiles come and go.
 */
export function updateTerrainAnchors(tileManager: TileManager, layer: FillExtrusionStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    const terrain = frameRenderContext.terrain;
    if (!terrain) return;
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
    for (const coord of coords) {
        const bucket = tileManager.getTile(coord)?.getBucket(layer) as FillExtrusionBucket;
        if (!bucket?.terrainAnchors?.length || !bucket.centroidVertexBuffer) continue;
        let changed = false;
        for (const anchor of bucket.terrainAnchors) {
            const found = boxes.get(anchor.key);
            if (!found) continue;
            // In half metres, which reaches past the highest summit as the attribute's 16 bits allow.
            let elevation = found.elevation;
            if (elevation === undefined) {
                const {box} = found;
                const lngLat = new MercatorCoordinate((box[0] + box[2]) / 2, (box[1] + box[3]) / 2).toLngLat();
                elevation = found.elevation = Math.max(-32767, Math.min(32767, Math.round(terrain.getElevationForLngLat(lngLat, tileZoom) * 2)));
            }
            if (anchor.written === elevation) continue;
            anchor.written = elevation;
            changed = true;
            const array = bucket.centroidVertexArray;
            for (let r = 0; r < anchor.ranges.length; r += 2) {
                for (let i = anchor.ranges[r]; i < anchor.ranges[r + 1]; i++) array.emplace(i, TERRAIN_ANCHORED_CENTROID, elevation);
            }
        }
        if (changed) bucket.centroidVertexBuffer.updateData(bucket.centroidVertexArray);
    }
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
