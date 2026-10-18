const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const browserPaths = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean);
const browserPath = browserPaths.find(p => fs.existsSync(p));
const user = { id:'9a5f8c12-6295-4f05-9e01-7e280e8b8500', email:'owner@example.com', aud:'authenticated', role:'authenticated' };
const jwt = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub:user.id, email:user.email, exp:Math.floor(Date.now()/1000)+3600 })).toString('base64url')}.signature`;
const session = { access_token:jwt, refresh_token:'refresh', token_type:'bearer', expires_in:3600, user };
const legacy = { id:'old-1', title:'旧データ', amount:1234, category:'食費', date:'2026-10-01', memo:'メモ', createdAt:'2026-10-01T01:00:00.000Z' };

test('ログイン、旧データ移行、削除後の再移行、復元エラーを扱う', { skip: !browserPath, timeout:30000 }, async () => {
  const server = http.createServer((req,res) => {
    const url = new URL(req.url, 'http://localhost');
    if(url.pathname==='/config.js') { res.setHeader('Content-Type','text/javascript'); res.end("window.KAKEIBO_CONFIG={supabaseUrl:'https://testproject.supabase.co',supabasePublishableKey:'sb_publishable_test'};"); return; }
    const file=path.join(root,url.pathname==='/'?'index.html':url.pathname.replace(/^\//,''));
    if(!file.startsWith(root+path.sep)){ res.writeHead(403).end(); return; }
    const ext=path.extname(file); res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'})[ext]||'application/octet-stream');
    fs.readFile(file,(error,data)=>error?res.writeHead(404).end():res.end(data));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:browserPath,headless:true});
  const context=await browser.newContext({serviceWorkers:'block'});
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  const errors=[]; page.on('pageerror',error=>errors.push(error.message));
  let rows=[]; const imported=new Set(); let importCalls=0; let failRestore=false;
  await page.route('https://testproject.supabase.co/**',async route=>{
    const req=route.request(), url=new URL(req.url()), method=req.method();
    const body=req.postData()?JSON.parse(req.postData()):null;
    let result={}; let status=200;
    if(url.pathname==='/auth/v1/otp') result={};
    else if(url.pathname==='/auth/v1/verify') { assert.equal(body.token_hash,'test-hash'); assert.equal(body.type,'magiclink'); result=session; }
    else if(url.pathname==='/auth/v1/token' && url.searchParams.get('grant_type')==='password') { assert.equal(body.email,user.email); assert.equal(body.password,'test-password'); result=session; }
    else if(url.pathname==='/auth/v1/logout') result={};
    else if(url.pathname==='/rest/v1/rpc/is_kakeibo_owner') result=true;
    else if(url.pathname==='/rest/v1/rpc/import_legacy_expenses') {
      importCalls++;
      for(const x of body.items) if(!imported.has(x.id)){ imported.add(x.id); rows.push({user_id:user.id,id:x.id,title:x.title,amount:x.amount,category:x.category,date:x.date,memo:x.memo,created_at:x.createdAt}); }
      result=null;
    } else if(url.pathname==='/rest/v1/rpc/replace_expenses') {
      if(failRestore){status=400; result={message:'invalid data'};} else { rows=[]; result=null; }
    } else if(url.pathname==='/rest/v1/expenses' && method==='GET') result=rows;
    else if(url.pathname==='/rest/v1/expenses' && method==='DELETE'){ rows=rows.filter(x=>`eq.${x.id}`!==url.searchParams.get('id')); result=null; }
    else if(url.pathname==='/rest/v1/expenses' && method==='POST'){ rows=rows.filter(x=>x.id!==body.id); rows.push(body); result=null; }
    else { status=404; result={message:`unhandled ${method} ${url.pathname}`}; }
    await route.fulfill({status,contentType:'application/json',body:JSON.stringify(result)});
  });
  try {
    const base=`http://127.0.0.1:${server.address().port}`;
    await page.goto(base);
    await page.evaluate(item=>new Promise((resolve,reject)=>{
      const request=indexedDB.open('kakeibo-db',1);
      request.onupgradeneeded=()=>{ const store=request.result.createObjectStore('expenses',{keyPath:'id'}); store.createIndex('date','date'); };
      request.onsuccess=()=>{ const transaction=request.result.transaction('expenses','readwrite'); transaction.objectStore('expenses').put(item); transaction.oncomplete=resolve; transaction.onerror=reject; };
      request.onerror=reject;
    }),legacy);
    await page.reload();
    await page.locator('#authEmail').fill(user.email);
    await page.locator('summary').click();
    await page.getByRole('button',{name:'認証メールを送信'}).click();
    await page.locator('#authMessage').getByText('認証メールを送信しました。メールをご確認ください。').waitFor();
    await page.locator('#authCode').fill('https://testproject.supabase.co/auth/v1/verify?token=test-hash&type=magiclink');
    await page.getByRole('button',{name:'認証メールでログイン',exact:true}).click();
    await page.getByText('旧データ').waitFor();
    assert.equal(rows.length,1); assert.equal(rows[0].memo,'メモ'); assert.equal(importCalls,1);
    await page.getByText('旧データ').click();
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'この支出を削除'}).click();
    await page.getByText('この条件の支出はありません').waitFor();
    assert.equal(rows.length,0);
    await page.getByRole('button',{name:'設定',exact:true}).click();
    await page.getByRole('button',{name:'この端末の旧データを移行'}).click();
    await page.getByText('移行を確認しました').waitFor();
    assert.equal(rows.length,0); assert.equal(importCalls,2);
    await page.getByRole('button',{name:'ホーム',exact:true}).click();
    await page.getByRole('button',{name:'＋ 支出を追加'}).click();
    await page.locator('#fTitle').fill('新規'); await page.locator('#fAmount').fill('500');
    await page.getByRole('button',{name:'保存',exact:true}).click();
    await page.getByText('新規').waitFor(); assert.equal(rows.length,1);
    await page.getByRole('button',{name:'設定',exact:true}).click();
    failRestore=true;
    page.on('dialog',dialog=>dialog.accept());
    await page.locator('#restoreFile').setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({expenses:[{id:'invalid'}]}))});
    await page.waitForTimeout(300); assert.equal(rows.length,1); assert.equal(rows[0].title,'新規');
    await page.getByRole('button',{name:'ログアウト',exact:true}).click();
    await page.locator('#authEmail').fill(user.email);
    await page.locator('#authPassword').fill('test-password');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.getByRole('button',{name:'ホーム',exact:true}).click();
    await page.getByText('新規').waitFor();
    assert.deepEqual(errors,[]);
    const local=await page.evaluate(()=>new Promise((resolve,reject)=>{ const request=indexedDB.open('kakeibo-db'); request.onsuccess=()=>{ const get=request.result.transaction('expenses').objectStore('expenses').getAll(); get.onsuccess=()=>resolve(get.result); get.onerror=reject; }; request.onerror=reject; }));
    assert.deepEqual(local,[legacy]);
  } finally { await browser.close(); await new Promise(resolve=>server.close(resolve)); }
});
