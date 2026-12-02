# Connecter une base de données

Dans l'éditeur : **Access → Integrations → Add connection**, choisissez le type **Database**, puis le driver.

## SQLite (fichier local)

- **Database file** : `file:data.db` ou un chemin absolu `/var/lib/api-studio/app.sqlite`.
- Si le fichier n'existe pas, il est **créé automatiquement** avec son dossier parent lors du test de connexion.
- Le bouton **Test** affiche `SQLite file created.` puis `SQLite file opened.`

## PostgreSQL

- **Connection URL** : `postgresql://user:password@host:5432/database`
- Le test ouvre une vraie connexion (`pg`) avec un timeout de 3 s et vérifie les identifiants.
- Messages : `PostgreSQL connection established.` ou `PostgreSQL connection refused or credentials invalid.`

## MySQL / MariaDB

- **Connection URL** : `mysql://user:password@host:3306/database`
- Le test utilise `mysql2` avec un timeout de 3 s.
- Messages : `MySQL connection established.` ou `MySQL connection refused or credentials invalid.`

## Sécurité

- Les URL (donc les mots de passe) sont **chiffrées au repos** et ne sont jamais renvoyées au navigateur.
- Les listes affichent uniquement un indice masqué (`Database · ••••••••`).
- Les identifiants SQL sont validés et les valeurs sont toujours bindées (jamais interpolées).

## Utilisation

Le **premier** connexion `database` du projet est utilisée par :
- le CRUD généré (`/schemas/:id/records`),
- la section **Data**,
- les pages publiques et formulaires,
- les nœuds `database-query` des workflows,
- le template CRM.

Si plusieurs connexions existent, supprimez celle que vous n'utilisez pas ou créez le projet avec la bonne connexion en premier.

Le schéma JSON d'une table est appliqué avec `CREATE TABLE IF NOT EXISTS` lors de sa création dans **Access → Catalog** ; la migration `ALTER TABLE` est disponible via `POST /connections/:id/schema/migrate`.
