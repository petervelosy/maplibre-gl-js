import {StencilMode} from '../stencil_mode.ts';
import {DepthMode} from '../depth_mode.ts';
import {CullFaceMode} from '../cull_face_mode.ts';
import {Texture} from '../texture.ts';
import {
    lineUniformValues,
    linePatternUniformValues,
    lineSDFUniformValues,
    lineGradientUniformValues,
    lineGradientSDFUniformValues
} from '../program/line_program.ts';
import {clamp, nextPowerOfTwo} from '../../util/util.ts';
import {renderColorRamp} from '../../util/color_ramp.ts';
import {EXTENT} from '../../data/extent.ts';
import {drawLayerComposite, prepareDrawLayerComposite} from './draw_layer_composite.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';

import type {FrameRenderContext} from '../../render/frame_render_context.ts';
import type {Painter} from '../../render/painter.ts';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {LineStyleLayer} from '../../style/style_layer/line_style_layer.ts';
import type {LineBucket} from '../../data/bucket/line_bucket.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';
import type {Tile} from '../../tile/tile.ts';
import type {Context} from '../context.ts';
import type {ProgramConfiguration} from '../../data/program_configuration.ts';
import type {RGBAImage} from '../../util/image.ts';
import type {ColorMode} from '../color_mode.ts';

type GradientTexture = {
    texture?: Texture;
    gradient?: RGBAImage;
    version?: number;
};

function updateGradientTexture(
    tileManager: TileManager,
    context: Context,
    gl: WebGLRenderingContext,
    layer: LineStyleLayer,
    bucket: LineBucket,
    coord: OverscaledTileID,
    layerGradient: GradientTexture,
    frameRenderContext: FrameRenderContext
): Texture {
    let textureResolution = 256;
    if (layer.stepInterpolant) {
        const sourceMaxZoom = tileManager.getSource().maxzoom;
        const potentialOverzoom = coord.canonical.z === sourceMaxZoom ?
            Math.ceil(1 << (frameRenderContext.projectedCamera.maxZoom - coord.canonical.z)) : 1;
        const lineLength = bucket.maxLineLength / EXTENT;
        // Logical pixel tile size is 512px, and 1024px right before current zoom + 1
        const maxTilePixelSize = 1024;
        // Maximum possible texture coverage heuristic, bound by hardware max texture size
        const maxTextureCoverage = lineLength * maxTilePixelSize * potentialOverzoom;
        textureResolution = clamp(nextPowerOfTwo(maxTextureCoverage), 256, context.maxTextureSize);
    }
    layerGradient.gradient = renderColorRamp({
        expression: layer.gradientExpression(),
        evaluationKey: 'lineProgress',
        resolution: textureResolution,
        image: layerGradient.gradient || undefined,
        clips: bucket.lineClipsArray
    });
    if (layerGradient.texture) {
        layerGradient.texture.update(layerGradient.gradient);
    } else {
        layerGradient.texture = new Texture(context, layerGradient.gradient, gl.RGBA);
    }
    layerGradient.version = layer.gradientVersion;
    return layerGradient.texture;
}

function bindImagePatternTextures(
    context: Context,
    gl: WebGLRenderingContext,
    tile: Tile,
    programConfiguration: ProgramConfiguration,
    crossfade: ReturnType<LineStyleLayer['getCrossfadeParameters']>
) {
    context.activeTexture.set(gl.TEXTURE0);
    tile.imageAtlasTexture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE);
    programConfiguration.updatePaintBuffers(crossfade);
}

function bindDasharrayTextures(
    painter: Painter,
    context: Context,
    gl: WebGLRenderingContext,
    programConfiguration: ProgramConfiguration,
    programChanged: boolean,
    crossfade: ReturnType<LineStyleLayer['getCrossfadeParameters']>
) {
    if (programChanged || painter.lineAtlas.dirty) {
        context.activeTexture.set(gl.TEXTURE0);
        painter.lineAtlas.bind(context);
    }
    programConfiguration.updatePaintBuffers(crossfade);
}

function bindGradientTextures(
    tileManager: TileManager,
    context: Context,
    gl: WebGLRenderingContext,
    layer: LineStyleLayer,
    bucket: LineBucket,
    coord: OverscaledTileID,
    frameRenderContext: FrameRenderContext
) {
    const layerGradient = bucket.gradients[layer.id];
    let gradientTexture = layerGradient.texture;
    if (layer.gradientVersion !== layerGradient.version) {
        gradientTexture = updateGradientTexture(tileManager, context, gl, layer, bucket, coord, layerGradient, frameRenderContext);
    }
    context.activeTexture.set(gl.TEXTURE0);
    gradientTexture.bind(layer.stepInterpolant ? gl.NEAREST : gl.LINEAR, gl.CLAMP_TO_EDGE);
}

function bindGradientAndDashTextures(
    painter: Painter,
    tileManager: TileManager,
    context: Context,
    gl: WebGLRenderingContext,
    layer: LineStyleLayer,
    bucket: LineBucket,
    coord: OverscaledTileID,
    programConfiguration: ProgramConfiguration,
    crossfade: ReturnType<LineStyleLayer['getCrossfadeParameters']>,
    frameRenderContext: FrameRenderContext
) {
    // Bind gradient texture to TEXTURE0
    const layerGradient = bucket.gradients[layer.id];
    let gradientTexture = layerGradient.texture;
    if (layer.gradientVersion !== layerGradient.version) {
        gradientTexture = updateGradientTexture(tileManager, context, gl, layer, bucket, coord, layerGradient, frameRenderContext);
    }
    context.activeTexture.set(gl.TEXTURE0);
    gradientTexture.bind(layer.stepInterpolant ? gl.NEAREST : gl.LINEAR, gl.CLAMP_TO_EDGE);

    // Bind dash atlas to TEXTURE1
    context.activeTexture.set(gl.TEXTURE1);
    painter.lineAtlas.bind(context);

    programConfiguration.updatePaintBuffers(crossfade);
}

export function drawLine(painter: Painter, tileManager: TileManager, layer: LineStyleLayer, coords: OverscaledTileID[], frameRenderContext: FrameRenderContext): void {
    if (frameRenderContext.currentPass !== 'translucent') return;

    const opacity = layer.paint.get('line-opacity');
    const width = layer.paint.get('line-width');
    const layerOpacity = layer.paint.get('line-layer-opacity');
    if (opacity.constantOr(1) === 0 || width.constantOr(1) === 0 || layerOpacity === 0) return;

    const layerBlend = layer.paint.get('line-layer-blend');
    if (layerOpacity < 1 || layerBlend !== 'normal') {
        const results = prepareDrawLayerComposite(painter, tileManager, layer, coords, frameRenderContext);
        drawLineTiles(painter, tileManager, layer, coords, frameRenderContext);
        drawLayerComposite(painter, layerOpacity, layerBlend, results, layer, frameRenderContext);
        return;
    }

    drawLineTiles(painter, tileManager, layer, coords, frameRenderContext);
}

function drawLineTiles(
    painter: Painter,
    tileManager: TileManager,
    layer: LineStyleLayer,
    coords: OverscaledTileID[],
    frameRenderContext: FrameRenderContext
) {
    // A line on the terrain surface (`line-terrain-alignment: surface`): drawn after the terrain, with its own test
    // against the terrain's depth in the shader, as MapLibre Native's fork draws it.
    const onSurface = !!frameRenderContext.terrain && !frameRenderContext.isRenderingToTexture && layer.isOnTerrainSurface();
    const depthMode = onSurface ? DepthMode.disabled : frameRenderContext.getDepthModeForSublayer(0, DepthMode.ReadOnly);
    const colorMode = frameRenderContext.colorModeForRenderPass();

    const dasharrayProperty = layer.paint.get('line-dasharray');
    const dasharray = dasharrayProperty.constantOr(1 as any);
    const patternProperty = layer.paint.get('line-pattern');
    const image = patternProperty.constantOr(1 as any);

    const gradient = layer.paint.get('line-gradient');

    let programId: string;
    if (image) programId = 'linePattern';
    else if (dasharray && gradient) programId = 'lineGradientSDF';
    else if (dasharray) programId = 'lineSDF';
    else if (gradient) programId = 'lineGradient';
    else programId = 'line';

    // `line-band-count`: the bands of a bundle, on the plain line program only. Where two lines of a bundle meet at a
    // corner, each is drawn to the end of its way, past the corner's bisector, and on the inside of the turn its
    // bands overlap the other's: the band nearer the centre of its own line is the right one there, as it is in a
    // mitred join. So the caps first, under everything, then the lines ring by ring from the outside in: the bands
    // at 2 and 2.5 band widths from their centre, then 1 and 1.5, then 0 and 0.5. A bundle has either the whole or
    // the half numbers, so no two of its bands share a ring.
    const banded = programId === 'line' && layer.paint.get('line-band-count').constantOr(1) !== 0;
    const passes = banded ?
        [['#define LINE_BAND', '#define LINE_BAND_CAPS'], ...[2, 1, 0].map((ring) => ['#define LINE_BAND', `#define LINE_BAND_RING ${ring}.0`])] :
        [[]];
    const localMinzoom = lineLocalMinzoomDefines(layer, programId, frameRenderContext.isRenderingToTexture);
    for (const defines of passes) {
        drawLinePass(painter, tileManager, layer, coords, frameRenderContext, programId, onSurface, depthMode, colorMode, [...defines, ...localMinzoom]);
    }
}

/**
 * `line-local-minzoom` (the Basilical fork): the line fades out where its local zoom is below the property, worked out
 * per pixel in the fragment shader. Only where it is set, so that a line without it costs nothing more; on the plain
 * and the dashed programs; and not into the image draped over the terrain, which is drawn for a tile once, not for
 * every view, so that nothing in it can depend on the camera.
 */
export function lineLocalMinzoomDefines(layer: LineStyleLayer, programId: string, renderingToTexture: boolean): string[] {
    const value = layer.paint.get('line-local-minzoom').constantOr(1);
    const on = value !== undefined && value !== null && (programId === 'line' || programId === 'lineSDF') && !renderingToTexture;
    return on ? ['#define LINE_LOCAL_MINZOOM'] : [];
}

function drawLinePass(
    painter: Painter,
    tileManager: TileManager,
    layer: LineStyleLayer,
    coords: OverscaledTileID[],
    frameRenderContext: FrameRenderContext,
    programId: string,
    onSurface: boolean,
    depthMode: Readonly<DepthMode>,
    colorMode: Readonly<ColorMode>,
    defines: string[]
) {
    const context = frameRenderContext.context;
    const gl = context.gl;
    const projectedCamera = frameRenderContext.projectedCamera;
    const dasharrayProperty = layer.paint.get('line-dasharray');
    const dasharray = dasharrayProperty.constantOr(1 as any);
    const patternProperty = layer.paint.get('line-pattern');
    const image = patternProperty.constantOr(1 as any);
    const gradient = layer.paint.get('line-gradient');
    const crossfade = layer.getCrossfadeParameters();

    let firstTile = true;

    for (const coord of coords) {
        const tile = tileManager.getTile(coord);

        if (image && !tile.patternsLoaded()) continue;

        const bucket: LineBucket = (tile.getBucket(layer) as any);
        if (!bucket) continue;

        const programConfiguration = bucket.programConfigurations.get(layer.id);
        const prevProgram = context.program.get();
        const program = frameRenderContext.useProgram(programId, programConfiguration, false, onSurface ? ['#define LINE_SURFACE', ...defines] : defines);
        const programChanged = firstTile || program.program !== prevProgram;
        const terrainData = frameRenderContext.getTerrainDataForTile(coord);

        const constantPattern = patternProperty.constantOr(null);
        const constantDasharray = dasharrayProperty?.constantOr(null);

        if (constantPattern && tile.imageAtlas) {
            const atlas = tile.imageAtlas;
            const posTo = atlas.patternPositions[constantPattern.to.toString()];
            const posFrom = atlas.patternPositions[constantPattern.from.toString()];
            if (posTo && posFrom) programConfiguration.setConstantPatternPositions(posTo, posFrom);
        } else if (constantDasharray) {
            const round = layer.layout.get('line-cap').constantOr(null) === 'round';
            const dashTo = painter.lineAtlas.getDash(constantDasharray.to, round);
            const dashFrom = painter.lineAtlas.getDash(constantDasharray.from, round);
            programConfiguration.setConstantDashPositions(dashTo, dashFrom);
        }

        const projectionData = frameRenderContext.getProjectionDataForTile(coord);

        const pixelRatio = getCameraMath(projectedCamera).getPixelScale(projectedCamera);

        let uniformValues;
        if (image) {
            uniformValues = linePatternUniformValues(projectedCamera, tile, layer, pixelRatio, crossfade);
            bindImagePatternTextures(context, gl, tile, programConfiguration, crossfade);
        } else if (dasharray && gradient) {
            uniformValues = lineGradientSDFUniformValues(projectedCamera, painter.lineAtlas, tile, layer, pixelRatio, crossfade, bucket.lineClipsArray.length);
            bindGradientAndDashTextures(painter, tileManager, context, gl, layer, bucket, coord, programConfiguration, crossfade, frameRenderContext);
        } else if (dasharray) {
            uniformValues = lineSDFUniformValues(projectedCamera, painter.lineAtlas, tile, layer, pixelRatio, crossfade);
            bindDasharrayTextures(painter, context, gl, programConfiguration, programChanged, crossfade);
        } else if (gradient) {
            uniformValues = lineGradientUniformValues(projectedCamera, tile, layer, pixelRatio, bucket.lineClipsArray.length);
            bindGradientTextures(tileManager, context, gl, layer, bucket, coord, frameRenderContext);
        } else {
            uniformValues = lineUniformValues(projectedCamera, tile, layer, pixelRatio);
        }

        // A line on the terrain surface is not clipped by its tile's mask, which lies on the ground as the mesh draws
        // it and not where the line stands: the stencil threw pieces of routes away, more as the elevation loaded. Its
        // fragment shader clips it to the tile instead, so the buffer a line runs on past its tile is not drawn twice.
        const stencil = onSurface ? StencilMode.disabled : frameRenderContext.stencilModeForClipping(coord);

        program.draw(context, gl.TRIANGLES, depthMode,
            stencil, colorMode, CullFaceMode.disabled, uniformValues, terrainData, projectionData,
            layer.id, bucket.layoutVertexBuffer, bucket.indexBuffer, bucket.segments,
            layer.paint, frameRenderContext.projectedCamera.zoom, programConfiguration, bucket.layoutVertexBuffer2, bucket.offsetDistanceBuffer);

        firstTile = false;
        // once refactored so that bound texture state is managed, we'll also be able to remove this firstTile/programChanged logic
    }
}
