# Control API — configuration des intégrations

## Chiffrement au repos (obligatoire en production)

Les secrets des connexions et des variables d'environnement sont chiffrés avec
**AES-256-GCM** (`node:crypto`) avant toute écriture dans SQLite. Chaque valeur
est enregistrée sous la forme d'une enveloppe autonome :

```
aes256gcm.v1.<iv aléatoire en hex>.<tag d'authentification en hex>.<chiffre en hex>
```

- Un **IV nouveau est généré à chaque écriture** : deux secrets identiques ne
  produisent jamais deux lignes identiques.
- La clé 32 octets est dérivée par scrypt de `API_STUDIO_ENCRYPTION_KEY`.
- **La production DOIT définir `API_STUDIO_ENCRYPTION_KEY`** avec une valeur
  secrète et stable (stockée hors du dépôt, jamais journalisée). Sans elle, le
  control-api utilise une clé publique **réservée au développement local** et
  affiche un avertissement au démarrage.
- Changer la clé rend les valeurs déjà chiffrées illisibles : elles sont alors
  renvoyées comme métadonnées vides/masquées, jamais en clair. Prévoir une
  migration si la clé doit être rotationnée.

Aucun secret n'est journalisé, renvoyé après stockage, ni écrit en clair dans
la base. Les réponses HTTP ne contiennent qu'une vue blanchie et masquée.

## Connexions

Routes (toutes authentifiées par `Authorization: Bearer <token>`) :

| Méthode | Route | Rôles |
| --- | --- | --- |
| POST | `/projects/:id/connections` | owner, admin |
| GET | `/projects/:id/connections` | owner, admin, developer, viewer |
| GET | `/connections/:id` | owner, admin, developer, viewer |
| PUT | `/connections/:id` | owner, admin |
| DELETE | `/connections/:id` | owner, admin |
| POST | `/connections/:id/test` | owner, admin |

Types et forme de `config` :

- `http` : `{ baseUrl, headers?, token? }`
- `oauth2` : `{ tokenUrl, clientId, clientSecret, scope?, grantType }`
- `database` : `{ driver: "sqlite" | "postgres", url, database? }`
- `redis` : `{ url }`
- `rabbitmq` : `{ url, queue? }`

Les champs obligatoires sont validés côté serveur. Dans les réponses,
`token`, `clientSecret` et toutes les valeurs de `headers` sont remplacés par
un masque fixe ; les identifiants intégrés dans une URL (`user:password@host`)
sont retirés. Seules les métadonnées non sensibles restent visibles.

`POST /connections/:id/test` effectue une vérification bornée à **3 secondes**
et renvoie toujours `{ "ok": boolean, "message": string }` :

- `http` / `oauth2` : requête `HEAD` (puis `GET` en repli) vers `baseUrl` /
  `tokenUrl` ;
- `database` avec `sqlite` : ouverture du fichier en lecture seule ;
- `postgres`, `redis`, `rabbitmq` : connexion TCP à l'hôte et au port extraits
  de l'URL (5432 / 6379 / 5672 par défaut), fermée immédiatement.

Les messages d'erreur sont fixes : ni stack trace, ni URL, ni secret.

## Variables d'environnement

| Méthode | Route | Rôles |
| --- | --- | --- |
| GET | `/projects/:id/environments/:name/variables` | owner, admin, developer, viewer |
| PUT | `/projects/:id/environments/:name/variables` | owner, admin |
| DELETE | `/projects/:id/environments/:name/variables/:key` | owner, admin |
| DELETE | `/projects/:id/environments/:name/variables?key=...` | owner, admin |

`PUT` accepte `{ "key": "API_TOKEN", "value": "..." }` et met à jour la valeur
existeante (unicité sur `project_id + environment + key`). Les clés ne
contiennent que des lettres majuscules, des chiffres et des underscores.
`GET` renvoie les valeurs masquées ; le plaintext n'est jamais exposé.

Les noms d'environnement acceptent l'identifiant, le nom canonique ou un alias
(`dev`, `stage`, `prod`). L'accès est vérifié par rapport à l'appartenance au
workspace du projet : aucune lecture ou écriture inter-workspace n'est possible.

Les actions sensibles sur les connexions et variables sont enregistrées dans
le journal d'audit du workspace.

## Registre de schémas JSON

Les schémas sont versionnés et immuables : un `PUT` crée **une nouvelle ligne**
(avec un nouvel `id`) et laisse l'ancienne version lisible par son identifiant.

| Méthode | Route | Rôles |
| --- | --- | --- |
| GET | `/projects/:id/schemas` | owner, admin, developer, viewer |
| POST | `/projects/:id/schemas` | owner, admin, developer |
| GET | `/schemas/:id` | owner, admin, developer, viewer |
| PUT | `/schemas/:id` | owner, admin, developer |
| DELETE | `/schemas/:id` | owner, admin, developer |

`POST` accepte `{ name, version?, schemaJson }` (`schema_json` est aussi
accepté). `schemaJson` doit être un objet définissant `type: "object"`, un
objet `properties` ou un `$ref` ; sinon la réponse est `422` avec un code
`INVALID_SCHEMA`. Une paire `(project, name, version)` déjà utilisée donne
`409`. En l'absence de `version`, la version suivante est générée
automatiquement (`1`, `2`, ...).

## Plans, abonnements et limitation de débit

| Méthode | Route | Rôles |
| --- | --- | --- |
| GET / POST | `/projects/:id/plans` | lecture : tous ; écriture : owner, admin, developer |
| GET / PUT / DELETE | `/plans/:id` | lecture : tous ; écriture : owner, admin, developer |
| POST | `/plans/:id/subscribe` ({ apiKeyId }) | owner, admin |
| GET | `/plans/:id/subscriptions` | owner, admin, developer, viewer |
| DELETE | `/subscriptions/:id` | owner, admin |

Un plan porte `name`, `description`, `rate_limit` (requêtes/minute, ≥ 1),
`cost` et `metadataJson`. `POST /apis/:id/execute` accepte soit un bearer token
de workspace, soit un en-tête `x-api-key`. Avec une clé d'API, la clé est
résolue par **hash SHA-256**, l'abonnement actif et le plan sont vérifiés, puis
un compteur atomique par hash et minute UTC est incrémenté. Au-delà de la limite,
la réponse est :

```json
{
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "message": "Rate limit exceeded for the current minute.",
    "traceId": "req_..."
  }
}
```

Le `traceId` correspond à l'en-tête `x-request-id`. Les clés en clair ne sont
jamais journalisées ni persistées ; seules les valeurs hachées alimentent le
compteur. Une clé révoquée ou sans abonnement actif est refusée (401 / 403).

## Import / export de projet

| Méthode | Route | Rôles |
| --- | --- | --- |
| GET | `/projects/:id/export` | owner, admin, developer, viewer |
| POST | `/projects/:id/import` | owner, admin, developer |

L'export renvoie `{ version: 1, apis, schemas, connections, variables }` :
les connexions sont masquées et les variables ne contiennent que des valeurs
masquées. L'import recrée les API et les schémas en conservant leurs
identifiants stables quand ils sont libres (les doublons sont ignorés) et
**n'importe ni secret ni valeur de variable** ; les connexions et variables
sont comptées comme ignorées dans le récapitulatif renvoyé.
