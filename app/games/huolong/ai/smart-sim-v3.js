'use strict';
const fk=require('./fast-kernel'),features=require('./nn-deep-features');
const {pickFastRolloutMove}=require('./fast-rollout'),{buildSoftBeliefProfile,computeCardSeatWeight}=require('./soft-belief'),swb=require('./smart-world-belief');
const POS=Object.freeze(['top','left','bottom','right']);
const SMART_SIM_V3_CONFIG=Object.freeze({
minHandCards:4,maxScreenCands:12,stage1Worlds:12,stage1Tricks:8,earlyExitGapPts:24.0,eliteK:5,
stage2Worlds:48,endgameDirectCards:39,overtimeGapPts:7.5,overtimeExtraWorlds:48,softBeliefStrength:0.80,
bottomPriorStrength:0.50,bidTrumpBoost:1.22,smartPlayoutEnabled:true,endgameBottomTricks:6,
partnerFeedBonus:8.0,oppDenyPenalty:10.0,preservePairPenalty:4.0,stage2RolloutWeight:1.0,
stage2MaxDeltaClip:55.0,earlyBaseWeight:0.35,midBaseWeight:0.20,lateBaseWeight:0.10,
stage2SoftBudgetMs:55,overtimeSoftBudgetMs:75,minStage2Worlds:20
});
const mix=(h,v)=>Math.imul(h^(v|0),16777619)>>>0;
function prng(s){let a=s>>>0;return()=>{a=(a+0x6D2B79F5)>>>0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};}
const cardsOf=c=>Array.isArray(c)?c:c&&(c.cards||(c.cand&&c.cand.cards));
const pSeed=(fp,p,w)=>mix(mix(fp,Math.imul((p|0)+1,0x9E3779B1)),w);
const clamp=(v,lo,hi)=>v<lo?lo:v>hi?hi:v;
const mPts=(c,pts)=>{const l=(c>>>18)&3;return pts[c&63]+(l>=2?pts[(c>>>6)&63]:0)+(l>=3?pts[(c>>>12)&63]:0);};
function mPow(c,pw){const l=(c>>>18)&3;let m=pw[c&63];if(l>=2&&pw[(c>>>6)&63]>m)m=pw[(c>>>6)&63];if(l>=3&&pw[(c>>>12)&63]>m)m=pw[(c>>>12)&63];return m;}
const splits=(h,c)=>{const l=(c>>>18)&3,c0=c&63;return l===1?(h[c0]>=2?1:0):l===2?((h[c0]>=3||h[(c>>>6)&63]>=3)?1:0):0;};
function createSmartSamplerV3(ctx,cfg=SMART_SIM_V3_CONFIG){
const {gs,mySeat,hand,belief}=ctx,m=ctx.meta||fk.createKernelMeta(gs.trumpSuit,gs.currentLevel??gs.trumpRank);
const c=features.encodeDeepState(gs,mySeat,hand,belief,m,new Float32Array(224));
const cur=Array.isArray(gs.currentTrick)?gs.currentTrick:(gs.currentTrick&&gs.currentTrick.plays)||gs.roundPlays||[];
const current=Int32Array.from(cur.map(p=>fk.cardsToMoveCode(p.cards)));
const leader=cur.length?(Number.isInteger(cur[0].seat)?cur[0].seat:POS.indexOf(cur[0].position)):mySeat;
if(leader<0||((leader+cur.length)&3)!==mySeat)throw Error('Invalid public turn order');
const profile=Object.freeze({...buildSoftBeliefProfile(gs,mySeat,belief,m.trumpSuit,m.levelRank),strength:clamp(cfg.softBeliefStrength,0,1)});
const bidder=swb.detectPublicBidderSeat(gs),bpOn=mySeat!==c.dealerSeat&&cfg.bottomPriorStrength>0;
const decV=new Uint8Array(4),bW=new Float64Array(54);
for(let su=0;su<4;su++)decV[su]=c.voids[c.dealerSeat*5+su]?1:0;
for(let id=0;id<54;id++)bW[id]=swb.computeBottomCardWeightById(id,m,decV,cfg.bottomPriorStrength);
const need=new Int16Array(5),pool=new Uint8Array(162),scarc=new Uint8Array(5);let total=0,fp=mix(2166136261,mySeat);
for(let id=0;id<54;id++){
const n=3-c.myCounts[id]-c.playedCounts[id]-c.bottomCounts[id];if(n<0)throw Error('Invalid public card multiplicity');
for(let k=0;k<n;k++)pool[total++]=id;fp=mix(mix(fp,c.myCounts[id]),c.playedCounts[id]);
}
need[4]=mySeat===c.dealerSeat?0:6;
for(let s=0;s<4;s++){
if(s===mySeat)continue;
const cnts=gs.seatHandCounts||gs.handCounts,raw=cnts&&(Array.isArray(cnts)?cnts[s]:cnts[POS[s]]??cnts[s]);
need[s]=raw==null?hand.length-(cur.some(p=>(Number.isInteger(p.seat)?p.seat:POS.indexOf(p.position))===s)?c.leadLen:0):Number(raw);
if(!Number.isInteger(Number(raw??need[s]))||need[s]<0||need[s]>39)throw Error('Invalid public hand count');
}
if(need.reduce((a,b)=>a+b,0)!==total)throw Error('Public remaining count mismatch');
for(let su=0;su<5;su++)for(let s=0;s<5;s++)if(need[s]&&(s===4||!c.voids[s*5+su]))scarc[su]++;
for(const code of current)fp=mix(fp,code);for(const v of c.voids)fp=mix(fp,v);fp=mix(mix(fp,m.trumpSuitIdx),m.levelIdx);
const hands=Array.from({length:4},()=>new Uint8Array(54)),bottom=new Uint8Array(54),rem=new Int16Array(need);
const used=new Uint8Array(total),par=new Int8Array(5),disp=new Int16Array(5),q=new Int8Array(5),wts=new Float64Array(5);
const initPool=new Uint8Array(pool.subarray(0,total)),ok=(s,id)=>s===4||!c.voids[s*5+m.effSuit[id]],at=s=>s===4?bottom:hands[s];
let repairs=0;
function repair(id){
par.fill(-1);let hd=0,tl=0,fd=-1;
for(let s=0;s<5;s++)if(need[s]&&ok(s,id)){par[s]=-2;q[tl++]=s;}
while(hd<tl&&fd<0){const f=q[hd++],h=at(f);for(let t=0;t<5&&fd<0;t++)if(need[t]&&par[t]===-1)for(let cid=0;cid<54;cid++)if(h[cid]&&ok(t,cid)){par[t]=f;disp[t]=cid;q[tl++]=t;if(rem[t])fd=t;break;}}
if(fd<0)throw Error('Infeasible public void/capacity constraints');
rem[fd]--;while(par[fd]!==-2){const f=par[fd],cid=disp[fd];at(f)[cid]--;at(fd)[cid]++;fd=f;}at(fd)[id]++;repairs++;
}
function sample(wIdx,ph=1){
const seed=pSeed(fp,ph,wIdx),rnd=prng(seed),act=pool.subarray(0,total);
for(let s=0;s<4;s++)hands[s].fill(0);hands[mySeat].set(c.myCounts);bottom.set(c.bottomCounts);rem.set(need);used.fill(0);repairs=0;act.set(initPool);
if(bpOn&&rem[4]>0){
for(let p=0;p<need[4];p++){
let sum=0;for(let i=0;i<total;i++)if(!used[i])sum+=bW[act[i]];
let r=rnd()*sum,idx=-1;for(let i=0;i<total;i++)if(!used[i]){idx=i;r-=bW[act[i]];if(r<=0)break;}
used[idx]=1;bottom[act[idx]]++;rem[4]--;
}}
let rn=0;for(let i=0;i<total;i++)if(!used[i])act[rn++]=act[i];
const rest=act.subarray(0,rn);
for(let i=rn-1;i>0;i--){const j=Math.floor(rnd()*(i+1)),v=rest[i];rest[i]=rest[j];rest[j]=v;}
rest.sort((a,b)=>scarc[m.effSuit[a]]-scarc[m.effSuit[b]]);
for(let i=0;i<rn;i++){
const id=rest[i],su=m.effSuit[id];let sum=0;
for(let s=0;s<5;s++){wts[s]=(!rem[s]||!ok(s,id))?0:s===4?rem[s]*(bpOn?bW[id]:1):rem[s]*swb.applyBidTrumpAffinity(computeCardSeatWeight(profile,s,id,su,m.power[id],false),s,bidder,su,cfg.bidTrumpBoost);sum+=wts[s];}
if(!(sum>0)){repair(id);continue;}
let r=rnd()*sum,tgt=-1;for(let s=0;s<5;s++)if(wts[s]>0){tgt=s;r-=wts[s];if(r<0)break;}
at(tgt)[id]++;rem[tgt]--;
}
if(rem.some(v=>v!==0))throw Error('Incomplete world');
let simBottomPts=0;for(let id=0;id<54;id++)if(bottom[id])simBottomPts+=bottom[id]*m.points[id];
return{hands,bottom,simBottomPts,repairs,worldIdx:wIdx,phase:ph,seed};
}
return{sample,meta:m,publicContext:c,current,leader,profile,need,fingerprint:fp,total,bottomPriorActive:bpOn};
}
function pickSmartPlayoutMove(hand,moves,off,seat,dealerSeat,lens,simBottomPts,m,cfg,buf,stats){
if(!cfg.smartPlayoutEnabled||off===0){const code=pickFastRolloutMove(hand,moves,off,seat,dealerSeat,lens,m,buf);if(off===0&&code)stats.smartPlayoutSteps++;return code;}
const n=fk.generateLegalFollowMoves(hand,moves[0],m,buf);if(n<=1)return n?buf[0]:0;
stats.smartPlayoutSteps++;
const lead=moves[0],lLen=fk.moveLen(lead),ls=m.effSuit[lead&63],pw=m.power,pts=m.points,isTr=m.isTrump;
let wO=0,wP=mPow(lead,pw),wT=isTr[lead&63],curPts=mPts(lead,pts);
for(let i=1;i<off;i++){const c=moves[i],cp=mPow(c,pw),ct=isTr[c&63];curPts+=mPts(c,pts);if((ct&&!wT)||(ct===wT&&cp>wP&&(ct||m.effSuit[c&63]===ls))){wO=i;wP=cp;wT=ct;}}
const pWin=((off-wO)&1)===0,isEnd=simBottomPts>=10&&lens<=cfg.endgameBottomTricks*2;if(isEnd)stats.endgameBottomGuardHits++;
const isF2=simBottomPts>=10&&lens<=2,cap=n<18?n:18;let best=buf[0],bestSc=-1e12;
for(let i=0;i<cap;i++){
const c=buf[i],mp=mPts(c,pts),mx=mPow(c,pw),tr=isTr[c&63],beats=(tr&&!wT)||(tr===wT&&mx>wP&&(tr||m.effSuit[c&63]===ls));
let sc=pWin?(cfg.partnerFeedBonus*(mp/10)-mx*0.002-splits(hand,c)*cfg.preservePairPenalty):(beats&&(curPts>=10||isF2))?(40+curPts*0.6-mx*0.005-(tr&&!wT?4:0)):(-cfg.oppDenyPenalty*(mp/10)-splits(hand,c)*cfg.preservePairPenalty-mx*0.003);
if(isEnd&&!isF2&&tr&&mx>=7000)sc-=18;if(isF2&&beats)sc+=25+(lLen>=2?6:0);
if(sc>bestSc){bestSc=sc;best=c;}
}
return best;
}
const mkScratch=()=>({hands:Array.from({length:4},()=>new Uint8Array(54)),lens:new Int16Array(4),moves:new Int32Array(4),buffer:new Int32Array(256)});
function scoreW(sampler,world,cand,tricks,sc,cfg,stats){
const {meta:m,publicContext:c,current,leader}=sampler,{hands,lens,moves,buffer}=sc;
for(let s=0;s<4;s++){hands[s].set(world.hands[s]);lens[s]=s===c.mySeat?c.handLen:sampler.need[s];}
moves.fill(0);moves.set(current);moves[current.length]=cand;fk.applyMoveInPlace(hands[c.mySeat],cand);lens[c.mySeat]-=fk.moveLen(cand);
for(let off=current.length+1;off<4;off++){const s=(leader+off)&3,code=pickSmartPlayoutMove(hands[s],moves,off,s,c.dealerSeat,lens[s],world.simBottomPts,m,cfg,buffer,stats);if(!code)throw Error('No legal rollout follow');moves[off]=code;fk.applyMoveInPlace(hands[s],code);lens[s]-=fk.moveLen(code);}
let res=fk.resolveTrickWinner(moves[0],moves[1],moves[2],moves[3],leader,m),win=res&3;
const dec=c.dealerSeat&1,isDef=(c.mySeat&1)!==dec;let defPts=(win&1)!==dec?res>>>2:0,tc=1,lastL=leader;
while(lens[win]&&tc<tricks){
lastL=win;
for(let off=0;off<4;off++){const s=(lastL+off)&3,code=pickSmartPlayoutMove(hands[s],moves,off,s,c.dealerSeat,lens[s],world.simBottomPts,m,cfg,buffer,stats);if(!code)throw Error('No legal rollout move');moves[off]=code;fk.applyMoveInPlace(hands[s],code);lens[s]-=fk.moveLen(code);}
res=fk.resolveTrickWinner(moves[0],moves[1],moves[2],moves[3],lastL,m);win=res&3;if((win&1)!==dec)defPts+=res>>>2;tc++;
}
if(!lens[win])defPts+=fk.computeBottomBonus(moves[(win-lastL)&3],world.bottom,(win&1)!==dec,m);
return isDef?defPts:-defPts;
}
function evaluateSmartSimV3(ctx){
const cfg={...SMART_SIM_V3_CONFIG,...(ctx.config||{})},n=ctx.candidates.length,base=Float64Array.from(ctx.baseScores||new Float64Array(n));
if(base.length!==n||base.some(v=>!Number.isFinite(v)))throw Error('Invalid base scores');
const scores=new Float64Array(base),anchorW=ctx.hand.length>24?cfg.earlyBaseWeight:ctx.hand.length>12?cfg.midBaseWeight:cfg.lateBaseWeight;
const stats={earlyExit:false,stage2Ran:false,stage2WorldsRun:0,overtimeRan:false,overtimeWorldsRun:0,overtimeFlipped:false,isFullGameDirect:true,eliteCount:0,anchorW,bottomPriorActive:false,smartPlayoutSteps:0,endgameBottomGuardHits:0};
if(n<=1||ctx.hand.length<cfg.minHandCards){stats.earlyExit=true;return{scores,stats};}
const start=Date.now(),maxThink=ctx.maxThinkMs??cfg.overtimeSoftBudgetMs,useClock=maxThink<99999;
const sampler=createSmartSamplerV3(ctx,cfg),sc=mkScratch(),m=sampler.meta;stats.bottomPriorActive=sampler.bottomPriorActive;
const codes=Int32Array.from(ctx.candidates.map(c=>fk.cardsToMoveCode(cardsOf(c))));
for(const code of codes)if(!code||fk.moveCodeToCards(code,ctx.hand).length!==fk.moveLen(code)||(sampler.current.length?!fk.isLegalFollowMove(sampler.publicContext.myCounts,sampler.current[0],code,m):!fk.classifyMove(code,m)))throw Error('Invalid candidate');
const ordered=Array.from({length:n},(_,i)=>i).sort((a,b)=>base[b]-base[a]||a-b),bestBase=ordered[0];
const screen=ordered.slice(0,Math.max(1,cfg.maxScreenCands));if(!screen.includes(bestBase))screen[screen.length-1]=bestBase;
const q1=new Float64Array(screen.length);
for(let w=0;w<cfg.stage1Worlds;w++){const world=sampler.sample(w,1);for(let k=0;k<screen.length;k++)q1[k]+=scoreW(sampler,world,codes[screen[k]],cfg.stage1Tricks,sc,cfg,stats);}
let m1=0;for(const v of q1)m1+=v/(cfg.stage1Worlds*screen.length);
for(let k=0;k<screen.length;k++)scores[screen[k]]=base[screen[k]]+q1[k]/cfg.stage1Worlds-m1;
const ranked=screen.slice().sort((a,b)=>scores[b]-scores[a]||a-b),sSet=new Set(screen),f1=Math.min(...screen.map(i=>scores[i]))-1.000001;
for(let i=0;i<n;i++)if(!sSet.has(i))scores[i]=Math.min(scores[i],f1);
if(screen.length<=1||scores[ranked[0]]-scores[ranked[1]]>=cfg.earlyExitGapPts||maxThink<=5){stats.earlyExit=true;return{scores,stats};}
const elites=ranked.slice(0,Math.min(4,Math.max(0,cfg.eliteK-1)));if(!elites.includes(bestBase))elites.push(bestBase);
for(const i of ranked)if(elites.length<cfg.eliteK&&!elites.includes(i))elites.push(i);
const E=elites.length,q2=new Float64Array(E),tricks=ctx.hand.length,s2B=Math.min(cfg.stage2SoftBudgetMs,Math.max(0,maxThink-(Date.now()-start))),s2T=Date.now();let w2=0;
for(let w=0;w<cfg.stage2Worlds;w++){
const world=sampler.sample(w,2);for(let e=0;e<E;e++)q2[e]+=scoreW(sampler,world,codes[elites[e]],tricks,sc,cfg,stats);w2++;
if(useClock&&w2%8===0&&w2>=Math.min(cfg.minStage2Worlds,cfg.stage2Worlds)&&Date.now()-s2T>=s2B)break;
}
let q2M=0,anc=0,bM=0;for(let e=0;e<E;e++){q2M+=q2[e]/(w2*E);anc+=scores[elites[e]]/E;bM+=base[elites[e]]/E;}
for(let e=0;e<E;e++)scores[elites[e]]=anc+anchorW*(base[elites[e]]-bM)+clamp((q2[e]/w2-q2M)*cfg.stage2RolloutWeight,-cfg.stage2MaxDeltaClip,cfg.stage2MaxDeltaClip);
const f2=Math.min(...elites.map(i=>scores[i]))-1.000001,eSet=new Set(elites);for(let i=0;i<n;i++)if(!eSet.has(i))scores[i]=Math.min(scores[i],f2);
stats.stage2Ran=true;stats.stage2WorldsRun=w2;stats.eliteCount=E;
const eo=Array.from({length:E},(_,e)=>e).sort((a,b)=>scores[elites[b]]-scores[elites[a]]||elites[a]-elites[b]);
if(E>=2&&scores[elites[eo[0]]]-scores[elites[eo[1]]]<cfg.overtimeGapPts){
const otCap=Math.min(cfg.overtimeSoftBudgetMs,maxThink);
if(!useClock||Date.now()-start<otCap){
const e1=eo[0],e2=eo[1],i1=elites[e1],i2=elites[e2];let s31=0,s32=0,w3=0;
for(let w=0;w<cfg.overtimeExtraWorlds;w++){const world=sampler.sample(w,3);s31+=scoreW(sampler,world,codes[i1],tricks,sc,cfg,stats);s32+=scoreW(sampler,world,codes[i2],tricks,sc,cfg,stats);w3++;if(useClock&&w3%8===0&&Date.now()-start>=otCap)break;}
if(w3>0){
const diff=(((q2[e1]/w2)-(q2[e2]/w2))*w2+((s31/w3)-(s32/w3))*w3)/(w2+w3),gap=anchorW*(base[i1]-base[i2])+clamp(diff*cfg.stage2RolloutWeight,-cfg.stage2MaxDeltaClip,cfg.stage2MaxDeltaClip);
const third=E>=3?scores[elites[eo[2]]]:-Infinity;let mid=0.5*(scores[i1]+scores[i2]);if(mid+0.5*Math.abs(gap)<third+0.05)mid=third+0.05-0.5*Math.abs(gap);
scores[i1]=mid+0.5*gap;scores[i2]=mid-0.5*gap;stats.overtimeRan=true;stats.overtimeWorldsRun=w3;stats.overtimeFlipped=(scores[i2]>scores[i1]?i2:i1)!==i1;
}}}
return{scores,stats};
}
module.exports={SMART_SIM_V3_CONFIG,createSmartSamplerV3,pickSmartPlayoutMove,evaluateSmartSimV3};
