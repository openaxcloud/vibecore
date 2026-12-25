import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { DeployAdmission } from '../../../services/api/src/deploy-admission.ts';
const { PGlite } = await import(process.env.LOCAL_PGLITE_MODULE || '@electric-sql/pglite');
test('deployment enqueue, ambiguous delivery, duplicate workers and durable result', async () => {
  const dir = await mkdtemp('/tmp/deploy-outbox-');
  let db = new PGlite(dir);
  try {
    await db.exec(await readFile(new URL('../../../services/api/sql/deploy-admission.local.sql',import.meta.url),'utf8'));
    const replica = () => new DeployAdmission((s,a)=>db.query(s,a));
    const job = {projectId:'p',deploymentId:'d',buildInput:{provider:'static'}};
    await db.exec('CREATE TABLE test_deployment(id text PRIMARY KEY)');
    const create = data => db.transaction(async tx => {
      await tx.query('insert into test_deployment values ($1)', [data.deploymentId]);
      await replica().prepare((s,a)=>tx.query(s,a),data,JSON.stringify(data));
    });
    await create(job);
    await db.exec('UPDATE admission_v1.gate SET accepting=false,epoch=epoch+1');
    await assert.rejects(create({...job,deploymentId:'d2'}),e=>e.code==='DEPLOY_ADMISSION_CLOSED');
    assert.deepEqual((await db.query('select id from test_deployment')).rows,[{id:'d'}]);
    const deliveries=[];
    await assert.rejects(replica().reconcile(JSON.parse, async data=>{deliveries.push(data);throw Error('lost reply');}),/unconfirmed/);
    await db.close();
    db = new PGlite(dir);
    await replica().reconcile(JSON.parse,async data=>deliveries.push(data));
    assert.deepEqual(deliveries,[job,job]);
    await assert.rejects(db.exec('UPDATE admission_v1.gate SET accepting=true'),/NOT_QUIET/);
    let effects=0;
    const consume=()=>replica().drive(job,job,{status:'QUEUED'},async()=>{effects++;return {status:'READY'};});
    const outcomes=await Promise.allSettled([consume(),consume()]);
    assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1);
    assert.equal(effects,1);
    assert.deepEqual(await replica().drive(job,job,{status:'READY'},()=>assert.fail()),{status:'READY'});
    assert.equal((await db.query('select quiet from admission_v1.deploy_quiet')).rows[0].quiet,true);
    await db.exec('UPDATE admission_v1.gate SET accepting=true');
    const next={...job,deploymentId:'d3'};
    await create(next);
    await assert.rejects(replica().drive(next,next,{status:'QUEUED'},async()=>{throw Error('interrupted');}),/interrupted/);
    await assert.rejects(replica().drive(next,next,{status:'FAILED'},()=>assert.fail()),/UNCONFIRMED/);
    const rollback=await readFile(new URL('../../../services/api/sql/deploy-admission.rollback.local.sql',import.meta.url),'utf8');
    await db.exec('UPDATE admission_v1.gate SET accepting=false');
    await assert.rejects(db.exec(rollback), /ROLLBACK_REQUIRES/);
    await db.exec('ROLLBACK');
    assert.equal((await db.query('select quiet from admission_v1.deploy_quiet')).rows[0].quiet,false);
  } finally {await db.close();await rm(dir,{recursive:true,force:true});}
});

test('qualified rollback removes only a closed and quiet local registry', async()=>{
  const db=new PGlite();
  try {
    for (const filename of ['deploy-admission.local.sql','deploy-admission.rollback.local.sql']) {
      if(filename.includes('rollback')) await db.exec('UPDATE admission_v1.gate SET accepting=false');
      await db.exec(await readFile(new URL('../../../services/api/sql/'+filename,import.meta.url),'utf8'));
    }
    assert.equal((await db.query("select to_regnamespace('admission_v1') as present")).rows[0].present,null);
  } finally {await db.close();}
});
