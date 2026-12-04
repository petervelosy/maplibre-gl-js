layout(location = 0) in vec3 a_pos3d;

uniform mat4 u_fog_matrix;
uniform float u_ele_delta;

out vec2 v_texture_pos;
out float v_fog_depth;
// Where the fragment is in the DEM texture, in texels, placed as `get_elevation` places it: the ground is lit from there.
out highp vec2 v_dem_pos;

void main() {
    float ele = get_elevation(a_pos3d.xy);
    float ele_delta = a_pos3d.z == 1.0 ? u_ele_delta : 0.0;
    v_texture_pos = a_pos3d.xy / 8192.0;
    v_dem_pos = (u_terrain_matrix * vec4(a_pos3d.xy, 0.0, 1.0)).xy * u_terrain_dim + 1.5;
    gl_Position = projectTileFor3D(a_pos3d.xy, ele - ele_delta);
    vec4 pos = u_fog_matrix * vec4(a_pos3d.xy, ele, 1.0);
    v_fog_depth = pos.z / pos.w * 0.5 + 0.5;
}