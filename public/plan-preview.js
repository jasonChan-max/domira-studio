import * as THREE from './vendor/three.module.js';
import {buildHomeGeometry} from './home-scene.js';

// The review and the editor use exactly the same geometry. The scan is a
// separate, optional comparison layer and never becomes a model texture.
export function createPlanPreview(root){
 const renderer=new THREE.WebGLRenderer({antialias:true,alpha:true});
 const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-1,1,1,-1,.1,250);
 const light=new THREE.DirectionalLight(0xfff7ed,2.25);
 light.position.set(-3,6,4);
 scene.add(light,new THREE.HemisphereLight(0xffffff,0xd5dce5,1.85));
 renderer.setSize(880,704,false);
 root.innerHTML=`<div class="plan-stage"><canvas width="880" height="704" hidden></canvas></div>
 <div class="plan-tools"><button class="secondary" type="button">俯視核對</button>
 <label>旋轉<input type="range" min="-180" max="180" value="22"></label>
 <label hidden>原圖<input type="range" min="0" max="100" value="48"></label></div>`;
 const scan=root.querySelector('canvas'),stage=root.querySelector('.plan-stage');
 stage.prepend(renderer.domElement);
 const toggle=root.querySelector('button'),[rotate,blend]=root.querySelectorAll('input');
 let model,home,source,frame,top=false;
 function release(){
  if(!model)return;
  scene.remove(model);
  const materials=new Set();
  model.traverse(m=>{m.geometry?.dispose();if(m.material)materials.add(m.material);});
  for(const m of materials)m.dispose();
  model=null;
 }
 function draw(){
  const {width:w,depth:d,height:h}=home;
  const a=Number(rotate.value)*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
  const span=top?Math.max(w,d*1.25):Math.max(Math.abs(w*c)+Math.abs(d*s),
    1.25*((Math.abs(w*s)+Math.abs(d*c))*.8+h*.6));
  const half=span*.54;
  camera.left=-half;camera.right=half;camera.top=half*.8;camera.bottom=-half*.8;
  camera.up.set(0,0,-1);
  if(top){camera.position.set(0,100,0);camera.lookAt(0,0,0);}
  else{camera.up.set(0,1,0);camera.position.set(60*s,80+h/2,60*c);camera.lookAt(0,h/2,0);}
  camera.updateProjectionMatrix();
  // Remove the lintel layers for the plan comparison, exposing the openings.
  model.traverse(m=>{if(m.userData.wallPart==='contour')m.visible=!top||m.userData.bottom<1.2;});
  scan.hidden=blend.parentElement.hidden=!(top&&frame&&source);
  if(!scan.hidden){
   const ctx=scan.getContext('2d'),k=scan.width/(2*half);
   ctx.clearRect(0,0,scan.width,scan.height);
   ctx.drawImage(source,frame.x,frame.y,frame.w,frame.h,(scan.width-w*k)/2,(scan.height-d*k)/2,w*k,d*k);
   scan.style.opacity=Number(blend.value)/100;
  }
  renderer.render(scene,camera);
  root.dataset.ready='true';
 }
 toggle.onclick=()=>{
  top=!top;toggle.textContent=top?'返回 3D':'俯視核對';
  rotate.parentElement.hidden=top;draw();
 };
 rotate.oninput=draw;
 blend.oninput=()=>{scan.style.opacity=Number(blend.value)/100;};
 return {
  update(next,canvas,crop){
   release();home=next;source=canvas;frame=crop;
   model=buildHomeGeometry(home);scene.add(model);draw();
  },
  dispose(){release();renderer.dispose();renderer.forceContextLoss();root.replaceChildren();delete root.dataset.ready;}
 };
}
