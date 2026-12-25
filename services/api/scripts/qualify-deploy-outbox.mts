// Disposable Unix socket only. Dependencies must already be installed locally.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseClient } from '@vibecore/database';
import { encryptJson, decryptJson } from '@vibecore/security';
import { PrismaApiStore } from '../src/prisma-store.ts';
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
