// Drives the dashboard in a browser with no device. See README.md, "Tests".
import { chromium } from 'playwright';
import http from 'node:http'; import fs from 'node:fs'; import assert from 'node:assert';
const root=new URL('../landing',import.meta.url).pathname;
const srv=http.createServer((q,r)=>{let p=q.url.split('?')[0]; if(p.endsWith('/'))p+='index.html';
 try{const b=fs.readFileSync(root+p);r.writeHead(200,{'content-type':{html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml'}[p.split('.').pop()]||'image/jpeg'});r.end(b)}catch{r.writeHead(404);r.end('no')}}).listen(8123);
const b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox']});
const ctx=await b.newContext({viewport:{width:1280,height:1000},timezoneId:'Asia/Colombo'});
const page=await ctx.newPage(); const errs=[];
page.on('pageerror',e=>errs.push(e.message));
await page.route(/googleapis|gstatic/,r=>r.abort());
await page.clock.install({time:new Date('2026-12-29T04:00:00Z')}); // 09:30
await page.addInitScript(()=>{ if(!localStorage.getItem('habitnode_old')) localStorage.setItem('habitnode_old',JSON.stringify({habits:[{Name:'<b>A</b>',R:0,G:150,B:255,Progress:80},{Name:'B',R:255,G:50,B:0,Progress:1}],schedule:[{StartHour:20,EndHour:24,HabitIndex:1},{StartHour:8,EndHour:12,HabitIndex:0}]}))});
await page.goto('http://127.0.0.1:8123/dash/');
const T=s=>page.locator(s).textContent(); const saved=u=>page.evaluate(u=>JSON.parse(localStorage.getItem('habitnode_'+u)),u);
// 127.0.0.1 with a port must be a preview
await page.fill('#username-input','me'); await page.click('#login-form button');
assert.equal(await T('#connection'),'Preview, no device');
assert.equal(await T('#active-name'),'Deep work'); assert.equal(await T('#progress-value'),'16');
await page.waitForTimeout(700); 
await page.click('#done-btn'); assert.equal(await T('#progress-value'),'100'); assert((await saved('me')).habits[2].days===1);
await page.click('[data-view="2"]'); assert.equal((await saved('me')).view,2);
// drag the 9:00 block one hour later
let box=await page.locator('.day-block[data-id="2"]').boundingBox();
await page.mouse.move(box.x+150,box.y+40); await page.mouse.down(); await page.mouse.move(box.x+150,box.y+88,{steps:5}); await page.mouse.up();
let p=await saved('me'); assert.deepEqual([p.blocks[1].start,p.blocks[1].end,p.blocks[1].done],[600,780,true]);
assert.equal(await page.locator('#settings-modal.active').count(),0,'drag must not open editor');
// overlap refused
box=await page.locator('.day-block[data-id="2"]').boundingBox();
await page.mouse.move(box.x+150,box.y+40); await page.mouse.down(); await page.mouse.move(box.x+150,box.y-50,{steps:5}); await page.mouse.up();
assert.match(await T('#notice'),/overlap/); assert.equal((await saved('me')).blocks[1].start,600);
// resize
box=await page.locator('.day-block[data-id="2"]').boundingBox();
await page.mouse.move(box.x+150,box.y+box.height-2); await page.mouse.down(); await page.mouse.move(box.x+150,box.y+box.height+22,{steps:5}); await page.mouse.up();
assert.equal((await saved('me')).blocks[1].end,810);
// old bug 1: typing then "+ Add" keeps edits
await page.click('#open-settings-btn'); await page.locator('.habit-name-input').nth(0).fill('Tea'); await page.click('#add-habit-btn');
assert.equal(await page.locator('.habit-name-input').nth(0).inputValue(),'Tea');
await page.click('#save-settings-btn'); assert.match(await T('#settings-error'),/name/);
await page.locator('.habit-name-input').nth(4).fill('Read <i>x</i>');
// old bug 2: deleting a habit keeps other blocks right
await page.locator('#habits-editor-list .delete-btn').nth(0).click();
await page.waitForTimeout(300); 
await page.click('#save-settings-btn'); p=await saved('me');
assert.deepEqual(p.blocks.map(b=>p.habits.find(h=>h.id===b.habit).name),['Clean room','Deep work','Workout']);
assert.equal(p.habits.at(-1).days,0);
// click on empty time adds
await page.evaluate(()=>{document.querySelector('#day-scroll').scrollTop=1100}); const d=await page.locator('#day').boundingBox();
await page.mouse.click(d.x+200,d.y+1200*0.8+3); await page.click('#save-settings-btn'); p=await saved('me'); assert(p.blocks.some(b=>b.start===1200&&b.end===1230));
// next day
await page.clock.fastForward(24*3600*1000); await page.waitForTimeout(100); p=await saved('me'); assert.equal(p.habits.find(h=>h.name==='Deep work').days,2); assert(!p.blocks.some(b=>b.done));
// reload, old profile upgrade and markup in names
await page.click('#logout-btn'); await page.fill('#username-input','old'); await page.click('#login-form button');
p=await saved('old'); assert.deepEqual(p.blocks.map(b=>[b.habit,b.start,b.end]),[[1,480,720],[2,1200,1440]]); assert.equal(p.habits[0].color,'#0096ff'); assert.equal(await page.locator('.day-block b').count(),0);
await page.setViewportSize({width:390,height:800}); await page.waitForTimeout(300); 
assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
assert.deepEqual(errs,[]); console.log('dashboard preview test passed'); await b.close(); srv.close();
