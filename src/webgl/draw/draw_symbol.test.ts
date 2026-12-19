import {describe, test, expect, vi} from 'vitest';
import {mat4} from 'gl-matrix';
import {mercatorWorldCoordinateHelper} from '../../geo/mercator_coordinate.ts';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {SymbolBucket} from '../../data/bucket/symbol_bucket.ts';
import {TileManager} from '../../tile/tile_manager.ts';
import {Tile} from '../../tile/tile.ts';
import {SymbolStyleLayer} from '../../style/style_layer/symbol_style_layer.ts';
import {Painter} from '../../render/painter.ts';
import {FrameRenderContext} from '../../render/frame_render_context.ts';
import {Program} from '../program.ts';
import {drawSymbols} from './draw_symbol.ts';
import {DepthMode} from '../depth_mode.ts';
import {shaders} from '../../shaders/shaders.ts';
import {symbolLiftMetresPerDepth} from '../../symbol/symbol_elevation.ts';
import * as symbolProjection from '../../symbol/projection.ts';
import {createIdentityMat4f32} from '../../util/util.ts';
import {createFrameRenderData, createTestCamera} from '../../util/test/util.ts';

import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {ZoomHistory} from '../../style/zoom_history.ts';
import type {Map} from '../../ui/map.ts';
import type {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import type {SymbolLayerSpecification} from '@maplibre/maplibre-gl-style-spec';

vi.mock(import('../../render/painter'));
vi.mock(import('../program'));
vi.mock(import('../../tile/tile_manager'));
vi.mock(import('../../tile/tile'));
vi.mock(import('../../data/bucket/symbol_bucket'), () => {
    return {
        SymbolBucket: vi.fn()
    };
});

vi.mock(import('../../symbol/projection'));
(vi.mocked(symbolProjection.getPitchedLabelPlaneMatrix)).mockReturnValue(mat4.create());

function createProjectedCamera(): ProjectedCamera {
    return createTestCamera({width: 512, height: 512}).projectedCamera;
}

describe('drawSymbol', () => {
    test('should not do anything', () => {
        const mockPainter = new Painter(null);
        const frameRenderContext = new FrameRenderContext({projectedCamera: null, worldCoordinateHelper: null, terrain: null, data: createFrameRenderData(), context: null, programCache: null, currentPass: 'opaque', projection: null});
        vi.spyOn(frameRenderContext, 'colorModeForRenderPass');

        drawSymbols(mockPainter, null, null, null, frameRenderContext);

        expect(frameRenderContext.colorModeForRenderPass).not.toHaveBeenCalled();
    });

    test('should call program.draw', () => {
        const painterMock = new Painter(null);
        painterMock.context = {
            gl: {},
            activeTexture: {
                set: () => { }
            }
        } as any;
        const frameRenderContext = new FrameRenderContext({projectedCamera: createProjectedCamera(), worldCoordinateHelper: mercatorWorldCoordinateHelper, terrain: null, data: createFrameRenderData(), context: painterMock.context, programCache: null, currentPass: 'translucent', projection: null});

        const layerSpec = {
            id: 'mock-layer',
            source: 'empty-source',
            type: 'symbol',
            layout: {},
            paint: {
                'text-opacity': 1
            }
        } as SymbolLayerSpecification;
        const layer = new SymbolStyleLayer(layerSpec, {});
        layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);

        const tileId = new OverscaledTileID(1, 0, 1, 0, 0);
        tileId.terrainRttPosMatrix32f = createIdentityMat4f32();
        const programMock = new Program(null, null, null, null, null, null, null, null);
        vi.spyOn(frameRenderContext, 'useProgram').mockReturnValue(programMock);
        const bucketMock = new SymbolBucket(null);
        bucketMock.icon = {
            programConfigurations: {
                get: () => { }
            },
            segments: {
                get: () => [1]
            },
            hasVisibleVertices: true
        } as any;
        bucketMock.iconSizeData = {
            kind: 'constant',
            layoutSize: 1
        };
        const tile = new Tile(tileId, 256);
        tile.imageAtlasTexture = {
            bind: () => { }
        } as any;
        tile.getBucket = () => bucketMock;
        tile.tileID = tileId;
        const tileManagerMock = new TileManager(null, null, null);
        tileManagerMock.map = {showCollisionBoxes: false} as any as Map;
        tileManagerMock.getTile = (_a) => tile;

        drawSymbols(painterMock, tileManagerMock, layer, [tileId], frameRenderContext);

        expect(programMock.draw).toHaveBeenCalledTimes(1);
    });

    test('should call updateLineLabels with rotateToLine === false if text-rotation-alignment is viewport-glyph', () => {

        const painterMock = new Painter(null);
        painterMock.context = {
            gl: {},
            activeTexture: {
                set: () => { }
            }
        } as any;
        const frameRenderContext = new FrameRenderContext({projectedCamera: createProjectedCamera(), worldCoordinateHelper: mercatorWorldCoordinateHelper, terrain: null, data: createFrameRenderData(), context: painterMock.context, programCache: null, currentPass: 'translucent', projection: null});

        const layerSpec = {
            id: 'mock-layer',
            source: 'empty-source',
            type: 'symbol',
            layout: {
                'text-rotation-alignment': 'viewport-glyph',
                'text-field': 'ABC',
                'symbol-placement': 'line',
            },
            paint: {
                'text-opacity': 1
            }
        } as SymbolLayerSpecification;
        const layer = new SymbolStyleLayer(layerSpec, {});
        layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);

        const tileId = new OverscaledTileID(1, 0, 1, 0, 0);
        tileId.terrainRttPosMatrix32f = createIdentityMat4f32();
        const programMock = new Program(null, null, null, null, null, null, null, null);
        vi.spyOn(frameRenderContext, 'useProgram').mockReturnValue(programMock);
        const bucketMock = new SymbolBucket(null);
        bucketMock.icon = {
            programConfigurations: {
                get: () => { }
            },
            segments: {
                get: () => [1]
            },
            hasVisibleVertices: true
        } as any;
        bucketMock.iconSizeData = {
            kind: 'constant',
            layoutSize: 1
        };
        const tile = new Tile(tileId, 256);
        tile.tileID = tileId;
        tile.imageAtlasTexture = {
            bind: () => { }
        } as any;
        (vi.mocked(tile.getBucket)).mockReturnValue(bucketMock);
        const tileManagerMock = new TileManager(null, null, null);
        (vi.mocked(tileManagerMock.getTile)).mockReturnValue(tile);
        tileManagerMock.map = {showCollisionBoxes: false} as any as Map;

        const spy = vi.spyOn(symbolProjection, 'updateLineLabels');
        drawSymbols(painterMock, tileManagerMock, layer, [tileId], frameRenderContext);

        expect(spy.mock.calls[0][8]).toBeFalsy(); // rotateToLine === false
    });

    test('transparent tile optimization should prevent program.draw from being called', () => {

        const painterMock = new Painter(null);
        painterMock.context = {
            gl: {},
            activeTexture: {
                set: () => { }
            }
        } as any;
        const frameRenderContext = new FrameRenderContext({projectedCamera: createProjectedCamera(), worldCoordinateHelper: mercatorWorldCoordinateHelper, terrain: null, data: createFrameRenderData(), context: painterMock.context, programCache: null, currentPass: 'translucent', projection: null});

        const layerSpec = {
            id: 'mock-layer',
            source: 'empty-source',
            type: 'symbol',
            layout: {},
            paint: {
                'text-opacity': 1
            }
        } as SymbolLayerSpecification;
        const layer = new SymbolStyleLayer(layerSpec, {});
        layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);

        const tileId = new OverscaledTileID(1, 0, 1, 0, 0);
        tileId.terrainRttPosMatrix32f = createIdentityMat4f32();
        const programMock = new Program(null, null, null, null, null, null, null, null);
        vi.spyOn(frameRenderContext, 'useProgram').mockReturnValue(programMock);
        const bucketMock = new SymbolBucket(null);
        bucketMock.icon = {
            programConfigurations: {
                get: () => { }
            },
            segments: {
                get: () => [1]
            },
            hasVisibleVertices: false // nark this bucket as having no visible vertices
        } as any;
        bucketMock.iconSizeData = {
            kind: 'constant',
            layoutSize: 1
        };
        const tile = new Tile(tileId, 256);
        tile.tileID = tileId;
        tile.imageAtlasTexture = {
            bind: () => { }
        } as any;
        (vi.mocked(tile.getBucket)).mockReturnValue(bucketMock);
        const tileManagerMock = new TileManager(null, null, null);
        (vi.mocked(tileManagerMock.getTile)).mockReturnValue(tile);
        tileManagerMock.map = {showCollisionBoxes: false} as any as Map;

        drawSymbols(painterMock, tileManagerMock, layer, [tileId], frameRenderContext);

        expect(programMock.draw).toHaveBeenCalledTimes(0);
    });
});

/** Draws one tile of an icon layer with `layout`, the fork's properties included, and returns each draw's depth mode and 3D uniforms. */
function drawIcons(layout: Record<string, unknown>, data = createFrameRenderData()) {
    const painterMock = new Painter(null);
    painterMock.context = {gl: {LEQUAL: 0x0203}, activeTexture: {set: () => {}}} as any;
    const frameRenderContext = new FrameRenderContext({projectedCamera: createProjectedCamera(), worldCoordinateHelper: mercatorWorldCoordinateHelper, terrain: null, data, context: painterMock.context, programCache: null, currentPass: 'translucent', projection: null});
    frameRenderContext.setDepthRangeFor3D(4);

    const layer = new SymbolStyleLayer({id: 'pins', source: 'sites', type: 'symbol', layout, paint: {}} as unknown as SymbolLayerSpecification, {});
    layer.recalculate({zoom: 16, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);

    const tileId = new OverscaledTileID(16, 0, 16, 0, 0);
    tileId.terrainRttPosMatrix32f = createIdentityMat4f32();
    const programMock = new Program(null, null, null, null, null, null, null, null);
    const draws: Array<{depthMode: any; occlusion: number; fade: number; lift: number}> = [];
    vi.mocked(programMock.draw).mockImplementation((_context, _mode, depthMode, _stencil, _color, _cull, uniformValues: any) => {
        draws.push({depthMode, occlusion: uniformValues['u_occlusion'], fade: uniformValues['u_occlusion_fade'], lift: uniformValues['u_z_lift']});
    });
    vi.spyOn(frameRenderContext, 'useProgram').mockReturnValue(programMock);
    const bucketMock = new SymbolBucket(null);
    bucketMock.icon = {programConfigurations: {get: () => {}}, segments: {get: () => [1]}, hasVisibleVertices: true} as any;
    bucketMock.iconSizeData = {kind: 'constant', layoutSize: 1};
    const tile = new Tile(tileId, 256);
    tile.imageAtlasTexture = {bind: () => {}} as any;
    tile.getBucket = () => bucketMock;
    tile.tileID = tileId;
    const tileManagerMock = new TileManager(null, null, null);
    tileManagerMock.map = {showCollisionBoxes: false} as any as Map;
    tileManagerMock.getTile = () => tile;

    drawSymbols(painterMock, tileManagerMock, layer, [tileId], frameRenderContext);
    return {draws, frameRenderContext};
}

describe('symbol-occlusion-opacity', () => {
    test('1, the default, draws the symbols once, over everything, as before', () => {
        const {draws} = drawIcons({'icon-image': 'pin'});
        expect(draws).toHaveLength(1);
        expect(draws[0]).toMatchObject({occlusion: 0, fade: 1});
    });

    test('below 1, draws them faintly over everything, then in full where the 3D layers\' depth lets them through', () => {
        const {draws, frameRenderContext} = drawIcons({'icon-image': 'pin', 'symbol-occlusion-opacity': 0.3});
        expect(draws).toHaveLength(2);

        expect(draws[0]).toMatchObject({occlusion: 1, fade: 0.3});
        expect(draws[0].depthMode.func).toBe(DepthMode.disabled.func);
        expect(draws[0].depthMode.mask).toBe(DepthMode.ReadOnly);

        // Tested in the 3D layers' own depth range, so that its depth compares with theirs.
        expect(draws[1]).toMatchObject({occlusion: 1, fade: 1});
        expect(draws[1].depthMode.func).toBe(0x0203);
        expect(draws[1].depthMode.range).toEqual(frameRenderContext.depthRangeFor3D);
        // And writes it, so that a card on a stem hides the stems behind it.
        expect(draws[1].depthMode.mask).toBe(DepthMode.ReadWrite);
    });

    // A card or plate up on a stem is in front of every building, so only a nearer card or plate ever hides it, and a
    // faint copy of it drawn over everything showed through the nearer one wherever that one's tile was drawn first:
    // a ghost of the Harpa's caption over the Central Bank's photo (Reykjavík, the Iceland guide). Nothing on a stem
    // is drawn in the faint pass; pins, with no stem, still are.
    test.each(['symbolIcon', 'symbolSDF', 'symbolTextAndIcon'] as const)('%s draws nothing on a stem in the faint pass', (name) => {
        // The sources are minified: compared without their spaces.
        const source = shaders[name].vertexSource.replace(/\s+/g, '');
        expect(source).toContain('if(stem>0.5&&u_occlusion_fade<1.0){gl_Position=vec4(-2.,-2.,-2.,1.);return;}');
        expect(source).not.toContain('stem>1.5&&u_occlusion_fade');
    });

    test('is not drawn in 3D on the globe', () => {
        const {draws} = drawIcons({'icon-image': 'pin', 'symbol-occlusion-opacity': 0.3}, {...createFrameRenderData(), isRenderingGlobe: true});
        expect(draws).toHaveLength(1);
        expect(draws[0]).toMatchObject({occlusion: 0, fade: 1});
    });
});

describe('symbol-z-lift', () => {
    test('reaches the shaders in metres per unit of a symbol\'s depth, for point symbols', () => {
        const {draws, frameRenderContext} = drawIcons({'icon-image': 'pin', 'symbol-z-lift': 40});
        expect(draws[0].lift).toBeGreaterThan(0);
        expect(draws[0].lift).toBeCloseTo(symbolLiftMetresPerDepth(frameRenderContext.projectedCamera, 40), 12);
        expect(drawIcons({'icon-image': 'pin'}).draws[0].lift).toBe(0);
        expect(drawIcons({'icon-image': 'pin', 'symbol-z-lift': 40, 'symbol-placement': 'line'}).draws[0].lift).toBe(0);
    });
});
