'use strict';
const fs=require('fs'),path=require('path');
const {Worker,isMainThread,parentPort,workerData}=require('worker_threads');
const R1=Object.freeze(Array.from({length:14},(_,i)=>20260501+i)),R2=Object.freeze(Array.from({length:14},(_,i)=>20260601+i));
const EXTRA=Object.freeze([20261224,20261225,20280101,20280102,20280103,20280104,20270206,20270207,20270208,20270209]);
function guard(seeds,reserved,mode){
if(!Array.isArray(reserved)||new Set(reserved).size<40)throw Error('Incomplete reserved registry');
const blocked=new Set([...reserved,...EXTRA]);
for(const s of [...R1,...R2,20260399])if(blocked.has(s))throw Error('Configured seed leak');
const allowed=mode==='hybrid'?R2:[...R1,20260399];
if(!seeds.length||new Set(seeds).size!==seeds.length||seeds.some(s=>!Number.isInteger(s)||blocked.has(s)||!allowed.includes(s)))throw Error('Forbidden seeds');
}
function args(argv){
const a={};for(let i=0;i<argv.length;i+=2){if(!argv[i].startsWith('--')||argv[i+1]==null)throw Error('CLI key/value');a[argv[i].slice(2)]=argv[i+1];}
const c={mode:a.mode||'v2',model:a.model?path.resolve(a.model):null,seeds:(a.seeds||'').split(',').filter(Boolean).map(Number),pairs:+a.pairs,epsilon:+a.epsilon,worlds:+(a.worlds||32),tricks:+(a.tricks||14),workers:+(a.workers||14),out:path.resolve(a['out-dir']||'.')};
if(!['v2','hybrid'].includes(c.mode)||!Number.isInteger(c.pairs)||c.pairs<1||!(c.epsilon>=0&&c.epsilon<=1)||c.worlds!==32||c.tricks!==14||!Number.isInteger(c.workers)||c.workers<1||c.workers>14)throw Error('Invalid options');
if(!c.out.toLowerCase().startsWith(path.resolve('E:/huolong-ml-data/stage125').toLowerCase()+path.sep))throw Error('External output required');
if(c.mode==='hybrid'&&!c.model)throw Error('Hybrid model required');
if(c.seeds.includes(20260399)&&(c.seeds.length!==1||c.epsilon!==0||c.mode!=='v2'))throw Error('Validation isolation');return c;
}
if(!isMainThread)guard(workerData.c.seeds,workerData.reserved,workerData.c.mode);
const fk=require('../games/huolong/ai/fast-kernel'),feat=require('../games/huolong/ai/nn-deep-features');
function rng(seed){let x=seed>>>0;return()=>{x=(x+0x6D2B79F5)>>>0;let t=Math.imul(x^(x>>>15),1|x);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};}
// Only legal move sampling: no utility, old advisor score, residual value, or rollout leaf.
function randomMove(h,lead,m,r,buf,ids){
if(!lead){const n=fk.generateLegalLeadMoves(h,m,buf);return buf[Math.floor(r()*n)];}
const n=fk.moveLen(lead),s=m.effSuit[lead&63];let match=0;
for(let i=0;i<54;i++)if(m.effSuit[i]===s)match+=h[i];
const required=Math.min(n,match);
for(let k=0;k<n;k++){
const want=k<required;let total=0;
for(let i=0;i<54;i++)if((m.effSuit[i]===s)===want)total+=h[i];
let p=Math.floor(r()*total),id=-1;
for(let i=0;i<54;i++)if((m.effSuit[i]===s)===want){p-=h[i];if(p<0){id=i;break;}}
if(id<0)throw Error('No legal follow');ids[k]=id;h[id]--;
}
for(let k=0;k<n;k++)h[ids[k]]++;
return n===1?fk.encodeMove1(ids[0]):n===2?fk.encodeMove2(ids[0],ids[1]):fk.encodeMove3(ids[0],ids[1],ids[2]);
}
function teacher(c,gs,ctx,m,codes,seed){
const K=codes.length,unseen=new Int16Array(54),pool=new Uint8Array(162),need=new Int16Array(5),remain=new Int16Array(5),bottom=new Uint8Array(54);
let total=0;for(let id=0;id<54;id++){unseen[id]=3-ctx.myCounts[id]-ctx.playedCounts[id]-ctx.bottomCounts[id];if(unseen[id]<0)throw Error('Public card accounting');for(let j=0;j<unseen[id];j++)pool[total++]=id;bottom[id]=ctx.bottomCounts[id];}
for(let s=0;s<4;s++)need[s]=s===ctx.mySeat?0:gs.seatHandCounts[['top','left','bottom','right'][s]];
need[4]=ctx.mySeat===ctx.dealerSeat?0:6;
if(need.reduce((a,b)=>a+b,0)!==total)throw Error('Public counts mismatch');
const wh=Array.from({length:4},()=>new Uint8Array(54)),sh=wh.map(()=>new Uint8Array(54)),wb=new Uint8Array(54),lens=new Int16Array(4),tm=new Int32Array(4),buf=new Int32Array(162),ids=new Int16Array(3),sums=new Float64Array(K);
const prior=gs.roundPlays.map(p=>fk.cardsToMoveCode(p.cards)),leader=prior.length?gs.roundPlays[0].seat:ctx.mySeat;
const random=rng(seed),allowed=(s,id)=>s===4||!ctx.voids[s*5+m.effSuit[id]];
const cap=new Int16Array(144),parent=new Int16Array(12),queue=new Int8Array(12),order=Int8Array.from({length:12},(_,i)=>i),suitTotals=new Int16Array(5);
for(let id=0;id<54;id++)suitTotals[m.effSuit[id]]+=unseen[id];
for(let w=0;w<c.worlds;){
for(let i=total-1;i>0;i--){const j=Math.floor(random()*(i+1)),v=pool[i];pool[i]=pool[j];pool[j]=v;}
// Randomized integral max-flow: suit supplies -> allowed seat/bottom capacities.
cap.fill(0);for(let su=0;su<5;su++){cap[su+1]=suitTotals[su];for(let s=0;s<5;s++)if(s===4||!ctx.voids[s*5+su])cap[(su+1)*12+6+s]=total;}
for(let s=0;s<5;s++)cap[(6+s)*12+11]=need[s];
for(let i=11;i>0;i--){const j=Math.floor(random()*(i+1)),v=order[i];order[i]=order[j];order[j]=v;}
let flow=0;
while(flow<total){parent.fill(-1);parent[0]=0;queue[0]=0;let head=0,tail=1;
while(head<tail&&parent[11]<0){const u=queue[head++];for(let j=0;j<12;j++){const v=order[j];if(parent[v]<0&&cap[u*12+v]>0){parent[v]=u;queue[tail++]=v;}}}
if(parent[11]<0)throw Error('Public void/capacity constraints infeasible');
let add=total-flow;for(let v=11;v;v=parent[v])add=Math.min(add,cap[parent[v]*12+v]);
for(let v=11;v;v=parent[v]){cap[parent[v]*12+v]-=add;cap[v*12+parent[v]]+=add;}flow+=add;
}
for(let s=0;s<4;s++)wh[s].fill(0);wh[ctx.mySeat].set(ctx.myCounts);wb.set(bottom);remain.set(need);
for(let i=0;i<total;i++){
const id=pool[i],su=1+m.effSuit[id];let slots=0;for(let s=0;s<5;s++)slots+=cap[(6+s)*12+su];
let p=Math.floor(random()*slots);
for(let s=0;s<5;s++){p-=cap[(6+s)*12+su];if(p<0){if(!allowed(s,id))throw Error('Void violation');if(s===4)wb[id]++;else wh[s][id]++;cap[(6+s)*12+su]--;remain[s]--;break;}}
}
if(remain.some(n=>n!==0))throw Error('World size mismatch');
const rolloutSeed=Math.floor(random()*4294967296);
for(let k=0;k<K;k++){
const rr=rng(rolloutSeed);for(let s=0;s<4;s++){sh[s].set(wh[s]);lens[s]=s===ctx.mySeat?ctx.handLen:need[s];}
for(let i=0;i<prior.length;i++)tm[i]=prior[i];tm[prior.length]=codes[k];fk.applyMoveInPlace(sh[ctx.mySeat],codes[k]);lens[ctx.mySeat]-=fk.moveLen(codes[k]);
for(let off=prior.length+1;off<4;off++){const s=(leader+off)&3,code=randomMove(sh[s],tm[0],m,rr,buf,ids);tm[off]=code;fk.applyMoveInPlace(sh[s],code);lens[s]-=fk.moveLen(code);}
let res=fk.resolveTrickWinner(tm[0],tm[1],tm[2],tm[3],leader,m),win=res&3,dp=(win&1)!==(ctx.dealerSeat&1)?res>>>2:0,tc=1;
const horizon=ctx.handLen<=14?39:c.tricks;
while(lens[win]>0&&tc<horizon){const ld=win;
for(let off=0;off<4;off++){const s=(ld+off)&3,code=randomMove(sh[s],off?tm[0]:0,m,rr,buf,ids);tm[off]=code;fk.applyMoveInPlace(sh[s],code);lens[s]-=fk.moveLen(code);}
res=fk.resolveTrickWinner(tm[0],tm[1],tm[2],tm[3],ld,m);win=res&3;if((win&1)!==(ctx.dealerSeat&1))dp+=res>>>2;tc++;
}
if(!lens[win])dp+=fk.computeBottomBonus(tm[0],wb,(win&1)!==(ctx.dealerSeat&1),m);
sums[k]+=((ctx.mySeat&1)!==(ctx.dealerSeat&1)?1:-1)*dp;
}w++;
}
let mean=0;for(let k=0;k<K;k++){sums[k]/=c.worlds;mean+=sums[k]/K;}
let am=0;for(let k=0;k<K;k++){sums[k]=Math.max(-2.5,Math.min(2.5,(sums[k]-mean)/20));am+=sums[k]/K;}
for(let k=0;k<K;k++)sums[k]-=am;return sums;
}
function terminal(deal,st,sim){
const {createSettlementHandlers}=require('../games/huolong/settlement');let event;
const room={players:sim.SEAT_TURN_ORDER.map((position,i)=>({position,name:'P'+i,isBot:true,hand:[]})),persistent:{scores:[0,0],teamLevels:['3','3']},
gameState:{trumpSuit:deal.trumpSuit,currentLevel:deal.currentLevel,bottomCards:deal.bottomCards,bankerIndex:0,idleScore:st.idleScore,currentTurn:sim.SEAT_TURN_ORDER.indexOf(st.lastWinnerPos)}};
const handlers=createSettlementHandlers({GAME:'huolong',userStore:{},broadcastToRoom:(_id,msg)=>{event=msg;},broadcastRoomList(){},mapPlayersForClient:()=>[],clearPlayTurnTimer(){},schedulePlayTurnTimer(){},executeAutoPlay(){}});
handlers.endGame(room,'deep-training');
if(!event||event.type!=='gameEnd'||event.idleScore!==sim.finalizeDeal(deal,st).finalIdleScore)throw Error('Authoritative settlement mismatch');
return event.idleScore;
}
function collect(c,jobs,id){
const sim=require('./benchmark-sim'),bot=require('../games/huolong/bot'),rules=require('../games/huolong/rules');
const {buildPublicMemory}=require('../games/huolong/ai/follow-strategy'),{generateCandidates}=require('../games/huolong/ai/lead-strategy');
if(c.mode==='hybrid'){
const net=require('../games/huolong/ai/nn-deep-net'),model=net.loadDeepModel(c.model);if(!model)throw Error('Hybrid model missing');
const load=net.loadDeepModel;net.loadDeepModel=p=>p?load(p):model;
}
const flags=sim.buildProductionEvalFlags({nnAdvisor:true,nnAdvisorV2:true,nnAdvisorV3:false,deepNnAdvisor:c.mode==='hybrid'});
const fd=fs.openSync(path.join(c.out,'shard_'+id+'.f32'),'wx'),moves=new Int32Array(12000),row=new Float32Array(1403),state=new Float32Array(224),action=new Float32Array(96);
const start=Date.now();let samples=0,games=0,leadRows=0,followRows=0;
try{for(const {seed,pair}of jobs){const original=sim.generateDuplexDeal(pair,seed);
for(let leg=0;leg<2;leg++){
const deal={...original,hands:Object.fromEntries(sim.SEAT_TURN_ORDER.map((p,s)=>[p,original.hands[sim.SEAT_TURN_ORDER[(s+leg)&3]]]))},st=sim.createDealState(deal),m=fk.createKernelMeta(deal.trumpSuit,deal.currentLevel),random=rng(sim.derivePairSeed(seed,pair)^Math.imul(leg+1,0x51ed270b));
const rows=[],base=[],sign=[];let followStep=0;
while(st.hands.top.length){
const seat=(st.leaderIdx+st.off)&3,pos=sim.SEAT_TURN_ORDER[seat],hand=st.hands[pos],gs=sim.buildAlignedDecisionGs(deal,st,pos,seat,flags);
gs.currentLevel=deal.currentLevel;gs.roundPlays=st.roundPlays;gs.visibleBottomCards=seat===0?deal.bottomCards:null;
Object.defineProperty(gs,'hands',{get(){throw Error('Hidden hand read');}});Object.defineProperty(gs,'bottom',{get(){if(seat!==0)throw Error('Hidden bottom read');return deal.bottomCards;}});
const player={position:pos,seat,hand},memory=buildPublicMemory(player,gs),ctx=feat.encodeDeepState(gs,seat,hand,memory,m,state);
const counts=fk.cardsToCounts(hand),n=st.off?fk.generateLegalFollowMoves(counts,fk.cardsToMoveCode(st.roundPlays[0].cards),m,moves):fk.generateLegalLeadMoves(counts,m,moves);
let hint;const clock=Date.now;try{Date.now=()=>0;hint=bot.getHintCards(player,gs,{isVip:true,algoVersion:'v5',aiFlags:flags,worldCount:8,maxThinkMs:99999});}finally{Date.now=clock;}
const selectedIds=new Set(hint.cardIds);let cards=hand.filter(x=>selectedIds.has(x.id));
if(random()<c.epsilon)cards=fk.moveCodeToCards(moves[Math.floor(random()*n)],hand);
const valid=rules.validatePlay(hand,cards.map(x=>x.id),gs);if(!valid.ok)throw Error(valid.error);
const played=fk.cardsToMoveCode(cards),isLead=st.off===0,take=isLead||((followStep++&1)===0);
if(hand.length>=4&&n>=2&&take){
const candidates=[played],seen=new Set(candidates),ranked=generateCandidates(player,gs,memory,'v5')||[];
const add=code=>{if(code&&!seen.has(code)&&candidates.length<12&&(!st.off||fk.isLegalFollowMove(counts,fk.cardsToMoveCode(st.roundPlays[0].cards),code,m))){seen.add(code);candidates.push(code);}};
// Preserve actual play, then the v5 candidate front, then deterministic legal sampling.
for(const cand of ranked.slice(0,6))add(fk.cardsToMoveCode(cand.cards));
const order=Array.from(moves.subarray(0,n));for(let i=order.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[order[i],order[j]]=[order[j],order[i]];}
for(const code of order)add(code);
const adv=teacher(c,gs,ctx,m,candidates,sim.derivePairSeed(seed,pair)^Math.imul(rows.length+1,0x9e3779b1)^leg);
row.fill(0);row.set(state);for(let k=0;k<candidates.length;k++){feat.encodeDeepActionCode(candidates[k],ctx,m,action);row.set(action,224+k*96);row[1376+k]=adv[k];row[1388+k]=1;}
row[1400]=0;row[1402]=isLead?1:0;rows.push(new Float32Array(row));base.push(st.idleScore);sign.push(seat&1?1:-1);if(isLead)leadRows++;else followRows++;
}
sim.applyDuplexPlay(deal,st,seat,pos,cards);
}
const final=terminal(deal,st,sim);
for(let i=0;i<rows.length;i++){rows[i][1401]=sign[i]*(final-base[i])/100;const b=Buffer.from(rows[i].buffer);let off=0;while(off<b.length)off+=fs.writeSync(fd,b,off,b.length-off);samples++;}games++;
}
}}finally{fs.closeSync(fd);}
return{id,samples,games,leadRows,followRows,seconds:(Date.now()-start)/1000};
}
async function main(){
const c=args(process.argv.slice(2)),reserved=require('./tune-huolong-weights').ALL_RESERVED_HOLDOUT_SEEDS;guard(c.seeds,reserved,c.mode);
fs.mkdirSync(c.out,{recursive:true});const tasks=Array.from({length:c.workers},()=>[]);let at=0;
for(const seed of c.seeds)for(let pair=0;pair<c.pairs;pair++)tasks[at++%c.workers].push({seed,pair});
const start=Date.now();console.log(JSON.stringify({event:'start',...c}));
const shards=await Promise.all(tasks.map((jobs,id)=>new Promise((resolve,reject)=>{const w=new Worker(__filename,{workerData:{c,jobs,id,reserved:[...reserved]}});let result;w.on('message',r=>{result=r;console.log(JSON.stringify(r));});w.on('error',reject);w.on('exit',code=>code||!result?reject(Error('Worker failed '+id)):resolve(result));})));
const manifest={...c,reservedSeeds:[...reserved],blockedSeeds:[...reserved,...EXTRA],width:1403,analyticWeight:0,rolloutPolicy:'uniform random legal moves; no heuristic or leaf value',samples:shards.reduce((a,b)=>a+b.samples,0),games:shards.reduce((a,b)=>a+b.games,0),seconds:(Date.now()-start)/1000,shards};
fs.writeFileSync(path.join(c.out,'manifest.json'),JSON.stringify(manifest)+'\n',{flag:'wx'});console.log(JSON.stringify({event:'done',samples:manifest.samples,games:manifest.games,seconds:manifest.seconds}));
}
if(!isMainThread)parentPort.postMessage(collect(workerData.c,workerData.jobs,workerData.id));
else if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={guard,R1,R2,EXTRA,teacher,randomMove};
