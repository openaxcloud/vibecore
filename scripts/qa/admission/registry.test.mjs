import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { accept, transition, dispatch, claim, finish, registryQuiet } from './registry.mjs';

const { PGlite } = await import(process.env.LOCAL_PGLITE_MODULE || '@electric-sql/pglite');
test('durable admission and ambiguous queue acknowledgement across restart', async () => {
  const dir = await mkdtemp(join(tmpdir(),'admission-'));
  let db = new PGlite(dir);
  try {
    await db.exec(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
    const request = { id: randomUUID(), scope: randomUUID(), revision: randomUUID(), kind:'generation' };
    const second = { ...request, id: randomUUID(), kind:'queue' };
    assert.equal(await accept(db, request),'accepted');
    assert.equal(await accept(db, second),'accepted');
    assert.equal(await transition(db,0,false),true);
    assert.equal(await transition(db,0,true),false);
    assert.equal(await transition(db,1,true),false);
    assert.equal(await accept(db,{...request,id:randomUUID()}),'closed');
    assert.equal(await accept(db,request),'existing');
    assert.equal(await accept(db,{...request,scope:randomUUID()}),'conflict');
    const deliveries=[];
    const queue={async add(_name,data,{jobId}) { assert.equal(jobId,data.id); deliveries.push(data.id); }};
    await assert.rejects(dispatch(db,{async add(...args){await queue.add(...args);throw Error('lost reply');}},request.id));
    await db.close();
    db = new PGlite(dir);
    await dispatch(db,queue,request.id);
    assert.equal(deliveries.length,2);
    const claims=await Promise.all(deliveries.map(id=>claim(db,id)));
    assert.equal(claims.filter(Boolean).length,1);
    assert.equal(claims.find(Boolean).revision, request.revision);
    assert.equal(await registryQuiet(db),false);
    await finish(db,request.id);
    assert.equal(await claim(db,request.id),undefined);
    assert.equal(await registryQuiet(db),false);
    assert.equal((await claim(db,second.id)).kind,'queue');
    await finish(db,second.id);
    assert.equal(await registryQuiet(db),true);
    assert.equal(await transition(db,1,true),true);
    assert.equal(await accept(db,{...request,id:randomUUID()}),'accepted');
  } finally {await db.close();await rm(dir,{recursive:true,force:true});}
});
