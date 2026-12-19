# 02 — Spécification du langage Weave (`.wv`)

> **Objectif de design :** un développeur web doit comprendre 90 % d'un fichier `.wv` dès la première lecture, tout en découvrant une expressivité impossible en HTML+JS.

## 1. Anatomie d'un programme Weave

Un fichier `.wv` décrit une application collaborative complète en **6 sections déclaratives** (toutes optionnelles sauf `view`) :

1. **`app`** — Métadonnées de l'application (titre, room par défaut, thème).
2. **Déclarations d'état** — `local`, `shared`, `presence`.
3. **`computed`** — Valeurs dérivées purement fonctionnelles (recalculées automatiquement).
4. **`action`** — Fonctions nommées qui mutent l'état (`local`, `shared` ou `presence`).
5. **`view`** — Arbre d'interface réactif lié aux états et événements.
6. **`style`** *(optionnel en V1)* — Surcharges visuelles simples si le thème par défaut ne suffit pas.

## 2. Les trois portées d'état (cœur du langage)

| Mot-clé | Durée de vie | Visibilité | Persistance | Exemple |
|---|---|---|---|---|
| `local` | Onglet courant | Moi uniquement | Mémoire (ou `@persist` localStorage) | `local filtre = "tous"` |
| `shared` | Session / Room | Tous les utilisateurs | IndexedDB + Réseau CRDT | `shared taches = []` |
| `presence` | Tant que connecté | Moi (écriture), autres via `peers` (lecture) | Aucune (éphémère) | `presence curseur = { x: 0, y: 0 }` |

### Variables globales implicites fournies par le langage
- **`me`** *(lecture seule)* : `{ id: string, name: string, color: string, online: bool }` — identité du pair local.
- **`peers`** *(lecture seule)* : liste réactive des **autres** pairs actuellement connectés dans la même room. Chaque élément `p` expose `p.id`, `p.name`, `p.color`, ainsi que tous les champs déclarés en `presence` (ex. `p.curseur`).
- **`peers.count`** : nombre d'autres pairs en ligne.
- **`network`** *(lecture seule)* : `{ online: bool, latency: number, pendingOps: number }` — état temps réel de la synchro.

### Annotations CRDT explicites (optionnelles)
Par défaut, le compilateur **infère** le CRDT adapté. Le développeur peut forcer un comportement avec une annotation :
- `@counter` : force un PN-Counter (`shared score @counter = 0`).
- `@lww` : force un registre Last-Write-Wins (`shared titre @lww = "Sans titre"`).
- `@text` *(V1)* : texte collaboratif caractère par caractère (RGA/YATA) pour éviter d'écraser tout un paragraphe.
- `@unique` : garantit un ensemble sans doublons (OR-Set pur).

## 3. Règles statiques vérifiées à la compilation

C'est ce qui distingue Weave d'un simple moteur de templates : le compilateur bloque les erreurs classiques des systèmes distribués **avant même l'exécution**.

| Code | Règle statique | Exemple interdit | Message d'erreur généré |
|---|---|---|---|
| `E001` | `peers` est strictement en lecture seule | `p.curseur.x = 10` | *Impossible de muter `p.curseur` : l'état des autres pairs (`peers`) est en lecture seule.* |
| `E002` | Conflit d'inférence CRDT | `shared n = 0` avec `n += 1` **et** `n = 10` | *Usage mixte sur `shared n` : `+=` requiert un compteur commutatif (`@counter`), mais `=` écrase la valeur (`@lww`). Ajoutez une annotation explicite ou séparez l'état.* |
| `E003` | Mutation hors `action` ou gestionnaire `on` | `view { count += 1 }` | *Les mutations d'état ne sont autorisées que dans un bloc `action` ou un événement `on`.* |
| `E004` | Variable inconnue ou hors portée | `text(note.inexistant)` | *Champ ou variable introuvable dans la portée courante.* |
| `E005` | Non-déterminisme dans `computed` | `computed r = random()` | *Un bloc `computed` doit être pur et déterministe pour garantir la cohérence réactive.* |
| `W001` | Champ `shared` jamais lu dans la `view` | `shared unused = 0` | *Avertissement : `unused` est synchronisé sur le réseau mais jamais affiché ni utilisé.* |
| `W002` | Mutation haute fréquence sur `shared` | `on move(e) -> sharedPos = ...` | *Avertissement : `on move` s'exécute à 60 Hz. Utilisez `presence` au lieu de `shared` pour éviter de saturer l'historique CRDT.* |

> **Remarque :** l'avertissement `W002` est un véritable garde-fou pédagogique et de performance : si quelqu'un met un curseur de souris en `shared` au lieu de `presence`, le compilateur le prévient immédiatement.

## 4. Grammaire EBNF (cœur V0)

```ebnf
Program       = AppDecl? (StateDecl | ComputedDecl | ActionDecl)* ViewDecl ;

AppDecl       = "app" STRING ("room" STRING)? ;

StateDecl     = ("local" | "shared" | "presence") IDENT Annotation? "=" Expr ;
Annotation    = "@" ("counter" | "lww" | "text" | "unique") ;

ComputedDecl  = "computed" IDENT "=" Expr ;

ActionDecl    = "action" IDENT "(" ParamList? ")" Block ;
ParamList     = IDENT ("," IDENT)* ;

Block         = "{" Stmt* "}" ;
Stmt          = IfStmt | AssignStmt | ExprStmt ;
IfStmt        = "if" Expr Block ("else" Block)? ;
AssignStmt    = Target ("=" | "+=" | "-=") Expr ;
Target        = IDENT ("." IDENT | "[" Expr "]")* ;

ViewDecl      = "view" EventHook* "{" Node* "}" ;
Node          = ForNode | IfNode | ElementNode ;
ForNode       = "for" IDENT "in" Expr "{" Node* "}" ;
IfNode        = "if" Expr "{" Node* "}" ("else" "{" Node* "}")? ;
ElementNode   = IDENT ("(" ArgList? ")")? ("{" Node* "}")? ;

ArgList       = Arg ("," Arg)* ;
Arg           = "on" IDENT ("(" IDENT ")")? ":" (ActionCall | AssignStmt | Block)
              | IDENT ":" Expr
              | Expr ;

EventHook     = "on" IDENT ("(" IDENT ")")? "->" AssignStmt ;

Expr          = LogicOr ;
(* Hiérarchie standard : ||, &&, == !=, < <= > >=, + -, * /, ! -, appels, littéraux,
   tableaux [...], objets { k: v }, interpolation de chaîne "Bonjour ${me.name}" *)
```

## 5. Composants natifs de la `view` (V0)

Pour que toute application compilée soit immédiatement propre et responsive sans écrire une ligne de CSS :

- **Mise en page :** `header`, `main`, `section`, `row`, `col`, `grid`, `card`, `spacer`, `canvas`
- **Affichage :** `title`, `text`, `badge`, `avatar`, `divider`, `empty`
- **Entrées & interactions :** `button`, `input` (avec `bind:`), `textarea`, `checkbox`, `slider`, `select`
- **Collaboratifs natifs :**
  - `cursor(x:, y:, color:, label:)` — curseur distant interpolé fluidement (CSS transform + lissage).
  - `status_bar()` — pastille prête à l'emploi affichant connecté/hors-ligne + nombre d'opérations en attente + avatars des pairs.

## 6. Trois exemples complets commentés

### Exemple 1 — Tableau d'idées collaboratif avec votes et curseurs live (~30 lignes)

```weave
app "Idées en direct" room "brainstorm-1"

shared titre = "Brainstorming Produit"
shared notes = []
presence curseur = { x: 0, y: 0 }
local brouillon = ""
local filtre = ""

computed notesFiltrees = notes.filter(n -> n.texte.contains(filtre))

action ajouter() {
  if brouillon.trim() != "" {
    notes.push({ texte: brouillon.trim(), votes: 0, auteur: me.name })
    brouillon = ""
  }
}

view on move(e) -> curseur = { x: e.x, y: e.y } {
  header {
    input(bind: titre)
    badge("${peers.count + 1} en ligne")
    status_bar()
  }

  row {
    input(bind: brouillon, placeholder: "Proposer une idée...", on enter: ajouter)
    button("Ajouter", on click: ajouter)
  }

  input(bind: filtre, placeholder: "Filtrer localement (privé)...")

  for note in notesFiltrees {
    card {
      text(note.texte)
      badge("par ${note.auteur}")
      row {
        button("▲ ${note.votes}", on click: note.votes += 1)
        button("✕", on click: notes.remove(note))
      }
    }
  }

  for p in peers {
    cursor(x: p.curseur.x, y: p.curseur.y, color: p.color, label: p.name)
  }
}
```

**Ce que fait le compilateur sur cet exemple :**
- `titre` → LWW-Register (édition concurrente résolue par horloge HLC).
- `notes` → OR-List d'objets CRDT Map où le champ `votes` est détecté comme **PN-Counter** (grâce à `note.votes += 1`).
- `brouillon` et `filtre` → 100 % locaux, zéro paquet réseau émis.
- `curseur` → canal `presence` bridé à 30 Hz, effacé dès que le pair ferme sa fenêtre.

---

### Exemple 2 — Liste de courses 100 % hors-ligne (supermarché sans réseau)

```weave
app "Courses Famille" room "maison"

shared articles = []
local nouvelArticle = ""

computed restants = articles.filter(a -> !a.pris).count

action ajouter() {
  if nouvelArticle.trim() != "" {
    articles.push({ nom: nouvelArticle.trim(), qte: 1, pris: false })
    nouvelArticle = ""
  }
}

view {
  header {
    title("Courses (${restants} restants)")
    status_bar()
  }

  row {
    input(bind: nouvelArticle, placeholder: "Ajouter un produit...", on enter: ajouter)
    button("+", on click: ajouter)
  }

  for item in articles {
    row {
      checkbox(bind: item.pris)
      text(item.nom)
      button("-", on click: item.qte -= 1)
      badge("${item.qte}")
      button("+", on click: item.qte += 1)
      button("Suppr", on click: articles.remove(item))
    }
  }
}
```

> Deux personnes font les courses dans un magasin sans 4G : l'une coche le lait et augmente les pommes de `+2`, l'autre ajoute du pain et augmente les pommes de `+1`. Dès que le réseau revient, la liste fusionne avec **lait coché, pain ajouté, et pommes = 4**.

---

### Exemple 3 — Tableau de post-its déplaçables en temps réel

```weave
app "Post-its Live" room "atelier"

shared postits = []
presence curseur = { x: 0, y: 0 }
local selection = null

action creer(e) {
  postits.push({ x: e.x, y: e.y, texte: "Nouvelle note", couleur: me.color })
}

view on move(e) -> curseur = { x: e.x, y: e.y } {
  header {
    title("Double-cliquez pour poser un post-it")
    badge("${postits.count} notes • ${peers.count + 1} présents")
  }

  canvas(on dblclick(e): creer(e)) {
    for note in postits {
      card(x: note.x, y: note.y, color: note.couleur,
           on drag(e): { note.x = e.x; note.y = e.y }) {
        textarea(bind: note.texte)
        button("✕", on click: postits.remove(note))
      }
    }

    for p in peers {
      cursor(x: p.curseur.x, y: p.curseur.y, color: p.color, label: p.name)
    }
  }
}
```
