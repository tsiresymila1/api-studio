# Feature Specification: API Studio plateforme complète

**Feature Branch**: `001-full-api-studio`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "On peut commencer à travailler sur cela ? fait l'implementation de full features" — transformer le boilerplate API Studio en plateforme complète selon les étapes du README.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Composer et configurer un workflow (Priority: P1)

Un utilisateur ouvre l'éditeur, ajoute des étapes depuis une bibliothèque, les relie dans l'ordre voulu et configure chaque étape via un formulaire adapté à son type. Il voit immédiatement les erreurs de son graphe et peut corriger la configuration avant de continuer.

**Why this priority**: Sans édition configurables et validation, aucune autre fonctionnalité ne peut produire un résultat fiable.

**Independent Test**: Ouvrir l'éditeur, ajouter un déclencheur, une validation, une transformation et une réponse, les relier, configurer la transformation et vérifier qu'aucune erreur de graphe ne reste affichée.

**Acceptance Scenarios**:

1. **Given** un canvas vide, **When** l'utilisateur ajoute des étapes et les relie, **Then** chaque étape apparaît avec ses points de connexion compatibles et la configuration est conservée.
2. **Given** une étape sélectionnée, **When** l'utilisateur modifie ses champs, **Then** le formulaire reflète le type exact de l'étape et signale les champs obligatoires manquants.
3. **Given** un graphe avec un cycle ou une étape sans déclencheur, **When** l'utilisateur demande la validation, **Then** la liste des problèmes identifie précisément l'étape ou la connexion fautive.

---

### User Story 2 - Sauvegarder, valider et publier une API (Priority: P1)

L'utilisateur sauvegarde son brouillon, le fait valider puis publie une version exécutable. La publication fige le workflow : toute modification ultérieure crée un nouveau brouillon sans altérer la version publiée.

**Why this priority**: La publication est le pont entre la conception et l'exécution réelle.

**Independent Test**: Créer un brouillon, le publier, modifier le brouillon puis vérifier que la version publiée reste inchangée et consultable.

**Acceptance Scenarios**:

1. **Given** un brouillon valide, **When** l'utilisateur publie, **Then** une version immuable est enregistrée et un événement de publication est émis.
2. **Given** un brouillon invalide, **When** l'utilisateur tente de publier, **Then** la publication est refusée avec la liste des raisons et aucune version n'est créée.
3. **Given** une API publiée, **When** l'utilisateur recharge l'éditeur, **Then** le brouillon et la version publiée sont restaurés.

---

### User Story 3 - Tester et exécuter réellement un endpoint (Priority: P1)

L'utilisateur saisit une requête de test (méthode, chemin, en-têtes, corps), lance l'exécution et obtient la réponse réelle produite par le workflow, avec le détail des étapes traversées. Le même workflow est également disponible comme endpoint public permanent servi par le runtime.

**Why this priority**: C'est la finalité du produit : une API conçue visuellement doit répondre réellement.

**Independent Test**: Depuis le brouillon publié, exécuter une requête de test puis appeler l'endpoint public avec la même requête et comparer les réponses.

**Acceptance Scenarios**:

1. **Given** un workflow publié, **When** l'utilisateur exécute une requête de test conforme, **Then** la réponse contient le statut, les en-têtes et le corps attendus.
2. **Given** une requête dont le corps ne respecte pas la validation, **When** l'exécution démarre, **Then** une réponse d'erreur structurée est renvoyée sans appeler les étapes suivantes.
3. **Given** un endpoint publié, **When** un client externe l'appelle, **Then** le runtime renvoie une réponse identique à celle du test interne.

---

### User Story 4 - Suivre les événements en temps réel (Priority: P2)

Un utilisateur abonné à un flux temps réel voit apparaître les publications et les exécutions au fur et à mesure, sans rafraîchir la page.

**Why this priority**: Utile pour observer une API en débogage, mais non bloquant pour la conception et l'exécution.

**Independent Test**: Ouvrir un client du flux d'événements, publier une API puis exécuter un test, et vérifier que deux événements distincts arrivent avec leurs identifiants.

**Acceptance Scenarios**:

1. **Given** un client abonné, **When** une API est publiée, **Then** un événement de publication est diffusé.
2. **Given** un client abonné, **When** un test est exécuté, **Then** un événement d'exécution contenant le statut est diffusé.

### Edge Cases

- Un graphe vide, avec des identifiants d'étapes dupliqués ou avec une connexion vers une étape inexistante doit être refusé avant compilation.
- Une connexion entre deux points incompatibles (par exemple deux sorties) doit être signalée.
- Une étape de transformation dont l'expression référence un champ inexistant doit produire une valeur vide plutôt qu'une erreur fatale, sauf règle explicite.
- Une requête externe échouant (timeout, erreur HTTP) doit être convertie en réponse d'erreur structurée.
- Si le service d'exécution principal est indisponible, le test interne doit continuer à fonctionner avec l'exécuteur local.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Le système DOIT exposer une bibliothèque d'étapes typée, chacune avec ses points d'entrée/sortie, sa configuration par défaut et ses règles de validation.
- **FR-002**: Le système DOIT permettre d'ajouter, déplacer, connecter et supprimer des étapes sur un canvas visuel.
- **FR-003**: Le système DOIT afficher un formulaire de configuration adapté au type de l'étape sélectionnée et enregistrer les modifications.
- **FR-004**: Le système DOIT valider les doublons d'identifiants, les connexions orphelines, les ports incompatibles, la présence d'un déclencheur et d'une réponse, l'absence de cycles et la configuration de chaque étape.
- **FR-005**: Le système DOIT compiler un workflow valide en un plan d'exécution ordonné et déterministe, sans étape inatteignable.
- **FR-006**: Le système DOIT persister les brouillons et les versions publiées et les restituer après rechargement.
- **FR-007**: Le système DOIT exécuter le plan compilé pour simuler une requête et produire une réponse structurée (statut, en-têtes, corps).
- **FR-008**: Le système DOIT servir les API publiées sur des endpoints publics permanents via un runtime HTTP dédié.
- **FR-009**: Le système DOIT prendre en charge au minimum les étapes : déclencheur HTTP, validation, transformation, interrogation de données, appel HTTP externe et réponse HTTP.
- **FR-010**: Le système DOIT émettre des événements de publication et d'exécution et les diffuser à des clients abonnés.
- **FR-011**: Le système DOIT signaler toute erreur de graphe ou d'exécution sous forme de message lisible associé à l'étape concernée.
- **FR-012**: Les opérations de création, validation, compilation, publication et exécution DOIVENT être vérifiables automatiquement par des tests reproductibles sans service externe.

### Key Entities *(include if feature involves data)*

- **API / Workflow** : définition nommée, avec identifiant, chemin de base, liste d'étapes et connexions ; possède un brouillon et zéro ou plusieurs versions publiées.
- **Étape (node)** : unité de traitement typée avec position, configuration et ports d'entrée/sortie.
- **Connexion (edge)** : lien orienté entre une sortie d'étape et une entrée d'étape.
- **Plan d'exécution** : représentation compilée et ordonnée d'une version publiée, contenant les étapes, leurs configurations et les jeux de données nécessaires.
- **Événement** : notification horodatée de publication ou d'exécution, sans donnée sensible.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Un utilisateur peut concevoir, publier et tester un workflow complet en moins de 5 minutes depuis un canvas vide.
- **SC-002**: 100 % des workflows invalides (cycle, port incompatible, configuration manquante, étape obligatoire absente) sont refusés avant publication avec un message associé à la cause.
- **SC-003**: Pour un même plan publié, la réponse du test interne et celle de l'endpoint public sont identiques dans 100 % des cas de test définis.
- **SC-004**: Toutes les opérations principales (sauvegarde, validation, compilation, publication, exécution) sont couvertes par des tests automatiques reproductibles en local.
- **SC-005**: Un client abonné reçoit les événements de publication et d'exécution en moins de 2 secondes après l'action.

## Assumptions

- Le produit reste un boilerplate local de démonstration : aucune authentification ni gestion des rôles dans cette passe.
- Les utilisateurs travaillent sur une machine disposant des outils de développement nécessaires et d'un navigateur web.
- Le stockage est local au poste de développement ; aucun service de base de données externe n'est requis pour les tests.
- Le plugin « Database Query » opère sur des jeux de données intégrés au plan, afin de garantir un comportement identique entre les exécuteurs.
- Les expressions de transformation sont limitées à un langage de chemins et littéraux sûr, sans exécution de code arbitraire.
- Le composant temps réel est un service distinct qui consomme les événements du système central.
