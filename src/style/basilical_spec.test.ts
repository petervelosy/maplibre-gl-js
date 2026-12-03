import {describe, test, expect} from 'vitest';
import {createStyleLayer} from './create_style_layer.ts';
import {validateStyle} from './validate_style.ts';
import {EvaluationParameters} from './evaluation_parameters.ts';

import type {FillExtrusionStyleLayer} from './style_layer/fill_extrusion_style_layer.ts';
import type {LineStyleLayer} from './style_layer/line_style_layer.ts';

/** A building layer as the apps' StyleBuilder makes it, with the fork's properties. */
const buildings = {
    id: 'buildings', type: 'fill-extrusion', source: 'buildings', 'source-layer': 'buildings',
    layout: {
        'fill-extrusion-roof-shape': ['get', 'roofShape'],
        'fill-extrusion-roof-height': ['coalesce', ['get', 'roofHeight'], 0],
        'fill-extrusion-roof-direction': ['coalesce', ['get', 'roofDirection'], -1],
        'fill-extrusion-walls': ['coalesce', ['get', 'walls'], 1],
        'fill-extrusion-edge-width': 0.75,
        'fill-extrusion-edge-group': ['coalesce', ['get', 'edgeGroup'], 0],
        'fill-extrusion-terrain-alignment': 'level'
    },
    paint: {'fill-extrusion-color': '#d9b88c', 'fill-extrusion-height': ['get', 'height']}
};

describe('the fork\'s style properties', () => {
    test('are valid in a style', () => {
        const errors = validateStyle({
            version: 8,
            sources: {buildings: {type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}.pbf']}},
            layers: [buildings,
                {id: 'routes', type: 'line', source: 'buildings', 'source-layer': 'trails', layout: {'line-terrain-alignment': 'surface'},
                    paint: {'line-band-count': ['get', 'lanes'], 'line-band-offset': ['get', 'off']}},
                {id: 'pins', type: 'symbol', source: 'buildings', 'source-layer': 'heritage',
                    layout: {'symbol-z-offset': ['get', 'top'], 'symbol-stem-base': 1, 'symbol-occlusion-opacity': 0.3}}]
        } as any);
        expect(errors).toEqual([]);
    });

    test('evaluate on a feature as the apps evaluate them', () => {
        const layer = createStyleLayer(buildings as any, {}) as FillExtrusionStyleLayer;
        layer.recalculate(new EvaluationParameters(17), []);
        const feature = {type: 3, properties: {roofShape: 'gabled', roofHeight: 4.5, roofDirection: 90, walls: 0}} as any;
        expect(layer.layout.get('fill-extrusion-roof-shape').evaluate(feature, {})).toBe('gabled');
        expect(layer.layout.get('fill-extrusion-roof-height').evaluate(feature, {})).toBe(4.5);
        expect(layer.layout.get('fill-extrusion-roof-direction').evaluate(feature, {})).toBe(90);
        expect(layer.layout.get('fill-extrusion-walls').evaluate(feature, {})).toBe(0);
        expect(layer.layout.get('fill-extrusion-roof-shape').evaluate({type: 3, properties: {}} as any, {})).toBe('flat');
    });

    test('line-band-count and line-band-offset evaluate on a route, and are off unset', () => {
        const routes = createStyleLayer({id: 'routes', type: 'line', source: 'trails', 'source-layer': 'trails',
            paint: {'line-band-count': ['coalesce', ['get', 'lanes'], 1], 'line-band-offset': ['get', 'off']}} as any, {}) as LineStyleLayer;
        routes.recalculate(new EvaluationParameters(15), []);
        const route = {type: 2, properties: {lanes: 3, off: -1}} as any;
        expect(routes.paint.get('line-band-count').evaluate(route, {})).toBe(3);
        expect(routes.paint.get('line-band-offset').evaluate(route, {})).toBe(-1);
        // Not constant, so drawn as bands (draw_line.ts).
        expect(routes.paint.get('line-band-count').constantOr(1)).toBe(1);

        const plain = createStyleLayer({id: 'roads', type: 'line', source: 'roads', 'source-layer': 'roads'} as any, {}) as LineStyleLayer;
        plain.recalculate(new EvaluationParameters(15), []);
        expect(plain.paint.get('line-band-count').constantOr(1)).toBe(0);
        expect(plain.paint.get('line-band-offset').constantOr(1)).toBe(0);
    });

    test('line-band-count is never below nought', () => {
        const errors = validateStyle({version: 8, sources: {trails: {type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}.pbf']}},
            layers: [{id: 'routes', type: 'line', source: 'trails', 'source-layer': 'trails', paint: {'line-band-count': -2}}]} as any);
        expect(errors.map((e) => e.message)).toEqual([expect.stringContaining('-2 is less than the minimum value 0')]);
    });
});
