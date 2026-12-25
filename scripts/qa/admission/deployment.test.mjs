import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DeployAdmission } from '../../../services/api/src/deploy-admission.ts';
const { PGlite } = await import(process.env.LOCAL_PGLITE_MODULE || '@electric-sql/pglite');
test('deployment enqueue, ambiguous delivery, duplicate workers and durable result', async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL('../../../services/api/sql/deploy-admission.local.sql',import.meta.url),'utf8'));
    const replica = () => new DeployAdmission((s,a)=>db.query(s,a));
    const job = {projectId:'p',deploymentId:'d',buildInput:{provider:'static'}};
    await assert.rejects(replica().enqueue(job, async()=>{throw Error('lost acknowledgement');}),/lost acknowledgement/);
    await db.exec('UPDATE admission_v1.gate SET accepting=false,epoch=epoch+1');
    await assert.rejects(replica().enqueue({...job,deploymentId:'d2'},()=>assert.fail()),/CLOSED/);
    await assert.rejects(replica().enqueue({...job,projectId:'q'},()=>assert.fail()),/CONFLICT/);
    assert.equal(await replica().enqueue(job,async()=>'deploy.build-d'),'deploy.build-d');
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
    await replica().enqueue(next,async()=>'deploy.build-d3');
    await assert.rejects(replica().drive(next,next,{status:'QUEUED'},async()=>{throw Error('interrupted');}),/interrupted/);
    await assert.rejects(replica().drive(next,next,{status:'FAILED'},()=>assert.fail()),/UNCONFIRMED/);
  } finally {await db.close();}
});
