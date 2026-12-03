import {describe, expect, test} from 'vitest';
import {vec4} from 'gl-matrix';
import {LineStyleLayer} from '../../style/style_layer/line_style_layer.ts';
import {ProgramConfiguration} from '../../data/program_configuration.ts';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {Tile} from '../../tile/tile.ts';
import {shaders} from '../../shaders/shaders.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';
import {createTestCamera} from '../../util/test/util.ts';
import {localZoomAt} from '../../symbol/placement.ts';
import {lineUniformValues, lineSDFUniformValues} from '../program/line_program.ts';
import {lineLocalMinzoomDefines} from './draw_line.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import type {LineAtlas} from '../../render/line_atlas.ts';

// `line-local-minzoom` (the Basilical fork). The camera looks at 0, 0 at zoom 16, where a tile is 512 px wide, tilted
// to 60°, as in symbol_local_minzoom.test.ts: a point on the ground s pixels north of the centre is at depth
// w = c + s sin p along the view (c is `cameraToCenterDistance`), and so at local zoom 16 - log2(1 + s sin p / c):
// at s = c / sin p, twice the centre's distance, zoom 15.

const zoom = 16;
const pitch = 60;
const sinPitch = Math.sin(pitch * Math.PI / 180);

function routes(paint: Record<string, unknown>): LineStyleLayer {
    const layer = new LineStyleLayer({id: 'routes', type: 'line', source: 'trails', paint} as unknown as LayerSpecification, {});
    layer.recalculate({zoom, zoomHistory: {}} as EvaluationParameters, []);
    return layer;
}

function camera(tilt = pitch) {
    return createTestCamera({width: 512, height: 512, center: [0, 0], zoom, pitch: tilt, maxPitch: 85}).projectedCamera;
}

/**
 * What line.vertex.glsl passes on for a vertex `s` pixels north of the centre and `x` east of it, and what
 * line.fragment.glsl makes of it, with the projection the line program is drawn with: the point's clip w through
 * its tile's matrix, `v_local_zoom = (u_zoom + log2(u_camera_to_center_distance) - local_minzoom, w)`, the pixel's
 * local zoom `u_zoom + log2(c / w)` and the fade `clamp(1 + 2 (v_local_zoom.x - log2(w)), 0, 1)`.
 */
function atVertex(s: number, minzoom: number, x = 0, tilt = pitch) {
    const projectedCamera = camera(tilt);
    const row = 32768 - Math.max(0, Math.ceil(s / 512));
    const tileID = new OverscaledTileID(zoom, 0, zoom, 32768, row);
    const projectionData = getCameraMath(projectedCamera).getProjectionData(projectedCamera, {overscaledTileID: tileID});
    const y = (32768 - row) * 512 - s;
    const clip = vec4.transformMat4(vec4.create(), [x * 16, y * 16, 0, 1], projectionData.mainMatrix);
    const w = clip[3];
    const uZoom = lineUniformValues(projectedCamera, new Tile(tileID, 512), routes({}), 1)['u_zoom'] as number;
    const c = projectedCamera.cameraToCenterDistance;
    const varying = uZoom + Math.log2(c) - minzoom;
    return {
        c,
        w,
        localZoom: uZoom + Math.log2(c / w),
        alpha: Math.min(Math.max(1 + 2 * (varying - Math.log2(w)), 0), 1)
    };
}

describe('line-local-minzoom', () => {
    test('a vertex\'s local zoom is that of a symbol standing there: one lower at twice the centre\'s distance', () => {
        const c = camera().cameraToCenterDistance;
        expect(atVertex(0, 0).w).toBeCloseTo(c, 3);
        expect(atVertex(0, 0).localZoom).toBeCloseTo(16, 6);
        expect(atVertex(c / sinPitch, 0).localZoom).toBeCloseTo(15, 4);
        expect(atVertex(c / sinPitch, 0, 200).localZoom).toBeCloseTo(15, 4);
        for (const s of [-200, 100, 300, 1500]) {
            const {w, localZoom} = atVertex(s, 0);
            expect(w).toBeCloseTo(c + s * sinPitch, 2);
            expect(localZoom).toBeCloseTo(16 - Math.log2(1 + s * sinPitch / c), 4);
            expect(localZoom).toBeCloseTo(localZoomAt(16, c, w), 10);
        }
    });

    test('the line fades in over the half zoom below its minimum', () => {
        const c = camera().cameraToCenterDistance;
        // Twice the centre's distance is local zoom 15.
        const far = c / sinPitch;
        expect(atVertex(far, 15).alpha).toBeCloseTo(1, 3);
        expect(atVertex(far, 15.25).alpha).toBeCloseTo(0.5, 3);
        expect(atVertex(far, 15.5).alpha).toBeCloseTo(0, 3);
        expect(atVertex(far, 16).alpha).toBe(0);
        expect(atVertex(far, 14).alpha).toBe(1);
        // At the centre, the map's zoom.
        expect(atVertex(0, 16).alpha).toBeCloseTo(1, 3);
        expect(atVertex(0, 16.5).alpha).toBeCloseTo(0, 3);
    });

    test('on a flat map every point is at the map\'s zoom', () => {
        for (const s of [-300, 0, 400, 1200]) {
            expect(atVertex(s, 0, 100, 0).localZoom).toBeCloseTo(16, 6);
        }
    });

    test('the line programs are given the map\'s zoom', () => {
        const projectedCamera = camera();
        const tile = new Tile(new OverscaledTileID(zoom, 0, zoom, 32768, 32767), 512);
        const layer = routes({});
        expect(lineUniformValues(projectedCamera, tile, layer, 1)['u_zoom']).toBe(16);
        const lineAtlas = {width: 256, height: 512} as LineAtlas;
        expect(lineSDFUniformValues(projectedCamera, lineAtlas, tile, layer, 1, {fromScale: 1, toScale: 1, t: 0})['u_zoom']).toBe(16);
        expect(shaders.line.staticUniforms.join()).toMatch(/u_zoom/);
        expect(shaders.lineSDF.staticUniforms.join()).toMatch(/u_zoom/);
    });

    test('the shaders fade only with the define, and read the value per feature or as a uniform', () => {
        // The sources as shipped are minified: no comments, and no spaces round operators.
        const squeeze = (source: string) => source.replace(/\s+/g, '');
        for (const shader of [shaders.line, shaders.lineSDF]) {
            expect(shader.vertexSource).toMatch(/#ifdef LINE_LOCAL_MINZOOM[\s\S]*in mediump vec2 a_local_minzoom[\s\S]*uniform mediump float u_local_minzoom/);
            expect(squeeze(shader.vertexSource)).toContain('#ifdefLINE_LOCAL_MINZOOMv_local_zoom=vec2(u_zoom+log2(u_camera_to_center_distance)-local_minzoom,gl_Position.w);#endif');
            expect(squeeze(shader.fragmentSource)).toContain('#ifdefLINE_LOCAL_MINZOOMalpha*=clamp(1.0+2.0*(v_local_zoom.x-log2(max(v_local_zoom.y,1.0e-6))),0.0,1.0);#endif');
        }
    });

    test('set per feature it is an attribute, set to a number a uniform, unset nothing', () => {
        const perFeature = new ProgramConfiguration(routes({'line-local-minzoom': ['get', 'min']}), zoom, () => true);
        expect(perFeature.getBinderAttributes()).toContain('a_local_minzoom');
        expect(perFeature.defines()).not.toContain('#define HAS_UNIFORM_u_local_minzoom');

        const byZoom = new ProgramConfiguration(routes({'line-local-minzoom': ['interpolate', ['linear'], ['zoom'], 10, ['get', 'min'], 16, 0]}), zoom, () => true);
        expect(byZoom.getBinderAttributes()).toContain('a_local_minzoom');
        expect(byZoom.getBinderUniforms()).toContain('u_local_minzoom_t');

        const constant = new ProgramConfiguration(routes({'line-local-minzoom': 12}), zoom, () => true);
        expect(constant.defines()).toContain('#define HAS_UNIFORM_u_local_minzoom');
        expect(constant.getBinderAttributes()).not.toContain('a_local_minzoom');
    });

    test('the shaders are told to fade only where it is set, on the plain and dashed programs, and not into the drape', () => {
        const set = routes({'line-local-minzoom': ['get', 'min']});
        expect(lineLocalMinzoomDefines(set, 'line', false)).toEqual(['#define LINE_LOCAL_MINZOOM']);
        expect(lineLocalMinzoomDefines(set, 'lineSDF', false)).toEqual(['#define LINE_LOCAL_MINZOOM']);
        expect(lineLocalMinzoomDefines(routes({'line-local-minzoom': 0}), 'line', false)).toEqual(['#define LINE_LOCAL_MINZOOM']);
        expect(lineLocalMinzoomDefines(set, 'line', true)).toEqual([]);
        expect(lineLocalMinzoomDefines(set, 'lineGradient', false)).toEqual([]);
        expect(lineLocalMinzoomDefines(set, 'linePattern', false)).toEqual([]);
        expect(lineLocalMinzoomDefines(routes({}), 'line', false)).toEqual([]);
    });
});
