in vec4 v_color;
in vec2 v_corners;
in vec2 v_top_bottom;
in vec3 v_bary;
in float v_outline;
in float v_edge_width;

void main() {
    // The edge (`fill-extrusion-edge-width`): how far this pixel is from the nearest edge, in pixels -- each distance
    // over its own screen-space rate -- darker within the width. Darker, not another colour: the edge of a sandstone
    // building is a darker sandstone.
    float edge = 0.0;
    if (v_edge_width < 0.0) {
        edge = 1.0;
    } else if (v_edge_width > 0.0) {
        float nearest = 1e6;
        if (v_outline > 0.0) {
            vec3 pixels = v_bary / max(fwidth(v_bary), vec3(1e-6));
            int edges = int(v_outline);
            if ((edges & 1) != 0) nearest = min(nearest, pixels.x);
            if ((edges & 2) != 0) nearest = min(nearest, pixels.y);
            if ((edges & 4) != 0) nearest = min(nearest, pixels.z);
        } else {
            vec2 c = v_corners / max(fwidth(v_corners), vec2(1e-6));
            vec2 tb = v_top_bottom / max(fwidth(v_top_bottom), vec2(1e-6));
            nearest = min(min(c.x, c.y), min(tb.x, tb.y));
        }
        edge = 1.0 - smoothstep(v_edge_width - 0.5, v_edge_width + 0.5, nearest);
    }
    fragColor = vec4(v_color.rgb * (1.0 - 0.15 * edge), v_color.a);

    #ifdef OVERDRAW_INSPECTOR
        fragColor = vec4(1.0);
    #endif
}
