// floor(127 / 2) == 63.0
// the maximum allowed miter limit is 2.0 at the moment. the extrude normal is
// stored in a byte (-128..127). we scale regular normals up to length 63, but
// there are also "special" normals that have a bigger length (of up to 126 in
// this case).
// #define scale 63.0
#define scale 0.015873016

layout(location = 0) in ivec2 a_pos_normal;
layout(location = 1) in uvec4 a_data;
layout(location = 2) in vec2 a_offset_normal;

uniform vec2 u_translation;
uniform mediump float u_ratio;
out vec2 v_normal;
out vec2 v_width2;
out float v_gamma_scale;
out highp float v_linesofar;
// line-terrain-alignment: surface. 0 where the terrain hides the line.
out float v_surface_visibility;
// line-terrain-alignment: surface. The point's place in its tile, where the fragment shader clips the line.
out vec2 v_tile_pos;
#ifdef LINE_BAND
// line-band-count: the edges of the band this line colours, in pixels across the line from its centre, positive to the
// side line-offset moves to. An edge at the line's own edge is left open, so that the edge is antialiased as a line's.
out vec2 v_band;
// In a round join, which side is outside the turn: 1 the side whose normal points up, 2 the other, 0 at an end.
out float v_band_outside;
#endif
#ifdef GLOBE
out float v_depth;
#endif
#ifdef LINE_LOCAL_MINZOOM
// line-local-minzoom (the Basilical fork): the map's zoom at the centre of the screen.
uniform highp float u_zoom;
// The line's local minimum zoom less the map's zoom and log2 of the camera's distance to the centre (x), and the
// point's depth along the view, its clip w (y), from which the fragment shader works out its local zoom: w is
// interpolated exactly across a triangle, its logarithm would not be.
out highp vec2 v_local_zoom;
#pragma maplibre: define mediump float local_minzoom
#endif

#pragma maplibre: define highp vec4 color
#pragma maplibre: define lowp float blur
#pragma maplibre: define lowp float opacity
#pragma maplibre: define mediump float gapwidth
#pragma maplibre: define lowp float offset
#pragma maplibre: define mediump float width
#pragma maplibre: define mediump float band_count
#pragma maplibre: define mediump float band_offset

void main() {
    #pragma maplibre: initialize highp vec4 color
    #pragma maplibre: initialize lowp float blur
    #pragma maplibre: initialize lowp float opacity
    #pragma maplibre: initialize mediump float gapwidth
    #pragma maplibre: initialize lowp float offset
    #pragma maplibre: initialize mediump float width
    #pragma maplibre: initialize mediump float band_count
    #pragma maplibre: initialize mediump float band_offset
    #ifdef LINE_LOCAL_MINZOOM
    #pragma maplibre: initialize mediump float local_minzoom
    #endif

    // Move vertex outside clip space to discard triangle when opacity is negligible
    if (opacity < 0.01) {
        gl_Position = vec4(-2.0, -2.0, -2.0, 1.0);
        return;
    }

    // the distance over which the line edge fades out.
    // Retina devices need a smaller distance to avoid aliasing.
    float ANTIALIASING = 1.0 / u_device_pixel_ratio / 2.0;

    vec2 a_extrude = vec2(ivec2(a_data.xy) - 128);

    v_linesofar = float((a_data.z >> 2u) + a_data.w * 64u) * 2.0;

    vec2 pos = vec2(a_pos_normal >> 1);

    // x is 1 if it's a round cap, 0 otherwise
    // y is 1 if the normal points up, and -1 if it points down
    // We store these in the least significant bit of a_pos_normal
    mediump vec2 normal = vec2(a_pos_normal & 1);
    normal.y = normal.y * 2.0 - 1.0;
    v_normal = normal;

    // these transformations used to be applied in the JS and native code bases.
    // moved them into the shader for clarity and simplicity.
    gapwidth = gapwidth / 2.0;
    float halfwidth = width / 2.0;
    offset = -1.0 * offset;

    float inset = gapwidth + (gapwidth > 0.0 ? ANTIALIASING : 0.0);
    float outset = gapwidth + halfwidth * (gapwidth > 0.0 ? 2.0 : 1.0) + (halfwidth == 0.0 ? 0.0 : ANTIALIASING);
    #ifdef LINE_BAND_RING
    // The lines of a bundle are drawn ring by ring, from the bands farthest from their centre in, and this pass draws
    // only its ring (draw_line.ts).
    if (floor(abs(band_offset)) != LINE_BAND_RING) {
        gl_Position = vec4(-2.0, -2.0, -2.0, 1.0);
        return;
    }
    #endif
    #ifdef LINE_BAND
    // A band of a bundle: the line is drawn on its centreline, as wide as the bundle, and the fragment shader keeps
    // its band. Its edge fades outwards, over a whole pixel past the width rather than half a pixel either side of it,
    // so that a band drawn just wide enough for itself next to another band fades over that band and not over the
    // map between them.
    float bandWidth = width / max(band_count, 1.0);
    float bandFrom = (band_offset - 0.5) * bandWidth;
    float bandTo = (band_offset + 0.5) * bandWidth;
    v_band = vec2(bandFrom <= -halfwidth + 0.01 ? -1.0e6 : bandFrom, bandTo >= halfwidth - 0.01 ? 1.0e6 : bandTo);
    v_band_outside = float(a_data.z & 3u);
    gapwidth = 0.0;
    inset = 0.0;
    offset = 0.0;
    outset = halfwidth + 2.0 * ANTIALIASING;
    #endif

    // Scale the extrusion vector down to a normal and then up by the line width
    // of this vertex.
    mediump vec2 dist = outset * a_extrude * scale;

    // Calculate the offset when drawing a line that is to the side of the actual line.
    // a_offset_normal is where the corner of the offset line belongs: the same normal as the extrude
    // for a plain vertex, the miter vector of the join for every vertex of a join.
    mediump vec2 offset2 = offset * a_offset_normal * scale * normal.y;

    float adjustedThickness = projectLineThickness(pos.y);
    vec4 projected_no_extrude = projectTile(pos + offset2 / u_ratio * adjustedThickness + u_translation);
    vec4 projected_with_extrude = projectTile(pos + offset2 / u_ratio * adjustedThickness + u_translation + dist / u_ratio * adjustedThickness);
    gl_Position = projected_with_extrude;
    #ifdef GLOBE
    v_depth = gl_Position.z / gl_Position.w;
    #endif
    v_surface_visibility = 1.0;
    v_tile_pos = vec2(4096.0);

    // calculate how much the perspective view squishes or stretches the extrude
    // Nested #ifdef: the shader minifier keeps the line break after #ifdef, #else and #endif only.
    #ifdef TERRAIN3D
    #ifdef LINE_SURFACE
        // line-terrain-alignment: surface, as MapLibre Native's fork draws it. The point stands on the ground under
        // it, and the line is as wide on the screen as its width says, whichever way the ground faces: drawn into the
        // drape instead, a line across a steep slope was stretched up the slope with the image.
        vec2 at = pos + u_translation;
        float ele = get_elevation(at);
        vec4 centre = projectTileWithElevation(at, ele);
        vec2 centreNDC = centre.xy / centre.w;
        // The line's direction on the ground, at right angles to its normal (the same for both its sides), and
        // where a step of a pixel's length along it and along the tile's axes goes on the screen.
        vec2 lineNormal = a_extrude * normal.y;
        float normalLength = length(lineNormal);
        vec2 along = normalLength > 0.0 ? vec2(-lineNormal.y, lineNormal.x) / normalLength : vec2(0.0);
        vec4 a1 = projectTileWithElevation(at + along / u_ratio, ele);
        vec4 x1 = projectTileWithElevation(at + vec2(1.0, 0.0) / u_ratio, ele);
        vec4 y1 = projectTileWithElevation(at + vec2(0.0, 1.0) / u_ratio, ele);
        vec2 screenAlong = (a1.xy / a1.w - centreNDC) * u_units_to_pixels;
        vec2 sx = (x1.xy / x1.w - centreNDC) * u_units_to_pixels;
        vec2 sy = (y1.xy / y1.w - centreNDC) * u_units_to_pixels;
        float screenLength = length(screenAlong);
        // The normal on the screen, on the same side of the line as on the ground: the screen mirrors the ground
        // where the view does, and the tile's axes on the screen tell which way round it is, so the lanes of
        // line-offset keep their order.
        float handed = (sx.x * sy.y - sx.y * sy.x) < 0.0 ? -1.0 : 1.0;
        vec2 screenNormal = screenLength > 0.0 ? vec2(screenAlong.y, -screenAlong.x) / screenLength * handed : vec2(0.0);
        // The width and line-offset in pixels, as long as the extrusion is (longer than 1 at a mitred join).
        float extrusion = length(a_extrude * scale);
        vec2 extrudePixels = screenNormal * normal.y * outset * extrusion + screenNormal * offset * extrusion;
        gl_Position = centre + vec4(extrudePixels / u_units_to_pixels * centre.w, 0.0, 0.0);
        v_gamma_scale = 1.0;
        // Hidden where the terrain is in front of it, tested with a little room in depth: the mesh between its
        // vertices is not quite the DEM the line is lifted from, so tested at the ground itself it flickered as the
        // map moved. The room is the depth of the point six pixels' height above it on the screen, 30 to 200 m.
        vec4 metreUp = projectTileWithElevation(at, ele + 1.0);
        float pixelsPerMetre = length((metreUp.xy / metreUp.w - centreNDC) * u_units_to_pixels);
        float clearance = clamp(6.0 / max(pixelsPerMetre, 0.03), 30.0, 200.0);
        vec4 lifted = projectTileWithElevation(at, ele + clearance);
        v_surface_visibility = depthOpacity(vec3(centreNDC, lifted.z / lifted.w));
        // Both sides of the line share their point's place, so a piece is clipped where its middle leaves the tile.
        v_tile_pos = at;
    #else
        v_gamma_scale = 1.0; // not needed, because this is done automatically via the mesh
    #endif
    #else
        float extrude_length_without_perspective = length(dist);
        float extrude_length_with_perspective = length((projected_with_extrude.xy - projected_no_extrude.xy) / projected_with_extrude.w * u_units_to_pixels);
        v_gamma_scale = extrude_length_without_perspective / extrude_length_with_perspective;
    #endif

    #ifdef LINE_LOCAL_MINZOOM
    // The depth of the point as drawn: on the terrain with line-terrain-alignment: surface.
    v_local_zoom = vec2(u_zoom + log2(u_camera_to_center_distance) - local_minzoom, gl_Position.w);
    #endif

    v_width2 = vec2(outset, inset);
}
