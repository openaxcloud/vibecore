# Banc de transitions en mémoire

Base `6df4b33fd6401d8c69c2075796896edd19d70133`. Source testée [transitions.ts](./transitions.ts), commit `5194a5a85a92c64c765458db0c7f85545aadf0b7`. [Conception de référence](https://github.com/openaxcloud/vibecore/blob/0bd3782fa5582abc4aba515c05c889b6bcbcdd4f/docs/architecture/generation-durable-6df4b33f.md).

## Reproduction hors ligne

Ouvrir le fichier seul dans un moteur local prenant en charge TypeScript par effacement des types, par exemple Node.js 22.18+ avec la prise en charge native activée. Exécuter le fichier comme point d’entrée autonome, sans compilation du projet, environnement applicatif ou dépendance. Une assertion en échec interrompt le banc. Vérifier les onze lignes ci-dessous puis relancer dans un contexte vierge. Aucune variable de configuration nécessaire.

Vérification effectuée en mémoire sous V8, deux exécutions concordantes. Pour reproduire exactement la préparation dans un moteur JavaScript seul, appliquer au texte source la transformation ci-dessous, puis exécuter le résultat en mode strict. Elle efface uniquement les déclarations et annotations de ce fichier précis. Elle ne vérifie pas les types.

```js
s=>s.replace(/^  type State = [^\n]+\n[^\n]+\n/m,'').replace(/^  type .+\n/gm,'').replace(/: (?:Lease|Receipt|MemoryTurn) \| undefined/g,'').replace(/: (?:readonly string\[\]|Entry\[\]|State|Clock|InertGenerator|Demand|Lease|number|string|unknown|asserts value|\(\) => void)(?=[,;)= {])/g,'')
```

```text
ok 1 déconnexion sans lecteur puis reprise
ok 2 deux lecteurs indépendants
ok 3 admission, prise et reçu uniques
ok 4 Stop avant prise
ok 5 Stop après reconnexion et répétition
ok 6 Stop gagne avant le reçu
ok 7 bail expiré avant intention
ok 8 issue incertaine après intention
ok 9 reprise du résultat complet sans régénérer
ok 10 révision concurrente conservée
ok 11 Stop après expiration sans fausse confirmation
```

Contrôles négatifs réalisés séparément sur des copies en mémoire. Pour chacun, partir du fichier initial et remplacer uniquement la première occurrence.

| Texte original | Remplacement | Premier scénario en échec |
| --- | --- | --- |
| `closed = true;` | `closed = true; this.stop();` | 1 |
| `if (this.#receipt) return this.#receipt;` | `if (this.#receipt) this.#writes++;` | 3 |
| `this.#move('reconciliation_required');` | `this.#move('queued');` | 8 |
| `this.#revision !== this.#request.base` | `false` | 10 |

## Contrats et portée des résultats

- MemoryRepository accepte une seule demande logique par instance. Une répétition identique renvoie le même objet. Un contenu différent est refusé. Le générateur ne connaît que les textes « Carnet » et « Une page blanche. ».
- Un bail dure un cran manuel. L’identité de l’objet sert de garde en mémoire. Avant intention, un nouveau propriétaire peut reprendre. Après intention sans résultat complet, le tour reste bloqué pour rapprochement. Après les deux textes, seule la finalisation peut reprendre.
- Le lecteur possède son curseur. Sa fermeture n’a aucun effet sur le tour. Stop est une transition du dépôt, avec acquittement simulé. En cas d’issue inconnue, le journal conserve la demande de Stop sans certifier l’arrêt.
- Le reçu est un objet immuable. L’écriture est un compteur et une révision numériques, sans fichier. La première validation réussie gagne face à Stop. Une révision modifiée empêche la validation.

Les scénarios imposent des ordres d’événements synchrones. Ils ne démontrent ni concurrence réelle, ni persistance après redémarrage, ni transport HTTP, ni annulation d’un processus réel. Aucun test d’autorisation, de facturation ou de publication. Aucun branchement au produit. Typage statique, lint, build et exécution sous Node non réalisés. Avant intégration, revoir séparément les transactions, la portée des clés, les droits, les baux distribués, la reprise du journal, la preuve d’écriture et les limites de coût et de capacité.
