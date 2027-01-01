// Banc autonome de transitions. Une instance par tour et par carnet fictif.
{
  type State = 'queued' | 'running' | 'finalizing' | 'cancel_requested' | 'cancelled'
    | 'reconciliation_required' | 'conflict' | 'succeeded';
  type Entry = Readonly<{ seq: number; value: string }>;
  type Receipt = Readonly<{ revision: number; title: string; body: string }>;
  type Demand = Readonly<{ key: string; base: number; variant: string }>;
  type Lease = Readonly<{ epoch: number; until: number }>;

  class Clock {
    #tick = 0;

    now() { return this.#tick; }

    advance() { this.#tick++; }
  }

  class InertGenerator {
    #calls = 0;
    #aborts = 0;

    calls() { return this.#calls; }
    aborts() { return this.#aborts; }

    start() {
      this.#calls++;
      return Object.freeze(['Carnet', 'Une page blanche.']);
    }

    abort() { this.#aborts++; }
  }

  class MemoryTurn {
    #clock: Clock;
    #generator: InertGenerator;
    #request: Demand;
    #state: State = 'queued';
    #events: Entry[] = [];
    #lease: Lease | undefined;
    #epoch = 0;
    #intent = false;
    #stopRecorded = false;
    #texts: readonly string[] = [];
    #count = 0;
    #revision = 0;
    #receipt: Receipt | undefined;
    #writes = 0;

    constructor(clock: Clock, generator: InertGenerator, request: Demand) {
      this.#clock = clock;
      this.#generator = generator;
      this.#request = Object.freeze({ ...request });
      this.#append('queued');
    }

    state() { return this.#state; }
    revision() { return this.#revision; }
    writes() { return this.#writes; }

    // Intervention concurrente simulée, aucun accès à des fichiers.
    edit() { this.#revision++; }

    #append(value: string) {
      this.#events.push(Object.freeze({ seq: this.#events.length + 1, value }));
    }

    #move(next: State) {
      this.#state = next;
      this.#append(next);
    }

    matches(request: Demand) {
      return this.#request.key === request.key && this.#request.base === request.base
        && this.#request.variant === request.variant;
    }

    reader(after: number) {
      if (!Number.isSafeInteger(after) || after < 0 || after > this.#events.length) {
        throw new RangeError('cursor');
      }
      let cursor = after;
      let closed = false;
      return {
        close: () => { closed = true; },
        cursor: () => cursor,
        read: () => {
          if (closed) return [];
          const page = this.#events.slice(cursor);
          cursor += page.length;
          return page;
        },
      };
    }

    #owns(lease: Lease) {
      return this.#lease === lease && this.#clock.now() < lease.until;
    }

    claim() {
      if (this.#lease && this.#owns(this.#lease)) return undefined;
      if (this.#state === 'running' && this.#intent) {
        this.#move('reconciliation_required');
        return undefined;
      }
      if (!['queued', 'running', 'finalizing'].includes(this.#state)) return undefined;
      if (this.#state !== 'finalizing') this.#move('running');
      this.#lease = Object.freeze({ epoch: ++this.#epoch, until: this.#clock.now() + 1 });
      return this.#lease;
    }

    begin(lease: Lease) {
      if (!this.#owns(lease) || this.#state !== 'running' || this.#intent) return false;
      this.#intent = true;
      this.#texts = this.#generator.start();
      return true;
    }

    step(lease: Lease) {
      if (!this.#owns(lease) || this.#state !== 'running' || !this.#intent) return false;
      this.#append(this.#texts[this.#count++]);
      if (this.#count === 2) this.#move('finalizing');
      return true;
    }

    commit(lease: Lease) {
      if (this.#receipt) return this.#receipt;
      if (!this.#owns(lease) || this.#state !== 'finalizing') return undefined;
      if (this.#revision !== this.#request.base) {
        this.#move('conflict');
        return undefined;
      }
      this.#writes++;
      this.#receipt = Object.freeze({
        revision: ++this.#revision,
        title: this.#texts[0],
        body: this.#texts[1],
      });
      this.#move('succeeded');
      return this.#receipt;
    }

    stop() {
      if (this.#state === 'running' && this.#intent && this.#lease && !this.#owns(this.#lease)) {
        this.#move('reconciliation_required');
      }
      if (this.#state === 'reconciliation_required' && !this.#stopRecorded) {
        this.#stopRecorded = true;
        this.#append('stop_recorded');
      }
      if (this.#state === 'queued') this.#move('cancelled');
      if (this.#state === 'running' || this.#state === 'finalizing') {
        this.#move('cancel_requested');
        if (this.#intent && this.#count < 2) this.#generator.abort();
      }
      return this.#state;
    }

    // Seul le double inerte peut confirmer immédiatement après Stop.
    acknowledgeStop() {
      if (this.#state === 'cancel_requested') this.#move('cancelled');
      return this.#state;
    }
  }

  class MemoryRepository {
    #turn: MemoryTurn | undefined;
    clock = new Clock();
    generator = new InertGenerator();

    submit(request: Demand) {
      if (this.#turn && !this.#turn.matches(request)) throw new Error('conflict');
      this.#turn ??= new MemoryTurn(this.clock, this.generator, request);
      return this.#turn;
    }
  }

  // Tests synchrones. Chaque scénario dispose de son propre dépôt à une clé.
  const demand = { key: 'tour-1', base: 0, variant: 'carnet' };
  let passed = 0;

  function check(value: unknown): asserts value {
    if (!value) throw new Error('assertion au scénario ' + (passed + 1));
  }

  function test(name: string, run: () => void) {
    run();
    passed++;
    console.log('ok ' + passed + ' ' + name);
  }

  function running() {
    const repo = new MemoryRepository();
    const turn = repo.submit(demand);
    const lease = turn.claim();
    check(lease && turn.begin(lease));
    return { repo, turn, lease };
  }

  test('déconnexion sans lecteur puis reprise', () => {
    const { repo, turn, lease } = running();
    const first = turn.reader(0);
    check(turn.step(lease));
    check(first.read().map(e => e.value).join('|') === 'queued|running|Carnet');
    first.close();
    check(turn.state() === 'running' && turn.step(lease));
    const result = turn.commit(lease);
    check(result && result.title === 'Carnet' && result.body === 'Une page blanche.');
    check(first.read().length === 0 && repo.generator.aborts() === 0);
    const next = turn.reader(first.cursor());
    const events = next.read();
    check(events.map(e => e.seq).join() === '4,5,6');
    check(events.map(e => e.value).join('|') === 'Une page blanche.|finalizing|succeeded');
    check(next.read().length === 0 && turn.writes() === 1);
  });

  test('deux lecteurs indépendants', () => {
    const { turn, lease } = running();
    const a = turn.reader(0);
    const b = turn.reader(0);
    check(a.read().length === 2);
    a.close();
    check(turn.step(lease) && b.read().length === 3 && b.read().length === 0);
    check(turn.writes() === 0);
  });

  test('admission, prise et reçu uniques', () => {
    const { repo, turn, lease } = running();
    check(repo.submit({ ...demand }) === turn && !turn.claim() && !turn.begin(lease));
    let refused = false;
    try { repo.submit({ ...demand, variant: 'autre' }); }
    catch (error) { refused = error instanceof Error && error.message === 'conflict'; }
    check(refused && turn.step(lease) && turn.step(lease) && !turn.step(lease));
    const receipt = turn.commit(lease);
    check(receipt && repo.submit(demand).commit(lease) === receipt);
    check(turn.stop() === 'succeeded' && turn.writes() === 1 && turn.revision() === 1);
    check(repo.generator.calls() === 1 && turn.reader(0).read().length === 6);
  });

  test('Stop avant prise', () => {
    const repo = new MemoryRepository();
    const turn = repo.submit(demand);
    check(turn.stop() === 'cancelled' && !turn.claim() && repo.generator.calls() === 0);
  });

  test('Stop après reconnexion et répétition', () => {
    const { repo, turn, lease } = running();
    check(turn.step(lease));
    const reader = turn.reader(0);
    reader.read();
    reader.close();
    const next = repo.submit(demand).reader(reader.cursor());
    check(turn.stop() === 'cancel_requested' && turn.stop() === 'cancel_requested');
    check(!turn.step(lease) && !turn.commit(lease) && repo.generator.aborts() === 1);
    check(turn.acknowledgeStop() === 'cancelled' && turn.stop() === 'cancelled');
    check(next.read().map(e => e.value).join() === 'cancel_requested,cancelled');
    check(!turn.claim() && turn.writes() === 0);
  });

  test('Stop gagne avant le reçu', () => {
    const { turn, lease } = running();
    check(turn.step(lease) && turn.step(lease));
    check(turn.stop() === 'cancel_requested' && !turn.commit(lease));
    check(turn.acknowledgeStop() === 'cancelled' && turn.revision() === 0);
  });

  test('bail expiré avant intention', () => {
    const repo = new MemoryRepository();
    const turn = repo.submit(demand);
    const old = turn.claim();
    repo.clock.advance();
    const current = turn.claim();
    check(old && current && !turn.begin(old) && turn.begin(current));
    check(repo.generator.calls() === 1 && !turn.step(old));
  });

  test('issue incertaine après intention', () => {
    const { repo, turn, lease } = running();
    check(turn.step(lease));
    repo.clock.advance();
    check(!turn.step(lease) && !turn.claim() && !repo.submit(demand).claim());
    check(turn.state() === 'reconciliation_required' && !turn.commit(lease));
    check(repo.generator.calls() === 1 && turn.writes() === 0);
  });

  test('reprise du résultat complet sans régénérer', () => {
    const { repo, turn, lease } = running();
    check(turn.step(lease) && turn.step(lease));
    repo.clock.advance();
    const next = turn.claim();
    check(next && !turn.commit(lease) && !turn.begin(next) && turn.commit(next));
    check(repo.generator.calls() === 1 && turn.writes() === 1);
  });

  test('révision concurrente conservée', () => {
    const { turn, lease } = running();
    check(turn.step(lease) && turn.step(lease));
    turn.edit();
    check(!turn.commit(lease) && !turn.commit(lease) && !turn.claim());
    check(turn.state() === 'conflict' && turn.writes() === 0 && turn.revision() === 1);
  });

  test('Stop après expiration sans fausse confirmation', () => {
    const { repo, turn, lease } = running();
    repo.clock.advance();
    check(turn.stop() === 'reconciliation_required');
    check(turn.stop() === 'reconciliation_required' && !turn.claim());
    check(turn.acknowledgeStop() === 'reconciliation_required' && !turn.step(lease));
    check(turn.reader(2).read().map(e => e.value).join() === 'reconciliation_required,stop_recorded');
    check(repo.generator.calls() === 1 && turn.writes() === 0);
  });

  check(passed === 11);
}
