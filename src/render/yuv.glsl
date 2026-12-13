#version 300 es
precision highp float;
uniform sampler2D planeY;
uniform sampler2D planeU;
uniform sampler2D planeV;
uniform ivec2 mode;
uniform vec4 matrix;
out vec4 color;
void main() {
    ivec2 p=ivec2(gl_FragCoord.xy);
    float y=texelFetch(planeY,p,0).r;
    vec2 chroma=texelFetch(planeU,p/2,0).rg;
    if(mode.y==0)chroma.y=texelFetch(planeV,p/2,0).r;
    chroma-=vec2(128./255.);
    if(mode.x==0){
        y=(y*255.-16.)/219.;
        chroma*=255./224.;
    }
    color=vec4(y+matrix.x*chroma.y,y-dot(matrix.yz,chroma),y+matrix.w*chroma.x,1.);
}
