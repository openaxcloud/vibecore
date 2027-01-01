# Studio sur #1232 — HOLD

La qualification navigateur reste ouverte. Le contrôle officiel `node scripts/typecheck.mjs` s’arrête avant tsc car `qrcode-generator` et `jsqr` manquent. Aucune installation, substitution ou modification de validation. Aucun build du candidat exécuté et aucun ancien build utilisé.

## Révisions vérifiées

- Base main vérifiée par git ls-remote, #1232 après #1231, `6df4b33fd6401d8c69c2075796896edd19d70133`.
- Source Studio `e9b4da6b4fdd23066c7eba35be05ba9bd030a8c8`, produit `16956ce20cced0054c729ae0e97c639ecc3e238c`.
- Produit repris `337fdc5057877218b20f9fcf8c76a997ca9b29f4`, parent direct #1232. Les cinq fichiers produit sont identiques à la source.
- Candidat contrôlé avec rapport historique `26ebecd7675007ef5d6df3ef637e584f79902c21`. Les six chemins sont identiques à la source. Aucun écart sur les chemins de #1231 et #1232 par rapport à la base. Le présent rapport est le seul ajout ultérieur.

## Exécution locale

ESLint passe sur les cinq fichiers produit. Les neuf suites Vitest de [la note précédente](STUDIO-16956ce20.md) et app/lib/stores/workbench.invalid-syntax-proposal.spec.ts passent, soit 125 tests sur dix fichiers. Le scénario des cinq voies fictives échouées à 0 % couvre la progression avec erreurs, sans rendre Studio.

Contrôle tsx des catalogues chatEn et chatFr et de consensusDetailLabel. Pour chaque langue, les 28 clés chat.copy des lignes 20990–21235 et 21511–21581 de BaseChat.tsx sont renseignées. Les 13 codes de détail renvoient un texte. Chaque champ restitue les quatre valeurs inconnues constructor, Nouveau-01, chat.copy.consensusAgreement et 300 caractères X. Exemple fictif avec substitution manuelle du pourcentage dans le catalogue.

| Langue | Accord | Décision | Type | Gravité | Conflit |
| --- | --- | --- | --- | --- | --- |
| FR | 73 % d’accord | Non concluant | Fichier | Élevée | Vérification manquante |
| EN | 73% agreement | Inconclusive | File | High | Verification gap |

## Relecture et limites

La matrice d’états du rapport historique reste applicable à la lecture du code. Une ligne refermée après erreur n’émet aucune demande à la fermeture. La réouverture doit relancer le chargement et un succès doit rester en cache. L’attribut aria-expanded suit la ligne ouverte. La section prévoit overflow-wrap:anywhere et les groupes de votes flex-wrap. Le style uppercase du type peut modifier la casse visible d’un code inconnu. Ces constats ne démontrent ni l’absence de débordement ni la lisibilité.

| Format prévu | FR | EN |
| --- | --- | --- |
| Mobile 390 × 844 | Non exécuté | Non exécuté |
| Bureau 1440 × 900 | Non exécuté | Non exécuté |

Sur un banc complet isolé avec résultats fictifs, vérifier liste absente et vide, quatre issues, scores limites et invalides, ligne sans projet, attente, erreur et reprise, cache, zéro/une/plusieurs propositions, groupes pour/contre/abstention, conflits et synthèse conditionnels. Vérifier aussi la casse, les textes longs et les débordements dans les quatre configurations. Aucun modèle, compte, service applicatif externe ou environnement de production utilisé.
