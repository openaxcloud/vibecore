import { createHash } from 'node:crypto';

export type AdmissionQuery = (sql: string, args: string[]) => Promise<{rows: {result: string}[]}>;
type Identity = { projectId: string; deploymentId: string };

// Canonicalize the JSON wire representation used by BullMQ and the worker.
function identity(data: Identity, wire: unknown) {
  const fingerprint = JSON.stringify(JSON.parse(JSON.stringify(wire)), (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
  return [data.deploymentId, data.projectId, createHash('sha256').update(fingerprint).digest('hex')];
}

export class DeployAdmission {
  constructor(private readonly query: AdmissionQuery) {}

  async prepare(tx: AdmissionQuery, job: Identity, encrypted: string) {
    const {rows} = await tx('SELECT admission_v1.prepare_deployment($1,$2,$3,$4) AS result', [...identity(job,job), encrypted]);
    if (rows[0]?.result !== 'accepted') {
      throw Object.assign(new Error('Deployment admission refused'), {statusCode:503, code:'DEPLOY_ADMISSION_CLOSED'});
    }
  }

  // A fair bounded scan survives a process restart and a lost broker reply.
  async reconcile(open: (ciphertext:string)=>Identity, send: (job:Identity)=>Promise<unknown>) {
    const {rows} = await this.query(`WITH batch AS (
      SELECT id FROM admission_v1.deployment WHERE outcome='pending' ORDER BY inspected NULLS FIRST,id
      LIMIT 32 FOR UPDATE SKIP LOCKED
    ) UPDATE admission_v1.deployment d SET inspected=clock_timestamp() FROM batch
      WHERE d.id=batch.id RETURNING json_build_array(d.id,d.project,d.fingerprint,d.envelope)::text AS result`,[]);
    const failures=[];
    for(const row of rows){
      try {
        const [id,project,fingerprint,envelope]=JSON.parse(row.result);
        const job=open(envelope);
        if(JSON.stringify(identity(job,job))!==JSON.stringify([id,project,fingerprint])) throw Error('Deployment envelope mismatch');
        await send(job);
      } catch {failures.push(row);}
    }
    if(failures.length) throw Error('Deployment redelivery unconfirmed');
  }

  async drive<T extends {status: string}>(data: Identity, wire: unknown, current: T, run: () => Promise<T>) {
    const args = identity(data,wire);
    const where = 'id=$1 AND project=$2 AND fingerprint=$3';
    const claim = current.status !== 'QUEUED' ? { rows: [] } : await this.query(`UPDATE admission_v1.deployment SET outcome='running' WHERE ${where} AND outcome='pending' RETURNING outcome AS result`, args);
    if (!claim.rows.length) {
      const stored = await this.query(`SELECT outcome AS result FROM admission_v1.deployment WHERE ${where}`,args);
      if (['READY','FAILED','CANCELED'].includes(current.status) && stored.rows[0]?.result === current.status) return current;
      throw new Error('DEPLOY_ADMISSION_UNCONFIRMED');
    }
    const result = await run();
    if (!['READY','FAILED','CANCELED'].includes(result.status)) throw new Error('DEPLOY_ADMISSION_UNCONFIRMED');
    const recorded = await this.query(`UPDATE admission_v1.deployment SET outcome=$4,envelope=NULL WHERE ${where} AND outcome='running' RETURNING outcome AS result`,[...args,result.status]);
    if (!recorded.rows.length) throw new Error('DEPLOY_ADMISSION_UNCONFIRMED');
    return result;
  }
}
