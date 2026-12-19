# 04 — Architecture du compilateur et du runtime

## 1. Choix de la pile : TypeScript « Isomorphe »

Écrire le compilateur **et** le runtime en **TypeScript strict (zéro dépendance framework)** offre un avantage décisif pour ce challenge :

1. **Même compilateur partout** : il tourne en CLI Node.js (`weave build`, `weave dev`) **et** directement dans le navigateur pour le Playground interactif, sans serveur de compilation ni temps d'attente.
2. **Écosystème natif du Web** : génération directe de JavaScript ES Modules propre, inspectable et débogable dans les DevTools.
3. **Rapidité de développement** : tests unitaires et fuzzing CRDT ultra-rapides avec Vitest.

## 2. Découpage en packages (Monorepo léger)

```text
weave/
├── packages/
│   ├── crdt/          # Noyau mathématique pur (HLC, LWW, PNCounter, Map, ORList, Doc)
│   ├── compiler/      # Lexer -> Parser -> AST -> Analyzer/Inferrer -> JS Codegen
│   ├── runtime/       # Moteur DOM réactif fin + Transports + IndexedDB (< 10 Ko gzip)
│   ├── relay/         # Micro-serveur relais WebSocket (~60 lignes, aveugle au métier)
│   ├── cli/           # Commande `weave dev`, `weave build`, `weave check`
│   └── playground/    # Démo Web split-screen (Éditeur + 2 clients + Simulateur réseau)
├── examples/          # Fichiers .wv de démonstration (idees.wv, courses.wv, postits.wv)
└── tests/             # Tests de convergence CRDT (fuzzing) + tests compilateur
```

> **Règle d'or d'architecture :** `packages/crdt` et `packages/compiler` n'importent **jamais** `window` ni `document`. Ils sont 100 % purs et testables en quelques millisecondes.

## 3. Pipeline du compilateur (5 étapes)

```text
Source (.wv)
   │
   ▼
[1. Lexer]         → Flux de tokens avec SourceSpan { line, col, offset, length }
   │                 (gère les chaînes interpolées "Bonjour ${me.name}")
   ▼
[2. Parser]        → AST typé (descente récursive + Pratt parser pour les expressions)
   │
   ▼
[3. Analyzer]      → Table des symboles (local / shared / presence / computed / action)
   │                 Vérification statique (E001–E005, W001–W002)
   │                 Inférence CRDT (analyse de tous les sites d'écriture)
   ▼
[4. DepGraph]      → Carte des dépendances réactives : quel nœud DOM lit quelle variable
   │
   ▼
[5. Codegen JS]    → Module ES autonome important `@weave/runtime`
                     + SourceMap / schéma CRDT JSON inspectable par le Playground
```

### Zoom sur l'étape 3 : l'inférence CRDT
Pour chaque variable `shared`, l'analyseur collecte l'ensemble des chemins mutés et des opérateurs utilisés dans les `action` et les `on ...`:
- `notes.push({ texte: ..., votes: 0 })` + `note.votes += 1`
  → Schéma inféré automatiquement :
  ```json
  {
    "notes": {
      "kind": "or-list",
      "item": {
        "kind": "crdt-map",
        "fields": {
          "texte": { "kind": "lww" },
          "votes": { "kind": "pn-counter" }
        }
      }
    }
  }
  ```
Ce schéma est **embarqué dans le code généré** et **affiché en direct dans le Playground** : le spectateur voit le compilateur déduire la topologie CRDT en temps réel pendant qu'il tape !

## 4. À quoi ressemble le JavaScript généré ?

Pour un mini-programme Weave :
```weave
app "Compteur"
shared clicks = 0
view {
  button("Clics : ${clicks}", on click: clicks += 1)
}
```

Le compilateur génère un module ES lisible et compact :
```js
import { createApp, h, bindText } from "@weave/runtime";

export function mount(root, options) {
  const app = createApp({
    name: "Compteur",
    room: options.room ?? "default",
    transport: options.transport,
    schema: {
      shared: { clicks: { kind: "pn-counter", initial: 0 } },
      local: {},
      presence: {}
    }
  });

  const btn = h("button");
  btn.addEventListener("click", () => app.shared.clicks.add(1));
  app.effect(["shared.clicks"], () => {
    bindText(btn, `Clics : ${app.shared.clicks.value()}`);
  });

  root.replaceChildren(btn);
  return app;
}
```

**Points clés de cette sortie :**
- Aucun Virtual DOM : `app.effect(["shared.clicks"], ...)` ne met à jour que le nœud texte concerné.
- Lisible par un humain : dans le Playground, un onglet « JS généré + Schéma CRDT » permet de prouver qu'il n'y a aucune magie cachée.

## 5. Diagnostics d'erreurs soignés (façon Rust / Elm)

Un langage crédible se reconnaît à la qualité de ses erreurs. Chaque nœud AST conserve son `SourceSpan`, permettant d'afficher :

```text
Erreur [E002] : Conflit d'inférence CRDT sur la variable partagée 'votes'
  --> idees.wv:8:5
   |
 3 | shared votes = 0
   |        ----- déclarée ici
 ...
 6 | action voter() { votes += 1 }
   |                  ---------- utilisé comme compteur commutatif (+=)
 8 | action reset() { votes = 0 }
   |                  ^^^^^^^^^ écrasement direct (=) incompatible avec un compteur
   |
   = aide : Ajoutez '@lww' si vous souhaitez un écrasement simple, ou utilisez
            un compteur dédié si vous voulez préserver les votes hors-ligne.
```

## 6. Le Runtime léger (`@weave/runtime`)

Objectif de budget : **< 10 Ko gzippé** (CRDT + réactivité + transports + thème CSS par défaut inclus).

- **Signal engine minimal** (~80 lignes) : abonnements par chemin (`shared.titre`, `shared.notes.*`, `local.filtre`, `peers`).
- **List reconciliation par `itemId`** : dans un `for note in notes`, chaque carte DOM est indexée par le `note.id` du CRDT → quand quelqu'un ajoute ou vote sur une autre carte, l'`input` dans lequel tu es en train de taper **ne perd jamais le focus**.
- **Design system intégré** : une feuille de style propre et moderne (variables CSS, dark/light mode automatique, cartes, boutons, curseurs fluides avec étiquette colorée) est injectée par défaut pour qu'une app de 20 lignes ait immédiatement un rendu soigné.
