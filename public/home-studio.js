import {imageGrayFromImageData} from './opening-location.js';
import {arcCropTensor} from './opening-location.js';

// 门弧分类器（2026-12-06）：62 个真门弧 + 62 个窗转角/室内门训练，R(2) 上 13/14 正确。
// onnxruntime-web 的 run() 是异步的，而 classifyOpenings 是同步的——
// 所以先在异步阶段把所有候选框的分数算好，geometryFromSegmentation 只查表。
let arcSessionPromise = null;
function loadArcSession() {
  if (!arcSessionPromise) {
    arcSessionPromise = (async () => {
      try {
        // onnxruntime 由本機引擎載入（segmentWalls 已经跑过，所以 window.ort 应该有）
        const o = globalThis.ort || window.ort;
        if (!o) return null;
        return await o.InferenceSession.create(new URL('./models/door-arc.onnx', import.meta.url).href, { executionProviders: ['wasm'] });
      } catch { return null; }
    })();
  }
  return arcSessionPromise;
}

/** 异步给每个候选框算 P(有弧)，返回 Map<box, score>。 */
async function scoreArcCandidates(boxes, imageRGBA, session) {
  const map = new Map();
  if (!session || !boxes?.length || !imageRGBA) return map;
  try {
    const ort = globalThis.ort;
    const Tensor = ort?.Tensor;
    if (!Tensor) return map;
    for (const b of boxes) {
      const t = arcCropTensor(imageRGBA, b, 64, .6);
      if (!t) continue;
      const input = new Tensor(new Float32Array(t), [1, 3, 64, 64], 'float32');
      const out = await session.run({ input });
      const logits = out?.logits ?? out?.[Object.keys(out)[0]];
      if (!logits?.data || logits.data.length < 2) continue;
      const [a, c] = logits.data;
      const p = 1 / (1 + Math.exp(-(c - a)));
      map.set(b.x + ',' + b.y + ',' + b.w + ',' + b.h, p);
    }
  } catch (e) { console.warn('[arc-classifier]', e); }
  return map;
}

import {createPlanPreview} from './plan-preview.js';
import {API_BASE} from './api-config.js';
import {HOME_KINDS,HOME_COLORS,homeFromAnalysis,validateHome,homePlanSVG,readPlanDimensions} from './home-domain.js';
import {calibratePlan} from './plan-calibration.js';
import {detectStairs} from './plan-stairs.js';
import {measureHome,compareDrawing} from './plan-area.js';
import {readPlanNumbers,estimateScale} from './plan-ocr.js';
import {imageToPixels,detectWalls,snapRoomsToWalls} from './wall-detect.js';
import {loadWallModel,segmentWalls} from './wall-onnx.js';
import {detectDoors} from './door-detect.js';
import {geometryFromSegmentation,homeFromRecognition,labelRecognizedRooms,attachDetectedOpenings,scaleDetectedGeometry} from './floorplan-geometry.js';
const hs=s=>document.querySelector(s),homeEscape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function createHomeStudio({modal,setCleanup,createHome,notify}){
 let sequence=0,controller=null,image=null,analysis=null,draft=null,live=false;
 let viewer=null,pending=0;
 function stop(){cancelAnimationFrame(pending);viewer?.dispose();viewer=null;live=false;sequence++;controller?.abort();controller=null;image=null;analysis=null;draft=null;hs('#floorplan-image')?.removeAttribute('src');hs('#floorplan-review-image')?.removeAttribute('src');}
 const preview=()=>{
  if(!draft)return;
  const areas=draft.measurements;
  hs('#floorplan-measurements').textContent=areas?(draft.areaAudit?'房間多邊形合計 '+draft.areaAudit.shoelace.toFixed(2)+' m² · ':'')+'模型含牆輪廓 '+areas.footprint.toFixed(2)+' m² · 室內地板 '+areas.clear.toFixed(2)+' m²（扣除牆體與窗台）'+(draft.printedArea?' · 圖上面積讀值 '+draft.printedArea+' m²，請核對計算口徑。':''):'';
  const ref=draft.drawingAudit;
  if(areas&&ref){
   const mismatch=Math.abs(draft.width-ref.width)>.001||Math.abs(draft.depth-ref.depth)>.001;
   hs('#floorplan-measurements').textContent+=' 原圖尺寸線 '+ref.width+' × '+ref.depth+' m'+
    (mismatch?'（目前模型 '+draft.width+' × '+draft.depth+' m，保留所填尺寸）':'')+
    (ref.outline?' · 原圖外輪廓估算 '+ref.outline.toFixed(2)+' m²':'')+
    (mismatch?' · 按尺寸線換算，模型含牆 '+ref.footprint.toFixed(2)+' m²，室內地板 '+ref.clear.toFixed(2)+' m²':'')+
    (ref.nearOutline?'。圖上讀值較接近外輪廓，未用作室內地板面積。':'');
  }
  const controls=hs('#floorplan-stairs');
  controls.replaceChildren();
  for(const stair of draft.stairs||[]){
   if(!stair.rooms.every(id=>draft.rooms.some(r=>r.id===id)))continue;
   const label=document.createElement('label'),select=document.createElement('select');
   label.textContent='疑似折返樓梯，按模型高度估算級數及方向，請核對 ';
   ['第一梯段上行','對調上行方向','保留原分隔'].forEach((text,i)=>select.add(new Option(text,String(i))));
   select.value=stair.disabled?'2':stair.reverse?'1':'0';
   select.onchange=()=>{
    stair.rooms.forEach((id,i)=>{
     const r=draft.rooms.find(r=>r.id===id),name=i===2?'緩步台':'樓梯';
     if(r.name===(stair.disabled?stair.originalNames[i]:name))r.name=select.value==='2'?stair.originalNames[i]:name;
    });
    stair.disabled=select.value==='2';stair.reverse=select.value==='1';
    draft.measurements=measureHome(draft);renderRooms();preview();
   };
   label.append(select);controls.append(label);
  }
  hs('#floorplan-preview').innerHTML=homePlanSVG(draft);
  cancelAnimationFrame(pending);
  pending=requestAnimationFrame(()=>{
   if(!live||!draft)return;
   const root=hs('#floorplan-3d');
   try{
    viewer??=createPlanPreview(root);
    viewer.update(draft,image.canvas,draft.source==='onnx-floorplan'?image.wallResult?.frame:null);
   }catch(error){
    console.warn('[plan-preview]',error);viewer?.dispose();viewer=null;
    root.textContent='3D 預覽未能載入，請先展開平面圖核對。';
   }
  });
 };
 function doorEditor(r,index){
 const label={top:'上',right:'右',bottom:'下',left:'左'};
 return `<div class="door-editor" style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;align-items:center">${['top','right','bottom','left'].map(edge=>`<button type="button" data-add-door="${index}:${edge}" title="在${label[edge]}牆加一道門" style="font-size:11px;padding:2px 6px;cursor:pointer">+${label[edge]}門</button><button type="button" data-add-window="${index}:${edge}" title="在${label[edge]}牆加一扇窗" style="font-size:11px;padding:2px 6px;cursor:pointer">+${label[edge]}窗</button>`).join('')}${r.openings.map((o,i)=>`<span style="font-size:11px;padding:2px 6px;background:#eef2ec;border-radius:4px;display:inline-flex;align-items:center;gap:2px">${o.kind==='door'?'門':'窗'}·${label[o.edge]||o.edge}<button type="button" data-remove-opening="${index}:${i}" title="刪除" style="background:none;border:none;cursor:pointer;padding:0 2px">×</button></span>`).join('')}</div>`;
}
 function renderRooms(){hs('#floorplan-rooms').innerHTML=draft.rooms.map((r,index)=>`<div class="floorplan-room-row"${r.excluded?' style="opacity:.55"':''}><div class="floorplan-room-name"><label title="${r.scope==='other'?'鄰戶／公共／設備空間，預設不建入模型；勾選可建入':'建入模型'}"><input type="checkbox" data-include-room="${index}" ${r.excluded?'':'checked'} aria-label="建入 ${homeEscape(r.name)}"> 建入</label><span style="background:${HOME_COLORS[r.kind]}"></span><input aria-label="房間 ${index+1} 名稱" data-home-field="name" data-room-index="${index}" value="${homeEscape(r.name)}" maxlength="40"><button aria-label="移除 ${homeEscape(r.name)}" data-remove-room="${index}">×</button></div><select aria-label="房間 ${index+1} 用途" data-home-field="kind" data-room-index="${index}">${Object.entries(HOME_KINDS).map(([k,label])=>`<option value="${k}" ${k===r.kind?'selected':''}>${label}</option>`).join('')}</select>${Array.isArray(r.polygon)&&r.polygon.length>=3?`<small>辨識輪廓：${r.polygon.length} 點多邊形 · 面積 ${(Number(r.area_sqm)||0).toFixed(2)} m²（下面的寬 ${r.width.toFixed(2)} × 深 ${r.depth.toFixed(2)} 只是外接矩形，不是房間形狀）</small>`:''}${[['x','中心 X'],['z','中心 Z'],['width','寬'],['depth','深']].map(([key,label])=>`<label>${label} / m<input type="number" step=".01" data-home-field="${key}" data-room-index="${index}" value="${r[key].toFixed(2)}" aria-label="房間 ${index+1} ${label}"${Array.isArray(r.polygon)&&r.polygon.length>=3&&(key==='width'||key==='depth')?' readonly title="多邊形房間的寬深是外接矩形，修改無效"':''}></label>`).join('')}<small class="confidence ${r.confidence}">${({high:'高信心',medium:'待核對',low:'低信心'})[r.confidence]||'待核對'} · ${r.openings.length} 個門窗${r.notes?' · '+homeEscape(r.notes):''}</small>${(r.sanity||[]).map(f=>`<small class="floorplan-sanity" role="alert" style="display:block;color:#9a5b13">⚠ ${homeEscape(f.text)}</small>`).join('')}${r.areaEstimated?'<small style="display:block;color:#9a5b13">面積為逾時降級估算，請按原圖印刷面積核對。</small>':''}${doorEditor(r,index)}</div>`).join('');document.querySelectorAll('[data-home-field]').forEach(input=>input.onchange=()=>{const room=draft.rooms[Number(input.dataset.roomIndex)],key=input.dataset.homeField;room[key]=['name','kind'].includes(key)?input.value:Number(input.value);if(['x','z'].includes(key)&&draft.measurements)draft.measurements=measureHome(draft);room.purpose=['bedroom','dining','work'].includes(room.kind)?room.kind:'living';preview();});document.querySelectorAll('[data-home-field]').forEach(input=>input.oninput=input.onchange);document.querySelectorAll('[data-remove-room]').forEach(button=>button.onclick=()=>{draft.rooms.splice(Number(button.dataset.removeRoom),1);draft.measurements=measureHome(draft);renderRooms();preview();});document.querySelectorAll('[data-include-room]').forEach(box=>box.onchange=()=>{draft.rooms[Number(box.dataset.includeRoom)].excluded=!box.checked;renderRooms();preview();});document.querySelectorAll('[data-add-door]').forEach(button=>button.onclick=()=>{const[ri,edge]=button.dataset.addDoor.split(':');draft.rooms[Number(ri)].openings.push({kind:'door',edge,offset:.4,width:.2});renderRooms();preview();});document.querySelectorAll('[data-add-window]').forEach(button=>button.onclick=()=>{const[ri,edge]=button.dataset.addWindow.split(':');const room=draft.rooms[Number(ri)];room.openings.push({kind:'window',edge,offset:.3,width:.4});if(room.sanity)room.sanity=room.sanity.filter(f=>f.code!=='no-window');renderRooms();preview();});document.querySelectorAll('[data-remove-opening]').forEach(button=>button.onclick=()=>{const[ri,oi]=button.dataset.removeOpening.split(':');draft.rooms[Number(ri)].openings.splice(Number(oi),1);renderRooms();preview();});}
 async function detectImageWalls(upload, ticket){
  try{
   const model=await loadWallModel(new URL('./models/unet-int8.onnx',import.meta.url).href);
   if(!live||ticket!==sequence||upload!==image)return null;
   const result=await segmentWalls(upload.canvas,{session:model});
   if(!live||ticket!==sequence||upload!==image)return null;
   // 牆體畫法預檢（2026-11-16）：v19 只認「實心牆」——訓練集 44 張的 wall 佔比中位 9.6%。
   // 建築製圖的細線輪廓（房屋署標準型大廈、歷史圖紙）在 512 縮放下牆線不足 1 像素，
   // 模型會把整片判成地板：實測 6 張公屋標準層 wall 只有 0.5–0.8%，輸出全廢。
   // 裁房子放大也救不回來（letterbox 又縮回 512，1.09%→1.11%）。
   // 3% 這條線是量出來的：能切的（印度 2BHK 3.86%、EWE 8.6%、酷家樂 6–12%）都在上面，
   // 崩掉的（A04 2.56%、Simon 2.9%、Putnam 1.44%、公屋 0.5–0.8%）都在下面。
   result.wallRatio=result.width*result.height?result.stats.wall/(result.width*result.height):0;
   result.weakWalls=result.wallRatio<.03;
   const marked=document.createElement('canvas');
   marked.width=result.width;marked.height=result.height;
   const context=marked.getContext('2d');
   context.drawImage(upload.canvas,0,0);
   const overlay=context.getImageData(0,0,result.width,result.height);
   // 五色分割預覽（2026-11-17）：原本只把牆塗紅，看不出「模型切了幾間」。
   // 現在 floor/wall/door/window 都按標註調色盤半透明疊在原圖上，outside 保留原圖，
   // 核對時可以直接比對「原圖這裡是甚麼」與「模型判成甚麼」。alpha：牆／門／窗 0.72、地板 0.28。
   const OVERLAY=[[200,200,200,.28],[255,60,60,.72],[60,120,255,.72],[60,220,120,.72],[0,0,0,0]];
   for(let pixel=0;pixel<result.mask.length;pixel++){
    const spec=OVERLAY[result.mask[pixel]];
    if(!spec[3])continue;
    const i=pixel*4,a=spec[3],b=1-a;
    overlay.data[i]=Math.round(overlay.data[i]*b+spec[0]*a);
    overlay.data[i+1]=Math.round(overlay.data[i+1]*b+spec[1]*a);
    overlay.data[i+2]=Math.round(overlay.data[i+2]*b+spec[2]*a);
   }
   context.putImageData(overlay,0,0);
   const markedUrl=marked.toDataURL('image/png');
   for(const id of ['#floorplan-wall-upload','#floorplan-wall-review']){
    const preview=hs(id);
    preview.hidden=!(result.stats.wall||result.stats.floor);
    preview.querySelector('img').src=markedUrl;
   }
   hs('#floorplan-wall-status').textContent=result.weakWalls
    ?'這張圖的牆體只佔畫面 '+(result.wallRatio*100).toFixed(1)+'%，屬於細線畫法（建築圖紙常見），模型辨識不可靠。請改用實心牆的戶型圖（設計軟體或裝修平台導出）。'
    :result.stats.wall
     ?(result.calibrated?'Domira 牆體模型已完成辨識。':'基礎牆體模型已完成辨識。')+' 灰＝地板、紅＝牆、藍＝門、綠＝窗（疊在原圖上，未上色處模型判為屋外）。'
     :'模型未辨識到牆體，請改用更清晰的單層圖紙。';
   // 门窗独立回退；检测服务不可用时仍能利用已完成的分割，不能让上传流程整段失败。
   let boxes=[];
   try{boxes=await detectDoors(upload.canvas,{modelUrl:new URL('./models/yolo-doors-int8.onnx',import.meta.url).href});}catch(error){console.warn('[opening-detect]',error);}
   if(!live||ticket!==sequence||upload!==image)return null;
   const rgba=upload.canvas.getContext('2d').getImageData(0,0,result.width,result.height);
    const gray=imageGrayFromImageData(rgba);
   // 预计算门弧分数（异步），几何阶段只查表
   const arcScores=await scoreArcCandidates(boxes,rgba,await loadArcSession());
   const arcClassifier=arcScores.size?((box)=>arcScores.get([box.x,box.y,box.w,box.h].join(','))??NaN):undefined;
   upload.planGray=gray;
   const geom=geometryFromSegmentation(result,boxes,{imageGray:gray,arcClassifier});
   return {...geom,source:result.calibrated?'Domira 牆體模型':'基礎牆體模型',weakWalls:result.weakWalls,wallRatio:result.wallRatio,arcDebug:{boxes:boxes.length,scored:arcScores.size,hasClassifier:!!arcClassifier,sample:arcScores.size?[...arcScores.values()].slice(0,5):[]}};
  }catch(error){
   console.warn('[wall-model]',error);
   if(live&&ticket===sequence&&upload===image)hs('#floorplan-wall-status').textContent='牆體預覽暫時無法載入，仍可分析房間與尺寸。';
   return null;
  }
 }
   // 把 mask 的房間輪廓匹配到 AI 房間，寫成 0-1000 座標的 polygon。
  //
  // 用「重疊面積」而不是「中心最近」：AI 的 rect 和 mask 的連通域劃分本來就不一致
  // （AI 把開放式客餐廳拆成客廳＋餐廳，v7 可能只認成一塊），按中心匹配會把隔壁的
  // 輪廓安到這間身上——2026-11-11 實測臥室配到左邊那間、形狀整個錯位。
  // polygon 只能用一次，配不到就退回矩形（寧可方，不要錯）。
  function attachPolygons(rooms,polys,segW,segH){
   if(!Array.isArray(polys)||!polys.length||!segW||!segH)return rooms;
   const used=new Set();
   return rooms.map(room=>{
    const b=room.rect;if(!b)return room;
    const rx0=b.x/1000*segW,ry0=b.y/1000*segH,rx1=(b.x+b.w)/1000*segW,ry1=(b.y+b.h)/1000*segH;
    const rectArea=Math.max(1,(rx1-rx0)*(ry1-ry0));
    let best=null,bestScore=0;
    for(let i=0;i<polys.length;i++){
     if(used.has(i))continue;
     const p=polys[i];
     if(!p||!Array.isArray(p.polygon)||p.polygon.length<3||!Array.isArray(p.bbox))continue;
     const [px0,py0,px1,py1]=p.bbox;
     const ix=Math.max(0,Math.min(rx1,px1)-Math.max(rx0,px0));
     const iy=Math.max(0,Math.min(ry1,py1)-Math.max(ry0,py0));
     const inter=ix*iy;
     if(inter<=0)continue;
     // 以「與 AI 矩形重疊的比例」為主，避免大房間吃掉小房間的輪廓
     const score=inter/rectArea;
     if(score>bestScore){bestScore=score;best=i;}
    }
    // 重疊不到一半就不配——那說明 AI 和模型的劃分差太遠
    if(best===null||bestScore<0.5)return room;
    used.add(best);
    const p=polys[best];
    return {...room,polygon:p.polygon.map(([x,y])=>[x/segW*1000,y/segH*1000])};
   });
  }
async function snapWithWalls(data, upload){
  try{
   // 等牆體模型跑完（它在上傳時就啟動了）；沒有 promise 就直接用結果。
   const predicted=upload.wallResult ?? (upload.wallPromise ? await upload.wallPromise.catch(()=>null) : null);

   // 房間輪廓先做，而且不依賴牆線——2026-11-11 的 bug：原本掛在「牆線夠長」的
   // 檢查之後，開放式戶型的牆短，一早就 return，多邊形永遠跑不到。
   const shaped=attachPolygons(data.rooms,predicted?.polygons,predicted?.segWidth,predicted?.segHeight);
   const shapedCount=shaped.filter(x=>Array.isArray(x.polygon)&&x.polygon.length>=3).length;
   const wallDiag=predicted?(Array.isArray(predicted.polygons)?'模型回報 '+predicted.polygons.length+' 個房間輪廓':'模型沒回報房間輪廓'):'牆體模型未完成（載入或推理失敗）';
   const polyNote=shapedCount
    ?'房間形狀已改用圖上實際輪廓（'+shapedCount+'/'+shaped.length+' 間，含 L 形與開放式空間）。'
    :'房間形狀仍是矩形近似：'+wallDiag+'。';
   const withPoly=shapedCount?{...data,rooms:shaped,warnings:[...data.warnings,polyNote]}:data;

   // 再做牆線吸附（這部分才需要夠長的牆線）
   let lines=predicted?.lines,source=predicted?.source;
   if(!lines?.hLines?.length||!lines?.vLines?.length){
    const pixels=await imageToPixels(upload.data);
    lines=detectWalls(pixels.data,pixels.width,pixels.height);
    source='圖像閾值';
   }
   const keepH=lines.hLines.filter(line=>line.len>=80);
   const keepV=lines.vLines.filter(line=>line.len>=80);
   if(!keepH.length||!keepV.length)return withPoly;
   const xs=[],ys=[];
   for(const line of keepH){xs.push(line.from,line.to);ys.push(line.pos);}
   for(const line of keepV){xs.push(line.pos);ys.push(line.from,line.to);}
   const walls={hLines:lines.hLines,vLines:lines.vLines,box:{x0:Math.min(...xs),x1:Math.max(...xs),y0:Math.min(...ys),y1:Math.max(...ys)}};
   const result=snapRoomsToWalls(data.rooms,walls,{frame:data.frame});
   if(!result.snappedEdges)return withPoly;
   const snapped=attachPolygons(result.rooms,predicted?.polygons,predicted?.segWidth,predicted?.segHeight);
   const snappedCount=snapped.filter(x=>Array.isArray(x.polygon)&&x.polygon.length>=3).length;
   // 多邊形生效時濾掉 AI 那句「以單一矩形近似」——它只知道自己回矩形，不知道我們
   // 已經用 mask 輪廓補上了，留著會讓使用者以為形狀還是方的。
   const baseWarnings=snappedCount?data.warnings.filter(w=>!/矩形近似|單一矩形|單一矩形空間/.test(w)):data.warnings;
   return {...data,rooms:snapped,warnings:[...baseWarnings,'已依'+source+'校正 '+result.snappedEdges+' 條房間邊界，請與原圖核對。',...(snappedCount?[polyNote]:[])]};
  }catch(error){console.warn('[wall-detect] skipped:',error);return data;}
 }
 function renderDimensions(first,second){
  const sides={top:'上',bottom:'下',left:'左',right:'右'};
  const left=readPlanDimensions(first),right=readPlanDimensions(second);
  const panel=hs('#floorplan-dimensions');
  panel.replaceChildren();
  for(const [side,label] of Object.entries(sides)){
   const a=left.dimensions[side],b=right.dimensions[side];
   if(!a&&!b)continue;
   const row=document.createElement('li');
   row.textContent=label+'側尺寸（mm）：'+(a||b).join(' ＋ ')+(a&&b&&a.join()!==b.join()?' ／ 第二次讀取 '+b.join(' ＋ ')+'，請核對':'');
   panel.append(row);
  }
  const empty=hs('#floorplan-no-dimensions');
  empty.hidden=panel.childElementCount>0;
  const merged=readPlanDimensions({...left.dimensions,...Object.fromEntries(Object.keys(sides).filter(side=>!left.dimensions[side]&&right.dimensions[side]).map(side=>[side,right.dimensions[side]]))});
  const apply=hs('#floorplan-apply-dimensions');
  const disagreements=[];
  for(const [axis,keys] of [['width',['top','bottom']],['depth',['left','right']]]){
   if(merged.conflicts.includes(axis)||keys.some(side=>left.dimensions[side]&&right.dimensions[side]&&left.dimensions[side].join()!==right.dimensions[side].join()))disagreements.push(axis);
  }
  apply.hidden=!['width','depth'].some(axis=>merged[axis]&&!disagreements.includes(axis));
  hs('#floorplan-dimension-conflicts').textContent=disagreements.length?'尺寸標線互相不一致，請按原圖核對'+disagreements.map(axis=>axis==='width'?'寬度':'深度').join('和')+'。':'';
  apply.onclick=()=>{
   for(const axis of ['width','depth']){
    const input=hs('#home-'+axis);
    if(!merged[axis]||disagreements.includes(axis)||input.value)continue;
    input.value=merged[axis];
    input.onchange();
   }
  };
 }
 function showReview(data){analysis=data;const aspect=data.frame&&data.frame.w>0?data.frame.h/data.frame.w:image.height/image.width,readArea=(data.rooms||[]).reduce((s,r)=>s+(r.area_sqm||0),0),assumedArea=readArea>15?readArea*1.25:50,assumedW=Math.sqrt(assumedArea/Math.min(Math.max(aspect,.2),5)),w=Number(hs('#floorplan-known-width').value)||data.scale.width||assumedW,d=data.scale.depth||Math.round(w*aspect*100)/100;
  const detected=image.wallResult,frame=detected?.frame;
  if(frame&&detected.polygons?.length&&!detected.weakWalls){
   const depth=data.scale.depth||Math.round(w*frame.h/frame.w*100)/100;
   draft=homeFromRecognition(detected,w,depth);
   labelRecognizedRooms(draft,detected,data.rooms);
  }else{
   draft=homeFromAnalysis(data,w,Math.max(2,Math.min(40,d)),2.7,false);
   attachDetectedOpenings(draft,detected);
  }
  hs('#floorplan-review').hidden=false;hs('#floorplan-upload').hidden=true;hs('#floorplan-summary').textContent=data.summary;renderDimensions(data.dimensions);hs('#floorplan-review-image').src=image.data;hs('#home-width').value=Number(hs('#floorplan-known-width').value)||data.scale.width||'';hs('#home-depth').value=data.scale.depth||'';hs('#floorplan-scale-note').textContent=data.scale.basis==='dimensioned'?'AI 讀取到圖上尺寸，仍請按原圖或實測核對。':readArea>15?'圖上各房間標註面積合計 '+readArea.toFixed(2)+' m²（淨面積），已加 25% 牆體與公用部分換算全屋寬深；仍請逐間核對。':'圖紙沒有可驗證的尺寸標註；請填入全屋實際長寬。未填入前，寬深是按圖紙比例假設的示意值（約 40 m²）。';hs('#floorplan-warnings').textContent=[draft?.source==='onnx-floorplan'?'牆體和門窗取自本機模型，請核對原圖。':'房間使用矩形近似，請核對原圖。',...data.warnings].join(' ');renderRooms();preview();hs('#modal').scrollTop=0;}
  async function postFloorplan(body,signal){const response=await fetch(API_BASE+'/api/floorplan/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});const data=await response.json();if(!response.ok)throw new Error(data.error||'分析未完成');return data;}
  // 第二段的面積回來時只補數字：位置、矩形、門窗都已在第一段定好，這裡不動任何幾何。
  // draft 用「名字」而不只用下標對齊——homeFromAnalysis 可能合併同名房間，兩邊數量不一定一樣。
  function applyAreas(result){
   renderDimensions(analysis?.dimensions,result.dimensions);
   (result.areas||[]).forEach(a=>{
    const room=analysis?.rooms?.[a.i];
    if(!room||!Number.isFinite(a.area_sqm)||a.area_sqm<=0)return;
    room.area_sqm=a.area_sqm;
    const draftRoom=draft?.rooms?.find(x=>x.name===room.name);
    if(draftRoom&&!draftRoom.polygon){draftRoom.area_sqm=a.area_sqm;draftRoom.areaEstimated=!!a.estimated;}
   });
   const total=result.totalArea>15?result.totalArea:(analysis?.rooms||[]).filter(r=>r.scope!=='other').reduce((s,r)=>s+(r.area_sqm||0),0);
   if(draft?.source!=='onnx-floorplan'&&total>15&&analysis?.scale.basis!=='dimensioned')hs('#floorplan-scale-note').textContent='圖上各房間標註面積合計 '+total.toFixed(2)+' m²（淨面積），已加 25% 牆體與公用部分換算全屋寬深；仍請逐間核對。';
   if(draft)renderRooms();
   hs('#floorplan-warnings').textContent=[draft?.source==='onnx-floorplan'?'牆體和門窗取自本機模型，請核對原圖。':'房間使用矩形近似，請核對原圖。',...(analysis?.warnings||[]),...(result.warnings||[])].join(' ');
  }
 async function open(){stop();let ticket;modal('從一張圖，走進整個家。',`<div class="floorplan-intro"><span>FLOORPLAN → 3D</span><p>上傳單層戶型圖，即可在瀏覽器預覽候選牆體。再分析房間、門窗和圖上尺寸，核對後建立整屋模型。</p></div><section id="floorplan-upload"><label class="floorplan-drop" for="floorplan-file"><span>⌑</span><strong>選擇你的平面圖</strong><small>JPG / PNG / WebP · 最多 8 MB · 單層、最多 20 個空間</small><input id="floorplan-file" type="file" accept="image/jpeg,image/png,image/webp" hidden></label><div class="floorplan-source" id="floorplan-source" hidden><img id="floorplan-image" alt="待分析的平面圖"><div><strong id="floorplan-file-name"></strong><p>影像會先壓縮為最長 1200px，減少傳輸與識別成本。</p></div></div><p id="floorplan-wall-status" class="floorplan-status" role="status"></p><details id="floorplan-wall-upload" class="floorplan-wall-preview" hidden><summary>查看牆體辨識圖</summary><img alt="平面圖疊加紅色候選牆體"></details><div class="form-grid"><div class="field"><label for="floorplan-known-width">已知全屋寬度 / m（選填）</label><input id="floorplan-known-width" type="number" min="2" max="40" step=".001" placeholder="完整戶型外框寬度，非單間尺寸"></div><div class="field"><label for="floorplan-notes">圖紙說明（選填）</label><input id="floorplan-notes" maxlength="300" placeholder="例如：上方是睡房，單位為 mm"></div></div><button class="primary" id="floorplan-model-only" disabled>本機識別並預覽 3D</button><p class="floorplan-status" id="floorplan-model-status" role="status">圖紙留在本機。選填全屋寬度可校準比例。</p><label class="floorplan-consent"><input id="floorplan-consent" type="checkbox"> 同意將這張圖紙傳送至 <span id="floorplan-provider">識圖服務</span> 進行識別；請先遮去不需要的姓名與地址。</label><p class="floorplan-service" id="floorplan-service">正在檢查識圖服務…</p><button class="secondary" id="floorplan-analyze" disabled>另用 AI 分析房間與標註 ↗</button><p class="floorplan-status" id="floorplan-status" role="status"></p></section><section id="floorplan-review" hidden><div class="floorplan-review-grid"><div><div id="floorplan-3d"></div><details class="floorplan-wall-preview"><summary>查看平面圖與門窗</summary><div class="floorplan-preview" id="floorplan-preview"></div></details></div><div class="floorplan-review-copy"><span>REVIEW BEFORE BUILD</span><h3>先核對，再成為你的家。</h3><img id="floorplan-review-image" alt="原始平面圖，供核對 AI 結果"><p id="floorplan-summary"></p><p id="floorplan-scale-note"></p><p id="floorplan-measurements"></p><div id="floorplan-stairs"></div><details id="floorplan-wall-review" class="floorplan-wall-preview" hidden><summary>查看牆體辨識圖</summary><img alt="平面圖疊加紅色候選牆體"></details></div></div><div class="form-grid"><div class="field"><label for="home-name">全屋專案名稱</label><input id="home-name" value="我的全屋設計" maxlength="40"></div><div class="field"><label for="home-height">層高 / m</label><input id="home-height" type="number" min="2" max="6" step=".01" value="2.7"></div></div><div class="form-grid"><div class="field"><label for="home-width">全屋寬度 / m</label><input id="home-width" type="number" min="2" max="40" step=".001" placeholder="請填入實際寬度"></div><div class="field"><label for="home-depth">全屋深度 / m</label><input id="home-depth" type="number" min="2" max="40" step=".001" placeholder="請填入實際深度"></div></div><section class="floorplan-readings" aria-label="圖紙尺寸"><h3>圖紙外框尺寸標註</h3><ul id="floorplan-dimensions"></ul><p id="floorplan-no-dimensions">未讀到可列出的外框標註。請按原圖或實測填入長寬。</p><p id="floorplan-dimension-conflicts" role="status"></p><button type="button" id="floorplan-apply-dimensions" class="secondary" hidden>用圖紙讀值補入空白長寬</button></section><div class="floorplan-rooms-heading"><h3>房間與相對位置</h3><button class="secondary" id="floorplan-add-room">＋ 補充空間</button></div><p class="modal-copy">座標以全屋中心為原點，X 向右、Z 向圖紙下方。請核對門窗位置，並調整房間名稱及用途。</p><div id="floorplan-rooms"></div><p class="modal-notice" id="floorplan-warnings"></p><label class="floorplan-consent"><input type="checkbox" id="floorplan-confirm"> 我已核對長寬高、房間數量和位置，確認門窗後建立模型。</label><div class="modal-actions"><button class="secondary" id="floorplan-restart">重新選圖</button><button class="primary" id="floorplan-build">建立全屋 3D 模型 ↗</button></div></section><p id="floorplan-error" class="error-text" role="alert"></p>`,'WHOLE HOME / FROM PLAN TO SPACE');live=true;ticket=sequence;setCleanup(stop);hs('#modal').classList.add('floorplan-modal');hs('#modal').addEventListener('close',()=>hs('#modal').classList.remove('floorplan-modal'),{once:true});let service=false,uploadEpoch=0,busy=false;
 const enable=()=>{hs('#floorplan-analyze').disabled=busy||!(service&&image&&hs('#floorplan-consent').checked);const mo=hs('#floorplan-model-only');if(mo)mo.disabled=busy||!image;};fetch(API_BASE+'/api/floorplan/capabilities').then(r=>r.json()).then(data=>{if(!live||ticket!==sequence)return;service=!!data.enabled;const names={qwen:'通義千問（阿里雲百煉）',gemini:'Google Gemini',deepseek:'DeepSeek'},provider=(names[data.provider]||'所選識圖服務')+(data.merge?.enabled?' ＋ '+(names[data.merge.provider]||'第二來源'):'');hs('#floorplan-provider').textContent=provider;hs('#floorplan-service').textContent=service?provider+' · '+(data.model||'視覺模型')+' 已連線 · '+(data.merge?.enabled?'每張圖分別調用兩個模型，不自動重試。':'每次只分析一張，不自動重試。'):'識圖服務暫未啟用，請稍後再試。';enable();}).catch(()=>{if(live)hs('#floorplan-service').textContent='暫時無法連接識圖服務。';});hs('#floorplan-consent').onchange=enable;
 hs('#floorplan-file').onchange=async event=>{const file=event.target.files?.[0];if(!file)return;const uploadTicket=++uploadEpoch;image=null;enable();hs('#floorplan-source').hidden=true;hs('#floorplan-wall-upload').hidden=true;hs('#floorplan-wall-status').textContent='';try{if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>8000000)throw new Error('請選擇 8 MB 以內的 JPG、PNG 或 WebP 圖片；PDF 請先匯出為圖片。');const bitmap=await createImageBitmap(file);if(!bitmap.width||bitmap.width*bitmap.height>80000000){bitmap.close();throw new Error('圖紙解析度過大，請先縮小或裁切。');}const factor=Math.min(1,1200/Math.max(bitmap.width,bitmap.height)),canvas=document.createElement('canvas');canvas.width=Math.round(bitmap.width*factor);canvas.height=Math.round(bitmap.height*factor);const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();let data=canvas.toDataURL('image/png');if(data.length>1850000)data=canvas.toDataURL('image/jpeg',.92);if(data.length>1850000)data=canvas.toDataURL('image/jpeg',.75);if(data.length>1850000)throw new Error('壓縮後圖紙仍過大，請先裁切。');if(!live||ticket!==sequence||uploadTicket!==uploadEpoch)return;image={data,width:canvas.width,height:canvas.height,canvas};for(const id of ['#floorplan-wall-upload','#floorplan-wall-review']){hs(id).hidden=true;hs(id).open=false;hs(id).querySelector('img').removeAttribute('src');}hs('#floorplan-wall-status').textContent='正在辨識牆體…';const upload=image;
// 存 promise 不只存結果：使用者可能在模型 24 MB 還在載入時就按「AI 分析」，
// 那時 wallResult 還是 undefined，snapWithWalls 會退回閾值法而拿不到 mask（多邊形就沒了）。
upload.ocrPromise=readPlanNumbers(upload.canvas).catch(()=>({}));
upload.wallPromise=detectImageWalls(upload,ticket).then(result=>{upload.wallResult=result;return result;}).catch(()=>null);hs('#floorplan-image').src=data;hs('#floorplan-file-name').textContent=file.name;hs('#floorplan-source').hidden=false;hs('#floorplan-error').textContent='';enable();}catch(error){if(live&&ticket===sequence&&uploadTicket===uploadEpoch){hs('#floorplan-error').textContent=error.message;image=null;enable();}}};
 hs('#floorplan-analyze').onclick=async()=>{
  if(busy||!image||!hs('#floorplan-consent').checked)return;
  const known=hs('#floorplan-known-width');
  if(known.value&&!known.checkValidity())return known.reportValidity();
  busy=true;enable();
  hs('#floorplan-file').disabled=true;
  hs('#floorplan-error').textContent='';
  hs('#floorplan-status').textContent='① 正在識別房間位置、門窗與相鄰關係，約 10 秒…';
  const width=known.value?Number(known.value):null;
  const notes=hs('#floorplan-notes').value;
  controller=new AbortController();
  const timer=setTimeout(()=>controller?.abort(),90000);
  try{
   // 第一段（位置）：副來源 deepseek 約 7 秒。先讓使用者看到房間框，不必等面積。
   const position=await postFloorplan({image:image.data,imageSize:{width:image.width,height:image.height},knownWidth:width,notes,stage:'position'},controller.signal);
   clearTimeout(timer);
   if(!live||ticket!==sequence)return;
   const analysed=await snapWithWalls(position,image);
   if(!live||ticket!==sequence)return;
   showReview(analysed);
   busy=false;hs('#floorplan-file').disabled=false;enable();
   hs('#floorplan-status').textContent='';
   if(position.areaPending===false){enable();return;}
   // 第二段（面積）：主來源 Qwen，獨立請求、獨立逾時；失敗只影響面積，房間框已經在畫面上。
   hs('#floorplan-status').textContent='② 房間框已就位，正在讀取圖上標註的面積（上限約 25 秒，逾時改用估算；可先核對尺寸與門窗）…';
   const areaController=new AbortController();
   const areaTimer=setTimeout(()=>areaController.abort(),35000);
   const ocr=await Promise.race([image.ocrPromise??{},new Promise(resolve=>setTimeout(()=>resolve({}),2000))]).catch(()=>({}));
   const ocrTotalArea=Number(ocr?.areas?.[0]?.value)>=15?Number(ocr.areas[0].value):null;
   postFloorplan({image:image.data,knownWidth:width,notes,stage:'area',scale:analysed.scale,frame:analysed.frame,printedAreasVisible:analysed.printedAreasVisible,ocrTotalArea,rooms:analysed.rooms.map(r=>({name:r.name,kind:r.kind,scope:r.scope,area_sqm:r.area_sqm,rect:r.rect,polygon:r.polygon}))},areaController.signal)
    .then(result=>{clearTimeout(areaTimer);if(!live||ticket!==sequence)return;applyAreas(result);hs('#floorplan-status').textContent=result.degraded?'② 面積讀取逾時，已填入估算值，請按原圖核對。':'② 面積已補上（'+result.matched+'/'+result.total+' 間）。';enable();})
    .catch(()=>{clearTimeout(areaTimer);if(!live||ticket!==sequence)return;hs('#floorplan-status').textContent='② 面積未讀到（位置與房間框不受影響）；可稍後重新分析補上。';enable();});
  }catch(error){
   clearTimeout(timer);
   if(live&&ticket===sequence){hs('#floorplan-error').textContent=error.name==='AbortError'?'分析已取消或逾時，未變更原專案。可稍後手動重試。':error.message;hs('#floorplan-status').textContent='';enable();busy=false;hs('#floorplan-file').disabled=false;enable();}
  }
 };
  // 只用模型切房間：不調 AI，直接用分割模型的連通域當房間。
  // 起因（2026-11-11）：AI 回的四點矩形和原圖對不上（客餐廚整個偏右上），
  // 而模型切出來的連通域是貼著牆線走的。名稱要使用者自己填，面積用多邊形算。
  hs('#floorplan-model-only').onclick=async()=>{
   if(!image||busy)return;
   const field=hs('#floorplan-known-width');
   if(!field.checkValidity())return field.reportValidity();
   busy=true;field.disabled=true;hs('#floorplan-file').disabled=true;enable();
   const st=hs('#floorplan-model-status');
   st.textContent='正在辨識牆體、房間與門窗…';
   try{
    const predicted=await image.wallPromise;
    if(!live||ticket!==sequence)return;
    if(predicted&&predicted.weakWalls)
     throw new Error('這張圖的牆體只佔畫面 '+(predicted.wallRatio*100).toFixed(1)+'%，屬於細線畫法（建築圖紙常見），模型無法可靠辨識。請改用實心牆的戶型圖（設計軟體或裝修平台導出）。');
    if(!predicted||!Array.isArray(predicted.polygons)||!predicted.polygons.length)
     throw new Error('模型沒有辨識出房間；請換一張更清晰的單層圖紙，或改用 AI 分析。');
    const fr=predicted.frame;
    let bw=fr&&fr.w>0?fr.w:0,bh=fr&&fr.h>0?fr.h:0;
    if(!(bw>0&&bh>0)){
     let bx0=Infinity,by0=Infinity,bx1=-Infinity,by1=-Infinity;
     for(const p of predicted.polygons)for(const q of (p.polygon||[])){
      if(q[0]<bx0)bx0=q[0];if(q[0]>bx1)bx1=q[0];
      if(q[1]<by0)by0=q[1];if(q[1]>by1)by1=q[1];
     }
     if(Number.isFinite(bx0)){bw=bx1-bx0;bh=by1-by0;}
    }
    if(!(bw>0&&bh>0))throw new Error('無法確定房子外框，請換一張更清晰的圖紙。');
    // 手動寬度 → 尺寸線 → 多間房標註 → 圖外面積 → 門寬 → 預設值。
    const known=Number(hs('#floorplan-known-width').value);
    const totalPixelArea=predicted.polygons.reduce((sum,p)=>sum+(Number(p.area)||0),0);
    const frameSpanPx=Math.max(bw,bh);
    let mpp=0,scaleSource='',calibration=null,printedArea=null;
    st.textContent='正在核對圖上標註…';
    const ocr=await Promise.race([image.ocrPromise??{},new Promise(resolve=>setTimeout(()=>resolve({}),1500))]);
    if(!live||ticket!==sequence)return;
    const ticks=calibratePlan(predicted,ocr);
    const totals=(ocr.words||[]).filter(w=>fr&&/^\d{2,3}\.\d{1,2}$/.test(w.text)&&
      (w.y<fr.y||w.y>fr.y+fr.h||w.x<fr.x||w.x>fr.x+fr.w));
    if(totals.length===1)printedArea=Number(totals[0].text);
    if(known>0){
     mpp=known/bw;scaleSource='你填的全屋寬度 '+known+' m';
    }else{
     calibration=ticks;
     const scale=calibration||estimateScale({totalPixelArea,frameSpanPx,areas:printedArea?[{value:printedArea}]:[],doors:predicted.doors,assumedMeters:0.02});
     mpp=scale.metersPerPixel;scaleSource=scale.detail;
    }
    if(!(mpp>0)){mpp=0.02;scaleSource='固定比例尺 0.02 m/像素（圖上沒讀到數字）';}
    // Refine a floor-pixel estimate against the actual 3D wall footprint.
    // All rooms keep one common scale. OCR never changes a single wall.
    if(calibration?.source==='rooms'){
     const trial=homeFromRecognition(predicted,bw*mpp,bh*mpp);
     const pairs=calibration.evidence.map(e=>[e.sqm,trial.rooms.find(r=>r.polygonIndex===e.index)?.area_sqm])
      .filter(([sqm,area])=>area>0&&Math.abs(sqm/area-1)<.15);
     if(trial.measurements&&pairs.length>=3){
      mpp*=Math.sqrt(pairs.reduce((n,p)=>n+p[0],0)/pairs.reduce((n,p)=>n+p[1],0));
      calibration.metersPerPixel=mpp;
     }
    }
    const W=known||calibration?.width||Math.round(bw*mpp*1000)/1000;
    const D=calibration?.depth||Math.round(bh*mpp*1000)/1000;
    draft=homeFromRecognition(predicted,W,D,{height:Number(hs('#home-height').value)||2.7});
    draft.stairs=detectStairs(draft,predicted.polygons,image.planGray);
    for(const stair of draft.stairs){
     stair.originalNames=stair.rooms.map(id=>draft.rooms.find(r=>r.id===id).name);
     stair.rooms.forEach((id,i)=>{draft.rooms.find(r=>r.id===id).name=i===2?'緩步台':'樓梯';});
    }
    if(draft.stairs.length)draft.measurements=measureHome(draft);
    draft.calibration=calibration;draft.printedArea=printedArea;
    draft.drawingAudit=compareDrawing(image.planGray,ticks,draft,printedArea);
    hs('#floorplan-review').hidden=false;hs('#floorplan-upload').hidden=true;
    hs('#floorplan-summary').textContent=draft.summary;
    hs('#floorplan-review-image').src=image.data;
    hs('#home-width').value=W;hs('#home-depth').value=D;
    hs('#floorplan-scale-note').textContent='比例尺來源：'+scaleSource+'（'+mpp.toFixed(4)+' m/像素）。請核對全屋外框寬深，估算面積僅供參考。';
    hs('#floorplan-warnings').textContent=draft.warnings.join(' ');
    hs('#floorplan-error').textContent='';
    renderRooms();preview();hs('#modal').scrollTop=0;
    st.textContent='已切出 '+draft.rooms.length+' 間，請核對名稱與用途。';
   }catch(error){st.textContent=error.message;}
   finally{if(live&&ticket===sequence){busy=false;field.disabled=false;hs("#floorplan-file").disabled=false;enable();}}
  };
 for(const key of ['width','depth','height'])hs('#home-'+key).onchange=()=>{if(!draft)return;const value=Number(hs('#home-'+key).value);if(!value||!hs('#home-'+key).checkValidity())return hs('#home-'+key).reportValidity();if(key==='height')for(const room of draft.rooms)room.height=value;else{const factor=value/draft[key];for(const room of draft.rooms){room[key]*=factor;if(room.area_sqm)room.area_sqm*=factor;room[key==='width'?'x':'z']*=factor;}scaleDetectedGeometry(draft,key,factor); }draft[key]=value;
 if(key!=='height'&&draft.measurements){
  draft.measurements=measureHome(draft);
  draft.calibration=null;
  hs('#floorplan-scale-note').textContent='已按手動輸入的外框尺寸重新計算。';
 }
 renderRooms();preview();};for(const key of ['width','depth','height'])hs('#home-'+key).oninput=hs('#home-'+key).onchange;hs('#floorplan-add-room').onclick=()=>{if(draft.rooms.length>=12)return notify('目前最多 12 個空間。');draft.measurements=null;draft.rooms.push({id:crypto.randomUUID(),name:'補充空間',kind:'other',purpose:'living',x:0,z:0,width:2,depth:2,height:draft.height,confidence:'low',openings:[],items:[]});renderRooms();preview();};hs('#floorplan-restart').onclick=open;
 hs('#floorplan-build').onclick=()=>{try{if(!draft)return;document.querySelectorAll('[data-home-field]').forEach(input=>{const key=input.dataset.homeField;if(['name','kind'].includes(key))draft.rooms[Number(input.dataset.roomIndex)][key]=input.value;});for(const key of ['width','depth','height']){const input=hs('#home-'+key);if(!input.value||!input.checkValidity())throw new Error('請填入並確認全屋實際長寬高。');if(Math.abs(draft[key]-Number(input.value))>.001)input.onchange();}if(!hs('#floorplan-confirm').checked)throw new Error('請先確認尺寸與房間位置。');const included=draft.rooms.filter(r=>!r.excluded);if(!included.length)throw new Error('至少勾選一個空間建入模型。');const buildDraft=structuredClone(draft);buildDraft.rooms=structuredClone(included);validateHome(buildDraft);createHome(hs('#home-name').value.trim()||'我的全屋設計',buildDraft);notify('全屋模型已建立。點選房間可進入編輯與佈局。');}catch(error){hs('#floorplan-error').textContent=error.message;hs('#floorplan-error').scrollIntoView({block:'nearest'});}};}
 return {open,stop};
}
