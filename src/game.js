import * as T from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = (id) => document.getElementById(id);
const V = (x,y,z) => new T.Vector3(x,y,z);
const clamp = T.MathUtils.clamp;
const mix = T.MathUtils.lerp;
const coarse = matchMedia('(pointer:coarse)').matches;
const twoPi = Math.PI * 2;
const levels = [
  { name:'Радужные трубы', size:[34,12,40], tile:'#dae6e4', pool:'#3b9bac', air:'#819e9c', sky:'#cce5ed', start:[-9,.25,15,-.29,.015], doors:[1,3,5] },
  { name:'Атриум с фламинго', size:[29,17,36], tile:'#657c6d', pool:'#137458', air:'#304d44', sky:'#a7faca', start:[0,.25,14,0,.04], doors:[0,6,4] },
  { name:'Бирюзовый обрыв', size:[11,7,28], tile:'#a7bab2', pool:'#13697b', air:'#365d61', sky:'#accbd1', start:[0,2.8,11,0,-.1], doors:[5,0,8] },
  { name:'Розовый арочный тоннель', size:[13,8,37], tile:'#dac4cc', pool:'#419bad', air:'#8e647a', sky:'#ffd9eb', start:[4,.2,15,0,.04], doors:[0,7,6] },
  { name:'Офисный коридор', size:[17,6,33], tile:'#c9c8b6', pool:'#205d4d', air:'#465a4f', sky:'#fbdfa9', start:[4.5,.18,13,.14,.03], doors:[1,2,7] },
  { name:'Затопленная галерея', size:[11,6,29], tile:'#dce6e6', pool:'#418eb9', air:'#537a88', sky:'#d7f6ff', start:[0,1.14,11,0,-.05], doors:[0,8,2] },
  { name:'Голубая ленивая река', size:[27,11,34], tile:'#a7cde9', pool:'#52a5cf', air:'#648aa6', sky:'#c1eaff', start:[8,.2,14,-.03,.04], doors:[3,1,8] },
  { name:'Пастельный зал', size:[18,8,32], tile:'#c2e5d2', pool:'#479887', air:'#57796f', sky:'#d4f8e6', start:[3,.2,13,.02,.03], doors:[4,3,0] },
  { name:'Двор с водяным потолком', size:[25,10,30], tile:'#e5b8c9', pool:'#83b3d8', air:'#887eaa', sky:'#ffe7f2', start:[6,.2,12,-.08,.07], doors:[7,5,0] },
];
const rainbow = ['#ee374d','#fa843a','#f6cb36','#57ca62','#3084e7','#ac59ef'];
const code = (number) => String(number + 1).padStart(2,'0');
const clock = { value:0 };
const unitBox = new T.BoxGeometry(1,1,1);
const dummy = new T.Object3D();
const keys = new Set();
const joy = { id:null, x:0, y:0 };
let renderer, composer, bloom, output, pass, camera, env, world, active = 0, paused = false, playing = false;
let yaw = 0, pitch = 0, velocityY = 0, grounded = false, jumpQueued = false, touchRun = false, touchRise = false;
let ride = null, nearest = null, transition = null, wasSwimming = false, walkClock = 0, elapsed = 0, fallbackPointer = null;
let audio, soundOn = false, audioBuffer, master, streamGain, streamFilter;
let offline;
const feet = V(0,0,0);
const forward = V(0,0,0);
const motion = V(0,0,0);
const cursorPosition = V(0,0,0);

function standard(color, properties={}) { return new T.MeshStandardMaterial({color,roughness:.76,...properties}); }
function luminous(color, intensity=1) { return new T.MeshBasicMaterial({color:new T.Color(color).multiplyScalar(intensity)}); }

function tile(color, edge=.46, roughness=.32, patina=.08) {
  const material = standard(color,{roughness});
  const [wide,high,deep] = world.level.size;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms,{ poolClock:clock, tileSize:{value:edge}, tilePatina:{value:patina}, enclosure:{value:V(wide/2,high,deep/2)} });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 tileWorld;').replace('#include <worldpos_vertex>',`#include <worldpos_vertex>
      vec4 tilePoint=vec4(transformed,1.0);
      #ifdef USE_INSTANCING
      tilePoint=instanceMatrix*tilePoint;
      #endif
      tileWorld=(modelMatrix*tilePoint).xyz;`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>',`#include <common>
      varying vec3 tileWorld;
      uniform float poolClock,tileSize,tilePatina;
      uniform vec3 enclosure;
      float cellHash(vec2 point){return fract(sin(dot(point,vec2(17.77,126.87)))*43854.32);}
      float tileCaustics(vec2 p,float time){
        vec2 q=p*2.0;
        q+=.34*sin(q.yx*1.6+vec2(time,-time*.7));
        float a=sin(q.x*2.4+sin(q.y*1.7-time)*1.1+time*.23);
        float b=sin(q.y*2.2+sin(q.x*1.9+time*.5)*1.3-time*.37);
        return pow(1.0-abs(a*b),12.0);
      }`).replace('#include <color_fragment>',`#include <color_fragment>
      vec3 tileOrientation=abs(normalize(cross(dFdx(tileWorld),dFdy(tileWorld))));
      vec2 tileUV=(tileOrientation.y>max(tileOrientation.x,tileOrientation.z)?tileWorld.xz:(tileOrientation.x>tileOrientation.z?tileWorld.zy:tileWorld.xy))/tileSize;
      vec2 tileBorder=0.5-abs(fract(tileUV+0.001)-0.5);
      float tileDistance=min(tileBorder.x,tileBorder.y);
      float tileAA=clamp(max(fwidth(tileUV.x),fwidth(tileUV.y))*.52,.005,.24);
      float tileFace=smoothstep(.014-tileAA,.039+tileAA,tileDistance);
      float tileBevel=smoothstep(.033-tileAA,.088+tileAA,tileDistance);
      vec3 roomDist=vec3(enclosure.x-abs(tileWorld.x), min(abs(tileWorld.y+2.4),abs(enclosure.y-tileWorld.y)),enclosure.z-abs(tileWorld.z));
      float joint=max(0.0,dot((1.0-tileOrientation)*.82,exp(-max(roomDist,0.0)*1.45)));
      float mottling=sin(tileWorld.x*.59+sin(tileWorld.z*.43))*sin(tileWorld.y*1.7+tileWorld.z*.64);
      diffuseColor.rgb*=mix(.43,.91,tileFace)+.09*tileBevel;
      diffuseColor.rgb*=max(.47,1.0-joint*.36)*(1.0+(cellHash(floor(tileUV))-.5)*tilePatina+mottling*tilePatina*.32);
      if(tileWorld.y<.018){float caust=tileCaustics(tileWorld.xz+tileWorld.y*vec2(.4,.8),poolClock*.83);diffuseColor.rgb*=vec3(.68,.9,.94)*(1.0+caust*.40);}`)
    .replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
      vec3 vSigmaX=dFdx(-vViewPosition),vSigmaY=dFdy(-vViewPosition);
      vec3 tileR1=cross(vSigmaY,normal),tileR2=cross(normal,vSigmaX);
      float tileDet=dot(vSigmaX,tileR1);
      float relief=tileBevel*.005*(1.0-smoothstep(.08,.3,tileAA));
      vec3 tileGrad=sign(tileDet)*(dFdx(relief)*tileR1+dFdy(relief)*tileR2);
      normal=normalize(max(abs(tileDet),1e-8)*normal-tileGrad);`);
  };
  return material;
}

function box(x,y,z,width,height,depth,material) {
  const mesh = new T.Mesh(unitBox,material);
  mesh.position.set(x,y,z); mesh.scale.set(width,height,depth);
  mesh.castShadow = height > .5; mesh.receiveShadow = true; world.scene.add(mesh);
  return mesh;
}

function boxes(entries,material,shadow=false) {
  if (!entries.length) return;
  const bundle = new T.InstancedMesh(unitBox,material,entries.length);
  entries.forEach(([x,y,z,width,height,depth,rotation=0,color],index) => {
    dummy.position.set(x,y,z); dummy.scale.set(width,height,depth); dummy.rotation.set(0,rotation,0); dummy.updateMatrix();
    bundle.setMatrixAt(index,dummy.matrix);
    if (color) bundle.setColorAt(index,new T.Color(color));
  });
  bundle.castShadow=shadow; bundle.receiveShadow=true; world.scene.add(bundle);
  return bundle;
}

function deck(x,z,width,depth,top=.25,material=world.tile,base=-2.55) {
  box(x,(top+base)*.5,z,width,top-base,depth,material);
  world.surfaces.push({x,z,width,depth,top,base});
}

function stairs(x,z,width,steps,start,stepHeight,stepDepth,dir=-1,material=world.tile) {
  for(let index=0; index<steps; index++) {
    const top = start + index*stepHeight;
    deck(x,z+index*stepDepth*dir,width,stepDepth+.017,top,material,top-Math.max(.29,Math.abs(stepHeight)+.06));
  }
}

function addMesh(geometry,material,x=0,y=0,z=0,shadow=true) {
  const mesh = new T.Mesh(geometry,material);
  mesh.position.set(x,y,z); mesh.castShadow=shadow; mesh.receiveShadow=true; world.scene.add(mesh);
  return mesh;
}

function pipe(points,radius,material,segments=26) {
  const vectorPoints=points.map((point)=>Array.isArray(point)?V(...point):point);
  const curve=new T.CatmullRomCurve3(vectorPoints);
  return addMesh(new T.TubeGeometry(curve,segments,radius,9,false),material);
}

function rail(x,y,z,dx,dz,material=world.metal) {
  for(let index=0;index<=4;index++){
    const portion=index/4, px=x+dx*portion,pz=z+dz*portion;
    pipe([[px,y,pz],[px,y+.91,pz]],.035,material,2);
  }
  for(const height of [.43,.89])pipe([[x,y+height,z],[x+dx,y+height,z+dz]],.048,material,2);
}

function point(color,power,x,y,z,distance=12) {
  const light = new T.PointLight(color,power,distance,2);
  light.position.set(x,y,z); world.scene.add(light); return light;
}

function lamp(x,y,z,width=1.4,length=.8,color='#e7fff6',power=0) {
  box(x,y+.055,z,width+.1,.1,length+.1,world.trim);
  box(x,y,z,width,.042,length,luminous(color,2.55));
  if(power) point(color,power,x,y-.3,z,14);
}

function beam(start,end,width,color,alpha=.22) {
  const first=V(...start), last=V(...end), direction=last.clone().sub(first);
  const material=new T.ShaderMaterial({transparent:true,depthWrite:false,side:T.DoubleSide,blending:T.AdditiveBlending,
    uniforms:{rayColor:{value:new T.Color(color)},alpha:{value:alpha}},
    vertexShader:`varying vec3 nrm,look;varying vec2 tex;void main(){tex=uv;vec4 eye=modelViewMatrix*vec4(position,1.);look=-eye.xyz;nrm=normalMatrix*normal;gl_Position=projectionMatrix*eye;}`,
    fragmentShader:`uniform vec3 rayColor;uniform float alpha;varying vec3 nrm,look;varying vec2 tex;void main(){float facing=pow(abs(dot(normalize(nrm),normalize(look))),2.1);float fade=smoothstep(0.,.18,tex.y)*(1.-smoothstep(.77,1.,tex.y));gl_FragColor=vec4(rayColor,facing*fade*alpha);}`
  });
  const mesh=addMesh(new T.CylinderGeometry(width*.52,width,direction.length(),28,1,true),material,0,0,0,false);
  mesh.position.copy(first.clone().add(last).multiplyScalar(.5));
  mesh.quaternion.setFromUnitVectors(V(0,1,0),direction.normalize().negate());
}

function stripeCeiling(width,depth,height,spacing=2.1,kind='white') {
  const seams=[];
  const lights=[];
  for(let x=-width/2+spacing;x<width/2;x+=spacing) seams.push([x,height-.059,0,.038,.04,depth]);
  for(let z=-depth/2+spacing;z<depth/2;z+=spacing) seams.push([0,height-.059,z,width,.04,.038]);
  for(let col=0,x=-width/2+spacing*.5;x<width/2;col++,x+=spacing) {
    for(let row=0,z=-depth/2+spacing*.5;z<depth/2;row++,z+=spacing) {
      if((col+row*2)%4===0) lights.push([x,height-.078,z,spacing*.57,.028,spacing*.53]);
    }
  }
  boxes(seams,world.trim);
  boxes(lights,luminous(kind==='warm'?'#fff0cb':'#effffa',2.8));
}

function labelTexture(text,sub,color='#e5fff6',background='#16363a') {
  const art=document.createElement('canvas'); art.width=512; art.height=144;
  const ink=art.getContext('2d');
  ink.fillStyle=background; ink.fillRect(0,0,512,144); ink.strokeStyle=color; ink.lineWidth=3; ink.strokeRect(7,7,498,130);
  ink.textAlign='center'; ink.fillStyle=color; ink.font='bold 45px monospace'; ink.fillText(text,256,sub?70:89,475);
  if(sub){ink.font='24px monospace';ink.fillText(sub,256,108,473);}
  const texture=new T.CanvasTexture(art); texture.colorSpace=T.SRGBColorSpace; return texture;
}

function sign(text,sub,x,y,z,width,angle=0,color,background,intensity=1) {
  const mesh=addMesh(new T.PlaneGeometry(width,width*.28),new T.MeshBasicMaterial({map:labelTexture(text,sub,color,background),color:new T.Color().setScalar(intensity)}),x,y,z,false);
  mesh.rotation.y=angle;
  return mesh;
}

function archShape(width,height) {
  const radius=width*.5, shoulder=height-radius;
  const shape=new T.Shape(); shape.moveTo(-radius,0); shape.lineTo(radius,0); shape.lineTo(radius,shoulder);
  shape.absarc(0,shoulder,radius,0,Math.PI,false); shape.lineTo(-radius,0);
  return shape;
}

function arch(x,y,z,width,height,angle,frame,inside) {
  const outer=addMesh(new T.ShapeGeometry(archShape(width,height)),frame,x,y,z,false); outer.rotation.y=angle;
  const offset=.025;
  const hole=addMesh(new T.ShapeGeometry(archShape(width-.26,height-.15)),inside,x+Math.sin(angle)*offset,y+.035,z+Math.cos(angle)*offset,false); hole.rotation.y=angle;
}

function portal(x,y,z,angle,target,kind='arch') {
  const glass=kind==='glass';
  arch(x,y,z,2.05,2.75,angle,standard(glass?'#fff3f3':'#dce8df',{roughness:.23}),standard(glass?'#478a9a':'#173538',{metalness:.2,roughness:.23}));
  const center=box(x+Math.sin(angle)*.081,y+1.03,z+Math.cos(angle)*.081,.036,1.98,.035,world.metal); center.rotation.y=angle;
  if(glass){
    const reflection=box(x+Math.sin(angle)*.081,y+1.38,z+Math.cos(angle)*.081,1.68,.046,.025,luminous('#a4cce2',.92));reflection.rotation.y=angle;
  }
  const knob=addMesh(new T.SphereGeometry(.065,10,6),world.metal,x+Math.cos(angle)*.22+Math.sin(angle)*.11,y+1,z-Math.sin(angle)*.22+Math.cos(angle)*.11,false); knob.scale.setScalar(1.15);
  sign(`ЗАЛ ${code(target)}`,'ПЕРЕХОД',x+Math.sin(angle)*.13,y+3.05,z+Math.cos(angle)*.13,.91,angle,'#aef3da','#133c39',1.22);
  point('#9bfdd8',16,x+Math.sin(angle)*.5,y+2.5,z+Math.cos(angle)*.5,4.6);
  world.actions.push({x,y,z,target,kind:'door',radius:2.85});
}

function ladder(x,y,z,height,angle=0,target=null) {
  const transform=(wide,up,deep)=>[x+Math.cos(angle)*wide+Math.sin(angle)*deep,y+up,z-Math.sin(angle)*wide+Math.cos(angle)*deep];
  for(const side of [-.43,.43])pipe([transform(side,0,0),transform(side,height-.12,0),transform(side,height+.36,-.22)],.044,world.metal,14);
  for(let step=.18;step<height;step+=.32)pipe([transform(-.43,step,0),transform(.43,step,0)],.035,world.metal,2);
  world.actions.push({x,y,z,height,target,kind:'ladder',radius:2.65});
}

function shell({ceiling=true}={}) {
  const [width,height,depth]=world.level.size;
  box(-width/2-.11,(height-2.6)*.5,0,.22,height+2.6,depth+.4,world.wall);
  box(width/2+.11,(height-2.6)*.5,0,.22,height+2.6,depth+.4,world.wall);
  box(0,(height-2.6)*.5,-depth/2-.11,width,height+2.6,.22,world.wall);
  box(0,(height-2.6)*.5,depth/2+.11,width,height+2.6,.22,world.wall);
  box(0,-2.65,0,width,.28,depth,world.bottom);
  if(ceiling)box(0,height+.07,0,width,.2,depth,world.ceil);
}

const waterShader={
  uniforms:{color:{value:null},tDiffuse:{value:null},textureMatrix:{value:null},waterClock:clock,mirrorStrength:{value:1},fogColor:{value:new T.Color()},fogNear:{value:9},fogFar:{value:70},waterMirror:{value:0}},
  vertexShader:`uniform mat4 textureMatrix;varying vec4 waterProj;varying vec3 waterWorld,waterNormal;varying float waterDepth;void main(){vec4 eye=modelViewMatrix*vec4(position,1.);waterProj=textureMatrix*vec4(position,1.);waterWorld=(modelMatrix*vec4(position,1.)).xyz;waterNormal=normalize(mat3(modelMatrix)*normal);waterDepth=-eye.z;gl_Position=projectionMatrix*eye;}`,
  fragmentShader:`uniform sampler2D tDiffuse;uniform vec3 color,fogColor;uniform float waterClock,mirrorStrength,fogNear,fogFar,waterMirror;varying vec4 waterProj;varying vec3 waterWorld,waterNormal;varying float waterDepth;
  float ripple(vec2 point,float instant){return sin(dot(point,vec2(2.7,1.8))+instant*2.0)*.041+sin(dot(point,vec2(-4.7,2.6))-instant*2.8)*.021+sin(dot(point,vec2(8.0,6.1))+instant*3.1)*.009+sin(dot(point,vec2(-10.2,9.1))-instant*2.5)*.004+sin(dot(point,vec2(.9,-1.55))+instant*1.3)*.058;}
  void main(){vec2 p=waterWorld.xz;float time=waterClock;float h=ripple(p,time);vec2 slopes=vec2(ripple(p+vec2(.027,0.),time)-h,ripple(p+vec2(0.,.027),time)-h)/.027;
  vec3 eye=normalize(cameraPosition-waterWorld);float tilt=sign(waterNormal.y);vec3 nrm=normalize(vec3(-slopes.x*.24,tilt,-slopes.y*.24));float fresnel=pow(1.-clamp(abs(dot(eye,nrm)),0.,1.),3.2);
  vec2 projection=waterProj.xy/waterProj.w;vec2 skew=slopes*vec2(.027,.048)/(1.+waterDepth*.045);vec2 sampleAt=clamp(projection+skew,vec2(.002),vec2(.998));
  vec3 reflected=texture2D(tDiffuse,sampleAt).rgb;float inFrame=smoothstep(0.,.045,min(min(projection.x,projection.y),min(1.-projection.x,1.-projection.y)));
  vec2 q=p*2.0+slopes*.41;float grid=pow(1.-abs(sin(q.x*2.18+sin(q.y*1.6-time)*1.3)*sin(q.y*2.12+sin(q.x*1.87+time*.63)*1.4)),15.);float sparkle=pow(max(0.,dot(reflect(-normalize(vec3(-.35,1.,.14)),nrm),eye)),30.);
  float reflecting=clamp(mirrorStrength*(.25+fresnel*.63)*inFrame+waterMirror*.34,0.,.94);
  vec3 liquid=color*(.52+h*.7)+color*grid*.19+vec3(.18,.28,.29)*sparkle*.43;
  vec3 result=mix(liquid,reflected,reflecting);result=mix(result,fogColor,smoothstep(fogNear,fogFar,waterDepth)*.79);
  if(!gl_FrontFacing)result=liquid*.76+vec3(.018,.05,.06)*grid;
  gl_FragColor=vec4(result,mix(.49+fresnel*.43,.94,waterMirror));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  }`
};

function water(height=0,overhead=false) {
  const [width,,depth]=world.level.size;
  const mirror=new Reflector(new T.PlaneGeometry(width-.022,depth-.022),{textureWidth:coarse?320:720,textureHeight:coarse?256:480,multisample:0,clipBias:.002,color:world.level.pool,shader:waterShader});
  mirror.rotation.x=overhead?Math.PI*.5:-Math.PI*.5;
  mirror.position.y=height;
  const material=mirror.material;
  material.transparent=!overhead; material.side=T.DoubleSide; material.depthWrite=overhead;
  material.uniforms.waterClock=clock;
  material.uniforms.mirrorStrength.value=overhead?1.28:1;
  material.uniforms.waterMirror.value=overhead?1:0;
  material.uniforms.fogColor.value.copy(world.scene.fog.color);
  material.uniforms.fogNear.value=world.scene.fog.near;
  material.uniforms.fogFar.value=world.scene.fog.far;
  const render=mirror.onBeforeRender;
  let last=-100;
  mirror.onBeforeRender=function(...args){
    if(world.reflecting || clock.value-last<(coarse?.035:.023))return;
    const currentWorld=world;
    currentWorld.reflecting=true; last=clock.value;
    try { render.apply(this,args); } finally { currentWorld.reflecting=false; }
  };
  world.scene.add(mirror);
  return mirror;
}

function slideGeometry(curve,radius,open) {
  const segments=104, sides=open?18:27, positions=[], normals=[],uvs=[],indices=[];
  const axes=curve.computeFrenetFrames(segments,false);
  for(let row=0;row<=segments;row++){
    const point=curve.getPointAt(row/segments);
    const tangent=axes.tangents[row];
    const lateral=V(0,1,0).cross(tangent).normalize();
    const below=lateral.clone().cross(tangent).normalize();
    for(let col=0;col<=sides;col++){
      const angle=open?mix(-1.34,1.34,col/sides):col/sides*twoPi;
      const direction=open?below.clone().multiplyScalar(Math.cos(angle)).addScaledVector(lateral,Math.sin(angle)):
        axes.normals[row].clone().multiplyScalar(Math.cos(angle)).addScaledVector(axes.binormals[row],Math.sin(angle));
      positions.push(point.x+direction.x*radius,point.y+direction.y*radius,point.z+direction.z*radius);
      normals.push(direction.x,direction.y,direction.z);uvs.push(col/sides,row/segments);
      if(row && col){const end=row*(sides+1)+col;indices.push(end-sides-2,end,end-1,end-sides-2,end-sides-1,end);}
    }
  }
  const geometry=new T.BufferGeometry(); geometry.setIndex(indices);
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));geometry.setAttribute('normal',new T.Float32BufferAttribute(normals,3)); geometry.setAttribute('uv',new T.Float32BufferAttribute(uvs,2));
  return geometry;
}

function slide(points,color,target,{radius=.88,open=false,striped=false,access='exit'}={}) {
  const curve=new T.CatmullRomCurve3(points.map((point)=>V(...point)));
  const material=standard(color,{roughness:.23,metalness:.05,side:T.DoubleSide});
  if(striped){
    material.onBeforeCompile=(shader)=>{
      shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec2 slideUV;').replace('#include <uv_vertex>','#include <uv_vertex>\nslideUV=uv;');
      shader.fragmentShader=shader.fragmentShader.replace('#include <common>',`#include <common>
        varying vec2 slideUV;
        vec3 prism(float hue){return clamp(abs(mod(hue*6.+vec3(0.,4.,2.),6.)-3.)-1.,0.,1.);}`)
        .replace('#include <color_fragment>','#include <color_fragment>\ndiffuseColor.rgb=mix(diffuseColor.rgb,prism(floor(slideUV.y*18.)/9.+.04),.83);');
    };
  }
  addMesh(slideGeometry(curve,radius,open),material);
  const rim=standard(new T.Color(color).lerp(new T.Color('#eafff5'),.21),{roughness:.23,metalness:.08});
  if(!open){
    for(const portion of [0,.26,.51,.76,1]){
      const center=curve.getPointAt(portion), axis=curve.getTangentAt(portion).normalize();
      const collar=addMesh(new T.TorusGeometry(radius+.015,portion===1?.078:.032,8,39),rim,center.x,center.y,center.z);
      collar.quaternion.setFromUnitVectors(V(0,0,1),axis);
    }
  }else{
    for(const side of [-1,1]){
      const border=[];
      for(let index=0;index<=48;index++){
        const portion=index/48, center=curve.getPointAt(portion), tangent=curve.getTangentAt(portion);
        const lateral=V(0,1,0).cross(tangent).normalize(), below=lateral.clone().cross(tangent).normalize();
        border.push(center.addScaledVector(lateral,side*radius*.974).addScaledVector(below,radius*.23));
      }
      pipe(border,.055,rim,75);
    }
  }
  const entrance=curve.getPointAt(access==='start'?0:1);
  world.actions.push({x:entrance.x,y:entrance.y,z:entrance.z,target,kind:'slide',curve,radius:3.65});
  return curve;
}

function spiral(x,z,top,bottom,radius,turns,start=0) {
  const points=[];
  for(let index=0;index<=32;index++){
    const progress=index/32, angle=start+progress*turns*twoPi;
    points.push([x+Math.cos(angle)*radius,mix(top,bottom,progress),z+Math.sin(angle)*radius]);
  }
  return points;
}

function archVault(width,depth,shoulder,radius,material) {
  const positions=[],indices=[],steps=38;
  for(let index=0;index<=steps;index++){
    const angle=index/steps*Math.PI;
    const x=Math.cos(angle)*width*.5, height=shoulder+Math.sin(angle)*radius;
    positions.push(x,height,-depth*.5,x,height,depth*.5);
    if(index){const end=index*2;indices.push(end-2,end-1,end,end-1,end+1,end);}
  }
  const geometry=new T.BufferGeometry(); geometry.setIndex(indices); geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));geometry.computeVertexNormals();
  material.side=T.DoubleSide; addMesh(geometry,material,0,0,0,false);
}

function seeded(seed) { return () => ((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296); }

function landscape(kind=0) {
  const art=document.createElement('canvas'); art.width=640; art.height=360;
  const ink=art.getContext('2d'), random=seeded(kind+93);
  const palettes=[['#52a7d1','#e9f8eb','#719ea5','#315d56','#6fbfc5'],['#f28b85','#fbedbb','#e3a483','#953f63','#edd199'],['#376f92','#f6e6b8','#86a38e','#407467','#75b9b2'],['#8258aa','#ffcfa1','#b87f9e','#344568','#659ec2']];
  const [sky,cloud,far,near,sea]=palettes[kind%4];
  const gradient=ink.createLinearGradient(0,0,0,230); gradient.addColorStop(0,sky);gradient.addColorStop(1,cloud);
  ink.fillStyle=gradient;ink.fillRect(0,0,640,360);
  ink.fillStyle=cloud;ink.beginPath();ink.arc(475-kind%3*80,96,36,0,twoPi);ink.fill();
  for(let index=0;index<33;index++){ink.globalAlpha=random()*.17;ink.beginPath();ink.ellipse(random()*650,55+random()*117,30+random()*85,3+random()*12,0,0,twoPi);ink.fill();}
  ink.globalAlpha=1;
  for(let layer=0;layer<3;layer++){
    ink.fillStyle=[far,near,sea][layer];ink.beginPath();ink.moveTo(-15,248);
    for(let column=-15;column<=660;column+=15)ink.lineTo(column,171+layer*29+Math.sin(column*(.007+layer*.002)+layer*2.7)*(42-layer*12)+random()*(16-layer*5));
    ink.lineTo(660,365);ink.lineTo(-15,365);ink.fill();
  }
  for(let index=0;index<180;index++){
    const height=225+random()*145, left=random()*640;
    ink.globalAlpha=random()*.32;ink.fillStyle=index%4===0?near:cloud;ink.fillRect(left,height,4+random()*(height-180)*.23,1+random()*2);
  }
  const texture=new T.CanvasTexture(art);texture.colorSpace=T.SRGBColorSpace;return texture;
}

function picture(x,y,z,angle,width,height,kind,screen=false) {
  const frame=box(x,y,z,width+.19,height+.19,.075,screen?world.trim:standard('#a47948',{roughness:.49}));frame.rotation.y=angle;
  const artwork=addMesh(new T.PlaneGeometry(width,height),new T.MeshBasicMaterial({map:landscape(kind),color:new T.Color().setScalar(screen?2.45:.91)}),x+Math.sin(angle)*.046,y,z+Math.cos(angle)*.046,false);artwork.rotation.y=angle;
}

function genericDoors({y=.25,side=6,farX=0}={}) {
  const [width,,depth]=world.level.size;
  portal(-width/2+.046,y,side,Math.PI/2,world.level.doors[0]);
  portal(width/2-.046,y,side,-Math.PI/2,world.level.doors[1]);
  portal(farX,y,-depth/2+.046,0,world.level.doors[2],active===8?'glass':'arch');
}

function rainbowRoom() {
  shell();stripeCeiling(34,40,12,2);
  deck(0,17.7,34,4.6);deck(-15.55,0,2.9,35.5);deck(15.55,0,2.9,35.5);
  deck(0,-18.65,28.2,2.7);
  const structural=standard('#adc9c5',{roughness:.45});
  const features=[];
  for(let index=0;index<7;index++){
    const x=-14.7+index*4.9;
    features.push([x,5.8,-19.5,.2,12,.41]);
    if(index%2===0)point('#dbf5ff',115,x,9.6,-10,20);
  }
  for(let k=0;k<11;k++){
    const z=-18.9+k*3.56;
    for(const side of [-1,1]){
      features.push([side*16.78,6,z,.44,12,.19]);
      if(k%2===0)box(side*16.65,5.23,z,.05,1.36,.17,luminous('#cff9ee',1.7));
    }
  }
  boxes(features,structural);
  const heights=[7.05,5.78,4.22,4.72,6.31,7.84];
  const targets=[1,3,5,6,7,8];
  for(let index=0;index<rainbow.length;index++){
    const x=-12.65+index*5.06, height=heights[index];
    deck(x,-16.35,3.44,5.7,height-.28);
    deck(x,-12.38,3.15,2.35,Math.max(.23,height-3.1));
    deck(x,-10.48,2.98,1.55,Math.max(.25,height-4.25));
    box(x,.29,-9.695,2.99,.18,.07,standard('#4a9ea7',{roughness:.41}));
    const sweep=index%2===0?1:-1;
    const tip=height-2.75;
    const curve=slide([[x-.65*sweep,height+1.05,-20.5],[x-.44*sweep,height+.89,-17.75],[x+.93*sweep,height+.67,-15],[x+1.21*sweep,height-.52,-12.65],[x+.47*sweep,tip+.22,-9.8],[x+.7*sweep,tip,-6.75-index%2*.68]],rainbow[index],targets[index],{radius:1.12});
    const mouth=curve.getPointAt(1);
    sign(code(targets[index]),'',x,height-2.15,-11.188,.73,0,'#d7ffef','#1c4b50',1.1);
    point(rainbow[index],28,mouth.x,mouth.y+.15,mouth.z+1.1,7.5);
  }
  ladder(6,-.84,15.37,1.17);ladder(13.98,-.95,4.2,1.23,-Math.PI/2);
  rail(8.8,.25,15.4,4.8,0);
  genericDoors({farX:0});
  sign('БАССЕЙНЫ','СЕКТОР 01',-16.73,4.7,-1.5,3.05,Math.PI/2);
  sign('ГОРКИ','01 — 06',0,10.2,-19.94,3.0);
  point('#c8f8ff',108,-9,7,4,24);
  point('#e0f6ff',95,10,7,4,24);
}

function flamingo(x,z,angle) {
  const color=standard('#f594ac',{roughness:.32});
  const wing=standard('#e6719f',{roughness:.42});
  const group=new T.Group(); world.scene.add(group);
  const body=addMesh(new T.SphereGeometry(.48,22,12),color);body.scale.set(1.1,.53,.67);group.add(body);
  const side=addMesh(new T.SphereGeometry(.33,14,8),wing,.08,.08,.145);side.scale.set(1.16,.5,.64);group.add(side);
  const neck=pipe([[-.23,.11,0],[-.42,.31,0],[-.5,.69,0],[-.65,.89,0],[-.85,.81,0],[-.89,.65,0]],.083,color,25);group.add(neck);
  const head=addMesh(new T.SphereGeometry(.127,14,10),color,-.86,.74,0);group.add(head);
  const beak=pipe([[-.931,.736,0],[-1.04,.70,0],[-1.058,.613,0]],.052,standard('#48333f'),9);group.add(beak);
  group.position.set(x,.16,z);group.rotation.y=angle;
  world.bobbing.push({object:group,y:.16,phase:angle*2,amount:.047});
}

function atrium() {
  shell();
  const dim=tile('#54685c',1.44,.78,.23);
  deck(0,15.4,29,5.2);deck(0,-16,29,4);deck(-12.65,0,3.7,26);deck(12.65,0,3.7,26);
  const trellis=[],vine=[],random=seeded(71);
  for(let index=0;index<6;index++){
    const z=-14.5+index*5.85;
    trellis.push([0,16.16,z,29,.88,.62]);
    for(const side of [-1,1])trellis.push([side*10.95,7.85,z,.76,17,.78]);
    const x=-7.5+index%3*5.5;
    lamp(x,16.82,z+1.5,3.5,3.24,'#d2ffd6',210);
    beam([x,16.6,z+1.5],[x+5,.14,z-4.4],1.85,'#b1f4d2',.25);
    beam([x-1.4,16.6,z+1],[x+4.4,.2,z-5],.82,'#d1ffe2',.18);
    for(let branch=0;branch<13;branch++){
      const dx=(random()-.5)*3.5,dz=(random()-.5)*2.8,long=1+random()*3.9;
      for(let leaf=0;leaf<long*4;leaf++)vine.push([x+dx+Math.sin(leaf*.8)*.28,16.67-leaf*.24,z+1.5+dz,.21+random()*.22,.33,.095,random()*twoPi,['#264a36','#31683f','#4b8456'][leaf%3]]);
    }
  }
  boxes(trellis,dim,true);boxes(vine,standard('#fff',{roughness:.92}),true);
  const mint=spiral(0,-6,15.5,1.25,3.25,2.55,1.15);
  mint.unshift([-1,17.6,-11]);mint.push([-.45,.5,1.75],[.2,.21,4.0]);
  deck(0,-6,1.0,1.0,14.3,dim);
  slide(mint,'#85e7bd',6,{radius:1.18,open:true});
  for(const side of [-1,1])for(let index=0;index<4;index++){
    const z=-11+index*6.5;
    slide([[side*14.7,5.0,z-2],[side*13.0,4.54,z-1.0],[side*11.5,2.1,z],[side*9.35,.43,z+.1]],'#ee8fba',side<0?4:3,{open:true,radius:.62});
  }
  for(let index=0;index<13;index++)flamingo((random()-.5)*15,-1+random()*12,random()*twoPi);
  genericDoors();point('#68ffc0',160,1,6,-6,16);
}

function exitRoom() {
  shell();
  const mosaic=tile('#62bfc7',.14,.34,.18);
  deck(0,8.53,11,10.94,2.8,mosaic);deck(0,-13.28,11,1.44,.24,mosaic);
  deck(-4.82,-4.7,1.36,15.6,.24,mosaic);deck(4.82,-4.7,1.36,15.6,.24,mosaic);
  box(0,5.33,8.5,11,.29,11,world.ceil);
  rail(-5.1,2.8,3.07,3.3,0);rail(1.55,2.8,3.07,3.5,0);
  ladder(-5.06,.21,4.22,2.63,Math.PI/2,5);ladder(-3.7,-1.6,2.91,4.43,Math.PI);
  sign('EXIT','ВЫХОД',0,4.9,4.44,1.65,0,'#ffb2ab','#a61928',3.2);
  point('#fb4145',73,0,4.54,4.9,8);
  lamp(-2.9,5.09,10,1.29,.48,'#d0ecdf',31);lamp(2.3,6.85,-5,2.2,1,'#b0efff',72);
  slide([[4.3,2.99,7.7],[3.97,2.93,4.6],[3.29,2.08,2.45],[2.64,.31,.54],[2.47,-.75,-2.15]],'#38a6ba',8,{open:true,radius:.65,access:'start'});
  portal(-5.455,2.8,9.5,Math.PI/2,5);portal(5.455,2.8,9.5,-Math.PI/2,0);portal(0,.24,-13.95,0,8);
  point('#2ee6ff',43,0,-1.3,-2.6,9);
}

function tunnel() {
  shell({ceiling:false});archVault(13,37,3.8,4.2,world.ceil);
  deck(5.04,0,2.92,37,.2);deck(-5.92,0,1.16,37,.2);deck(0,17.2,10.8,2.6,.2);
  const rim=tile('#f0d1dc',.34,.28);
  for(let index=0;index<8;index++){
    const z=-16+index*4.33, ring=[];
    for(let part=0;part<=34;part++){
      const angle=Math.PI*part/34;ring.push([Math.cos(angle)*6.45,3.8+Math.sin(angle)*4.17,z]);
    }
    pipe(ring,.085,rim,40);
    lamp(.5,7.82,z,1.44,.37,'#ffe1ef',39);
    point('#fa86c5',41,index%2?3:-3,5.2,z,8.4);
  }
  slide([[-6.75,5.06,-9],[-4.65,5.88,-8.84],[-3,5.35,-6.45],[-3.33,3.41,-2.91],[-2.22,2.14,1.5],[-2.77,1.4,5.8]],'#f5dce5',7,{radius:.93});
  slide([[6.65,6.93,-15],[1.84,6.71,-13],[-1.65,5.96,-9.3],[-.56,4.28,-6.03],[.54,2.38,-3.43],[.72,.83,-.74]],'#f8e9e2',6,{radius:.71});
  slide([[-5.6,2.33,14],[-4.56,2.21,12],[-3.8,1.25,10],[-2.54,.34,8.2],[-1.6,.29,6.75]],'#f2bbcb',0,{open:true,radius:.75});
  const random=seeded(43);
  for(let index=0;index<17;index++){
    const cube=box((random()-.6)*7,.08,-10+random()*24,.36,.36,.36,standard(rainbow[index%6],{roughness:.36}));cube.rotation.set(.14,random()*twoPi,.15);
    world.bobbing.push({object:cube,y:.09,phase:index,amount:.045});
  }
  genericDoors();
}

function office() {
  shell();stripeCeiling(17,33,6,1.36,'warm');
  deck(-5.9,0,5.2,33,.18);deck(5.45,1.8,6.1,29.4,.18);deck(0,15.5,7.1,2,.18);
  deck(6.99,-13.36,3,6.24,.18);deck(0,-15.9,11.0,1.12,.18);
  rail(-3.3,.18,6.9,0,-6.6);rail(2.4,.18,9.3,0,-6.2);
  const panel=tile('#abbab1',.34,.44);
  box(0,.67,-16.32,16.8,1.32,.21,panel);
  for(let row=0;row<6;row++){
    const z=12.9-row*5.25;
    for(const side of [-1,1]){
      const x=side*8.43,angle=-side*Math.PI/2;
      if(row!==1)arch(x,.18,z,2.0,2.91,angle,standard('#f0e7d6'),standard('#d5cebb',{metalness:.08,roughness:.42}));
      box(side*8.22,3.55,z+.85,.29,.5,.3,luminous('#ffde9b',2.1));
      point('#ffcb85',41,side*7.94,3.51,z+.85,8);
    }
  }
  const path=spiral(.45,-7,6.8,.77,2.42,1.52,-1.4);path.push([.1,.4,-3.6],[.3,.13,-1.6]);
  const aperture=addMesh(new T.CircleGeometry(2.3,32),luminous('#203232'),.45,5.953,-7,false);aperture.rotation.x=Math.PI/2;
  slide(path,'#eee3ac',2,{radius:.68,open:true,striped:true});
  portal(-8.45,.18,7.65,Math.PI/2,1);portal(8.45,.18,7.65,-Math.PI/2,2);portal(0,.18,-16.18,0,7);
  point('#66bc80',56,.2,-.9,-9,12);
}

function gallery() {
  shell();
  const stepsTile=tile('#d5e6e9',.24,.36);
  deck(0,11.47,11,6.06,1.14,stepsTile);
  stairs(0,8.11,11,11,.95,-.19,.7,-1,stepsTile);
  deck(0,-7,11,15,-1.15,stepsTile);
  deck(-4.5,-5.5,2,15.6,.26);deck(4.5,-5.5,2,15.6,.26);deck(0,-13.9,11,1.2,.26);
  const red=standard('#a83d42',{roughness:.35,metalness:.28});
  for(const side of [-1,1]){
    const x=side*4.05;
    pipe([[x,2.09,10],[x,2.03,8.18],[x,1.06,4.64],[x,.12,.76]],.067,red,30);
    for(let index=0;index<6;index++){
      const z=9.7-index*1.74, h=2.09-Math.max(0,9-z)*.27;
      pipe([[x,h,z],[x,h-1,z]],.044,red,2);
    }
    for(let index=0;index<6;index++){
      if(index===1)continue;
      picture(side*5.41,2.82,10.9-index*4.25,-side*Math.PI/2,1.48,1.08,index+(side>0?1:0));
    }
  }
  for(const z of [10,1.5,-8.5])lamp(0,5.89,z,2.05,.57,'#d5edf4',64);
  addMesh(new T.CylinderGeometry(.32,.41,.15,20),luminous('#caf9ff',2.84),0,-1.04,-7.2,false);
  point('#85dfff',51,0,-.83,-7.2,9);beam([0,-.91,-7.2],[1.0,2.8,-5.2],1.12,'#a6edff',.17);
  picture(0,3,-14.41,0,2.25,1.55,1);
  portal(-5.45,1.14,11.8,Math.PI/2,0);portal(5.45,1.14,11.8,-Math.PI/2,8);portal(2.1,.26,-14.449,0,2);
  ladder(4.0,-1.12,-7,1.39,-Math.PI/2,2);
}

function skyDome() {
  const material=new T.ShaderMaterial({side:T.BackSide,depthWrite:false,
    vertexShader:`varying vec3 skyDir;void main(){skyDir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec3 skyDir;void main(){vec3 v=normalize(skyDir);vec3 sky=mix(vec3(.64,.82,.91),vec3(.21,.49,.77),smoothstep(.02,.8,v.y));vec2 uv=v.xz/(.45+max(0.,v.y));float cloud=sin(uv.x*12.+sin(uv.y*8.))+sin(uv.y*14.+uv.x*3.)+sin(uv.x*23.-uv.y*17.)*.42+sin(uv.x*43.+uv.y*37.)*.2;float haze=smoothstep(.2,1.6,cloud)*smoothstep(-.08,.4,v.y);gl_FragColor=vec4(mix(sky,vec3(.95,1.,1.),haze*.85),1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    }`});
  addMesh(new T.SphereGeometry(87,32,18),material,0,0,0,false);
}

function river() {
  shell({ceiling:false});skyDome();
  const [width,,depth]=world.level.size;
  const white=tile('#eef3ef',.29,.36);
  const riverEdge=[],path=seeded(74);
  for(let row=0;row<29;row++){
    const z=-16.45+row*1.17, center=2.5*Math.sin(z*.229)+.7*Math.cos(z*.45), half=4.25+.95*Math.cos(z*.16);
    for(const side of [-1,1]){
      const bank=side*width/2, edge=center+side*half;
      deck((edge+bank)/2,z,Math.abs(edge-bank),1.185,.20,world.tile);
      riverEdge.push([edge,.19,z,.31,.29,1.22]);
    }
  }
  boxes(riverEdge,white);
  deck(0,16.27,width,1.46,.2,white);deck(0,-16.55,width,.9,.2,white);
  const pink=standard('#efadc5',{roughness:.38});
  const framing=[];for(let step=0;step<=30;step++){const angle=Math.PI*step/30;framing.push([Math.cos(angle)*5.4,3.1+Math.sin(angle)*3.4,-3.9]);}
  pipe(framing,.39,pink,46);
  for(const side of [-1,1]){
    box(side*5.4,1.56,-3.9,.77,3.13,.77,pink);
    for(let col=0;col<5;col++){
      const x=side*(8.6+path()*1.2),z=-12+col*5.75;
      const mat=standard(['#efd292','#e8b3c8','#93d5bc','#b1b5e7','#e8af93'][col],{roughness:.36});
      addMesh(new T.CylinderGeometry(.58,.64,7.75,26),mat,x,4.07,z);
      addMesh(new T.CylinderGeometry(.73,.73,.23,26),white,x,.31,z);
    }
  }
  const main=spiral(-2.8,-8.8,8.4,.9,2.25,2.08,2.0);main.push([-1.7,.55,-5.01],[-.85,.3,-2.8]);
  const riverCurve=slide(main,'#77c778',1,{radius:.84,open:true});
  const greenRail=[];
  for(let index=0;index<=53;index++){
    const at=index/53, center=riverCurve.getPointAt(at), lateral=V(0,1,0).cross(riverCurve.getTangentAt(at)).normalize();
    greenRail.push(center.addScaledVector(lateral,.82));
  }
  pipe(greenRail,.118,standard('#f5a052',{roughness:.32}),80);
  rail(6.45,.2,11.2,0,-2.65);genericDoors({farX:-8});
  point('#c6edff',76,5,6,3,19);
}

function pastel() {
  shell();
  const stripes=['#a4ddbf','#e6aebe','#f7dda0','#a8c9e1'];
  const ribs=[];const mosaic=[];const random=seeded(113);
  for(const side of [-1,1])for(let index=0;index<86;index++){
    const z=-15.8+index*.37;
    ribs.push([side*8.93,3.03,z,.12,6.04,.345,0,stripes[(Math.floor(index/8)+(side===1?2:0))%4]]);
  }
  for(let column=0;column<28;column++)for(let row=0;row<49;row++){
    const x=-8.5+column*.63,z=-15.13+row*.63;
    mosaic.push([x,-2.49,z,.61,.033,.61,0,random()<.72?stripes[(column+Math.floor(random()*4)+row)%4]:'#c4dcd5']);
  }
  boxes(ribs,standard('#fff',{roughness:.36}));boxes(mosaic,standard('#c8e5df',{roughness:.33}));
  deck(0,14.42,18,3.16,.2);deck(-7.55,0,2.9,25.7,.2);deck(7.55,0,2.9,25.7,.2);deck(0,-15,18,2,.2);
  stripeCeiling(18,32,8,2.32);
  picture(0,3.86,-15.91,0,6.45,3.68,2,true);
  point('#9dffe5',96,0,4.07,-14,14);
  slide([[-8.9,6.72,-9.4],[-7.36,5.98,-7.0],[-6.59,5.64,-3.97],[-6.5,3.16,-1.2],[-5.67,1.02,1.58],[-4.1,.34,4.28]],'#64c786',3,{radius:.77,open:true});
  for(let index=0;index<4;index++)lamp(2,7.93,10-index*7,2.16,.63,index%2?'#ffcada':'#e1fff0',59);
  portal(-8.855,.2,6,Math.PI/2,4);portal(8.855,.2,6,-Math.PI/2,3);portal(5,.2,-15.95,0,0);
}

function courtyard() {
  shell({ceiling:false});
  const rose=tile('#eecad7',.35,.29);
  const white=standard('#eef5ee',{roughness:.29,metalness:.14});
  deck(0,13.0,25,4,.20,rose);deck(-10.9,0,3.2,22,.20,rose);deck(10.5,0,4.0,22,.20,rose);deck(0,-13,25,4,.20,rose);
  const balcony=[];
  for(const side of [-1,1]){
    deck(side*11.52,-4.8,1.94,13.8,4.1,rose,3.75);
    for(let offset=0;offset<4;offset++)rail(side*10.55,4.1,-11.7+offset*3.43,0,3.43,white);
    for(let index=0;index<5;index++)balcony.push([side*10.87,2.06,-11.5+index*3.34,.25,4.13,.24]);
  }
  boxes(balcony,rose,true);
  for(let offset=0;offset<4;offset++)rail(-9+offset*4.5,.20,-10.96,4.5,0,white);
  rail(4.25,.20,11,5.98,0,white);rail(-10.42,.2,11,6.17,0,white);
  slide([[-10.9,4.78,-11.06],[-8.64,4.62,-9.28],[-7.56,3.8,-5.53],[-7.26,1.95,-1.75],[-5.95,.675,1.54],[-4.66,.58,3.62]],'#7ec5ed',0,{radius:1.07,open:true});
  portal(-12.445,.2,6,Math.PI/2,7,'glass');portal(12.445,.2,6,-Math.PI/2,5,'glass');
  for(const x of [-6.55,0,6.55]){
    if(x===0)portal(x,.2,-14.945,0,0,'glass');
    else arch(x,.2,-14.94,2.13,3.06,0,white,standard('#81bdce',{roughness:.13,metalness:.32}));
  }
  ladder(-10.2,.2,-9.7,3.9,Math.PI/2);
  for(const side of [-1,1])for(const z of [-8.5,3,11])point(side===1?'#ffd0e2':'#afdfff',72,side*9.75,5.9,z,13);
  water(9.7,true);
}

const rooms=[rainbowRoom,atrium,exitRoom,tunnel,office,gallery,river,pastel,courtyard];

function disposeRoom(previous) {
  if(!previous)return;
  const geometries=new Set(),materials=new Set(),textures=new Set();
  previous.scene.traverse((object)=>{
    if(object.isReflector){object.dispose();}
    if(object.isInstancedMesh)object.dispose();
    if(object.shadow)object.shadow.dispose();
    if(object.geometry && object.geometry!==unitBox)geometries.add(object.geometry);
    if(object.material && !object.isReflector){
      materials.add(object.material);
      if(object.material.map)textures.add(object.material.map);
    }
  });
  for(const geometry of geometries)geometry.dispose();
  for(const material of materials)material.dispose();
  for(const texture of textures)texture.dispose();
}

function loadRoom(index) {
  if(!renderer || index<0 || index>=levels.length)return;
  const previous=world, level=levels[index];
  active=index;
  const scene=new T.Scene();
  scene.background=new T.Color(level.air);
  scene.fog=new T.Fog(level.air,index===1?5:9,index===1?42:60);
  scene.environment=env.texture;
  scene.environmentIntensity=[.78,.36,.48,.59,.45,.47,.75,.59,.63][index];
  world={level,scene,actions:[],surfaces:[],bobbing:[],reflecting:false};
  world.tile=tile(level.tile);
  world.wall=tile(level.tile,index===1?1.43:index===2?.66:.48,index===1?.77:.38,index===1?.29:.075);
  world.bottom=tile(new T.Color(level.pool).lerp(new T.Color('#c3d9d1'),.57),index===2?.14:.37,.48,.21);
  world.ceil=tile(new T.Color(level.tile).lerp(new T.Color('#e8eee9'),.24),index===3?.41:2,.54);
  world.trim=standard(new T.Color(level.tile).multiplyScalar(.65),{roughness:.54});
  world.metal=standard('#d5e7e3',{roughness:.23,metalness:.74});
  const ambient=new T.HemisphereLight(level.sky,level.pool,index===1?.73:1.12);
  scene.add(ambient);
  const sun=new T.DirectionalLight(level.sky,[2.25,2.7,.76,.97,.58,.78,2.3,.84,1.22][index]);
  sun.position.set(-8,level.size[1]-1.25,7);sun.target.position.set(3,0,-8);
  sun.castShadow=true;sun.shadow.mapSize.setScalar(coarse?768:1536);sun.shadow.bias=-.00023;sun.shadow.normalBias=.047;sun.shadow.radius=2.1;
  sun.shadow.camera.left=-23;sun.shadow.camera.right=23;sun.shadow.camera.top=23;sun.shadow.camera.bottom=-23;sun.shadow.camera.near=.45;sun.shadow.camera.far=55;
  sun.shadow.autoUpdate=false;sun.shadow.needsUpdate=true;scene.add(sun,sun.target);
  rooms[index]();
  water();
  pass.scene=scene;
  const [x,y,z,nextYaw,nextPitch]=level.start;
  feet.set(x,y,z);yaw=nextYaw;pitch=nextPitch;velocityY=0;grounded=true;wasSwimming=false;nearest=null;walkClock=0;
  $('waterline').hidden=true;$('hint').hidden=true;
  camera.rotation.set(pitch,yaw,0,'YXZ');camera.position.set(x,y+1.65,z);
  renderer.shadowMap.needsUpdate=true;
  $('levels').value=index;
  $('level-code').textContent=`Локация ${code(index)}`;
  $('level-title').textContent=level.name;
  $('map-code').textContent=`${code(index)} / 09`;
  $('map-title').textContent=level.name;
  for(const [position,button] of [...$('zone-steps').children].entries())button.setAttribute('aria-current',position===index?'true':'false');
  disposeRoom(previous);
}

function updateSize() {
  if(!renderer)return;
  const width=innerWidth,height=innerHeight;
  const ratio=Math.min(devicePixelRatio,coarse?1.18:1.55,Math.sqrt((coarse?1.05:2.9)*1e6/(width*height)));
  renderer.setPixelRatio(ratio);renderer.setSize(width,height);
  composer.setPixelRatio(ratio);composer.setSize(width,height);
  camera.aspect=width/height;camera.fov=camera.aspect<.85?75:62;camera.updateProjectionMatrix();
}

function initialize() {
  renderer=new T.WebGLRenderer({antialias:!coarse,alpha:false,powerPreference:'high-performance'});
  renderer.outputColorSpace=T.SRGBColorSpace;renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.13;
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
  $('scene').appendChild(renderer.domElement);
  camera=new T.PerspectiveCamera(62,1,.045,105);camera.rotation.order='YXZ';
  const factory=new T.PMREMGenerator(renderer), studio=new RoomEnvironment();
  env=factory.fromScene(studio,.075);studio.dispose();factory.dispose();
  composer=new EffectComposer(renderer);pass=new RenderPass(new T.Scene(),camera);
  bloom=new UnrealBloomPass(new T.Vector2(1,1),coarse?.2:.28,.53,.89);output=new OutputPass();
  composer.addPass(pass);composer.addPass(bloom);composer.addPass(output);
  updateSize();loadRoom(0);
  let previous=performance.now();
  renderer.setAnimationLoop((time)=>{
    const dt=Math.min(.046,Math.max(.001,(time-previous)/1000));previous=time;
    if(document.hidden)return;
    elapsed+=dt;
    if(!paused){
      clock.value+=dt;
      for(const node of world.bobbing){node.object.position.y=node.y+Math.sin(clock.value*1.85+node.phase)*node.amount;node.object.rotation.z=Math.sin(clock.value*1.3+node.phase)*.067;}
      if(playing)updatePlayer(dt);
      else updateIntro();
      if(transition)updateTransition(dt);
    }
    if(audio)updateAudio();
    composer.render(dt);
  });
}

function updateIntro() {
  const [x,y,z,viewYaw,viewPitch]=world.level.start;
  const portrait=camera.aspect<.82 && active===0;
  camera.position.set(x+(portrait?4.5:0)+Math.sin(elapsed*.27)*.13,y+2.14,z+(portrait?1.9:0));
  camera.rotation.set(viewPitch+Math.sin(elapsed*.37)*.012+(.018),portrait?-.13:viewYaw+Math.sin(elapsed*.22)*.015,0,'YXZ');
}

function floorAt(x,z,upper=Infinity) {
  let height=-2.51;
  for(const surface of world.surfaces){
    if(surface.top>height && surface.top<=upper && Math.abs(x-surface.x)<=surface.width*.5+.06 && Math.abs(z-surface.z)<=surface.depth*.5+.06)height=surface.top;
  }
  return height;
}

function blocked(x,z,y) {
  for(const surface of world.surfaces){
    if(surface.top<=y+.34 || surface.base>=y+1.52)continue;
    if(Math.abs(x-surface.x)<surface.width*.5+.10 && Math.abs(z-surface.z)<surface.depth*.5+.10)return true;
  }
  return false;
}

function updatePlayer(dt) {
  if(ride){updateRide(dt);return;}
  if(transition){jumpQueued=false;return;}
  const [width,height,depth]=world.level.size;
  const crouch=keys.has('KeyC');
  const run=keys.has('ShiftLeft')||keys.has('ShiftRight')||touchRun;
  const waterHere=floorAt(feet.x,feet.z)<-.1;
  const swimming=waterHere && feet.y<.12;
  const dive=crouch || touchRun;
  const strafe=(keys.has('KeyD')||keys.has('ArrowRight')?1:0)-(keys.has('KeyA')||keys.has('ArrowLeft')?1:0)+joy.x;
  const ahead=(keys.has('KeyW')||keys.has('ArrowUp')?1:0)-(keys.has('KeyS')||keys.has('ArrowDown')?1:0)-joy.y;
  const isMoving=Math.hypot(strafe,ahead)>.055;
  const speed=swimming?(run?4.6:3.2):crouch?2.0:run?7.3:4.25;
  const slowdown=speed*dt/Math.max(1,Math.hypot(strafe,ahead));
  motion.set(Math.cos(yaw)*strafe-Math.sin(yaw)*ahead,0,-Math.sin(yaw)*strafe-Math.cos(yaw)*ahead).multiplyScalar(slowdown);
  if(swimming && active===6){motion.z-=.49*dt;motion.x-=Math.cos(feet.z*.229)*.28*dt;}
  const nextX=clamp(feet.x+motion.x,-width*.5+.25,width*.5-.25);
  const nextZ=clamp(feet.z+motion.z,-depth*.5+.25,depth*.5-.25);
  if(!blocked(nextX,feet.z,feet.y))feet.x=nextX;
  if(!blocked(feet.x,nextZ,feet.y))feet.z=nextZ;
  const limit=floorAt(feet.x,feet.z,feet.y+.36);
  if(swimming){
    const rise=keys.has('Space')||touchRise||jumpQueued;
    const neutral=-1.21;
    const aim=rise?.105:dive?Math.max(limit,-2.36):neutral;
    velocityY=mix(velocityY,clamp((aim-feet.y)*3.9,-2.55,3.3),Math.min(1,dt*6.2));
    feet.y=Math.min(.109,Math.max(limit,feet.y+velocityY*dt));
    grounded=false;
  }else{
    if(jumpQueued&&grounded){velocityY=5.25;grounded=false;}
    velocityY-=14.9*dt;
    const oldHeight=feet.y;
    feet.y=clamp(feet.y+velocityY*dt,-2.51,height-2.4);
    if(feet.y<=limit && (velocityY<=0 || oldHeight<limit)){feet.y=limit;velocityY=0;grounded=true;}
    else grounded=false;
  }
  jumpQueued=false;
  if(swimming&&!wasSwimming)splash(.79);
  wasSwimming=swimming;
  if(isMoving){
    const next=walkClock+dt*(swimming?6.5:run?13.7:9.1);
    if(swimming && Math.floor(walkClock/Math.PI)<Math.floor(next/Math.PI))splash(.16);
    walkClock=next;
  }
  const eye=crouch&&!swimming?1.05:1.65;
  const bob=isMoving&&(grounded||swimming)?Math.sin(walkClock)*(swimming?.023:.046):0;
  camera.position.set(feet.x,mix(camera.position.y,feet.y+eye+bob,Math.min(1,dt*15)),feet.z);
  camera.rotation.set(pitch,yaw,0,'YXZ');
  const underwater=camera.position.y<-.019;
  const fog=world.scene.fog;
  fog.color.set(underwater?world.level.pool:world.level.air);fog.near=underwater?1.2:active===1?5:9;fog.far=underwater?18:active===1?42:60;
  $('waterline').hidden=!underwater;
  findAction();
}

function findAction() {
  let best=null, metric=Infinity;
  forward.set(-Math.sin(yaw),0,-Math.cos(yaw));
  for(const candidate of world.actions){
    cursorPosition.set(candidate.x-feet.x,0,candidate.z-feet.z);
    const distance=cursorPosition.length();
    if(distance>candidate.radius || Math.abs(candidate.y-feet.y)>(candidate.kind==='slide'?6.8:candidate.kind==='ladder'?candidate.height+1.65:2.8))continue;
    const direction=distance>.23?cursorPosition.dot(forward)/distance:1;
    if(direction<-.26 && distance>1.08)continue;
    const score=distance+(1-direction)*.52;
    if(score<metric){metric=score;best=candidate;}
  }
  if(nearest===best)return;
  nearest=best;
  const hint=$('hint');hint.hidden=!best;
  if(best){
    const name=best.target===null?'':levels[best.target].name;
    const action=best.kind==='slide'?`Съехать через стену → ${name}`:best.kind==='door'?`Открыть дверь → ${name}`:name?`Лестница → ${name}`:'Подняться по лестнице';
    hint.textContent=(coarse?'':'E · ')+action;
  }
}

function selectRoom(index) {
  if(!world || index===active || index<0 || index>=levels.length)return;
  ride=null;transition=null;$('fade').classList.remove('on');
  loadRoom(index);
}

function performAction() {
  if(!playing || paused || !nearest || ride || transition)return;
  const entry=nearest;
  $('hint').hidden=true;nearest=null;
  if(entry.kind==='slide'){
    ride={entry,time:0,duration:clamp(entry.curve.getLength()/9,2.15,6.2),phase:'tube',start:camera.position.clone()};
    splash(.25);
  }else if(entry.kind==='ladder'&&entry.target!==null){
    ride={entry,time:0,duration:.88,phase:'ladder',start:camera.position.clone(),destination:V(feet.x,entry.y+entry.height+.09,feet.z)};
  }else if(entry.kind==='ladder'&&entry.target===null){
    const onTop=feet.y>entry.y+entry.height-.55;
    const [width,,depth]=world.level.size;
    let bestX=feet.x,bestZ=feet.z,bestDistance=Infinity;
    const upper=entry.y+entry.height+.45;
    for(let step=0;step<16;step++)for(const radius of [.68,1.18,1.68,2.18]){
      const angle=step/16*twoPi,x=entry.x+Math.cos(angle)*radius,z=entry.z+Math.sin(angle)*radius;
      if(Math.abs(x)>width/2-.28 || Math.abs(z)>depth/2-.28)continue;
      const floor=floorAt(x,z,upper);
      const eligible=onTop?floor<upper-.82:floor>upper-.86;
      if(eligible && radius<bestDistance){bestX=x;bestZ=z;bestDistance=radius;}
    }
    ride={entry,time:0,duration:.83,phase:'ladder',start:camera.position.clone(),destination:V(bestX,onTop?Math.max(-1.24,entry.y+.08):entry.y+entry.height+.06,bestZ)};
  }else{
    transition={target:entry.target,time:0,loaded:false};$('fade').classList.add('on');
  }
}

function updateTransition(dt) {
  transition.time+=dt;
  if(transition.time>=.22 && !transition.loaded){transition.loaded=true;loadRoom(transition.target);$('fade').classList.remove('on');}
  if(transition.time>.47)transition=null;
}

function updateRide(dt) {
  const current=ride;
  current.time+=dt;
  const progress=clamp(current.time/current.duration,0,1);
  if(current.phase==='ladder'){
    const ease=progress*progress*(3-2*progress);
    camera.position.copy(current.start).lerp(current.destination.clone().add(V(0,1.65,0)),ease);
    if(progress>=1){
      feet.copy(current.destination);ride=null;
      if(current.entry.target!==null){transition={target:current.entry.target,time:0,loaded:false};$('fade').classList.add('on');}
    }
    return;
  }
  if(current.phase==='landing'){
    camera.position.copy(current.destination).addScaledVector(current.direction,(1-progress)*-3.5);
    camera.position.y+=Math.pow(1-progress,1.5)*2.15;
    camera.rotation.set(pitch-.29*Math.sin(progress*Math.PI),yaw,Math.sin(progress*Math.PI)*.045,'YXZ');
    if(progress>=1){splash(.78);ride=null;}
    return;
  }
  const route=current.entry.curve;
  const portion=Math.min(1,progress*1.11);
  const position=route.getPointAt(portion);
  const direction=route.getTangentAt(Math.min(.998,portion));
  const blend=clamp(progress*11,0,1);
  camera.position.copy(current.start).lerp(position,blend);
  const orient=Math.atan2(-direction.x,-direction.z);
  const shortest=Math.atan2(Math.sin(orient-yaw),Math.cos(orient-yaw));
  yaw+=shortest*Math.min(1,dt*10);
  pitch=mix(pitch,Math.atan2(direction.y,Math.hypot(direction.x,direction.z)),Math.min(1,dt*9));
  camera.rotation.set(pitch,yaw,Math.sin(portion*13)*.11*blend,'YXZ');
  if(progress>.73)$('fade').classList.add('on');
  if(progress>=.89){
    loadRoom(current.entry.target);
    const [width,,depth]=world.level.size;
    const direction=V(-Math.sin(yaw),0,-Math.cos(yaw));
    const destination=feet.clone().add(V(0,1.65,0));
    destination.x=clamp(destination.x,-width/2+.3,width/2-.3);
    destination.z=clamp(destination.z,-depth/2+3.72,depth/2-3.72);
    ride={phase:'landing',time:0,duration:.77,destination,direction};
    feet.x=destination.x;feet.z=destination.z;
    feet.y=floorAt(feet.x,feet.z,feet.y+.4);
    if(feet.y<-1.22)feet.y=-1.22;
    destination.y=feet.y+1.65;
    $('fade').classList.remove('on');
  }
}

function noiseSource(loop=false) {
  const source=audio.createBufferSource();source.buffer=audioBuffer;source.loop=loop;return source;
}

function enableAudio(){
  const Context=window.AudioContext||window.webkitAudioContext;
  if(!Context)return false;
  if(!audio){
    audio=new Context();
    const length=audio.sampleRate*5, random=seeded(390);
    audioBuffer=audio.createBuffer(1,length,audio.sampleRate);
    const samples=audioBuffer.getChannelData(0);
    let previous=0;
    for(let index=0;index<length;index++){
      previous=(previous+(random()*2-1)*.042)/1.043;
      const edge=Math.min(1,index/(audio.sampleRate*.025),(length-index)/(audio.sampleRate*.025));
      samples[index]=(previous*2.9+(random()-.5)*.47)*edge;
    }
    master=audio.createGain();master.gain.value=0;master.connect(audio.destination);
    streamGain=audio.createGain();streamGain.gain.value=.2;
    streamFilter=audio.createBiquadFilter();streamFilter.type='lowpass';streamFilter.frequency.value=1200;
    streamFilter.connect(streamGain).connect(master);
    const ambientSource=noiseSource(true);ambientSource.connect(streamFilter);ambientSource.start();
  }
  audio.resume().catch(()=>{});
  return true;
}

function updateAudio() {
  const now=audio.currentTime, submerged=world && camera.position.y<0;
  master.gain.setTargetAtTime(soundOn?(paused?.065:.35):0,now,.13);
  streamGain.gain.setTargetAtTime(ride?.48:submerged?.34:.23+Math.sin(elapsed*.8)*.041,now,.23);
  streamFilter.frequency.setTargetAtTime(submerged?420:ride?2300:1350+Math.sin(elapsed*.56)*230,now,.17);
}

function splash(power) {
  if(!soundOn || !audio || audio.state!=='running')return;
  const now=audio.currentTime;
  const burst=noiseSource(), filter=audio.createBiquadFilter(), gain=audio.createGain();
  filter.type='bandpass';filter.Q.value=.72;filter.frequency.setValueAtTime(2100+power*650,now);filter.frequency.exponentialRampToValueAtTime(310,now+.42);
  gain.gain.setValueAtTime(.001,now);gain.gain.linearRampToValueAtTime(.72*power,now+.036);gain.gain.exponentialRampToValueAtTime(.001,now+.58);
  burst.connect(filter).connect(gain).connect(master);burst.start(now,.4,.62);
}

function toggleSound() {
  if(!soundOn){
    try { if(!enableAudio())return; } catch { return; }
  }
  soundOn=!soundOn;
  const label=soundOn?'Выключить звук':'Включить звук';
  $('sound').title=label;$('sound').setAttribute('aria-label',label);$('sound').setAttribute('aria-pressed',String(soundOn));
  $('sound-waves').setAttribute('d',soundOn?'M15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12':'m15 9 6 6m0-6-6 6');
}

let pointerWasLocked=false;
function lockPointer() {
  if(coarse || !renderer || !playing || paused)return;
  const canvas=renderer.domElement;
  if(!canvas.requestPointerLock || document.pointerLockElement===canvas)return;
  try { canvas.requestPointerLock()?.catch?.(()=>{}); } catch {}
}

function resetInput(){
  keys.clear();joy.id=null;joy.x=0;joy.y=0;touchRun=false;touchRise=false;fallbackPointer=null;jumpQueued=false;
  $('nub').style.transform='';
}

function start() {
  if(!world)return;
  $('start').blur();
  playing=true;
  document.body.classList.add('playing');
  showPause(false);
  if(soundOn)enableAudio();
}

function showPause(show) {
  if(show===paused && show)return;
  paused=show;resetInput();
  $('menu').hidden=!show;document.body.classList.toggle('paused',show);
  if(show){$('hint').hidden=true;document.exitPointerLock?.();$('resume').focus();}
  else if(playing){$('resume').blur();nearest=null;lockPointer();}
}

function goHome() {
  playing=false;paused=false;ride=null;transition=null;
  $('menu').hidden=true;$('hint').hidden=true;$('waterline').hidden=true;$('fade').classList.remove('on');
  document.body.classList.remove('playing','paused');
  document.exitPointerLock?.();resetInput();
  if(world)loadRoom(active);
  $('start').focus();
}

function turn(deltaX,deltaY) {
  if(!playing || paused || ride || transition)return;
  yaw-=deltaX*(coarse?.0046:.0023);pitch=clamp(pitch-deltaY*(coarse?.0046:.0023),-1.43,1.43);
}

function setupInput() {
  for(const [index,level] of levels.entries()){
    $('levels').add(new Option(`${code(index)} · ${level.name}`,index));
    const button=document.createElement('button');button.type='button';button.title=level.name;button.setAttribute('aria-label',`${code(index)} · ${level.name}`);button.addEventListener('click',()=>selectRoom(index));$('zone-steps').appendChild(button);
  }
  $('levels').addEventListener('change',(event)=>selectRoom(Number(event.target.value)));
  $('start').onclick=start;$('sound').onclick=toggleSound;
  $('pause').onclick=()=>showPause(!paused);$('resume').onclick=()=>showPause(false);$('home').onclick=goHome;
  $('download').onclick=()=>{
    const file=new Blob([offline],{type:'text/html;charset=utf-8'}), url=URL.createObjectURL(file);
    const download=document.createElement('a');download.href=url;download.download='index.html';document.body.appendChild(download);download.click();download.remove();
    setTimeout(()=>URL.revokeObjectURL(url),35000);
  };
  addEventListener('resize',updateSize);
  addEventListener('blur',resetInput);
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&playing)showPause(true);});
  document.addEventListener('pointerlockchange',()=>{
    const locked=document.pointerLockElement===renderer?.domElement;
    if(pointerWasLocked && !locked && playing && !paused)showPause(true);
    pointerWasLocked=locked;
  });
  document.addEventListener('mousemove',(event)=>{
    if(document.pointerLockElement===renderer?.domElement)turn(event.movementX,event.movementY);
  });
  const movementCodes=new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowLeft','ArrowDown','ArrowRight','KeyC','ShiftLeft','ShiftRight','Space','KeyE']);
  document.addEventListener('keydown',(event)=>{
    if(event.code==='Escape' && !event.repeat && (playing||paused)){
      event.preventDefault();
      if(paused)showPause(false);
      else if(!document.pointerLockElement)showPause(true);
      return;
    }
    if(!playing || paused || /^(SELECT|OPTION|BUTTON)$/.test(document.activeElement?.tagName) || !movementCodes.has(event.code))return;
    event.preventDefault();keys.add(event.code);
    if(event.code==='Space'&&!event.repeat)jumpQueued=true;
    if(event.code==='KeyE'&&!event.repeat)performAction();
  });
  document.addEventListener('keyup',(event)=>keys.delete(event.code));
  $('interact').onclick=performAction;
  for(const [name,setter] of [['jump',(value)=>{touchRise=value;if(value)jumpQueued=true;}],['sprint',(value)=>{touchRun=value;}]]){
    const button=$(name);
    button.addEventListener('pointerdown',(event)=>{event.preventDefault();button.setPointerCapture(event.pointerId);setter(true);});
    for(const type of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(type,()=>setter(false));
  }
  const stick=$('stick');
  const dragStick=(event)=>{
    if(joy.id!==event.pointerId)return;
    const bounds=stick.getBoundingClientRect(), x=event.clientX-bounds.x-bounds.width*.5, y=event.clientY-bounds.y-bounds.height*.5;
    const extent=Math.max(34,Math.hypot(x,y));joy.x=x/extent;joy.y=y/extent;
    $('nub').style.transform=`translate(${joy.x*28}px,${joy.y*28}px)`;
  };
  stick.addEventListener('pointerdown',(event)=>{event.preventDefault();if(joy.id!==null)return;joy.id=event.pointerId;stick.setPointerCapture(event.pointerId);dragStick(event);});
  stick.addEventListener('pointermove',dragStick);
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stick.addEventListener(type,(event)=>{if(event.pointerId===joy.id){joy.id=null;joy.x=0;joy.y=0;$('nub').style.transform='';}});
}

function setupCanvas() {
  const canvas=renderer.domElement;
  canvas.addEventListener('contextmenu',(event)=>event.preventDefault());
  canvas.addEventListener('pointerdown',(event)=>{
    if(!playing || paused || (event.pointerType==='touch' && event.clientX<innerWidth*.43))return;
    if(event.pointerType==='mouse')lockPointer();
    if(document.pointerLockElement===canvas)return;
    event.preventDefault();fallbackPointer={id:event.pointerId,x:event.clientX,y:event.clientY};canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove',(event)=>{
    if(!fallbackPointer || fallbackPointer.id!==event.pointerId || document.pointerLockElement===canvas)return;
    turn(event.clientX-fallbackPointer.x,event.clientY-fallbackPointer.y);fallbackPointer.x=event.clientX;fallbackPointer.y=event.clientY;
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(type,(event)=>{if(fallbackPointer?.id===event.pointerId)fallbackPointer=null;});
  canvas.addEventListener('webglcontextlost',(event)=>{event.preventDefault();if(playing)showPause(true);});
  canvas.addEventListener('webglcontextrestored',()=>{if(world)loadRoom(active);});
}

document.addEventListener('DOMContentLoaded',()=>{
  offline='<!doctype html>\n'+document.documentElement.outerHTML;
  setupInput();
  try { initialize();setupCanvas(); }
  catch (error){
    $('error').textContent='Не удалось запустить 3D. Для игры нужен браузер с включённым WebGL 2.';
    $('error').hidden=false;$('start').disabled=true;
    console.error(error);
  }
});
