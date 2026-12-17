import {FillExtrusionLayoutArray, PosArray} from '../array_types.g.ts';
import {members as layoutAttributes, centroidAttributes} from './fill_extrusion_attributes.ts';
import {type Segment, SegmentVector} from '../segment.ts';
import {ProgramConfigurationSet} from '../program_configuration.ts';
import {TriangleIndexArray} from '../index_array_type.ts';
import {isBoundaryEdge, isEntirelyOutside} from '../extent_bounds.ts';
import {EXTENT} from '../extent.ts';
import {VectorTileFeature} from '@mapbox/vector-tile';
import {classifyRings} from '@maplibre/maplibre-gl-style-spec';
const EARCUT_MAX_RINGS = 500;
import {register} from '../../util/web_worker_transfer.ts';
import {hasPattern, addPatternDependencies} from './pattern_bucket_features.ts';
import {loadGeometry} from '../load_geometry.ts';
import {toEvaluationFeature} from '../evaluation_feature.ts';
import {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import {subdividePolygon, subdivideVertexLine} from '../../render/subdivision.ts';
import {fillLargeMeshArrays} from '../../render/fill_large_mesh_arrays.ts';
import {getTileUnitsForMeters, roundPolygonCornersIfNeeded, roundedWallNormals} from './round_polygon_corners.ts';

import type {CanonicalTileID} from '../../tile/tile_id.ts';
import type {
    Bucket,
    BucketParameters,
    BucketFeature,
    BucketDependencyParameters,
    IndexedFeature,
    PopulateParameters
} from '../bucket.ts';
import type {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import type {Context} from '../../webgl/context.ts';
import type {IndexBuffer} from '../../webgl/index_buffer.ts';
import type {VertexBuffer} from '../../webgl/vertex_buffer.ts';
import Point from '@mapbox/point-geometry';
import type {FeatureStates} from '../../source/source_state.ts';
import type {ImagePosition} from '../../render/image_atlas.ts';
import type {SubdivisionGranularitySetting} from '../../render/subdivision_granularity_settings.ts';
import type {VectorTileLayerLike} from '@maplibre/vt-pbf';
import {buildRoof, openSides, metersPerTileUnit, isTree, tree, type RoofMesh} from './roof.ts';

const FACTOR = Math.pow(2, 13);

/** The edge width (`fill-extrusion-edge-width`) in quarter points, 0..15. */
export const edgeQuarters = (widthPoints: number): number => Math.max(0, Math.min(15, Math.round(widthPoints * 4)));

/**
 * A wall vertex's edge, as MapLibre Native's fork packs it (`packEdge`): the width in quarter points (bits 4-7);
 * whether the wall stands between two pieces of one building (8), whether the extrusion is one piece of a building of
 * several (4), whether a shaped roof or another piece stands on it (2), whether the outline turns a corner at the
 * wall's start (1) and at its end (bit 8); and on a top strip, whether this is its outer (bit 9) or inner (bit 10)
 * edge. 0: no edge.
 */
export function packEdge(widthPoints: number, insideWall: boolean, piece: boolean, roofed: boolean,
    cornerStart: boolean, cornerEnd: boolean, strip: 0 | 1 | 2 = 0): number {
    const quarters = edgeQuarters(widthPoints);
    if (!quarters) return 0;
    return quarters * 16 + (insideWall ? 8 : 0) + (piece ? 4 : 0) + (roofed ? 2 : 0) + (cornerStart ? 1 : 0) +
        (cornerEnd ? 256 : 0) + strip * 512;
}

/**
 * A roof vertex's edge (`packRoofEdge`): which corner of its triangle it is (bits 0-1), which of the triangle's edges
 * are the roof's outline (bits 2-4; bit i: the edge opposite corner i), the width in quarter points (bits 5-8), and
 * bit 15 to tell it from a wall's.
 */
export const packRoofEdge = (widthPoints: number, corner: number, outlineEdges: number): number =>
    0x8000 + corner + (outlineEdges << 2) + (edgeQuarters(widthPoints) << 5);

/** A wall between two pieces of one building, a to b in tile units. */
type InsideWall = [number, number, number, number];

function addVertex(vertexArray, x, y, nx, ny, nz, t, e, rise = 0, edge = 0, along = 0, length = 0) {
    vertexArray.emplaceBack(
        // a_pos
        x,
        y,
        // a_normal_ed: 3-component normal and 1-component edgedistance
        Math.floor(nx * FACTOR) * 2 + t,
        ny * FACTOR * 2,
        nz * FACTOR * 2,
        // edgedistance (used for wrapping patterns around extrusion sides)
        Math.round(e),
        // a_roof: the rise above the walls' top, in centimetres; the edge; along the wall and its length
        Math.max(0, Math.min(65535, Math.round(rise * 100))),
        edge,
        Math.max(0, Math.min(65535, Math.round(along))),
        Math.max(0, Math.min(65535, Math.round(length)))
    );
}

/** How one extrusion is edged (`fill-extrusion-edge-width`, `-edge-group`). */
type EdgeContext = {
    width: number;
    /** Its walls between pieces of its building (`findInsideWalls`). */
    inside: InsideWall[];
    /** It is one piece of a building of several: no line along its bottom. */
    piece: boolean;
    /** A shaped roof or another piece stands on it: no line along its top, and no top strip. */
    roofed: boolean;
    /** Its ring was densified (`fill-extrusion-terrain-alignment: ground`): its walls are pieces of the walls mapped. */
    terrainAligned?: boolean;
};

/**
 * The centroid that marks a vertex of a `fill-extrusion-terrain-alignment: ground` extrusion: the shader then raises it
 * by the elevation under the vertex itself rather than under the centroid.
 */
const TERRAIN_ALIGNED_CENTROID = -32768;

/**
 * The centroid that marks a vertex whose elevation on terrain is given in its other coordinate, in half metres: that of
 * a feature reaching past its tile (`TerrainAnchor`), worked out on the main thread.
 */
export const TERRAIN_ANCHORED_CENTROID = -32767;

/**
 * A feature, or a building of several pieces, that reaches past its tile's square. A tile holds only the piece of it the
 * tiler cut out, and the centroid of that piece differs from tile to tile: on a slope each piece of a castle wall was
 * raised by the ground under a different point, and the wall broke into blocks at different heights at every tile edge,
 * two of them overlapping in the tiles' buffer. Every piece of it is raised instead by the ground under the middle of
 * the box round all of its pieces in the tiles loaded (`updateTerrainAnchors`), the same for each.
 */
export type TerrainAnchor = {
    /** The feature's id, or its building's `fill-extrusion-edge-group`: the same in every tile. */
    key: string;
    /** The box round the piece of it in this tile, in tile units. */
    box: [number, number, number, number];
    /** The vertices raised by it, as start and end pairs in `centroidVertexArray`. */
    ranges: number[];
    /** The elevation last written to them, in half metres (main thread). */
    written?: number;
};

const reachesPastTile = (box: [number, number, number, number]): boolean =>
    box[0] < 0 || box[1] < 0 || box[2] > EXTENT || box[3] > EXTENT;

/** The rings with a vertex at least every `step` tile units along each edge, rounded to whole units, as native does. */
function densify(polygon: Point[][], step: number): Point[][] {
    return polygon.map((ring) => {
        const out: Point[] = [];
        for (let i = 0; i < ring.length; i++) {
            out.push(ring[i]);
            if (i + 1 === ring.length) break;
            const a = ring[i], b = ring[i + 1];
            const dx = b.x - a.x, dy = b.y - a.y;
            const pieces = Math.ceil(Math.hypot(dx, dy) / step);
            for (let k = 1; k < pieces; k++) {
                const q = new Point(Math.round(a.x + dx * k / pieces), Math.round(a.y + dy * k / pieces));
                // Rounding to whole tile units can land a point on its neighbour: a zero-length wall has no normal.
                if (q.equals(out[out.length - 1]) || q.equals(b)) continue;
                out.push(q);
            }
        }
        return out;
    });
}

type CentroidAccumulator = {
    x: number;
    y: number;
    sampleCount: number;
};

export class FillExtrusionBucket implements Bucket {
    index: number;
    zoom: number;
    overscaling: number;
    layers: FillExtrusionStyleLayer[];
    layerIds: string[];
    stateDependentLayers: FillExtrusionStyleLayer[];
    stateDependentLayerIds: string[];

    layoutVertexArray: FillExtrusionLayoutArray;
    layoutVertexBuffer: VertexBuffer;

    centroidVertexArray: PosArray;
    centroidVertexBuffer: VertexBuffer;

    indexArray: TriangleIndexArray;
    indexBuffer: IndexBuffer;

    hasDependencies: boolean;
    programConfigurations: ProgramConfigurationSet<FillExtrusionStyleLayer>;
    segments: SegmentVector;
    uploaded: boolean;
    features: BucketFeature[];

    /** Per feature index: the walls (a to b, tile units) between two pieces of its building (`findInsideWalls`). */
    insideWalls: Map<number, InsideWall[]> = new Map();
    /** Features that are one piece of a building of several in this tile. */
    pieces: Set<number> = new Set();
    /** Pieces another piece of their building stands on: their top is a seam. */
    capped: Set<number> = new Set();
    /** Per piece of a building of several: the building's centroid, which all its pieces are raised by on terrain. */
    buildingCentroids: Map<number, Point> = new Map();
    /** Per piece of a building of several: its building's key and the box round all its pieces in this tile. */
    buildingBoxes: Map<number, {key: string; box: [number, number, number, number]}> = new Map();
    /** The features that reach past this tile (`TerrainAnchor`). */
    terrainAnchors: TerrainAnchor[] = [];
    anchorsByKey: Map<string, TerrainAnchor> = new Map();

    constructor(options: BucketParameters<FillExtrusionStyleLayer>) {
        this.zoom = options.zoom;
        this.overscaling = options.overscaling;
        this.layers = options.layers;
        this.layerIds = this.layers.map(layer => layer.id);
        this.index = options.index;
        this.hasDependencies = false;

        this.layoutVertexArray = new FillExtrusionLayoutArray();
        this.centroidVertexArray = new PosArray();
        this.indexArray = new TriangleIndexArray();
        this.programConfigurations = new ProgramConfigurationSet(options.layers, options.zoom);
        this.segments = new SegmentVector();
        this.stateDependentLayerIds = this.layers.filter((l) => l.isStateDependent()).map((l) => l.id);
    }

    populate(features: IndexedFeature[], options: PopulateParameters, canonical: CanonicalTileID): void {
        this.features = [];
        this.hasDependencies = hasPattern('fill-extrusion', this.layers, options);

        const globalProperties = new EvaluationParameters(this.zoom);
        const layer = this.layers[0];
        const roundedCornerDistanceInMeters = layer.layout.get('fill-extrusion-rounded-corner-distance');
        const roundedCornerDistance = roundedCornerDistanceInMeters > 0 ? getTileUnitsForMeters(roundedCornerDistanceInMeters, canonical) : 0;
        const needGeometry = layer._featureFilter.needGeometry;

        // The walls between the pieces of one building are found first, over every feature (`findInsideWalls`).
        const kept: Array<{feature: typeof features[number]['feature']; bucketFeature: BucketFeature}> = [];
        for (const {feature, id, index, sourceLayerIndex} of features) {
            const evaluationFeature = toEvaluationFeature(feature, needGeometry);

            if (!layer._featureFilter.filter(globalProperties, evaluationFeature, canonical)) continue;

            const rawGeometry = needGeometry ? evaluationFeature.geometry : loadGeometry(feature);
            const geometry = roundPolygonCornersIfNeeded(rawGeometry, roundedCornerDistance);

            kept.push({feature, bucketFeature: {
                id,
                sourceLayerIndex,
                index,
                geometry,
                properties: feature.properties,
                type: feature.type,
                patterns: {}
            }});
        }
        this.findInsideWalls(kept.map(k => k.bucketFeature), canonical);

        for (const {feature, bucketFeature} of kept) {
            const {index, sourceLayerIndex} = bucketFeature;

            if (this.hasDependencies) {
                this.features.push(addPatternDependencies('fill-extrusion', this.layers, bucketFeature, {zoom: this.zoom}, options));
            } else {
                this.addFeature(bucketFeature, bucketFeature.geometry, index, canonical, {}, options.subdivisionGranularity);
            }

            options.featureIndex.insert(feature, bucketFeature.geometry, index, sourceLayerIndex, this.index, true);
        }
    }

    /**
     * The walls of each building in parts that stand between two of its pieces, as MapLibre Native's fork finds them
     * (`findInsideWalls`): a wall is inside its building when another piece of the same building runs along it the other
     * way, over at least half its length -- the two stand side by side, and the wall between them is a seam of the
     * plan, not the building's edge. Two pieces running the same way overlap (an outline and the parts it holds) and
     * both keep the edge. A piece standing taller than its neighbour keeps its edge there: above the neighbour's top
     * that wall is the outside of the building. One building is one `fill-extrusion-edge-group`.
     */
    findInsideWalls(features: BucketFeature[], canonical: CanonicalTileID): void {
        type Wall = {feature: number; a: Point; b: Point; height: number};
        const layer = this.layers[0];
        const byGroup = new Map<number, Wall[]>();
        const members = new Map<number, number[]>();
        const boxes = new Map<number, {base: number; height: number; x0: number; y0: number; x1: number; y1: number}>();
        for (const f of features) {
            const group = layer.layout.get('fill-extrusion-edge-group').evaluate(f, {}, canonical);
            if (!group) continue;
            (members.get(group) ?? members.set(group, []).get(group)).push(f.index);
            const height = layer.paint.get('fill-extrusion-height').evaluate(f, {}, canonical);
            const base = layer.paint.get('fill-extrusion-base').evaluate(f, {}, canonical);
            const box = {base, height, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity};
            for (const ring of f.geometry) for (const p of ring) {
                box.x0 = Math.min(box.x0, p.x); box.y0 = Math.min(box.y0, p.y);
                box.x1 = Math.max(box.x1, p.x); box.y1 = Math.max(box.y1, p.y);
            }
            boxes.set(f.index, box);
            const walls = byGroup.get(group) ?? byGroup.set(group, []).get(group);
            for (const ring of f.geometry) {
                for (let k = 0; k + 1 < ring.length; k++) {
                    if (!ring[k].equals(ring[k + 1])) walls.push({feature: f.index, a: ring[k], b: ring[k + 1], height});
                }
            }
        }
        const cell = 256;   // tile units: walls are only compared with walls in the cells they cross
        for (const [group, walls] of byGroup) {
            const ids = members.get(group);
            if (ids.length < 2) continue;
            // A piece another of its building stands on, its base at this one's top and over it: its top is no edge.
            for (const i of ids) {
                const a = boxes.get(i);
                for (const j of ids) {
                    const b = boxes.get(j);
                    if (i === j || Math.abs(b.base - a.height) > 0.3 || b.base <= 0) continue;
                    if (b.x0 <= a.x1 && a.x0 <= b.x1 && b.y0 <= a.y1 && a.y0 <= b.y1) { this.capped.add(i); break; }
                }
            }
            for (const i of ids) this.pieces.add(i);
            // The building's centroid: the average of its pieces' vertices, as a polygon's is of its own. On terrain
            // every piece is raised by the ground under it, so the parts of one building stay on one level.
            let sx = 0, sy = 0;
            for (const w of walls) { sx += w.a.x; sy += w.a.y; }
            const c = new Point(Math.floor(sx / walls.length), Math.floor(sy / walls.length));
            for (const i of ids) this.buildingCentroids.set(i, c);
            const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
            for (const i of ids) {
                const b = boxes.get(i);
                box[0] = Math.min(box[0], b.x0); box[1] = Math.min(box[1], b.y0);
                box[2] = Math.max(box[2], b.x1); box[3] = Math.max(box[3], b.y1);
            }
            for (const i of ids) this.buildingBoxes.set(i, {key: `edge-group ${group}`, box});
            const grid = new Map<string, number[]>();
            const cellsOf = (w: Wall, visit: (key: string) => void) => {
                const x0 = Math.floor(Math.min(w.a.x, w.b.x) / cell) - 1, x1 = Math.floor(Math.max(w.a.x, w.b.x) / cell) + 1;
                const y0 = Math.floor(Math.min(w.a.y, w.b.y) / cell) - 1, y1 = Math.floor(Math.max(w.a.y, w.b.y) / cell) + 1;
                for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) visit(`${x},${y}`);
            };
            walls.forEach((w, i) => cellsOf(w, (k) => (grid.get(k) ?? grid.set(k, []).get(k)).push(i)));
            walls.forEach((w) => {
                const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, length = Math.hypot(dx, dy);
                const ux = dx / length, uy = dy / length;
                const covered: Array<[number, number]> = [];
                const seen = new Set<number>();
                cellsOf(w, (k) => {
                    for (const j of grid.get(k) ?? []) {
                        const o = walls[j];
                        if (o.feature === w.feature || seen.has(j)) continue;
                        seen.add(j);
                        if (o.height < w.height - 0.5) continue;
                        // The other way along the same line, give or take half a unit.
                        if ((o.b.x - o.a.x) * dx + (o.b.y - o.a.y) * dy >= 0) continue;
                        const off = (p: Point) => Math.abs((p.x - w.a.x) * uy - (p.y - w.a.y) * ux);
                        if (off(o.a) > 0.5 || off(o.b) > 0.5) continue;
                        const ta = (o.a.x - w.a.x) * ux + (o.a.y - w.a.y) * uy;
                        const tb = (o.b.x - w.a.x) * ux + (o.b.y - w.a.y) * uy;
                        const lo = Math.max(0, Math.min(ta, tb)), hi = Math.min(length, Math.max(ta, tb));
                        if (hi > lo) covered.push([lo, hi]);
                    }
                });
                covered.sort((p, q) => p[0] - q[0]);
                let total = 0, end = 0;
                for (const [lo, hi] of covered) {
                    if (hi <= end) continue;
                    total += hi - Math.max(lo, end);
                    end = hi;
                }
                if (total >= 0.5 * length) {
                    (this.insideWalls.get(w.feature) ?? this.insideWalls.set(w.feature, []).get(w.feature)).push([w.a.x, w.a.y, w.b.x, w.b.y]);
                }
            });
        }
    }

    addFeatures({options, canonical, patternPositions}: BucketDependencyParameters): void {
        for (const feature of this.features) {
            const {geometry} = feature;
            this.addFeature(feature, geometry, feature.index, canonical, patternPositions, options.subdivisionGranularity);
        }
    }

    update(states: FeatureStates, vtLayer: VectorTileLayerLike, imagePositions: {[_: string]: ImagePosition}): void {
        if (!this.stateDependentLayers.length) return;
        this.programConfigurations.updatePaintArrays(states, vtLayer, this.stateDependentLayers, {
            imagePositions
        });
    }

    isEmpty(): boolean {
        return this.layoutVertexArray.length === 0 && this.centroidVertexArray.length === 0;
    }

    uploadPending(): boolean {
        return !this.uploaded || this.programConfigurations.needsUpload;
    }

    upload(context: Context): void {
        if (!this.uploaded) {
            this.layoutVertexBuffer = context.createVertexBuffer(this.layoutVertexArray, layoutAttributes);
            this.centroidVertexBuffer = context.createVertexBuffer(this.centroidVertexArray, centroidAttributes.members, true);
            this.indexBuffer = context.createIndexBuffer(this.indexArray);
        }
        this.programConfigurations.upload(context);
        this.uploaded = true;
    }

    destroy(): void {
        if (!this.layoutVertexBuffer) return;
        this.layoutVertexBuffer.destroy();
        this.indexBuffer.destroy();
        this.programConfigurations.destroy();
        this.segments.destroy();
        this.centroidVertexBuffer.destroy();
    }

    addFeature(feature: BucketFeature, geometry: Point[][], index: number, canonical: CanonicalTileID, imagePositions: {[_: string]: ImagePosition}, subdivisionGranularity: SubdivisionGranularitySetting): void {
        // The roof (`fill-extrusion-roof-shape`, OSM Simple 3D Buildings) and whether there are walls under it
        // (`fill-extrusion-walls`: 0 for a roof open at the sides), as MapLibre Native's fork builds them.
        const layout = this.layers[0].layout;
        const shape = layout.get('fill-extrusion-roof-shape').evaluate(feature, {}, canonical);
        const walls = layout.get('fill-extrusion-walls').evaluate(feature, {}, canonical) >= 0.5;
        const edgeWidth = layout.get('fill-extrusion-edge-width').evaluate(feature, {}, canonical);
        // `fill-extrusion-terrain-alignment: ground`: a wall or a ruin running up and down a hillside stands on the
        // ground at every vertex, its top following the slope.
        const terrainAligned = layout.get('fill-extrusion-terrain-alignment').evaluate(feature, {}, canonical) === 'ground';
        const anchor = terrainAligned ? undefined : this.terrainAnchorOf(feature, geometry, index);
        for (let polygon of classifyRings(geometry, EARCUT_MAX_RINGS)) {
            // A shaped roof replaces the flat top; a footprint with a hole keeps a flat top, or the roof would
            // span the courtyard.
            let roof: RoofMesh | undefined;
            // A tree's crown is a closed mesh with no walls and no top (`tree`), as MapLibre Native's fork draws it:
            // fewer vertices below zoom 17, for the tiles that reach to the horizon. Built as a roof, a tree had no
            // shape of its own and stood as a box, a flat green square on its trunk.
            if (isTree(shape)) {
                if (polygon.length < 1 || polygon[0].length < 3 || isEntirelyOutside(polygon[0])) continue;
                const crown = tree(polygon[0].map(p => ({x: p.x, y: p.y})), shape,
                    layout.get('fill-extrusion-roof-height').evaluate(feature, {}, canonical),
                    layout.get('fill-extrusion-roof-direction').evaluate(feature, {}, canonical),
                    metersPerTileUnit(canonical), canonical.z < 17);
                if (!crown.triangles.length) continue;
                const centroid: CentroidAccumulator = {x: 0, y: 0, sampleCount: 0};
                const oldVertexCount = this.layoutVertexArray.length;
                this.processPolygon(centroid, canonical, feature, polygon, subdivisionGranularity, false, false);
                this.addRoof(crown, true);
                const addedVertices = this.layoutVertexArray.length - oldVertexCount;
                const centroidX = Math.floor(centroid.x / centroid.sampleCount), centroidY = Math.floor(centroid.y / centroid.sampleCount);
                if (anchor && addedVertices > 0) {
                    const start = this.centroidVertexArray.length, end = start + addedVertices;
                    if (anchor.ranges.length && anchor.ranges[anchor.ranges.length - 1] === start) anchor.ranges[anchor.ranges.length - 1] = end;
                    else anchor.ranges.push(start, end);
                }
                for (let i = 0; i < addedVertices; i++) this.centroidVertexArray.emplaceBack(centroidX, centroidY);
                continue;
            }
            if (shape !== 'flat' && polygon.length === 1 && polygon[0].length >= 3 && !isEntirelyOutside(polygon[0])) {
                const ring = polygon[0].map(p => ({x: p.x, y: p.y}));
                roof = buildRoof(ring, shape,
                    layout.get('fill-extrusion-roof-height').evaluate(feature, {}, canonical),
                    layout.get('fill-extrusion-roof-direction').evaluate(feature, {}, canonical),
                    metersPerTileUnit(canonical));
                if (roof && !walls) openSides(roof);
                if (roof && !roof.triangles.length) roof = undefined;
            }
            // Terrain-aligned walls and tops get a vertex about every 8 m, after the roof is shaped on the footprint as
            // mapped, so the foot follows the ground between the corners.
            if (terrainAligned) polygon = densify(polygon, 8 / metersPerTileUnit(canonical));
            // Compute polygon centroid to calculate elevation in GPU
            const centroid: CentroidAccumulator = {x: 0, y: 0, sampleCount: 0};
            const oldVertexCount = this.layoutVertexArray.length;
            const edge: EdgeContext = {width: edgeWidth, inside: this.insideWalls.get(index) ?? [], piece: this.pieces.has(index),
                roofed: Boolean(roof) || this.capped.has(index), terrainAligned};
            this.processPolygon(centroid, canonical, feature, polygon, subdivisionGranularity, walls, !roof && walls, edge);
            if (roof) this.addRoof(roof, walls, edge);

            const addedVertices = this.layoutVertexArray.length - oldVertexCount;

            // The centroid the extrusion is raised by: its own, its building's for a piece of one, and for a
            // terrain-aligned one the mark that tells the shader to take the ground under each vertex instead.
            const building = this.buildingCentroids.get(index);
            const centroidX = terrainAligned ? TERRAIN_ALIGNED_CENTROID : building ? building.x : Math.floor(centroid.x / centroid.sampleCount);
            const centroidY = terrainAligned ? TERRAIN_ALIGNED_CENTROID : building ? building.y : Math.floor(centroid.y / centroid.sampleCount);

            if (anchor && addedVertices > 0) {
                const start = this.centroidVertexArray.length, end = start + addedVertices;
                if (anchor.ranges.length && anchor.ranges[anchor.ranges.length - 1] === start) anchor.ranges[anchor.ranges.length - 1] = end;
                else anchor.ranges.push(start, end);
            }
            for (let i = 0; i < addedVertices; i++) {
                this.centroidVertexArray.emplaceBack(
                    centroidX,
                    centroidY
                );
            }
        }

        this.programConfigurations.populatePaintArrays(this.layoutVertexArray.length, feature, index, {imagePositions, canonical});
    }

    /**
     * The anchor a feature that reaches past this tile is raised by (`TerrainAnchor`), the one of its building for a
     * piece of one; none for a feature within the tile, or one without an id to find it by in the other tiles.
     */
    private terrainAnchorOf(feature: BucketFeature, geometry: Point[][], index: number): TerrainAnchor | undefined {
        let key: string, box: [number, number, number, number];
        const building = this.buildingBoxes.get(index);
        if (building) {
            ({key, box} = building);
        } else {
            if (feature.id === undefined || feature.id === null) return undefined;
            key = String(feature.id);
            box = [Infinity, Infinity, -Infinity, -Infinity];
            for (const ring of geometry) for (const p of ring) {
                box[0] = Math.min(box[0], p.x); box[1] = Math.min(box[1], p.y);
                box[2] = Math.max(box[2], p.x); box[3] = Math.max(box[3], p.y);
            }
        }
        if (!reachesPastTile(box)) return undefined;
        const anchor = this.anchorsByKey.get(key);
        if (!anchor) {
            const added = {key, box: [...box] as typeof box, ranges: []};
            this.terrainAnchors.push(added);
            this.anchorsByKey.set(key, added);
            return added;
        }
        // One feature in several (a multipolygon the tiler split): the box round them all.
        anchor.box = [Math.min(anchor.box[0], box[0]), Math.min(anchor.box[1], box[1]),
            Math.max(anchor.box[2], box[2]), Math.max(anchor.box[3], box[3])];
        return anchor;
    }

    private processPolygon(
        centroid: CentroidAccumulator,
        canonical: CanonicalTileID,
        feature: BucketFeature,
        polygon: Point[][],
        subdivisionGranularity: SubdivisionGranularitySetting,
        walls: boolean = true,
        top: boolean = true,
        edge?: EdgeContext
    ): void {
        if (polygon.length < 1) {
            return;
        }

        if (isEntirelyOutside(polygon[0])) {
            return;
        }

        // Only consider the un-subdivided polygon outer ring for centroid calculation
        for (const ring of polygon) {
            if (ring.length === 0) {
                continue;
            }

            // Here we don't mind if a hole ring is entirely outside, unlike when generating geometry later.
            accumulatePointsToCentroid(centroid, ring);
        }

        const segmentReference = {
            segment: this.segments.prepareSegment(4, this.layoutVertexArray, this.indexArray)
        };
        const granularity = subdivisionGranularity.fill.getGranularityForZoomLevel(canonical.z);
        const isPolygon = VectorTileFeature.types[feature.type] === 'Polygon';

        for (const ring of polygon) {
            if (ring.length === 0) {
                continue;
            }

            if (isEntirelyOutside(ring)) {
                continue;
            }

            if (!walls) continue;
            const subdividedRing = subdivideVertexLine(ring, granularity, isPolygon);
            this._generateSideFaces(subdividedRing, segmentReference, edge);
        }

        // Only triangulate and draw the area of the feature if it is a polygon
        // Other feature types (e.g. LineString) do not have area, so triangulation is pointless / undefined
        // A shaped roof draws its own top (`addRoof`).
        if (!isPolygon || !top)
            return;

        // Do not generate outlines, since outlines already got subdivided earlier.
        const subdividedPolygon = subdividePolygon(polygon, canonical, granularity, false);
        const vertexArray = this.layoutVertexArray;

        fillLargeMeshArrays(
            (x, y) => {
                addVertex(vertexArray, x, y, 0, 0, 1, 1, 0);
            },
            this.segments,
            this.layoutVertexArray,
            this.indexArray,
            subdividedPolygon.verticesFlattened,
            subdividedPolygon.indicesTriangles
        );
    }

    /**
     * A roof's vertices on the walls' top, each risen by its own height (`a_roof`) and lit by its face's normal;
     * without walls (`fill-extrusion-walls` 0) every triangle twice, wound both ways, so the roof is seen from below
     * too.
     */
    private addRoof(roof: RoofMesh, walls: boolean, edge?: EdgeContext): void {
        if (edge && edgeQuarters(edge.width) > 0) {
            this.addEdgedRoof(roof, walls, edge);
            return;
        }
        const triangles = roof.triangles.length * (walls ? 1 : 2);
        const segment = this.segments.prepareSegment(roof.vertices.length, this.layoutVertexArray, this.indexArray);
        const base = segment.vertexLength;
        for (const v of roof.vertices) {
            addVertex(this.layoutVertexArray, Math.round(v.x), Math.round(v.y), v.n[0], v.n[1], v.n[2], 1, 0, v.rise);
        }
        for (const [a, b, c] of roof.triangles) {
            this.indexArray.emplaceBack(base + a, base + b, base + c);
            if (!walls) this.indexArray.emplaceBack(base + a, base + c, base + b);
        }
        segment.vertexLength += roof.vertices.length;
        segment.primitiveLength += triangles;
    }

    /**
     * An edged roof gives every triangle its own three corners, so the shader can tell how far a pixel is from each
     * edge of its triangle, and marks the triangle's edges that are the roof's outline: where it meets its walls (the
     * eaves) and its gables (the rakes) -- an edge of a roof face that no other roof face shares, or an edge of a gable
     * that a roof face shares. Ridges and hips, and the seams inside a face, are shared by two roof faces and stay
     * unmarked: their shading already tells them apart. Eaves and rakes over a wall between two pieces of the building
     * are seams too. As MapLibre Native's fork does.
     */
    private addEdgedRoof(roof: RoofMesh, walls: boolean, edge: EdgeContext): void {
        const key = (i: number) => {
            const v = roof.vertices[i];
            return `${Math.round(v.x * 1000)},${Math.round(v.y * 1000)},${Math.round(v.rise * 100)}`;
        };
        const edgeKey = (a: number, b: number) => {
            const ka = key(a), kb = key(b);
            return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        };
        const isGable = (t: [number, number, number]) => roof.vertices[t[0]].n[2] === 0;
        const aboveInsideWall = (a: number, b: number) => {
            const pa = roof.vertices[a], pb = roof.vertices[b];
            return edge.inside.some(([x0, y0, x1, y1]) => {
                const wx = x1 - x0, wy = y1 - y0, l = Math.hypot(wx, wy);
                if (l === 0) return false;
                const onWall = (p: {x: number; y: number}) => {
                    const t = ((p.x - x0) * wx + (p.y - y0) * wy) / l;
                    return Math.abs((p.x - x0) * wy - (p.y - y0) * wx) / l <= 0.5 && t >= -0.5 && t <= l + 0.5;
                };
                return onWall(pa) && onWall(pb);
            });
        };
        const uses = new Map<string, [number, number]>();   // per edge: roof faces, gables
        for (const t of roof.triangles) {
            for (let i = 0; i < 3; i++) {
                const k = edgeKey(t[(i + 1) % 3], t[(i + 2) % 3]);
                const u = uses.get(k) ?? uses.set(k, [0, 0]).get(k);
                u[isGable(t) ? 1 : 0]++;
            }
        }
        const count = roof.triangles.length * 3;
        const segment = this.segments.prepareSegment(count, this.layoutVertexArray, this.indexArray);
        let base = segment.vertexLength;
        for (const t of roof.triangles) {
            const gable = isGable(t);
            let outline = 0;
            for (let i = 0; i < 3; i++) {
                const a = t[(i + 1) % 3], b = t[(i + 2) % 3];
                const u = uses.get(edgeKey(a, b));
                if ((gable ? u[0] > 0 : u[0] === 1) && !aboveInsideWall(a, b)) outline |= 1 << i;
            }
            for (let i = 0; i < 3; i++) {
                const v = roof.vertices[t[i]];
                addVertex(this.layoutVertexArray, Math.round(v.x), Math.round(v.y), v.n[0], v.n[1], v.n[2], 1, 0, v.rise,
                    packRoofEdge(edge.width, i, outline));
            }
            this.indexArray.emplaceBack(base, base + 1, base + 2);
            if (!walls) this.indexArray.emplaceBack(base, base + 2, base + 1);
            base += 3;
        }
        segment.vertexLength += count;
        segment.primitiveLength += roof.triangles.length * (walls ? 1 : 2);
    }

    /**
     * Generates side faces for the supplied geometry. Assumes `geometry` to be a line string, like the output of {@link subdivideVertexLine}.
     * For rings, it is assumed that the first and last vertex of `geometry` are equal.
     */
    private _generateSideFaces(geometry: Point[], segmentReference: {segment: Segment}, edge?: EdgeContext): void {
        let edgeDistance = 0;
        const hasRoundedCorners = this.layers[0].layout.get('fill-extrusion-rounded-corner-distance') > 0;
        const wallNormals = hasRoundedCorners ? roundedWallNormals(geometry) : null;

        // The edge (`fill-extrusion-edge-width`): a corner is where the outline turns by more than 30 degrees, so a
        // curved wall drawn as many short segments gets no line at every segment; and where either wall at it stands
        // between two pieces of the building, it is a seam, not a corner.
        const edged = edge && edgeQuarters(edge.width) > 0;
        const closed = geometry.length > 2 && geometry[0].equals(geometry[geometry.length - 1]);
        const n = closed ? geometry.length - 1 : geometry.length;
        const isInside = (a: Point, b: Point) => edge.inside.some(([x0, y0, x1, y1]) => {
            if ((x0 === a.x && y0 === a.y && x1 === b.x && y1 === b.y) || (x0 === b.x && y0 === b.y && x1 === a.x && y1 === a.y)) return true;
            // A terrain-aligned ring is densified: its edges are pieces of the walls it was cut from, give or take
            // the rounding of the new points to whole tile units.
            if (!edge.terrainAligned) return false;
            const wx = x1 - x0, wy = y1 - y0, l = Math.hypot(wx, wy);
            if (l === 0) return false;
            const onWall = (p: Point) => {
                const t = ((p.x - x0) * wx + (p.y - y0) * wy) / l;
                return Math.abs((p.x - x0) * wy - (p.y - y0) * wx) / l <= 1 && t >= -0.5 && t <= l + 0.5;
            };
            return onWall(a) && onWall(b);
        });
        const isCorner = (i: number) => {
            if (!edged || n < 3) return false;
            const p = geometry[i % n], prev = geometry[(i + n - 1) % n], next = geometry[(i + 1) % n];
            const ix = p.x - prev.x, iy = p.y - prev.y, ox = next.x - p.x, oy = next.y - p.y;
            const lin = Math.hypot(ix, iy), lout = Math.hypot(ox, oy);
            return lin > 0 && lout > 0 && (ix * ox + iy * oy) / (lin * lout) < Math.cos(Math.PI / 6) &&
                !isInside(p, next) && !isInside(prev, p);
        };

        for (let p = 1; p < geometry.length; p++) {
            const p1 = geometry[p];
            const p2 = geometry[p - 1];

            if (isBoundaryEdge(p1, p2) || (wallNormals && !wallNormals[p])) {
                continue;
            }

            if (segmentReference.segment.vertexLength + 8 > SegmentVector.MAX_VERTEX_ARRAY_LENGTH) {
                segmentReference.segment = this.segments.prepareSegment(8, this.layoutVertexArray, this.indexArray);
            }

            const perp = p1.sub(p2)._perp()._unit();
            const {start, end} = wallNormals ? wallNormals[p] : {start: perp, end: perp};
            const dist = p2.dist(p1);
            if (edgeDistance + dist > 32768) edgeDistance = 0;

            const insideWall = edged && isInside(p2, p1);
            const code = edged ? packEdge(edge.width, insideWall, edge.piece, edge.roofed, isCorner(p), isCorner(p - 1)) : 0;

            addVertex(this.layoutVertexArray, p1.x, p1.y, end.x, end.y, 0, 0, edgeDistance, 0, code, 0, dist);
            addVertex(this.layoutVertexArray, p1.x, p1.y, end.x, end.y, 0, 1, edgeDistance, 0, code, 0, dist);

            edgeDistance += dist;

            addVertex(this.layoutVertexArray, p2.x, p2.y, start.x, start.y, 0, 0, edgeDistance, 0, code, dist, dist);
            addVertex(this.layoutVertexArray, p2.x, p2.y, start.x, start.y, 0, 1, edgeDistance, 0, code, dist, dist);

            const bottomRight = segmentReference.segment.vertexLength;

            // ┌──────┐
            // │ 0  1 │ Counter-clockwise winding order.
            // │      │ Triangle 1: 0 => 2 => 1
            // │ 2  3 │ Triangle 2: 1 => 2 => 3
            // └──────┘
            this.indexArray.emplaceBack(bottomRight, bottomRight + 2, bottomRight + 1);
            this.indexArray.emplaceBack(bottomRight + 1, bottomRight + 2, bottomRight + 3);

            segmentReference.segment.vertexLength += 4;
            segmentReference.segment.primitiveLength += 2;

            // A strip lying on the top just inside its edge, which the shader moves inward by the edge's width on the
            // screen: the edge of a flat top. Not under a shaped roof, which draws its own along its eaves, nor along a
            // seam between pieces. Wound both ways, as the top is seen only from above anyway.
            if (code && !edge.roofed && !insideWall) {
                const outer = packEdge(edge.width, false, edge.piece, false, false, false, 1);
                const inner = packEdge(edge.width, false, edge.piece, false, false, false, 2);
                addVertex(this.layoutVertexArray, p1.x, p1.y, end.x, end.y, 0, 1, 0, 0, outer);
                addVertex(this.layoutVertexArray, p1.x, p1.y, end.x, end.y, 0, 1, 0, 0, inner);
                addVertex(this.layoutVertexArray, p2.x, p2.y, start.x, start.y, 0, 1, 0, 0, outer);
                addVertex(this.layoutVertexArray, p2.x, p2.y, start.x, start.y, 0, 1, 0, 0, inner);
                const s = bottomRight + 4;
                this.indexArray.emplaceBack(s, s + 2, s + 1);
                this.indexArray.emplaceBack(s + 1, s + 2, s + 3);
                this.indexArray.emplaceBack(s, s + 1, s + 2);
                this.indexArray.emplaceBack(s + 1, s + 3, s + 2);
                segmentReference.segment.vertexLength += 4;
                segmentReference.segment.primitiveLength += 4;
            }
        }
    }
}

/**
 * Accumulates geometry to centroid. Geometry can be either a polygon ring, a line string or a closed line string.
 * In case of a polygon ring or line ring, the last vertex is ignored if it is the same as the first vertex.
 */
function accumulatePointsToCentroid(centroid: CentroidAccumulator, geometry: Point[]): void {
    for (let i = 0; i < geometry.length; i++) {
        const p = geometry[i];

        if (i === geometry.length - 1 && geometry[0].x === p.x && geometry[0].y === p.y) {
            continue;
        }

        centroid.x += p.x;
        centroid.y += p.y;
        centroid.sampleCount++;
    }
}

// The pieces' seams are worked out and used on the worker; the main thread draws what they made.
register('FillExtrusionBucket', FillExtrusionBucket, {omit: ['layers', 'features', 'insideWalls', 'pieces', 'capped', 'buildingCentroids', 'buildingBoxes', 'anchorsByKey']});
