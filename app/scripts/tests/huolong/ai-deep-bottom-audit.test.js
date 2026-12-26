'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),Module=require('module'),espree=require('espree');
const sim=require('../../benchmark-sim'),master=require('../../../games/huolong/ai/deep-bottom-master'),rules=require('../../../games/huolong/rules'),flags=require('../../../games/huolong/ai/ai-flags');
const {getAutoBuryCards,getHintCards}=require('../../../games/huolong/bot');
const root=path.resolve(__dirname,'../../../..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function realGames(){
  const s={cheat:0,buryCalls:0,buryChanged:0,illegalBury:0,decisions:0,illegalPlay:0};
  const fail=()=>{s.cheat++;throw Error('CHEAT:hidden data');};
  const onFlags=sim.buildProductionEvalFlags({deepSearchEngine:true,deepBottomMaster:true});
  const offFlags=sim.buildProductionEvalFlags({deepSearchEngine:true,deepBottomMaster:false});
  const orig=master.chooseDeepBottom;
  master.chooseDeepBottom=function(...args){s.buryCalls++;return orig(...args);};
  try{
    for(let pair=0;pair<20;pair++){
      const deal=sim.generateDuplexDeal(pair,20261224),state=sim.createDealState(deal);
      const pool=deal.hands.top.concat(deal.bottomCards);
      const bGs=sim.buildAlignedDecisionGs(deal,state,'top',0,onFlags);
      bGs.hands=new Proxy({},{get:(_t,k)=>k==='top'||k==='0'?pool:fail(),ownKeys:fail});
      const onIds=getAutoBuryCards({position:'top',seat:0,hand:pool},bGs);
      const offIds=getAutoBuryCards({position:'top',seat:0,hand:pool},{...bGs,aiFlags:offFlags});
      const poolSet=new Set(pool.map(c=>c.id));
      if(onIds.length!==6||new Set(onIds).size!==6||!onIds.every(id=>poolSet.has(id)))s.illegalBury++;
      if(onIds.slice().sort().join(',')!==offIds.slice().sort().join(','))s.buryChanged++;
      const bSet=new Set(onIds);
      state.bottomCards=pool.filter(c=>bSet.has(c.id));
      state.hands.top=pool.filter(c=>!bSet.has(c.id));
      deal.hands.top=state.hands.top.slice();deal.bottomCards=state.bottomCards;
      if(pair===0){
        while(state.hands.top.length||state.off){
          const seat=(state.leaderIdx+state.off)%4,pos=sim.SEAT_TURN_ORDER[seat];
          const player={position:pos,seat,hand:state.hands[pos]};
          const gs=sim.buildAlignedDecisionGs(deal,state,pos,seat,onFlags);
          gs.hands=new Proxy({},{get:(_t,k)=>k===pos||k===String(seat)?player.hand:fail(),ownKeys:fail});
          const res=getHintCards(player,gs,{isVip:true,algoVersion:'v5',worldCount:1,maxThinkMs:40});
          s.decisions++;
          if(!rules.validatePlay(player.hand,res.cardIds,gs).ok)s.illegalPlay++;
          sim.applyDuplexPlay(deal,state,seat,pos,sim.selectPlayedCards(player.hand,res));
        }
      }
    }
  }finally{master.chooseDeepBottom=orig;}
  return s;
}
function baselineAudit(){
  assert.strictEqual(flags.ALL_OFF_AI_FLAGS.deepBottomMaster,false);
  assert.strictEqual(flags.resolveStage90Flags({},{deepBottomMaster:true}).deepBottomMaster,true);
  assert.strictEqual(flags.resolveStage90Flags({},{deepBottomMaster:false}).deepBottomMaster,false);
  const file=path.join(root,'app/scripts/benchmark-sim.js'),m=new Module(file,module);
  m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));m.trace=[];
  const src=fs.readFileSync(file,'utf8').replace('getAutoBuryCards, getHintCards','getAutoBuryCards: baseBury, getHintCards: baseHint');
  assert.ok(src.includes('getAutoBuryCards: baseBury'));
  m._compile(src+'\nfunction getAutoBuryCards(p,g){const r=baseBury(p,g);module.trace.push(["B",r.slice().sort()]);return r;}\nfunction getHintCards(p,g,o){const r=baseHint(p,g,o);module.trace.push([p.seat,r.cardIds.slice().sort()]);return r;}',file);
  const iso=m.exports,clock=Date.now;
  try{
    Date.now=()=>0;
    for(let pair=0;pair<2;pair++){
      const deal=iso.generateDuplexDeal(pair,20261224);
      m.trace=[];
      const a=iso.runDuplexPair(pair,deal,{newAlgo:'v5',baseAlgo:'v4',newFlags:iso.buildProductionEvalFlags({deepSearchEngine:true,deepBottomMaster:false})},{worldCount:1,maxThinkMs:40});
      const ha=sha(JSON.stringify(m.trace)),la=m.trace.length;
      m.trace=[];
      const b=iso.runDuplexPair(pair,deal,{newAlgo:'v5',baseAlgo:'v4',newFlags:iso.buildProductionEvalFlags({deepSearchEngine:true})},{worldCount:1,maxThinkMs:40});
      const hb=sha(JSON.stringify(m.trace)),lb=m.trace.length;
      assert.deepStrictEqual([a.pairDiff,a.legA.finalIdleScore,a.legB.finalIdleScore,la,ha],[b.pairDiff,b.legA.finalIdleScore,b.legB.finalIdleScore,lb,hb]);
    }
  }finally{Date.now=clock;}
}
function staticAudit(){
  assert.strictEqual(typeof flags.DEFAULT_AI_FLAGS.deepBottomMaster,'boolean');
  const cfg=master.DEEP_BOTTOM_CONFIG;
  assert.ok(Object.isFrozen(cfg));
  for(const k of ['maxCandidates','stage1Worlds','eliteK','stage2Worlds','earlyExitGapPts','minGainOverBaselinePts','bottomCaptureRiskWeight','softBudgetMs','minStage2Worlds']){
    assert.ok(Object.prototype.hasOwnProperty.call(cfg,k)&&typeof cfg[k]==='number'&&Number.isFinite(cfg[k]),'bad cfg '+k);
  }
  assert.ok(cfg.maxCandidates>=4&&cfg.stage1Worlds>=1&&cfg.eliteK>=2&&cfg.stage2Worlds>=cfg.minStage2Worlds&&cfg.minStage2Worlds>=1);
  assert.ok(cfg.earlyExitGapPts>=0&&cfg.minGainOverBaselinePts>=0&&cfg.bottomCaptureRiskWeight>=0&&cfg.softBudgetMs>=0);
  for(const [name,max] of [['ai-flags',6144],['deep-bottom-master',16384]]){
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
  const coreB=fs.readFileSync(path.join(__dirname,'ai-deep-bottom-core.test.js'));
  assert.ok(coreB.length<=12288&&!coreB.includes(13),'core size/LF');
  const selfB=fs.readFileSync(__filename);
  assert.ok(selfB.length<=8192&&!selfB.includes(13),'audit size/LF');
  for(const [name,hash] of [['card-utils.js','fa652a873df812494a1a0db957da317f959847558ba19a853afb711f5316e06e'],['nn-weights-v1.json','c6adbf1f441e48c10f3b6da1e9d35cb5dc11391b19c742920220c08b9df2272f'],['nn-weights-v2.json','37e3a0f1518282f098b005af614a859638280116ca949e1bd4cc739f5544eb92'],['nn-weights-v3-lead.json','83338a6a467db4fe28ac33f22dbda115416e39875dccf5e51a59c1c85071ea87'],['nn-weights-v3-follow.json','541e923cc3692e86496f1913fc9fd1ccfa95ef111caf1ca875583f87e55370b1']]){
    assert.strictEqual(sha(fs.readFileSync(path.join(root,'app/games/huolong/ai',name))),hash);
  }
}
function run(test){
  let real;const getReal=()=>real||(real=realGames());
  test('deep-bottom audit CHEAT Proxy zero hits',()=>{
    const s=getReal();assert.strictEqual(s.cheat,0);assert.strictEqual(s.buryCalls,20);
    console.log('    E2E '+JSON.stringify(s));
  });
  test('deep-bottom audit 20 deals legal bury & plays',()=>{const s=getReal();assert.strictEqual(s.illegalBury,0);assert.strictEqual(s.illegalPlay,0);assert.ok(s.decisions>=100);});
  test('deep-bottom audit false matches Stage127/126',baselineAudit);
  test('deep-bottom audit static purity/config/LF/SHA',staticAudit);
  test('deep-bottom audit dev 20 deals change bury',()=>{
    const s=getReal();assert.ok(s.buryChanged>=1,'buryChanged='+s.buryChanged);
    console.log('    buryChanged='+s.buryChanged+'/20');
  });
}
module.exports={run};