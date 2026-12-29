// Whole-home planning attempt on the anonymous demo home (senior profile).
// Cross-room: door graph BFS from the entry space + door clear widths.
// Per-room: assessLayout + searchLayout (local optimizer, deterministic).
import {DEMO_HOME, DEMO_HOME_REPORT} from '../public/demo-home.js';
import {validateHome} from '../public/home-domain.js';
import {assessLayout} from '../public/layout-optimization.js';
import {searchLayout} from '../public/layout-search.js';

const home = structuredClone(DEMO_HOME);
validateHome(home);
const byId = new Map(home.rooms.map(r => [r.id, r]));

// --- Cross-room graph from extracted door connections ---
const adj = new Map(home.rooms.map(r => [r.id, []]));
for (const d of home.doors) {
  const [a, b] = d.connectsRoomIds || [];
  if (a && b && byId.has(a) && byId.has(b)) {
    adj.get(a).push({to: b, door: d});
    adj.get(b).push({to: a, door: d});
  }
}
const entry = home.rooms.find(r => r.name === '主入口') || home.rooms[0];
const dist = new Map([[entry.id, {hops: 0, minDoor: Infinity, via: null}]]);
const queue = [entry.id];
while (queue.length) {
  const id = queue.shift();
  for (const {to, door} of adj.get(id)) {
    const next = {hops: dist.get(id).hops + 1, minDoor: Math.min(dist.get(id).minDoor, door.width_m), via: byId.get(id).name};
    if (!dist.has(to) || next.hops < dist.get(to).hops) { dist.set(to, next); queue.push(to); }
  }
}
console.log('== 跨房間動線（適老 0.90m 門寬參考）起點:', entry.name);
for (const r of home.rooms) {
  const d = dist.get(r.id);
  console.log(d
    ? `${r.name}: ${d.hops} 道門, 沿途最窄門 ${d.minDoor === Infinity ? '—' : d.minDoor.toFixed(2) + 'm'}${d.minDoor < .9 ? ' ⚠ 低於適老參考' : ''}`
    : `${r.name}: ⚠ 門圖上無連通路徑（提取未記錄連接門）`);
}
console.log('門寬清單:', home.doors.map(d => `${d.id} ${d.width_m}m ${d.doorType}`).join(' · '));

// --- Per-room senior assessment + optimization ---
console.log('\n== 單房適老評估 + 優化（searchLayout, seeds 7/11/1）');
let totBefore = 0, totAfter = 0, totTargets = 0;
for (const room of home.rooms) {
  if (!room.items.length) { console.log(`${room.name}: 無可編輯家具，跳過`); continue; }
  // Entry = door toward the main entrance on the cross-room graph.
  const toward = home.doors.filter(d => (d.connectsRoomIds || []).includes(room.id))
    .sort((a, b) => Math.min(...a.connectsRoomIds.filter(id => id && id !== room.id).map(id => dist.get(id)?.hops ?? 99))
      - Math.min(...b.connectsRoomIds.filter(id => id && id !== room.id).map(id => dist.get(id)?.hops ?? 99)))[0];
  const door = toward ? room.openings.find(o => o.kind === 'door' &&
    Math.abs((o.offset + o.width / 2) - ((o.edge === 'top' || o.edge === 'bottom')
      ? (toward.x - (room.x - room.width / 2)) / room.width
      : (toward.z - (room.z - room.depth / 2)) / room.depth)) < .08) : room.openings.find(o => o.kind === 'door');
  const target = room.items.find(i => ['sofa', 'bed', 'desk', 'dining'].includes(i.type)) || room.items[0];
  const project = {
    room: {width: room.width, depth: room.depth, height: room.height, polygon: room.polygon,
      planRoom: {name: room.name, kind: room.kind, openings: room.openings}},
    items: structuredClone(room.items),
  };
  const config = {profile: 'senior', entry: door?.edge || 'bottom',
    offset: door ? door.offset + door.width / 2 : .5, targetId: target.id};
  try {
    const before = assessLayout(project, config);
    const result = searchLayout(project, config, {seeds: [7, 11, 1], iterations: 900, maxMs: 6000});
    totBefore += before.reachable.length; totTargets += before.total;
    totAfter += result.after?.reachable ?? before.reachable.length;
    console.log(`${room.name}: 可達 ${before.reachable.length}/${before.total} → ${result.after?.reachable ?? '?'}/${before.total}` +
      ` improved=${result.improved} 目標(${target.name})${before.target.ok ? '可達' : '不可達'}→${result.after?.targetOk ? '可達' : '不可達'}` +
      ` ${result.elapsedMs}ms`);
  } catch (e) {
    console.log(`${room.name}: 評估失敗 ${e.message}`);
  }
}
console.log(`\n全屋可達率: ${totBefore}/${totTargets} → 優化後 ${totAfter}/${totTargets}`);
console.log('匯入規模:', JSON.stringify(DEMO_HOME_REPORT));
