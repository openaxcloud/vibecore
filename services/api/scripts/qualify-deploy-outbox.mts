// Disposable Unix socket only. Dependencies must already be installed locally.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseClient } from '@vibecore/database';
import { encryptJson, decryptJson } from '@vibecore/security';
import { PrismaApiStore } from '../src/prisma-store.ts';
import { buildApiApp } from '../src/app.ts';
import { DeployAdmission } from '../src/deploy-admission.ts';

const {PGlite}=await import(process.env.LOCAL_PGLITE_MODULE!);
const {PGLiteSocketServer}=await import(process.env.LOCAL_PGLITE_SOCKET_MODULE!);
const dir=await mkdtemp(join(tmpdir(),'deploy-outbox-'));
const db=await PGlite.create(join(dir,'db'));
const socket=new PGLiteSocketServer({db,path:join(dir,'.s.PGSQL.5432')});
process.env.DATABASE_URL='postgresql://postgres@localhost/postgres?host='+encodeURIComponent(dir);
const prisma=createDatabaseClient({poolMax:1});
try {
  const base='packages/database/prisma/migrations';
  for(const name of (await readdir(base)).filter(n=>/^\d/.test(n)).sort()){
    const sql=await readFile(join(base,name,'migration.sql'),'utf8');
    if(!sql.includes('"AgentMemory"')) await db.exec(sql);
  }
  await db.exec(await readFile('services/api/sql/deploy-admission.local.sql','utf8'));
  await socket.start();
  const store=new PrismaApiStore(prisma);
  const admission=new DeployAdmission(async(s,args)=>({rows:await prisma.$queryRawUnsafe(s,...args)}));
  const org=await prisma.organization.create({data:{name:'fixture',slug:'fixture'}});
  const project=await store.createProject({organizationId:org.id,name:'fixture',slug:'fixture'});
  const save=()=>store.createAdmittedDeployment({projectId:project.id,provider:'static'},async(id,tx)=>{
    const job={deploymentId:id,projectId:project.id,buildInput:{provider:'static'}};
    await admission.prepare(tx,job,encryptJson(job,'local-qualification'));
  });
  process.env.VC_QUALIFY_GENERATION_ADMISSION='1';
  process.env.INTERNAL_API_SHARED_SECRET='synthetic-local-admission';
  process.env.OAUTH_STATE_SECRET='synthetic-local-session';
  process.env.ENCRYPTION_SECRET='synthetic-local-encryption';
  const appOptions={store,emailProvider:{async send() {}}};
  const firstApi=await buildApiApp(appOptions);
  const secondApi=await buildApiApp(appOptions);
  try {
    const registered=await firstApi.inject({method:'POST',url:'/auth/register',payload:{
      email:'qualification@example.invalid',password:'synthetic-local-pass',name:'Fixture',organizationName:'Fixture QA'}});
    assert.equal(registered.statusCode,201);
    const owner=registered.json();
    const headers={authorization:'Bearer '+owner.token,'x-vibecore-internal':process.env.INTERNAL_API_SHARED_SECRET};
    const scopedProject=await store.createProject({organizationId:owner.organization.id,name:'Turn fixture',slug:'turn-fixture'});
    const path='/projects/'+scopedProject.id+'/ai/conversations';
    const created=await firstApi.inject({method:'POST',url:path,headers,payload:{title:'Fixture'}});
    assert.equal(created.statusCode,201);
    const url=path+'/'+created.json().conversation.id+'/admission';
    const body={replica:crypto.randomUUID(),clientMessageId:'fixture-turn',fingerprint:'a'.repeat(64)};
    const post=async (instance:typeof firstApi,payload:object)=>{
      const response=await instance.inject({method:'POST',url,headers,payload});
      assert.equal(response.statusCode,200);
      return response.json().decision;
    };
    assert.equal(await post(firstApi,body),'accepted');
    assert.equal(await post(secondApi,body),'existing');
    assert.equal(await post(secondApi,{...body,fingerprint:'b'.repeat(64)}),'conflict');
    const effect={...body,effect:{sequence:1,kind:'tool-dispatch'}};
    assert.equal(await post(secondApi,effect),'recorded');
    assert.equal(await post(firstApi,effect),'unknown');
    assert.equal((await db.query('select count(*)::int as n from admission_v1.generation_effect')).rows[0].n,1);
    const metric = async (dispatch:string) => secondApi.inject({method:'POST',url:'/projects/'+scopedProject.id+'/ai/provider-metric',
      headers:{...headers,'x-vc-effect-dispatch':dispatch},payload:{provider:'fixture',latencyMs:1}});
    const registerMetric = async (sequence:number) => {
      const reply=await firstApi.inject({method:'POST',url,headers,payload:{...body,effect:{sequence,kind:'provider-metric'}}});
      assert.equal(reply.json().decision,'recorded');
      return reply.json().dispatch;
    };
    const failedDispatch=await registerMetric(2);
    await db.exec("ALTER TABLE \"ProviderRequestMetric\" ADD CONSTRAINT fixture_rejection CHECK(provider <> 'fixture')");
    assert.equal((await metric(failedDispatch)).statusCode,500);
    assert.equal((await db.query('select count(*)::int as n from admission_v1.effect_ack')).rows[0].n,0);
    await db.exec('ALTER TABLE "ProviderRequestMetric" DROP CONSTRAINT fixture_rejection');
    const dispatch=await registerMetric(3);
    assert.equal((await metric(dispatch)).statusCode,200);
    assert.equal((await metric(dispatch)).statusCode,409);
    assert.equal(await prisma.providerRequestMetric.count({where:{id:dispatch}}),1);
    assert.equal((await db.query('select count(*)::int as n from admission_v1.effect_ack')).rows[0].n,1);
    console.log('PASS metric and receipt committed together; failed metric leaves no receipt; duplicate refused');
    console.log('PASS two Fastify instances on one Prisma/PGlite connection: accepted, duplicate, conflict, unique effect');
  } finally {
    await firstApi.close();
    await secondApi.close();
  }
  const first=await save();
  await prisma.$executeRawUnsafe('UPDATE admission_v1.gate SET accepting=false,epoch=epoch+1');
  await assert.rejects(save(),e=>(e as {code:string}).code==='DEPLOY_ADMISSION_CLOSED');
  assert.equal(await prisma.deployment.count(),1);
  const ids=[];
  await admission.reconcile(s=>decryptJson(s,'local-qualification'),async job=>{ids.push(job.deploymentId);});
  assert.deepEqual(ids,[first.id]);
  console.log('PASS PrismaApiStore: closed create rolled back; encrypted outbox reconstructed accepted deployment');
} finally {
  await prisma.$disconnect();await socket.stop();await db.close();await rm(dir,{recursive:true,force:true});
}
