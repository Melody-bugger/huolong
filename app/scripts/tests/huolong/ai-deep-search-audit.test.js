'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),Module=require('module'),espree=require('espree');
const sim=require('../../benchmark-sim'),engine=require('../../../games/huolong/ai/deep-search-engine'),rules=require('../../../games/huolong/rules'),flags=require('../../../games/huolong/ai/ai-flags');
const {getHintCards}=require('../../../games/huolong/bot');
const root=path.resolve(__dirname,'../../../..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function realGames(){
  const s={cheat:0,calls:0,leadHits:0,followHits:0,directHits:0,decisions:0,illegal:0,changed:0};
  const fail=()=>{s.cheat++;throw Error('CHEAT:hidden data');};
  const trap=new Proxy({},{get:fail,has:fail,ownKeys:fail,getOwnPropertyDescriptor:fail});
  const onFlags=sim.buildProductionEvalFlags({nnAdvisorV3:false,deepNnAdvisor:false,deepSearchEngine:true});
  const offFlags=sim.buildProductionEvalFlags({nnAdvisorV3:false,deepNnAdvisor:false,deepSearchEngine:false});
  const opts={isVip:true,algoVersion:'v5',worldCount:1,maxThinkMs:40};
  for(let pair=0;pair<15;pair++){
    const deal=sim.generateDuplexDeal(pair,20261224),state=sim.createDealState(deal);
    while(state.hands.top.length||state.off){
      const seat=(state.leaderIdx+state.off)%4,pos=sim.SEAT_TURN_ORDER[seat];
      const player={position:pos,seat,hand:state.hands[pos]};
      const gs=sim.buildAlignedDecisionGs(deal,state,pos,seat,onFlags);
      gs.aiFlags.deepSearchEngine=true;
      gs.hands=new Proxy({},{get:(_t,k)=>k===pos||k===String(seat)?player.hand:fail(),ownKeys:fail});
      gs.players=sim.SEAT_TURN_ORDER.map((p,i)=>({position:p,hand:i===seat?player.hand:trap}));
      if(seat!==0){gs.bottomCards=trap;gs.visibleBottomCards=trap;gs.bottom=trap;}
      const on=getHintCards(player,gs,opts);
      const off=getHintCards(player,gs,{...opts,maxThinkMs:8,aiFlags:offFlags});
      const ds=on.analysis&&on.analysis.deepSearch;
      if(ds){
        s.calls++;
        const cur=Array.isArray(gs.roundPlays)?gs.roundPlays:[];
        if(cur.length===0)s.leadHits++;else s.followHits++;
        if(ds.isEndgameDirect)s.directHits++;
      }
      assert.ok(!(off.analysis&&off.analysis.deepSearch),'deep-off invoked deep search');
      s.decisions++;
      if(!rules.validatePlay(player.hand,on.cardIds,gs).ok)s.illegal++;
      if(!sim.cardIdSetsEqual(on.cardIds,off.cardIds))s.changed++;
      sim.applyDuplexPlay(deal,state,seat,pos,sim.selectPlayedCards(player.hand,on));
    }
  }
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
  assert.strictEqual(flags.DEFAULT_AI_FLAGS.deepSearchEngine,true);
  assert.strictEqual(flags.ALL_OFF_AI_FLAGS.deepSearchEngine,false);
  assert.strictEqual(flags.resolveStage90Flags({},{deepSearchEngine:true}).deepSearchEngine,true);
  const file=path.join(root,'app/scripts/benchmark-sim.js'),m=new Module(file,module);
  m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));m.trace=[];
  const src=fs.readFileSync(file,'utf8').replace('getAutoBuryCards, getHintCards','getAutoBuryCards, getHintCards: baseGetHintCards');
  assert.ok(src.includes('getHintCards: baseGetHintCards'));
  m._compile(src+'\nfunction getHintCards(p,g,o){const r=baseGetHintCards(p,g,o);module.trace.push([p.seat,r.cardIds.slice().sort()]);return r;}',file);
  const iso=m.exports,clock=Date.now,df=iso.buildProductionEvalFlags();
  assert.strictEqual(df.nnAdvisor,true);assert.strictEqual(df.nnAdvisorV2,true);
  try{
    Date.now=()=>0;
    for(let pair=0;pair<2;pair++){
      m.trace=[];
      const nf=iso.buildProductionEvalFlags({nnAdvisor:true,nnAdvisorV2:true,nnAdvisorV3:false,deepNnAdvisor:false,deepSearchEngine:false});
      const r=iso.runDuplexPair(pair,iso.generateDuplexDeal(pair,20261224),{newAlgo:'v5',baseAlgo:'v4',newFlags:nf},{worldCount:1,maxThinkMs:8});
      assert.deepStrictEqual([r.pairDiff,r.legA.finalIdleScore,r.legB.finalIdleScore,m.trace.length,sha(JSON.stringify(m.trace))],expected[pair]);
    }
  }finally{Date.now=clock;}
}
function staticAudit(){
  const cfg=engine.DEEP_SEARCH_CONFIG;
  assert.ok(Object.isFrozen(cfg));
  const req=['minHandCards','maxScreenCands','stage1Worlds','stage1Tricks','earlyExitGapPts','eliteK','stage2Worlds','midTricks','endgameDirectCards','softBeliefStrength','stage2RolloutWeight','stage2MaxDeltaClip','stage2SoftBudgetMs','minStage2Worlds'];
  for(const k of req)assert.ok(Object.prototype.hasOwnProperty.call(cfg,k)&&typeof cfg[k]==='number'&&Number.isFinite(cfg[k]),'bad cfg '+k);
  assert.ok(cfg.minHandCards>=1&&cfg.minHandCards<=39&&cfg.maxScreenCands>=2&&cfg.stage1Worlds>=1&&cfg.stage2Worlds>=cfg.minStage2Worlds&&cfg.minStage2Worlds>=1);
  assert.ok(cfg.eliteK>=2&&cfg.eliteK<=cfg.maxScreenCands&&cfg.endgameDirectCards>=cfg.minHandCards&&cfg.endgameDirectCards<=39);
  assert.ok(cfg.softBeliefStrength>=0&&cfg.softBeliefStrength<=1&&cfg.stage2RolloutWeight>=0&&cfg.stage2MaxDeltaClip>0&&cfg.stage2SoftBudgetMs>=0&&cfg.earlyExitGapPts>=0);
  for(const [name,max] of [['ai-flags',6144],['soft-belief',8192],['deep-search-engine',16384]]){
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
  const coreB=fs.readFileSync(path.join(__dirname,'ai-deep-search-core.test.js'));
  assert.ok(coreB.length<=8192&&!coreB.includes(13),'core size/LF');
  const selfB=fs.readFileSync(__filename);
  assert.ok(selfB.length<=8192&&!selfB.includes(13),'audit size/LF');
  for(const [name,hash] of [['card-utils.js','fa652a873df812494a1a0db957da317f959847558ba19a853afb711f5316e06e'],['nn-weights-v1.json','c6adbf1f441e48c10f3b6da1e9d35cb5dc11391b19c742920220c08b9df2272f'],['nn-weights-v2.json','37e3a0f1518282f098b005af614a859638280116ca949e1bd4cc739f5544eb92'],['nn-weights-v3-lead.json','83338a6a467db4fe28ac33f22dbda115416e39875dccf5e51a59c1c85071ea87'],['nn-weights-v3-follow.json','541e923cc3692e86496f1913fc9fd1ccfa95ef111caf1ca875583f87e55370b1']]){
    assert.strictEqual(sha(fs.readFileSync(path.join(root,'app/games/huolong/ai',name))),hash);
  }
}
function run(test){
  let real;const getReal=()=>real||(real=realGames());
  test('deep-search audit CHEAT Proxy lead+follow+direct',()=>{
    const s=getReal();assert.strictEqual(s.cheat,0);
    assert.ok(s.leadHits>0,'lead '+s.leadHits);assert.ok(s.followHits>0,'follow '+s.followHits);assert.ok(s.directHits>0,'direct '+s.directHits);
    console.log('    E2E '+JSON.stringify(s));
  });
  test('deep-search audit >=100 authoritative legal real on decisions',()=>{assert.ok(getReal().decisions>=100);assert.strictEqual(getReal().illegal,0);});
  test('deep-search audit deepSearchEngine:false matches Stage125 NN_v2',baselineAudit);
  test('deep-search audit static purity/config/LF/bytes/old SHA',staticAudit);
  test('deep-search audit dev deals produce real play changes',()=>{
    const s=getReal();assert.ok(s.changed>=1,'changed='+s.changed);
    console.log('    changes='+s.changed+'/'+s.decisions);
  });
}
module.exports={run};