// Use one runtime for segmentation, detection and the arc classifier.
let runtime;
export function loadOrt(){
 if(runtime)return runtime;
 runtime=new Promise((resolve,reject)=>{
  const ready=()=>{
   const ort=window.ort;
   if(!ort)return reject(new Error('無法初始化本機識別引擎'));
   const cores=navigator.hardwareConcurrency||2;
   ort.env.wasm.numThreads=globalThis.crossOriginIsolated?Math.max(1,Math.min(6,Math.floor(cores/2))):1;
   ort.env.wasm.proxy=typeof Worker!=='undefined';
   resolve(ort);
  };
  if(window.ort)return ready();
  const script=document.createElement('script');
  script.src=new URL('./vendor/ort/ort.wasm.min.js',import.meta.url).href;
  script.onload=ready;
  script.onerror=()=>{
   // Older static hosts don't package the runtime. No image data is sent.
   script.onerror=()=>reject(new Error('無法載入本機識別引擎'));
   script.src='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.js';
  };
  document.head.appendChild(script);
 });
 runtime.catch(()=>{runtime=null;});
 return runtime;
}
