'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),Module=require('module'),espree=require('espree');
const sim=require('../../benchmark-sim'),prior=require('../../../games/huolong/ai/deep-prior-s129'),rules=require('../../../games/huolong/rules'),flags=require('../../../games/huolong/ai/ai-flags');
const search=require('../../../games/huolong/ai/deep-search-v2');
const root=path.resolve(__dirname,'../../../..'),hf=path.join(root,'app/games/huolong/hint-ai.js');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function loadHint(evaluate){
const m=new Module(hf,module);m.filename=hf;m.paths=Module._nodeModulePaths(path.dirname(hf));
const req=m.require.bind(m);m.require=id=>id==='./ai/deep-search-v2'?{evaluateDeepSearchV2:evaluate}:req(id);
m._compile(fs.readFileSync(hf,'utf8'),hf);return m.exports.computeVipHint;
}
function games(){
const s={cheat:0,calls:0,lead:0,follow:0,decisions:0,illegal:0,changed:0,protected:0,passed:0};
const fail=()=>{s.cheat++;throw Error('hidden data');};
const trap=new Proxy({},{get:fail,has:fail,ownKeys:fail,getOwnPropertyDescriptor:fail});
const onF=sim.buildProductionEvalFlags({deepSearchEngine:true,deepSearchV2:true,deepPriorS129:true});
const offF={...onF,deepPriorS129:false},opts={algoVersion:'v5',maxThinkMs:80};
let pending=null;
const orig=prior.evaluateDeepPriorS129;
prior.evaluateDeepPriorS129=(...args)=>{
assert.strictEqual(pending,null,'duplicate forward');s.calls++;
const q=orig(...args);
pending=new Map(args[3].map((x,i)=>[x.cand.cards,q.rawPriorScores[i]]));
if(q.deltas.some(x=>x!==0))s[args[0].roundPlays.length?'follow':'lead']++;
return q;
};
const hint=loadHint(c=>{
if(!pending)assert.strictEqual(c.priorScores,null);
else{
s.passed++;assert.ok(c.priorScores);
c.candidates.forEach((x,i)=>{assert.ok(pending.has(x));assert.strictEqual(c.priorScores[i],pending.get(x));});
for(const k of ['protectPriorTop1','screenPriorTopK'])assert.strictEqual(c.priorOptions[k],prior.DEEP_PRIOR_S129_CONFIG[k]);
}
const r=search.evaluateDeepSearchV2(c);if(r.stats.priorProtectedInElite)s.protected++;return r;
});
try{
for(let pair=0;pair<15;pair++){
const deal=sim.generateDuplexDeal(pair,20261224),st=sim.createDealState(deal);
while(st.hands.top.length||st.off){
const seat=(st.leaderIdx+st.off)%4,pos=sim.SEAT_TURN_ORDER[seat],p={position:pos,seat,hand:st.hands[pos]};
const gs=sim.buildAlignedDecisionGs(deal,st,pos,seat,onF);
gs.hands=new Proxy({},{get:(_t,k)=>k===pos||k===String(seat)?p.hand:fail(),ownKeys:fail});
gs.players=sim.SEAT_TURN_ORDER.map((x,i)=>({position:x,hand:i===seat?p.hand:trap}));
if(seat!==0){gs.bottomCards=trap;gs.visibleBottomCards=trap;gs.bottom=trap;}
pending=null;const on=hint(p,gs,{...opts,aiFlags:onF}),after=s.calls;pending=null;
const off=hint(p,gs,{...opts,aiFlags:offF});assert.strictEqual(s.calls,after);
s.decisions++;if(!rules.validatePlay(p.hand,on.cardIds,gs).ok)s.illegal++;
if(!sim.cardIdSetsEqual(on.cardIds,off.cardIds))s.changed++;
sim.applyDuplexPlay(deal,st,seat,pos,sim.selectPlayedCards(p.hand,on));
}
}
}finally{prior.evaluateDeepPriorS129=orig;}
return s;
}
function baseline(){
const file=path.join(root,'app/scripts/benchmark-sim.js'),m=new Module(file,module);
m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));
let trace=[],oracle=false;
const baseHint=loadHint(c=>search.evaluateDeepSearchV2({...c,priorScores:null,priorOptions:null}));
const bot=require('../../../games/huolong/bot'),req=m.require.bind(m);
m.require=id=>id==='../games/huolong/bot'?{...bot,getHintCards:(p,g,o)=>{
const r=oracle?baseHint(p,g,o):bot.getHintCards(p,g,o);trace.push([p.seat,r.cardIds.slice().sort()]);return r;
}}:req(id);
m._compile(fs.readFileSync(file,'utf8'),file);
const iso=m.exports,clock=Date.now;
try{
Date.now=()=>0;
for(let pair=0;pair<2;pair++){
const deal=iso.generateDuplexDeal(pair,20261224),cfg={newAlgo:'v5',baseAlgo:'v4',newFlags:iso.buildProductionEvalFlags({deepPriorS129:false})};
const out=[];
for(const mode of [false,true]){
oracle=mode;trace=[];const r=iso.runDuplexPair(pair,deal,cfg,{maxThinkMs:99999});
assert.ok(trace.length>100);
out.push([r.pairDiff,r.legA.finalIdleScore,r.legB.finalIdleScore,trace.length,sha(JSON.stringify(trace))]);
}
assert.deepStrictEqual(out[0],out[1]);
}
}finally{Date.now=clock;}
}
function staticCheck(){
assert.strictEqual(typeof flags.DEFAULT_AI_FLAGS.deepPriorS129,'boolean');
assert.strictEqual(flags.ALL_OFF_AI_FLAGS.deepPriorS129,false);
for(const v of [false,true])assert.strictEqual(flags.resolveStage90Flags({},{deepPriorS129:v}).deepPriorS129,v);
const c=prior.DEEP_PRIOR_S129_CONFIG;assert.ok(Object.isFrozen(c));
for(const k of ['minHandCards','maxHandCards','nnWeight','leadScale','followScale','maxDeltaClip','minSpreadThreshold','blendV2FollowWeight','outputUnitScale'])assert.ok(Number.isFinite(c[k]));
assert.ok(c.minHandCards>=1&&c.maxHandCards<=39&&c.nnWeight>=0&&c.maxDeltaClip>0&&c.blendV2FollowWeight>=0&&c.blendV2FollowWeight<=1&&c.outputUnitScale>0);
assert.strictEqual(typeof c.protectPriorTop1,'boolean');assert.ok(Number.isInteger(c.screenPriorTopK)&&c.screenPriorTopK>=0&&c.screenPriorTopK<=12);
for(const [f,max] of [['ai/ai-flags.js',6144],['ai/deep-prior-s129.js',8192],['ai/deep-search-v2.js',16384]]){
const b=fs.readFileSync(path.join(root,'app/games/huolong',f)),src=b.toString();
assert.ok(b.length<=max&&!b.includes(13),f);
assert.ok(!/Math\s*(?:\.\s*random|\[\s*['"]random['"]\s*\])/.test(src));
const ast=espree.parse(src,{ecmaVersion:'latest'});
(function visit(n,d){
if(!n||typeof n!=='object')return;
if(/^(Function|ArrowFunction)/.test(n.type||''))d++;
if(!d&&n.type==='NewExpression')assert.ok(!/(?:Array|Buffer)$/.test(n.callee.name||''));
for(const v of Object.values(n)){if(Array.isArray(v))v.forEach(x=>visit(x,d));else if(v&&typeof v==='object')visit(v,d);}
})(ast,0);
assert.ok(!ast.body.some(n=>n.type==='VariableDeclaration'&&n.kind!=='const'));
}
for(const f of ['ai-deep-prior-s129-core.test.js','ai-deep-prior-s129-audit.test.js']){
const b=fs.readFileSync(path.join(__dirname,f));assert.ok(b.length<=8192&&!b.includes(13),f);
}
for(const [f,h] of [['card-utils.js','fa652a873df812494a1a0db957da317f959847558ba19a853afb711f5316e06e'],['nn-weights-v1.json','c6adbf1f441e48c10f3b6da1e9d35cb5dc11391b19c742920220c08b9df2272f'],['nn-weights-v2.json','37e3a0f1518282f098b005af614a859638280116ca949e1bd4cc739f5544eb92']])assert.strictEqual(sha(fs.readFileSync(path.join(root,'app/games/huolong/ai',f))),h);
}
function run(test){
let real;const getReal=()=>real||(real=games());
test('prior-s129 Proxy + prior protection',()=>{const s=getReal();assert.strictEqual(s.cheat,0);assert.ok(s.lead>0&&s.follow>0&&s.passed>0&&s.protected>0);console.log('    E2E '+JSON.stringify(s));});
test('prior-s129 >=100 legal',()=>{assert.ok(getReal().decisions>=100);assert.strictEqual(getReal().illegal,0);});
test('prior-s129 false=Stage129',baseline);
test('prior-s129 static purity',staticCheck);
test('prior-s129 57 seed isolation',()=>{
const {ALL_RESERVED_HOLDOUT_SEEDS:h}=require('../../tune-huolong-weights');assert.ok(h.length>=68);assert.strictEqual(new Set(h).size,h.length);
const deny=new Set([...h,20261224,20261225,20280101,20280102,20280103,20280104,20270309,20270310,20270311,20270312]);
for(const f of ['nn-weights-v1.json','nn-weights-v2.json','nn-deep-v1.meta.json','nn-leaf-v1.meta.json']){
const d=JSON.parse(fs.readFileSync(path.join(root,'app/games/huolong/ai',f))),m=d.meta||d;
for(const x of [...(m.trainSeeds||[]),...(m.valSeeds||[])])deny.add(x);
}
const m=JSON.parse(fs.readFileSync(path.join(root,'app/games/huolong/ai/nn-prior-s129.meta.json')));
assert.deepStrictEqual(m.trainSeeds.slice().sort(),[...Array.from({length:28},(_,i)=>20260901+i),...Array.from({length:28},(_,i)=>20261001+i)]);
assert.deepStrictEqual(m.valSeeds,[20260999]);
const seeds=[...m.trainSeeds,...m.valSeeds];assert.strictEqual(new Set(seeds).size,57);
seeds.forEach(x=>assert.ok(Number.isSafeInteger(x)&&!deny.has(x)&&!(x>=20260101&&x<=20260814)));
assert.ok(getReal().changed>=1);console.log('    sealed='+h.length+' changed='+getReal().changed);
});
}
module.exports={run};
