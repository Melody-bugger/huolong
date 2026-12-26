'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),Module=require('module'),espree=require('espree');
const sim=require('../../benchmark-sim'),prior=require('../../../games/huolong/ai/deep-prior-s129'),rules=require('../../../games/huolong/rules'),flags=require('../../../games/huolong/ai/ai-flags');
const {getHintCards}=require('../../../games/huolong/bot');
const root=path.resolve(__dirname,'../../../..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function realGames(){
  const s={cheat:0,calls:0,leadNonzero:0,followNonzero:0,decisions:0,illegal:0,changed:0};
  const fail=()=>{s.cheat++;throw Error('CHEAT:hidden data');};
  const trap=new Proxy({},{get:fail,has:fail,ownKeys:fail,getOwnPropertyDescriptor:fail});
  const onFlags=sim.buildProductionEvalFlags({deepSearchEngine:true,deepSearchV2:true,deepPriorS129:true});
  const offFlags=sim.buildProductionEvalFlags({deepSearchEngine:true,deepSearchV2:true,deepPriorS129:false});
  const opts={isVip:true,algoVersion:'v5',worldCount:1,maxThinkMs:80};
  const orig=prior.scoreDeepPriorS129;
  prior.scoreDeepPriorS129=function(...args){
    s.calls++;
    const d=orig(...args);
    if(d&&d.some(x=>x!==0)){
      const gs=args[0],cur=Array.isArray(gs.roundPlays)?gs.roundPlays:[];
      if(cur.length===0)s.leadNonzero++;else s.followNonzero++;
    }
    return d;
  };
  try{
    for(let pair=0;pair<15;pair++){
      const deal=sim.generateDuplexDeal(pair,20261224),state=sim.createDealState(deal);
      while(state.hands.top.length||state.off){
        const seat=(state.leaderIdx+state.off)%4,pos=sim.SEAT_TURN_ORDER[seat];
        const player={position:pos,seat,hand:state.hands[pos]};
        const gs=sim.buildAlignedDecisionGs(deal,state,pos,seat,onFlags);
        gs.hands=new Proxy({},{get:(_t,k)=>k===pos||k===String(seat)?player.hand:fail(),ownKeys:fail});
        gs.players=sim.SEAT_TURN_ORDER.map((p,i)=>({position:p,hand:i===seat?player.hand:trap}));
        if(seat!==0){gs.bottomCards=trap;gs.visibleBottomCards=trap;gs.bottom=trap;}
        const on=getHintCards(player,gs,opts),after=s.calls;
        const off=getHintCards(player,gs,{...opts,aiFlags:offFlags});
        assert.strictEqual(s.calls,after,'prior-off invoked prior');
        s.decisions++;
        if(!rules.validatePlay(player.hand,on.cardIds,gs).ok)s.illegal++;
        if(!sim.cardIdSetsEqual(on.cardIds,off.cardIds))s.changed++;
        sim.applyDuplexPlay(deal,state,seat,pos,sim.selectPlayedCards(player.hand,on));
      }
    }
  }finally{prior.scoreDeepPriorS129=orig;}
  return s;
}
function baselineAudit(){
  assert.strictEqual(flags.ALL_OFF_AI_FLAGS.deepPriorS129,false);
  assert.strictEqual(flags.resolveStage90Flags({},{deepPriorS129:true}).deepPriorS129,true);
  assert.strictEqual(flags.resolveStage90Flags({},{deepPriorS129:false}).deepPriorS129,false);
  const file=path.join(root,'app/scripts/benchmark-sim.js'),m=new Module(file,module);
  m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));m.trace=[];
  const src=fs.readFileSync(file,'utf8').replace('getAutoBuryCards, getHintCards','getAutoBuryCards, getHintCards: baseGetHintCards');
  assert.ok(src.includes('getHintCards: baseGetHintCards'));
  m._compile(src+'\nfunction getHintCards(p,g,o){const r=baseGetHintCards(p,g,o);module.trace.push([p.seat,r.cardIds.slice().sort()]);return r;}',file);
  const iso=m.exports,clock=Date.now;
  try{
    Date.now=()=>0;
    for(let pair=0;pair<2;pair++){
      const deal=iso.generateDuplexDeal(pair,20261224);
      m.trace=[];
      const a=iso.runDuplexPair(pair,deal,{newAlgo:'v5',baseAlgo:'v4',newFlags:iso.buildProductionEvalFlags({deepSearchEngine:true,deepSearchV2:true,deepPriorS129:false})},{worldCount:1,maxThinkMs:80});
      const ha=sha(JSON.stringify(m.trace)),la=m.trace.length;
      m.trace=[];
      const b=iso.runDuplexPair(pair,deal,{newAlgo:'v5',baseAlgo:'v4',newFlags:iso.buildProductionEvalFlags({deepSearchEngine:true,deepSearchV2:true})},{worldCount:1,maxThinkMs:80});
      const hb=sha(JSON.stringify(m.trace)),lb=m.trace.length;
      assert.deepStrictEqual([a.pairDiff,a.legA.finalIdleScore,a.legB.finalIdleScore,la,ha],[b.pairDiff,b.legA.finalIdleScore,b.legB.finalIdleScore,lb,hb]);
    }
  }finally{Date.now=clock;}
}
function staticAudit(){
  assert.strictEqual(typeof flags.DEFAULT_AI_FLAGS.deepPriorS129,'boolean');
  const cfg=prior.DEEP_PRIOR_S129_CONFIG;
  assert.ok(Object.isFrozen(cfg));
  for(const k of ['minHandCards','maxHandCards','nnWeight','leadScale','followScale','maxDeltaClip','minSpreadThreshold','blendV2FollowWeight','outputUnitScale']){
    assert.ok(Object.prototype.hasOwnProperty.call(cfg,k)&&typeof cfg[k]==='number'&&Number.isFinite(cfg[k]),'bad cfg '+k);
  }
  assert.ok(cfg.minHandCards>=1&&cfg.maxHandCards<=39&&cfg.nnWeight>=0&&cfg.maxDeltaClip>0&&cfg.blendV2FollowWeight>=0&&cfg.blendV2FollowWeight<=1&&cfg.outputUnitScale>0);
  for(const [name,max] of [['ai-flags',6144],['deep-prior-s129',8192]]){
    const b=fs.readFileSync(path.join(root,'app/games/huolong/ai',name+'.js')),src=b.toString();
    assert.ok(b.length<=max&&!b.includes(13),name+' size/LF '+b.length);
    assert.ok(!/Math\s*(?:\.\s*random|\[\s*['"]random['"]\s*\])/.test(src));
    const ast=espree.parse(src,{ecmaVersion:'latest',sourceType:'script'});
    (function visit(n,d){
      if(!n||typeof n!=='object')return;
      if(/^(Function|ArrowFunction)/.test(n.type||''))d++;
      if(!d&&n.type==='NewExpression')assert.ok(!/(?:Array|Buffer)$/.test(n.callee.name||''),'module scratch');
      for(const v of Object.values(n)){if(Array.isArray(v))v.forEach(x=>visit(x,d));else if(v&&typeof v==='object')visit(v,d);}
    })(ast,0);
    assert.ok(!ast.body.some(n=>n.type==='VariableDeclaration'&&n.kind!=='const'),'mutable module state');
  }
  const coreB=fs.readFileSync(path.join(__dirname,'ai-deep-prior-s129-core.test.js'));
  assert.ok(coreB.length<=12288&&!coreB.includes(13),'core size/LF');
  const selfB=fs.readFileSync(__filename);
  assert.ok(selfB.length<=8192&&!selfB.includes(13),'audit size/LF');
  for(const [name,hash] of [['card-utils.js','fa652a873df812494a1a0db957da317f959847558ba19a853afb711f5316e06e'],['nn-weights-v1.json','c6adbf1f441e48c10f3b6da1e9d35cb5dc11391b19c742920220c08b9df2272f'],['nn-weights-v2.json','37e3a0f1518282f098b005af614a859638280116ca949e1bd4cc739f5544eb92']])assert.strictEqual(sha(fs.readFileSync(path.join(root,'app/games/huolong/ai',name))),hash);
}
function run(test){
  let real;const getReal=()=>real||(real=realGames());
  test('prior-s129 Proxy lead+follow',()=>{const s=getReal();assert.strictEqual(s.cheat,0);assert.ok(s.leadNonzero>0&&s.followNonzero>0);console.log('    E2E '+JSON.stringify(s));});
  test('prior-s129 >=100 legal',()=>{assert.ok(getReal().decisions>=100);assert.strictEqual(getReal().illegal,0);});
  test('prior-s129 false=Stage130/129',baselineAudit);
  test('prior-s129 static purity',staticAudit);
  test('prior-s129 seed isolation',()=>{
    const {ALL_RESERVED_HOLDOUT_SEEDS:h}=require('../../tune-huolong-weights');
    assert.ok(h.length>=64);assert.strictEqual(new Set(h).size,h.length);
    const forbidden=new Set([...h,20261224,20261225,20280101,20280102,20280103,20280104,20270305,20270306,20270307,20270308]);
    for(const f of ['nn-weights-v1.json','nn-weights-v2.json','nn-deep-v1.meta.json','nn-leaf-v1.meta.json']){
      const d=JSON.parse(fs.readFileSync(path.join(root,'app/games/huolong/ai',f)));
      const m=d.meta||d;for(const x of [...(m.trainSeeds||[]),...(m.valSeeds||[])])forbidden.add(x);
    }
    const meta=JSON.parse(fs.readFileSync(path.join(root,'app/games/huolong/ai/nn-prior-s129.meta.json')));
    const seeds=[...meta.trainSeeds,...meta.valSeeds];
    assert.ok(seeds.length>0);assert.strictEqual(new Set(seeds).size,seeds.length);
    seeds.forEach(seed=>assert.ok(Number.isSafeInteger(seed)&&!forbidden.has(seed),'seed leak '+seed));
    assert.ok(getReal().changed>=1,'changed='+getReal().changed);
    console.log('    meta ok sealed='+h.length+' changed='+getReal().changed+'/'+getReal().decisions);
  });
}
module.exports={run};