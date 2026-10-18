const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

test('RLS と旧データ移行・復元の原子性', { timeout:30000 }, async () => {
  const db=new PGlite();
  const owner='9a5f8c12-6295-4f05-9e01-7e280e8b8500';
  const other='96c6a160-30b7-4fd2-894c-92c898020c11';
  const expense={id:'old-1',title:'旧データ',amount:1234,category:'食費',date:'2026-10-01',memo:'メモ',createdAt:'2026-10-01T01:00:00.000Z'};
  try {
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      grant usage on schema auth to anon, authenticated;
      grant execute on function auth.jwt(), auth.uid() to anon, authenticated;`);
    await db.query('insert into auth.users(id) values ($1), ($2)',[owner,other]);
    await db.exec(fs.readFileSync(path.join(__dirname,'../supabase/schema.sql'),'utf8'));
    await db.query('insert into private.kakeibo_owner(user_id) values ($1)',[owner]);
    const asUser=async(id,email)=>{
      await db.exec('reset role');
      await db.query("select set_config('request.jwt.claims', $1, false)",[JSON.stringify({sub:id,email})]);
      await db.exec('set role authenticated');
    };
    await asUser(owner,'owner@example.com');
    await db.query('select public.import_legacy_expenses($1::jsonb)',[JSON.stringify([expense])]);
    let result=await db.query('select * from public.expenses');
    assert.equal(result.rows.length,1); assert.equal(result.rows[0].memo,'メモ');
    await db.exec("delete from public.expenses where id='old-1'");
    await db.query('select public.import_legacy_expenses($1::jsonb)',[JSON.stringify([expense])]);
    result=await db.query('select * from public.expenses'); assert.equal(result.rows.length,0);
    await db.query('select public.replace_expenses($1::jsonb)',[JSON.stringify([expense])]);
    await assert.rejects(db.query('select public.replace_expenses($1::jsonb)',[JSON.stringify([{...expense,amount:-1}])]));
    result=await db.query('select * from public.expenses'); assert.equal(result.rows.length,1);
    await asUser(other,'other@example.com');
    result=await db.query('select * from public.expenses'); assert.equal(result.rows.length,0);
    await assert.rejects(db.query('select public.import_legacy_expenses($1::jsonb)',[JSON.stringify([expense])]));
    await assert.rejects(db.query("insert into public.expenses(user_id,id,title,amount,category,date,created_at) values ($1,'x','x',1,'食費','2026-10-01',now())",[other]));
    await asUser(other,'owner@example.com');
    result=await db.query('select * from public.expenses'); assert.equal(result.rows.length,0);
    result=await db.query('select public.is_kakeibo_owner() as allowed'); assert.equal(result.rows[0].allowed,false);
    await assert.rejects(db.query('select * from private.kakeibo_owner'));
    await db.exec('reset role; set role anon');
    await assert.rejects(db.query('select * from public.expenses'));
  } finally { await db.close(); }
});
