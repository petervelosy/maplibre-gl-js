in vec2 v_width2;
in vec2 v_normal;
in float v_gamma_scale;
in float v_surface_visibility;
in vec2 v_tile_pos;
#ifdef LINE_BAND
in vec2 v_band;
in float v_band_outside;
#endif
#ifdef GLOBE
in float v_depth;
#endif
#ifdef LINE_LOCAL_MINZOOM
in highp vec2 v_local_zoom;
#endif

#pragma maplibre: define highp vec4 color
#pragma maplibre: define lowp float blur
#pragma maplibre: define lowp float opacity

void main() {
    #pragma maplibre: initialize highp vec4 color
    #pragma maplibre: initialize lowp float blur
    #pragma maplibre: initialize lowp float opacity

    clipAntimeridian();

    // line-terrain-alignment: surface, unclipped by the stencil: the tile's own square only (its extent is 8192).
    if (v_tile_pos.x < 0.0 || v_tile_pos.y < 0.0 || v_tile_pos.x >= 8192.0 || v_tile_pos.y >= 8192.0) discard;

    // Calculate the distance of the pixel from the line in pixels.
    float dist = length(v_normal) * v_width2.s;

    // Calculate the antialiasing fade factor. This is either when fading in
    // the line in case of an offset line (v_width2.t) or when fading out
    // (v_width2.s)
    float blur2 = (blur + 1.0 / u_device_pixel_ratio) * v_gamma_scale;
    float alpha = clamp(min(dist - (v_width2.t - blur2), v_width2.s - dist) / blur2, 0.0, 1.0);

    #ifdef LINE_BAND
    // line-band-count: only this line's band, hard at its edges, so that the bands of a bundle meet without a seam.
    // The distance across the line is the normal's length, signed by its side: across a straight piece and through
    // the pie slices of a join the normal's x is 0 and its y runs from -1 to 1 edge to edge; in a round cap, and the
    // round join of a sharp corner, which is two caps, its x runs from 0 to 1 along the line, so its length is the
    // distance from the cap's centre, and the band runs round the cap at its own distance from the centre.
    float across = v_normal.y > 0.0 ? -dist : dist;
    // A cap of a round join is all outside the turn, whichever side of the line it is on: the half of it on the inside
    // reaches past the corner, over the outside of the other cap -- the whole cap, at a hairpin -- and wherever it is
    // truly inside the turn, the line after the corner is drawn over it.
    if (v_normal.x > 0.0 && v_band_outside > 0.5) across = v_band_outside < 1.5 ? -dist : dist;
    if (across < v_band.x || across >= v_band.y) discard;
    // Caps are drawn in a pass of their own, under the lines (draw_line.ts): where two lines of a bundle meet at a
    // corner, the cap of one reaches into the other's bands on the inside of the turn, and the other, whose bands
    // are right there, has to win. Outside the turn the caps of both agree.
    #ifdef LINE_BAND_CAPS
    if (v_normal.x == 0.0) discard;
    #else
    if (v_normal.x > 0.0) discard;
    #endif
    alpha = clamp((v_width2.s - dist) / blur2, 0.0, 1.0);
    #endif

    #ifdef LINE_LOCAL_MINZOOM
    // line-local-minzoom: the local zoom of this pixel of the line, the map's zoom less one for each doubling of its
    // depth beyond the centre's (as symbol-local-minzoom's, placement.ts localZoomAt), against the line's minimum. The
    // line fades in over the half zoom below its minimum, a band about a sixth of the screen high at a pitch of 60
    // degrees: narrower, and the edge reads as a line drawn across the map that moves as the camera does.
    alpha *= clamp(1.0 + 2.0 * (v_local_zoom.x - log2(max(v_local_zoom.y, 1.0e-6))), 0.0, 1.0);
    #endif

    fragColor = color * (alpha * opacity * v_surface_visibility);

    #ifdef GLOBE
    if (v_depth > 1.0) {
        // Hides lines that are visible on the backfacing side of the globe.
        // This is needed, because some hardware seems to apply glDepthRange first and then apply clipping, which is the wrong order.
        // Other layers fix this by using backface culling, but the line layer's geometry (actually drawn as polygons) is complex and partly resolved in the shader,
        // so we can't easily ensure that all triangles have the proper winding order in the vertex buffer creation step.
        // Thus we render line geometry without face culling, and clip the lines manually here.
        discard;
    }
    #endif

#ifdef OVERDRAW_INSPECTOR
    fragColor = vec4(1.0);
#endif
}
