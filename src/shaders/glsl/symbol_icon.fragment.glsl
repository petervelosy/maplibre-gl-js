uniform sampler2D u_texture;

in vec2 v_tex;
in float v_total_opacity;

void main() {
    fragColor = texture(u_texture, v_tex) * v_total_opacity;
    // Nothing where nothing is drawn: in the tested pass of `symbol-occlusion-opacity` symbols write their depth, and
    // the clear margin round a card would otherwise hide the stems behind it.
    if (fragColor.a < 0.004) {
        discard;
    }

#ifdef OVERDRAW_INSPECTOR
    fragColor = vec4(1.0);
#endif
}
