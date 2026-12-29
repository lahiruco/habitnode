// Runs the firmware in the simulator and drives it through the API, buttons and dashboard. See README.md, "Tests".
import { chromium } from 'playwright'; import {spawn} from 'node:child_process'; import assert from 'node:assert';
const run=(port,env={})=>spawn(process.env.SIM??'/tmp/habitnode-sim',{env:{...process.env,SIM_PORT:port,...env},stdio:'ignore'});
const a=run(8201), s=run(8202,{SIM_NO_WIFI:'1'}); const U='http://127.0.0.1:8201';
const wait=ms=>new Promise(r=>setTimeout(r,ms)); await wait(500);
const J=async(p,b,h={'Content-Type':'application/json'})=>{const r=await fetch(U+p,b===undefined?{}:{method:'POST',headers:h,body:typeof b==='string'?b:JSON.stringify(b)});return[r.status,await r.json()]};
let b;
try{
 let [c,st]=await J('/api/state'); assert.equal(c,200); assert.equal(st.habits.length,4); assert(st.timeKnown);
 const good={utcOffset:0,habits:[{id:1,name:'Drink "සිංහල"',color:'#2f6bff'}],blocks:[{id:1,habit:1,start:0,end:1440}]};
 for(const [body,h,code] of [[good,{'Content-Type':'text/plain'},415],['{bad',undefined,400],[{},undefined,400],[{...good,blocks:[{id:1,habit:9,start:0,end:9}]},undefined,400],[{...good,blocks:[{id:1,habit:1,start:-5,end:9}]},undefined,400],[{...good,blocks:[{id:300,habit:1,start:0,end:9}]},undefined,400],[{...good,habits:[{id:1,name:'x'.repeat(80),color:'#2f6bff'}]},undefined,400],[{...good,habits:[{id:1,name:'x',color:'red'}]},undefined,400]])
   assert.equal((await J('/api/config',body,h??{'Content-Type':'application/json'}))[0],code,JSON.stringify(body));
 [,st]=await J('/api/state'); assert.equal(st.habits.length,4,'bad plans must not stick');
 [c,st]=await J('/api/config',good); assert.equal(c,200); assert.equal(st.habits[0].name,good.habits[0].name); assert.equal(st.utcOffset,0);
 // buttons
 const press=async(pin,ms=80)=>{await fetch(`${U}/sim/press/${pin}/${ms}`);await wait(ms+150)};
 await press(3); [,st]=await J('/api/state'); assert(st.blocks[0].done&&st.habits[0].days===1);
 await press(3); [,st]=await J('/api/state'); assert(!st.blocks[0].done);
 await press(3,8); [,st]=await J('/api/state'); assert(!st.blocks[0].done,'bounce ignored');
 await press(4); await press(5); [,st]=await J('/api/state'); assert.equal(st.view,1); assert.equal(st.light,2);
 // lights: full glow done = all LEDs the same blue
 await J('/api/view',{view:0}); await J('/api/done',{block:1,done:true}); await wait(2500);
 const leds=await(await fetch(U+'/sim/leds')).json(); assert(leds.every(l=>l.join()===leds[0].join())&&leds[0][2]===255,JSON.stringify(leds));
 // the dashboard, served by the firmware
 b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--host-resolver-rules=MAP habitnode.local 127.0.0.1:8201']});
 const pg=await b.newPage({viewport:{width:1280,height:1000},timezoneId:'Asia/Colombo'}); const errs=[]; pg.on('pageerror',e=>errs.push(e.message)); await pg.route(/googleapis|gstatic/,r=>r.abort());
 await pg.goto('http://habitnode.local/'); await pg.waitForFunction(()=>document.querySelector('#connection').textContent==='Connected');
 [,st]=await J('/api/state'); assert.equal(st.utcOffset,330,'browser sets the time zone');
 await pg.click('#open-settings-btn'); await pg.locator('.habit-name-input').first().fill('Water'); await pg.click('#save-settings-btn'); await pg.waitForSelector('#settings-modal:not(.active)',{state:'attached'}); await wait(500);
 [,st]=await J('/api/state'); assert.equal(st.habits[0].name,'Water'); assert(st.blocks[0].done,'editing keeps done');
 await pg.click('#done-btn'); await wait(500); [,st]=await J('/api/state'); assert(!st.blocks[0].done);
 await press(3); await pg.waitForFunction(()=>document.querySelector('#done-btn').textContent.startsWith('Done'),null,{timeout:9000});
 a.kill(); await pg.waitForFunction(()=>document.querySelector('#connection').textContent==='Device not reachable',null,{timeout:15000});
 await pg.click('[data-view="2"]'); await wait(600); assert.match(await pg.textContent('#notice'),/Not saved/); assert.equal(await pg.getAttribute('[data-view="2"]','aria-pressed'),'false');
 assert.deepEqual(errs,[]);
 // Wi-Fi setup page
 const S='http://127.0.0.1:8202'; let t=await(await fetch(S)).text(); assert(t.includes('Home &quot;5&quot; &lt;b&gt;'));
 assert.equal((await fetch(S+'/generate_204',{redirect:'manual'})).status,302);
 const form=x=>fetch(S+'/wifi',{method:'POST',body:new URLSearchParams(x)}).then(r=>r.text());
 assert.match(await form({ssid:'Home',pass:'short'}),/8 to 63/); assert.match(await form({ssid:'Home',pass:'longenough'}),/Saved/); await wait(2200); assert.equal(s.exitCode,0,'restarts');
 console.log('device test passed');
}finally{a.kill();s.kill();await b?.close()}
