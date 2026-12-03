
import type {GetElevation} from '../geo/world_types.ts';

/**
 * Resolves the elevation of a symbol at a tile coordinate, combining the terrain elevation with the
 * symbol's `symbol-height-offset`. `symbol-height-anchor` selects the datum the offset is measured
 * from: the terrain surface below the symbol (`ground`) or the zero elevation datum (`absolute`),
 * in which case the terrain below the symbol is ignored.
 *
 * Call this where the elevation is needed, so that `getElevation` keeps returning the plain terrain
 * elevation and never has to be substituted with a wrapper.
 *
 * @param getElevation - the terrain elevation function, absent when the map has no terrain
 * @param x - the tile x coordinate to evaluate the elevation at
 * @param y - the tile y coordinate to evaluate the elevation at
 * @param heightOffset - the evaluated `symbol-height-offset` of the symbol, in meters
 * @param heightAnchorGround - whether `symbol-height-anchor` is `ground`
 * @returns the elevation in meters, or undefined when the symbol sits at the zero elevation datum,
 * which lets the projection take its fast path that ignores the z coordinate
 */
export function getSymbolElevation(getElevation: GetElevation | undefined, x: number, y: number, heightOffset: number, heightAnchorGround: boolean): number | undefined {
    if (!heightAnchorGround) {
        return heightOffset;
    }
    if (!getElevation) {
        return heightOffset !== 0 ? heightOffset : undefined;
    }
    return getElevation(x, y) + heightOffset;
}

/**
 * `symbol-z-lift` (the Basilical fork, as MapLibre Native's fork has it: a length on the screen, in pixels) in metres per
 * unit of a symbol's clip-space depth: the symbol stands this times its anchor's clip w higher. The projection matrix
 * takes heights in metres at the centre's scale (`pixelsPerMeter`), so a pixel is that many metres at the centre, whose
 * w is the camera-to-centre distance, and in proportion to the depth anywhere else. The value does not change when the
 * centre slides along the line of sight onto the ground at a gesture's end: the zoom changes, and the metres per pixel
 * and every point's w with it, the other way round. Taken from the zoom alone, a stem grew or shrank on the screen as
 * the camera came to rest. Shared by the symbol shaders (draw_symbol.ts) and placement, so a symbol collides where it
 * is drawn.
 */
export function symbolLiftMetresPerDepth(camera: {pixelsPerMeter: number; cameraToCenterDistance: number}, liftPixels: number): number {
    if (!(liftPixels > 0) || !camera.pixelsPerMeter || !camera.cameraToCenterDistance) return 0;
    return liftPixels / camera.pixelsPerMeter / camera.cameraToCenterDistance;
}
