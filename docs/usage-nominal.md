# Réservation et règlement d’un tour de chat ordinaire

Lecture de `main` au commit `6df4b33fd6401d8c69c2075796896edd19d70133`. Scénario fictif hors qualification et exécution explicite. Les lignes renvoient à cette révision.

## Deux horloges distinctes

| Objet | Valeur et point de départ | Sources |
| --- | --- | --- |
| Réservation | 15 min (900 000 ms) ajoutées à `Date.now()` lors de la demande de retenue. | `services/api/src/app.ts` lignes 4225 et 31498–31510 |
| Attente de la chaîne | (8 + 1) × 240 000 ms = 2 160 000 ms, soit 36 min. Le minuteur démarre dans `attendre()`. La fin de chaîne ou un arrêt peut écourter cette attente. | `app/lib/.server/llm/constants.ts` lignes 75 et 95, `app/routes/api.chat.ts` lignes 733 et 2784, `app/lib/.server/llm/chaine-de-generation.ts` lignes 159–191 |

Les 36 minutes bornent l’attente, sans inclure toute la préparation du tour. Les 15 minutes définissent une échéance. La méthode de nettoyage sélectionne les retenues encore actives dont l’échéance est passée et demande leur libération avec le statut `EXPIRED`. Cette lecture ne confirme aucune cadence de nettoyage ni une libération à la seconde près (`services/api/src/prisma-store.ts` lignes 6092–6104).

## Parcours nominal lu dans le code

1. Après contrôle des quotas, si les crédits sont activés et l’estimation positive, `check-quota` demande une retenue et renvoie son identifiant en cas de succès (`services/api/src/app.ts` lignes 31475–31569).
2. Au niveau du stockage, l’annulation libère la retenue active (`HELD → RELEASED`). Le règlement (`HELD → SETTLED`) inscrit le montant effectif et libère la totalité de la retenue. Chaque transition exige une retenue active. La mise à jour du statut et celle du montant bloqué sont transactionnelles dans Prisma (`services/api/src/prisma-store.ts` lignes 6022–6085).
3. La route de chat cumule l’usage et garde une seule tentative de clôture du tour via `tourDejaFacture`. À l’arrêt, elle peut encore transmettre l’usage connu. Une interruption du flux ne signifie donc pas nécessairement une annulation de réservation (`app/routes/api.chat.ts` lignes 888–929, 1981–1984 et 2083–2185).
4. L’API enregistre l’usage puis tente de solder la retenue si les crédits sont activés et si elle reçoit `reservationId`. L’enregistrement reste distinct de cette transition (`services/api/src/app.ts` lignes 32175–32195).

**Limite du parcours observé.** Dans le chat Remix ordinaire, `checkChatQuota` ne conserve pas cet identifiant et `recordChatUsage` ne l’inclut pas dans son envoi (`app/lib/.server/ai-usage.ts` lignes 228–249 et 362–377). Le règlement explicite de la retenue par ce trajet ne découle donc pas du seul enregistrement de l’usage. Les tests du stockage ne prouvent ni une libération immédiate après interruption du chat ni un débit unique de bout en bout.

## Reproduction locale

Depuis la racine, avec les dépendances déjà installées, dans un shell Unix et sans configuration de service.

```sh
cd services/api
env -i PATH="$PATH" HOME=/tmp ../../node_modules/.bin/vitest run src/tests/credit-reservation.spec.ts -t 'frees the hold when a reservation is released|cannot settle a hold twice' --reporter=verbose
```

Deux tests réussis, douze exclus par le filtre. Le banc existant utilise uniquement `TestApiStore` en mémoire et des centimes fictifs (`services/api/src/tests/credit-reservation.spec.ts` lignes 86–135).

- Annulation sur 500 retenus. Le montant bloqué revient à zéro et les 500 sont à nouveau disponibles à la réservation.
- Règlement de 120 pour 300 retenus sur 500. La première transition renvoie vrai, la seconde renvoie faux et le montant bloqué vaut zéro.

Les tests utilisent une échéance synthétique de 60 secondes. Les durées de 15 et 36 minutes ont été vérifiées par lecture, sans simulation temporelle. Aucun appel réseau de test, fournisseur, compte réel, base externe ou changement de configuration.
