import {describe, test, expect} from 'vitest';
import {createStyleLayer} from './create_style_layer.ts';
import {validateStyle} from './validate_style.ts';
import {EvaluationParameters} from './evaluation_parameters.ts';
import {basilicalSpec} from './basilical_spec.ts';

import type {FillExtrusionStyleLayer} from './style_layer/fill_extrusion_style_layer.ts';
import type {LineStyleLayer} from './style_layer/line_style_layer.ts';
import type {SymbolStyleLayer} from './style_layer/symbol_style_layer.ts';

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

    test('symbol-local-minzoom, symbol-local-maxzoom and text-local-minzoom are valid, evaluate on a site, and are unset by default', () => {
        const layout = {'icon-image': 'pin', 'text-field': ['get', 'name'],
            'symbol-local-minzoom': ['-', ['coalesce', ['get', 'room'], 0], 1], 'text-local-minzoom': ['get', 'room']};
        const errors = validateStyle({version: 8, sources: {heritage: {type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}.pbf']}},
            layers: [{id: 'pins', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout},
                {id: 'peaks', type: 'symbol', source: 'heritage', 'source-layer': 'peaks',
                    layout: {'symbol-local-minzoom': ['interpolate', ['linear'], ['zoom'], 12, 11, 16, 14], 'text-local-minzoom': 13,
                        'symbol-local-maxzoom': ['step', ['zoom'], ['get', 'room'], 14, ['+', ['get', 'room'], 1]]}}]} as any);
        expect(errors).toEqual([]);

        const pins = createStyleLayer({id: 'pins', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout} as any, {}) as SymbolStyleLayer;
        pins.recalculate(new EvaluationParameters(15), []);
        const site = {type: 1, properties: {room: 14.5}} as any;
        expect(pins.layout.get('symbol-local-minzoom').evaluate(site, {})).toBe(13.5);
        expect(pins.layout.get('text-local-minzoom').evaluate(site, {})).toBe(14.5);

        const plain = createStyleLayer({id: 'plain', type: 'symbol', source: 'heritage', 'source-layer': 'heritage'} as any, {}) as SymbolStyleLayer;
        plain.recalculate(new EvaluationParameters(15), []);
        expect(plain.layout.get('symbol-local-minzoom').isConstant()).toBe(true);
        expect(plain.layout.get('symbol-local-minzoom').constantOr(0)).toBeUndefined();
        expect(plain.layout.get('text-local-minzoom').constantOr(0)).toBeUndefined();
        expect(plain.layout.get('symbol-local-maxzoom').constantOr(0)).toBeUndefined();
    });

    test('symbol-local-minzoom takes a number', () => {
        const errors = validateStyle({version: 8, sources: {heritage: {type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}.pbf']}},
            layers: [{id: 'pins', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout: {'symbol-local-minzoom': 'far'}}]} as any);
        expect(errors.map((e) => e.message)).toEqual([expect.stringContaining('number expected')]);
    });

    test('symbol-local-scale and symbol-local-scale-range are valid, follow the zoom, and leave every symbol at its size by default', () => {
        const layout = {'icon-image': 'pin', 'symbol-local-scale': ['interpolate', ['linear'], ['zoom'], 14, 1, 17, 0.6],
            'symbol-local-scale-range': [0.2, 1.4]};
        const errors = validateStyle({version: 8, sources: {heritage: {type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}.pbf']}},
            layers: [{id: 'pins', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout},
                {id: 'cards', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout: {'symbol-local-scale': 0.5}}]} as any);
        expect(errors).toEqual([]);

        const pins = createStyleLayer({id: 'pins', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout} as any, {}) as SymbolStyleLayer;
        pins.recalculate(new EvaluationParameters(15.5), []);
        expect(pins.layout.get('symbol-local-scale')).toBeCloseTo(0.8, 10);
        expect(pins.layout.get('symbol-local-scale-range')).toEqual([0.2, 1.4]);

        const plain = createStyleLayer({id: 'plain', type: 'symbol', source: 'heritage', 'source-layer': 'heritage'} as any, {}) as SymbolStyleLayer;
        plain.recalculate(new EvaluationParameters(15), []);
        expect(plain.layout.get('symbol-local-scale')).toBe(1);
        expect(plain.layout.get('symbol-local-scale-range')).toEqual([0.5, 2]);
    });

    test('symbol-local-scale is a factor from 0 to 1, and its range two numbers', () => {
        const errors = validateStyle({version: 8, sources: {heritage: {type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}.pbf']}},
            layers: [{id: 'a', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout: {'symbol-local-scale': 1.5}},
                {id: 'b', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout: {'symbol-local-scale': -0.1}},
                {id: 'c', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout: {'symbol-local-scale-range': [1]}},
                {id: 'd', type: 'symbol', source: 'heritage', 'source-layer': 'heritage', layout: {'symbol-local-scale': ['get', 'size']}}]} as any);
        expect(errors.map((e) => e.message)).toEqual([
            expect.stringContaining('1.5 is greater than the maximum value 1'),
            expect.stringContaining('-0.1 is less than the minimum value 0'),
            expect.stringContaining('array length 2 expected, length 1 found'),
            expect.stringContaining('data expressions not supported')
        ]);
    });

    test('line-local-minzoom is valid, evaluates on a route, is unset by default and is not transitioned', () => {
        const paint = {'line-local-minzoom': ['case', ['==', ['get', 'rid'], 7], -100, ['step', ['coalesce', ['get', 'level'], 3], 0, 2, 10, 3, 12]]};
        const errors = validateStyle({version: 8, sources: {trails: {type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}.pbf']}},
            layers: [{id: 'routes', type: 'line', source: 'trails', 'source-layer': 'trails', paint},
                {id: 'contours', type: 'line', source: 'trails', 'source-layer': 'contours',
                    paint: {'line-local-minzoom': ['interpolate', ['linear'], ['zoom'], 12, 11, 16, 13]}},
                {id: 'roads', type: 'line', source: 'trails', 'source-layer': 'roads', paint: {'line-local-minzoom': 'far'}}]} as any);
        expect(errors.map((e) => e.message)).toEqual([expect.stringContaining('number expected')]);

        const routes = createStyleLayer({id: 'routes', type: 'line', source: 'trails', 'source-layer': 'trails', paint} as any, {}) as LineStyleLayer;
        routes.recalculate(new EvaluationParameters(13), []);
        expect(routes.paint.get('line-local-minzoom').evaluate({type: 2, properties: {level: 3}} as any, {})).toBe(12);
        expect(routes.paint.get('line-local-minzoom').evaluate({type: 2, properties: {level: 2}} as any, {})).toBe(10);
        expect(routes.paint.get('line-local-minzoom').evaluate({type: 2, properties: {level: 0}} as any, {})).toBe(0);
        expect(routes.paint.get('line-local-minzoom').evaluate({type: 2, properties: {level: 3, rid: 7}} as any, {})).toBe(-100);

        const plain = createStyleLayer({id: 'roads', type: 'line', source: 'roads', 'source-layer': 'roads'} as any, {}) as LineStyleLayer;
        plain.recalculate(new EvaluationParameters(13), []);
        expect(plain.paint.get('line-local-minzoom').constantOr(1)).toBeUndefined();
        expect(basilicalSpec['paint_line']['line-local-minzoom']['transition']).toBe(false);
    });

    test('line-band-count is never below nought', () => {
        const errors = validateStyle({version: 8, sources: {trails: {type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}.pbf']}},
            layers: [{id: 'routes', type: 'line', source: 'trails', 'source-layer': 'trails', paint: {'line-band-count': -2}}]} as any);
        expect(errors.map((e) => e.message)).toEqual([expect.stringContaining('-2 is less than the minimum value 0')]);
    });
});
