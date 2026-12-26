'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),{ performance }=require('perf_hooks');
const base=path.resolve(__dirname,'../../../games/huolong'),fk=require(path.join(base,'ai/fast-kernel'));
const soft=require(path.join(base,'ai/soft-belief')),engine=require(path.join(base,'ai/deep-search-engine'));
const rules=require(path.join(base,'rules')),sim=require('../../benchmark-sim');
const POS=['top','left','bottom','right'];
function fixture(n=12,pair=0) {
const deal=sim.generateDuplexDeal(pair,20261224),st=sim.createDealState(deal),m=fk.createKernelMeta(deal.trumpSuit,deal.currentLevel);
const random=sim.createSeededRng(17 + pair),buf=new Int32Array(12000);
while (st.hands.top.length > n || st.off) {
const seat=(st.leaderIdx + st.off) & 3,pos=POS[seat],hand=st.hands[pos],hc=fk.cardsToCounts(hand);
const num=st.off ? fk.generateLegalFollowMoves(hc,fk.cardsToMoveCode(st.roundPlays[0].cards),m,buf) : fk.generateLegalLeadMoves(hc,m,buf);
const singles=Array.from(buf.subarray(0,num)).filter(c=>fk.moveLen(c) === 1);
const code=singles[Math.floor(random() * singles.length)];
sim.applyDuplexPlay(deal,st,seat,pos,fk.moveCodeToCards(code,hand));
}
const mySeat=st.leaderIdx,hand=st.hands[POS[mySeat]],gs=sim.buildAlignedDecisionGs(deal,st,POS[mySeat],mySeat,sim.buildProductionEvalFlags());
gs.currentLevel=deal.currentLevel;gs.roundPlays=st.roundPlays;
Object.defineProperty(gs,'hands',{ get() { throw Error('Hidden hands');} });
Object.defineProperty(gs,'bottom',{ get() { throw Error('Raw bottom');} });
const count=fk.generateLegalLeadMoves(fk.cardsToCounts(hand),m,buf);
const candidates=Array.from(buf.subarray(0,Math.min(15,count))).map(c=>fk.moveCodeToCards(c,hand));
return { gs,mySeat,hand,candidates,baseScores: new Float64Array(candidates.length),meta: m,maxThinkMs: 99999,config: { earlyExitGapPts: 1e9 } };
}
function constrained() {
const deck=rules.createDeck(),unknown=['spade','heart','diamond'].flatMap(s=>[...deck.filter(c=>c.suit === s && c.value === '3'),...deck.filter(c=>c.suit === s && c.value === '4').slice(0,1)]);
const hand=[...deck.filter(c=>c.suit === 'club' && c.value === '5'),...deck.filter(c=>c.suit === 'club' && c.value === '6').slice(0,1)];
const bottom=deck.filter(c=>c.suit === 'club' && ['7','8'].includes(c.value)),ids=new Set([...unknown,...hand,...bottom].map(c=>c.id));
return { mySeat: 0,hand,gs: { trumpSuit: 'club',currentLevel: 'A',bankerSeat: 0,bottomCards: bottom,handCounts: [4,4,4,4],
trickHistory: [{ cards: deck.filter(c=>!ids.has(c.id)) }],currentTrick: [] },
belief: { knownVoids: { left: new Set(['heart','club','__main__']),bottom: new Set(['diamond','club','__main__']),right: new Set(['spade','club','__main__']) } } };
}
function run(test) {
test('public soft weights',()=>{
const deck=rules.createDeck(),card=(s,v)=>deck.find(c=>c.suit === s && c.value === v);
const plays=[{ seat: 0,cards: [card('heart','K')] },{ seat: 1,cards: [card('heart','3')] }];
const ruff=[{ seat: 0,cards: [card('heart','10')] },{ seat: 1,cards: [card('heart','5')] },{ seat: 2,cards: [card('heart','3')] },{ seat: 3,cards: [card('spade','3')] }];
const gs={ trumpSuit: 'club',currentLevel: 'A',trickHistory: [{ plays }],currentTrick: ruff };
Object.defineProperty(gs,'hands',{get(){throw Error('hidden');}});Object.defineProperty(gs,'bottom',{get(){throw Error('bottom');}});
const b={ knownVoids: { right: new Set(['heart']) } },p=soft.buildSoftBeliefProfile(gs,2,b,'club','A');
assert.ok(Object.isFrozen(p));assert.ok(p.suitPowerPenalty[6] < 1 && p.suitPowerPenalty[6] >= 0.20);assert.ok(p.trumpRuffPenalty[3] < 1 && p.trumpRuffPenalty[3] >= 0.25);
assert.strictEqual(soft.computeCardSeatWeight(p,1,24,1,12,true),0);
for(let s=0;s<4;s++)for(let i=0;i<54;i++){const w=soft.computeCardSeatWeight(p,s,i,i<52?(i/13)|0:4,10000,false);assert.ok(w>=0.20&&w<=1.50);}
const f=fixture(20),t=performance.now();for(let i=0;i<500;i++)soft.buildSoftBeliefProfile(f.gs,f.mySeat,null,f.gs.trumpSuit,f.gs.currentLevel);
const mean=(performance.now()-t)/500;console.log('    softProfileMeanMs='+mean);assert.ok(mean<0.05);
});
test('48-world legal replay/repair',()=>{
const ctx=constrained(),a=engine.createPublicSampler(ctx),b=engine.createPublicSampler(ctx);let repairs=0;
for(let w=0;w<48;w++){
const x=a.sample(w),y=b.sample(w);repairs+=x.repairs;
assert.deepStrictEqual(x.hands,y.hands);assert.deepStrictEqual(x.bottom,y.bottom);
for(let s=0;s<4;s++){assert.strictEqual(x.hands[s].reduce((v,n)=>v+n,0),4);for(let id=0;id<54;id++)if(a.publicContext.voids[s*5+a.meta.effSuit[id]])assert.strictEqual(x.hands[s][id],0);}
for(let id=0;id<54;id++)assert.strictEqual(x.hands.reduce((v,h)=>v+h[id],x.bottom[id])+a.publicContext.playedCounts[id],3);
const saved=x.hands.map(h=>new Uint8Array(h));a.sample(999);assert.deepStrictEqual(a.sample(w).hands,saved);
}
console.log('    deterministicRepairs='+repairs);assert.ok(repairs>0);
});
test('12-card terminal/1x bottom',()=>{
const c=fixture(12,2),r=engine.evaluateDeepSearch(c);assert.ok(r.stats.isEndgameDirect&&r.stats.stage2Ran);assert.strictEqual(r.stats.worldsRun,48);assert.strictEqual(r.stats.stage2TerminalPaths,48*r.stats.eliteCount);
const sampler=engine.createPublicSampler(c),scratch=engine.createRolloutScratch();let captured=0,held=0;
for(let w=0;w<12;w++){const world=sampler.sample(w);
for(const cards of c.candidates){const code=fk.cardsToMoveCode(cards),full=engine.scoreSampledWorld(sampler,world,code,12,scratch),bonus=scratch.bottomBonus;
assert.ok(scratch.terminal);const empty={hands:world.hands,bottom:new Uint8Array(54)};
const without=engine.scoreSampledWorld(sampler,empty,code,12,scratch),sign=(c.mySeat&1)!==(sampler.publicContext.dealerSeat&1)?1:-1;
assert.ok(full-without===sign*bonus);if(bonus)captured++;else held++;
}}assert.ok(captured>0&&held>0);console.log('    bottomCapture/Hold='+captured+'/'+held);
});
test('elite anchoring/early exit',()=>{
const c=fixture(22,1),r=engine.evaluateDeepSearch(c),elite=new Set(r.stats.eliteIndices);assert.ok(r.stats.stage2Ran);assert.ok(elite.has(0));
const floor=Math.min(...r.stats.eliteIndices.map(i=>r.scores[i]))-1;
for(let i=0;i<r.scores.length;i++)if(!elite.has(i))assert.ok(r.scores[i]<floor);
const base=new Float64Array(c.candidates.length);base[0]=100000;
const easy=engine.evaluateDeepSearch({...c,baseScores:base,config:{earlyExitGapPts:22}});assert.ok(easy.stats.earlyExit&&!easy.stats.stage2Ran);
assert.ok(engine.evaluateDeepSearch({...c,maxThinkMs:5}).stats.earlyExit);
assert.strictEqual(engine.evaluateDeepSearch({...c,maxThinkMs:6,config:{...c.config,stage2SoftBudgetMs:0}}).stats.worldsRun,16);
});
test('Stage127 hooks',()=>{
const c=fixture(24,3);c.config={...c.config,stage1Tricks:1,midTricks:1};let prior=0,leaf=0;
const a=engine.evaluateDeepSearch({...c,priorScorer:x=>{prior++;return x.baseScores;},leafEvaluator:x=>{leaf++;assert.ok(x.hands.length===4);return 0;}});
const b=engine.evaluateDeepSearch({...c,priorScorer:null,leafEvaluator:null});assert.strictEqual(prior,1);assert.ok(leaf>0);assert.deepStrictEqual(a.scores,b.scores);
});
test('purity/speed 15 decisions',()=>{
const espree=require('espree');for(const name of ['soft-belief','deep-search-engine']){
const b=fs.readFileSync(path.join(base,'ai',name+'.js'));assert.ok(!b.includes(13));assert.ok(b.length<=(name==='soft-belief'?8192:16384));
const src=b.toString();assert.ok(!/Math\s*(?:\.\s*random|\[\s*['"]random['"]\s*\])/.test(src));
const ast=espree.parse(src,{ecmaVersion:'latest',sourceType:'script'});
(function visit(n,d){if(!n||typeof n!=='object')return;if(/^(Function|ArrowFunction)/.test(n.type||''))d++;if(!d&&n.type==='NewExpression')assert.ok(!/Array$/.test(n.callee.name||''));for(const v of Object.values(n)){if(Array.isArray(v))v.forEach(x=>visit(x,d));else if(v&&typeof v==='object')visit(v,d);}})(ast,0);
}
const fixtures=Array.from({length:15},(_,i)=>fixture(12+i,i));engine.evaluateDeepSearch(fixtures[0]);
const start=performance.now();for(const c of fixtures)assert.ok(engine.evaluateDeepSearch(c).scores.every(Number.isFinite));
const mean=(performance.now()-start)/15;console.log('    deepSearchMeanMs='+mean);assert.ok(mean<12,'meanMs='+mean);
});
}
module.exports={run};
