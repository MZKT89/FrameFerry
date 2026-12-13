#version 300 es
precision highp float;
uniform sampler2D imageTex;
uniform vec2 canvasSize;
uniform vec4 layerBox;
uniform vec4 crop;
uniform vec2 orientation;
uniform float opacity;
in vec2 uv;
out vec4 color;
void main() {
    vec2 d=uv*canvasSize-layerBox.xy;
    vec2 pos=mat2(orientation.x,-orientation.y,orientation.y,orientation.x)*d/layerBox.zw+.5;
    if(any(lessThan(pos,vec2(0.)))||any(greaterThan(pos,vec2(1.)))) discard;
    color=texture(imageTex,crop.xy+pos*crop.zw);
    color.a*=opacity;
}
