# Revue indépendante des cartes d’intégration FR et EN

Candidat [c407a4f1](https://github.com/openaxcloud/vibecore/commit/c407a4f1e795f4e6f1861711a1c77d80d6aaa0ec). Revue limitée au panneau des intégrations.

**Avis avec réserves rédactionnelles.** Aucune des 29 cartes de projet ne présente une sauvegarde comme une connexion confirmée dans les cas examinés. Deux formulations laissent toutefois une ambiguïté.

1. [Sous-titre du panneau](https://github.com/openaxcloud/vibecore/blob/c407a4f1e795f4e6f1861711a1c77d80d6aaa0ec/app/components/chat/BaseChat.tsx#L22944). « Connectez les outils de projet » et « Connect project tools » attribuent à la configuration persistante un effet que les fiches démentent. Préférer « Configurez les outils du projet » et « Configure project tools ».
2. [Badge après sauvegarde](https://github.com/openaxcloud/vibecore/blob/c407a4f1e795f4e6f1861711a1c77d80d6aaa0ec/app/components/chat/BaseChat.tsx#L23141). « Gérer » et « Non vérifiée » laissent implicite ce qui est enregistré. Préférer « Configuration enregistrée · Connexion non vérifiée » et « Settings saved · Connection unverified ». Ce point concerne aussi l’ancien indicateur connected. Le badge actuel reste neutre.

| Cas fictif | FR | EN |
| --- | --- | --- |
| Fiche vierge | Configurer · Non connecté · Enregistrer | Configure · Not connected · Save |
| Information à l’ouverture | Configuration du projet uniquement | Project settings only |
| Configuration sauvegardée ou ancien connected seul | Gérer · Non vérifiée · Supprimer | Manage · Unverified · Remove |
| configured faux avec ancien connected vrai | Configurer | Configure |
| Synchronisation indisponible | Aucune synchronisation n’a été lancée. | No synchronization was started. |

L’ouverture sélectionne une fiche par bouton sans soumission. Le détail exclut la connexion du compte et la vérification du jeton. La sauvegarde simulée produit configured=true, connected=false, status=unverified, sans date de synchronisation. Aucune connexion réelle n’est déduite. Le [refus de synchronisation](https://github.com/openaxcloud/vibecore/blob/c407a4f1e795f4e6f1861711a1c77d80d6aaa0ec/app/routes/api.projects.$projectId.ide-panel.$panel.ts#L3013-L3029) précède toute mutation. HTTP 503 simulé, ok=false, INTEGRATION_SYNC_UNAVAILABLE. Le bouton reste désactivé quand la capacité est indisponible. Ce 503 concerne la synchronisation, pas une panne de sauvegarde.

**Contrôle statique uniquement des trois comptes.** Le diff conserve les trois identifiants et le lien /settings/connections. GitHub conserve IntegrationGithubVerification. GitLab et Vercel conservent le bloc des permissions, les intentions de formulaire et les commandes Connect ou Manage. Aucun de ces flux n’a été ouvert ni soumis.

## Reproduction

À la racine de cette branche de preuve, sur les sources de confiance du candidat, exécuter `node docs/proofs/integration-cards-c407a4f1/check.mjs`. Le script lit cinq sources locales, extrait des expressions du panneau et de la route et exécute uniquement les fragments ciblés avec des objets fictifs. Il dépend du format de ces sources. Aucune dépendance à installer.

Résultat sur V8 avec lecture en mémoire des fichiers GitHub relus sur la branche de preuve, identiques au candidat pour les cinq sources. Les 29 cartes passent en anglais et les 29 en français. Le contrôle porte sur les expressions de rendu et la réponse JSON simulée. Il ne démontre ni la persistance sur disque, ni le rendu du message après transport HTTP, ni une connexion fournisseur. Aucun appel externe de l’application, aucune authentification ni manipulation de secret.
