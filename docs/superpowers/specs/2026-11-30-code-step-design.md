# Design — étape de code (transformation manuelle JS/TS)

## Intent

Permettre à un utilisateur d'écrire une petite transformation JavaScript directement dans une étape du workflow, sans quitter l'éditeur visuel. Le code doit produire le même résultat quel que soit le runtime affiché dans l'interface.

## Objectifs

- Nouveau type de nœud `code` dans le registre, avec un champ `source` (code JS).
- Exécution dans un bac à sable côté control-api : pas de `require`, `process`, `fetch`, ni accès fichier/réseau.
- Limites : source ≤ 8 Ko, timeout ≤ 100 ms (défaut 50 ms), profondeur de résultat bornée.
- Contrat d'entrée explicite : `body`, `params`, `headers`, `steps`, `datasets`, `env`.
- Contrat de sortie : l'étape retourne un objet via `return`, stocké dans `steps.<id>.output`.
- Erreurs structurées (`CODE_INVALID`, `CODE_TIMEOUT`, `CODE_THREW`) → statut 422/500 sans crash du worker.
- Éditeur dans le panneau de configuration du nœud (zone de code, bouton JSON existant conservé).

## Non-objectifs

- Exécuter du Rust ou de l'Elixir arbitraire dans un workflow.
- Donner au code un accès aux secrets, au système de fichiers ou au réseau.
- Fournir un sandbox matériel : le but est une transformation bornée, pas l'exécution de code non fiable.

## Approches considérées

1. **Expressions bornées** (transform existant) — sûr et portable, mais pas un langage de programmation. Rejeté : ne répond pas au besoin.
2. **Code natif par runtime** (JS/Rust/Elixir) — repousse les limites mais casse la portabilité d'un même workflow et demande un compilateur/RCE côté serveur. Rejeté.
3. **Exécuteur JS/TS isolé dans le control-api** — retenu. Une seule implémentation, contrat identique partout, limites explicites.

## Décision de conception

- `api-ir` reste pur : un `code` node appelle une fonction injectée via `ExecutionOptions.codeExecutor`, exactement comme `database`. Sans injecteur, l'étape renvoie une erreur structurée `CODE_UNAVAILABLE`.
- Le control-api fournit l'injecteur avec `node:vm` : contexte gelé, `codeGeneration: { strings: false, wasm: false }`, timeout, copie en profondeur des entrées, sérialisation bornée de la sortie.
- Route interne `POST /internal/code` protégée par `INTERNAL_API_TOKEN` (env) avec `x-api-studio-internal` : les runtimes Rust/Elixir pourront plus tard déléguer cette étape sans changer le contrat.
- **Pour cette première version**, si un plan contient au moins une étape `code` et qu'un runtime Rust/Elixir est sélectionné, le control-api exécute le plan localement et l'indique par `x-api-studio-runtime: local` et `x-api-studio-code-fallback: 1`. Le comportement reste identique ; la limitation est documentée.

## Ce qui reste à l'implémenteur

- Registre + validation + compilateur : champ `source`, `timeoutMs`.
- `runCode` dans l'exécuteur TS avec `codeExecutor` injecté.
- Injecteur `node:vm` côté control-api + endpoint interne.
- Détection des étapes `code` dans `runPlan` et bascule locale avec en-tête explicite.
- UI : champ de code dans `NodeConfigPanel`, avec aperçu des variables disponibles.
- Tests : succès, `return`, erreurs, timeout, accordage des runtimes, et refus des globals dangereux.
