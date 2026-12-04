import {describe, expect, test} from 'vitest';
import {terrainUniformValues} from './terrain_program.ts';
import {Sky, calculateFogBlendOpacity} from '../../style/sky.ts';
import {mat4} from 'gl-matrix';
import {Color} from '@maplibre/maplibre-gl-style-spec';

import type {TerrainLight} from './terrain_program.ts';

const unlit: TerrainLight = {demPixelSize: 1, direction: [0, 0, 1], intensity: 0, color: Color.white, shadowColor: Color.transparent, highlightColor: Color.transparent};

describe('terrainUniformValues', () => {
    test('disables fog when in globe projection mode', () => {
        const eleDelta = 1.0;
        const fogMatrix = mat4.create();
        const sky = new Sky({}, {}).getEvaluated();
        const pitch = 45;
        const isGlobeMode = true;
        const uniformValues = terrainUniformValues(eleDelta, fogMatrix, sky, pitch, isGlobeMode, unlit);

        expect(uniformValues['u_fog_ground_blend_opacity']).toBe(0);
        expect(uniformValues['u_ele_delta']).toBe(eleDelta);
        expect(uniformValues['u_fog_matrix']).toBe(fogMatrix);
        expect(uniformValues['u_fog_color']).toEqual(sky['fog-color']);
        expect(uniformValues['u_fog_ground_blend']).toBe(sky['fog-ground-blend']);
    });

    test('enables fog when not in globe projection mode', () => {
        const eleDelta = 1.0;
        const fogMatrix = mat4.create();
        const sky = new Sky({}, {}).getEvaluated();
        const pitch = 45;
        const isGlobeMode = false;
        const uniformValues = terrainUniformValues(eleDelta, fogMatrix, sky, pitch, isGlobeMode, unlit);
        expect(uniformValues['u_fog_ground_blend_opacity']).toBe(calculateFogBlendOpacity(pitch));
    });

    test('passes the ground\'s light: the style\'s light, the tones, and a DEM pixel\'s size', () => {
        const light: TerrainLight = {demPixelSize: 0.9, direction: [0.25, -0.43, 0.87], intensity: 0.5, color: new Color(1, 0.9, 0.8, 1),
            shadowColor: Color.parse('#5b4b3a'), highlightColor: Color.parse('rgba(255, 250, 240, 0.5)')};
        const uniformValues = terrainUniformValues(1, mat4.create(), undefined, 60, false, light);
        expect(uniformValues['u_dem_pixel_size']).toBe(0.9);
        expect(uniformValues['u_lightpos']).toEqual([0.25, -0.43, 0.87]);
        expect(uniformValues['u_lightintensity']).toBe(0.5);
        expect(uniformValues['u_lightcolor']).toEqual([1, 0.9, 0.8]);
        expect(uniformValues['u_shadow_color']).toBe(light.shadowColor);
        expect(uniformValues['u_highlight_color']).toBe(light.highlightColor);
    });
});
