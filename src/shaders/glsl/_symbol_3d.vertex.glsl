// The Basilical fork's symbols in 3D, as MapLibre Native's fork draws them (its symbolShaderPrelude), shared by the
// symbol vertex shaders, which it is put in front of (shaders.ts).

// `symbol-occlusion-opacity` below 1: the layer is drawn twice, first faintly over everything (u_occlusion_fade is the
// opacity), then at full strength (1) where nothing nearer stands in front of it, tested against the depth the 3D
// layers wrote into the same depth buffer (draw_symbol.ts).
uniform bool u_occlusion;
uniform highp float u_occlusion_fade;
// `symbol-z-lift` in metres per unit of the symbol's clip-space depth (symbolLiftMetresPerDepth in symbol_elevation.ts).
uniform highp float u_z_lift;

// `symbol-z-lift`: how much higher than its own height (`symbol-z-offset`) a point symbol stands, in metres, as a length
// on the screen at the depth of the ground under its anchor, so that a stem is as long on the screen wherever it is. A
// stem reaches up the whole way; its foot and the stem's bottom row stay at the base (STEM in symbol_bucket.ts).
highp float symbolZLift(highp vec2 pos, highp float ground, highp float stem) {
    if (u_z_lift <= 0.0 || (stem > 1.5 && stem < 2.5) || stem > 3.5) {
        return 0.0;
    }
    return u_z_lift * max(projectTileWithElevation(pos, ground).w, 0.0);
}

// Depths below are in 0..1, as the native fork's are (Metal's clip space), so that its constants hold: GL's -1..1
// is turned into that and back.
highp float symbolDepth01(highp vec4 clip) {
    return clip.z / clip.w * 0.5 + 0.5;
}

// The depth a symbol is drawn at, for `symbol-occlusion-opacity`: its anchor's (lifted to where it stands), so
// anything nearer -- a building in front of it -- hides it, while what is behind it does not. The part of a label
// that hangs below its anchor on screen lies over the ground in front of the anchor, and would sink into it: there
// the depth is that of the plane of the anchor at that pixel, whichever is nearer. A hair nearer still, so a pin
// does not fight the roof or the street it stands on. The matrix is the one the 3D layers are drawn with, so the
// depth is comparable with theirs.
highp vec4 symbolInDepth(highp vec4 position, highp vec4 anchor, highp float z0) {
    if (anchor.w <= 0.0 || position.w <= 0.0) {
        return position;
    }
    highp float depth = symbolDepth01(anchor);
    // The point of the anchor's plane (z = z0, tile units) that projects to this vertex: two linear equations.
    highp vec2 p = position.xy / position.w;
    highp mat4 m = u_projection_matrix;
    highp vec4 r0 = vec4(m[0][0], m[1][0], m[2][0], m[3][0]);
    highp vec4 r1 = vec4(m[0][1], m[1][1], m[2][1], m[3][1]);
    highp vec4 r3 = vec4(m[0][3], m[1][3], m[2][3], m[3][3]);
    highp vec4 a = r0 - p.x * r3;
    highp vec4 b = r1 - p.y * r3;
    highp float c1 = -(a.z * z0 + a.w);
    highp float c2 = -(b.z * z0 + b.w);
    highp float det = a.x * b.y - a.y * b.x;
    if (abs(det) > 1e-12) {
        highp vec4 q = m * vec4((c1 * b.y - a.y * c2) / det, (a.x * c2 - c1 * b.x) / det, z0, 1.0);
        if (q.w > 0.0) {
            depth = min(depth, symbolDepth01(q));
        }
    }
    depth = clamp(depth - 2e-4, 0.0, 0.9999);
    return vec4(position.xy, (depth * 2.0 - 1.0) * position.w, position.w);
}

// Where a symbol drawn at `position` takes its place among the 3D layers: `pos` is its anchor in the tile, `ground`
// the height of the ground under it and `lift` its own height above that (`symbol-z-offset`, metres). Tested for depth
// a little above where it stands: a pin on a roof is above its own building's roof, and a roof whose height was
// guessed, or a dome mapped as a taller part, rises over the anchor; one in the street must not fight the pavement.
// What stands in front of it still hides that point. Only layers that ask for it (u_occlusion) test depth at all.
highp vec4 symbolStandInDepth(highp vec4 position, highp vec2 pos, highp float ground, highp float lift) {
    if (!u_occlusion) {
        return position;
    }
    highp float clearance = lift > 0.0 ? 15.0 : 3.0;
    highp float height = ground + lift + clearance;
    return symbolInDepth(position, projectTileWithElevation(pos, height), height);
}

// `symbol-stem-base` (the second half of a_height_offset, STEM in symbol_bucket.ts). The stem and its foot are tested
// for depth where they really are, not a little above the anchor as a pin is (`symbolStandInDepth`): the stem along
// its length, the foot at the base (2 m up, clear of its own roof). Tested that way round, a stem showed in front of
// the building it stood behind, and a ball in front of the taller part of the house before it.
//
// The symbol and its text are never hidden by a building: a card or plate cut by a wall is unreadable, and only looks
// broken. They take the depth of the top of their stem squeezed into the front thousandth of the range, in front of
// everything else but in the same order among themselves, so the nearer of two cards covers the other, as two cards on
// the same screen would, and a stem behind a card goes behind it. The style stands them high enough that nothing they
// are drawn over reaches up through them.
highp vec4 symbolStandOnStem(highp vec4 position, highp vec2 pos, highp float ground, highp float height, highp float stem) {
    if (stem < 0.5 || !u_occlusion) {
        return symbolStandInDepth(position, pos, ground, height);
    }
    bool foot = stem > 1.5 && stem < 2.5;
    highp vec4 at = projectTileWithElevation(pos, ground + height + (foot ? 2.0 : 0.0));
    if (position.w <= 0.0 || at.w <= 0.0) {
        return position;
    }
    highp float depth = clamp(symbolDepth01(at) - 1e-5, 0.0, 0.9999);
    if (stem < 1.5) {
        depth *= 1e-3;
    }
    return vec4(position.xy, (depth * 2.0 - 1.0) * position.w, position.w);
}

// `symbol-local-scale` and `symbol-local-scale-range` (the Basilical fork): the factor, the start and the end of the
// range, in zooms below the map's (symbol_local_scale.ts). A factor of 1 leaves every symbol at its size.
uniform highp vec3 u_local_scale;

// The factor a symbol at clip depth `w` is drawn at: 1 nearer than the start, the factor beyond the end, eased
// between (smoothstep, so its growth has no kink). log2(w / the centre's w) is the map's zoom less the symbol's local
// zoom. The same function as localScaleAt in symbol_local_scale.ts, which placement sizes the boxes by.
highp float symbolLocalScale(highp float w) {
    if (u_local_scale.x >= 1.0 || w <= 0.0) {
        return 1.0;
    }
    return mix(1.0, u_local_scale.x, smoothstep(u_local_scale.y, u_local_scale.z, log2(w / u_camera_to_center_distance)));
}
