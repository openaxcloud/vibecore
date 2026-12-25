// db.query uses PostgreSQL positional parameters. Scope and revision identify
// an already authorized immutable request; the queue contains only its UUID.
export async function accept(db, { id, kind, scope, revision }) {
  const { rows } = await db.query('SELECT admission_v1.accept($1,$2,$3,$4) AS result', [id, kind, scope, revision]);
  return rows[0].result;
}

export async function transition(db, epoch, accepting) {
  const { rows } = await db.query(
    `UPDATE admission_v1.gate SET accepting=$2, epoch=epoch+1
     WHERE singleton AND epoch=$1 AND accepting<>$2
       AND (NOT $2 OR NOT EXISTS (SELECT FROM admission_v1.operation WHERE state <> 'finished'))
     RETURNING epoch`,
    [epoch, accepting],
  );
  return rows.length === 1;
}

// Pending rows remain replayable even if the producer lost Redis's reply.
// A delayed duplicate delivery after Redis evicts its job must still claim SQL.
export async function dispatch(db, queue, id) {
  const { rows } = await db.query("SELECT id FROM admission_v1.operation WHERE id=$1 AND state='pending'", [id]);
  if (rows.length) await queue.add('admitted-operation', { id }, { jobId: id });
}

export async function claim(db, id) {
  const { rows } = await db.query(
    "UPDATE admission_v1.operation SET state='running' WHERE id=$1 AND state='pending' RETURNING kind,scope,revision",
    [id],
  );
  return rows[0];
}

// Called by the executor only after a confirmed effect. An ambiguous effect
// stays running and blocks quiescence until reconciled.
export async function finish(db, id) {
  await db.query("UPDATE admission_v1.operation SET state='finished' WHERE id=$1 AND state='running'", [id]);
}

export async function registryQuiet(db) {
  const { rows } = await db.query(`SELECT NOT accepting AND NOT EXISTS
    (SELECT FROM admission_v1.operation WHERE state <> 'finished') AS quiet FROM admission_v1.gate WHERE singleton`);
  return rows[0]?.quiet === true;
}
