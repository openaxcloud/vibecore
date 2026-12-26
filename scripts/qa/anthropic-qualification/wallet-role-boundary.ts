// A successful gateway call through the web LOGIN is a failure, even when the
// competing sessions, commercial checkpoint and all earlier CI gates pass.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { consumeQualificationTicket } from '../../../services/ai-gateway/src/qualification-messages';
import { openQualificationCiPostgres } from './ci-pg16';
import { openWalletRole } from './ci-wallet-roles';

async function verify() {
  const service = await openQualificationCiPostgres();
  const roles: Awaited<ReturnType<typeof openWalletRole>>[] = [];
  const enroll = async (grants: string[]) => {
    const login = await openWalletRole(service.fixture, service.schema, grants);
    roles.push(login);
    return login.client;
  };
  try {
    for (const file of ['001-enrollment', '002-bound-send', '003-bound-usage']) {
      await service.db.exec(await readFile('scripts/qa/anthropic-qualification/' + file + '.sql', 'utf8'));
    }
    const read = 'SELECT ON qualification_envelope,qualification_member';
    const issuer = await enroll([read, 'UPDATE(permit_hash,permit_expires,canceled_unsent) ON qualification_envelope']);
    const gateway = await enroll([read, 'UPDATE(ticket_digest) ON qualification_envelope']);
    // Actual chat handler both mints the dispatch ticket and records terminal usage via q.db.
    const web = await enroll([
      read,
      'UPDATE(pending,ticket_digest,body_digest,ticket_until,committed,calls,turns,usage_input,usage_output,measured_microusd) ON qualification_envelope',
    ]);
    const settlement = await enroll(['SELECT ON qualification_envelope']);
    assert.equal(new Set(roles.map((r) => r.role)).size, 4);
    assert.equal(new Set(roles.map((r) => r.pid)).size, 4);
    await service.db.exec(`INSERT INTO qualification_member VALUES ('a','o','p');
      INSERT INTO qualification_envelope(account,organization,project,run,expires,tariff,cap)
      VALUES ('a','o','p','r',now()+interval '1 hour','haiku45-standard-usd-v1',240960)`);
    const proof = {
      account: 'a',
      organization: 'o',
      project: 'p',
      run: 'r',
      slot: 's',
      ticket: 'fixture-ticket',
      wire: 'fixture-body',
    };
    const digest = (value: string) => createHash('sha256').update(value).digest('hex');
    assert.equal(
      (await issuer.query("UPDATE qualification_envelope SET permit_hash=repeat('a',64),permit_expires=expires"))
        .rowCount,
      1,
    );
    const mint = () =>
      web.query("UPDATE qualification_envelope SET pending='s',ticket_digest=$1,body_digest=$2,ticket_until=expires", [
        digest(proof.ticket),
        digest(proof.wire),
      ]);
    assert.equal((await mint()).rowCount, 1);
    assert.equal(await consumeQualificationTicket(gateway, proof), true);
    assert.equal(await consumeQualificationTicket(gateway, proof), false);
    assert.equal(
      (
        await web.query(
          "UPDATE qualification_envelope SET pending=NULL, calls=ARRAY['s'],usage_input=1,usage_output=1,measured_microusd=6",
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (await settlement.query('SELECT measured_microusd FROM qualification_envelope')).rows[0].measured_microusd,
      6,
    );
    for (const client of [issuer, gateway, settlement]) {
      await assert.rejects(client.query('UPDATE qualification_envelope SET usage_input=1'), { code: '42501' });
    }
    await assert.rejects(web.query('UPDATE qualification_envelope SET permit_hash=NULL'), { code: '42501' });
    assert.equal((await mint()).rowCount, 1);
    try {
      assert.equal(await consumeQualificationTicket(web, proof), false, 'QUALIFICATION_WEB_CAN_CONSUME_GATEWAY_TICKET');
    } catch (error) {
      if ((error as { code?: string }).code !== '42501') throw error;
    }
    assert.equal(
      await consumeQualificationTicket(gateway, proof),
      true,
      'positive control for the same pending ticket',
    );
  } finally {
    await Promise.all(roles.map((r) => r.client.end()));
    await service.db.close();
  }
}
verify()
  .then(() => console.log('QUALIFICATION_ROLE_MATRIX_VERIFIED'))
  .catch((error) => {
    console.error(
      error instanceof assert.AssertionError && error.message.includes('QUALIFICATION_WEB_CAN_CONSUME_GATEWAY_TICKET')
        ? 'QUALIFICATION_WEB_CAN_CONSUME_GATEWAY_TICKET'
        : 'QUALIFICATION_ROLE_GATE_FAILED',
    );
    process.exitCode = 1;
  });
