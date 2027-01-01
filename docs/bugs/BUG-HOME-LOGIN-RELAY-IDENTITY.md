---
id: BUG-HOME-LOGIN-RELAY-IDENTITY
---

## Bug

**Un retour de connexion crée un projet même si la lecture de l’identité échoue.** À partir de l’accueil, la connexion locale réussit, puis `/orgs` répond normalement et `/auth/me` renvoie 503. Le chargeur ignore cet échec et le composeur envoie le texte dès le montage. Une ligne apparaît dans PostgreSQL sans confirmation dans le compte connecté.

## 📤 Dispatché

Reproduction locale sur la base `2d0fc0d8aebbf54fceef8b1bf05c54391aac82a8`.

## 💻 Codé

Le chargeur attend une identité valide. La création est automatique après connexion ou MFA sans incident. Une panne serveur pendant la connexion ou le chargement du formulaire impose une confirmation à la reprise. L’idée de l’accueil reste liée au compte et à l’entrée d’historique pendant le délai initial d’une heure. Un changement de compte ou d’entrée, une déconnexion ou une création réussie efface cette copie.

## ✅ Testé live

Non. Aucun déploiement, OAuth réel ou appel à un modèle.

## Recette locale

Utiliser un navigateur neuf, le serveur SSR, Fastify et une base isolée. Bloquer les fournisseurs externes et les requêtes de génération. Décrire une application en trois mots ou plus, puis choisir la création complète. Vérifier que la page de connexion vise `/projects/new` et que l’URL ne contient pas le texte.

Sans panne, vérifier la création unique sans clic supplémentaire, avec puis sans MFA. Tester séparément une réponse 503 sur la connexion, les organisations et l’identité, puis restaurer le service. Suivre toute exigence MFA. Avant validation, contrôler le texte après rechargement et l’absence de POST de création. Valider, contrôler une seule ligne en base, le chemin canonique et la présence du texte dans l’état de l’agent. Recharger et revenir en arrière sans nouvelle création. Tester aussi la perte du module d’entrée client sur la page de connexion, puis son rétablissement.
