'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),Module=require('module'),espree=require('espree');
const sim=require('../../benchmark-sim'),advisor=require('../../../games/huolong/ai/nn-advisor'),rules=require('../../../games/huolong/rules'),flags=require('../../../games/huolong/ai/ai-flags');
const {getHintCards}=require('../../../games/huolong/bot');
const root=path.resolve(__dirname,'../../../..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function realGames(){
  const s={cheat:0,calls:0,leadNonzero:0,followNonzero:0,nonzero:0,decisions:0,illegal:0,changed:0};
  const fail=()=>{s.cheat++;throw Error('CHEAT:hidden data');};
  const trap=new Proxy({},{get:fail,has:fail,ownKeys:fail,getOwnPropertyDescriptor:fail});
  const orig=advisor.computeNnAdvisorDeltas;
  advisor.computeNnAdvisorDeltas=function(...args){
    if(!args[6].deepNnAdvisor)return orig(...args);
    s.calls++;
    const d=orig(...args);
    if(d&&d.some(x=>x!==0)){
      s.nonzero++;
      const gs=args[0],cur=Array.isArray(gs.currentTrick)?gs.currentTrick:(Array.isArray(gs.roundPlays)?gs.roundPlays:[]);
      if(cur.length===0)s.leadNonzero++;else s.followNonzero++;
    }
    return d;
  };
  const onFlags=sim.buildProductionEvalFlags({nnAdvisorV3:false,deepNnAdvisor:true});
  const opts={isVip:true,algoVersion:'v5',worldCount:1,maxThinkMs:8};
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
        const off=getHintCards(player,gs,{...opts,aiFlags:{...gs.aiFlags,nnAdvisor:true,nnAdvisorV2:true,nnAdvisorV3:false,deepNnAdvisor:false}});
        assert.strictEqual(s.calls,after,'deep-off invoked deep advisor');
        s.decisions++;
        if(!rules.validatePlay(player.hand,on.cardIds,gs).ok)s.illegal++;
        if(!sim.cardIdSetsEqual(on.cardIds,off.cardIds))s.changed++;
        sim.applyDuplexPlay(deal,state,seat,pos,sim.selectPlayedCards(player.hand,on));
      }
    }
  }finally{advisor.computeNnAdvisorDeltas=orig;}
  return s;
}
function baselineAudit(){
  const expected=[
    [0,135,185,256,'51425d6ace58b94c5bc21bd18c4e19b924e99e7f631ae94d3e0a2102e9a1f060'],
    [10,150,155,244,'2e0f07499b7774bc2bc14b75b01219091e476fd5eb3129d74a7e8562cb5d703a']
  ];
  assert.strictEqual(flags.DEFAULT_AI_FLAGS.nnAdvisor,true);
  assert.strictEqual(flags.DEFAULT_AI_FLAGS.nnAdvisorV2,true);
  assert.strictEqual(flags.DEFAULT_AI_FLAGS.nnAdvisorV3,false);
  assert.strictEqual(flags.DEFAULT_AI_FLAGS.deepNnAdvisor,false);
  assert.strictEqual(flags.ALL_OFF_AI_FLAGS.deepNnAdvisor,false);
  assert.strictEqual(flags.resolveStage90Flags({},{deepNnAdvisor:true}).deepNnAdvisor,true);
  const file=path.join(root,'app/scripts/benchmark-sim.js'),m=new Module(file,module);
  m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));m.trace=[];
  const src=fs.readFileSync(file,'utf8').replace('getAutoBuryCards, getHintCards','getAutoBuryCards, getHintCards: baseGetHintCards');
  assert.ok(src.includes('getHintCards: baseGetHintCards'));
  m._compile(src+'\nfunction getHintCards(p,g,o){const r=baseGetHintCards(p,g,o);module.trace.push([p.seat,r.cardIds.slice().sort()]);return r;}',file);
  const iso=m.exports,clock=Date.now,df=iso.buildProductionEvalFlags();
  assert.strictEqual(df.nnAdvisor,true);assert.strictEqual(df.nnAdvisorV2,true);assert.strictEqual(df.deepNnAdvisor,false);
  try{
    Date.now=()=>0;
    for(let pair=0;pair<2;pair++){
      m.trace=[];
      const r=iso.runDuplexPair(pair,iso.generateDuplexDeal(pair,20261224),{newAlgo:'v5',baseAlgo:'v4',newFlags:iso.buildProductionEvalFlags({nnAdvisor:true,nnAdvisorV2:true,nnAdvisorV3:false,deepNnAdvisor:false})},{worldCount:1,maxThinkMs:8});
      assert.deepStrictEqual([r.pairDiff,r.legA.finalIdleScore,r.legB.finalIdleScore,m.trace.length,sha(JSON.stringify(m.trace))],expected[pair]);
    }
  }finally{Date.now=clock;}
}
function staticAudit(){
  assert.ok(Object.isFrozen(advisor.DEEP_NN_ADVISOR_CONFIG));
  assert.deepStrictEqual(advisor.DEEP_NN_ADVISOR_CONFIG,{minHandCards:4,maxHandCards:39,nnWeight:0.5,maxDeltaClip:12,minSpreadThreshold:0.05,leadScale:0.75,followScale:1,outputUnitScale:100});
  for(const [name,max] of [['ai-flags',6144],['nn-advisor',8192],['nn-deep-features',10240],['nn-deep-net',8192]]){
    const b=fs.readFileSync(path.join(root,'app/games/huolong/ai',name+'.js')),src=b.toString();
    assert.ok(b.length<=max&&!b.includes(13),name+' size/LF');
    assert.ok(!/Math\s*(?:\.\s*random|\[\s*['"]random['"]\s*\])/.test(src));
    assert.ok(!/gs\s*\.\s*(?:hands|players)\b/.test(src),'hidden state read');
    const ast=espree.parse(src,{ecmaVersion:'latest',sourceType:'script'});
    (function visit(n,d){
      if(!n||typeof n!=='object')return;
      if(/^(Function|ArrowFunction)/.test(n.type||''))d++;
      if(!d&&n.type==='NewExpression')assert.ok(!/(?:Array|Buffer)$/.test(n.callee.name||''),'module scratch');
      for(const v of Object.values(n)){if(Array.isArray(v))v.forEach(x=>visit(x,d));else if(v&&typeof v==='object')visit(v,d);}
    })(ast,0);
    assert.ok(!ast.body.some(n=>n.type==='VariableDeclaration'&&n.kind!=='const'),'mutable module state');
  }
  for(const [name,hash] of [["card-utils.js","fa652a873df812494a1a0db957da317f959847558ba19a853afb711f5316e06e"],["nn-weights-v1.json","c6adbf1f441e48c10f3b6da1e9d35cb5dc11391b19c742920220c08b9df2272f"],["nn-weights-v2.json","37e3a0f1518282f098b005af614a859638280116ca949e1bd4cc739f5544eb92"],["nn-weights-v3-lead.json","83338a6a467db4fe28ac33f22dbda115416e39875dccf5e51a59c1c85071ea87"],["nn-weights-v3-follow.json","541e923cc3692e86496f1913fc9fd1ccfa95ef111caf1ca875583f87e55370b1"]]){
    assert.strictEqual(sha(fs.readFileSync(path.join(root,'app/games/huolong/ai',name))),hash);
  }
  const b=fs.readFileSync(__filename);assert.ok(b.length<=8192&&!b.includes(13));
}
function run(test){
  let real;const getReal=()=>real||(real=realGames());
  test('nn-deep audit CHEAT Proxy lead+follow nonzero',()=>{
    const s=getReal();assert.strictEqual(s.cheat,0);assert.ok(s.leadNonzero>0,'lead nonzero '+s.leadNonzero);assert.ok(s.followNonzero>0,'follow nonzero '+s.followNonzero);
    console.log('    E2E '+JSON.stringify(s));
  });
  test('nn-deep audit >=100 authoritative legal real on decisions',()=>{assert.ok(getReal().decisions>=100);assert.strictEqual(getReal().illegal,0);});
  test('nn-deep audit deep:false matches Stage124 NN_v2 duplex traces',baselineAudit);
  test('nn-deep audit static scratch/random/LF/bytes/old SHA',staticAudit);
  test('nn-deep audit metadata isolation and dev deals change plays',()=>{
    const {ALL_RESERVED_HOLDOUT_SEEDS:h}=require('../../tune-huolong-weights');
    assert.ok(h.length>=40);assert.strictEqual(new Set(h).size,h.length);
    const forbidden=new Set([...h,20261224,20261225,20280101,20280102,20280103,20280104,20270206,20270207,20270208,20270209]);
    const meta=JSON.parse(fs.readFileSync(path.join(root,'app/games/huolong/ai/nn-deep-v1.meta.json')));
    assert.deepStrictEqual(meta.trainSeeds,[...Array(14)].flatMap((_,i)=>[20260501+i]).concat([...Array(14)].map((_,i)=>20260601+i)));
    assert.deepStrictEqual(meta.valSeeds,[20260399]);
    const seeds=[...meta.trainSeeds,...meta.valSeeds];assert.strictEqual(new Set(seeds).size,seeds.length);
    seeds.forEach(seed=>assert.ok(Number.isSafeInteger(seed)&&!forbidden.has(seed)));
    assert.ok(getReal().changed>0);
    console.log('    meta ok sealed='+h.length+' changes='+getReal().changed);
  });
}
module.exports={run};
