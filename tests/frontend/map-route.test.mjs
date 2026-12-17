import test from 'node:test';
import assert from 'node:assert/strict';
import {createRoutePlanner} from '../../cinema/static/js/map-route.js';
import {routeInstruction} from '../../cinema/static/js/map-directions.js';
globalThis.document={createElement:()=>({append(){},textContent:''})};
function fixture(result,status='complete',byMode) {
 const added=[], removed=[];let fit=0;
 class Shape {constructor(options){this.options=options;}}
 const plannerFor=(mode)=>{
  const spec=byMode?.[mode]||{status,result};
  return class {clear(){} search(a,b,done){done(spec.status,spec.result);}};
 };
 const A={Polyline:Shape,Marker:Shape,Walking:plannerFor('walking'),Driving:plannerFor('driving'),plugin:(name,done)=>done()};
 const map={add:v=>added.push(...v),remove:v=>removed.push(...v),setFitView:()=>fit++};
 const panel={hidden:true,replaceChildren(){}};
 return {planner:createRoutePlanner(A,map,panel),added,removed,panel,fit:()=>fit};
}
for (const mode of ['walking','driving']) test(`${mode} draws provider road geometry and directions`,async()=>{
 const path=[[116,39],[116.001,39.002],[116.003,39.004]];
 const f=fixture({routes:[{distance:800,time:600,steps:[{path,instruction:'Turn right'}]}]});
 await f.planner.search(path[0],path.at(-1),mode);
 assert.deepEqual(f.added[0].options.path,path);assert.equal(f.added.length,3);assert.equal(f.panel.hidden,false);assert.equal(f.fit(),1);
 f.planner.clear();assert.equal(f.removed.length,3);assert.equal(f.panel.hidden,true);
});
test('missing road geometry never becomes a fake straight line',async()=>{
 const f=fixture({routes:[{steps:[]}]});await assert.rejects(f.planner.search([116,39],[117,40]),/route_no_data/);assert.equal(f.added.length,0);
});
test('walking and driving routes stay on the map together',async()=>{
 const walk=[[116,39],[116.002,39.001]];
 const drive=[[116,39],[116.004,39.003],[116.006,39.002]];
 const f=fixture(null,'error',{
  walking:{status:'complete',result:{routes:[{distance:900,time:700,steps:[{path:walk,instruction:'Walk straight'}]}]}},
  driving:{status:'complete',result:{routes:[{distance:1400,time:240,steps:[{path:drive,instruction:'Drive ahead'}]}]}},
 });
 const summary=await f.planner.searchModes(walk[0],drive.at(-1),['walking','driving']);
 assert.deepEqual(summary.routes.map(route=>route.mode),['walking','driving']);
 assert.equal(summary.errors.length,0);
 assert.equal(f.added.length,4);
 assert.equal(f.added[0].options.strokeColor,'#e26a00');
 assert.deepEqual(f.added[0].options.path,walk);
 assert.equal(f.added[1].options.strokeColor,'#2168d9');
 assert.deepEqual(f.added[1].options.path,drive);
 assert.equal(f.panel.hidden,false);
 assert.equal(f.fit(),1);
});
test('one available route is still drawn when the other has no road',async()=>{
 const path=[[116,39],[116.002,39.002]];
 const f=fixture(null,'error',{
  walking:{status:'complete',result:{routes:[{distance:500,time:400,steps:[{path,instruction:'Walk'}]}]}},
  driving:{status:'complete',result:{routes:[{steps:[]}]}},
 });
 const summary=await f.planner.searchModes(path[0],path.at(-1),['walking','driving']);
 assert.deepEqual(summary.routes.map(route=>route.mode),['walking']);
 assert.equal(summary.errors[0].code,'route_no_data');
 assert.equal(f.added.length,3);
 assert.equal(f.added[0].options.strokeColor,'#e26a00');
});
test('encoded provider polyline is drawn',async()=>{
 const f=fixture({routes:[{distance:400,time:300,steps:[{polyline:'116.1,39.9;116.2,39.91',instruction:'Continue'}]}]});
 await f.planner.search([116.1,39.9],[116.2,39.91],'walking');
 assert.deepEqual(f.added[0].options.path,[[116.1,39.9],[116.2,39.91]]);
});
test('provider permission failure stays an error',async()=>{
 const f=fixture({info:'INVALID_USER_KEY'},'error');await assert.rejects(f.planner.search([116,39],[117,40]),/route_permission/);assert.equal(f.added.length,0);
});
test('route connection failure is distinct from denied permission',async()=>{
 const f=fixture({info:'MAP_CONNECTION'},'error');await assert.rejects(f.planner.search([116,39],[117,40]),/route_connection/);assert.equal(f.added.length,0);
});

test("walking instructions from AMap retain roads, bearings, distances and turns", () => {
  const steps = [
    ["沿奥林匹克路向西北步行159米向右前方行走", "Walk northwest along Olympic Road for 159 m, then bear right."],
    ["沿奥林匹克路向北步行198米右转", "Walk north along Olympic Road for 198 m, then turn right."],
    ["沿北土城路向西北步行171米左转", "Walk northwest along Beitucheng Road for 171 m, then turn left."],
    ["沿西大望路辅路向北步行1537米向右前方行走", "Walk north along Xidawang Service Road for 1537 m, then bear right."],
  ];
  for (const [instruction, expected] of steps) {
    assert.equal(routeInstruction({ instruction }, "walking", "en"), expected);
    assert.equal(routeInstruction({ instruction }, "walking", "zh"), instruction);
  }
});

test("driving directions handle structured fields, route text and missing details", () => {
  const driving = step => routeInstruction(step, "driving", "en");
  assert.equal(driving({ road: "建国路", orientation: "正东", distance: 200, action: "左转" }),
    "Drive east along Jianguo Road for 200 m, then turn left.");
  assert.equal(driving({ instruction: "沿建国门外大街途径建国路向东行驶1.3千米向右前方行驶进入辅路" }),
    "Drive east along Jianguomenwai Street for 1.3 km, then bear right onto the service road.");
  assert.equal(driving({ instruction: "沿建国路出口途径建国路向东行驶333米左转调头" }),
    "Drive east along Jianguo Road Exit for 333 m, then make a U-turn.");
  assert.equal(driving({ road: [], distance: 47, assistant_action: "到达目的地" }),
    "Drive for 47 m, then arrive at the destination.");
  assert.equal(driving({ instruction: "Turn left onto Main Street." }), "Turn left onto Main Street.");
  assert.equal(driving({ instruction: "暂无详情" }), "Follow the highlighted route.");
  assert.equal(routeInstruction({}, "walking", "zh"), "继续前行");
});
