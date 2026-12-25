import { createHash } from 'node:crypto';

type Query = (sql: string, args: string[]) => Promise<{rows: {result: string}[]}>;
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
  constructor(private readonly query: Query) {}

  async enqueue(data: Identity, send: () => Promise<string>) {
    const {rows} = await this.query('SELECT admission_v1.accept_deployment($1,$2,$3) AS result', identity(data,data));
    const decision = rows[0]?.result;
    if (decision !== 'accepted' && decision !== 'existing') {
      throw new Error(decision === 'closed' ? 'DEPLOY_ADMISSION_CLOSED' : 'DEPLOY_ADMISSION_CONFLICT');
    }
    return send();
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
    const recorded = await this.query(`UPDATE admission_v1.deployment SET outcome=$4 WHERE ${where} AND outcome='running' RETURNING outcome AS result`,[...args,result.status]);
    if (!recorded.rows.length) throw new Error('DEPLOY_ADMISSION_UNCONFIRMED');
    return result;
  }
}
