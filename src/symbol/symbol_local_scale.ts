import type {SymbolStyleLayer} from '../style/style_layer/symbol_style_layer.ts';

type SymbolLayout = SymbolStyleLayer['layout'];

/**
 * `symbol-local-scale` and `symbol-local-scale-range` (the Basilical fork): how much smaller a point symbol is drawn,
 * and collides, the farther it stands up a tilted view. `scale` is the factor at and beyond `to`; between `from` and
 * `to` it eases from 1 to `scale` (smoothstep, so that a symbol coming nearer grows without a kink in its growth at
 * either end). Both ends are in zooms: how far the symbol's local zoom (`localZoomAt`) is below the map's zoom.
 */
export type LocalScale = {scale: number; from: number; to: number};

/**
 * A symbol layer's scale, from its layout evaluated at the map's zoom (the zoom the style layer was last evaluated
 * at), or null where it leaves every symbol at its size: unset, or the layer's symbols are placed along lines, whose
 * glyphs are laid along the line on the CPU and keep to the perspective alone.
 */
export function localScaleOf(layout: SymbolLayout): LocalScale | null {
    const scale = layout.get('symbol-local-scale');
    if (!(scale < 1) || layout.get('symbol-placement') !== 'point') return null;
    const [from, to] = layout.get('symbol-local-scale-range');
    // smoothstep is undefined for edges that meet or cross (in GLSL as here): a range given the wrong way round or
    // empty is a step at its start.
    return {scale, from, to: Math.max(to, from + 1e-3)};
}

/**
 * The factor a symbol is drawn at for its distance: 1 nearer than `from` zooms below the map's, `scale` beyond `to`.
 * `distanceZooms` is log2 of the symbol's depth along the view over the centre's (its clip w over
 * `cameraToCenterDistance`), which is the map's zoom less its local zoom, and what MapLibre's perspective ratio is made
 * of: the two multiply. The same function as `symbolLocalScale` in _symbol_3d.vertex.glsl.
 */
export function localScaleAt(distanceZooms: number, localScale: LocalScale): number {
    const t = Math.min(Math.max((distanceZooms - localScale.from) / (localScale.to - localScale.from), 0), 1);
    return 1 + (localScale.scale - 1) * t * t * (3 - 2 * t);
}

/** The factor for a symbol at `signedDistanceFromCamera` (clip w), for a camera `cameraToCenterDistance` from the centre. */
export function localScaleAtDepth(signedDistanceFromCamera: number, cameraToCenterDistance: number, localScale: LocalScale | null): number {
    if (!localScale || !(signedDistanceFromCamera > 0)) return 1;
    return localScaleAt(Math.log2(signedDistanceFromCamera / cameraToCenterDistance), localScale);
}
