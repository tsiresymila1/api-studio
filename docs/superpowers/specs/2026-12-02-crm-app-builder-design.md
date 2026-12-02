# Design — App builder généré depuis les schémas (ex. CRM)

## Intent

Permettre de construire une application métier complète (ex. CRM) directement dans API Studio : définir des schémas, obtenir automatiquement une API CRUD et un écran d'administration, puis ajouter la logique métier avec une étape de code.

## Ce qui existe déjà

Auth, rôles, API keys/JWT, workspaces/projets, connexions SQLite/Postgres/MySQL, schémas JSON → tables + migrations, versions/publish, monitoring, runtimes, cron/webhooks, portail développeur.

## Features à livrer

1. **CRUD généré** : `GET/POST/PUT/DELETE /schemas/:id/records[...]` validé contre le JSON Schema, avec recherche (`q`), tri (`sort`), pagination (`limit`/`offset`).
2. **Admin UI générée** : section *Data* dans l'éditeur — liste des schémas, tableau des enregistrements, formulaire généré depuis les propriétés du schéma, suppression confirmée.
3. **Étape `code`** : nœud workflow `code` avec `source` JS, exécuté dans un bac à sable `node:vm` côté control-api (timeout, pas de `require`/`process`/`fetch`). Rust/Elixir exécutent le plan localement quand une étape `code` ou une vraie connexion DB est présente, avec un en-tête explicite.
4. **Relations & requêtes** : métadonnée `relation` sur une propriété (`{ schemaId, field }`), recherche full-text sur les colonnes texte, tri et pagination.
5. **Permissions fines** : colonne `owner_id` ajoutée aux tables générées quand le schéma porte `x-owner: true` ; les enregistrements sont filtrés par utilisateur sauf rôle owner/admin.
6. **Fichiers** : table `attachments` + endpoints upload/list/delete (base64), affichage simple dans l'UI Data.

## Non-objectifs

- Éditeur visuel drag & drop complet (l'éditeur livré est un canvas à widgets avec palette, réglages et templates).
- Jointures SQL multi-niveaux sont livrées ; les relations circulaires restent limitées à 5 niveaux.
- Éditeur de code avec coloration syntaxique riche (textarea suffit).
- Pages publiques éditables en mode WYSIWYG complet (drag & drop libre, responsive breakpoints) — canvas à widgets fourni.

## Décisions

- Tout passe par les shadcn/ui existants (Dialog, AlertDialog, Table, Input, Button, Tabs, Badge).
- Les SQL sont construits avec identifiants validés et valeurs bindées ; jamais d'interpolation de valeurs utilisateur.
- Le CRUD est protégé par les rôles de projet existants ; le filtrage `owner_id` s'applique côté serveur.
