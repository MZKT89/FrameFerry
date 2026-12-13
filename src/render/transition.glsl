#version 300 es
precision highp float;
uniform sampler2D fromImage;
uniform sampler2D toImage;
uniform int mode;
uniform float fraction;
in vec2 uv;
out vec4 color;

// The two layer buffers already contain premultiplied colours in GL orientation.
void main() {
  vec2 p=vec2(uv.x,1.-uv.y);
  if(mode==2) {
    float x=p.x+fraction;
    color=x<1.?texture(fromImage,vec2(x,p.y)):texture(toImage,vec2(x-1.,p.y));
    return;
  }
  vec4 a=texture(fromImage,p);
  vec4 b=texture(toImage,p);
  if(mode==1){
    vec4 black=vec4(0.,0.,0.,1.);
    color=fraction<.5?mix(a,black,fraction*2.):mix(black,b,fraction*2.-1.);
  }else color=mix(a,b,fraction);
}
