// Keep the threaded runtime same-origin. Only the two editor pages need
// SharedArrayBuffer, so the landing page and sign-in popups stay unchanged.
import {copyFile,mkdir} from 'node:fs/promises';
export const pages=['/studio','/studio.html','/care','/care.html'];
export const runtimeHeaders={
 'Cross-Origin-Opener-Policy':'same-origin',
 'Cross-Origin-Embedder-Policy':'credentialless'
};
export const headerRules=[...pages,'/vendor/ort/*','/vendor/tesseract/*'].map(route=>
 [route,...Object.entries(runtimeHeaders).map(([name,value])=>'  '+name+': '+value)].join('\n')).join('\n')+'\n';
const files=['ort.wasm.min.js','ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm'];
export function runtimeFile(path){
 const name=files.find(f=>path==='/vendor/ort/'+f);
 return name?new URL('../node_modules/onnxruntime-web/dist/'+name,import.meta.url):null;
}
export async function packageRuntime(root){
 const dest=new URL('vendor/ort/',root);
 await mkdir(dest,{recursive:true});
 for(const name of files)await copyFile(runtimeFile('/vendor/ort/'+name),new URL(name,dest));
}
