// 平面圖識別合理性校驗（2026-12-30 實測後新增）。
// 實測問題：矩形平鋪外接框使單房面積系統性高估（廚房 +184%、衛浴 +107~119%）、
// polygon 全為矩形不跟斜牆、窗 0/6 全漏、面積段 85.6s。
// 這裡只做「報警 + 能確定的自動修正」，不臆造幾何：超先驗只降信心並提示拖框校正，
// 印刷面積反校在 home-domain 的面積校正段處理，重疊包入鄰房的矩形才自動收縮。

// 用途面積先驗（m²）：[合理下限, 報警上限, 典型值]。
// 上限取「大戶型也少見超過」的寬鬆值，只用來抓矩形平鋪式的高估，不當設計標準。
export const AREA_PRIORS={
 bathroom:[1.2,4.5,2.8],
 kitchen:[2,8,4], // 香港小廚房真值約 3.5㎡（2026-12-30 批量實測），封頂 6 系統性高估約 +70%，下調至典型 4／上限 8
 bedroom:[4,20,11],
 living:[8,55,20],
 dining:[4,28,12],
 work:[3,18,9],
 hall:[0.8,10,3.5],
 balcony:[1,14,4],
 other:[0.5,40,6],
};
// 這些用途通常應有窗；識別不到窗多半是漏檢（實測窗 0/6），提示人工補窗而非斷定無窗。
export const WINDOW_EXPECTED_KINDS=['bedroom','living','work','kitchen','dining','balcony'];

const round2=n=>Math.round(n*100)/100;

// 主體單位 vs 鄰戶／公共／設備空間（2026-12-30 批量實測：16 張香港局部圖
// 6 張多出電錶房／水錶櫃／電信機房／鄰戶房間共 11 間）。other 類在復核頁
// 預設不勾選，使用者可勾回；模型回的 scope 優先，這裡按名稱兜底分類。
const OTHER_SCOPE_PATTERN=/電錶|电表|水錶|水表|電信|电信|機房|机房|公共|鄰|邻|電梯廳|电梯厅|後樓梯|后楼梯|消防|管道井|meter\s*room|telecom|w\.m\.c/i;
export function classifyRoomScope(name,kind,scope){
 if(scope==='other'||scope==='unit')return scope;
 const text=String(name||'');
 if(OTHER_SCOPE_PATTERN.test(text))return 'other';
 if(kind==='other'&&/^(黃色|黄色|hall|公共|走道|空間|空间)/i.test(text.trim()))return 'other';
 return 'unit';
}

export function polygonAreaAbs(points){
 if(!Array.isArray(points)||points.length<3)return 0;
 let sum=0;
 for(let i=0;i<points.length;i++){
  const [x1,y1]=points[i],[x2,y2]=points[(i+1)%points.length];
  sum+=x1*y2-x2*y1;
 }
 return Math.abs(sum)/2;
}

// polygon 是否只是矩形（4 點且每邊水平/垂直，或面積≈外接框面積）。
// 模型常把斜牆房也回矩形 polygon——這種輪廓不可信，要降信心提示描邊/拖框。
export function polygonIsRectangle(points){
 if(!Array.isArray(points)||points.length<3)return false;
 const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
 const bw=Math.max(...xs)-Math.min(...xs),bh=Math.max(...ys)-Math.min(...ys);
 if(!(bw>0&&bh>0))return false;
 return polygonAreaAbs(points)>=bw*bh*.985;
}

// polygon 座標系與 rect 不一致時（實測：polygon 在原圖 0..1000、rect 已歸一化），
// 把 polygon 的外接框仿射對齊到 rect，形狀不變、位置正確。
export function alignPolygonToRect(room){
 const poly=room?.polygon,rect=room?.rect;
 if(!Array.isArray(poly)||poly.length<3||!rect)return false;
 const xs=poly.map(p=>p[0]),ys=poly.map(p=>p[1]);
 const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
 if(!(x1>x0&&y1>y0))return false;
 const tol=Math.max(rect.w,rect.h)*.04;
 if(Math.abs(x0-rect.x)<=tol&&Math.abs(y0-rect.y)<=tol&&Math.abs(x1-(rect.x+rect.w))<=tol&&Math.abs(y1-(rect.y+rect.h))<=tol)return false;
 room.polygon=poly.map(([x,y])=>[
  Math.round((rect.x+(x-x0)/(x1-x0)*rect.w)*10)/10,
  Math.round((rect.y+(y-y0)/(y1-y0)*rect.h)*10)/10,
 ]);
 return true;
}

// 矩形明顯包入鄰房（重疊面積 > 較小房 4%）時，沿重疊較小的軸把「信心較低／
// 面積較大」那間的侵入邊收回。平鋪式識別本應邊貼邊，重疊即高估證據；
// 收縮上限為該邊長 35%，保底邊長 15（歸一化單位），收不完的留給報警。
export function shrinkOverlappingRects(rooms){
 const shrunk=[];
 const rank={high:3,medium:2,low:1};
 for(let iter=0;iter<3;iter++){
  let changed=false;
  for(let i=0;i<rooms.length;i++)for(let j=i+1;j<rooms.length;j++){
   const a=rooms[i],b=rooms[j];
   const ox=Math.min(a.rect.x+a.rect.w,b.rect.x+b.rect.w)-Math.max(a.rect.x,b.rect.x);
   const oy=Math.min(a.rect.y+a.rect.h,b.rect.y+b.rect.h)-Math.max(a.rect.y,b.rect.y);
   if(ox<=0||oy<=0)continue;
   const overlap=ox*oy,smaller=Math.min(a.rect.w*a.rect.h,b.rect.w*b.rect.h);
   if(overlap<smaller*.015)continue;
   // 選要收縮的一間：信心低者優先，同信心收面積大者（平鋪高估通常在大房）。
   const victim=(rank[a.confidence]||1)<(rank[b.confidence]||1)?a
    :(rank[b.confidence]||1)<(rank[a.confidence]||1)?b
    :(a.rect.w*a.rect.h>=b.rect.w*b.rect.h?a:b);
   const other=victim===a?b:a;
   if(ox<=oy){
    const fromLeft=victim.rect.x+victim.rect.w/2<other.rect.x+other.rect.w/2;
    const cut=Math.min(ox,victim.rect.w*.35);
    if(victim.rect.w-cut<15)continue;
    if(fromLeft)victim.rect.w-=cut;else{victim.rect.x+=cut;victim.rect.w-=cut;}
   }else{
    const fromTop=victim.rect.y+victim.rect.h/2<other.rect.y+other.rect.h/2;
    const cut=Math.min(oy,victim.rect.h*.35);
    if(victim.rect.h-cut<15)continue;
    if(fromTop)victim.rect.h-=cut;else{victim.rect.y+=cut;victim.rect.h-=cut;}
   }
   changed=true;
   if(!shrunk.includes(victim.name))shrunk.push(victim.name);
  }
  if(!changed)break;
 }
 return shrunk;
}

// 對已換算成米的房間（draft rooms：width/depth/openings/polygon 為相對座標）做審計。
// 回傳每間的 flags 與全域 warnings；不改幾何。
export function auditDraftRooms(rooms){
 const warnings=[];
 for(const room of rooms){
  const flags=[];
  const rectArea=room.width*room.depth;
  const polyArea=Array.isArray(room.polygon)&&room.polygon.length>=3?polygonAreaAbs(room.polygon):0;
  const area=polyArea>0?polyArea:rectArea;
  const prior=AREA_PRIORS[room.kind]||AREA_PRIORS.other;
  const printed=Number.isFinite(room.area_sqm)&&room.area_sqm>0?room.area_sqm:null;
  if(area>prior[1]&&!(printed&&printed>prior[1])){
   flags.push({code:'area-over-prior',text:'面積估算 '+round2(area)+' m² 超出'+(room.kind==='bathroom'?'浴室':room.kind==='kitchen'?'廚房':'此用途')+'常見上限 '+prior[1]+' m²，矩形可能包入鄰房或走道，請拖框校正'});
  }
  if(printed&&Math.abs(rectArea-printed)/printed>.35){
   flags.push({code:'area-vs-printed',text:'矩形面積 '+round2(rectArea)+' m² 與圖上標註 '+printed+' m² 差超過 35%，請核對尺寸'});
  }
  const hasWindow=(room.openings||[]).some(o=>o.kind==='window');
  if(!hasWindow&&WINDOW_EXPECTED_KINDS.includes(room.kind)){
   flags.push({code:'no-window',text:'未識別到窗（窗符號常被漏檢），請對照原圖補窗或確認本房無窗'});
  }
  if(Array.isArray(room.polygon)&&room.polygon.length>=3&&polygonIsRectangle(room.polygon)&&rectArea>0&&polyArea>=rectArea*.985){
   flags.push({code:'rect-polygon',text:'輪廓為矩形近似，斜牆／不規則邊未跟隨，請對照原圖核對'});
  }
  room.sanity=flags;
  if(flags.some(f=>f.code==='area-over-prior'||f.code==='area-vs-printed')&&room.confidence==='high')room.confidence='medium';
 }
 const over=rooms.filter(r=>r.sanity?.some(f=>f.code==='area-over-prior')).map(r=>r.name);
 if(over.length)warnings.push('以下房間面積估算超出用途常見上限，矩形可能包入鄰房，請在復核頁逐間拖框校正：'+over.join('、')+'。');
 const noWin=rooms.filter(r=>r.sanity?.some(f=>f.code==='no-window')).map(r=>r.name);
 if(noWin.length)warnings.push('以下房間未識別到窗，窗符號（雙線／三線／落地玻璃）常被漏檢，請對照原圖補窗：'+noWin.join('、')+'。');
 return warnings;
}

// 面積段逾時降級：用位置段矩形比例 × 全屋尺度估算，封頂先驗上限，明確標估算。
// rooms 為位置段房間（rect 歸一化 0..1000 + frame），scale 為 {width,depth} 米（可缺）。
// 共邊吸附（第三輪幾何精度）：相鄰房間本應共用同一道牆，模型給的邊常差
// 10–40（歸一化 0..1000）。把互相面對、區間重疊的近邊吸到同一座標
// （加權中位，單邊移動上限 30 防誤吸），polygon 頂點同步移動；
// 外框邊吸到主體房間的極值簇。回傳診斷 {snappedEdges,maxShift}。
export function snapSharedEdges(rooms,{tol=36,maxShift=30}={}){
 const unit=rooms.filter(r=>r.scope!=='other'&&r.rect);
 let snapped=0,maxMoved=0;
 const moveEdge=(room,axis,side,target)=>{
  const r=room.rect;let delta=0;
  if(axis==='x'){const cur=side==='min'?r.x:r.x+r.w;delta=target-cur;
   if(Math.abs(delta)>maxShift||Math.abs(delta)<.5)return;
   if(side==='min'){if(r.w-delta<15)return;r.x+=delta;r.w-=delta;}else{if(r.w+delta<15)return;r.w+=delta;}
   for(const pt of room.polygon||[])if(Math.abs(pt[0]-cur)<=tol)pt[0]=Math.round(target*10)/10;
  }else{const cur=side==='min'?r.y:r.y+r.h;delta=target-cur;
   if(Math.abs(delta)>maxShift||Math.abs(delta)<.5)return;
   if(side==='min'){if(r.h-delta<15)return;r.y+=delta;r.h-=delta;}else{if(r.h+delta<15)return;r.h+=delta;}
   for(const pt of room.polygon||[])if(Math.abs(pt[1]-cur)<=tol)pt[1]=Math.round(target*10)/10;
  }
  snapped++;maxMoved=Math.max(maxMoved,Math.abs(delta));
 };
 for(let iter=0;iter<3;iter++){
  for(let i=0;i<unit.length;i++)for(let j=0;j<unit.length;j++){
   if(i===j)continue;const a=unit[i],b=unit[j];
   const oy=Math.min(a.rect.y+a.rect.h,b.rect.y+b.rect.h)-Math.max(a.rect.y,b.rect.y);
   if(oy>Math.min(a.rect.h,b.rect.h)*.3){
    const gap=b.rect.x-(a.rect.x+a.rect.w);
    if(Math.abs(gap)<=tol&&Math.abs(gap)>.5){const t=(a.rect.x+a.rect.w+b.rect.x)/2;moveEdge(a,'x','max',t);moveEdge(b,'x','min',t);}
   }
   const ox=Math.min(a.rect.x+a.rect.w,b.rect.x+b.rect.w)-Math.max(a.rect.x,b.rect.x);
   if(ox>Math.min(a.rect.w,b.rect.w)*.3){
    const gap=b.rect.y-(a.rect.y+a.rect.h);
    if(Math.abs(gap)<=tol&&Math.abs(gap)>.5){const t=(a.rect.y+a.rect.h+b.rect.y)/2;moveEdge(a,'y','max',t);moveEdge(b,'y','min',t);}
   }
  }
 }
 // polygon 線段吸附：L 形凹口的共邊不在 rect 上（如客飯廳凹口貼浴室左牆），
 // 把近距離的 polygon 豎/橫線段吸到鄰房 rect 邊或 polygon 線段的同一座標。
 const segsOf=room=>{
  const pts=room.polygon||[],out=[];
  for(let i=0;i<pts.length;i++){
   const a=pts[i],b=pts[(i+1)%pts.length];
   if(Math.abs(a[0]-b[0])<1&&Math.abs(a[1]-b[1])>20)out.push({axis:'x',pos:a[0],lo:Math.min(a[1],b[1]),hi:Math.max(a[1],b[1]),pts:[a,b]});
   else if(Math.abs(a[1]-b[1])<1&&Math.abs(a[0]-b[0])>20)out.push({axis:'y',pos:a[1],lo:Math.min(a[0],b[0]),hi:Math.max(a[0],b[0]),pts:[a,b]});
  }
  return out;
 };
 for(const a of unit)for(const seg of segsOf(a)){
  for(const b of unit){
   if(b===a)continue;
   const targets=seg.axis==='x'
    ?[{pos:b.rect.x,lo:b.rect.y,hi:b.rect.y+b.rect.h,room:b,side:'min'},{pos:b.rect.x+b.rect.w,lo:b.rect.y,hi:b.rect.y+b.rect.h,room:b,side:'max'}]
    :[{pos:b.rect.y,lo:b.rect.x,hi:b.rect.x+b.rect.w,room:b,side:'min'},{pos:b.rect.y+b.rect.h,lo:b.rect.x,hi:b.rect.x+b.rect.w,room:b,side:'max'}];
   for(const t of targets){
    const d=t.pos-seg.pos,overlap=Math.min(seg.hi,t.hi)-Math.max(seg.lo,t.lo);
    if(Math.abs(d)<=tol&&Math.abs(d)>.5&&overlap>(seg.hi-seg.lo)*.3){
     const target=(seg.pos+t.pos)/2;
     if(Math.abs(target-seg.pos)<=maxShift){
      for(const pt of seg.pts)pt[seg.axis==='x'?0:1]=Math.round(target*10)/10;
      moveEdge(t.room,seg.axis,t.side,target);
      seg.pos=target;
     }
    }
   }
  }
 }
 // 外框對齊：主體房間的極值邊若彼此接近，吸到簇中位。
 if(unit.length>1){
  const edges={xMin:unit.map(r=>[r,r.rect.x]),xMax:unit.map(r=>[r,r.rect.x+r.rect.w]),yMin:unit.map(r=>[r,r.rect.y]),yMax:unit.map(r=>[r,r.rect.y+r.rect.h])};
  const snapOuter=(list,axis,side,extreme)=>{
   const near=list.filter(([,v])=>Math.abs(v-extreme)<=tol);
   if(near.length<2)return;
   const vals=near.map(([,v])=>v).sort((m,n)=>m-n),target=vals[Math.floor(vals.length/2)];
   for(const [room] of near)moveEdge(room,axis,side,target);
  };
  snapOuter(edges.xMin,'x','min',Math.min(...edges.xMin.map(e=>e[1])));
  snapOuter(edges.xMax,'x','max',Math.max(...edges.xMax.map(e=>e[1])));
  snapOuter(edges.yMin,'y','min',Math.min(...edges.yMin.map(e=>e[1])));
  snapOuter(edges.yMax,'y','max',Math.max(...edges.yMax.map(e=>e[1])));
 }
 for(const r of unit){r.rect.x=Math.round(r.rect.x*10)/10;r.rect.y=Math.round(r.rect.y*10)/10;r.rect.w=Math.round(r.rect.w*10)/10;r.rect.h=Math.round(r.rect.h*10)/10;}
 return {snappedEdges:snapped,maxShift:Math.round(maxMoved*10)/10};
}

export function estimateRoomAreas(rooms,scale,frame,totalArea=null){
 // rect 已歸一化（長邊=1000），frame 是歸一化前的外框；先換回歸一化外框尺寸。
 const span=Math.max(frame?.w||1000,frame?.h||1000)||1000;
 const fw=(frame?.w>0?frame.w:1000)/span*1000,fh=(frame?.h>0?frame.h:1000)/span*1000;
 const totalW=Number.isFinite(scale?.width)&&scale.width>0?scale.width:null;
 const totalD=Number.isFinite(scale?.depth)&&scale.depth>0?scale.depth:null;
 const unitRooms=rooms.filter(r=>r.scope!=='other');
 const rectShare=room=>{if(!room.rect)return 0;const pa=polygonAreaAbs(room.polygon);return (pa>0&&pa<room.rect.w*room.rect.h?pa:room.rect.w*room.rect.h)/(fw*fh);};
 const shareSum=unitRooms.reduce((sum,r)=>sum+rectShare(r),0);
 return rooms.map((room,i)=>{
  const prior=AREA_PRIORS[room.kind]||AREA_PRIORS.other;
  let area=null;
  if(totalW&&totalD&&room.rect){
   // rect 已歸一化到 frame 比例：寬佔 frame.w 的比例 × 全屋寬，深度同理。
   area=rectShare(room)*totalW*totalD;
  }else if(totalArea>0&&shareSum>0&&room.scope!=='other'){
   // 有印刷淨面積（OCR／面積段讀值）時按矩形比例分配，比先驗典型值可信；
   // 封頂放寬到先驗上限 1.3 倍，避免大客廳被壓扁。
   area=totalArea*rectShare(room)/shareSum;
   return {i,area_sqm:round2(Math.min(area,prior[1]*1.3)),name:String(room.name||''),estimated:true,anchored:true};
  }
  if(!(area>0))area=prior[2];
  return {i,area_sqm:round2(Math.min(area,prior[1])),name:String(room.name||''),estimated:true};
 });
}
