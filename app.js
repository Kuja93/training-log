{
const $=i=>document.getElementById(i),esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const P='training-log:';
const get=(k,d)=>{try{return JSON.parse(localStorage.getItem(P+k))??d}catch{return d}};
let full=false;
const put=(k,v)=>{try{localStorage.setItem(P+k,JSON.stringify(v))}catch{full=true}};
// weeks and logs are keyed by the tab's own id, which survives renaming.
// logs[gid].x is what was typed here; .q is what the sheet had when the two last agreed.
let sheet=window.SHEET_ID||'',open=get('ok',false),denied=false,token=get('token',null),tabs=get('tabs',[]),weeks=get('weeks',{}),logs=get('logs',{}),hist=get('hist',{at:0,rows:[]}),wid=get('wid',null),view=get('view',false);
let day=0,sig='',live='',clash={},syncing=false,again=false,timer=0;
const save=()=>{put('weeks',weeks);put('logs',logs)};
const week=()=>weeks[wid];
const cell=(w,k)=>logs[w]?.x?.[k]||{};
const num=v=>/^\d+(\.\d+)?$/.test(String(v??'').trim());
const norm=v=>{v=String(v??'').trim();return num(v)?String(+v):v};
const signedIn=()=>!!token&&token.exp>Date.now()+60000;

// ---- Google sign-in: a full-page redirect, which also works from a home screen icon ----
const home=()=>location.origin+location.pathname.replace(/index\.html$/,'');
function signIn(silent,pick){
 const state=[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join('');
 put('oauth',{state,silent:!!silent,at:Date.now()});
 const q=new URLSearchParams({client_id:window.CLIENT_ID,redirect_uri:home(),response_type:'token',scope:'https://www.googleapis.com/auth/spreadsheets',state});
 if(silent)q.set('prompt','none');else if(pick)q.set('prompt','select_account');
 location.assign('https://accounts.google.com/o/oauth2/v2/auth?'+q)}
function readHash(){
 const h=new URLSearchParams(location.hash.slice(1));if(![...h.keys()].length)return;
 history.replaceState(null,'',location.pathname);
 if(h.has('access_token')||h.has('error')){
  const o=get('oauth',null);localStorage.removeItem(P+'oauth');
  if(!o||h.get('state')!==o.state){live='That sign-in did not match, so it was ignored. Please try again.';return}
  if(h.has('error')){if(!o.silent)live=h.get('error')==='access_denied'?'Google did not give access. Try again and tick the box for Google Sheets.':'Google sign-in did not work ('+h.get('error')+').';return}
  if(!(h.get('scope')||'').includes('auth/spreadsheets')){live='The app needs the Google Sheets box ticked. Sign in again and tick it.';return}
  token={t:h.get('access_token'),exp:Date.now()+(+h.get('expires_in')||3600)*1000};put('token',token);put('before',true)}
 else if(h.has('view')){view=true;put('view',true)}}
function wipe(){tabs=[];weeks={};logs={};hist={at:0,rows:[]};wid=null;day=0;clash={};put('sheet',sheet);put('tabs',tabs);put('hist',hist);put('wid',wid);save()}
// only Google decides who gets in. If it says no, close the app and forget what this device had saved,
// except numbers that never reached the sheet, which stay stored but hidden
function lock(){open=false;denied=true;put('ok',false);token=null;put('token',null);localStorage.removeItem(P+'before');live='';if($('dlg').open)$('dlg').close();if(!unsent())wipe();for(const i of ['list','days','week'])$(i).innerHTML=''}

// ---- Google Sheets ----
async function api(path,body){
 if(!signedIn())throw {code:'signin'};
 let r;try{r=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+sheet+path,{method:body?'PUT':'GET',headers:{Authorization:'Bearer '+token.t,...(body&&{'Content-Type':'application/json'})},body:body&&JSON.stringify(body),signal:AbortSignal.timeout(20000)})}catch{throw {code:'offline'}}
 if(r.ok)return r.json();
 if(r.status===401){token=null;put('token',null);throw {code:'signin'}}
 let m='';try{m=JSON.stringify((await r.json()).error||'')}catch{}
 throw {code:r.status===403?/SERVICE_DISABLED|has not been used|is disabled/.test(m)?'api':body?'readonly':'noaccess':r.status===404?'nosheet':r.status===429?'busy':r.status>=500?'offline':'refused'}}
const WHY={signin:'Sign in to send your numbers to the sheet. They are saved on this device.',offline:"Can't reach the sheet. Your numbers are saved on this device and will be sent later.",api:'The Google Sheets API is not switched on in your Google Cloud project.',readonly:'This Google account can view the sheet but not change it.',noaccess:'This Google account cannot open the sheet. Ask its owner to share it with you.',nosheet:'That sheet was not found. Check the link in Settings.',busy:'Google asked the app to slow down. Trying again shortly.',refused:'Google refused that, so nothing was changed.',missing:'That tab is no longer in the sheet.',moved:'An exercise you logged is no longer on this tab, so nothing was sent.',empty:'There are no exercises on this tab.'};
const why=e=>{if(!e?.code)console.error(e);return WHY[e?.code]||'Something went wrong, so nothing was sent. Your numbers are saved on this device.'};
const A=t=>"'"+t.replace(/'/g,"''")+"'!";
const enc=encodeURIComponent;
const getRows=async t=>(await api('/values/'+enc(A(t)+'A1:K150'))).values||[];
const write=(range,values)=>api('/values/'+enc(range)+'?valueInputOption=USER_ENTERED',{range,majorDimension:'ROWS',values});
async function getTabs(){
 const p=await api('?fields='+enc('sheets.properties(sheetId,title,index,hidden,sheetType)')),all=p.sheets.map(s=>s.properties).filter(s=>(s.sheetType||'GRID')==='GRID');
 tabs=all.filter(s=>!s.hidden).map(s=>({gid:String(s.sheetId||0),title:s.title,o:all.length-1-(s.index||0)}));put('tabs',tabs);
 for(const t of tabs)if(weeks[t.gid]){weeks[t.gid].order=t.o;weeks[t.gid].name=t.title}
 if(!tabs.some(t=>t.gid===wid)&&!weeks[wid]){wid=tabs[0]?.gid??null;day=0;put('wid',wid)}}

// ---- reading a tab: each day is a block under an "Exercise" heading ----
function read(grid){const R=grid.map(r=>r.map(s=>String(s??''))),days=[];let ex=-1,d=null;
 R.forEach((r,i)=>{const v=r.map(s=>s.trim()),h=v.findIndex(s=>/^exercise$/i.test(s));
  if(h>=0){ex=h;const up=(R[i-1]||[]).map(s=>s.trim());d={name:(up[Math.max(0,h-5)]||'Day '+(days.length+1)).slice(0,40),rows:[]};days.push(d);return}
  if(!d||!v[ex]||ex<5)return;
  d.rows.push({e:v[ex].replace(/\s+/g,' '),s:v[ex+1]||'',r:(v[ex+2]||'').replace(/\s+/g,' '),l:v[ex+3]||'',i:(v[ex+4]||'').replace(/\s+/g,' '),t:v[ex+5]||'',c:v[ex-2],g:i+1,a:ex-5})});
 return days.filter(q=>q.rows.length)}
const same=(a,b)=>String(a).toLowerCase().replace(/\s+/g,' ').trim()===String(b).toLowerCase().replace(/\s+/g,' ').trim();
const filled=v=>v.w||v.s||v.r;
const logged=v=>filled(v)||v.n||v.d;
let made=0;const newId=()=>'n'+Date.now().toString(36)+(made++);
// line up the saved plan with the tab as it is now; rows keep their id wherever the coach moves them
function merge(gid,days){
 const old=(weeks[gid]?.days||[]).flatMap((d,i)=>d.rows.map(x=>({x,i}))),used=new Set(),rows=days.flatMap((d,i)=>d.rows.map(x=>({x,i})));
 const pass=f=>rows.forEach(n=>{if(n.o)return;const o=old.find(o=>!used.has(o)&&same(o.x.e,n.x.e)&&f(o,n));if(o){n.o=o;used.add(o)}});
 pass((o,n)=>o.i===n.i&&o.x.s===n.x.s&&o.x.r===n.x.r);pass((o,n)=>o.i===n.i);pass((o,n)=>o.x.s===n.x.s&&o.x.r===n.x.r);
 if(old.some(o=>!used.has(o)&&logged(cell(gid,o.x.id))))throw {code:'moved'};
 rows.forEach(n=>{n.x.id=n.o?n.o.x.id:newId();if(n.o?.x.top||/^\[/.test(n.x.l))n.x.top=true});return days}
const differs=(v,b,f)=>norm(v[f])!==norm(b[f]);
const waiting=gid=>{const x=logs[gid]?.x||{},q=logs[gid]?.q||{};return Object.keys(x).some(k=>['w','s','r'].some(f=>differs(x[k],q[k]||{},f)))};
const unsent=()=>Object.keys(logs).some(waiting);
// a leading apostrophe keeps "10-8" as text; without it Sheets turns it into a date
const out=v=>{v=norm(v);return v===''?'':num(v)?+v:"'"+v};

async function syncTab(gid){
 const tab=tabs.find(t=>t.gid===gid);if(!tab)throw {code:'missing'};
 const raw=await getRows(tab.title),found=read(raw);
 if(!found.length)throw {code:weeks[gid]&&waiting(gid)?'moved':'empty'};
 const days=merge(gid,found);weeks[gid]={name:tab.title,order:tab.o,days,used:Date.now()};
 const L=logs[gid]??={x:{},q:{}},bad={},line={},done=[],tops=[];
 for(const x of days.flatMap(d=>d.rows)){const at=raw[x.g-1]||[],b=L.q[x.id]??={},v=cell(gid,x.id);
  ['w','s','r'].forEach((f,c)=>{const mine=norm(v[f]),was=norm(b[f]),cur=norm(at[x.a+c]);
   if(cur===mine)b[f]=cur;
   else if(mine===was){(L.x[x.id]??={})[f]=cur;b[f]=cur}
   else if(view)return;
   else if(cur===was||cur===''){(line[x.g]??={a:x.a,v:[null,null,null]}).v[c]=out(v[f]);done.push([b,f,mine])}
   else(bad[x.id]??={})[f]=cur});
  if(x.top&&!view&&!bad[x.id]&&num(v.w)){const cur=norm(at[x.a+8]);if(cur!==norm(v.w)&&(/^\[/.test(cur)||cur===norm(b.l)))tops.push([x,b,norm(v.w)])}}
 clash[gid]=bad;save();
 // only neighbouring changed rows, only the weight, sets and reps columns; null leaves a cell alone
 const runs=[];for(const g of Object.keys(line).map(Number).sort((a,b)=>a-b)){const l=runs.at(-1);l&&l.at(-1)===g-1&&line[g].a===line[l[0]].a?l.push(g):runs.push([g])}
 const col=n=>String.fromCharCode(65+n);
 for(const r of runs){const a=line[r[0]].a;await write(A(tab.title)+col(a)+r[0]+':'+col(a+2)+r.at(-1),r.map(g=>line[g].v))}
 done.forEach(([b,f,v])=>b[f]=v);save();
 for(const [x,b,v] of tops){await write(A(tab.title)+col(x.a+8)+x.g,[[+v]]);b.l=v;again=true}
 save();return Object.keys(bad).length}
async function sync(){
 clearTimeout(timer);if(!sheet)return;if(syncing){again=true;return}
 if(!signedIn()){live='';refresh();return}
 syncing=true;again=false;live='Checking the sheet…';status();let retry=0;
 try{await getTabs();if(!open){open=true;put('ok',true)}denied=false;let n=0,err;
  for(const g of new Set([wid,...Object.keys(logs).filter(waiting)])){if(g==null)continue;try{n+=await syncTab(g)}catch(e){if(['signin','offline','busy'].includes(e.code))throw e;if(g===wid)err=e;else err??=e}}
  if(err)throw err;
  live=n?'The sheet has different numbers for some exercises. Choose which to keep.':'Up to date with the sheet, '+new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
  tidy();loadHist()}
 catch(e){if(e?.code==='noaccess'||e?.code==='nosheet'){lock();syncing=false;again=false;sig='';refresh();return}live=why(e);if(e.code==='offline'||e.code==='busy')retry=30000}
 syncing=false;refresh();if(again)later(1200);else if(retry)later(retry)}
const later=ms=>{clearTimeout(timer);timer=setTimeout(sync,ms)};
// keep the 15 most recently opened weeks on the device, plus any with something unsent or a note
function tidy(){const g=Object.keys(weeks).sort((a,b)=>(weeks[b].used||0)-(weeks[a].used||0));for(const k of g.slice(15))if(k!==wid&&!waiting(k)&&!Object.values(logs[k]?.x||{}).some(v=>v.n)){delete weeks[k];delete logs[k]}save()}

// ---- last time: the latest three results for every lift, read from the whole sheet once a day ----
const ALIAS=[[/^(comp )?bench( press)?$|^comp grip( bench)?$/,'bench press'],[/^(comp |back )?squat$/,'squat'],[/^(conventional )?dee?adlift$/,'deadlift'],[/^paused deadlift/,'paused deadlift'],[/^stiff leg(ged)? (deadlift|dl)/,'stiff leg deadlift'],[/^single arm (tricep )?pushdown$/,'single arm pushdown'],[/^cable lateral raises?$/,'cable lateral raise'],[/^leg extent?s?ions?$/,'leg extension'],[/^incline (db |dumbbell )?bicep curl$/,'incline bicep curl'],[/^decline sit ?-?ups?/,'decline situp']];
const canon=n=>{const k=String(n).toLowerCase().replace(/\s+/g,' ').replace(/ ?- ?(video|vid)\b.*$/,'').trim();for(const [r,v] of ALIAS)if(r.test(k))return v;return k};
let histing=false;
async function loadHist(){
 if(histing||Date.now()-hist.at<864e5&&hist.n===tabs.length)return;histing=true;
 try{const by={};
  for(let i=0;i<tabs.length;i+=25){const part=tabs.slice(i,i+25),p=await api('/values:batchGet?'+part.map(t=>'ranges='+enc(A(t.title)+'A1:K150')).join('&'));
   p.valueRanges.forEach((v,j)=>{const g=v.values||[];for(const x of read(g).flatMap(d=>d.rows)){const at=g[x.g-1],w=norm(at[x.a]),r=norm(at[x.a+2]);if(!w&&!r)continue;(by[canon(x.e)]??=[]).push([part[j].gid,part[j].o,part[j].title,w,norm(at[x.a+1]),r])}})}
  hist={at:Date.now(),n:tabs.length,rows:Object.entries(by).map(([k,v])=>[k,v.sort((a,b)=>b[1]-a[1]).slice(0,4)])};put('hist',hist);refresh()}
 catch(e){if(!e?.code)console.error(e)}histing=false}
function lastTime(name,w){const c=canon(name);let best=null;
 for(const h of hist.rows.find(r=>r[0]===c)?.[1]||[])if(h[0]!==wid&&h[1]<w.order&&(!best||h[1]>best.o))best={o:h[1],wk:h[2],w:h[3],s:h[4],r:h[5]};
 for(const [g,o] of Object.entries(weeks))if(g!==wid&&o.order<w.order&&(!best||o.order>=best.o))for(const x of o.days.flatMap(d=>d.rows)){const v=cell(g,x.id);if(canon(x.e)===c&&(v.w||v.r))best={o:o.order,wk:o.name,w:v.w,s:v.s,r:v.r}}
 return best}

// ---- drawing ----
const kg=v=>v?(/^[\d.,\s]+$/.test(v)?v+' kg':v):'';
const plan=x=>{const l=x.top?'you choose the weight':/^#/.test(x.l)?'back-off weight, worked out by the sheet':kg(x.l);
 const a=x.s&&x.r?(num(x.s)?x.s+' × ':x.s+', ')+x.r:x.s||x.r;return [a,l,x.i&&(num(x.i)?'RPE '+x.i:x.i),x.t&&!/as needed/i.test(x.t)&&'rest '+x.t].filter(Boolean).join(', ')};
const cue=c=>esc(c).replace(/https:\/\/[^\s<]+/g,u=>`<a href="${u}" target="_blank" rel="noopener">Watch the video</a>`).replace(/\n+/g,'<br>');
const setsReps=p=>p.s&&p.r?p.s+' × '+p.r:p.s?p.s+' sets':p.r;
function gate(){
 $('gate').hidden=open;document.querySelector('header').hidden=document.querySelector('main').hidden=!open;if(open)return;
 const [t,p,b]=!sheet||!window.CLIENT_ID?['Not ready yet','This app has not finished being set up.','']
  :denied?["You don't have access",'This training log is private, and that Google account cannot open it. If you should have access, ask the owner to share the sheet with that account.','Use a different Google account']
  :!signedIn()?['Private training log',live||'Sign in with a Google account that has been given access. Tick the box for Google Sheets when Google asks.','Sign in with Google']
  :syncing||!live?['Checking your access','This only takes a moment.','']:["Couldn't check your access",live.replace(' Your numbers are saved on this device and will be sent later.',''),'Try again'];
 $('gt').textContent=t;$('gp').textContent=p;$('gb').textContent=b;$('gb').hidden=!b}
function status(){
 gate();
 const n=unsent();$('state').textContent=full?'This device is out of storage, so new entries may not be kept. Free up some space.':view&&live.startsWith('Up to date')?live+' (view only)':live||(sheet&&!signedIn()?n?'You have numbers waiting to go to the sheet.':'':'');
 $('sync').hidden=!sheet||!signedIn();$('sync').disabled=syncing;
 $('setup').hidden=signedIn()}
function tabsBar(){const w=week();$('days').innerHTML=w?w.days.map((d,i)=>{const n=d.rows.filter(x=>filled(cell(wid,x.id))).length;return `<button role="tab" id="day-${i}" data-day="${i}" aria-selected="${i===day}">${esc(d.name)}<small>${n===d.rows.length?'Complete':n+' of '+d.rows.length}</small></button>`}).join(''):''}
function draw(){
 if(!open){status();return}
 const w=week();if(w&&day>=w.days.length)day=0;const d=w?.days[day];
 const names=tabs.length?tabs.map(t=>[t.gid,t.title]):Object.entries(weeks).map(([g,o])=>[g,o.name]);
 $('week').hidden=!names.length;$('title').textContent=names.length?'Week':'Training log';$('send').hidden=!d||view;
 $('week').innerHTML=names.map(([g,t])=>`<option value="${esc(g)}"${g===wid?' selected':''}>${esc(t)}</option>`).join('');
 tabsBar();
 $('list').innerHTML=d?d.rows.map(x=>{const k=x.id,p=lastTime(x.e,w);
  const step=(f,lab,ph,by)=>`<div><label for="${f}-${k}">${lab}</label><div class="st">${by&&!view?`<button type="button" data-step="-${by}" data-for="${f}-${k}" aria-label="Less ${lab}, ${esc(x.e)}">−</button>`:''}<input id="${f}-${k}" data-k="${k}" data-f="${f}" inputmode="${f==='s'?'numeric':'decimal'}" autocomplete="off" placeholder="${view?'':esc(ph)}">${by&&!view?`<button type="button" data-step="${by}" data-for="${f}-${k}" aria-label="More ${lab}, ${esc(x.e)}">+</button>`:''}</div></div>`;
  return `<article class="card" data-c="${k}"><div class="top"><h2>${esc(x.e)}</h2>${view?'':`<button data-done="${k}">Done</button>`}</div><p class="plan">${esc(plan(x))}</p>${p?`<p class="last">Last time: ${esc([kg(p.w),setsReps(p)].filter(Boolean).join(', '))} (${esc(p.wk)})</p>`:''}${x.c?`<p class="cue">${cue(x.c)}</p>`:''}<div class="f">${step('w','Weight, kg',num(x.l)&&!x.top?x.l:num(p?.w)?p.w:'',2.5)}${step('s','Sets',num(x.s)?x.s:'',0)}${step('r','Reps',num(x.r)?x.r:'',1)}</div>${view?'':`<input class="note" id="n-${k}" data-k="${k}" data-f="n" placeholder="Add a note" aria-label="Note for ${esc(x.e)}" autocomplete="off">`}<div class="clash" hidden></div></article>`}).join(''):'';
 fill();status()}
function fill(){if(!week())return;
 for(const e of document.querySelectorAll('#list input')){e.readOnly=view;if(e===document.activeElement&&!view)continue;const v=cell(wid,e.dataset.k)[e.dataset.f]??'';if(e.value!==v)e.value=v}
 for(const c of document.querySelectorAll('.card')){const v=cell(wid,c.dataset.c),b=c.querySelector('[data-done]');c.classList.toggle('done',!!v.d);b?.setAttribute('aria-pressed',!!v.d);
  const h=c.querySelector('.clash'),z=clash[wid]?.[c.dataset.c];h.hidden=!z||view;if(z){const t=o=>['w','s','r'].filter(q=>q in z).map(q=>({w:'weight',s:'sets',r:'reps'})[q]+' '+(o[q]||'blank')).join(', ');h.innerHTML=`<p>The sheet already has ${esc(t(z))}. You entered ${esc(t(v))}. Nothing was overwritten.</p><div class="row"><button data-use="mine">Use mine</button><button data-use="sheet">Use the sheet's</button></div>`}}
 $('copyn').disabled=!notes()}
const refresh=()=>{const s=JSON.stringify([week()?.days,wid,day,tabs,hist.at,view,open,denied]);if(s!==sig){const a=document.activeElement,id=a?.dataset?.f&&a.id,v=a?.value;sig=s;draw();const b=id&&$(id);if(b){b.value=v;b.focus({preventScroll:true})}}else{tabsBar();fill();status()}};
function edit(k,o){if(view)return;const L=logs[wid]??={x:{},q:{}};L.x[k]={...L.x[k],...o};save();
 if('w' in o||'s' in o||'r' in o){live=signedIn()?'Saved here, sending to the sheet…':'';later(2000)}tabsBar();fill();status()}

// ---- controls ----
const notes=()=>(week()?.days[day]?.rows||[]).filter(x=>cell(wid,x.id).n).map(x=>x.e+': '+cell(wid,x.id).n).join('\n');
async function copy(t,box,msg){$('fall').hidden=true;try{await navigator.clipboard.writeText(t);$(box).textContent=msg}catch{if(box==='copied'){$('fall').hidden=false;$('fall').value=t;$('fall').select();$(box).textContent='Select the text below and copy it.'}else $(box).textContent=t}}
$('copyn').onclick=()=>copy(notes(),'copied','Notes copied.');
$('week').onchange=e=>{wid=e.target.value;day=0;live=signedIn()?'Opening…':week()?'':'Sign in to open that week.';put('wid',wid);refresh();scrollTo(0,0);sync()};
$('days').onclick=e=>{const b=e.target.closest('[data-day]');if(b){day=+b.dataset.day;$('copied').textContent='';$('fall').hidden=true;refresh();scrollTo(0,0);$('day-'+day).focus({preventScroll:true})}};
$('list').addEventListener('input',e=>{const t=e.target;if(t.dataset.f)edit(t.dataset.k,{[t.dataset.f]:t.value})});
$('list').onclick=e=>{const s=e.target.closest('[data-step]'),b=e.target.closest('[data-done]'),u=e.target.closest('[data-use]');
 if(s){const i=$(s.dataset.for),by=+s.dataset.step,cur=i.value.trim();if(cur&&!num(cur))return;
  // the first tap accepts the grey suggestion, later taps step from it
  const v=cur?Math.max(0,+cur+by):num(i.placeholder)?+i.placeholder:Math.max(0,by);i.value=String(+v.toFixed(2));edit(i.dataset.k,{[i.dataset.f]:i.value})}
 if(b){const k=b.dataset.done,x=week().days[day].rows.find(x=>x.id===k),v=cell(wid,k),o={d:!v.d};
  if(o.d){if(!v.w&&num(x.l)&&!x.top)o.w=x.l;if(!v.s&&num(x.s))o.s=x.s;if(!v.r&&num(x.r))o.r=x.r}edit(k,o)}
 if(u){const k=u.closest('.card').dataset.c,z=clash[wid][k],L=logs[wid];delete clash[wid][k];L.q[k]={...L.q[k],...z};if(u.dataset.use==='sheet')L.x[k]={...L.x[k],...z};save();fill();later(100)}};
$('sync').onclick=sync;$('signin').onclick=()=>signIn(false);
$('gb').onclick=()=>signedIn()?sync():signIn(false,denied);
$('more').onclick=()=>{$('view').checked=view;$('shared').textContent='';$('out').textContent='Sign out';$('opens').href='https://docs.google.com/spreadsheets/d/'+sheet+'/edit';$('dlg').showModal()};
$('close').onclick=()=>$('dlg').close();
$('view').onchange=e=>{view=e.target.checked;put('view',view);sig='';refresh();later(200)};
$('share').onclick=()=>copy(home()+'#view=1','shared','Link copied. Only people your sheet is shared with can see anything.');
const sure=(b,t)=>{if(!unsent()||b.textContent===t)return true;b.textContent=t;return false};
$('out').onclick=()=>{if(!sure($('out'),'Some numbers were never sent. Drop them?'))return;for(const k of Object.keys(localStorage))if(k.startsWith(P))localStorage.removeItem(k);location.replace(home())};
addEventListener('online',()=>later(500));
document.addEventListener('visibilitychange',()=>{if(!document.hidden)later(500)});

// ---- start ----
if(get('sheet','')!==sheet){open=false;put('ok',false);wipe()}
readHash();sig='';refresh();
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
navigator.storage?.persist?.().catch(()=>{});
if(!window.CLIENT_ID)gate();
else if(sheet&&signedIn())sync();
// quietly renew an expired sign-in once per opening; iPhone home screen apps are left alone, as leaving the page there is disruptive
else if(sheet&&get('before')&&!live&&navigator.onLine&&!navigator.standalone&&Date.now()-get('quiet',0)>600000){put('quiet',Date.now());signIn(true)}
}
