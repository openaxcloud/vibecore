# Q282 — Vérification locale du panneau Verrous

Le panneau lit les chemins verrouillés et le dossier d’origine éventuel au chargement puis toutes les cinq secondes. Le magasin ne fournit ni personne, ni durée, ni motif. Pour vérifier ces champs isolément, le test de rendu de `LockDetails` utilise « Camille Demo », « 12 min » et « Relecture ». Aucune attribution fictive ne paraît dans l’IDE.

## Contrôles sur données fictives

- Avant la première lecture, afficher le chargement. Si la lecture échoue, masquer les actions et proposer une nouvelle tentative.
- Distinguer la liste vide de la recherche sans résultat. Le retour rétablit tous les types et efface la recherche en conservant le sens de tri.
- Vérifier les chemins longs, les espaces et le dossier d’origine, y compris après rafraîchissement.
- Confirmer le chemin d’une ligne ou le nombre d’éléments sélectionnés visibles. Une annulation laisse la sélection intacte. Un refus conserve la ligne. Une réponse partielle ne compte que les réussites.
- En français et en anglais, contrôler l’absence de défilement horizontal à 320, 768 et 1 280 px.

Le test remplace le magasin et les notifications en mémoire. Les actions ne doivent être exercées que dans cette fixture isolée.

```sh
node_modules/.bin/vitest run app/components/workbench/LockManager.i18n.spec.tsx app/components/project-ide/panel-header-uniformization.spec.tsx app/components/project-ide/panel-uniformization-lot4.spec.tsx
```
