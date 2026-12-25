// Disposable Unix socket only. Dependencies must already be installed locally.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseClient } from '@vibecore/database';
import { encryptJson, decryptJson } from '@vibecore/security';
import { PrismaApiStore } from '../src/prisma-store.ts';
import { buildApiApp } from '../src/app.ts';
import { AgentMemoryService,PostgresAgentMemoryRepository } from '../src/agent-memory.ts';
import { buildWorkspaceAgentApp } from '../../workspace-agent/src/app.ts';
import { signAgentToken } from '@vibecore/workspace-sdk';
import { acknowledgeWorkspaceFile, registerWorkspaceFile } from '../src/workspace-file-ack.ts';
import { recordQueueObservation } from '../src/queue-freeze-observation.ts';
import { DeployAdmission } from '../src/deploy-admission.ts';

const {PGlite}=await import(process.env.LOCAL_PGLITE_MODULE!);
const {PGLiteSocketServer}=await import(process.env.LOCAL_PGLITE_SOCKET_MODULE!);
const dir=await mkdtemp(join(tmpdir(),'deploy-outbox-'));
const {vector}=await import(new URL('./vector/index.js','file://'+process.env.LOCAL_PGLITE_MODULE).href);
const db=await PGlite.create(join(dir,'db'),{extensions:{vector}});
const socket=new PGLiteSocketServer({db,path:join(dir,'.s.PGSQL.5432')});
process.env.DATABASE_URL='postgresql://postgres@localhost/postgres?host='+encodeURIComponent(dir);
const prisma=createDatabaseClient({poolMax:1});
try {
  const base='packages/database/prisma/migrations';
  for(const name of (await readdir(base)).filter(n=>/^\d/.test(n)).sort()){
    const sql=await readFile(join(base,name,'migration.sql'),'utf8');
    await db.exec(sql);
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
  let embeddings=0;
  const agentMemory=new AgentMemoryService(new PostgresAgentMemoryRepository(prisma),{model:'fixture',dimensions:1536,
    async embed(text:string){embeddings++;if(text.includes('broken fixture'))throw Error('SYNTHETIC_TOOL_FAILURE');return Array(1536).fill(0.5);}});
  const appOptions={store,agentMemory,emailProvider:{async send() {}}};
  const firstApi=await buildApiApp(appOptions);
  const secondApi=await buildApiApp(appOptions);
  let loseResponse=true;
  firstApi.addHook('onSend',async(request,_reply,payload)=>{
    if(loseResponse && request.method==='PUT' && request.url.endsWith('/transcript') && request.headers['x-test-interrupt']){
      loseResponse=false;throw Error('SYNTHETIC_AFTER_COMMIT');
    }
    return payload;
  });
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
    const msg=(content:string)=>({messages:[{clientId:'transcript-fixture',role:'assistant',content}]});
    const registerSnapshot=async (sequence:number,payload:ReturnType<typeof msg>)=>{
      const effect={sequence,kind:'transcript',transcript:{clientId:payload.messages[0].clientId,
        hash:createHash('sha256').update(JSON.stringify(payload)).digest('hex')}};
      const response=await firstApi.inject({method:'POST',url,headers,payload:{...body,effect}});
      assert.equal(response.json().decision,'recorded');
      return response.json().dispatch;
    };
    const put=(instance:typeof firstApi,dispatch:string,payload:ReturnType<typeof msg>)=>instance.inject({method:'PUT',
      url:path+'/'+created.json().conversation.id+'/transcript',headers:{...headers,'x-vc-effect-dispatch':dispatch},payload});
    const older=await registerSnapshot(4,msg('older but longer'));
    const latest=await registerSnapshot(5,msg('latest'));
    assert.equal((await put(firstApi,latest,msg('divergent'))).statusCode,409);
    // Discard the response; another API instance only has the durable outcome.
    const interrupted=await firstApi.inject({method:'PUT',url:path+'/'+created.json().conversation.id+'/transcript',
      headers:{...headers,'x-vc-effect-dispatch':latest,'x-test-interrupt':'true'},payload:msg('latest')});
    assert.equal(interrupted.statusCode,500);
    assert.equal(await prisma.aiMessage.count({where:{conversationId:created.json().conversation.id,content:'latest'}}),1);
    assert.equal((await db.query('select count(*)::int as n from admission_v1.effect_ack where kind=$1',['transcript'])).rows[0].n,1);
    assert.equal((await put(secondApi,latest,msg('latest'))).statusCode,409);
    assert.equal((await put(secondApi,older,msg('older but longer'))).statusCode,409);
    assert.equal(await prisma.aiMessage.count({where:{conversationId:created.json().conversation.id,content:'latest'}}),1);
    console.log('PASS transcript row and exact effect persisted together; lost response, mismatched bytes, duplicate and older delivery');
    let sequence=6;
    for (const content of ['broken fixture memory','stable fixture memory','stable fixture memory']) {
      const payload={content,projectId:scopedProject.id,scope:'project',source:'chat',force:true};
      const registered=await firstApi.inject({method:'POST',url,headers,payload:{...body,effect:{sequence:sequence++,kind:'agent-memory',
        transcript:{clientId:'agent-memory',hash:createHash('sha256').update(JSON.stringify(payload)).digest('hex')}}}});
      assert.equal(registered.json().decision,'recorded');
      const dispatch=registered.json().dispatch;
      const write=()=>secondApi.inject({method:'POST',url:'/agent-memory',headers:{...headers,'x-vc-effect-dispatch':dispatch},payload});
      const response=await write();
      assert.equal(response.statusCode,sequence===7 ? 500 : sequence===8 ? 201 : 200);
      assert.equal((await write()).statusCode,409);
      assert.equal(embeddings,sequence-6);
      assert.equal((await db.query('select count(*)::int as n from admission_v1.effect_ack where receipt=$1',[dispatch])).rows[0].n,sequence===7 ? 0 : 1);
    }
    const latePayload={projectId:scopedProject.id,scope:'project',content:'older fixture memory',force:true};
    const late=await firstApi.inject({method:'POST',url,headers,payload:{...body,effect:{sequence:9,kind:'agent-memory',transcript:{
      clientId:'agent-memory',hash:createHash('sha256').update(JSON.stringify(latePayload)).digest('hex')}}}});
    assert.equal(late.json().decision,'recorded');
    const latestPayload={...latePayload,content:'newest fixture memory'};
    const newest=await firstApi.inject({method:'POST',url,headers,payload:{...body,effect:{sequence:10,kind:'agent-memory',transcript:{
      clientId:'agent-memory',hash:createHash('sha256').update(JSON.stringify(latestPayload)).digest('hex')}}}});
    assert.equal(newest.json().decision,'recorded');
    const sendMemory=(dispatch:string,payload:object)=>secondApi.inject({method:'POST',url:'/agent-memory',headers:{...headers,'x-vc-effect-dispatch':dispatch},payload});
    assert.equal((await sendMemory(newest.json().dispatch,latestPayload)).statusCode,200);
    assert.equal((await sendMemory(late.json().dispatch,latePayload)).statusCode,409);
    assert.equal(embeddings,4);
    console.log('PASS real vector memory create and update; synthetic embedding error unacknowledged; duplicate does not call embedding');
    console.log('PASS metric and receipt committed together; failed metric leaves no receipt; duplicate refused');
    console.log('PASS two Fastify instances on one Prisma/PGlite connection: accepted, duplicate, conflict, unique effect');
  } finally {
    await firstApi.close();
    await secondApi.close();
  }
  // Only this synthetic workspace may project this project's manifest.
  const ws=await store.createWorkspace({projectId:project.id,name:'fixture',runtimeMode:'remote-kubernetes'});
  const dirRoot=join(dir,'workspace'),journal=join(dir,'journal');
  await mkdir(dirRoot);await mkdir(journal,{mode:0o700});
  const scopedState=(content:string)=>({files:{entries:[{path:'demo.txt',content,ecrit:true}]}});
  const b=await store.upsertProjectIdeState({projectId:project.id,state:scopedState('B')});
  const incarnation=crypto.randomUUID(), operation=crypto.randomUUID();
  const allowedOperations=new Set<string>([operation]);
  const restartAgent=()=>buildWorkspaceAgentApp({workspaceRoot:dirRoot,workspaceId:ws.id,tokenSecret:'fixture-secret',
    mutationJournal:{directory:journal,projectId:project.id,incarnation,async matchesManifest(i){
      if (!allowedOperations.has(i.operation) || i.incarnation!==incarnation || i.workspaceId!==ws.id) return false;
      const rows=await prisma.$queryRaw<{content:string;encoding:string|null}[]>`SELECT file->>'content' AS content,
        file->>'encoding' AS encoding FROM "Workspace" w JOIN "ProjectIdeState" s ON s."projectId"=w."projectId"
        CROSS JOIN LATERAL jsonb_array_elements(s.state->'files'->'entries') AS file
        WHERE w.id=${i.workspaceId} AND w."projectId"=${i.projectId} AND s.version::text=${i.revision}
        AND file->>'path'=${i.path} LIMIT 2`;
      return rows.length===1 && rows[0].encoding===null && typeof rows[0].content==='string'
        && createHash('sha256').update(rows[0].content).digest('hex')===i.after;
    }}});
  let agent=restartAgent();
  try {
    const payload={projectId:project.id,workspaceId:ws.id,incarnation,revision:String(b.version),operation,
      path:'demo.txt',before:null,content:'B',after:createHash('sha256').update('B').digest('hex')};
    const call=()=>agent.inject({method:'POST',url:'/internal/files/create-observed',headers:{
      authorization:'Bearer '+signAgentToken({secret:'fixture-secret',workspaceId:ws.id,expiresAt:Date.now()+60000})},payload});
    const {content,...identity}=payload;
    const turn=crypto.randomUUID();
    const scope=createHash('sha256').update(JSON.stringify(['project',project.id])).digest('hex').slice(0,32);
    await db.query('SELECT admission_v1.start_turn($1,$2,$3)',[turn,scope,crypto.randomUUID()]);
    assert.equal(await registerWorkspaceFile(prisma,turn,1,identity),true);
    const read=async (_i:typeof identity,challenge:string)=>{
      const r=await agent.inject({method:'POST',url:'/internal/files/read-observed',headers:{
        'x-vc-observation':challenge,authorization:'Bearer '+signAgentToken({secret:'fixture-secret',workspaceId:ws.id,expiresAt:Date.now()+60000})},payload});
      return r.json();
    };
    const ack=(observe=read)=>acknowledgeWorkspaceFile(prisma,operation,'fixture-secret',observe);
    assert.equal(await ack(),false);
    await assert.rejects(readFile(join(dirRoot,'demo.txt')), {code:'ENOENT'});
    assert.equal((await call()).statusCode,200);
    assert.equal(await readFile(join(dirRoot,'demo.txt'),'utf8'),'B');
    await agent.close();
    agent=restartAgent();
    await prisma.$disconnect();
    const captured=await read(identity,crypto.randomUUID());
    assert.equal(await ack(async()=>captured),false);
    assert.equal(await ack(),true);
    assert.equal(await ack(),false);
    // A second pending effect, and a genuine fresh B proof delayed until after C.
    const pending=crypto.randomUUID();
    const pendingIdentity={...identity,operation:pending,path:'second.txt'};
    const stateBC={files:{entries:[...scopedState('B').files.entries,{path:'second.txt',content:'B',ecrit:true}]}};
    const bc=await store.upsertProjectIdeState({projectId:project.id,state:stateBC,expectedVersion:b.version});
    pendingIdentity.revision=String(bc.version);
    allowedOperations.add(pending);
    assert.equal(await registerWorkspaceFile(prisma,turn,2,pendingIdentity),true);
    const req={method:'POST' as const,headers:{authorization:'Bearer '+signAgentToken({secret:'fixture-secret',workspaceId:ws.id,expiresAt:Date.now()+60000})},payload:{...pendingIdentity,content}};
    assert.equal((await agent.inject({...req,url:'/internal/files/create-observed'})).statusCode,200);
    const late=await acknowledgeWorkspaceFile(prisma,pending,'fixture-secret',async (_,challenge)=>{
      const observation=await agent.inject({...req,url:'/internal/files/read-observed',headers:{...req.headers,'x-vc-observation':challenge}});
      assert.equal(observation.statusCode,200);
      await store.upsertProjectIdeState({projectId:project.id,state:scopedState('C'),expectedVersion:bc.version});
      return observation.json();
    });
    assert.equal(late,false);
    assert.equal((await call()).statusCode,409);
    assert.equal(await readFile(join(dirRoot,'demo.txt'),'utf8'),'B');
    assert.equal(await ack(),false);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM admission_v1.effect_ack WHERE kind='workspace-file'")).rows[0].n,1);
    console.log('PASS authenticated inode readback, SQL manifest and unique effect ACK; stale challenge and missing receipt rejected');
    console.log('PASS agent creates B against stored project manifest; later manifest C refuses old receipt');
  } finally {await agent.close();}
  const first=await save();
  await prisma.$executeRawUnsafe('UPDATE admission_v1.gate SET accepting=false,epoch=epoch+1');
  await assert.rejects(save(),e=>(e as {code:string}).code==='DEPLOY_ADMISSION_CLOSED');
  const queues=['deploy-jobs','workspace-jobs','enterprise-jobs'].map(name=>({name,
    async getJobCounts(){return {waiting:0,active:0,delayed:Number(name==='workspace-jobs'),paused:Number(name==='deploy-jobs'),prioritized:0,'waiting-children':0};},
    async getJobSchedulersCount(){return 0;}
  }));
  await assert.rejects(recordQueueObservation(prisma,1n,queues.slice(1)),/INVENTORY/);
  await assert.rejects(recordQueueObservation(prisma,1n,[...queues.slice(0,2),{...queues[2],getJobSchedulersCount:async()=>NaN}]),/COUNTS/);
  assert.equal((await db.query('select count(*)::int as n from admission_v1.queue_observation')).rows[0].n,0);
  await recordQueueObservation(prisma,1n,queues);
  await assert.rejects(recordQueueObservation(prisma,1n,queues));
  assert.equal((await db.query('select count(*)::int as n from admission_v1.queue_observation')).rows[0].n,3);
  assert.deepEqual((await db.query('select * from admission_v1.queue_verdict')).rows,[{observed_empty:false,producer_fence_proven:false}]);
  console.log('PASS synthetic BullMQ counts persisted atomically, unknown and duplicate inventory refused');
  assert.equal(await prisma.deployment.count(),1);
  const ids=[];
  await admission.reconcile(s=>decryptJson(s,'local-qualification'),async job=>{ids.push(job.deploymentId);});
  assert.deepEqual(ids,[first.id]);
  console.log('PASS PrismaApiStore: closed create rolled back; encrypted outbox reconstructed accepted deployment');
} finally {
  await prisma.$disconnect();await socket.stop();await db.close();await rm(dir,{recursive:true,force:true});
}
