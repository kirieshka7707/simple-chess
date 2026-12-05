// Shared rules engine (used by the server; the page keeps its own copy for now).
const shade=i=>((i>>3)+i)&1; // 0 light, 1 dark
const isW=p=>p!=="."&&p===p.toUpperCase();
const double="rnbqkbnr"+"p".repeat(8)+".".repeat(96)+"P".repeat(8)+"RNBQKBNR"; // 8 wide, 16 long
const checkers=[...Array(64)].map((_,i)=>shade(i)?i<24?"m":i>=40?"M":".":".").join("");
const N=[[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]],R=[[1,0],[-1,0],[0,1],[0,-1]],B=[[1,1],[1,-1],[-1,1],[-1,-1]],K=R.concat(B);
const CAMEL=N.map(d=>d.map(v=>Math.abs(v)===2?v*1.5:v*2)); // 3 one way, 2 the other
const leaps=s=>s.v==="double"?CAMEL:N;
const CAMELA=[[1,3],[3,1],[-1,3],[-3,1],[1,-3],[3,-1],[-1,-3],[-3,-1]]; // abilities camel: 3 one way, 1 to the side
const on=(h,r,f)=>r>=0&&r<h&&f>=0&&f<8;
const COST={p:1,n:3,b:3,c:3,r:5,q:9}; // material points: what captures earn and what strikes cost
const STRIKE={p:1,n:6,r:9,q:15}; // what strikes and reinforcements cost
const ABIL={Q:4,G:6,N:5,M:4,X:8};             // ability prices
const up=(s,c)=>s.w?c.toUpperCase():c;

function start(v="chess"){const h=v==="double"?16:8;
 const b=v==="double"?double:v==="checkers"?checkers:"rnbqkbnrpppppppp"+".".repeat(32)+"PPPPPPPPRNBQKBNR";
 return{v,n:8,h,b:[...b],w:true,c:v==="chess"||v==="abilities"?"KQkq":"",ep:-1,half:0,pts:{w:0,b:0},ghost:[],qp:{w:-1,b:-1},mines:[],extra:null}}

// Walks a line until it hits a piece. In Double Trouble a diagonal reflects off a side wall once.
function ray(s,r,f,dy,dx,visit){let y=r,x=f,bounces=0;
 for(;;){if(!on(s.h,y+dy,x+dx)){if(s.v!=="double"||!dy||!dx||bounces===1||y+dy<0||y+dy>=s.h)return;bounces++;dx=-dx}
  y+=dy;x+=dx;const i=y*s.n+x,q=s.b[i];visit(i,q,bounces>0);if(q!==".")return}}
function attacked(s,t,byW){const n=s.n,b=s.b,r=t/n|0,f=t%n,me=c=>byW?c.toUpperCase():c,is=(y,x,c)=>on(s.h,y,x)&&b[y*n+x]===me(c);
 const pr=r+(byW?1:-1);if(is(pr,f-1,"p")||is(pr,f+1,"p"))return true;
 if(leaps(s).some(([y,x])=>is(r+y,f+x,"n"))||CAMELA.some(([y,x])=>is(r+y,f+x,"c"))||K.some(([y,x])=>is(r+y,f+x,"k")))return true;
 let hit=false;for(const [dirs,c] of [[R,"r"],[B,"b"]])for(const [y,x] of dirs){ray(s,r,f,y,x,(i,q)=>{if(q===me(c)||q===me("q"))hit=true});if(hit)return true}
 return false}
const inCheck=(s,w)=>s.v!=="checkers"&&attacked(s,s.b.indexOf(w?"K":"k"),!w);

function pseudo(s){const out=[],b=s.b,w=s.w,n=s.n,h=s.h;
 const add=(from,to,x={})=>out.push({from,to,...x});
 for(let i=0;i<n*h;i++){const p=b[i];if(p==="."||isW(p)!==w)continue;const r=i/n|0,f=i%n,t=p.toLowerCase(),foe=q=>q!=="."&&isW(q)!==w;
  // A pawn armed with the queen ability moves like a queen for that one move (handled by the else branch).
  if(t==="p"&&s.qp[w?"w":"b"]!==i){const d=w?-1:1,y=r+d,pa=to=>{const row=to/n|0;if(row===0||row===h-1)for(const q of (s.v==="abilities"?"qrbnc":"qrbn"))add(i,to,{promo:q});else add(i,to)};
   if(b[y*n+f]==="."){pa(y*n+f);if(r===(w?h-2:1)&&b[(y+d)*n+f]===".")add(i,(y+d)*n+f,{dbl:true})}
   for(const x of [f-1,f+1])if(on(h,y,x)){const to=y*n+x;if(foe(b[to]))pa(to);else if(to===s.ep)add(i,to,{ep:true})}
  }else if(t==="n"||t==="k"||t==="c"){for(const [dy,dx] of t==="n"?leaps(s):t==="c"?CAMELA:K){const y=r+dy,x=f+dx;if(on(h,y,x)&&(b[y*n+x]==="."||foe(b[y*n+x])))add(i,y*n+x)}
   if(t==="k"&&s.c){const hh=w?56:0,rk=w?"R":"r";if(i===hh+4&&!attacked(s,i,!w)){
     if(s.c.includes(w?"K":"k")&&b[hh+7]===rk&&b[hh+5]==="."&&b[hh+6]==="."&&!attacked(s,hh+5,!w))add(i,hh+6,{castle:[hh+7,hh+5]});
     if(s.c.includes(w?"Q":"q")&&b[hh]===rk&&b[hh+1]==="."&&b[hh+2]==="."&&b[hh+3]==="."&&!attacked(s,hh+3,!w))add(i,hh+2,{castle:[hh,hh+3]})}}
  }else{const seen=new Set();for(const [dy,dx] of t==="r"?R:t==="b"?B:K)ray(s,r,f,dy,dx,(to,q,bounced)=>{if(seen.has(to))return;
    if(q==="."||foe(q)){add(i,to,bounced?{bounce:true}:{});seen.add(to)}})}}
 return out}

// Applies a move. Ability moves: ab "G"/"N" (piece vanishes), "Q" (pawn armed), "A" (vanished piece returns),
// "M" (mine), "X" (extra move: the same side moves again).
function apply(s,m){if(s.v==="checkers")return hop(s,m);
 const me=s.w?"w":"b",b=s.b.slice(),pts={...s.pts},qp={...s.qp},ghost=s.ghost.map(g=>({...g})),mines=s.mines.map(x=>({...x}));
 let c=s.c,ep=-1,reset=false;
 for(const g of ghost)if(g.side===me)g.left--;   // the owner's moves count down the vanish timer
 if(m.ab==="G"||m.ab==="N"){const kind=m.ab==="G"?"b":"n";pts[me]-=ABIL[m.ab];ghost.push({side:me,kind,sh:kind==="b"?shade(m.from):-1,left:15,from:m.from});b[m.from]="."}
 else if(m.ab==="Q"){pts[me]-=ABIL.Q;qp[me]=m.from}
 else if(m.ab==="A"){const g=ghost[m.gi];ghost.splice(m.gi,1);const q=b[m.to];if(q!==".")pts[me]+=COST[q.toLowerCase()];reset=q!==".";b[m.to]=up(s,g.kind)}
 else if(m.ab==="M"){pts[me]-=ABIL.M;mines.push({i:m.to,side:me})}
 else if(m.ab==="X"){pts[me]-=ABIL.X}   // buying it costs no turn: the next two moves are yours
 else if(m.drop){pts[me]-=STRIKE[m.drop];reset=true;b[m.to]=up(s,m.drop)}
 else{const p=b[m.from],victim=m.ep?"p":b[m.to]!=="."?b[m.to].toLowerCase():null;
  if(victim){reset=true;if(s.v==="abilities")pts[me]+=COST[victim]}
  if(p.toLowerCase()==="p")reset=true;
  b[m.to]=m.promo?up(s,m.promo):((p.toLowerCase()==="p"&&(m.to/s.n|0)===(s.w?0:s.h-1))?up(s,"q"):p);
  b[m.from]=".";
  if(m.ep)b[m.to+(s.w?s.n:-s.n)]=".";
  if(m.castle){b[m.castle[1]]=b[m.castle[0]];b[m.castle[0]]="."}
  // A mine on the landing square destroys the arriving piece (kings are immune); its owner earns the points.
  const mi=mines.findIndex(x=>x.i===m.to&&x.side!==me);
  if(mi>=0&&b[m.to].toLowerCase()!=="k"){pts[mines[mi].side]+=COST[b[m.to].toLowerCase()];b[m.to]=".";mines.splice(mi,1);reset=true}
  if(c)for(const [k,l] of [[60,"KQ"],[4,"kq"],[63,"K"],[56,"Q"],[7,"k"],[0,"q"]])if(m.from===k||m.to===k)for(const ch of l)c=c.replace(ch,"");
  ep=m.dbl?(m.from+m.to)/2:-1}
 if(m.ab!=="Q"&&m.ab!=="X")qp[me]=-1;              // an armed pawn gets exactly one move
 for(let k=ghost.length-1;k>=0;k--){const g=ghost[k];
  if(g.side===me&&g.left<=0){ghost.splice(k,1);const at=home(b,g.from,g.sh);if(at>=0)b[at]=up({w:g.side==="w"},g.kind)}}
 const keep=m.ab==="X"||s.extra===me;   // a pending extra move keeps the turn for one more move
 return{...s,b,pts,qp,ghost,mines,c,w:keep?s.w:!s.w,extra:m.ab==="X"?me:null,ep,half:reset?0:s.half+1}}
// Nearest empty square of the given colour (sh<0 means any colour), used when a vanished piece returns on its own.
const home=(b,from,sh)=>{for(let d=0;d<b.length;d++)for(const j of [from-d,from+d])if(j>=0&&j<b.length&&b[j]==="."&&(sh<0||shade(j)===sh))return j;return -1};

// Checkers: captures are compulsory and a jump sequence must be finished.
function checkerMoves(s){const b=s.b,steps=[],jumps=[];
 for(let i=0;i<64;i++){const p=b[i];if(p==="."||isW(p)!==s.w)continue;const king=p.toLowerCase()==="k",dirs=king?B:B.filter(d=>d[0]===(s.w?-1:1));
  const walk=(at,path,caps)=>{let more=false;for(const [dy,dx] of dirs){const r=at>>3,f=at&7;if(!on(8,r+2*dy,f+2*dx))continue;
    const mid=(r+dy)*8+f+dx,to=(r+2*dy)*8+f+2*dx,q=b[mid];if(q==="."||isW(q)===s.w||caps.includes(mid)||b[to]!=="."&&to!==i)continue;
    more=true;const np=[...path,to],nc=[...caps,mid];if(!king&&(to>>3)===(s.w?0:7))jumps.push({from:i,to,path:np,caps:nc});else walk(to,np,nc)}
   if(!more&&caps.length)jumps.push({from:i,to:at,path,caps})};
  walk(i,[],[]);
  for(const [dy,dx] of dirs){const y=(i>>3)+dy,x=(i&7)+dx;if(on(8,y,x)&&b[y*8+x]===".")steps.push({from:i,to:y*8+x,path:[y*8+x],caps:[]})}}
 return jumps.length?jumps:steps}
function hop(s,m){const b=s.b.slice();let p=b[m.from];const man=p.toLowerCase()==="m";b[m.from]=".";for(const c of m.caps)b[c]=".";
 if(man&&(m.to>>3)===(s.w?0:7))p=s.w?"K":"k";b[m.to]=p;
 return{...s,b,w:!s.w,half:man||m.caps.length?0:s.half+1}}

const safe=(s,ms)=>ms.filter(m=>!inCheck(apply(s,m),s.w));
const normal=s=>s.v==="checkers"?checkerMoves(s):safe(s,pseudo(s)).filter(m=>s.qp[s.w?"w":"b"]!==m.from||!inCheck(apply(s,m),!s.w)); // an armed pawn cannot give check
// Ability moves in Abilities chess. Drops are strikes and reinforcements; the rest are ability moves.
function drops(s){if(s.v!=="abilities")return[];const out=[],me=s.w?"w":"b",have=s.pts[me],mined=j=>s.mines.some(x=>x.i===j);
 for(const t of "pnrq"){if(have<STRIKE[t])continue;
  s.b.forEach((q,to)=>{if(t==="p"?q==="."&&to>>3===(s.w?6:1)&&!mined(to):q!=="."&&isW(q)!==s.w&&q.toLowerCase()!=="k")out.push({drop:t,to})})}
 if(have>=ABIL.Q)s.b.forEach((q,i)=>{if(q!=="."&&isW(q)===s.w&&q.toLowerCase()==="p")out.push({ab:"Q",from:i,to:i})});
 if(have>=ABIL.G)s.b.forEach((q,i)=>{if(q!=="."&&isW(q)===s.w&&q.toLowerCase()==="b")out.push({ab:"G",from:i,to:i})});
 if(have>=ABIL.N)s.b.forEach((q,i)=>{if(q!=="."&&isW(q)===s.w&&q.toLowerCase()==="n")out.push({ab:"N",from:i,to:i})});
 if(have>=ABIL.M)for(let j=0;j<s.b.length;j++)if(s.b[j]==="."&&!mined(j)&&(s.w?j>>3<4:j>>3>3))out.push({ab:"M",to:j});
 if(have>=ABIL.X)out.push({ab:"X",to:-1});
 s.ghost.forEach((g,gi)=>{if(g.side!==me||g.hidden)return;
  for(let j=0;j<s.b.length;j++){if(g.sh>=0&&shade(j)!==g.sh)continue;const q=s.b[j];
   if(q==="."){if(!mined(j))out.push({ab:"A",to:j,gi})}
   else if(isW(q)!==s.w&&!"qk".includes(q.toLowerCase()))out.push({ab:"A",to:j,gi})}});
 return safe(s,out)}
const legal=s=>normal(s).concat(drops(s));
const key=s=>s.b.join("")+s.w+s.c+s.pts.w+","+s.pts.b+JSON.stringify(s.ghost)+JSON.stringify(s.qp)+JSON.stringify(s.mines)+s.extra+(legal(s).find(m=>m.ep)?s.ep:"");
const V={p:100,n:320,b:330,c:320,r:500,q:900,k:0},CV={m:100,k:180};
function score(s){let v=0;const n=s.n,h=s.h,mid=(n-1)/2,midr=(h-1)/2,ck=s.v==="checkers";
 s.b.forEach((p,i)=>{if(p===".")return;const t=p.toLowerCase(),r=i/n|0,f=i%n,adv=isW(p)?h-1-r:r;let x=(ck?CV:V)[t];
  const centre=n-1-Math.abs(r-midr)*(n-1)/(h-1)-Math.abs(f-mid);
  if(ck){if(t==="m")x+=adv*4+(adv===0?10:0)}else{if(t!=="k"&&t!=="r")x+=centre*(t==="q"?1:5);if(t==="p")x+=(adv-1)*6}
  v+=isW(p)?x:-x});
  // Vanished pieces are hidden information, so the evaluation ignores them.
 v+=(s.pts.w-s.pts.b)*60;return s.w?v:-v}
const taken=(s,m)=>s.v==="checkers"?m.caps.length:(m.ab?(m.ab==="A"&&s.b[m.to]!=="."):(s.b[m.to]!=="."||m.promo));
function search(s,d,a,b){const q=d<=0,ck=s.v==="checkers";let ms;
 if(q){ms=ck?normal(s):null;if(!ck||!ms.length||!ms[0].caps.length){const v=score(s);if(v>=b||d<(s.v==="double"?-2:-3))return v;a=Math.max(a,v)}}
 ms=ms||normal(s);if(!ms.length&&!drops(s).length)return inCheck(s,s.w)?-100000-d:0;
 if(q)ms=ms.filter(m=>taken(s,m));
 if(!ck)ms.sort((x,y)=>(V[s.b[y.to].toLowerCase()]||0)-(V[s.b[x.to].toLowerCase()]||0));
 for(const m of ms){const v=-search(apply(s,m),d-1,-b,-a);if(v>=b)return v;if(v>a)a=v}return a}

// Strength from Elo: 100 plays almost at random and sees one move ahead, 2500 searches deepest with no noise.
function strength(s,elo){const t=(elo-100)/2400,ck=s.v==="checkers",dbl=s.v==="double";
 const depth=ck?(elo<700?2:elo<1500?3:5):dbl?(elo<1000?1:2):(elo<700?1:elo<1500?2:3);
 return{depth,noise:Math.round((1-t)*100),randomP:elo<1000?(1000-elo)/900*0.5:0}}
function best(s,elo){const ms=legal(s).filter(m=>m.ab!=="X");if(!ms.length)return null;const st=strength(s,elo);
 const tree={...s,ghost:s.ghost.map(g=>g.side===(s.w?"w":"b")?g:{...g,hidden:true})};
 if(Math.random()<st.randomP)return ms[(Math.random()*ms.length)|0];
 let top=-1e9,pick=ms[0];
 for(const m of ms){const v=-search(apply(tree,m),st.depth,-1e9,-top+15)+Math.random()*st.noise;if(v>top){top=v;pick=m}}
 return pick}


module.exports={start,legal,apply,key,inCheck,normal,drops,best,COST,ABIL,STRIKE,isW,shade};
