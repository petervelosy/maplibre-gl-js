uniform vec3 u_lightcolor;
uniform lowp vec3 u_lightpos;
uniform lowp vec3 u_lightpos_globe;
uniform lowp float u_lightintensity;
uniform float u_vertical_gradient;
uniform vec2 u_fill_translate;
// The edge (`fill-extrusion-edge-width`): drawing-buffer pixels per CSS pixel. CSS pixels per clip unit are the
// prelude's u_units_to_pixels.
uniform float u_pixel_ratio;

layout(location = 0) in vec2 a_pos;
layout(location = 1) in ivec4 a_normal_ed;
// x: a roof vertex's rise above the walls' top, in centimetres (`fill-extrusion-roof-shape`); y: the edge (see
// `packEdge` and `packRoofEdge` in fill_extrusion_bucket.ts); z, w: along a wall and its length, in tile units.
layout(location = 2) in vec4 a_roof;

#ifdef TERRAIN3D
    layout(location = 3) in vec2 a_centroid;
#endif


out vec4 v_color;
// The edge: distances to the wall's corners (tile units; huge where there is no corner), to its top and its bottom
// (metres; huge for a wall standing on the ground), a roof triangle's barycentric coordinate and which of its edges are
// the roof's outline, and the width in drawing-buffer pixels: 0 none, -1 a top strip, which is all edge. Not `flat`
// (Safari), as each is the same at every corner of its triangle.
out vec2 v_corners;
out vec2 v_top_bottom;
out vec3 v_bary;
out float v_outline;
out float v_edge_width;

#pragma maplibre: define highp float base
#pragma maplibre: define highp float height

#pragma maplibre: define highp vec4 color
#pragma maplibre: define highp float opacity

void main() {
    #pragma maplibre: initialize highp float base
    #pragma maplibre: initialize highp float height
    #pragma maplibre: initialize highp vec4 color
    #pragma maplibre: initialize highp float opacity

    opacity = clamp(opacity, 0.0, 1.0);
    if (opacity <= 0.0) {
        gl_Position = vec4(-2.0, -2.0, -2.0, 1.0);
        return;
    }

    vec3 normal = vec3(a_normal_ed.xyz);

    // The vertical gradient describes the structure itself, so it keeps the extrusion's own
    // base and height before the terrain elevation is added to them below.
    float gradient_base = max(0.0, base);
    float gradient_height = max(0.0, height);

    // Raised by the terrain under the building's centroid, so its roof stays level on a slope. Its foot stands on the
    // ground under each of its own corners, with a basement below that, so no wall hangs in the air on the downhill
    // side however long it is; a part with a base of its own sits level on its building. A wall or a ruin
    // (`fill-extrusion-terrain-alignment: ground`, the centroid -32768) stands on the ground at every vertex, its top
    // following the slope too. As MapLibre Native's fork does. A feature reaching past its tile (the centroid -32767) is
    // raised by the elevation in the other coordinate, in half metres: the same for its pieces in every tile
    // (`TerrainAnchor`).
    #ifdef TERRAIN3D
        float ground = get_elevation(a_pos);
        float ele = a_centroid.x == -32768.0 ? ground
                  : a_centroid.x == -32767.0 ? a_centroid.y * 0.5
                  : get_elevation(a_centroid);
        base = base > 0.0 ? base + ele : ground - 10.0;
        height = max(0.0, height) + ele;
    #else
        base = max(0.0, base);
        height = max(0.0, height);
    #endif

    float t = float(a_normal_ed.x & 1);
    float elevation = t > 0.0 ? height + a_roof.x / 100.0 : base;
    vec2 posInTile = a_pos + u_fill_translate;

    // The edge, as MapLibre Native's fork draws it.
    int code = int(a_roof.y);
    v_corners = vec2(1e6);
    v_top_bottom = vec2(1e6);
    v_bary = vec3(1.0);
    v_outline = 0.0;
    v_edge_width = 0.0;
    bool strip = false;
    if (code >= 32768) {
        // A roof triangle's corner: its barycentric coordinate, and which of its edges are the roof's outline.
        int corner = code & 3;
        v_bary = corner == 0 ? vec3(1.0, 0.0, 0.0) : corner == 1 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
        v_outline = float((code >> 2) & 7);
        v_edge_width = v_outline > 0.0 ? float((code >> 5) & 15) * 0.25 * u_pixel_ratio : 0.0;
    } else if (code > 0) {
        float edgePoints = float((code >> 4) & 15) * 0.25;
        int stripSide = (code >> 9) & 3;
        if (stripSide > 0) {
            strip = true;
            v_edge_width = -1.0;
            if (stripSide == 2) {
                // Inward by the edge's width on the screen: a tile unit inward and along the wall, projected, says
                // how many points a unit is here. Along the wall bounds it where the top is seen edge-on.
                vec2 outward = normalize(vec2(a_normal_ed.xy));
                vec2 along = vec2(-outward.y, outward.x);
                vec4 here = u_projection_matrix * vec4(posInTile, elevation, 1.0);
                vec4 inward = u_projection_matrix * vec4(posInTile - outward, elevation, 1.0);
                vec4 aside = u_projection_matrix * vec4(posInTile + along, elevation, 1.0);
                vec2 s0 = here.xy / here.w * u_units_to_pixels;
                float pixelsPerUnit = max(length(inward.xy / inward.w * u_units_to_pixels - s0),
                                          0.2 * length(aside.xy / aside.w * u_units_to_pixels - s0));
                posInTile -= outward * (edgePoints / max(pixelsPerUnit, 1e-6));
            }
        } else {
            bool insideWall = (code & 8) != 0;
            bool piece = (code & 4) != 0;
            bool roofed = (code & 2) != 0;
            float along = a_roof.z, wallLength = a_roof.w;
            v_corners = vec2((code & 1) != 0 ? along : 1e6, (code & 256) != 0 ? wallLength - along : 1e6);
            // Under a shaped roof the wall's top is not the building's edge: across a gable it would draw a line at
            // the eaves. Only an extrusion that does not stand on the ground has a line along its bottom.
            v_top_bottom = vec2(roofed || insideWall ? 1e6 : (t > 0.0 ? 0.0 : height - base),
                                gradient_base > 0.0 && !piece ? elevation - base : 1e6);
            v_edge_width = edgePoints * u_pixel_ratio;
        }
    }

    #ifdef GLOBE
        vec3 spherePos = projectToSphereOffset(posInTile, a_pos);
        gl_Position = interpolateProjectionFor3D(posInTile, spherePos, elevation);
    #else
        gl_Position = u_projection_matrix * vec4(posInTile, elevation, 1.0);
    #endif

    // Relative luminance (how dark/bright is the surface color?)
    float colorvalue = color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;

    v_color = vec4(0.0, 0.0, 0.0, 1.0);

    // Add slight ambient lighting so no extrusions are totally black
    vec4 ambientlight = vec4(0.03, 0.03, 0.03, 1.0);
    color += ambientlight;

    // Calculate cos(theta), where theta is the angle between surface normal and diffuse light ray
    vec3 normalForLighting = strip ? vec3(0.0, 0.0, 1.0) : normal / 16384.0;
    float directional = clamp(dot(normalForLighting, u_lightpos), 0.0, 1.0);

    #ifdef GLOBE
        mat3 rotMatrix = globeGetRotationMatrix(globeTileOrigin() + spherePos);
        normalForLighting = rotMatrix * normalForLighting;
        // Interpolate dot product result instead of normals and light direction
        directional = mix(directional, clamp(dot(normalForLighting, u_lightpos_globe), 0.0, 1.0), u_projection_transition);
    #endif

    // Adjust directional so that
    // the range of values for highlight/shading is narrower
    // with lower light intensity
    // and with lighter/brighter surface colors
    directional = mix((1.0 - u_lightintensity), max((1.0 - colorvalue + u_lightintensity), 1.0), directional);

    // Add gradient along z axis of side surfaces
    if (normal.z == 0.0 && !strip) {
        // This avoids another branching statement, but multiplies by a constant of 0.84 if no vertical gradient,
        // and otherwise calculates the gradient based on base + height
        directional *= (
            (1.0 - u_vertical_gradient) +
            (u_vertical_gradient * clamp((t + gradient_base) * pow(gradient_height / 150.0, 0.5), mix(0.7, 0.98, 1.0 - u_lightintensity), 1.0)));
    }

    // Assign final color based on surface + ambient light color, diffuse light directional, and light color
    // with lower bounds adjusted to hue of light
    // so that shading is tinted with the complementary (opposite) color to the light color
    v_color.r += clamp(color.r * directional * u_lightcolor.r, mix(0.0, 0.3, 1.0 - u_lightcolor.r), 1.0);
    v_color.g += clamp(color.g * directional * u_lightcolor.g, mix(0.0, 0.3, 1.0 - u_lightcolor.g), 1.0);
    v_color.b += clamp(color.b * directional * u_lightcolor.b, mix(0.0, 0.3, 1.0 - u_lightcolor.b), 1.0);
    v_color *= opacity;
}
