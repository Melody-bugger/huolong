'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),Module=require('module'),espree=require('espree');
const sim=require('../../benchmark-sim'),sv3=require('../../../games/huolong/ai/smart-sim-v3'),rules=require('../../../games/huolong/rules'),flags=require('../../../games/huolong/ai/ai-flags');
const {getHintCards}=require('../../../games/huolong/bot');
const root=path.resolve(__dirname,'../../../..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function realGames(){
  const s={cheat:0,v3Calls:0,decHits:0,defHits:0,decisions:0,illegal:0,changed:0};
  const fail=()=>{s.cheat++;throw Error('CHEAT:hidden data');};
  const trap=new Proxy({},{get:fail,has:fail,ownKeys:fail,getOwnPropertyDescriptor:fail});
  const onFlags=sim.buildProductionEvalFlags({deepSearchEngine:true,deepSearchV2:true,smartSimV3:true});
  const offFlags=sim.buildProductionEvalFlags({deepSearchEngine:true,deepSearchV2:true,smartSimV3:false});
  const opts={isVip:true,algoVersion:'v5',worldCount:1,maxThinkMs:80};
  for(let pair=0;pair<15;pair++){
    const deal=sim.generateDuplexDeal(pair,20261224),state=sim.createDealState(deal);
    while(state.hands.top.length||state.off){
      const seat=(state.leaderIdx+state.off)%4,pos=sim.SEAT_TURN_ORDER[seat];
      const player={position:pos,seat,hand:state.hands[pos]};
      const gs=sim.buildAlignedDecisionGs(deal,state,pos,seat,onFlags);
      gs.hands=new Proxy({},{get:(_t,k)=>k===pos||k===String(seat)?player.hand:fail(),ownKeys:fail});
      gs.players=sim.SEAT_TURN_ORDER.map((p,i)=>({position:p,hand:i===seat?player.hand:trap}));
      if(seat!==0){gs.bottomCards=trap;gs.visibleBottomCards=trap;gs.bottom=trap;}
      const on=getHintCards(player,gs,opts);
      const off=getHintCards(player,gs,{...opts,aiFlags:offFlags});
      const st=on.analysis&&on.analysis.smartSimV3;
      if(st){
        s.v3Calls++;
        if((seat&1)===0)s.decHits++;else s.defHits++;
      }
      assert.ok(!(off.analysis&&off.analysis.smartSimV3),'v3-off invoked smartSimV3');
      s.decisions++;
      if(!rules.validatePlay(player.hand,on.cardIds,gs).ok)s.illegal++;
      if(!sim.cardIdSetsEqual(on.cardIds,off.cardIds))s.changed++;
      sim.applyDuplexPlay(deal,state,seat,pos,sim.selectPlayedCards(player.hand,on));
    }
  }
  return s;
}
function baselineAudit(){
  assert.strictEqual(flags.ALL_OFF_AI_FLAGS.smartSimV3,false);
  assert.strictEqual(flags.resolveStage90Flags({},{smartSimV3:true}).smartSimV3,true);
  assert.strictEqual(flags.resolveStage90Flags({},{smartSimV3:false}).smartSimV3,false);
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
      const a=iso.runDuplexPair(pair,deal,{newAlgo:'v5',baseAlgo:'v4',newFlags:iso.buildProductionEvalFlags({deepSearchEngine:true,deepSearchV2:true,smartSimV3:false})},{worldCount:1,maxThinkMs:80});
      const ha=sha(JSON.stringify(m.trace)),la=m.trace.length;
      m.trace=[];
      const b=iso.runDuplexPair(pair,deal,{newAlgo:'v5',baseAlgo:'v4',newFlags:iso.buildProductionEvalFlags({deepSearchEngine:true,deepSearchV2:true})},{worldCount:1,maxThinkMs:80});
      const hb=sha(JSON.stringify(m.trace)),lb=m.trace.length;
      assert.deepStrictEqual([a.pairDiff,a.legA.finalIdleScore,a.legB.finalIdleScore,la,ha],[b.pairDiff,b.legA.finalIdleScore,b.legB.finalIdleScore,lb,hb]);
    }
  }finally{Date.now=clock;}
}
function staticAudit(){
  assert.strictEqual(typeof flags.DEFAULT_AI_FLAGS.smartSimV3,'boolean');
  const cfg=sv3.SMART_SIM_V3_CONFIG;
  assert.ok(Object.isFrozen(cfg));
  for(const k of ['minHandCards','maxScreenCands','stage1Worlds','stage1Tricks','earlyExitGapPts','eliteK','stage2Worlds','endgameDirectCards','overtimeGapPts','overtimeExtraWorlds','softBeliefStrength','bottomPriorStrength','bidTrumpBoost','endgameBottomTricks','partnerFeedBonus','oppDenyPenalty','preservePairPenalty','stage2RolloutWeight','stage2MaxDeltaClip','earlyBaseWeight','midBaseWeight','lateBaseWeight','stage2SoftBudgetMs','overtimeSoftBudgetMs','minStage2Worlds']){
    assert.ok(Object.prototype.hasOwnProperty.call(cfg,k)&&typeof cfg[k]==='number'&&Number.isFinite(cfg[k]),'bad cfg '+k);
  }
  assert.strictEqual(typeof cfg.smartPlayoutEnabled,'boolean');
  assert.ok(cfg.minHandCards>=1&&cfg.stage1Worlds>=1&&cfg.eliteK>=2&&cfg.stage2Worlds>=cfg.minStage2Worlds);
  assert.ok(cfg.softBeliefStrength>=0&&cfg.softBeliefStrength<=1&&cfg.bottomPriorStrength>=0&&cfg.bottomPriorStrength<=1);
  for(const [name,max] of [['ai-flags',6144],['smart-world-belief',10240],['smart-sim-v3',16384]]){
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
  const coreB=fs.readFileSync(path.join(__dirname,'ai-smart-sim-v3-core.test.js'));
  assert.ok(coreB.length<=12288&&!coreB.includes(13),'core size/LF');
  const selfB=fs.readFileSync(__filename);
  assert.ok(selfB.length<=8192&&!selfB.includes(13),'audit size/LF');
  for(const [name,hash] of [['card-utils.js','fa652a873df812494a1a0db957da317f959847558ba19a853afb711f5316e06e'],['nn-weights-v1.json','c6adbf1f441e48c10f3b6da1e9d35cb5dc11391b19c742920220c08b9df2272f'],['nn-weights-v2.json','37e3a0f1518282f098b005af614a859638280116ca949e1bd4cc739f5544eb92'],['nn-weights-v3-lead.json','83338a6a467db4fe28ac33f22dbda115416e39875dccf5e51a59c1c85071ea87'],['nn-weights-v3-follow.json','541e923cc3692e86496f1913fc9fd1ccfa95ef111caf1ca875583f87e55370b1']]){
    assert.strictEqual(sha(fs.readFileSync(path.join(root,'app/games/huolong/ai',name))),hash);
  }
  assert.ok(fs.readFileSync(path.join(root,'AGENTS.md'),'utf8').includes('全员满血出牌铁律'));
  assert.ok(fs.readFileSync(path.join(root,'app/games/huolong/bot.js'),'utf8').includes('sv3Flag || dsV2Flag'));
}
function run(test){
  let real;const getReal=()=>real||(real=realGames());
  test('smart-sim-v3 audit CHEAT Proxy dec+def',()=>{
    const s=getReal();assert.strictEqual(s.cheat,0);assert.ok(s.decHits>0&&s.defHits>0,JSON.stringify(s));
    console.log('    E2E '+JSON.stringify(s));
  });
  test('smart-sim-v3 audit >=100 legal decisions',()=>{assert.ok(getReal().decisions>=100);assert.strictEqual(getReal().illegal,0);});
  test('smart-sim-v3 audit false matches Stage129',baselineAudit);
  test('smart-sim-v3 audit static purity/config/full-power',staticAudit);
  test('smart-sim-v3 audit dev 15 deals change plays',()=>{
    const s=getReal();assert.ok(s.changed>=1,'changed='+s.changed);
    console.log('    changed='+s.changed+'/'+s.decisions);
  });
}
module.exports={run};