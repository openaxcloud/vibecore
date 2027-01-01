import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DatabaseStudio } from '~/components/database/DatabaseStudio';

const state = vi.hoisted(() => ({
  lang: 'fr',
  index: 0,
  schema: { state: 'idle' },
  grid: { state: 'idle', data: {} as object },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: state.lang } }) }));
vi.mock('react-router', () => ({
  useFetcher: () => [{ state: 'idle', data: {} }, state.schema, state.grid][state.index++ % 3],
}));
vi.mock('~/components/database/tables-du-schema', () => ({
  tablesDuSchema: () => [{ nom: 'demo' }],
  colonnesDuSchema: () => new Map(),
}));
vi.mock('~/components/database/sql-grid', () => ({ columnLookupKey: () => 'demo' }));
vi.mock('~/components/database/query-history', () => ({ readQueryHistory: () => [] }));
vi.mock('~/components/database/QueryHistoryControl', () => ({ QueryHistoryControl: () => null }));
vi.mock('~/components/database/CreateTableForm', () => ({ CreateTableForm: () => null }));
vi.mock('~/components/database/InsertRowForm', () => ({ InsertRowForm: () => null }));
vi.mock('~/components/ui/Dialog', () => ({ ConfirmationDialog: () => null }));
vi.mock('~/components/ui/Popover', () => ({ default: () => null }));
vi.mock('~/components/ui/EmptyState', () => ({ EmptyState: ({ title }: { title: string }) => <span>{title}</span> }));
afterEach(cleanup);

const rows = Array.from({ length: 51 }, (_, i) => ['demo-' + (i + 1), null, { n: i }]);
const page = (offset: number) => ({ columns: ['item', 'blank', 'detail'], rows: rows.slice(offset, offset + 50) });

for (const lang of ['fr', 'en']) {
  const fr = lang === 'fr';

  function mount() {
    state.lang = lang;
    state.index = 0;
    state.schema.state = 'idle';
    state.grid = { state: 'idle', data: { ok: true, result: page(0) } };

    const view = () => <DatabaseStudio projectId="demo" />;
    const ui = render(view());
    fireEvent.click(ui.getByTestId('studio-table'));

    const grid = ui.container.querySelector('.bolt-database-studio-results')!;
    const button = (suffix: string) => ui.getByTestId('studio-page-' + suffix) as HTMLButtonElement;

    return { ui, grid, prev: button('precedente'), next: button('suivante'), update: () => ui.rerender(view()) };
  }
  it(lang + ' pagination', () => {
    const { ui, grid, prev, next, update } = mount();
    expect(Array.from(grid.querySelectorAll('th'), (n) => n.textContent)).toEqual(page(0).columns);
    expect(grid.querySelectorAll('tbody tr')).toHaveLength(50);
    expect(grid.querySelector('tbody tr')?.textContent).toBe('demo-1∅{"n":0}');
    expect(prev.textContent).toBe(fr ? 'Lignes précédentes' : 'Previous rows');
    expect(next.textContent).toBe(fr ? 'Lignes suivantes' : 'Next rows');
    expect([prev.disabled, next.disabled]).toEqual([true, false]);
    fireEvent.click(next);
    state.grid.data = { ok: true, result: page(50) };
    update();
    ui.getByText('50 / 50');
    expect(grid.querySelectorAll('tbody tr')).toHaveLength(1);
    ui.getByText('demo-51');
    expect([prev.disabled, next.disabled]).toEqual([false, true]);
    fireEvent.click(prev);
    state.grid.data = { ok: true, result: page(0) };
    update();
    ui.getByText('50 / 0');
    ui.getByText('demo-1');
  });
  it(lang + ' schema', () => {
    const { ui, grid, update } = mount();
    state.schema.state = 'loading';
    update();
    ui.getByText(fr ? 'Chargement du schéma…' : 'Loading schema…');
    expect(grid.querySelectorAll('tbody tr')).toHaveLength(50);
  });
  it(lang + ' refresh: characterize hidden rows', () => {
    const { ui, grid, next, prev, update } = mount();
    fireEvent.click(next);
    state.grid.data = { ok: true, result: page(50) };
    update();
    ui.getByText('demo-51');
    state.grid.state = 'loading';
    update();
    expect(grid.getAttribute('aria-busy')).toBe('true');
    expect(grid.querySelector('[role=status]')?.textContent).toBe(fr ? 'Exécution de la requête…' : 'Running query…');
    expect(grid.querySelectorAll('tbody tr')).toHaveLength(0);
    expect([prev.disabled, next.disabled]).toEqual([true, true]);
    state.grid.state = 'idle';
    update();
    ui.getByText('demo-51');
  });
  it(lang + ' error', () => {
    const { ui, grid, next, update } = mount();
    state.grid.state = 'loading';
    update();
    state.grid = { state: 'idle', data: { ok: false, error: 'demo-error', result: page(0) } };
    update();
    expect(grid.querySelector('[role=alert]')?.textContent).toBe(
      fr ? 'Échec de la requêteImpossible d’exécuter la requête.' : 'Query failedThe query could not be completed.',
    );
    expect(grid.querySelector('table,[role=status]')).toBeNull();
    expect(ui.queryByText(fr ? 'Exporter en CSV' : 'Export CSV')).toBeNull();
    expect(next.disabled).toBe(true);
  });
}
