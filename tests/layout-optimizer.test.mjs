import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import {optimizeLayout} from '../worker/layout-optimizer.js';
import {chooseOptimization,validateCandidate,validateOptimizationInput,assessLayout} from '../public/layout-optimization.js';
import {planCirculation,segmentClearance,pointClearance,routePoint} from '../public/circulation-domain.js';
const item=(id,type,x,z,w=.7,d=.7)=>({id,type,name:id,x,z,w,d,h:1,rotation:0,brand:'My brand',productId:'catalog-'+id,priceSnapshot:{currency:'HKD',amount:4000}});
const project={room:{width:6,depth:6,height:2.7},items:[item('goal','chair',0,-1.9),item('block','cabinet',0,0,2,.6)],style:'warm',purpose:'living',config:{profile:'senior',entry:'bottom',offset:.5,targetId:'goal'}};
const positions=p=>p.items.map(({id,x,z,rotation})=>({id,x,z,rotation}));
const proposal={placements:positions(project).map(p=>p.id==='block'?{...p,x:-1.9,reason:'靠側擺放，讓出中央通道。'}:p)};

test('optimization selects verified improvement and preserves catalog, dimensions, HKD price and every ID',()=>{validateOptimizationInput(project);const result=chooseOptimization(project,[proposal],project.config);assert.equal(result.improved,true);assert.ok(result.after.target.length<result.before.target.length-1);assert.equal(result.after.target.turns,0);assert.equal(result.after.reachable,result.before.reachable);const accepted=validateCandidate(project,proposal.placements,project.config);for(const original of project.items){const next=accepted.find(i=>i.id===original.id);for(const key of ['brand','productId','w','d','h','priceSnapshot'])assert.deepEqual(next[key],original[key]);}assert.equal(project.items[1].x,0);});
test('malformed, invented, duplicate, resized, overlapping and out-of-room placements are rejected',()=>{const base=structuredClone(proposal.placements);const bad=[base.slice(0,1),[base[0],base[0]],[base[0],{...base[1],id:'invented'}],[base[0],{...base[1],w:.1}],[base[0],{...base[1],x:NaN}],[base[0],{...base[1],x:20}],[base[0],{...base[1],x:0,z:-1.9}]];for(const placements of bad)assert.throws(()=>validateCandidate(project,placements,project.config));});
test('locked items and kitchen plumbing/cooktop cannot be silently relocated',()=>{for(const type of ['cabinet','sink','stove']){const p=structuredClone(project);p.items[1].type=type;p.items[1].locked=type==='cabinet';assert.throws(()=>validateCandidate(p,proposal.placements,p.config),/固定/);}});
test('door widths are checked in shared route geometry, and candidates cannot block other known doors',()=>{const p=structuredClone(project);p.room.planRoom={openings:[{kind:'door',edge:'bottom',offset:.45,width:.1}]};const config={...p.config,door:p.room.planRoom.openings[0]};assert.equal(planCirculation(p,config).ok,false);assert.throws(()=>planCirculation(p,{...config,door:{...config.door,width:.5}}),/門位/);p.room.planRoom.openings=[{kind:'door',edge:'left',offset:.4,width:.2}];assert.throws(()=>validateCandidate(p,proposal.placements,p.config),/門口/);});
test('no improvement or a new inaccessible furniture front preserves original layout',()=>{assert.equal(chooseOptimization(project,[{placements:positions(project)}],project.config).improved,false);const p=structuredClone(project);p.items.push(item('another','chair',1.8,-1.5));const candidate={placements:[...proposal.placements,{id:'another',x:1.8,z:2.5,rotation:0}]};assert.ok(assessLayout(p,p.config).reachable.includes('another'));assert.equal(chooseOptimization(p,[candidate],p.config).improved,false);});
test('smoothed path includes exact endpoints and full rotated-segment clearance, with distance-based walking',()=>{const p=structuredClone(project);p.items[1].rotation=32;p.items[1].z=.5;const r=planCirculation(p,p.config);assert.equal(r.ok,true);assert.deepEqual(r.path[0],r.startPoint);assert.deepEqual(r.path.at(-1),r.goalPoint);for(let j=1;j<r.path.length;j++)for(const i of p.items){assert.ok(segmentClearance(r.path[j-1],r.path[j],i)>=r.width/2-1e-8);for(let k=0;k<30;k++){const a=r.path[j-1],b=r.path[j],v=[a[0]+(b[0]-a[0])*k/30,a[1]+(b[1]-a[1])*k/30];assert.ok(pointClearance(v,i)>=r.width/2-1e-8);}}assert.deepEqual(routePoint([[0,0],[3,0],[3,1]],.5),[2,0]);assert.equal(segmentClearance([-1,0],[1,0],{x:0,z:0,w:.2,d:.2,rotation:45}),0);});
test('LayoutAgent uses one bounded AI call with current geometry and requested width, no quote mock',async t=>{let calls=0;t.mock.method(globalThis,'fetch',async(url,options)=>{calls++;assert.equal(url,'https://api.deepseek.com/chat/completions');const body=JSON.parse(options.body),input=JSON.parse(body.messages[1].content);assert.equal(body.max_tokens,3500);assert.equal(body.thinking.type,'disabled');assert.equal(input.clearWidthMeters,.9);assert.equal(input.route.targetId,'goal');assert.equal(input.items.length,2);assert.ok(body.messages[0].content.includes('ALL existing IDs'));return Response.json({choices:[{message:{content:JSON.stringify({candidates:[proposal]})}}]});});const result=await optimizeLayout(project,{DEEPSEEK_API_KEY:'test'});assert.equal(calls,1);assert.equal(result.agent,'layout');assert.equal(result.improved,true);});
test('AI failure or missing credentials fall back to verified local search, never a fabricated optimization',async t=>{let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('unavailable',{status:503});});const fallback=await optimizeLayout(project,{DEEPSEEK_API_KEY:'test'});assert.equal(calls,1);assert.equal(fallback.engine,'local-search');assert.equal(fallback.model,null);assert.equal(fallback.improved,true);assert.ok(fallback.after.target.length<fallback.before.target.length);validateCandidate(project,fallback.placements,project.config);const noKey=await optimizeLayout(project,{});assert.equal(calls,1);assert.equal(noKey.engine,'local-search');assert.equal(noKey.improved,true);});
test('local search candidate is arbitrated together with AI candidates',async t=>{t.mock.method(globalThis,'fetch',async()=>Response.json({choices:[{message:{content:JSON.stringify({candidates:[{placements:positions(project)}]})}}]}));const result=await optimizeLayout(project,{DEEPSEEK_API_KEY:'test'});assert.equal(result.engine,'remote-ai+local-search');assert.equal(result.model,'deepseek-flash');assert.equal(result.improved,true);assert.ok(result.after.target.length<result.before.target.length-.5);assert.ok(result.after.target.turns<=result.before.target.turns);});
test('no verified improvement from AI or search keeps the original layout',async()=>{const settled={room:{width:6,depth:6,height:2.7},items:[{...item('goal','chair',0,-1.9),locked:true}],style:'warm',purpose:'living',config:{profile:'senior',entry:'bottom',offset:.5,targetId:'goal'}};const result=await optimizeLayout(settled,{});assert.equal(result.engine,'local-search');assert.equal(result.improved,false);assert.deepEqual(result.changes,[]);});
test('API exposes optimization through current Worker and rejects bad input before calling AI',async()=>{const response=await worker.fetch(new Request('https://domira.test/api/layout/optimize',{method:'POST',body:JSON.stringify({...project,items:[]})}),{});assert.equal(response.status,400);assert.match((await response.json()).error,/1–24/);});
test('entrance boundary connector rejects a thin obstruction even when the interior grid is clear',()=>{const p=structuredClone(project);p.items=[p.items[0],item('thin','cabinet',0,2.975,1.2,.05)];p.room.planRoom={openings:[{kind:'door',edge:'bottom',offset:.4,width:.2}]};const r=planCirculation(p,{...p.config,door:p.room.planRoom.openings[0]});assert.equal(r.ok,false);assert.match(r.reason,/連接段/);});
test('shortcut path still reports rugs crossed between its endpoints',()=>{const p=structuredClone(project);p.items=[p.items[0],item('rug','rug',0,.7,1.5,1)];const r=planCirculation(p,p.config);assert.equal(r.ok,true);assert.equal(r.path.length,2);assert.deepEqual(r.rugs,['rug']);});

test('slow AI times out and local search fallback returns promptly',async t=>{
 t.mock.method(globalThis,'fetch',()=>new Promise(resolve=>setTimeout(()=>resolve(Response.json({choices:[{message:{content:JSON.stringify({candidates:[proposal]})}}]})),5000)));
 const started=Date.now();
 const result=await optimizeLayout(project,{DEEPSEEK_API_KEY:'test'},{aiTimeoutMs:60});
 assert.ok(Date.now()-started<3000,'逾時後應立刻以本地搜尋兜底，不等慢 AI');
 assert.equal(result.engine,'local-search');
 assert.equal(result.improved,true);
});
test('AI-generated layout description reports circulation verification honestly',async()=>{
 const {validateAILayout}=await import('../worker/layout.js');
 const layout=validateAILayout({description:'測試方案。',items:[
  {type:'sofa',modelStyle:'cloud',x:0,z:-1.4,rotation:0,color:'#bcb5a4'},
  {type:'chair',modelStyle:'arc',x:2.2,z:.4,rotation:270,color:'#bcb5a4'},
  {type:'table',modelStyle:'oval',x:0,z:-.2,rotation:0,color:'#bcb5a4'},
 ]},{width:6,depth:4,height:2.7},{purpose:'living',mobility:'senior'});
 assert.ok(layout.circulation,'生成結果應附動線驗算');
 assert.match(layout.description,/動線驗算（適老步行 0\.9 m）：可達家具 \d+\/\d+/);
});
test('homepage hero copy is not duplicated',async()=>{
 const {readFile}=await import('node:fs/promises');
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.ok(!html.includes('適合你嗎？適合你嗎？'));
});
