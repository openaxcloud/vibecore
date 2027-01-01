# Transition entre deux historiques de fichiers

Base dcbf7b5c824ef5cd105c82738a09d7cbdea78d90. Candidat b18fb67863afeef6c87bb1bb69bd8998b22ecf8a.
Les deux branches de correction et de preuve partent directement de la base.

React Profiler enregistre le texte du panneau à chaque commit du changement de a.txt vers b.txt, fermeture et réouverture incluses. Le test exige le libellé localisé et le texte gamma sur b.txt et refuse tout rendu de b.txt associé à alpha ou beta. Les libellés proviennent des catalogues du dépôt.

| Mode | Base FR et EN | Candidat FR et EN |
| --- | --- | --- |
| Texte | beta sous b.txt dans les deux langues | 2 réussites |
| Comparaison | −alpha +beta sous b.txt dans les deux langues | 2 réussites |

Le panneau rend immédiatement son état de chargement si le chemin actif diffère du chemin demandé. Aucun changement au stockage ou aux actions. Les traces ne mesurent pas la peinture dans un navigateur.

Sous Node 24.19.0 et Vitest 3.2.6, 17 tests avec assertions réussis sur le candidat, plus deux traces sans assertion. Le total inclut quatre transitions, cinq tests de différences de lignes et quatre contrôles par langue (libellés et comparaison, vide et erreur simulée, fermeture explicite, changement stabilisé). Aucun service applicatif ni stockage réel. Aucune validation globale du produit.

## Reproduction locale

Depuis la racine avec les dépendances présentes et les deux commits disponibles, lancer sous Bash. Pour reproduire les quatre échecs initiaux, remplacer la valeur de source par celle de la base et conserver le test du candidat. Les doublures restent dans le répertoire temporaire.

```bash
set -eu
candidate=b18fb67863afeef6c87bb1bb69bd8998b22ecf8a
source=$candidate
tmp=$(mktemp -d)
ln -s "$PWD/node_modules" "$tmp/node_modules"
git archive "$source" app/components/workbench/{EditorHistoryOverlay.tsx,FileHistoryPanel.tsx,file-history-diff.ts,file-history-diff.spec.ts} app/lib/i18n/catalogs/{marketing,workspace-misc,file-history}.ts app/lib/i18n/language.ts app/utils/classNames.ts | tar -x -C "$tmp"
git archive "$candidate" app/components/workbench/FileHistoryPanel.transition.spec.tsx | tar -x -C "$tmp"
cd "$tmp"
mkdir -p app/lib/stores
cat > app/lib/stores/fileHistory.ts <<'END_TEST'
import { atom } from 'nanostores';
export const fileHistoryStore = {
  activeFilePath: atom(''),
  versions: atom<{seq:number, content:string, source:string, createdAt:number}[]>([]),
  status: atom('idle'),
  open(path:string){ this.activeFilePath.set(path); this.status.set('loading'); },
  retry(){ this.status.set('loading'); }
};
END_TEST
cat > app/lib/stores/workbench.ts <<'END_TEST'
export const workbenchStore = {}
END_TEST
cat > vitest.config.ts <<'END_TEST'
export default {resolve:{alias:{'~':process.cwd()+'/app'}},esbuild:{jsx:'automatic'},test:{environment:'jsdom'}}
END_TEST
cat > review.spec.tsx <<'END_TEST'
import {Profiler} from 'react';
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {fileHistoryStore as store} from './app/lib/stores/fileHistory';
import {EditorHistoryOverlay} from './app/components/workbench/EditorHistoryOverlay';
vi.mock('react-i18next',()=>({useTranslation:()=>({i18n:{language:'fr'}})}));
const view=(name='a.txt')=><EditorHistoryOverlay filePath={name} content="brouillon"/>;
const get=(id:string)=>screen.getByTestId('file-history-'+id);
const click=(id:string)=>fireEvent.click(get(id));
function ready(...texts:string[]){
  act(()=>{
    store.versions.set(texts.map((content,i)=>({content,seq:i+1,source:i?'save':'initial',createdAt:1700000000000+i})));
    store.status.set('ready');
  });
}
afterEach(()=>{cleanup();store.versions.set([]);store.status.set('idle');store.activeFilePath.set('')});
it('libellés et comparaison',()=>{
  render(view());
  expect(get('open').getAttribute('aria-label')).toBe('Ouvrir l’historique du fichier');
  click('open');ready('un\ndeux','un\nDEUX\ntrois');
  screen.getByText('Version 2 / 2');screen.getByText('Enregistrée');
  fireEvent.click(screen.getByLabelText('Version précédente'));
  screen.getByText('Référence initiale');
  expect(get('slider').getAttribute('aria-valuetext')).toBe('Version 1 sur 2');
  fireEvent.click(screen.getByText('Comparer à la dernière version'));
  expect(Array.from(get('diff').children,x=>x.textContent)).toEqual(['un','−deux','+DEUX','+trois']);
  expect(get('diffstat').textContent).toBe('+2−1');
  fireEvent.click(screen.getByLabelText('Version suivante'));get('nodiff');
});
it('vide et erreur simulée',()=>{
  render(view());click('open');get('loading');ready();get('empty');
  act(()=>store.status.set('error'));
  screen.getByText('Impossible de charger l’historique du fichier.');
  fireEvent.click(screen.getByText('Réessayer'));get('loading');ready('ok');
  expect(get('viewport').textContent).toBe('ok');
});
it('fermeture explicite',()=>{
  render(view());click('open');ready('alpha');
  fireEvent.keyDown(get('panel'),{key:'Escape'});
  expect(document.activeElement).toBe(get('open'));
  click('open');fireEvent.click(screen.getByLabelText('Fermer l’historique du fichier'));
  expect(document.activeElement).toBe(get('open'));
});
it('changement de fichier après effets',()=>{
  const ui=render(view());click('open');ready('alpha','beta');
  ui.rerender(view('b.txt'));
  expect(screen.queryByTestId('file-history-panel')).toBeNull();
  expect(document.activeElement).not.toBe(get('open'));
  click('open');get('loading');ready('gamma');
  expect(get('viewport').textContent).toBe('gamma');
});
it('trace des rendus au changement de fichier',()=>{
  const frames:string[]=[];
  const trace=(name:string)=><Profiler id="history" onRender={()=>{
    const panel=screen.queryByTestId('file-history-panel');
    if(panel)frames.push(panel.getAttribute('aria-label')+' / '+screen.queryByTestId('file-history-viewport')?.textContent);
  }}>{view(name)}</Profiler>;
  const ui=render(trace('a.txt'));click('open');ready('alpha');
  frames.length=0;ui.rerender(trace('b.txt'));
  console.log(frames);
});
END_TEST
cat > review.en.spec.tsx <<'END_TEST'
import {Profiler} from 'react';
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {fileHistoryStore as store} from './app/lib/stores/fileHistory';
import {EditorHistoryOverlay} from './app/components/workbench/EditorHistoryOverlay';
vi.mock('react-i18next',()=>({useTranslation:()=>({i18n:{language:'en'}})}));
const view=(name='a.txt')=><EditorHistoryOverlay filePath={name} content="brouillon"/>;
const get=(id:string)=>screen.getByTestId('file-history-'+id);
const click=(id:string)=>fireEvent.click(get(id));
function ready(...texts:string[]){
  act(()=>{
    store.versions.set(texts.map((content,i)=>({content,seq:i+1,source:i?'save':'initial',createdAt:1700000000000+i})));
    store.status.set('ready');
  });
}
afterEach(()=>{cleanup();store.versions.set([]);store.status.set('idle');store.activeFilePath.set('')});
it('libellés et comparaison',()=>{
  render(view());
  expect(get('open').getAttribute('aria-label')).toBe('Open file history');
  click('open');ready('un\ndeux','un\nDEUX\ntrois');
  screen.getByText('Version 2 / 2');screen.getByText('Saved');
  fireEvent.click(screen.getByLabelText('Previous version'));
  screen.getByText('Baseline');
  expect(get('slider').getAttribute('aria-valuetext')).toBe('Version 1 of 2');
  fireEvent.click(screen.getByText('Compare with latest'));
  expect(Array.from(get('diff').children,x=>x.textContent)).toEqual(['un','−deux','+DEUX','+trois']);
  expect(get('diffstat').textContent).toBe('+2−1');
  fireEvent.click(screen.getByLabelText('Next version'));get('nodiff');
});
it('vide et erreur simulée',()=>{
  render(view());click('open');get('loading');ready();get('empty');
  act(()=>store.status.set('error'));
  screen.getByText('The file history could not be loaded.');
  fireEvent.click(screen.getByText('Retry'));get('loading');ready('ok');
  expect(get('viewport').textContent).toBe('ok');
});
it('fermeture explicite',()=>{
  render(view());click('open');ready('alpha');
  fireEvent.keyDown(get('panel'),{key:'Escape'});
  expect(document.activeElement).toBe(get('open'));
  click('open');fireEvent.click(screen.getByLabelText('Close file history'));
  expect(document.activeElement).toBe(get('open'));
});
it('changement de fichier après effets',()=>{
  const ui=render(view());click('open');ready('alpha','beta');
  ui.rerender(view('b.txt'));
  expect(screen.queryByTestId('file-history-panel')).toBeNull();
  expect(document.activeElement).not.toBe(get('open'));
  click('open');get('loading');ready('gamma');
  expect(get('viewport').textContent).toBe('gamma');
});
it('trace des rendus au changement de fichier',()=>{
  const frames:string[]=[];
  const trace=(name:string)=><Profiler id="history" onRender={()=>{
    const panel=screen.queryByTestId('file-history-panel');
    if(panel)frames.push(panel.getAttribute('aria-label')+' / '+screen.queryByTestId('file-history-viewport')?.textContent);
  }}>{view(name)}</Profiler>;
  const ui=render(trace('a.txt'));click('open');ready('alpha');
  frames.length=0;ui.rerender(trace('b.txt'));
  console.log(frames);
});
END_TEST
node_modules/.bin/vitest run --reporter=verbose
```
