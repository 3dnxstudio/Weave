export interface PlaygroundTemplate {
  id: string;
  label: string;
  description: string;
  source: string;
}

export const TEMPLATES: PlaygroundTemplate[] = [
  {
    id: "idees",
    label: "Idées en direct",
    description: "Votes PN-Counter, filtre local privé et curseurs presence",
    source: `app "Idées en direct" room "brainstorm-1"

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
    badge("\${peers.count + 1} en ligne")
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
      badge("par \${note.auteur}")
      row {
        button("▲ \${note.votes}", on click: note.votes += 1)
        button("✕", on click: notes.remove(note))
      }
    }
  }

  for p in peers {
    cursor(x: p.curseur.x, y: p.curseur.y, color: p.color, label: p.name)
  }
}
`
  },
  {
    id: "courses",
    label: "Courses hors-ligne",
    description: "Liste collaborative avec quantités PN-Counter (initial = 1)",
    source: `app "Courses Famille" room "maison"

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
    title("Courses (\${restants} restants)")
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
      badge("\${item.qte}")
      button("+", on click: item.qte += 1)
      button("Suppr", on click: articles.remove(item))
    }
  }
}
`
  },
  {
    id: "postits",
    label: "Post-its Live",
    description: "Canvas partagé avec double-clic, drag & drop et curseurs",
    source: `app "Post-its Live" room "atelier"

shared postits = []
presence curseur = { x: 0, y: 0 }
local selection = null

action creer(e) {
  postits.push({ x: e.x, y: e.y, texte: "Nouvelle note", couleur: me.color })
}

view on move(e) -> curseur = { x: e.x, y: e.y } {
  header {
    title("Double-cliquez pour poser un post-it")
    badge("\${postits.count} notes • \${peers.count + 1} présents")
    status_bar()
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
`
  },
  {
    id: "diagnostics",
    label: "Démo Erreurs (E001/E002)",
    description: "Montre les vérifications statiques du compilateur distribué",
    source: `app "Test Diagnostics"

shared score = 0
presence curseur = { x: 0, y: 0 }

action voter() { score += 1 }
action reset() { score = 0 }

view on move(e) -> score += 1 {
  for p in peers {
    button("Muter pair", on click: p.curseur.x = 0)
  }
  text("Score : \${score}")
}
`
  }
];
