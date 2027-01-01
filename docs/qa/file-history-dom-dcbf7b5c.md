# Historique par fichier — revue DOM isolée

Candidat dcbf7b5c824ef5cd105c82738a09d7cbdea78d90. Parent 5a71e3b75932c6a2473a1a491cdc072688da59ee.
Node 24.19.0, Vitest 3.2.6, jsdom, français. Données fictives uniquement, sans stockage, restauration ou service applicatif.

**Réserve sur le changement de fichier.** Avec le panneau ouvert sur a.txt contenant alpha, changer la propriété filePath en b.txt sur la même instance. Au premier commit React, le nom accessible est « Historique du fichier b.txt » et le texte est encore « alpha ». Au suivant, le contenu disparaît puis le panneau se ferme. Même trace sur le parent. La fermeture dépend d’un effet après rendu dans EditorHistoryOverlay. FileHistoryPanel calcule isActiveFile mais ne conditionne pas l’affichage des versions à cette correspondance quand le statut est ready. La trace DOM ne démontre ni une image visible à l’écran ni le maintien de cette instance dans tous les éditeurs.

**Bilan** — 5 tests existants sur les lignes de texte et 4 scénarios avec assertions réussis, plus 1 trace diagnostique sans assertion. Seule la trace a été rejouée sur le parent. Le total vert de Vitest inclut cette trace.

| Cas | Résultat observé sur le candidat |
| --- | --- |
| Deux versions, précédente, comparaison, suivante | Libellés français, ordre un, −deux, +DEUX, +trois, bilan +2−1 puis état identique |
| Chargement, liste vide, erreur injectée, Réessayer | États distincts puis texte ok après réponse simulée |
| Échap puis bouton Fermer après réouverture | Retour du focus au déclencheur dans les deux cas |
| Changement de fichier après stabilisation | Panneau fermé sans focus sur le déclencheur, puis gamma après réouverture et chargement |
| Diff de lignes | Identité, ajout, retrait, remplacement et ordre vérifiés |

## Reproduction hors application

Depuis le dépôt avec dépendances disponibles, extraire les sources dans un répertoire temporaire neuf. Pour la comparaison parent, utiliser son identifiant dans git archive et ajouter review.spec.tsx -t 'trace des rendus' à la commande Vitest. Les doublures sont réservées au répertoire temporaire.

```bash
set -eu
tmp=$(mktemp -d)
ln -s "$PWD/node_modules" "$tmp/node_modules"
git archive dcbf7b5c824ef5cd105c82738a09d7cbdea78d90 app/components/workbench/{EditorHistoryOverlay.tsx,FileHistoryPanel.tsx,file-history-diff.ts,file-history-diff.spec.ts} app/lib/i18n/catalogs/{marketing,workspace-misc,file-history}.ts app/lib/i18n/language.ts app/utils/classNames.ts | tar -x -C "$tmp"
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
node_modules/.bin/vitest run --reporter=verbose
```
