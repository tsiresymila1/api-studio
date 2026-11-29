# Intégrations — API Studio

Toutes les intégrations se configurent depuis **Access → Connections** et **Access → Environment variables**. Aucun secret n'est renvoyé au frontend après sa création : les valeurs sont chiffrées au repos (AES-256-GCM) et masquées dans les réponses.

## 1. Variables d'environnement

1. Sélectionner le projet et l'environnement (`development`, `staging`, `production`).
2. Dans le tableau *Environment variables*, saisir une clé (majuscules, chiffres, `_`) et une valeur.
3. Cliquer sur **Save**. La valeur est chiffrée ; la liste affiche uniquement un masque.

Usage : référencer la variable depuis une configuration de nœud avec `{{env.MA_CLE}}` (le moteur la résout côté serveur, jamais dans le navigateur).

## 2. Connexions

Types pris en charge : `http`, `oauth2`, `database`, `redis`, `rabbitmq`.

### HTTP / REST
```json
{ "baseUrl": "https://api.example.com", "headers": { "Accept": "application/json" }, "token": "..." }
```
Le nœud *HTTP Request* peut référencer la connexion par son identifiant.

### OAuth 2.0
```json
{
  "tokenUrl": "https://auth.example.com/oauth/token",
  "clientId": "...",
  "clientSecret": "...",
  "scope": "read write",
  "grantType": "client_credentials"
}
```
Le secret est chiffré et masqué. Le control-plane gère le cycle de vie du token côté serveur.

### Base de données
```json
{ "driver": "sqlite", "url": "file:data/app.db" }
```
Pour PostgreSQL : `{ "driver": "postgres", "url": "postgres://user:pass@host:5432/db" }`.

Le nœud *Database Query* travaille sur des datasets intégrés au plan ; la connexion sert aux opérations côté control-plane et aux futurs connecteurs du runtime.

### Redis
```json
{ "url": "redis://localhost:6379" }
```

### RabbitMQ
```json
{ "url": "amqp://localhost:5672", "queue": "api-studio.events" }
```

Après création, utiliser **Test** pour vérifier la connectivité (timeout 3 s). Le résultat ne contient jamais le secret.

## 3. Sécurité

- Définir `API_STUDIO_ENCRYPTION_KEY` en production. La valeur par défaut est réservée au développement local.
- Les rôles `owner`/`admin` peuvent créer, modifier et tester les connexions ; `developer` peut les utiliser ; `viewer` et `consumer` n'y ont pas accès.
- Aucune clé privée, token ou mot de passe n'est journalisé.
- Les événements SSE et les traces ne contiennent que des identifiants et statuts.

## 4. Ajouter un nouveau type de connexion

1. Étendre le validateur de configuration dans `apps/control-api/src/connections.ts`.
2. Ajouter la fiche correspondante dans `apps/web/src/components/IntegrationsPanel.tsx`.
3. Ajouter un test de connectivité borné et un test unitaire sans réseau externe.
4. Documenter le contrat ici.
