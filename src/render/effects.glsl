#version 300 es
precision highp float;

uniform sampler2D sourceImage;
uniform int operation;
uniform vec4 a;
uniform vec4 b;
uniform vec2 direction;
in vec2 uv;
out vec4 color;

const vec3 luma=vec3(.2126,.7152,.0722);

vec3 correct(vec3 rgb) {
    vec3 c=rgb*exp2(a.x/2.2);
    float y=dot(c,luma);
    float lo=1.-smoothstep(.03,.65,y);
    float hi=smoothstep(.35,.97,y);
    c+=vec3(.32*(b.y*hi+b.z*lo));
    c=(c-.5)*exp2(a.y*1.6)+.5;
    c=mix(vec3(dot(c,luma)),c,1.+a.z);
    c+=vec3(.19*a.w+.09*b.x,-.13*b.x,-.19*a.w+.09*b.x);
    return clamp(c,0.,1.);
}

float mask(vec2 pos) {
    vec2 d=pos-a.xy;
    d.x*=direction.x;
    vec2 p=mat2(b.x,-b.y,b.y,b.x)*d;
    p/=a.zw*vec2(direction.x,1.);
    vec2 q=abs(p);
    float dist=direction.y>0.5?length(q):max(q.x,q.y);
    float f=max(.5*fwidth(dist),b.z);
    float alpha=1.-smoothstep(1.-f,1.+f,dist);
    return b.w>0.5?1.-alpha:alpha;
}

vec2 chroma(vec3 c){
    float y=dot(c,luma);
    return (c.br-vec2(y))*vec2(.5389,.635);
}
vec4 keyColor(vec4 col){
    float d=distance(chroma(col.rgb),chroma(a.rgb));
    float keep=smoothstep(a.w,a.w+max(.001,b.x),d);
    vec3 hue=a.rgb-vec3(dot(a.rgb,luma));
    float strength=max(0.,dot(col.rgb-vec3(dot(col.rgb,luma)),hue)/max(.0001,dot(hue,hue)));
    col.rgb=clamp(col.rgb-b.y*(1.-smoothstep(a.w,a.w+b.x+.24,d))*hue*strength,0.,1.);
    col.a*=keep;
    return col;
}
vec4 gaussian(vec2 pos){
    vec4 total=vec4(0.);
    float weight=0.;
    for(int i=-8;i<=8;i++){
        float x=float(i);
        float w=exp(-x*x/18.);
        vec4 s=texture(sourceImage,pos+direction*x);
        total+=vec4(s.rgb*s.a,s.a)*w;
        weight+=w;
    }
    return vec4(total.rgb/max(total.a,.000001),total.a/weight);
}
void main(){
    // Offscreen textures keep top-down rows. The final screen pass flips once.
    vec2 pos=vec2(uv.x,1.-uv.y);
    vec4 c=texture(sourceImage,pos);
    if(operation==1)c.rgb=correct(c.rgb);
    else if(operation==2)c.a*=mask(pos);
    else if(operation==3)c=keyColor(c);
    else if(operation==4)c=gaussian(pos);
    else if(operation==5){
        float d=length(2.*pos-1.)*.70710678;
        c.rgb*=1.-a.x*smoothstep(a.y,a.y+max(.001,a.z),d);
    }
    color=c;
}
