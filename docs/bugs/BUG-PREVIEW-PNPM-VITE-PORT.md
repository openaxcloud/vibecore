---
id: BUG-PREVIEW-PNPM-VITE-PORT
section: "Runtime et preview"
---

# Vite ignore le port de l’aperçu avec pnpm

## 📤 Dispatché

☑ Audit du lancement local après génération.

## 💻 Codé

☐ Correctif local, sans publication.

## ✅ Testé live

☐ Production non vérifiée. Test local avec pnpm 11.25.0 et Vite 5.4.21.

## Constat

**pnpm transmet le séparateur npm à Vite.** Avec un script dev valant vite et server.port fixé à 5319, le processus démarre sur 5319 malgré les options injectées après le séparateur. Le proxy sur 5173 répond 502. Transmettre les options directement avec pnpm rétablit le port 5173 et les réponses HTTP 200 du HTML et du module JSX.

Pour le diagnostic, vérifier la sauvegarde confirmée, les imports, la commande effective et le port observé dans /ports. La santé de l’agent seul ne garantit aucune réponse du projet. Le chemin automatique npm et le Procfile web npm fonctionnaient déjà dans le test local. Aucune attribution de l’incident de production à pnpm.
