// ============================================================
// users.js — pannello admin: gestione utenti e ruoli
// Richiede firebase-config.js e auth.js già caricati.
// ============================================================

let currentProfile = null;
let rolesCache = []; // [{id, permessi:[...]}]
let aziendeCache = []; // [{id, nome, ...}]
let usersCache = [];
let tipiAttivitaCache = []; // per i prezzi al cliente

const KNOWN_PERMISSIONS = [
  { id: "*", label: "Amministratore (tutti i permessi)" },
  { id: "diario:leggi_tutti", label: "Diario: leggere le voci di tutti" },
  { id: "diario:gestisci_tutti", label: "Diario: modificare/cancellare le voci di tutti" },
  { id: "diario:approva", label: "Diario: approvare le voci del team" },
  { id: "users:gestisci", label: "Gestire utenti" },
  { id: "ruoli:gestisci", label: "Gestire ruoli e permessi" },
  { id: "config:gestisci", label: "Gestire configurazione (tipi attività, tariffe, campi)" },
  { id: "soci:gestisci", label: "Gestire soci (anagrafica, iscrizioni, attivazioni)" },
  { id: "vendite:gestisci", label: "Gestire vendite (Cassa: registrare e vedere il riepilogo)" },
  { id: "corsi:gestisci", label: "Corsi: creare e modificare" },
  { id: "corsi:gestisci_padel", label: "Corsi: creare e modificare (solo Padel)" },
  { id: "corsi:approva", label: "Corsi: approvare" },
  { id: "corsi:presenze", label: "Corsi: registrare le presenze (maestri/capo corso)" },
  { id: "iscrizioni:gestisci", label: "Iscrizioni corsi: leggere e confermare/annullare (dati sensibili)" },
  { id: "iscrizioni:gestisci_padel", label: "Iscrizioni corsi: leggere e confermare/annullare (solo Padel)" },
  { id: "allievi:gestisci", label: "Gestire l'anagrafica allievi (dati sensibili, comunicazioni)" },
  { id: "allievi:elimina", label: "Eliminare allievi dall'anagrafica (definitivo, serve anche Gestire anagrafica allievi)" },
  { id: "fatture:gestisci", label: "Fatture: emettere, inviare e segnare come pagate (polizze QR)" },
  { id: "prenotazioni:gestisci", label: "Prenotazioni padel: eliminare prenotazioni altrui" },
  { id: "prenotazioni:proprie", label: "Prenotazioni padel: creare/eliminare solo le proprie e bloccare slot (es. maestri)" },
  { id: "azienda:propria", label: "Referente aziendale: gestire dipendenti e consumi della propria azienda" }
];

function permessoLabel(id) {
  return (KNOWN_PERMISSIONS.find(p => p.id === id) || {}).label || id;
}

function oggiISO() {
  const d = new Date();
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Righe tariffa di un utente nel formato nuovo. Chi ha ancora solo il
// formato storico (tariffeOrarie, una mappa senza periodo) lo vede qui
// come righe con le date vuote: valgono "da sempre", ed è esattamente
// come le tratta il Resoconto — così aprire la scheda e salvare non
// cambia nulla di nascosto.
function tariffeRowsFor(u) {
  if (Array.isArray(u.tariffe)) return u.tariffe;
  const storiche = u.tariffeOrarie || {};
  return DISCIPLINE
    .filter(d => storiche[d.id])
    .map(d => ({ disciplina: d.id, importo: storiche[d.id], periodoInizio: null, periodoFine: null }));
}

function tariffaValidaOggi(t, oggi) {
  return (!t.periodoInizio || oggi >= t.periodoInizio) && (!t.periodoFine || oggi <= t.periodoFine);
}

function tariffeSummary(u) {
  const oggi = oggiISO();
  const righe = tariffeRowsFor(u);
  const inCorso = righe.filter(t => tariffaValidaOggi(t, oggi));
  const testo = inCorso
    .map(t => `${disciplinaLabel(t.disciplina)} CHF${Number(t.importo).toFixed(2)}/ora`)
    .join(", ");

  const fuoriPeriodo = righe.length - inCorso.length;
  if (!fuoriPeriodo) return testo;
  return (testo ? testo + " · " : "") + `${fuoriPeriodo} non in corso`;
}

function renderNewUserTariffeFields() {
  const container = document.getElementById("new-user-tariffe-container");
  container.innerHTML = DISCIPLINE.map(d => `
    <input type="number" class="new-user-tariffa-input" min="0" step="0.5" placeholder="${escapeHtml(d.label)}" data-disciplina="${d.id}">
  `).join("");
}

function getCheckedPermessi() {
  return Array.from(document.querySelectorAll("#new-role-permessi-list input[type=checkbox]:checked")).map(cb => cb.value);
}

function setCheckedPermessi(permessi) {
  document.querySelectorAll("#new-role-permessi-list input[type=checkbox]").forEach(cb => {
    cb.checked = (permessi || []).includes(cb.value);
  });
  syncAdminExclusive();
}

function syncAdminExclusive() {
  const adminCb = document.getElementById("perm-admin");
  document.querySelectorAll("#new-role-permessi-list input[type=checkbox]:not(#perm-admin)").forEach(cb => {
    cb.disabled = adminCb.checked;
    if (adminCb.checked) cb.checked = false;
  });
}

// ---------- Creazione utente senza perdere la sessione admin ----------
// Creare un utente con l'SDK client normale forza il login automatico
// sul nuovo account, disconnettendo l'admin. Per evitarlo, usiamo una
// seconda istanza "di servizio" della stessa app Firebase, isolata
// dalla sessione principale.
function getSecondaryAuth() {
  let secondaryApp = firebase.apps.find(a => a.name === "Secondary");
  if (!secondaryApp) {
    secondaryApp = firebase.initializeApp(firebaseConfig, "Secondary");
  }
  return secondaryApp.auth();
}

// Password iniziale leggibile (due parole a tema + numero) da comunicare
// direttamente al collaboratore — pensata per essere facile da leggere/
// dettare a voce o via WhatsApp, non per restare quella definitiva.
const PASSWORD_WORDS = ["corte", "rete", "match", "set", "volee", "servizio", "campo", "palla", "rovescio", "diritto", "smash", "slice"];
function generateReadablePassword() {
  const w1 = PASSWORD_WORDS[Math.floor(Math.random() * PASSWORD_WORDS.length)];
  let w2 = PASSWORD_WORDS[Math.floor(Math.random() * PASSWORD_WORDS.length)];
  while (w2 === w1) w2 = PASSWORD_WORDS[Math.floor(Math.random() * PASSWORD_WORDS.length)];
  const n = Math.floor(10 + Math.random() * 90);
  return `${w1}-${w2}-${n}`;
}

// Messaggio pronto da incollare (WhatsApp, email, di persona) con le
// credenziali del collaboratore appena creato.
function mostraCredenzialiCreate(nome, email, password) {
  const link = basePageUrl() + "index.html";
  const testo = `Ciao ${nome},\n\nEcco le tue credenziali di accesso a Sportcenter Manager Os (il gestionale del ${DATI_CENTRO.nome}):\n\nLink: ${link}\nEmail: ${email}\nPassword: ${password}\n\nAl primo accesso puoi cambiarla dalla pagina "Password" in alto.`;

  document.getElementById("new-user-credenziali-testo").textContent = testo;
  document.getElementById("new-user-fatto").classList.remove("hidden");

  const copiaBtn = document.getElementById("copia-credenziali-btn");
  copiaBtn.onclick = () => copyToClipboard(testo, copiaBtn);
}

// ---------- Utenti ----------

async function loadUsers() {
  const list = document.getElementById("users-list");
  list.innerHTML = `<div class="empty-state"><div class="display">Caricamento…</div></div>`;

  const snap = await db.collection("users").orderBy("nome").get();
  const users = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  usersCache = users;
  renderTeamEmailPicker();

  if (users.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="display">Nessun utente</div></div>`;
    return;
  }

  list.innerHTML = users.map(u => {
    const roleLabel = u.ruoloNome || u.ruoloId || "—";
    const tariffe = tariffeSummary(u);
    const attivo = u.attivo !== false;
    const ruolo = rolesCache.find(r => r.id === u.ruoloId);
    const targetIsAdmin = !!(ruolo && (ruolo.permessi || []).includes("*"));
    const mostraProvaCome = isAdmin(currentProfile) && !targetIsAdmin && attivo && u.id !== currentProfile.uid;
    return `
      <div class="team-card" data-uid="${u.id}">
        <div class="team-card-header">
          <div>
            <div class="team-card-name">${escapeHtml(u.nome || u.id)}</div>
            <div class="team-card-meta">${escapeHtml(u.email || "")} · ${escapeHtml(roleLabel)}${u.soggettoQuotaCampo ? " · quota campo" : ""}${u.stipendioFisso ? " · stipendio fisso" : ""}${u.puoRichiederePagamento ? " · pagamento online" : ""}${tariffe ? " · " + escapeHtml(tariffe) : ""}</div>
          </div>
          <span class="badge" style="${attivo ? "border-color:#7f9e4a;color:#c1e08f;" : "border-color:var(--danger);color:var(--danger);"}">${attivo ? "Attivo" : "Disattivato"}</span>
        </div>

        <div class="team-card-section">
          <div class="team-card-section-label">Ruolo</div>
          <div class="team-card-row">
            <select class="user-ruolo-select" data-uid="${u.id}">
              ${rolesCache.map(r => `<option value="${r.id}" ${r.id === u.ruoloId ? "selected" : ""}>${escapeHtml(r.id)}</option>`).join("")}
            </select>
            <button class="btn btn-ghost save-ruolo-btn" data-uid="${u.id}">Salva</button>
          </div>
        </div>

        ${u.aziendaId ? `
        <div class="team-card-section">
          <div class="team-card-section-label">Azienda (referente)</div>
          <div class="team-card-row">
            <span style="font-size:0.82rem;color:var(--chalk-grey);">${escapeHtml((aziendeCache.find(a => a.id === u.aziendaId) || {}).nome || u.aziendaId)} — si collega/scollega da Configurazione → Aziende convenzionate.</span>
          </div>
        </div>
        ` : ""}

        ${u.stipendioFisso ? `
        <div class="team-card-section">
          <div class="team-card-section-label">Contratto (per l'occupazione nelle Statistiche)</div>
          <div class="row2">
            <div class="field"><label>Ore a settimana</label><input type="number" min="1" max="60" step="0.5" class="contratto-ore" value="${u.oreSettimanali || 42}"></div>
            <div class="field"><label>Settimane di vacanza</label><input type="number" min="0" max="12" step="0.5" class="contratto-vacanze" value="${u.settimaneVacanza != null ? u.settimaneVacanza : 4}"></div>
          </div>
          <div class="field"><label>Inizio contratto (facoltativo)</label><input type="date" class="contratto-inizio" value="${escapeHtml(u.inizioContratto || "")}"></div>
          <button class="btn btn-ghost save-contratto-btn" data-uid="${u.id}">Salva contratto</button>
          <div class="error-msg contratto-esito"></div>
        </div>
        ` : ""}

        <div class="team-card-section">
          <div class="team-card-section-label">Tariffe orarie (CHF)</div>
          <div class="tariffe-container" data-uid="${u.id}">
            ${tariffeRowsFor(u).map(t => tariffaRowHtml(t)).join("")}
          </div>
          <div class="team-card-row" style="margin-top:8px;">
            <button class="btn btn-ghost add-tariffa-btn" data-uid="${u.id}">+ Aggiungi tariffa</button>
            <button class="btn btn-ghost save-tariffa-btn" data-uid="${u.id}">Salva tariffe</button>
          </div>
          <div class="error-msg tariffe-error" data-uid="${u.id}"></div>
          <p class="tariffa-hint">Date vuote = vale per tutte le ore. Chiudi una tariffa con "Al" e aprine una nuova con "Dal" per un aumento: i periodi già chiusi restano valutati alla tariffa di allora.${u.stipendioFisso ? " Con \"stipendio fisso\" attivo queste tariffe sono ignorate nel Resoconto: le ore restano visibili ma non generano compenso." : ""}</p>
        </div>

        <div class="team-card-section">
          <details class="prezzi-cliente" data-uid="${u.id}">
            <summary class="team-card-section-label">Prezzi al cliente (${(u.prezziCliente || []).length})</summary>
            <div class="prezzi-container"></div>
            <div class="team-card-row" style="margin-top:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-ghost add-prezzo-btn">+ Aggiungi prezzo</button>
              <button type="button" class="btn btn-ghost save-prezzi-btn">Salva prezzi</button>
            </div>
            <div class="team-card-row" style="margin-top:8px;">
              <select class="copia-prezzi-select">
                <option value="">Copia prezzi da…</option>
                ${users.filter(x => x.id !== u.id && (x.prezziCliente || []).length).map(x => `<option value="${x.id}">${escapeHtml(x.nome || x.id)}</option>`).join("")}
              </select>
            </div>
            <div class="error-msg prezzi-esito"></div>
            <p class="tariffa-hint">È il totale che paga il cliente. I campi lasciati vuoti valgono per tutti i casi; se più righe corrispondono vince la più dettagliata. La fascia oraria guarda l'ora di inizio. Per un aumento chiudi la riga con "Al" e aprine una nuova con "Dal".</p>
          </details>
        </div>

        <div class="team-card-actions">
          <button class="btn btn-ghost toggle-quotacampo-btn" data-uid="${u.id}" data-quotacampo="${!!u.soggettoQuotaCampo}">
            ${u.soggettoQuotaCampo ? "Rimuovi quota campo" : "Assegna quota campo"}
          </button>
          <button class="btn btn-ghost toggle-stipendiofisso-btn" data-uid="${u.id}" data-stipendiofisso="${!!u.stipendioFisso}">
            ${u.stipendioFisso ? "Rimuovi stipendio fisso" : "Segna come stipendio fisso"}
          </button>
          <button class="btn btn-ghost toggle-pagamento-btn" data-uid="${u.id}" data-pagamento="${!!u.puoRichiederePagamento}">
            ${u.puoRichiederePagamento ? "Rimuovi pagamento online" : "Assegna pagamento online"}
          </button>
          <button class="btn btn-ghost toggle-active-btn" data-uid="${u.id}" data-attivo="${attivo}">
            ${attivo ? "Disattiva" : "Riattiva"}
          </button>
          <button class="btn btn-ghost send-reset-btn" data-email="${escapeHtml(u.email || "")}" data-nome="${escapeHtml(u.nome || "")}">
            Prepara email reset password
          </button>
          <button class="btn btn-danger delete-user-btn" data-uid="${u.id}" data-nome="${escapeHtml(u.nome || u.id)}">
            Elimina utente
          </button>
          ${mostraProvaCome ? `
          <button class="btn btn-ghost prova-come-btn" data-uid="${u.id}" data-nome="${escapeHtml(u.nome || u.id)}">
            Prova come questo utente
          </button>
          ` : ""}
        </div>
      </div>
    `;
  }).join("");

  list.querySelectorAll(".prezzi-cliente").forEach(wirePrezziCliente);
  list.querySelectorAll(".toggle-active-btn").forEach(btn => {
    btn.addEventListener("click", onToggleActive);
  });
  list.querySelectorAll(".toggle-quotacampo-btn").forEach(btn => {
    btn.addEventListener("click", onToggleQuotaCampo);
  });
  list.querySelectorAll(".toggle-stipendiofisso-btn").forEach(btn => {
    btn.addEventListener("click", onToggleStipendioFisso);
  });
  list.querySelectorAll(".save-contratto-btn").forEach(btn => {
    btn.addEventListener("click", onSaveContratto);
  });
  list.querySelectorAll(".toggle-pagamento-btn").forEach(btn => {
    btn.addEventListener("click", onTogglePagamentoOnline);
  });
  list.querySelectorAll(".save-tariffa-btn").forEach(btn => {
    btn.addEventListener("click", onSaveTariffa);
  });
  list.querySelectorAll(".add-tariffa-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelector(`.tariffe-container[data-uid="${btn.dataset.uid}"]`)
        .insertAdjacentHTML("beforeend", tariffaRowHtml());
    });
  });
  // Delega sulla lista: le righe aggiunte dopo il render non avrebbero
  // un listener proprio.
  list.addEventListener("click", e => {
    const btn = e.target.closest(".tariffa-remove-btn");
    if (btn) btn.closest(".tariffa-row").remove();
  });
  list.querySelectorAll(".save-ruolo-btn").forEach(btn => {
    btn.addEventListener("click", onSaveRuolo);
  });
  list.querySelectorAll(".send-reset-btn").forEach(btn => {
    btn.addEventListener("click", onSendPasswordReset);
  });
  list.querySelectorAll(".delete-user-btn").forEach(btn => {
    btn.addEventListener("click", onDeleteUser);
  });
  list.querySelectorAll(".prova-come-btn").forEach(btn => {
    btn.addEventListener("click", () => onProvaComeUtente(btn, "staff", btn.dataset.uid, btn.dataset.nome));
  });
}

// ---------- Prezzi al cliente (users.prezziCliente) ----------

function prezzoClienteRowHtml(r = {}) {
  const opzione = (valore, testo, scelto) => `<option value="${escapeHtml(valore)}" ${valore === (scelto || "") ? "selected" : ""}>${escapeHtml(testo)}</option>`;
  const campo = (etichetta, html) => `<div class="field"><label>${etichetta}</label>${html}</div>`;
  const input = (classe, tipo, valore, extra = "") => `<input type="${tipo}" class="${classe}" value="${escapeHtml(String(valore ?? ""))}" ${extra}>`;
  // Una disciplina disattivata non è in DISCIPLINE: senza la sua opzione
  // il salvataggio perderebbe la riga.
  const discipline = [...DISCIPLINE];
  if (r.disciplina && !discipline.some(d => d.id === r.disciplina)) discipline.push({ id: r.disciplina, label: r.disciplina });
  return `
    <div class="row-card prezzo-cliente-row" data-tipo="${escapeHtml(r.tipoAttivitaId || "")}">
      <button type="button" class="row-remove prezzo-remove-btn">Rimuovi</button>
      <div class="row-label">Prezzo</div>
      <div class="row2">
        ${campo("Disciplina", `<select class="pc-disciplina">${opzione("", "— scegli —", r.disciplina)}${discipline.map(d => opzione(d.id, d.label, r.disciplina)).join("")}</select>`)}
        ${campo("Prestazione", `<select class="pc-tipo"></select>`)}
      </div>
      <div class="row2">
        ${campo("CHF", input("pc-prezzo", "number", r.prezzo, 'min="0" step="0.05"'))}
        ${campo("Unità", `<select class="pc-unita">${UNITA_PREZZO.map(u => opzione(u.id, u.label, r.unita || "ora")).join("")}</select>`)}
      </div>
      <div class="row2">
        ${campo("Dal", input("pc-dal", "date", r.periodoInizio))}
        ${campo("Al", input("pc-al", "date", r.periodoFine))}
      </div>
      <div class="row2">
        ${campo("Giorni", `<select class="pc-giorno">${opzione("", "Tutti", r.tipoGiorno)}${opzione("feriale", "Feriali (lun-sab)", r.tipoGiorno)}${opzione("domenica_festivo", "Domenica e festivi", r.tipoGiorno)}</select>`)}
        ${campo("Durata (min)", input("pc-durata", "number", r.durataMinuti, 'min="1" step="1"'))}
      </div>
      <div class="row2">
        ${campo("Dalle ore", input("pc-oradalle", "time", r.oraDalle))}
        ${campo("Alle ore", input("pc-oraalle", "time", r.oraAlle))}
      </div>
      <div class="row2">
        ${campo("Persone da", input("pc-personeda", "number", r.personeDa, 'min="1" step="1"'))}
        ${campo("Persone a", input("pc-personea", "number", r.personeA, 'min="1" step="1"'))}
      </div>
    </div>
  `;
}

// Le prestazioni dipendono dalla disciplina scelta nella riga; quelle a
// pezzo si prezzano solo "al pezzo" e le altre mai.
function syncPrezzoClienteRiga(row, tipoScelto) {
  const disciplina = row.querySelector(".pc-disciplina").value;
  const select = row.querySelector(".pc-tipo");
  const tipi = tipiAttivitaCache.filter(t => t.disciplina === disciplina);
  select.innerHTML = `<option value="">— scegli —</option>` + tipi.map(t => `<option value="${t.id}">${escapeHtml(t.nome)}</option>`).join("");
  if (tipoScelto && !tipi.some(t => t.id === tipoScelto)) {
    select.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(tipoScelto)}">tipo attività eliminato</option>`);
  }
  select.value = tipoScelto || "";
  syncPrezzoClienteUnita(row);
}

function syncPrezzoClienteUnita(row) {
  const tipo = tipiAttivitaCache.find(t => t.id === row.querySelector(".pc-tipo").value);
  const unita = row.querySelector(".pc-unita");
  if (!tipo) return;
  [...unita.options].forEach(o => { o.disabled = (o.value === "pezzo") !== !!tipo.aPezzo; });
  if (unita.selectedOptions[0].disabled) unita.value = tipo.aPezzo ? "pezzo" : "ora";
}

function aggiungiPrezziCliente(container, righe) {
  righe.forEach(r => {
    container.insertAdjacentHTML("beforeend", prezzoClienteRowHtml(r));
    syncPrezzoClienteRiga(container.lastElementChild, r.tipoAttivitaId);
  });
}

function wirePrezziCliente(box) {
  const uid = box.dataset.uid;
  const container = box.querySelector(".prezzi-container");
  const esito = box.querySelector(".prezzi-esito");
  const ordine = r => `${r.disciplina}|${(tipiAttivitaCache.find(t => t.id === r.tipoAttivitaId) || {}).nome || ""}|${r.periodoInizio || ""}|${r.oraDalle || ""}|${r.personeDa || 0}|${r.durataMinuti || 0}`;
  const utente = id => usersCache.find(u => u.id === id) || {};
  aggiungiPrezziCliente(container, [...(utente(uid).prezziCliente || [])].sort((a, b) => ordine(a).localeCompare(ordine(b))));

  box.querySelector(".add-prezzo-btn").addEventListener("click", () => aggiungiPrezziCliente(container, [{}]));
  container.addEventListener("click", e => {
    const btn = e.target.closest(".prezzo-remove-btn");
    if (btn) btn.closest(".prezzo-cliente-row").remove();
  });
  container.addEventListener("change", e => {
    const row = e.target.closest(".prezzo-cliente-row");
    if (e.target.matches(".pc-disciplina")) syncPrezzoClienteRiga(row);
    if (e.target.matches(".pc-tipo")) syncPrezzoClienteUnita(row);
  });
  box.querySelector(".copia-prezzi-select").addEventListener("change", e => {
    const da = utente(e.target.value);
    if (da.prezziCliente) {
      aggiungiPrezziCliente(container, da.prezziCliente);
      esito.textContent = `Prezzi di ${da.nome} aggiunti: controllali e premi "Salva prezzi".`;
    }
    e.target.value = "";
  });

  box.querySelector(".save-prezzi-btn").addEventListener("click", async e => {
    const btn = e.currentTarget;
    esito.textContent = "";
    const prezzi = [];
    for (const row of container.querySelectorAll(".prezzo-cliente-row")) {
      const v = classe => row.querySelector(classe).value;
      const n = classe => v(classe) === "" ? null : Number(v(classe));
      const riga = {
        disciplina: v(".pc-disciplina"), tipoAttivitaId: v(".pc-tipo"), unita: v(".pc-unita"), prezzo: n(".pc-prezzo"),
        periodoInizio: v(".pc-dal") || null, periodoFine: v(".pc-al") || null, tipoGiorno: v(".pc-giorno") || null,
        oraDalle: v(".pc-oradalle") || null, oraAlle: v(".pc-oraalle") || null,
        durataMinuti: n(".pc-durata"), personeDa: n(".pc-personeda"), personeA: n(".pc-personea")
      };
      if (!riga.disciplina || !riga.tipoAttivitaId || !(riga.prezzo >= 0) || riga.prezzo === null) {
        showError(esito, "Ogni riga deve avere disciplina, prestazione e CHF.");
        return;
      }
      prezzi.push(riga);
    }
    btn.disabled = true;
    try {
      await db.collection("users").doc(uid).update({ prezziCliente: prezzi });
      utente(uid).prezziCliente = prezzi;
      box.querySelector("summary").textContent = `Prezzi al cliente (${prezzi.length})`;
      esito.textContent = "Prezzi salvati.";
    } catch (err) {
      showError(esito, "Errore: " + err.message);
    } finally {
      btn.disabled = false;
    }
  });
}

// Cancellazione reale (Firestore + account Auth, irreversibile) — doppia
// conferma esplicita richiesta perché a differenza di "Disattiva" qui non
// si torna indietro.
async function onDeleteUser(e) {
  const btn = e.currentTarget;
  const uid = btn.dataset.uid;
  const nome = btn.dataset.nome;

  if (!confirm(`Eliminare definitivamente "${nome}"? Verranno cancellati sia l'account di accesso che tutti i suoi dati utente.`)) return;
  if (!confirm(`Sei sicuro? "${nome}" non potrà più accedere e l'operazione non è reversibile.`)) return;

  btn.disabled = true;
  btn.textContent = "Elimino…";
  try {
    const fn = cloudFunctions().httpsCallable("eliminaUtente");
    await fn({ uid });
    await loadUsers();
  } catch (err) {
    showError(document.getElementById("users-list-error"), "Errore: " + err.message);
    btn.disabled = false;
    btn.textContent = "Elimina utente";
  }
}

// ---------- Comunicazione al team (mailto con destinatari in CCN) ----------

function renderTeamEmailPicker() {
  const container = document.getElementById("team-email-list");
  if (!container) return;

  const conEmail = usersCache.filter(u => u.email);
  if (conEmail.length === 0) {
    container.innerHTML = `<div class="empty-state"><div class="display">Nessun utente con email</div></div>`;
    return;
  }

  container.innerHTML = conEmail.map(u => `
    <div class="checkbox-row">
      <input type="checkbox" class="team-email-cb" value="${escapeHtml(u.email)}" id="team-email-${u.id}" ${u.attivo !== false ? "checked" : ""}>
      <label for="team-email-${u.id}">${escapeHtml(u.nome || u.email)}${u.attivo === false ? " (disattivato)" : ""}</label>
    </div>
  `).join("");
}

// mailto standard: destinatari passati come parametro "bcc" invece che nella
// parte principale dell'indirizzo, così nessuno vede gli indirizzi altrui —
// niente da inviare/gestire lato server, si appoggia al programma email già
// configurato su chi clicca.
function onInviaEmailTeam() {
  const errorEl = document.getElementById("team-email-error");
  errorEl.textContent = "";

  const emails = Array.from(document.querySelectorAll(".team-email-cb:checked")).map(cb => cb.value);
  if (emails.length === 0) {
    showError(errorEl, "Seleziona almeno un destinatario.");
    return;
  }

  const oggetto = document.getElementById("team-email-oggetto").value.trim();
  const corpo = document.getElementById("team-email-corpo").value.trim();
  const calce = `${DATI_CENTRO.nome}\nSportcenter Manager OS\n${basePageUrl()}index.html`;
  const corpoConCalce = (corpo ? corpo + "\n\n" : "") + "--\n" + calce;

  const parti = [`bcc=${encodeURIComponent(emails.join(","))}`, `body=${encodeURIComponent(corpoConCalce)}`];
  if (oggetto) parti.push(`subject=${encodeURIComponent(oggetto)}`);

  window.location.href = `mailto:?${parti.join("&")}`;
}

// Genera SOLO il link (Cloud Function con Admin SDK, non spedisce nulla)
// e apre il client di posta di chi gestisce gli utenti con un testo di
// benvenuto già pronto — invio manuale, come le credenziali di un nuovo
// collaboratore. Bypassa l'invio automatico di Firebase
// (auth.sendPasswordResetEmail), spesso finito in spam o filtrato da
// alcuni provider, perché il mittente diventa una persona vera invece
// di un dominio Firebase condiviso.
async function onSendPasswordReset(e) {
  const btn = e.currentTarget;
  const email = btn.dataset.email;
  const nome = btn.dataset.nome || "";
  if (!email) {
    showError(document.getElementById("users-list-error"), "Questo utente non ha un'email registrata: impossibile preparare il reset.");
    return;
  }
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Preparazione…";
  try {
    const fn = cloudFunctions().httpsCallable("generaLinkResetPassword");
    const result = await fn({ email });
    const link = result.data.link;

    const oggetto = `Benvenuto in Sport-OS — ${DATI_CENTRO.nome}`;
    const corpo = `Ciao ${nome || ""},\n\nBenvenuto/a nel gestionale Sport-OS del ${DATI_CENTRO.nome}!\n\nPer impostare la tua password, apri questo link:\n${link}\n\nUna volta impostata, accedi da qui:\n${basePageUrl()}index.html\n\nEmail: ${email}`;
    const calce = `${DATI_CENTRO.nome}\nSportcenter Manager OS\n${basePageUrl()}index.html`;

    window.location.href = `mailto:?to=${encodeURIComponent(email)}&subject=${encodeURIComponent(oggetto)}&body=${encodeURIComponent(corpo + "\n\n--\n" + calce)}`;

    btn.textContent = "Email pronta";
    setTimeout(() => {
      btn.textContent = originalText;
      btn.disabled = false;
    }, 3000);
  } catch (err) {
    showError(document.getElementById("users-list-error"), "Errore: " + err.message);
    btn.textContent = originalText;
    btn.disabled = false;
  }
}

async function onToggleActive(e) {
  const btn = e.currentTarget;
  const uid = btn.dataset.uid;
  const nuovoStato = btn.dataset.attivo !== "true";
  btn.disabled = true;
  try {
    await db.collection("users").doc(uid).update({ attivo: nuovoStato });
    await loadUsers();
  } catch (err) {
    showError(document.getElementById("users-list-error"), "Errore: " + err.message);
    btn.disabled = false;
  }
}

async function onToggleQuotaCampo(e) {
  const btn = e.currentTarget;
  const uid = btn.dataset.uid;
  const nuovoStato = btn.dataset.quotacampo !== "true";
  btn.disabled = true;
  try {
    await db.collection("users").doc(uid).update({ soggettoQuotaCampo: nuovoStato });
    await loadUsers();
  } catch (err) {
    showError(document.getElementById("users-list-error"), "Errore: " + err.message);
    btn.disabled = false;
  }
}

// Collaboratore con stipendio fisso (es. Manuel Mazzella): le sue voci
// diario restano visibili in ogni vista del Resoconto (ore, tipo
// attività), ma il Resoconto salta il calcolo del compenso per lui —
// vedi importiPerEntry/dettaglioCostiPerTipoAttivita in resoconto.js —
// invece di segnalarlo come "voce senza tariffa configurata", che
// implicherebbe un errore di configurazione anziché una scelta voluta.
async function onToggleStipendioFisso(e) {
  const btn = e.currentTarget;
  const uid = btn.dataset.uid;
  const nuovoStato = btn.dataset.stipendiofisso !== "true";
  btn.disabled = true;
  try {
    await db.collection("users").doc(uid).update({ stipendioFisso: nuovoStato });
    await loadUsers();
  } catch (err) {
    showError(document.getElementById("users-list-error"), "Errore: " + err.message);
    btn.disabled = false;
  }
}

async function onSaveContratto(e) {
  const btn = e.currentTarget;
  const card = btn.closest(".team-card");
  const esito = card.querySelector(".contratto-esito");
  const ore = Number(card.querySelector(".contratto-ore").value);
  const vacanze = card.querySelector(".contratto-vacanze").value;
  esito.innerHTML = "";
  if (!(ore > 0 && ore <= 60) || vacanze === "" || !(Number(vacanze) >= 0 && Number(vacanze) <= 12)) {
    showError(esito, "Controlla ore settimanali e settimane di vacanza.");
    return;
  }
  btn.disabled = true;
  try {
    await db.collection("users").doc(btn.dataset.uid).update({
      oreSettimanali: ore,
      settimaneVacanza: Number(vacanze),
      inizioContratto: card.querySelector(".contratto-inizio").value
    });
    await loadUsers();
  } catch (err) {
    showError(esito, "Errore: " + err.message);
    btn.disabled = false;
  }
}

async function onTogglePagamentoOnline(e) {
  const btn = e.currentTarget;
  const uid = btn.dataset.uid;
  const nuovoStato = btn.dataset.pagamento !== "true";
  btn.disabled = true;
  try {
    await db.collection("users").doc(uid).update({ puoRichiederePagamento: nuovoStato });
    await loadUsers();
  } catch (err) {
    showError(document.getElementById("users-list-error"), "Errore: " + err.message);
    btn.disabled = false;
  }
}

function tariffaRowHtml(t = {}) {
  return `
    <div class="tariffa-row">
      <select class="tariffa-disciplina">
        ${DISCIPLINE.map(d => `<option value="${d.id}" ${d.id === t.disciplina ? "selected" : ""}>${escapeHtml(d.label)}</option>`).join("")}
      </select>
      <input type="number" class="tariffa-importo" min="0" step="0.5" placeholder="CHF/ora" value="${t.importo != null ? t.importo : ""}">
      <input type="date" class="tariffa-dal" aria-label="Valida dal" value="${t.periodoInizio || ""}">
      <input type="date" class="tariffa-al" aria-label="Valida fino al" value="${t.periodoFine || ""}">
      <button type="button" class="btn btn-ghost tariffa-remove-btn" aria-label="Rimuovi tariffa">×</button>
    </div>
  `;
}

async function onSaveTariffa(e) {
  const btn = e.currentTarget;
  const uid = btn.dataset.uid;
  // Errore accanto al bottone: quello in cima alla pagina resta fuori
  // schermo con una lista lunga e il salvataggio sembra non fare nulla.
  const errorEl = document.querySelector(`.tariffe-error[data-uid="${uid}"]`) || document.getElementById("users-list-error");
  errorEl.innerHTML = "";

  const tariffe = [];
  for (const row of document.querySelectorAll(`.tariffe-container[data-uid="${uid}"] .tariffa-row`)) {
    const importoRaw = row.querySelector(".tariffa-importo").value;
    if (!importoRaw) continue; // riga aggiunta e lasciata vuota
    // Una data digitata a metà (anno incompleto/troppo lungo) dà value ""
    // ma badInput: senza questo controllo verrebbe salvata come "nessuna data".
    if (row.querySelector(".tariffa-dal").validity.badInput || row.querySelector(".tariffa-al").validity.badInput) {
      showError(errorEl, "Una data non è valida: controlla giorno, mese e anno (4 cifre).");
      return;
    }
    const periodoInizio = row.querySelector(".tariffa-dal").value || null;
    const periodoFine = row.querySelector(".tariffa-al").value || null;
    if (periodoInizio && periodoFine && periodoInizio > periodoFine) {
      showError(errorEl, "Una tariffa ha la data di fine precedente a quella di inizio.");
      return;
    }
    tariffe.push({
      disciplina: row.querySelector(".tariffa-disciplina").value,
      importo: parseFloat(importoRaw),
      periodoInizio,
      periodoFine
    });
  }

  btn.disabled = true;
  try {
    // tariffeOrarie (formato storico senza periodo) viene rimosso: da qui
    // in poi comanda l'array. Tenerlo significherebbe che togliere una
    // riga non ha effetto, perché il vecchio valore resterebbe come
    // fallback nel calcolo del compenso.
    await db.collection("users").doc(uid).update({
      tariffe,
      tariffeOrarie: firebase.firestore.FieldValue.delete()
    });
    // Rilettura dal server: conferma che cosa è stato scritto davvero.
    const scritta = (await db.collection("users").doc(uid).get({ source: "server" })).data().tariffe || [];
    await loadUsers();
    const nuovoErrEl = document.querySelector(`.tariffe-error[data-uid="${uid}"]`);
    if (nuovoErrEl) {
      nuovoErrEl.style.color = "#7f9e4a";
      nuovoErrEl.textContent = "Salvato: " + (scritta.map(t => `${disciplinaLabel(t.disciplina)} CHF ${t.importo} dal ${t.periodoInizio || "—"} al ${t.periodoFine || "—"}`).join(" · ") || "nessuna tariffa");
    }
  } catch (err) {
    showError(errorEl, "Errore: " + err.message);
    btn.disabled = false;
  }
}

async function onSaveRuolo(e) {
  const btn = e.currentTarget;
  const uid = btn.dataset.uid;
  const ruoloId = document.querySelector(`.user-ruolo-select[data-uid="${uid}"]`).value;
  btn.disabled = true;
  try {
    await db.collection("users").doc(uid).update({ ruoloId, ruoloNome: ruoloId });
    await loadUsers();
  } catch (err) {
    showError(document.getElementById("users-list-error"), "Errore: " + err.message);
    btn.disabled = false;
  }
}

async function populateRoleSelect() {
  const select = document.getElementById("new-user-ruolo");
  const snap = await db.collection("roles").get();
  rolesCache = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  select.innerHTML = rolesCache.map(r => `<option value="${r.id}">${r.id}</option>`).join("");
}

// Solo per mostrare il nome nella riga di sola lettura "Azienda" delle
// card — il collegamento si fa esclusivamente da Configurazione →
// Aziende convenzionate (collegaReferenteAzienda), mai da qui.
async function caricaAziendeCache() {
  const snap = await db.collection("aziende").get();
  aziendeCache = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(a => a.attivo !== false);
}

async function onCreateUser(e) {
  e.preventDefault();
  const btn = document.getElementById("create-user-btn");
  const errorEl = document.getElementById("new-user-error");
  errorEl.textContent = "";
  btn.disabled = true;
  btn.textContent = "Creazione…";

  const nome = document.getElementById("new-user-nome").value.trim();
  const email = document.getElementById("new-user-email").value.trim();
  const ruoloId = document.getElementById("new-user-ruolo").value;
  const password = document.getElementById("new-user-password").value;
  const soggettoQuotaCampo = document.getElementById("new-user-quotacampo").checked;

  // Il form di creazione resta senza date: le tariffe iniziali valgono
  // da sempre. I periodi si aggiungono poi dalla scheda, al primo
  // adeguamento.
  const tariffe = [];
  document.querySelectorAll(".new-user-tariffa-input").forEach(input => {
    const val = parseFloat(input.value) || 0;
    if (val > 0) tariffe.push({ disciplina: input.dataset.disciplina, importo: val, periodoInizio: null, periodoFine: null });
  });

  try {
    const secondaryAuth = getSecondaryAuth();
    const cred = await secondaryAuth.createUserWithEmailAndPassword(email, password);
    const uid = cred.user.uid;

    await db.collection("users").doc(uid).set({
      nome,
      email,
      ruoloId,
      ruoloNome: ruoloId,
      attivo: true,
      soggettoQuotaCampo,
      tariffe
    });

    await secondaryAuth.signOut();

    mostraCredenzialiCreate(nome, email, password);

    document.getElementById("new-user-form").reset();
    document.getElementById("new-user-password").value = generateReadablePassword();
    await loadUsers();
  } catch (err) {
    showError(errorEl, "Errore: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Crea utente";
  }
}

// ---------- Ruoli ----------

async function loadRoles() {
  const list = document.getElementById("roles-list");
  list.innerHTML = `<div class="empty-state"><div class="display">Caricamento…</div></div>`;

  const snap = await db.collection("roles").get();
  const roles = snap.docs.map(d => ({ id: d.id, ...d.data() }));

  if (roles.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="display">Nessun ruolo</div></div>`;
    return;
  }

  list.innerHTML = roles.map(r => `
    <div class="entry-card" data-role-id="${r.id}">
      <div class="entry-main">
        <div class="entry-tipo">${escapeHtml(r.id)}</div>
        <div class="entry-meta">${(r.permessi || []).map(p => escapeHtml(permessoLabel(p))).join(", ") || "nessun permesso"}</div>
      </div>
      <button class="btn btn-ghost edit-role-btn" style="width:auto;padding:8px 12px;font-size:0.7rem;" data-id="${r.id}">Modifica</button>
    </div>
  `).join("");

  list.querySelectorAll(".edit-role-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const role = roles.find(r => r.id === btn.dataset.id);
      document.getElementById("new-role-id").value = role.id;
      setCheckedPermessi(role.permessi || []);
      document.getElementById("new-role-id").scrollIntoView({ behavior: "smooth", block: "center" });
    });
  });
}

async function onCreateRole(e) {
  e.preventDefault();
  const btn = document.getElementById("create-role-btn");
  const errorEl = document.getElementById("new-role-error");
  errorEl.textContent = "";
  btn.disabled = true;
  btn.textContent = "Salvataggio…";

  const roleId = document.getElementById("new-role-id").value.trim();
  const permessi = getCheckedPermessi();

  try {
    if (!roleId) throw new Error("Inserisci un ID ruolo (es. reception).");
    await db.collection("roles").doc(roleId).set({ permessi });
    document.getElementById("new-role-form").reset();
    syncAdminExclusive();
    await loadRoles();
    await populateRoleSelect();
  } catch (err) {
    showError(errorEl, "Errore: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Salva ruolo";
  }
}

// ---------- Init ----------

requireAuth(async (profile) => {
  currentProfile = profile;
  document.getElementById("user-chip").textContent = profile.nome + (profile.ruoloNome ? " · " + profile.ruoloNome : "");

  if (!hasPermission(profile, "users:gestisci")) {
    document.getElementById("access-denied").classList.remove("hidden");
    document.getElementById("admin-content").classList.add("hidden");
    return;
  }

  await loadDatiCentro();

  document.getElementById("new-user-form").addEventListener("submit", onCreateUser);
  document.getElementById("new-role-form").addEventListener("submit", onCreateRole);
  document.getElementById("perm-admin").addEventListener("change", syncAdminExclusive);
  document.getElementById("genera-password-btn").addEventListener("click", () => {
    document.getElementById("new-user-password").value = generateReadablePassword();
  });
  document.getElementById("new-user-password").value = generateReadablePassword();
  document.getElementById("team-email-tutti-btn").addEventListener("click", () => {
    document.querySelectorAll(".team-email-cb").forEach(cb => { cb.checked = true; });
  });
  document.getElementById("team-email-nessuno-btn").addEventListener("click", () => {
    document.querySelectorAll(".team-email-cb").forEach(cb => { cb.checked = false; });
  });
  document.getElementById("team-email-invia-btn").addEventListener("click", onInviaEmailTeam);

  await loadDiscipline();
  renderNewUserTariffeFields();

  await populateRoleSelect();
  await caricaAziendeCache();
  tipiAttivitaCache = (await db.collection("tipiAttivita").get()).docs
    .map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (a.ordine ?? 99) - (b.ordine ?? 99) || (a.nome || "").localeCompare(b.nome || ""));
  await loadUsers();
  await loadRoles();
});

document.getElementById("logout-link").addEventListener("click", (e) => {
  e.preventDefault();
  logout();
});
