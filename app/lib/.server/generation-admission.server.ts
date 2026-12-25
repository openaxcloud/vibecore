/*
 * Injected only by a trusted server bootstrap. A client-supplied operation ID
 * alone cannot authorize, settle, or replay a turn.
 */
type Turn = { id: string; scope: string; revision: string };
type TurnInput = { projectId?: string; conversationId?: string; clientMessageId?: string };
type Rows = { rows: { decision: string }[] };

export class GenerationAdmission {
  constructor(
    private readonly _resolve: (request: Request, input: TurnInput) => Promise<Turn | undefined>,
    private readonly _query: (sql: string, args: string[]) => Promise<Rows>,

    /*
     * Must verify all work, including detached writes, against server evidence.
     * Without an authoritative verifier the operation remains outstanding.
     */
    private readonly _effectsSettled?: (turn: Turn) => Promise<boolean>,
  ) {}

  async begin(request: Request, input: TurnInput) {
    const turn = await this._resolve(request, input);

    if (!turn) {
      return { code: 'GENERATION_SCOPE_UNCONFIRMED' } as const;
    }

    const args = [turn.id, turn.scope, turn.revision];
    const { rows } = await this._query("SELECT admission_v1.accept($1,'generation',$2,$3) AS decision", args);

    if (rows[0]?.decision !== 'accepted') {
      return {
        code: rows[0]?.decision === 'closed' ? 'GENERATION_ADMISSION_CLOSED' : 'GENERATION_ALREADY_OR_UNCONFIRMED',
      } as const;
    }

    const match = "id=$1 AND kind='generation' AND scope=$2 AND revision=$3";

    const claim = await this._query(
      `UPDATE admission_v1.operation SET state='running' WHERE ${match} AND state='pending' RETURNING state AS decision`,
      args,
    );

    if (claim.rows.length !== 1) {
      return { code: 'GENERATION_ALREADY_OR_UNCONFIRMED' } as const;
    }

    return {
      afterTerminal: async () => {
        if (await this._effectsSettled?.(turn)) {
          await this._query(
            `UPDATE admission_v1.operation SET state='finished' WHERE ${match} AND state='running' RETURNING state AS decision`,
            args,
          );
        }
      },
    } as const;
  }
}
