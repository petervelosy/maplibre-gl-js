import Point from '@mapbox/point-geometry';
import {clipGeometry} from '../symbol/clip_line.ts';

import type {CanonicalTileID} from '../tile/tile_id.ts';
import type {VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike} from '@maplibre/vt-pbf';

class VectorTileFeatureOverzoomed implements VectorTileFeatureLike {
    pointsArray: Point[][];
    type: VectorTileFeatureLike['type'];
    properties: VectorTileFeatureLike['properties'];
    id: VectorTileFeatureLike['id'];
    extent: VectorTileFeatureLike['extent'];

    constructor(
        type: VectorTileFeatureLike['type'],
        geometry: Point[][],
        properties: VectorTileFeatureLike['properties'],
        id: VectorTileFeatureLike['id'],
        extent: VectorTileFeatureLike['extent']
    ) {
        this.type = type;
        this.properties = properties ? properties : {};
        this.extent = extent;
        this.pointsArray = geometry;
        this.id = id;
    }

    loadGeometry(): Point[][] {
        // Clone the geometry and ensure all points are Point instances
        return this.pointsArray.map(ring =>
            ring.map(point => new Point(point.x, point.y))
        );
    }
}

class VectorTileLayerOverzoomed implements VectorTileLayerLike {
    private _myFeatures: VectorTileFeatureOverzoomed[];
    name: string;
    extent: number;
    version: number = 2;
    length: number;

    constructor(features: VectorTileFeatureOverzoomed[], layerName: string, extent: number) {
        this._myFeatures = features;
        this.name = layerName;
        this.length = features.length;
        this.extent = extent;
    }

    feature(i: number): VectorTileFeatureLike {
        return this._myFeatures[i];
    }
}

export class VectorTileOverzoomed implements VectorTileLike {
    layers: Record<string, VectorTileLayerLike> = {};

    addLayer(layer: VectorTileLayerOverzoomed): void {
        this.layers[layer.name] = layer;
    }
}

function boundingBox(geometry: Point[][]): [number, number, number, number] {
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const ring of geometry) {
        for (const p of ring) {
            if (p.x < box[0]) box[0] = p.x;
            if (p.y < box[1]) box[1] = p.y;
            if (p.x > box[2]) box[2] = p.x;
            if (p.y > box[3]) box[3] = p.y;
        }
    }
    return box;
}

/**
 * This function slices a source tile layer into an overzoomed tile layer for a target tile ID.
 * The geometry is clipped to the target tile plus a buffer of at least 128 units, which is 16 pixels on a 512 pixel tile with the default extent of 4096.
 * The buffer grows with the extent, so that tiles with a larger extent keep this size on screen, otherwise the edges created by the clipping show up in line layers.
 *
 * With `keepPolygonsWhole`, a polygon that reaches into the target tile is kept whole instead, as long as its coordinates
 * fit the 16 bits a bucket holds them in (`loadGeometry`), and clipped as before only beyond that. This is for layers drawn
 * as fill-extrusion: a building's roof is built from its footprint (`buildRoof`), and a footprint clipped at a tile edge
 * got a roof of its own on each piece, crossing one another (way/236145110 in Ólafsvík, three gabled roofs over one
 * house at z18). Their tiles keep footprints whole across tile edges for this reason, and the slicing must not undo
 * it. Nothing else is extruded, and a fill is clipped to the tile when it is drawn, so a whole polygon draws the same.
 * @param sourceLayer - the source tile layer to slice
 * @param maxZoomTileID - the maximum zoom tile ID
 * @param targetTileID - the target tile ID
 * @param keepPolygonsWhole - keep polygons unclipped where their coordinates allow
 * @returns - the overzoomed tile layer
 */
export function sliceVectorTileLayer(sourceLayer: VectorTileLayerLike, maxZoomTileID: CanonicalTileID, targetTileID: CanonicalTileID, keepPolygonsWhole = false): VectorTileLayerOverzoomed {
    const {extent} = sourceLayer;
    const dz = targetTileID.z - maxZoomTileID.z;
    const scale = Math.pow(2, dz);
    
    // Calculate the target tile's position within the source tile in target coordinate space
    // This ensures all tiles share the same coordinate system
    const offsetX = (targetTileID.x - maxZoomTileID.x * scale) * extent;
    const offsetY = (targetTileID.y - maxZoomTileID.y * scale) * extent;

    const featureWrappers: VectorTileFeatureOverzoomed[] = [];
    for (let index = 0; index < sourceLayer.length; index++) {
        const feature: VectorTileFeatureLike = sourceLayer.feature(index);
        let geometry = feature.loadGeometry();
        
        // Transform all coordinates to target tile space
        for (const ring of geometry) {
            for (const point of ring) {
                point.x = point.x * scale - offsetX;
                point.y = point.y * scale - offsetY;
            }
        }
        
        const buffer = Math.max(128, Math.round(128 * extent / 4096));
        if (keepPolygonsWhole && feature.type === 3) {
            const box = boundingBox(geometry);
            if (box[2] < -buffer || box[3] < -buffer || box[0] > extent + buffer || box[1] > extent + buffer) continue;
            // loadGeometry scales to EXTENT (8192) and clamps to 16 bits.
            const limit = Math.floor(32767 * extent / 8192);
            if (box[0] < -limit || box[1] < -limit || box[2] > limit || box[3] > limit) {
                geometry = clipGeometry(geometry, feature.type, -buffer, -buffer, extent + buffer, extent + buffer);
            }
        } else {
            geometry = clipGeometry(geometry, feature.type, -buffer, -buffer, extent + buffer, extent + buffer);
        }
        if (geometry.length === 0) {
            continue;
        }
        
        featureWrappers.push(new VectorTileFeatureOverzoomed(
            feature.type,
            geometry,
            feature.properties,
            feature.id,
            extent
        ));
    }
    return new VectorTileLayerOverzoomed(featureWrappers, sourceLayer.name, extent);
}