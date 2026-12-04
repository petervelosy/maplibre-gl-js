uniform sampler2D u_texture;
uniform vec4 u_fog_color;
uniform vec4 u_horizon_color;
uniform float u_fog_ground_blend;
uniform float u_fog_ground_blend_opacity;
uniform float u_horizon_fog_blend;
uniform bool u_is_globe_mode;

// The ground's own light (`terrain` `shadow-color` and `highlight-color`, lit by the style's `light`): the DEM, as the
// vertex prelude declares it, and the size of one of its pixels on the ground, in metres.
uniform sampler2D u_terrain;
layout(std140) uniform TerrainUBO {
    highp mat4 u_terrain_matrix;
    highp vec4 u_terrain_unpack;
    highp float u_terrain_dim;
    highp float u_terrain_exaggeration;
};
uniform highp float u_dem_pixel_size;
uniform vec3 u_lightpos;
uniform float u_lightintensity;
uniform vec3 u_lightcolor;
uniform vec4 u_shadow_color;
uniform vec4 u_highlight_color;

in vec2 v_texture_pos;
in float v_fog_depth;
in highp vec2 v_dem_pos;

const float gamma = 2.2;

vec4 gammaToLinear(vec4 color) {
    return pow(color, vec4(gamma));
}

vec4 linearToGamma(vec4 color) {
    return pow(color, vec4(1.0 / gamma));
}

highp float dem_elevation(ivec2 pos) {
    highp vec4 rgb = (texelFetch(u_terrain, clamp(pos, ivec2(0), textureSize(u_terrain, 0) - 1), 0) * 255.0) * u_terrain_unpack;
    return rgb.r + rgb.g + rgb.b - u_terrain_unpack.a;
}

// The rise across one DEM pixel to the east and to the south at the pixel `corner` (0-3: the four around the fragment)
// of the 4x4 block `h` around them, by a Sobel filter, as the hillshade layer measures it (hillshade_prepare): it
// smooths across the slope as well, so a survey's noise of a few centimetres a metre on level sand or water does not
// show as ripples, as plain central differences let it at Mont-Saint-Michel. The DEM's 2 pixel border, filled from the
// neighbouring tiles, gives the pixels at a tile's edge their neighbours.
highp vec2 dem_slope(highp float h[16], int corner) {
    int c = 5 + corner % 2 + 4 * (corner / 2);
    return vec2(h[c - 3] + 2.0 * h[c + 1] + h[c + 5] - h[c - 5] - 2.0 * h[c - 1] - h[c + 3],
                h[c + 3] + 2.0 * h[c + 4] + h[c + 5] - h[c - 5] - 2.0 * h[c - 4] - h[c - 3]) / 8.0;
}

// The draped map, lit by the surface under this fragment. The surface's direction is taken from the DEM at its full
// resolution, not from the mesh: the mesh has 128 cells a tile, a fourth of a 512 px DEM tile's pixels, and it is
// overscaled past the DEM's zoom too. The slopes of the four pixels around the fragment are interpolated, so the light
// changes smoothly from one DEM pixel to the next instead of in steps.
vec4 light_surface(vec4 color) {
    ivec2 i = ivec2(floor(v_dem_pos));
    highp vec2 f = fract(v_dem_pos);
    highp float h[16];
    for (int y = 0; y < 4; y++) {
        for (int x = 0; x < 4; x++) {
            h[x + 4 * y] = dem_elevation(i + ivec2(x - 1, y - 1));
        }
    }
    highp vec2 rise = mix(mix(dem_slope(h, 0), dem_slope(h, 1), f.x), mix(dem_slope(h, 2), dem_slope(h, 3), f.x), f.y);
    // Tile coordinates, as the light's: x east, y south, z up.
    vec3 normal = normalize(vec3(-rise * u_terrain_exaggeration / u_dem_pixel_size, 1.0));
    vec3 light = normalize(u_lightpos);
    // The sun on the surface (Lambert) and the sky's light, which a face gets less of the more it is turned from the
    // zenith: a face turned away from the sun is not black, and a gully is darker than the slopes around it. The light's
    // intensity weighs the sun against the sky, as it weighs the extrusions' shading.
    float k = u_lightintensity;
    float lit = mix(0.5 + 0.5 * normal.z, max(dot(normal, light), 0.0), k);
    // Measured from level ground, so level ground keeps the map's own colour, as on the flat map under the hillshade.
    // Shading reaches its full strength on a wall turned from the sun, lighting on a face turned to it: with the
    // default light (30 degrees from the zenith, intensity 0.5) a face turned to the sun is only 4% brighter than level
    // ground, and the highlight colour would never show.
    float level = mix(1.0, max(light.z, 0.0), k);
    float facing = mix(0.5 + 0.5 * light.z, 1.0, k);
    float wall = 0.5 * (1.0 - k);
    float shade = lit < level ? (lit - level) / max(level - wall, 0.01) : (lit - level) / max(facing - level, 0.01);
    // Darker than level ground towards the shadow colour, brighter towards the highlight colour in the light's colour,
    // each as strong as its alpha: as the hillshade layer is laid over the land on the flat map. The colours are
    // premultiplied.
    vec4 tone = shade < 0.0 ? u_shadow_color : vec4(u_highlight_color.rgb * u_lightcolor, u_highlight_color.a);
    return vec4(mix(color.rgb, tone.rgb / max(tone.a, 0.001) * color.a, min(abs(shade), 1.0) * tone.a), color.a);
}

void main() {
    vec4 surface_color = texture(u_texture, vec2(v_texture_pos.x, 1.0 - v_texture_pos.y));
    if (u_shadow_color.a + u_highlight_color.a > 0.0) {
        surface_color = light_surface(surface_color);
    }

    // Skip fog blending in globe mode or when fog opacity is zero
    if (!u_is_globe_mode && u_fog_ground_blend_opacity > 0.0 && v_fog_depth > u_fog_ground_blend) {
        vec4 surface_color_linear = gammaToLinear(surface_color);
        float blend_color = smoothstep(0.0, 1.0, max((v_fog_depth - u_horizon_fog_blend) / (1.0 - u_horizon_fog_blend), 0.0));
        vec4 fog_horizon_color_linear = mix(gammaToLinear(u_fog_color), gammaToLinear(u_horizon_color), blend_color);
        float factor_fog = max(v_fog_depth - u_fog_ground_blend, 0.0) / (1.0 - u_fog_ground_blend);
        fragColor = linearToGamma(mix(surface_color_linear, fog_horizon_color_linear, pow(factor_fog, 2.0) * u_fog_ground_blend_opacity));
    } else {
        fragColor = surface_color;
    }
}
