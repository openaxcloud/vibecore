# Fin des flux des sous-agents

Le chemin `POST /v1/agent-runs/stream` utilise le lecteur de flux commun de la passerelle. Un HTTP 200 ouvre le flux. Le rapport JSON d’un sous-agent peut être syntaxiquement valide même si le fournisseur signale ensuite une interruption. Le statut du rapport ne valide jamais l’exécution des tests du projet.

| Signal reçu                                                 | Traitement                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Erreur ou troncature après du texte utile                   | Conserver les fragments, signaler `partial` et `interrupted`, sans répéter la génération                      |
| Rejet sans sortie utile, sans code transitoire reconnu      | Signaler l’échec sans nouvelle génération                                                                     |
| Erreur JSON avec code numérique 429 ou 5xx avant tout texte | Essayer le fournisseur suivant déjà configuré et autorisé par le plan, dans la limite de la liste dédupliquée |
| Marqueur `[DONE]` hors Anthropic                            | Arrêter la lecture, y compris si le même tampon contient encore du texte                                      |

Un événement SSE nommé `error` interrompt immédiatement la lecture. Les diagnostics privés ne sont pas transmis au client. Les fournisseurs qui terminent normalement par fermeture HTTP sans marqueur explicite restent compatibles. Dans ce cas, une fermeture silencieuse indiscernable d’une fin normale ne constitue pas une preuve d’interruption.

Le [protocole Anthropic Messages](https://platform.claude.com/docs/en/build-with-claude/streaming) termine le flux par `message_stop`. Ni une fermeture HTTP ni `[DONE]` ne le remplacent. Pour ce rapport textuel, la passerelle accepte les [motifs de fin](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons) `end_turn` et `stop_sequence` dans `message_delta`. Ce choix applicatif évite de déclarer terminé un rapport interrompu, refusé ou nécessitant encore un outil. Il ne déclenche aucune reprise automatique de tour.

Depuis `services/ai-gateway`, lancer `pnpm exec vitest run src/agent-provider-terminal.spec.ts`. Le test traverse la route Fastify et utilise un serveur HTTP de boucle locale pour les deux fournisseurs. Il compare les événements du rôle et du run à la réponse transmise à la persistance et vérifie les appels dans leur ordre exact.
