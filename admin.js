// Écran d'admin de Grouille (grouille.fr/admin). Fichier fixe du site ; scripts/site.mjs fabrique admin.html, qui donne
// aussi window.GROUILLE (adresse du projet Supabase et clé publique, la même que dans l'appli).
// Aucune bibliothèque : des appels directs à Supabase (Auth, base, stockage). Rien n'est vérifié ici : c'est la base
// qui refuse tout à qui n'est pas admin (schema.sql, partie 63 ; 2e code TOTP seulement si son compte l'exige). La page ne fait que montrer.
// Ce que les élèves ont écrit (pseudos, restos, phrases) n'est jamais mis en HTML : toujours en texte (pas d'injection).
// Connexion gardée dans l'onglet seulement (sessionStorage), et coupée après 30 minutes sans rien faire.
(function () {
  'use strict';
  var CFG = window.GROUILLE || {};
  var URL_ = CFG.url, CLE = CFG.cle;
  var racine = document.getElementById('admin');
  var CLE_SESSION = 'grouille-admin';
  var INACTIF_MS = 30 * 60 * 1000;
  var session = null;
  var dernierGeste = Date.now();
  var ecoles = null;
  var contextes = CFG.contextes || [];

  // ---------- Petits outils ----------
  function el(tag, attrs, enfants) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'value') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    });
    [].concat(enfants || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      e.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    });
    return e;
  }
  function vider(e) { while (e.firstChild) e.removeChild(e.firstChild); return e; }
  function date(t) {
    if (!t) return '';
    var d = new Date(t);
    return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' +
      d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }
  var statut = el('p', { class: 'admin-statut', role: 'status', 'aria-live': 'polite' });
  function dire(t, erreur) { statut.textContent = t || ''; statut.className = 'admin-statut' + (erreur ? ' erreur' : ''); }

  var MOTIFS = {
    visage: 'visage reconnaissable', choquant: 'choquant', mechant: 'méchant', autre: 'autre',
    harcelement: 'harcèlement', menace: 'menace', adulte: 'adulte', faux: 'faux compte',
  };
  function motifs(m) {
    return Object.keys(m || {}).map(function (k) { return (MOTIFS[k] || k) + ' × ' + m[k]; }).join(', ');
  }
  function ecole(id) {
    if (id === null || id === undefined) return 'sans établissement';
    if (!ecoles || !ecoles.n[id]) return 'établissement n° ' + id;
    return ecoles.n[id] + (ecoles.c[ecoles.v[id]] ? ', ' + ecoles.c[ecoles.v[id]] : '');
  }
  function chargerEcoles() {
    if (ecoles) return Promise.resolve();
    return fetch('admin-ecoles.json').then(function (r) { return r.json(); })
      .then(function (d) { ecoles = d; }).catch(function () { /* on montre le numéro */ });
  }

  // ---------- Connexion (Supabase Auth) ----------
  function garder(s) {
    session = s ? { a: s.access_token, r: s.refresh_token, f: Date.now() + (s.expires_in || 3600) * 1000 } : null;
    if (session) sessionStorage.setItem(CLE_SESSION, JSON.stringify(session)); else sessionStorage.removeItem(CLE_SESSION);
  }
  try { session = JSON.parse(sessionStorage.getItem(CLE_SESSION) || 'null'); } catch (e) { session = null; }

  function auth(chemin, corps, methode, sansJeton) {
    var h = { apikey: CLE, 'Content-Type': 'application/json' };
    if (session && !sansJeton) h.Authorization = 'Bearer ' + session.a;
    return fetch(URL_ + '/auth/v1/' + chemin, { method: methode || 'POST', headers: h, body: corps ? JSON.stringify(corps) : undefined })
      .then(function (r) {
        return r.text().then(function (t) {
          var d = null; try { d = t ? JSON.parse(t) : null; } catch (e) { d = null; }
          if (!r.ok) { var err = new Error((d && (d.msg || d.message || d.error_description)) || ('erreur ' + r.status)); err.status = r.status; err.code = d && (d.error_code || d.code); throw err; }
          return d;
        });
      });
  }
  // Un seul rafraîchissement à la fois (plusieurs appels partent souvent ensemble).
  var enCours = null;
  function rafraichir() {
    if (!session) return Promise.reject(new Error('deconnecte'));
    if (session.f - Date.now() > 60000) return Promise.resolve();
    if (!enCours) {
      enCours = auth('token?grant_type=refresh_token', { refresh_token: session.r }, 'POST', true).then(garder)
        .catch(function () { deconnecter('Connexion expirée : reconnecte-toi.'); throw new Error('deconnecte'); })
        .then(function () { enCours = null; }, function (e) { enCours = null; throw e; });
    }
    return enCours;
  }
  function deconnecter(message) {
    var s = session;
    garder(null);
    if (s) fetch(URL_ + '/auth/v1/logout', { method: 'POST', headers: { apikey: CLE, Authorization: 'Bearer ' + s.a } }).catch(function () {});
    ecranConnexion(message);
  }
  ['click', 'keydown'].forEach(function (t) { document.addEventListener(t, function () { dernierGeste = Date.now(); }); });
  setInterval(function () {
    if (session && Date.now() - dernierGeste > INACTIF_MS) deconnecter('Déconnecté après 30 minutes sans rien faire.');
  }, 30000);

  // Base : fonctions (rpc) et tables (PostgREST). Le jeton est rafraîchi avant si besoin.
  function api(chemin, opts) {
    opts = opts || {};
    return rafraichir().then(function () {
      var h = { apikey: CLE, Authorization: 'Bearer ' + session.a, 'Content-Type': 'application/json' };
      if (opts.prefer) h.Prefer = opts.prefer;
      return fetch(URL_ + chemin, { method: opts.methode || 'GET', headers: h, body: opts.corps !== undefined ? JSON.stringify(opts.corps) : undefined });
    }).then(function (r) {
      return r.text().then(function (t) {
        var d = null; try { d = t ? JSON.parse(t) : null; } catch (e) { d = null; }
        if (r.status === 401) { deconnecter('Connexion expirée : reconnecte-toi.'); throw new Error('deconnecte'); }
        if (!r.ok) throw new Error((d && (d.message || d.error)) || ('erreur ' + r.status));
        return d;
      });
    });
  }
  function rpc(nom, args) { return api('/rest/v1/rpc/' + nom, { methode: 'POST', corps: args || {} }); }
  function liens(chemins) {
    if (!chemins.length) return Promise.resolve({});
    return api('/storage/v1/object/sign/photos', { methode: 'POST', corps: { expiresIn: 900, paths: chemins } })
      .then(function (l) {
        var m = {};
        (l || []).forEach(function (x) { if (x.signedURL) m[x.path] = URL_ + '/storage/v1' + x.signedURL; });
        return m;
      }).catch(function () { return {}; });
  }
  function echec(e) { if (e && e.message !== 'deconnecte') dire('Raté : ' + e.message, true); }

  function bouton(texte, action, classe) {
    var b = el('button', { type: 'button', class: 'bouton petit' + (classe ? ' ' + classe : ''), text: texte });
    b.addEventListener('click', function () {
      b.disabled = true;
      Promise.resolve().then(action).catch(echec).then(function () { b.disabled = false; });
    });
    return b;
  }

  function ecranConnexion(message) {
    vider(racine);
    var email = el('input', { type: 'email', autocomplete: 'email', required: true, id: 'a-email' });
    var code = el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '8', id: 'a-code' });
    var etape2 = el('div', { hidden: true }, [el('label', { for: 'a-code', text: 'Code reçu par e-mail' }), code]);
    var envoye = false;
    var f = el('form', { class: 'admin-form' }, [
      el('label', { for: 'a-email', text: 'Adresse e-mail du compte admin' }), email, etape2,
      el('button', { type: 'submit', class: 'bouton', text: 'Recevoir un code' }),
    ]);
    f.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var b = f.querySelector('button'); b.disabled = true;
      var p = !envoye
        ? auth('otp', { email: email.value.trim().toLowerCase(), create_user: false }).then(function () {
          envoye = true; etape2.hidden = false; email.disabled = true; b.textContent = 'Valider le code'; code.focus();
          dire('Code envoyé (s’il s’agit bien d’un compte Grouille).');
        })
        : auth('verify', { type: 'email', email: email.value.trim().toLowerCase(), token: code.value.trim() }).then(function (s) {
          garder(s); return apresConnexion();
        });
      p.catch(function (e) {
        // Adresse inconnue : même message qu'une adresse connue (on ne dit pas qui a un compte).
        if (!envoye && e.status === 422) { envoye = true; etape2.hidden = false; email.disabled = true; b.textContent = 'Valider le code'; dire('Code envoyé (s’il s’agit bien d’un compte Grouille).'); return; }
        dire(envoye ? 'Code refusé ou trop vieux.' : 'Envoi raté : ' + e.message, true);
      }).then(function () { b.disabled = false; });
    });
    racine.appendChild(el('h1', { text: 'Admin Grouille' }));
    racine.appendChild(el('p', { text: 'Réservé à l’équipe : connexion avec le code reçu par e-mail.' }));
    racine.appendChild(f);
    racine.appendChild(statut);
    dire(message || '');
  }

  // 2e code (TOTP) : on l'installe la 1re fois, puis on le demande à chaque connexion.
  function apresConnexion() {
    return rpc('admin_moi').then(function (m) {
      if (!m || !m.admin) { deconnecter('Ce compte n’est pas admin.'); return; }
      if (m.ok) { ecranAdmin(); return; }
      return auth('user', null, 'GET').then(function (u) {
        var fs = (u.factors || []).filter(function (x) { return x.factor_type === 'totp'; });
        var ok = fs.filter(function (x) { return x.status === 'verified'; })[0];
        if (ok) { ecranCode(ok.id, null); return; }
        // Une installation pas finie (page fermée avant le code) : on l'efface et on recommence.
        return Promise.all(fs.map(function (x) { return auth('factors/' + x.id, null, 'DELETE').catch(function () {}); }))
          .then(function () { return auth('factors', { factor_type: 'totp', friendly_name: 'Admin Grouille ' + new Date().toISOString().slice(0, 10) }); })
          .then(function (n) { ecranCode(n.id, n.totp); });
      });
    });
  }
  function ecranCode(facteur, totp) {
    vider(racine);
    racine.appendChild(el('h1', { text: totp ? 'Installe ton 2e code' : 'Ton 2e code' }));
    if (totp) {
      racine.appendChild(el('p', { text: 'Scanne ce QR code avec ton appli d’authentification (Google Authenticator, Microsoft Authenticator, 1Password…), puis tape le code à 6 chiffres qu’elle affiche.' }));
      racine.appendChild(el('img', { src: totp.qr_code, alt: 'QR code à scanner', width: '200', height: '200', class: 'admin-qr' }));
      racine.appendChild(el('p', { class: 'petit' }, ['Ou tape cette clé dans l’appli : ', el('code', { text: totp.secret })]));
    } else {
      racine.appendChild(el('p', { text: 'Tape le code à 6 chiffres de ton appli d’authentification.' }));
    }
    var code = el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', id: 'a-totp' });
    var f = el('form', { class: 'admin-form' }, [el('label', { for: 'a-totp', text: 'Code à 6 chiffres' }), code,
      el('button', { type: 'submit', class: 'bouton', text: 'Valider' })]);
    f.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var b = f.querySelector('button'); b.disabled = true;
      auth('factors/' + facteur + '/challenge', {})
        .then(function (c) { return auth('factors/' + facteur + '/verify', { challenge_id: c.id, code: code.value.trim() }); })
        .then(function (s) { garder(s); return rpc('admin_moi'); })
        .then(function (m) { if (m && m.ok) ecranAdmin(); else dire('Le 2e code n’a pas été pris en compte.', true); })
        .catch(function () { dire('Code refusé. Attends le suivant et réessaie.', true); })
        .then(function () { b.disabled = false; });
    });
    racine.appendChild(f);
    racine.appendChild(el('p', {}, [bouton('Se déconnecter', function () { deconnecter(); }, 'discret')]));
    racine.appendChild(statut);
    dire('');
    code.focus();
  }

  // ---------- L'écran d'admin ----------
  var ONGLETS = [
    ['signalements', 'Signalements'], ['retours', 'Messages'], ['photos', 'Photos'], ['chiffres', 'Chiffres'], ['eleves', 'Élèves'],
    ['classements', 'Classements'], ['grouillou', 'Grouillou et Miso'], ['appli', 'Réglages de l’appli'], ['journal', 'Journal'],
  ];
  var panneau, nav, nbRetours;
  function ecranAdmin() {
    vider(racine);
    chargerEcoles();
    nav = el('nav', { class: 'admin-onglets', 'aria-label': 'Rubriques' });
    ONGLETS.forEach(function (o) {
      nav.appendChild(el('button', { type: 'button', class: 'admin-onglet', 'data-o': o[0], onclick: function () { ouvrir(o[0]); } },
        [o[1], o[0] === 'retours' ? (nbRetours = el('span', { class: 'admin-compte', hidden: true })) : '']));
    });
    compterRetours();
    panneau = el('section', { class: 'admin-panneau' });
    racine.appendChild(el('div', { class: 'admin-haut' }, [el('h1', { text: 'Admin Grouille' }),
      bouton('Se déconnecter', function () { deconnecter('Déconnecté.'); }, 'discret')]));
    racine.appendChild(nav);
    racine.appendChild(statut);
    racine.appendChild(panneau);
    ouvrir((location.hash || '').slice(1) || 'signalements');
  }
  function ouvrir(o) {
    if (!VUES[o]) o = 'signalements';
    if (history.replaceState) history.replaceState(null, '', '#' + o);
    [].forEach.call(nav.children, function (b) { b.setAttribute('aria-current', b.getAttribute('data-o') === o ? 'page' : 'false'); });
    vider(panneau);
    dire('Chargement…');
    Promise.resolve().then(function () { return VUES[o](panneau); }).then(function () { dire(''); }).catch(echec);
  }

  // Le nombre de bugs et idées pas encore vus, sur l'onglet (« 99+ » au-delà : la liste vient par pages de 100).
  function compterRetours() {
    var b = nbRetours;
    if (!b) return Promise.resolve();
    return rpc('admin_retours', { filtre: 'nouveau' }).then(function (l) {
      var n = l.length;
      b.textContent = n >= 100 ? '99+' : String(n);
      b.hidden = n === 0;
      b.setAttribute('aria-label', n + ' nouveau' + (n > 1 ? 'x' : ''));
    }).catch(function () { b.hidden = true; });
  }

  function carte(enfants, classe) { return el('div', { class: 'admin-carte' + (classe ? ' ' + classe : '') }, enfants); }
  function etiquette(t, classe) { return el('span', { class: 'admin-etiquette' + (classe ? ' ' + classe : ''), text: t }); }

  // Signalements : avis et élèves, à traiter ou déjà traités.
  var traites = false;
  function vueSignalements(p) {
    return Promise.all([rpc('admin_signalements', { traites: traites }), chargerEcoles()]).then(function (r) {
      var d = r[0];
      p.appendChild(el('div', { class: 'admin-barre' }, [
        el('button', { type: 'button', class: 'bouton petit' + (traites ? ' discret' : ''), text: 'À traiter', onclick: function () { traites = false; ouvrir('signalements'); } }),
        el('button', { type: 'button', class: 'bouton petit' + (traites ? '' : ' discret'), text: 'Déjà traités', onclick: function () { traites = true; ouvrir('signalements'); } }),
      ]));
      p.appendChild(el('h2', { text: 'Avis signalés (' + d.avis.length + ')' }));
      if (!d.avis.length) p.appendChild(el('p', { text: traites ? 'Aucun.' : 'Rien à traiter.' }));
      var g = el('div', { class: 'admin-grille' });
      p.appendChild(g);
      var photos = d.avis.filter(function (a) { return a.photo; }).map(function (a) { return a.photo; });
      return liens(photos).then(function (l) {
        d.avis.forEach(function (a) { g.appendChild(carteAvis(a, l[a.photo], function () { ouvrir('signalements'); })); });
        p.appendChild(el('h2', { text: 'Élèves signalés (' + d.eleves.length + ')' }));
        if (!d.eleves.length) p.appendChild(el('p', { text: traites ? 'Aucun.' : 'Rien à traiter.' }));
        d.eleves.forEach(function (e) {
          p.appendChild(carte([
            el('p', { class: 'admin-titre' }, [e.prenom + ' (' + (e.pseudo || 'sans pseudo') + ')', ' ',
              e.suspendu ? etiquette('suspendu', 'rouge') : null, e.verified ? etiquette('vérifié') : null]),
            el('p', { class: 'petit', text: ecole(e.school_id) + ' · inscrit le ' + date(e.created_at) + ' · ' + e.nb_avis + ' avis' }),
            el('p', { text: e.n + ' signalement' + (e.n > 1 ? 's' : '') + ' : ' + motifs(e.motifs) + ' · dernier le ' + date(e.dernier) }),
            e.decision ? el('p', { class: 'petit', text: 'Décision : ' + e.decision + ' le ' + date(e.decide_le) }) : null,
            actionsEleve(e, function () { ouvrir('signalements'); }),
          ]));
        });
        p.appendChild(el('p', { class: 'petit', text: 'On ne voit jamais qui a signalé. Les décisions vont au journal.' }));
      });
    });
  }
  function carteAvis(a, lien, apres) {
    return carte([
      lien ? el('a', { href: lien, target: '_blank', rel: 'noopener' }, [el('img', { src: lien, alt: 'Photo de l’avis', class: 'admin-photo', loading: 'lazy' })]) : null,
      el('p', { class: 'admin-titre' }, [(a.emoji ? a.emoji + ' ' : '') + a.place_name + ' · ' + a.stars + '★ ', a.hidden ? etiquette('caché', 'rouge') : etiquette('visible')]),
      el('p', { class: 'petit', text: 'Par ' + (a.prenom || '?') + ' (' + (a.pseudo || 'sans pseudo') + ') le ' + date(a.created_at) }),
      // 11e revue d'Astra, N147 : un signalement dont l'élève a supprimé son compte reste à traiter (supprime ; motif inconnu).
      a.n !== undefined ? el('p', { text: (a.n ? a.n + ' signalement' + (a.n > 1 ? 's' : '') + ' : ' + motifs(a.motifs) : 'Signalé')
        + (a.supprime ? (a.n ? ' · ' : ' ') + 'par un élève qui a depuis supprimé son compte (motif inconnu)' : '') }) :
        (a.signalements ? el('p', { text: a.signalements + ' signalement' + (a.signalements > 1 ? 's' : '') }) : null),
      a.decision ? el('p', { class: 'petit', text: 'Décision : ' + a.decision + (a.decide_le ? ' le ' + date(a.decide_le) : '') }) : null,
      el('div', { class: 'admin-actions' }, [
        bouton('Garder', function () { return decider(a, 'garder', apres); }),
        bouton('Masquer', function () { return decider(a, 'masquer', apres); }),
        bouton('Supprimer', function () {
          if (!confirm('Supprimer cet avis (et sa photo) ? On ne peut pas revenir en arrière.')) return;
          return decider(a, 'supprimer', apres);
        }, 'rouge'),
      ]),
    ]);
  }
  function decider(a, d, apres) {
    return rpc('admin_avis', { a: a.id, decision: d }).then(function () { dire('C’est fait.'); apres(); });
  }
  // Supprimer le compte (ses parents le demandent…) : comme « Supprimer mon compte » dans l'appli. D'abord ses photos
  // (dossier photos/<id>/, par paquets de 100), puis le compte ; si une photo ne part pas, on s'arrête avant.
  var MOTIFS_SUPPR = ['Demande des parents', 'Demande de l’élève', 'Décision de l’équipe (signalements graves)'];
  function supprimerCompte(e, apres) {
    var nom = e.pseudo || e.prenom;
    var tape = prompt('Supprimer le compte de ' + e.prenom + ' (' + (e.pseudo || 'sans pseudo') + ') ? Tout est effacé : profil, potes, ' +
      'position, avis, photos. On ne peut pas revenir en arrière.\n\nPour confirmer, tape « ' + nom + ' » :');
    if (tape === null) return;
    if (tape.trim().toLowerCase() !== String(nom).toLowerCase()) { dire('Pas supprimé : le nom tapé ne correspond pas.', true); return; }
    var choix = prompt('Pourquoi ? Tape 1, 2 ou 3 (ou écris le motif) :\n1. ' + MOTIFS_SUPPR[0] + '\n2. ' + MOTIFS_SUPPR[1] + '\n3. ' + MOTIFS_SUPPR[2], '1');
    if (choix === null) return;
    var motif = MOTIFS_SUPPR[Number(choix.trim()) - 1] || choix.trim();
    if (motif.length < 3) { dire('Pas supprimé : il faut un motif.', true); return; }
    function photos() {
      return api('/storage/v1/object/list/photos', { methode: 'POST', corps: { prefix: e.id, limit: 100, offset: 0 } }).then(function (l) {
        var noms = (l || []).filter(function (f) { return f.name && f.id; }).map(function (f) { return e.id + '/' + f.name; });
        if (!noms.length) return;
        return api('/storage/v1/object/photos', { methode: 'DELETE', corps: { prefixes: noms } }).then(function () {
          if (noms.length === 100) return photos();
        });
      });
    }
    dire('Suppression…');
    return photos().then(function () { return rpc('admin_supprimer_compte', { e: e.id, motif: motif }); })
      .then(function () { dire('Compte supprimé (' + motif + ').'); apres(); });
  }
  function actionsEleve(e, apres) {
    return el('div', { class: 'admin-actions' }, [
      bouton('Supprimer le compte', function () { return supprimerCompte(e, apres); }, 'rouge'),
      bouton('Rien à faire', function () { return rpc('admin_eleve', { e: e.id, decision: 'classer' }).then(apres); }),
      e.suspendu
        ? bouton('Lever la suspension', function () { return rpc('admin_eleve', { e: e.id, decision: 'lever' }).then(apres); })
        : bouton('Suspendre (bannir)', function () {
          if (!confirm('Suspendre ' + e.prenom + ' ? Il ne peut plus se connecter, sa position disparaît et ses avis sont cachés. Rien n’est effacé.')) return;
          return rpc('admin_eleve', { e: e.id, decision: 'suspendre' }).then(apres);
        }, 'rouge'),
    ]);
  }

  // Messages : les messages « Écrire à l'équipe » envoyés depuis l'appli (Réglages, Aide ; parties 65 et 70), 100 par
  // page. Jamais le nom ni l'identifiant de l'élève ; l'adresse e-mail de son compte et un lien « Répondre » SEULEMENT
  // s'il a coché « Je veux une réponse » (partie 70.3). Case « Réponse demandée » : ne garder que ceux-là, avec leur
  // nombre (parmi les messages chargés). Vu / Traité : au journal.
  var TYPES_RETOUR = { bug: 'Bug', idee: 'Idée', question: 'Question', autre: 'Autre' };
  function reponseRetour(x) {
    if (!x.veut_reponse || !x.email) return '';
    return el('div', {}, [el('span', { text: x.email }), ' ',
      el('a', { href: 'mailto:' + x.email + '?subject=' + encodeURIComponent('Ton message à Grouille'), text: 'Répondre' })]);
  }
  var STATUTS_RETOUR = { nouveau: 'Nouveau', vu: 'Vu', traite: 'Traité' };
  var filtreRetours = 'nouveau', seulReponse = false;
  function vueRetours(p) {
    var choix = el('select', { id: 'a-fr' }, [['', 'Tous'], ['nouveau', 'Nouveaux'], ['vu', 'Vus'], ['traite', 'Traités']].map(function (o) {
      return el('option', { value: o[0], text: o[1] });
    }));
    choix.value = filtreRetours;
    choix.addEventListener('change', function () { filtreRetours = choix.value; ouvrir('retours'); });
    var rep = el('input', { type: 'checkbox', id: 'a-rep', checked: seulReponse });
    var nbRep = el('span', { class: 'petit', role: 'status' });
    p.appendChild(el('div', { class: 'admin-form ligne' }, [el('label', { for: 'a-fr', text: 'Statut' }), choix,
      rep, el('label', { for: 'a-rep', text: 'Réponse demandée' }), nbRep]));
    p.appendChild(el('p', { class: 'petit', text: 'Envoyés depuis l’appli (Réglages, Aide, « Écrire à l’équipe »). On voit le message, son type et l’appareil (version, modèle, système, écran), jamais le nom de l’élève. L’adresse e-mail de son compte s’affiche seulement s’il a demandé une réponse, avec « Répondre ». Effacés un an après leur envoi ; les e-mails de réponse aussi, dans la boîte contact@ (à la main, chaque mois).' }));
    var t = el('table', { class: 'admin-table retours' }, [el('tr', {}, ['Date', 'Type', 'Texte', 'Réponse demandée', 'Version', 'Appareil', 'Système', 'Écran', 'Statut', ''].map(function (h) { return el('th', { text: h }); }))]);
    var plus = el('p');
    p.appendChild(t);
    p.appendChild(plus);
    var lignes = [];
    // Le nombre de messages chargés qui demandent une réponse, et la case qui ne garde qu'eux (textContent seulement).
    function filtrer() {
      var n = 0;
      lignes.forEach(function (l) { if (l.x.veut_reponse) n++; l.tr.hidden = seulReponse && !l.x.veut_reponse; });
      nbRep.textContent = n + (n > 1 ? ' demandent' : ' demande') + ' une réponse (sur ' + lignes.length + ' chargés)';
    }
    rep.addEventListener('change', function () { seulReponse = rep.checked; filtrer(); });
    function ligne(x) {
      var st = el('td');
      function montrer() { vider(st).appendChild(etiquette(STATUTS_RETOUR[x.statut] || x.statut, x.statut === 'nouveau' ? 'rouge' : null)); }
      function changer(s) {
        return rpc('admin_retour_statut', { r: x.id, choix: s }).then(function () { x.statut = s; montrer(); compterRetours(); dire('Marqué « ' + STATUTS_RETOUR[s] + ' ».'); });
      }
      montrer();
      return el('tr', {}, [el('td', { text: date(x.created_at) }), el('td', { text: TYPES_RETOUR[x.type] || x.type }),
        el('td', { class: 'texte', text: x.texte }), el('td', {}, [reponseRetour(x)]), el('td', { text: x.version || '' }), el('td', { text: x.appareil || '' }),
        el('td', { text: x.systeme || '' }), el('td', {}, [x.ecran ? el('code', { text: x.ecran }) : '']), st,
        el('td', {}, [el('div', { class: 'admin-actions' }, [
          bouton('Vu', function () { return changer('vu'); }), bouton('Traité', function () { return changer('traite'); }),
        ])])]);
    }
    function page(avant) {
      var args = {};
      if (filtreRetours) args.filtre = filtreRetours;
      if (avant) args.avant = avant;
      return rpc('admin_retours', args).then(function (l) {
        l.forEach(function (x) { var tr = ligne(x); lignes.push({ x: x, tr: tr }); t.appendChild(tr); });
        filtrer();
        vider(plus);
        if (l.length === 100) plus.appendChild(bouton('Plus', function () { return page(l[l.length - 1].id); }));
        else if (t.children.length === 1) plus.textContent = filtreRetours === 'nouveau' ? 'Rien de nouveau.' : 'Aucun.';
      });
    }
    return page(null);
  }

  // Photos : les dernières postées, 48 par page.
  function vuePhotos(p) {
    var g = el('div', { class: 'admin-grille' });
    var plus = el('p');
    p.appendChild(el('p', { text: 'Les dernières photos postées, des plus récentes aux plus anciennes.' }));
    p.appendChild(g);
    p.appendChild(plus);
    function page(avant) {
      return rpc('admin_photos', avant ? { avant: avant } : {}).then(function (l) {
        return liens(l.map(function (a) { return a.photo; })).then(function (u) {
          l.forEach(function (a) { g.appendChild(carteAvis(a, u[a.photo], function () { ouvrir('photos'); })); });
          vider(plus);
          if (l.length === 48) plus.appendChild(bouton('Plus de photos', function () { return page(l[l.length - 1].created_at); }));
          else if (!g.children.length) plus.textContent = 'Aucune photo.';
        });
      });
    }
    return page(null);
  }

  // Chiffres : des totaux.
  function vueChiffres(p) {
    return Promise.all([rpc('admin_chiffres'), chargerEcoles()]).then(function (r) {
      var c = r[0];
      var T = [
        ['Élèves', c.eleves], ['Vérifiés', c.verifies], ['Moins de 15 ans', c.moins_15], ['… avec l’accord', c.moins_15_accord],
        ['Nouveaux (24 h)', c.nouveaux_1j], ['Nouveaux (7 j)', c.nouveaux_7j], ['Actifs (24 h)', c.actifs_1j], ['Actifs (7 j)', c.actifs_7j],
        ['Actifs (30 j)', c.actifs_30j], ['Partagent leur position', c.partagent_position], ['Mode fantôme', c.fantomes],
        ['Avis (7 j)', c.avis_7j], ['Photos (7 j)', c.photos_7j], ['Avis cachés', c.avis_caches], ['Sorties (7 j)', c.sorties_7j],
        ['Amitiés', c.amities], ['Comptes suspendus', c.suspendus], ['Établissements', c.etablissements], ['Signalements à traiter', c.a_traiter],
      ];
      var g = el('div', { class: 'admin-tuiles' });
      T.forEach(function (t) { g.appendChild(el('div', { class: 'admin-tuile' }, [el('b', { text: String(t[1]) }), el('span', { text: t[0] })])); });
      p.appendChild(g);
      p.appendChild(el('h2', { text: 'Inscriptions des 30 derniers jours' }));
      var max = Math.max.apply(null, [1].concat(c.inscriptions.map(function (x) { return x.n; })));
      var b = el('div', { class: 'admin-barres', role: 'img', 'aria-label': 'Inscriptions par jour' });
      c.inscriptions.forEach(function (x) {
        b.appendChild(el('div', { class: 'admin-barre-j', title: x.jour + ' : ' + x.n }, [el('i', { style: 'height:' + Math.round(100 * x.n / max) + '%' }), el('span', { text: String(x.n) })]));
      });
      p.appendChild(c.inscriptions.length ? b : el('p', { text: 'Aucune.' }));
      p.appendChild(el('h2', { text: 'Établissements avec le plus d’élèves' }));
      var t = el('table', { class: 'admin-table' }, [el('tr', {}, [el('th', { text: 'Établissement' }), el('th', { text: 'Élèves' })])]);
      c.par_etablissement.forEach(function (x) { t.appendChild(el('tr', {}, [el('td', { text: ecole(x.school_id) }), el('td', { text: String(x.n) })])); });
      p.appendChild(t);
      p.appendChild(el('p', { class: 'petit', text: 'Actif : a ouvert Grouille. Ce sont des totaux : on ne suit pas un élève en particulier.' }));
    });
  }

  // Élèves : retrouver celui qui a écrit à l'équipe (par pseudo ou prénom). La recherche va au journal.
  function vueEleves(p) {
    var q = el('input', { type: 'search', id: 'a-q', minlength: '3', placeholder: 'pseudo ou prénom (3 lettres au moins)' });
    var res = el('div');
    var f = el('form', { class: 'admin-form ligne' }, [el('label', { for: 'a-q', text: 'Chercher un élève' }), q,
      el('button', { type: 'submit', class: 'bouton petit', text: 'Chercher' })]);
    function chercher() {
      vider(res);
      return Promise.all([rpc('admin_chercher', { q: q.value }), chargerEcoles()]).then(function (r) {
        if (!r[0].length) { res.appendChild(el('p', { text: 'Personne.' })); return; }
        r[0].forEach(function (e) {
          res.appendChild(carte([
            el('p', { class: 'admin-titre' }, [e.prenom + ' (' + (e.pseudo || 'sans pseudo') + ') ',
              e.suspendu ? etiquette('suspendu', 'rouge') : null, e.verified ? etiquette('vérifié' + (e.verified_via ? ' · ' + e.verified_via : '')) : etiquette('pas vérifié'),
              e.over_15 === false ? etiquette(e.parent_ok ? 'moins de 15 ans · accord' : 'moins de 15 ans · sans accord') : null,
              e.fantome ? etiquette('fantôme') : null]),
            el('p', { class: 'petit', text: ecole(e.school_id) + ' · inscrit le ' + date(e.created_at) + (e.vu ? ' · vu le ' + date(e.vu) : '') +
              ' · ' + e.nb_avis + ' avis' + (e.signale ? ' · signalé ' + e.signale + ' fois' : '') }),
            el('p', { class: 'petit' }, ['Identifiant : ', el('code', { text: e.id })]),
            actionsEleve(e, chercher),
          ]));
        });
      }).catch(echec);
    }
    f.addEventListener('submit', function (ev) { ev.preventDefault(); if (q.value.trim().length >= 3) chercher(); });
    p.appendChild(f);
    p.appendChild(res);
    q.focus();
  }

  // Grouillou : ses réglages et ses phrases, par contexte.
  var REGLAGES = [
    ['escapade_min_s', 'Escapade : au plus tôt (secondes)', 1], ['escapade_max_s', 'Escapade : au plus tard (secondes)', 1],
    ['part_rare', 'Part des phrases rares (0 à 1)', 0.01], ['prenom_part', 'Part des phrases avec le prénom (0 à 1)', 0.01],
    ['meteo_froid', 'Il parle du froid en dessous de (°C)', 1], ['meteo_chaud', 'Il parle du chaud au-dessus de (°C)', 1],
    // Miso, l'acolyte (lot 33) : ses visites.
    ['miso_actif', 'Miso passe de temps en temps', 'case'], ['miso_chance_jour', 'Miso : chance de passer un jour donné (0 à 1)', 0.01],
    ['miso_max_semaine', 'Miso : visites au plus sur 7 jours (0 à 7)', 1], ['miso_garanti_jours', 'Miso : passe à coup sûr après tant de jours sans visite (0 : jamais)', 1],
    ['miso_duree_min_s', 'Miso : reste au moins (secondes)', 1], ['miso_duree_max_s', 'Miso : reste au plus (secondes)', 1],
    ['miso_heure_debut', 'Miso : pas avant (heure, 0 à 23)', 1], ['miso_heure_fin', 'Miso : pas à partir de (heure, 1 à 24)', 1],
  ];
  function libelle(c) {
    for (var i = 0; i < contextes.length; i++) if (contextes[i].cle === c) return contextes[i].libelle;
    return '';
  }
  var filtre = '';
  function vueGrouillou(p) {
    return Promise.all([api('/rest/v1/grouillou_reglages?select=*&id=eq.1'), api('/rest/v1/grouillou_phrases?select=*&order=contexte.asc,id.asc')])
      .then(function (r) {
        var reg = r[0][0] || {};
        var phrases = r[1] || [];
        p.appendChild(el('h2', { text: 'Réglages' }));
        var champs = {};
        var fr = el('form', { class: 'admin-form grille2' });
        REGLAGES.forEach(function (x) {
          if (x[2] === 'case') {
            champs[x[0]] = el('input', { type: 'checkbox', id: 'a-' + x[0] });
            champs[x[0]].checked = reg[x[0]] !== false;
          } else {
            champs[x[0]] = el('input', { type: 'number', step: String(x[2]), id: 'a-' + x[0], value: reg[x[0]] !== undefined ? String(reg[x[0]]) : '' });
          }
          fr.appendChild(el('label', { for: 'a-' + x[0], text: x[1] }));
          fr.appendChild(champs[x[0]]);
        });
        fr.appendChild(el('button', { type: 'submit', class: 'bouton petit', text: 'Enregistrer les réglages' }));
        fr.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var c = {};
          REGLAGES.forEach(function (x) {
            if (reg[x[0]] === undefined) return; // colonne pas encore dans la base
            c[x[0]] = x[2] === 'case' ? champs[x[0]].checked : Number(champs[x[0]].value);
          });
          api('/rest/v1/grouillou_reglages?id=eq.1', { methode: 'PATCH', corps: c, prefer: 'return=representation' })
            .then(function (l) { if (!l || !l.length) throw new Error('refusé'); dire('Réglages enregistrés. Les téléphones les prennent dans l’heure.'); })
            .catch(echec);
        });
        p.appendChild(fr);

        p.appendChild(el('h2', { text: 'Phrases (' + phrases.length + ')' }));
        p.appendChild(el('p', { class: 'petit', text: 'Les téléphones relisent les phrases au plus une fois par heure. Contexte « widget » : les phrases des widgets. Du / au : seulement entre ces dates (laisser vide : toujours). Rare : sort rarement.' }));
        var cles = {};
        contextes.forEach(function (c) { cles[c.cle] = true; });
        phrases.forEach(function (x) { cles[x.contexte] = true; });
        var liste = Object.keys(cles).sort();
        var choix = el('select', { id: 'a-filtre' }, [el('option', { value: '', text: 'Tous les contextes' })].concat(liste.map(function (c) {
          var n = phrases.filter(function (x) { return x.contexte === c; }).length;
          return el('option', { value: c, text: c + (libelle(c) ? ' — ' + libelle(c) : '') + ' (' + n + ')' });
        })));
        choix.value = filtre;
        choix.addEventListener('change', function () { filtre = choix.value; ouvrir('grouillou'); });
        p.appendChild(el('div', { class: 'admin-form ligne' }, [el('label', { for: 'a-filtre', text: 'Contexte' }), choix]));

        // Ajouter une phrase.
        var dl = el('datalist', { id: 'a-contextes' }, liste.map(function (c) { return el('option', { value: c }); }));
        var nc = el('input', { type: 'text', id: 'a-nc', list: 'a-contextes', value: filtre, required: true, maxlength: '80' });
        var nt = el('textarea', { id: 'a-nt', rows: '2', maxlength: '200', required: true });
        var nr = el('input', { type: 'checkbox', id: 'a-nr' });
        var fa = el('form', { class: 'admin-form admin-carte' }, [dl, el('p', { class: 'admin-titre', text: 'Nouvelle phrase' }),
          el('label', { for: 'a-nc', text: 'Contexte' }), nc, el('label', { for: 'a-nt', text: 'Texte' }), nt,
          el('label', { class: 'case' }, [nr, ' Rare']), el('button', { type: 'submit', class: 'bouton petit', text: 'Ajouter' })]);
        fa.addEventListener('submit', function (ev) {
          ev.preventDefault();
          api('/rest/v1/grouillou_phrases', { methode: 'POST', corps: { contexte: nc.value.trim(), texte: nt.value.trim(), rare: nr.checked }, prefer: 'return=representation' })
            .then(function (l) { if (!l || !l.length) throw new Error('refusé'); dire('Phrase ajoutée.'); filtre = nc.value.trim(); ouvrir('grouillou'); })
            .catch(echec);
        });
        p.appendChild(fa);

        var t = el('table', { class: 'admin-table phrases' }, [el('tr', {}, ['Contexte', 'Texte', 'Active', 'Rare', 'Du', 'Au', ''].map(function (h) { return el('th', { text: h }); }))]);
        phrases.filter(function (x) { return !filtre || x.contexte === filtre; }).forEach(function (x) {
          var c = el('input', { type: 'text', value: x.contexte, maxlength: '80', 'aria-label': 'Contexte' });
          var tx = el('textarea', { rows: '2', maxlength: '200', 'aria-label': 'Texte', value: x.texte });
          var ac = el('input', { type: 'checkbox', checked: x.actif, 'aria-label': 'Active' });
          var ra = el('input', { type: 'checkbox', checked: x.rare, 'aria-label': 'Rare' });
          var du = el('input', { type: 'date', value: x.du || '', 'aria-label': 'Du' });
          var au = el('input', { type: 'date', value: x.au || '', 'aria-label': 'Au' });
          t.appendChild(el('tr', { class: x.actif ? '' : 'eteinte' }, [el('td', {}, [c]), el('td', {}, [tx]), el('td', {}, [ac]), el('td', {}, [ra]),
            el('td', {}, [du]), el('td', {}, [au]),
            el('td', {}, [
              bouton('Enregistrer', function () {
                return api('/rest/v1/grouillou_phrases?id=eq.' + x.id, { methode: 'PATCH', prefer: 'return=representation',
                  corps: { contexte: c.value.trim(), texte: tx.value.trim(), actif: ac.checked, rare: ra.checked, du: du.value || null, au: au.value || null } })
                  .then(function (l) { if (!l || !l.length) throw new Error('refusé'); dire('Phrase enregistrée.'); });
              }),
              bouton('Effacer', function () {
                if (!confirm('Effacer cette phrase ? (Pour la garder sans qu’elle sorte : décoche « Active ».)')) return;
                return api('/rest/v1/grouillou_phrases?id=eq.' + x.id, { methode: 'DELETE', prefer: 'return=representation' })
                  .then(function (l) { if (!l || !l.length) throw new Error('refusé'); dire('Phrase effacée.'); ouvrir('grouillou'); });
              }, 'rouge'),
            ])]));
        });
        p.appendChild(t);
      });
  }

  // Réglages de l'appli (partie 32.4) : couper Pronote ou École Directe, message à tous ; heures des sorties dans un
  // lieu public (partie 67 : le serveur refuse une sortie hors de ces heures).
  function vueAppli(p) {
    return api('/rest/v1/app_config?select=*&id=eq.1').then(function (r) {
      var c = r[0] || {};
      var pr = el('input', { type: 'checkbox', id: 'a-pr', checked: c.pronote });
      var ed = el('input', { type: 'checkbox', id: 'a-ed', checked: c.ecole_directe });
      var ev_ = el('input', { type: 'text', id: 'a-ev', value: c.ed_version || '', placeholder: 'ex. 4.75.0', pattern: '[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}' });
      var ms = el('textarea', { id: 'a-ms', rows: '3', maxlength: '300', value: c.message || '' });
      var al = el('input', { type: 'checkbox', id: 'a-al', checked: c.message_alerte });
      var lieux = c.lieux_heure_debut !== undefined; // colonnes pas encore dans la base : champs cachés
      var ld = el('input', { type: 'number', id: 'a-ld', min: '0', max: '23', step: '1', value: lieux ? String(c.lieux_heure_debut) : '9' });
      var lf = el('input', { type: 'number', id: 'a-lf', min: '1', max: '24', step: '1', value: lieux ? String(c.lieux_heure_fin) : '20' });
      var f = el('form', { class: 'admin-form' }, [
        el('label', { class: 'case' }, [pr, ' Pronote ouvert dans l’appli']),
        el('label', { class: 'case' }, [ed, ' École Directe ouvert dans l’appli']),
        el('label', { for: 'a-ev', text: 'Version demandée par École Directe (vide : celle de l’appli)' }), ev_,
        el('label', { for: 'a-ms', text: 'Message à tous les élèves (vide : aucun ; 300 signes au plus)' }), ms,
        el('label', { class: 'case' }, [al, ' Message important (en couleur)']),
      ].concat(lieux ? [
        el('label', { for: 'a-ld', text: 'Sorties dans un lieu public (cinéma, parc, piscine…) : pas avant (heure, 0 à 23)' }), ld,
        el('label', { for: 'a-lf', text: 'Sorties dans un lieu public : pas à partir de (heure, 1 à 24, après le début)' }), lf,
      ] : []).concat([
        el('button', { type: 'submit', class: 'bouton petit', text: 'Enregistrer' }),
        el('p', { class: 'petit', text: 'Dernier changement : ' + date(c.updated_at) + '. L’appli relit ces réglages à chaque ouverture.' }),
      ]));
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var corps = { pronote: pr.checked, ecole_directe: ed.checked, ed_version: ev_.value.trim() || null,
          message: ms.value.trim() || null, message_alerte: al.checked };
        if (lieux) {
          var d = Number(ld.value), fi = Number(lf.value);
          if (!Number.isInteger(d) || !Number.isInteger(fi) || d < 0 || d > 23 || fi < 1 || fi > 24 || d >= fi) {
            dire('Heures des lieux publics : un début entre 0 et 23, une fin entre 1 et 24, après le début.', true);
            return;
          }
          corps.lieux_heure_debut = d;
          corps.lieux_heure_fin = fi;
        }
        api('/rest/v1/app_config?id=eq.1', { methode: 'PATCH', prefer: 'return=representation', corps: corps })
          .then(function (l) { if (!l || !l.length) throw new Error('refusé'); dire('Réglages enregistrés.'); })
          .catch(echec);
      });
      p.appendChild(f);
    });
  }

  // Classements de Boulettes (partie 85.10) : établissement (choisi par une recherche) ou national, ce mois-ci ou de
  // tous les temps. Les élèves y sont avec leur pseudo, même ceux que les autres voient « Élève anonyme » (mention « pas
  // dans le classement public ») ; ceux qui ne sont dans aucun classement (classements coupés, Mode simple, suspendu,
  // démonstration, pas vérifié pour l'établissement) sont à part, avec la raison. « Parties » ouvre le détail d'un élève
  // (écrit au journal) ; « Retirer cette partie » demande un motif (au journal), le classement change tout de suite, et
  // l'élève garde ses miettes et ses achats.
  var CL = { portee: 'national', periode: 'mois', ecole: null };
  var RAISONS_HORS = { classements_coupes: 'classements coupés ou Mode simple', suspendu: 'compte suspendu', demo: 'compte de démonstration', non_verifie: 'pas vérifié pour cet établissement' };
  var STATUTS_PARTIE = { en_cours: 'en cours', finie: 'finie', retiree: 'retirée' };
  var sansAccents = function (t) { return String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); };
  function vueClassements(p) {
    return chargerEcoles().then(function () {
      var portee = el('select', { id: 'a-clp' }, [['national', 'National'], ['etablissement', 'Établissement']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      var periode = el('select', { id: 'a-clm' }, [['mois', 'Ce mois-ci'], ['tout', 'De tous les temps']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      portee.value = CL.portee;
      periode.value = CL.periode;
      var q = el('input', { type: 'search', id: 'a-clq', placeholder: 'nom ou ville (3 lettres au moins)' });
      var choix = el('select', { id: 'a-cle', hidden: true });
      var bloc = el('div', { class: 'admin-form ligne', hidden: CL.portee !== 'etablissement' }, [
        el('label', { for: 'a-clq', text: 'Établissement' }), q,
        bouton('Chercher', function () { chercherEcole(); }), choix,
        el('span', { class: 'petit', text: CL.ecole ? 'Choisi : ' + ecole(CL.ecole) : 'Aucun établissement choisi.' }),
      ]);
      var res = el('div');
      p.appendChild(el('div', { class: 'admin-form ligne' }, [el('label', { for: 'a-clp', text: 'Classement' }), portee,
        el('label', { for: 'a-clm', text: 'Période' }), periode]));
      p.appendChild(bloc);
      p.appendChild(el('p', { class: 'petit', text: 'Note : le total des 10 meilleures parties comptées de la période (2 500 au plus). Les élèves voient « Mon établissement » seulement entre élèves vérifiés ; en national, « Élève anonyme » sauf s’ils ont choisi de montrer leur pseudo. Ouvrir les parties d’un élève et retirer une partie vont au journal.' }));
      p.appendChild(res);
      portee.addEventListener('change', function () { CL.portee = portee.value; ouvrir('classements'); });
      periode.addEventListener('change', function () { CL.periode = periode.value; ouvrir('classements'); });
      choix.addEventListener('change', function () { if (choix.value) { CL.ecole = Number(choix.value); ouvrir('classements'); } });
      q.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); chercherEcole(); } });
      function chercherEcole() {
        var t = sansAccents(q.value.trim());
        if (t.length < 3 || !ecoles) { dire('Tape 3 lettres au moins.', true); return; }
        var l = Object.keys(ecoles.n).filter(function (id) {
          return ecoles.n[id] && sansAccents(ecoles.n[id] + ' ' + (ecoles.c[ecoles.v[id]] || '')).indexOf(t) >= 0;
        }).slice(0, 50);
        vider(choix).appendChild(el('option', { value: '', text: l.length ? l.length + ' établissement' + (l.length > 1 ? 's' : '') + ' : choisir' : 'Aucun' }));
        l.forEach(function (id) { choix.appendChild(el('option', { value: id, text: ecole(Number(id)) })); });
        choix.hidden = false;
        choix.focus();
      }
      if (CL.portee === 'etablissement' && !CL.ecole) { res.appendChild(el('p', { text: 'Choisis un établissement.' })); return; }
      function charger() {
        vider(res);
        return rpc('admin_boulettes_classement', { portee: CL.portee, periode: CL.periode, ecole: CL.portee === 'etablissement' ? CL.ecole : null }).then(function (l) {
          var classes = l.filter(function (x) { return x.rang !== null; });
          var hors = l.filter(function (x) { return x.rang === null; });
          var detail = el('div');
          res.appendChild(el('h2', { text: 'Dans le classement (' + classes.length + (l.length >= 300 ? ', 300 au plus' : '') + ')' }));
          res.appendChild(classes.length ? table(classes, true, detail) : el('p', { text: 'Personne.' }));
          res.appendChild(el('h2', { text: 'Hors des classements (' + hors.length + ')' }));
          res.appendChild(el('p', { class: 'petit', text: 'Ils ont des parties comptées, mais les élèves ne les voient dans aucun classement (même anonymes).' }));
          res.appendChild(hors.length ? table(hors, false, detail) : el('p', { text: 'Personne.' }));
          res.appendChild(detail);
        });
      }
      function table(l, classes, detail) {
        var t = el('table', { class: 'admin-table' }, [el('tr', {}, [classes ? 'Rang' : 'Raison', 'Pseudo', 'Établissement', 'Score', 'Meilleur', 'Parties', 'Dernière', ''].map(function (h) { return el('th', { text: h }); }))]);
        l.forEach(function (x) {
          t.appendChild(el('tr', {}, [
            el('td', { text: classes ? String(x.rang) : (RAISONS_HORS[x.raison] || x.raison || '') }),
            el('td', {}, [x.pseudo || 'sans pseudo', ' ', x.vu === 'anonyme' ? etiquette('pas dans le classement public') : null]),
            el('td', { text: ecole(x.school_id) }), el('td', { text: String(x.score) }), el('td', { text: String(x.meilleur) }),
            el('td', { text: String(x.parties) }), el('td', { text: date(x.derniere) }),
            el('td', {}, [bouton('Parties', function () { return parties(x, detail); })]),
          ]));
        });
        return t;
      }
      function parties(x, detail) {
        return rpc('admin_boulettes_parties', { e: x.id }).then(function (l) {
          vider(detail);
          var t = el('table', { class: 'admin-table' }, [el('tr', {}, ['Commencée', 'Plateau n°', 'Miettes', 'Score', 'Statut', 'Dernière boulette', ''].map(function (h) { return el('th', { text: h }); }))]);
          l.forEach(function (g) {
            t.appendChild(el('tr', {}, [
              el('td', { text: date(g.commencee) }), el('td', { text: String(g.numero) }), el('td', { text: (g.res || []).join(' + ') }),
              el('td', { text: String(g.score) }), el('td', {}, [etiquette(STATUTS_PARTIE[g.statut] || g.statut, g.statut === 'retiree' ? 'rouge' : null)]),
              el('td', { text: date(g.maj) }),
              el('td', {}, [g.statut === 'retiree' ? '' : bouton('Retirer cette partie', function () { return retirer(x, g, detail); }, 'rouge')]),
            ]));
          });
          detail.appendChild(carte([el('h2', { text: 'Parties de ' + (x.pseudo || 'cet élève (sans pseudo)') + ' (' + l.length + (l.length >= 200 ? ', les 200 dernières' : '') + ')' }),
            el('p', { class: 'petit' }, ['Identifiant : ', el('code', { text: x.id })]), l.length ? t : el('p', { text: 'Aucune.' })]));
          detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
      function retirer(x, g, detail) {
        var motif = prompt('Retirer cette partie (' + g.score + ' miettes, ' + date(g.maj || g.commencee) + ') ? Elle ne comptera plus dans aucun classement ; l’élève garde ses miettes et ses achats.\n\nMotif (obligatoire, écrit au journal) :');
        if (motif === null) return;
        if (motif.trim().length < 3 || motif.trim().length > 200) { dire('Pas retirée : il faut un motif (3 à 200 signes).', true); return; }
        return rpc('admin_boulettes_retirer', { partie: g.id, motif: motif.trim() })
          .then(function () { return charger(); })
          .then(function () { return parties(x, detail); })
          .then(function () { dire('Partie retirée : le classement est recalculé.'); });
      }
      return charger();
    });
  }

  // Journal : chaque action d'un admin, gardée un an.
  var ACTIONS = {
    avis_garder: 'Avis gardé', avis_masquer: 'Avis masqué', avis_supprimer: 'Avis supprimé',
    eleve_classer: 'Signalement classé', eleve_suspendre: 'Compte suspendu (banni)', eleve_lever: 'Suspension levée',
    eleve_supprimer: 'Compte supprimé',
    recherche: 'Recherche d’élève', grouillou_phrases_insert: 'Phrase ajoutée', grouillou_phrases_update: 'Phrase changée',
    grouillou_phrases_delete: 'Phrase effacée', grouillou_reglages_update: 'Réglages de Grouillou', app_config_update: 'Réglages de l’appli',
    retour_nouveau: 'Retour remis à « nouveau »', retour_vu: 'Retour vu', retour_traite: 'Retour traité',
    boulettes_parties: 'Parties de Boulettes vues', boulettes_retirer: 'Partie de Boulettes retirée',
  };
  function vueJournal(p) {
    var t = el('table', { class: 'admin-table' }, [el('tr', {}, ['Quand', 'Qui', 'Quoi', 'Sur', 'Détails'].map(function (h) { return el('th', { text: h }); }))]);
    var plus = el('p');
    p.appendChild(t);
    p.appendChild(plus);
    function page(avant) {
      return rpc('admin_journal', avant ? { avant: avant } : {}).then(function (l) {
        l.forEach(function (j) {
          t.appendChild(el('tr', {}, [el('td', { text: date(j.le) }), el('td', { text: j.admin || '' }), el('td', { text: ACTIONS[j.action] || j.action }),
            el('td', {}, [j.cible ? el('code', { text: j.cible }) : '']), el('td', { class: 'petit', text: j.details ? JSON.stringify(j.details) : '' })]));
        });
        vider(plus);
        if (l.length === 200) plus.appendChild(bouton('Plus', function () { return page(l[l.length - 1].id); }));
      });
    }
    return page(null);
  }

  var VUES = { signalements: vueSignalements, retours: vueRetours, photos: vuePhotos, chiffres: vueChiffres, eleves: vueEleves, classements: vueClassements, grouillou: vueGrouillou, appli: vueAppli, journal: vueJournal };

  // ---------- Au chargement ----------
  if (!URL_ || !CLE) { racine.textContent = 'Page mal fabriquée (adresse du serveur manquante).'; return; }
  if (session) apresConnexion().catch(function () { deconnecter(); });
  else ecranConnexion();
})();
