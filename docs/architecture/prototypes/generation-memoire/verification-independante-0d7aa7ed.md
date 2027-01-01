# Vérification indépendante du banc en mémoire

Révision `0d7aa7ed08f16a976dbfbc0254cd8bb0e02f84af`. Le fichier [transitions.ts](./transitions.ts) lu sur GitHub et le fichier local exécuté correspondent au même objet Git `3a2301d54cbfc094c0df0eb9467c3f4486d00265`.

Deux exécutions isolées sous Node.js 24.19.0 ont réussi les 11 scénarios chacune. La seconde sortie correspond ligne pour ligne au [résultat attendu](./README.md). TypeScript 5.8.3 a terminé sans diagnostic en mode strict sur ce fichier. Reproduction depuis la racine avec les dépendances locales déjà présentes.

```sh
node docs/architecture/prototypes/generation-memoire/transitions.ts
node node_modules/typescript/bin/tsc --strict --noEmit --target ES2022 --module NodeNext --types node docs/architecture/prototypes/generation-memoire/transitions.ts
```

## Portée des observations

| Scénarios | Observation |
| --- | --- |
| 1 et 2 | Fermer un lecteur ne provoque aucun arrêt. Le tour peut aboutir sans lecteur. La reprise après le troisième événement donne les événements 4 à 6. |
| 3 et 9 | Une demande identique retrouve le tour. Une variante incompatible est refusée. Un résultat complet peut être finalisé sous un nouveau bail sans régénération. Un seul reçu et une seule écriture simulée. |
| 4 à 6 et 3 | Stop avant prise annule immédiatement. En cours, il bloque la validation et attend un acquittement simulé. Sa répétition ne double pas l’interruption. Après validation, le succès reste acquis. |
| 7, 8 et 11 | Avant intention, le bail expiré peut être remplacé. Après intention sans résultat complet, une nouvelle prise ou Stop impose un rapprochement. Stop est enregistré une seule fois sans certifier l’arrêt. L’horloge seule ne déclenche aucune transition. |
| 10 | Si la révision a changé, la validation échoue sans écraser la modification. |

Trois contrôles supplémentaires ont réussi sur une copie prolongée uniquement en mémoire. Après un fragment et une expiration, une tentative de reprise suivie de deux Stop et d’un acquittement conserve l’incertitude et une seule trace de Stop. Après reprise en finalisation, une modification concurrente bloque les deux baux et Stop conserve le conflit. Sans modification, après succès du nouveau bail, l’ancien peut relire le même reçu gelé sans nouvelle écriture. La méthode renvoie le reçu existant avant de vérifier le bail. Ce comportement ne prouve aucun droit de lecture.

## Avant tout traitement durable

- Vérifier avec plusieurs travailleurs et après redémarrage la portée des clés par demande, projet et titulaire, l’unicité transactionnelle de l’admission, la persistance de l’intention et le rejet des écritures d’un ancien bail.
- Injecter des pannes autour de chaque effet, de l’enregistrement du résultat et du reçu. Vérifier le rapprochement sans répétition aveugle, la comparaison atomique de révision et l’accord entre écriture, reçu et journal.
- Tester les courses entre Stop et validation, la preuve effective d’arrêt, la perte d’acquittement, la reprise des lecteurs après coupure et la rétention du journal.
- Vérifier séparément les autorisations de lecture, de reprise et d’arrêt, l’isolation des données et les limites de capacité et de coût.

Le banc est synchrone, avec un seul tour par dépôt, une horloge manuelle et deux fragments fixes. Aucune exécution applicative, aucun appel externe depuis le banc, aucune modification de droits ou quotas. Lint, build, transport, services réels et déploiement hors périmètre.
