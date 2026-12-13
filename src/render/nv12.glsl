#version 300 es
precision highp float;
precision highp int;
// One RGBA readback delivers four bytes of a top-down NV12 frame. WebGL
// reads rows bottom-up, so the first target row samples the top source row.
uniform highp sampler2D picture;
uniform ivec2 size;
out vec4 result;
const vec3 weights=vec3(.2126,.7152,.0722);

float luma(ivec2 p){
    return dot(texelFetch(picture,p,0).rgb,weights);
}

vec2 chroma(ivec2 p){
    // Linear filtering at the centre of a 2x2 footprint computes the mean
    // colour before the BT.709 matrix and 4:2:0 chroma subsampling.
    vec3 rgb=textureLod(picture,vec2(p+ivec2(1,1))/vec2(size),0.).rgb;
    float y=dot(rgb,weights);
    return (rgb.br-y)/vec2(1.8556,1.5748);
}

void main(){
    ivec2 q=ivec2(gl_FragCoord.xy);
    vec4 samples;
    if(q.y<size.y){
        ivec2 p=ivec2(4*q.x,size.y-1-q.y);
        vec4 y=vec4(luma(p),luma(p+ivec2(1,0)),luma(p+ivec2(2,0)),luma(p+ivec2(3,0)));
        samples=16.+219.*y;
    }else{
        ivec2 p=ivec2(4*q.x,size.y-2-2*(q.y-size.y));
        samples=128.+224.*vec4(chroma(p),chroma(p+ivec2(2,0)));
    }
    result=floor(samples+.5)/255.;
}
