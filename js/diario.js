// ============================================================
// diario.js — inserimento e riepilogo voci del diario giornaliero
// Richiede firebase-config.js, utils.js e auth.js già caricati.
// ============================================================

let currentProfile = null;
let viewingUserId = null; // uid di cui si sta visualizzando il diario
let todayEntriesUnsub = null;

let tipiAttivitaCache = [];
let campiCache = [];
let tipiGruppoPadelCache = [];
let allieviCache = [];
let rowCounter = 0;

// SLOT_TENNIS, ORARI_INIZIO_AUTO, generaOrari(), addMinuti() sono definiti
// in utils.js — condivisi con Corsi (stessa fonte per gli orari "prenotabili"
// per disciplina, niente liste duplicate che potrebbero disallinearsi).

function todayISO() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

// Disciplina senza campi propri che può usare quelli di tennis/squash.
// L'id lo sceglie chi crea la disciplina in Configurazione (può essere
// "preparatore-atletico", "preparatore_atletico"...): si riconosce da id
// o nome che contengono "preparator".
function usaCampiAltrui(disciplinaId) {
  const nome = (typeof disciplinaLabel === "function" ? disciplinaLabel(disciplinaId) : "") || "";
  return /preparator/i.test(String(disciplinaId || "")) || /preparator/i.test(nome);
}

// ---------- Caricamento cataloghi (tipi attività, campi, gruppo padel) ----------

async function loadCatalogs() {
  const [taSnap, cSnap, tgSnap, alSnap] = await Promise.all([
    db.collection("tipiAttivita").where("attivo", "==", true).get(),
    // Niente filtro "attivo" sui campi: come in resoconto.js (stesso motivo),
    // un campo disattivato (es. discipline sospese temporaneamente) deve
    // restare selezionabile qui, altrimenti le nuove voci diario di quella
    // disciplina si salvano senza campoNumero e Resoconto non calcola più
    // la quota campo in automatico.
    db.collection("campi").get(),
    db.collection("tipiGruppoPadel").where("attivo", "==", true).get(),
    db.collection("allievi").where("attivo", "==", true).get()
  ]);
  tipiAttivitaCache = taSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  campiCache = cSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  tipiGruppoPadelCache = tgSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  allieviCache = alSnap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.nome || "").localeCompare(b.nome || ""));
}

// ---------- Righe ripetibili del form ----------

function rowHtml(rowId) {
  return `
    <div class="row-card entry-row" data-row-id="${rowId}">
      <button type="button" class="row-remove" data-remove-row="${rowId}">Rimuovi</button>
      <div class="row2">
        <div class="field">
          <label>Disciplina</label>
          <select class="row-disciplina" required></select>
        </div>
        <div class="field">
          <label>Tipo attività</label>
          <select class="row-tipoattivita" required></select>
        </div>
      </div>
      <div class="row2">
        <div class="field row-campo-field" style="flex:0 0 100px;">
          <label>Campo</label>
          <select class="row-campo"></select>
        </div>
        <div class="field row-gruppo-field hidden">
          <label>Tipo gruppo</label>
          <select class="row-gruppo"></select>
        </div>
        <div class="field row-slot-field hidden">
          <label>Seleziona slot</label>
          <select class="row-slot"></select>
        </div>
      </div>
      <div class="field row-quantita-field">
        <label>Quantità (pezzi)</label>
        <input type="number" class="row-quantita" min="1" step="1" value="1">
      </div>
      <div class="field row-allievo-field hidden">
        <label>Allievi</label>
        <div class="row-allievo-list"></div>
        <button type="button" class="btn btn-ghost row-add-allievo-btn" style="width:auto;padding:6px 10px;font-size:0.7rem;margin-top:2px;">+ Aggiungi allievo</button>
      </div>
      <div class="field row-ultimominuto-field hidden">
        <div class="checkbox-row">
          <input type="checkbox" class="row-ultimominuto" id="row-ultimominuto-${rowId}">
          <label for="row-ultimominuto-${rowId}">Prenotata all'ultimo minuto (+CHF 5 quota campo)</label>
        </div>
      </div>
      <div class="row2">
        <div class="field row-nrore-field" style="flex:0 0 110px;">
          <label>Nr. ore</label>
          <input type="number" class="row-nrore" min="0" step="0.25" placeholder="es. 1.5">
        </div>
        <div class="field">
          <label>Note (opzionale)</label>
          <input type="text" class="row-note">
        </div>
      </div>
      <div class="row-label row-orari-hint">oppure specifica gli orari</div>
      <div class="row2 row-orari">
        <div class="field">
          <label>Ora inizio</label>
          <input type="time" class="row-orainizio-libera">
          <select class="row-orainizio-auto hidden"></select>
        </div>
        <div class="field">
          <label>Ora fine</label>
          <input type="time" class="row-orafine-libera">
          <input type="text" class="row-orafine-auto hidden" readonly tabindex="-1">
        </div>
      </div>
      <div class="row2">
        <div class="field row-persone-field" style="flex:0 0 130px;">
          <label>Nr. persone</label>
          <input type="number" class="row-nrpersone" min="1" step="1">
        </div>
        <div class="field">
          <label>Prezzo al cliente (CHF, totale)</label>
          <input type="number" class="row-prezzo" min="0" step="0.05">
          <small class="row-prezzo-hint" style="color:var(--chalk-grey);"></small>
        </div>
      </div>
    </div>
  `;
}

function populateRowDependents(rowEl) {
  const disciplina = rowEl.querySelector(".row-disciplina").value;

  const tipiPerDisciplina = tipiAttivitaCache
    .filter(t => t.disciplina === disciplina)
    .sort((a, b) => {
      const ao = a.ordine != null ? a.ordine : 99;
      const bo = b.ordine != null ? b.ordine : 99;
      return ao - bo || (a.nome || "").localeCompare(b.nome || "");
    });
  populateSelect(
    rowEl.querySelector(".row-tipoattivita"),
    tipiPerDisciplina.map(t => ({ id: t.id, label: t.nome }))
  );

  // Campo obbligatorio per tennis/squash (più campi tra cui scegliere) e per
  // il padel (un solo campo: si preseleziona da solo, niente placeholder "—"
  // da dover cambiare a mano).
  // Preparatore atletico: nessun campo proprio, ma può lavorare su un
  // campo di tennis o squash (facoltativo): serve per addebitare la quota
  // campo solo quando lo usa davvero. Il valore è "disciplina|numero".
  const campiPerDisciplina = (usaCampiAltrui(disciplina)
    ? campiCache.filter(c => ["tennis", "squash"].includes(c.disciplina))
    : campiCache.filter(c => c.disciplina === disciplina))
    .sort((a, b) => (a.disciplina || "").localeCompare(b.disciplina || "") || (a.numero || "").localeCompare(b.numero || "", undefined, { numeric: true }));
  const campoSelect = rowEl.querySelector(".row-campo");
  const campoUnico = disciplina === "padel" && campiPerDisciplina.length === 1;
  populateSelect(
    campoSelect,
    campiPerDisciplina.map(c => usaCampiAltrui(disciplina)
      ? { id: c.disciplina + "|" + c.numero, label: disciplinaLabel(c.disciplina) + " – Campo " + c.numero }
      : { id: c.numero, label: "Campo " + c.numero }),
    campoUnico ? undefined : "—"
  );
  // Obbligatorio/mostrato dipende anche dal tipo attività scelto (vedi
  // syncCampoField): un'attività come "Amministrazione" può non svolgersi
  // su un campo anche se la disciplina è tennis/squash/padel.
  syncCampoField(rowEl);

  const gruppoField = rowEl.querySelector(".row-gruppo-field");
  const gruppoSelect = rowEl.querySelector(".row-gruppo");
  if (disciplina === "padel" && tipiGruppoPadelCache.length > 0) {
    gruppoField.classList.remove("hidden");
    populateSelect(gruppoSelect, tipiGruppoPadelCache.map(g => ({ id: g.id, label: g.nome })), "—");
  } else {
    gruppoField.classList.add("hidden");
    gruppoSelect.innerHTML = "";
  }

  // Il tennis ha uno slot combinato inizio+fine (SLOT_TENNIS) accanto al
  // Campo, per velocizzare l'immissione rispetto a scegliere ora inizio e
  // ora fine separatamente. Resta comunque disponibile l'orario libero più
  // sotto ("oppure specifica gli orari") per situazioni non previste.
  const slotField = rowEl.querySelector(".row-slot-field");
  const slotSelect = rowEl.querySelector(".row-slot");
  if (disciplina === "tennis") {
    slotField.classList.remove("hidden");
    slotSelect.innerHTML = `<option value="">—</option>` +
      SLOT_TENNIS.map(([i, f]) => `<option value="${i}|${f}">${i}–${f}</option>`).join("");
  } else {
    slotField.classList.add("hidden");
    slotSelect.innerHTML = "";
  }

  // Padel e squash: se il tipo attività scelto ha una durata fissa
  // configurata, basta l'ora di inizio (griglia dedicata) e la fine si
  // calcola da sola — vedi syncOrarioAuto().
  syncOrarioAuto(rowEl);

  // Per il padel serve l'orario esatto (fascia oraria per la quota campo),
  // quindi si nasconde "Nr. ore" e si richiede l'orario invece di lasciarlo
  // come alternativa opzionale (gestito dentro syncOrarioAuto). Per il
  // tennis "Nr. ore" si nasconde perché ridondante: lo slot implica già
  // la durata.
  const nrOreField = rowEl.querySelector(".row-nrore-field");
  const orariHint = rowEl.querySelector(".row-orari-hint");

  if (disciplina === "padel" || disciplina === "tennis") {
    nrOreField.classList.add("hidden");
    rowEl.querySelector(".row-nrore").value = "";
  } else {
    nrOreField.classList.remove("hidden");
  }
  // Il padel non ha un vero "oppure" da segnalare (l'orario è comunque
  // obbligatorio, auto o libero che sia); il tennis sì (slot vs manuale).
  orariHint.classList.toggle("hidden", disciplina === "padel");
}

function tipoAttivitaSelezionato(rowEl) {
  return tipiAttivitaCache.find(t => t.id === rowEl.querySelector(".row-tipoattivita").value);
}

// Mostra il select "Ora inizio" a griglia (con fine calcolata in automatico)
// quando disciplina+tipo attività hanno una durata fissa configurata;
// altrimenti mostra l'orario libero. Il padel lo richiede sempre (in un modo
// o nell'altro); lo squash resta facoltativo (Nr. ore è un'alternativa valida).
function syncOrarioAuto(rowEl) {
  const disciplina = rowEl.querySelector(".row-disciplina").value;
  const tipo = tipoAttivitaSelezionato(rowEl);
  const listaInizio = ORARI_INIZIO_AUTO[disciplina];
  const usaAuto = !!(listaInizio && tipo && tipo.durataMinuti);

  const inizioAuto = rowEl.querySelector(".row-orainizio-auto");
  const fineAuto = rowEl.querySelector(".row-orafine-auto");
  const inizioLibera = rowEl.querySelector(".row-orainizio-libera");
  const fineLibera = rowEl.querySelector(".row-orafine-libera");

  inizioAuto.required = false;
  inizioLibera.required = false;
  fineLibera.required = false;

  if (usaAuto) {
    inizioAuto.innerHTML = `<option value="">—</option>` + listaInizio.map(t => `<option value="${t}">${t}</option>`).join("");
    inizioAuto.classList.remove("hidden");
    fineAuto.classList.remove("hidden");
    fineAuto.value = "";
    inizioLibera.classList.add("hidden");
    fineLibera.classList.add("hidden");
    inizioLibera.value = "";
    fineLibera.value = "";
    if (disciplina === "padel") inizioAuto.required = true;
  } else {
    inizioAuto.classList.add("hidden");
    fineAuto.classList.add("hidden");
    inizioAuto.value = "";
    inizioLibera.classList.remove("hidden");
    fineLibera.classList.remove("hidden");
    if (disciplina === "padel") {
      inizioLibera.required = true;
      fineLibera.required = true;
    }
  }
}

// Aggiorna dal vivo l'ora fine calcolata quando cambia l'ora di inizio
// scelta nel select automatico (padel/squash).
function aggiornaOraFineAuto(rowEl) {
  const inizioAuto = rowEl.querySelector(".row-orainizio-auto");
  const fineAuto = rowEl.querySelector(".row-orafine-auto");
  const tipo = tipoAttivitaSelezionato(rowEl);
  fineAuto.value = (inizioAuto.value && tipo && tipo.durataMinuti) ? addMinuti(inizioAuto.value, tipo.durataMinuti) : "";
}

// Per il tennis lo slot combinato ha priorità se scelto; per padel/squash
// l'ora inizio automatica (con fine calcolata) se visibile; altrimenti
// l'orario libero.
function orarioRiga(rowEl) {
  const slotField = rowEl.querySelector(".row-slot-field");
  const slotSelect = rowEl.querySelector(".row-slot");
  if (!slotField.classList.contains("hidden") && slotSelect.value) {
    const [oraInizio, oraFine] = slotSelect.value.split("|");
    return { oraInizio, oraFine };
  }

  const inizioAuto = rowEl.querySelector(".row-orainizio-auto");
  if (!inizioAuto.classList.contains("hidden") && inizioAuto.value) {
    const tipo = tipoAttivitaSelezionato(rowEl);
    const oraInizio = inizioAuto.value;
    const oraFine = tipo && tipo.durataMinuti ? addMinuti(oraInizio, tipo.durataMinuti) : "";
    return { oraInizio, oraFine };
  }
  return {
    oraInizio: rowEl.querySelector(".row-orainizio-libera").value,
    oraFine: rowEl.querySelector(".row-orafine-libera").value
  };
}

// Due voci si sovrappongono se stesso campo/disciplina ed entrambe hanno
// un orario che si incrocia. Voci senza campo o senza orario (es. inserite
// solo con "Nr. ore") non sono confrontabili e vengono ignorate.
function vociSiSovrappongono(a, b) {
  return a.disciplina === b.disciplina
    && (a.campoDisciplina || "") === (b.campoDisciplina || "")
    && a.campoNumero && b.campoNumero && a.campoNumero === b.campoNumero
    && a.oraInizio && a.oraFine && b.oraInizio && b.oraFine
    && a.oraInizio < b.oraFine && b.oraInizio < a.oraFine;
}

// Alcuni tipi attività (es. Sparring, Private Soci, Non Soci) richiedono
// il nome di almeno un allievo per la fatturazione — e per le lezioni di
// gruppo può servirne più di uno, quindi il campo è una lista dinamica
// (stesso pattern "aggiungi/rimuovi" già usato per le righe attività),
// non un singolo select. Il campo compare solo quando il tipo attività
// selezionato ha il flag richiedeAllievo, e ogni riga permette di
// scegliere un allievo esistente o aggiungerne uno nuovo al volo.
let allievoItemCounter = 0;

function allievoItemHtml(itemId) {
  const options = allieviCache.map(a => `<option value="${a.id}">${escapeHtml(a.nome)}</option>`).join("");
  return `
    <div class="row-allievo-item" data-item-id="${itemId}">
      <div class="row2" style="align-items:flex-start;">
        <select class="row-allievo-select" style="flex:1;" required>
          <option value="">—</option>
          ${options}
          <option value="__new__">+ Nuovo allievo…</option>
        </select>
        <button type="button" class="btn btn-ghost row-allievo-remove hidden" style="width:auto;padding:12px 14px;flex:0 0 auto;">×</button>
      </div>
      <input type="text" class="row-allievo-nuovo hidden" placeholder="Nome allievo" style="margin-top:8px;">
    </div>
  `;
}

function updateAllievoRemoveButtons(rowEl) {
  const items = rowEl.querySelectorAll(".row-allievo-item");
  items.forEach(item => {
    item.querySelector(".row-allievo-remove").classList.toggle("hidden", items.length <= 1);
  });
}

function addAllievoItem(rowEl) {
  allievoItemCounter++;
  const list = rowEl.querySelector(".row-allievo-list");
  list.insertAdjacentHTML("beforeend", allievoItemHtml(allievoItemCounter));

  const itemEl = list.querySelector(`[data-item-id="${allievoItemCounter}"]`);
  itemEl.querySelector(".row-allievo-select").addEventListener("change", (e) => {
    const nuovoInput = itemEl.querySelector(".row-allievo-nuovo");
    if (e.target.value === "__new__") {
      nuovoInput.classList.remove("hidden");
      nuovoInput.required = true;
      nuovoInput.focus();
    } else {
      nuovoInput.classList.add("hidden");
      nuovoInput.required = false;
      nuovoInput.value = "";
    }
  });
  itemEl.querySelector(".row-allievo-remove").addEventListener("click", () => {
    itemEl.remove();
    updateAllievoRemoveButtons(rowEl);
  });

  updateAllievoRemoveButtons(rowEl);
}

// Il campo va scelto solo se la disciplina lo prevede (tennis/squash/
// padel) E il tipo attività non ha esplicitamente disattivato il
// requisito (richiedeCampo === false, es. "Amministrazione": si registra
// sotto una disciplina ma non si svolge su un campo). Finché il tipo
// attività non specifica nulla (richiedeCampo assente = voci create
// prima dell'introduzione di questo flag), il comportamento resta quello
// di sempre: obbligatorio per tennis/squash/padel.
function syncCampoField(rowEl) {
  const disciplina = rowEl.querySelector(".row-disciplina").value;
  const tipo = tipoAttivitaSelezionato(rowEl);
  const campoField = rowEl.querySelector(".row-campo-field");
  const campoSelect = rowEl.querySelector(".row-campo");
  const campiDisponibili = campoSelect.querySelectorAll('option:not([value=""])').length > 0;

  const disciplinaConCampo = ["tennis", "squash", "padel"].includes(disciplina) || usaCampiAltrui(disciplina);
  const tipoEsclude = tipo && tipo.richiedeCampo === false;
  const richiedeCampo = !usaCampiAltrui(disciplina) && disciplinaConCampo && !tipoEsclude && campiDisponibili;

  campoSelect.required = richiedeCampo;
  // Preparatore atletico: campo sempre visibile (facoltativo) anche se il
  // tipo attività è "niente campo", perché serve a segnare quando usa un
  // campo di tennis/squash e quindi la quota campo.
  const nascondi = !disciplinaConCampo || (tipoEsclude && !usaCampiAltrui(disciplina));
  campoField.classList.toggle("hidden", nascondi);
}

function syncAllievoField(rowEl) {
  const tipoAttivitaSel = rowEl.querySelector(".row-tipoattivita");
  const tipo = tipiAttivitaCache.find(t => t.id === tipoAttivitaSel.value);
  const field = rowEl.querySelector(".row-allievo-field");
  const list = rowEl.querySelector(".row-allievo-list");

  if (tipo && tipo.richiedeAllievo) {
    field.classList.remove("hidden");
    // Solo alla prima attivazione del campo per questa riga (lista
    // vuota): non azzerare gli allievi già scelti se l'utente sta solo
    // ritoccando altri campi della stessa riga.
    if (list.children.length === 0) addAllievoItem(rowEl);
  } else {
    field.classList.add("hidden");
    list.innerHTML = "";
  }
}

// Disponibile solo per i tipi attività marcati in Configurazione (tipico:
// lezioni private tennis soci/non soci) — vedi tipo.ultimoMinutoDisponibile.
// Se il tipo attività cambia e il campo si nasconde, la spunta si azzera:
// altrimenti resterebbe salvato un sovrapprezzo non più pertinente al
// nuovo tipo scelto.
function syncUltimoMinutoField(rowEl) {
  const tipoAttivitaSel = rowEl.querySelector(".row-tipoattivita");
  const tipo = tipiAttivitaCache.find(t => t.id === tipoAttivitaSel.value);
  const field = rowEl.querySelector(".row-ultimominuto-field");

  if (tipo && tipo.ultimoMinutoDisponibile) {
    field.classList.remove("hidden");
  } else {
    field.classList.add("hidden");
    rowEl.querySelector(".row-ultimominuto").checked = false;
  }
}

function addRow() {
  rowCounter++;
  const container = document.getElementById("rows-container");
  container.insertAdjacentHTML("beforeend", rowHtml(rowCounter));

  const rowEl = container.querySelector(`[data-row-id="${rowCounter}"]`);
  populateSelect(rowEl.querySelector(".row-disciplina"), DISCIPLINE);
  populateRowDependents(rowEl);
  syncAllievoField(rowEl);
  syncUltimoMinutoField(rowEl);

  rowEl.querySelector(".row-disciplina").addEventListener("change", () => {
    populateRowDependents(rowEl);
    syncAllievoField(rowEl);
    syncUltimoMinutoField(rowEl);
  });
  rowEl.querySelector(".row-tipoattivita").addEventListener("change", () => {
    syncAllievoField(rowEl);
    syncUltimoMinutoField(rowEl);
    syncOrarioAuto(rowEl);
    syncCampoField(rowEl);
  });
  rowEl.querySelector(".row-orainizio-auto").addEventListener("change", () => aggiornaOraFineAuto(rowEl));
  rowEl.querySelector(".row-add-allievo-btn").addEventListener("click", () => addAllievoItem(rowEl));
  wirePrezzo(rowEl);
  aggiornaPrezzoRiga(rowEl);

  updateRemoveButtons();
}

function updateRemoveButtons() {
  const rows = document.querySelectorAll(".entry-row");
  rows.forEach(r => {
    r.querySelector(".row-remove").classList.toggle("hidden", rows.length <= 1);
  });
}

function wireRowRemoval() {
  document.getElementById("rows-container").addEventListener("click", (e) => {
    if (e.target.matches("[data-remove-row]")) {
      e.target.closest(".entry-row").remove();
      updateRemoveButtons();
    }
  });
}

// ---------- Prezzo al cliente ----------

// Listino (users.prezziCliente) del maestro a cui appartiene la voce. Chi
// approva può non avere il permesso di leggere il profilo altrui: in quel
// caso non si propone nulla e il prezzo salvato resta com'è.
const listiniCache = {};
function listinoDi(uid) {
  if (!listiniCache[uid]) {
    listiniCache[uid] = db.collection("users").doc(uid).get()
      .then(d => (d.exists && d.data().prezziCliente) || [])
      .catch(() => { delete listiniCache[uid]; return []; });
  }
  return listiniCache[uid];
}

function tipoAPezzo(rowEl) {
  const tipo = tipoAttivitaSelezionato(rowEl);
  return !!(tipo && tipo.aPezzo);
}

// I dati della riga che decidono il prezzo di listino.
function vocePerPrezzo(rowEl) {
  const aPezzo = tipoAPezzo(rowEl);
  const { oraInizio, oraFine } = aPezzo ? {} : orarioRiga(rowEl);
  const nrOreRaw = rowEl.querySelector(".row-nrore").value;
  const scelti = [...rowEl.querySelectorAll(".row-allievo-select")].filter(s => s.value).length;
  return {
    disciplina: rowEl.querySelector(".row-disciplina").value,
    tipoAttivitaId: rowEl.querySelector(".row-tipoattivita").value,
    data: rowEl.dataset.data || document.getElementById("data").value,
    oraInizio: oraInizio || null,
    oraFine: oraFine || null,
    ore: nrOreRaw ? parseFloat(nrOreRaw) : (oraInizio && oraFine ? calcOre(oraInizio, oraFine) : 0),
    nrPersone: parseInt(rowEl.querySelector(".row-nrpersone").value, 10) || scelti || null,
    quantita: aPezzo ? parseInt(rowEl.querySelector(".row-quantita").value, 10) || 0 : null
  };
}

async function aggiornaPrezzoRiga(rowEl) {
  const aPezzo = tipoAPezzo(rowEl);
  rowEl.classList.toggle("a-pezzo", aPezzo);
  if (aPezzo) rowEl.querySelectorAll(".row-orari input, .row-orari select, .row-campo-field select, .row-slot-field select").forEach(el => { el.required = false; });

  const voce = vocePerPrezzo(rowEl);
  const scelti = [...rowEl.querySelectorAll(".row-allievo-select")].filter(s => s.value).length;
  rowEl.querySelector(".row-nrpersone").placeholder = scelti ? String(scelti) : "";

  const listino = await listinoDi(rowEl.dataset.userId || currentProfile.uid);
  const proposto = prezzoDaListino(listino, voce);
  const input = rowEl.querySelector(".row-prezzo");
  const hint = rowEl.querySelector(".row-prezzo-hint");
  rowEl.dataset.listino = proposto == null ? "" : String(proposto);

  // Voce in modifica: finché non cambia nulla di ciò che decide il prezzo
  // resta quello salvato, anche se il listino nel frattempo è cambiato.
  const firma = JSON.stringify(voce);
  const invariata = rowEl.dataset.firma === firma;
  if (!invariata) delete rowEl.dataset.firma;
  if (!invariata && !rowEl.dataset.manuale) input.value = proposto == null ? "" : proposto.toFixed(2);

  if (proposto == null) hint.textContent = "Nessun prezzo di listino per questa attività.";
  else if (input.value && Number(input.value) !== proposto) hint.textContent = `Listino: CHF ${proposto.toFixed(2)}`;
  else hint.textContent = "Dal listino, modificabile.";
}

function wirePrezzo(rowEl) {
  const input = rowEl.querySelector(".row-prezzo");
  // Scritto a mano: non viene più sovrascritto. Svuotandolo si torna al listino.
  input.addEventListener("input", () => {
    if (input.value) rowEl.dataset.manuale = "1";
    else delete rowEl.dataset.manuale;
    delete rowEl.dataset.firma;
  });
  // In bubbling: gira dopo i listener dei singoli campi, che hanno già
  // aggiornato orari e visibilità.
  rowEl.addEventListener("change", () => aggiornaPrezzoRiga(rowEl));
  rowEl.addEventListener("input", e => {
    if (e.target.matches(".row-nrore, .row-nrpersone, .row-quantita, .row-orainizio-libera, .row-orafine-libera")) aggiornaPrezzoRiga(rowEl);
  });
  rowEl.addEventListener("click", e => {
    if (e.target.closest(".row-allievo-remove")) setTimeout(() => aggiornaPrezzoRiga(rowEl));
  });
}

// ---------- Init form ----------

function initForm() {
  document.getElementById("data").value = todayISO();

  if (tipiAttivitaCache.length === 0) {
    document.getElementById("catalog-warning").classList.remove("hidden");
    document.getElementById("entry-form").classList.add("hidden");
    return;
  }

  addRow();
  document.getElementById("data").addEventListener("change", () => {
    document.querySelectorAll("#rows-container .entry-row").forEach(aggiornaPrezzoRiga);
  });
  document.getElementById("add-row-btn").addEventListener("click", addRow);
  wireRowRemoval();
  document.getElementById("entry-form").addEventListener("submit", onSubmitEntry);
}

function selectedLabel(selectEl) {
  const opt = selectEl.options[selectEl.selectedIndex];
  return opt ? opt.textContent : "";
}

// Legge una riga del form (nuova voce o riga di modifica, stessa
// struttura — vedi rowHtml) e ne ricava l'oggetto voce diario pronto per
// Firestore. Usata sia da onSubmitEntry (creazione, più righe insieme)
// sia da onSalvaModificaVoce (un'amministrazione che corregge una voce
// prima di approvarla, vedi apriModificaVoce) — stessa validazione in
// entrambi i casi, un solo posto da tenere allineato.
async function estraiEntryDaRiga(rowEl, dataVal) {
  const disciplina = rowEl.querySelector(".row-disciplina").value;
  const tipoAttivitaSel = rowEl.querySelector(".row-tipoattivita");
  const campoSel = rowEl.querySelector(".row-campo");
  const gruppoSel = rowEl.querySelector(".row-gruppo");
  const aPezzo = tipoAPezzo(rowEl);
  const { oraInizio, oraFine } = aPezzo ? {} : orarioRiga(rowEl);
  const nrOreRaw = rowEl.querySelector(".row-nrore").value;
  const note = rowEl.querySelector(".row-note").value.trim();
  const quantita = parseInt(rowEl.querySelector(".row-quantita").value, 10);

  let ore;
  if (aPezzo) {
    if (!(quantita > 0)) throw new Error("Inserisci la quantità.");
    // Il tempo impiegato resta: serve per compenso e statistiche.
    ore = nrOreRaw ? parseFloat(nrOreRaw) : 0;
  } else if (nrOreRaw) {
    ore = parseFloat(nrOreRaw);
  } else if (oraInizio && oraFine) {
    ore = calcOre(oraInizio, oraFine);
  } else {
    throw new Error("Per ogni riga inserisci il numero di ore oppure ora inizio e ora fine.");
  }

  const entry = {
    userId: currentProfile.uid,
    userNome: currentProfile.nome,
    data: dataVal,
    disciplina,
    tipoAttivitaId: tipoAttivitaSel.value,
    tipoAttivitaNome: selectedLabel(tipoAttivitaSel),
    ore,
    note,
    approvato: false,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  };

  if (oraInizio) entry.oraInizio = oraInizio;
  if (oraFine) entry.oraFine = oraFine;
  if (aPezzo) entry.quantita = quantita;
  if (campoSel.value && !aPezzo) {
    if (usaCampiAltrui(disciplina)) {
      const [campoDisciplina, campoNumero] = campoSel.value.split("|");
      entry.campoDisciplina = campoDisciplina;
      entry.campoNumero = campoNumero;
    } else {
      entry.campoNumero = campoSel.value;
    }
  }
  // Sempre scritto esplicitamente (mai omesso come gli altri campi
  // opzionali): in modifica, onSalvaModificaVoce fa un update() con solo i
  // campi restituiti da qui, quindi se il maestro toglie la spunta va
  // salvato "false", non semplicemente omesso, altrimenti un vecchio
  // "true" resterebbe in Firestore.
  const ultimoMinutoField = rowEl.querySelector(".row-ultimominuto-field");
  entry.prenotataUltimoMinuto = !ultimoMinutoField.classList.contains("hidden")
    && rowEl.querySelector(".row-ultimominuto").checked;
  if (disciplina === "padel" && gruppoSel && gruppoSel.value) {
    entry.tipoGruppoId = gruppoSel.value;
    entry.tipoGruppoNome = selectedLabel(gruppoSel);
  }

  const tipo = tipiAttivitaCache.find(t => t.id === tipoAttivitaSel.value);
  if (tipo && tipo.richiedeAllievo) {
    const allievoIds = [];
    const allievoNomi = [];
    const items = rowEl.querySelectorAll(".row-allievo-item");
    for (const item of items) {
      const sel = item.querySelector(".row-allievo-select");
      if (sel.value === "__new__") {
        const nomeNuovo = item.querySelector(".row-allievo-nuovo").value.trim();
        if (!nomeNuovo) throw new Error("Inserisci il nome del nuovo allievo.");
        const ref = await db.collection("allievi").add({ nome: nomeNuovo, attivo: true });
        allieviCache.push({ id: ref.id, nome: nomeNuovo, attivo: true });
        allievoIds.push(ref.id);
        allievoNomi.push(nomeNuovo);
      } else if (sel.value) {
        allievoIds.push(sel.value);
        allievoNomi.push(selectedLabel(sel));
      }
    }
    if (allievoIds.length === 0) throw new Error("Seleziona o inserisci almeno un allievo.");
    entry.allievoIds = allievoIds;
    entry.allievoNomi = allievoNomi;
    // Campi singolari mantenuti per compatibilità con voci/report che
    // leggono ancora "il primo" allievo di una voce.
    entry.allievoId = allievoIds[0];
    entry.allievoNome = allievoNomi[0];
  }

  // Persone e prezzo al cliente, letti dopo gli allievi.
  const persone = parseInt(rowEl.querySelector(".row-nrpersone").value, 10)
    || (entry.allievoIds ? entry.allievoIds.length : 0);
  if (!aPezzo && persone > 0) entry.nrPersone = persone;

  await aggiornaPrezzoRiga(rowEl);
  const prezzoRaw = rowEl.querySelector(".row-prezzo").value;
  if (prezzoRaw !== "") {
    const prezzo = parseFloat(prezzoRaw);
    if (!(prezzo >= 0)) throw new Error("Il prezzo al cliente non è valido.");
    entry.prezzoCliente = prezzo;
    if (rowEl.dataset.listino !== "") entry.prezzoListino = Number(rowEl.dataset.listino);
  }

  return entry;
}

async function onSubmitEntry(e) {
  e.preventDefault();
  const btn = document.getElementById("save-btn");
  btn.disabled = true;
  btn.textContent = "Salvataggio…";

  const errorEl = document.getElementById("entry-form-error");
  errorEl.innerHTML = "";

  const dataVal = document.getElementById("data").value;
  const rows = Array.from(document.querySelectorAll(".entry-row"));

  try {
    const entries = [];
    for (const rowEl of rows) {
      entries.push(await estraiEntryDaRiga(rowEl, dataVal));
    }

    // Verifica sovrapposizioni di campo/orario tra le righe appena inserite...
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        if (vociSiSovrappongono(entries[i], entries[j])) {
          throw new Error(`Due righe si sovrappongono su Campo ${entries[i].campoNumero} (${entries[i].oraInizio}–${entries[i].oraFine} e ${entries[j].oraInizio}–${entries[j].oraFine}).`);
        }
      }
    }

    // ...e con le voci che hai già salvato oggi (stesso utente, stesso giorno).
    const esistentiSnap = await db.collection("diario")
      .where("userId", "==", currentProfile.uid)
      .where("data", "==", dataVal)
      .get();
    const esistenti = esistentiSnap.docs.map(d => d.data());
    for (const nuova of entries) {
      const conflitto = esistenti.find(e => vociSiSovrappongono(nuova, e));
      if (conflitto) {
        throw new Error(`Hai già una voce su Campo ${nuova.campoNumero} dalle ${conflitto.oraInizio} alle ${conflitto.oraFine} che si sovrappone a ${nuova.oraInizio}–${nuova.oraFine}.`);
      }
    }

    const batch = db.batch();
    entries.forEach(entry => {
      batch.set(db.collection("diario").doc(), entry);
    });
    await batch.commit();

    document.getElementById("rows-container").innerHTML = "";
    rowCounter = 0;
    addRow();
    document.getElementById("data").value = dataVal;
  } catch (err) {
    showError(errorEl, "Errore nel salvataggio: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Salva";
  }
}

// ---------- Elenco voci di oggi ----------

// ---------- Pagamento online (maestri abilitati, flag puoRichiederePagamento) ----------

function pagamentoOnlineActionHtml(en) {
  if (!currentProfile.puoRichiederePagamento && !isAdmin(currentProfile)) return "";

  if (en.pagamentoOnlineStato === "PENDING") {
    return `
      <button type="button" class="btn btn-ghost copia-link-pagamento-btn" style="width:auto;padding:6px 10px;font-size:0.65rem;" data-link="${escapeHtml(en.pagamentoOnlineLink || "")}">Copia link</button>
      <button type="button" class="btn btn-ghost mostra-qr-btn" style="width:auto;padding:6px 10px;font-size:0.65rem;" data-id="${en.id}" data-link="${escapeHtml(en.pagamentoOnlineLink || "")}">Mostra QR</button>
    `;
  }
  if (en.pagamentoOnlineStato === "PAID") return "";

  const label = en.pagamentoOnlineStato === "FAILED" ? "Riprova pagamento online" : "Paga online";
  return `<button type="button" class="btn btn-ghost richiedi-pagamento-btn" style="width:auto;padding:6px 10px;font-size:0.65rem;" data-id="${en.id}">${label}</button>`;
}

async function onRichiediPagamento(entryId, btn) {
  const importoRaw = prompt("Importo da richiedere al cliente (CHF):", "");
  if (importoRaw === null) return;
  const importo = parseFloat(importoRaw);
  if (isNaN(importo) || importo <= 0) {
    alert("Importo non valido.");
    return;
  }

  btn.disabled = true;
  btn.textContent = "Attendere…";
  mostraCaricamento("Creazione della richiesta di pagamento in corso…");
  try {
    const fn = cloudFunctions().httpsCallable("richiediPagamentoDiario");
    // Niente copia automatica qui: dopo un'attesa di rete (questa
    // chiamata) Safari invalida il permesso di scrittura degli appunti
    // legato al click originale, quindi la copia fallirebbe in
    // silenzio. Il pulsante "Copia link pagamento"/il QR che compaiono
    // dopo (voce ricaricata in automatico) partono invece da un click
    // fresco e funzionano in modo affidabile.
    await fn({ entryId, importo });
    nascondiCaricamento();
  } catch (err) {
    nascondiCaricamento();
    alert("Errore: " + err.message);
    btn.disabled = false;
    btn.textContent = "Paga online";
  }
}

// Mostra/nasconde il QR del link di pagamento — utile quando il maestro
// è di persona col cliente (lo inquadra e paga subito, niente copia/
// incolla). Generato al primo click, non a ogni render: qrcodejs non
// va richiamato due volte sullo stesso contenitore.
function toggleQrPagamento(entryId, link) {
  const container = document.getElementById(`qr-pagamento-${entryId}`);
  if (!container) return;

  if (!container.classList.contains("hidden")) {
    container.classList.add("hidden");
    return;
  }
  if (!container.dataset.generato) {
    new QRCode(container, {
      text: link,
      width: 160,
      height: 160,
      colorDark: "#0d1f30",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.M
    });
    container.dataset.generato = "1";
  }
  container.classList.remove("hidden");
}

function wirePagamentoOnlineButtons(container) {
  container.querySelectorAll(".richiedi-pagamento-btn").forEach(btn => {
    btn.addEventListener("click", () => onRichiediPagamento(btn.dataset.id, btn));
  });
  container.querySelectorAll(".copia-link-pagamento-btn").forEach(btn => {
    btn.addEventListener("click", () => copyToClipboard(btn.dataset.link, btn));
  });
  container.querySelectorAll(".mostra-qr-btn").forEach(btn => {
    btn.addEventListener("click", () => toggleQrPagamento(btn.dataset.id, btn.dataset.link));
  });
}

function metaPrezzo(en) {
  const parti = [];
  if (en.quantita) parti.push(`${en.quantita} pz`);
  if (en.prezzoCliente != null) {
    const diverso = en.prezzoListino != null && en.prezzoListino !== en.prezzoCliente;
    parti.push(`Cliente CHF ${en.prezzoCliente.toFixed(2)}${diverso ? ` (listino ${en.prezzoListino.toFixed(2)})` : ""}`);
  }
  return parti;
}

function renderEntries(entries) {
  const list = document.getElementById("entries-list");
  const totalEl = document.getElementById("today-total");

  if (entries.length === 0) {
    list.innerHTML = `<div class="empty-state">
      <div class="display">Nessuna voce oggi</div>
      <p>Inserisci la prima attività dal form qui sopra.</p>
    </div>`;
    totalEl.textContent = "0.0";
    return;
  }

  let total = 0;
  list.innerHTML = entries.map(en => {
    total += en.ore || 0;

    const metaParts = [];
    if (en.campoNumero) metaParts.push((en.campoDisciplina ? disciplinaLabel(en.campoDisciplina) + " " : "") + "Campo " + en.campoNumero);
    if (en.tipoUtenzaNome) metaParts.push(en.tipoUtenzaNome);
    if (en.tipoGruppoNome) metaParts.push(en.tipoGruppoNome);
    if (nomiAllievi(en)) metaParts.push("Allievo: " + nomiAllievi(en));
    if (en.oraInizio || en.oraFine) metaParts.push(`${en.oraInizio || "—"}–${en.oraFine || "—"}`);
    if (en.prenotataUltimoMinuto) metaParts.push("Ultimo minuto (+CHF 5)");
    if (en.note) metaParts.push(en.note);
    metaParts.push(...metaPrezzo(en));

    return `
      <div>
        <div class="entry-card">
          <div class="entry-main">
            <span class="badge ${en.disciplina}">${disciplinaLabel(en.disciplina)}</span>
            <div class="entry-tipo">${escapeHtml(tipoAttivitaLabelFor(en))}</div>
            <div class="entry-meta">${escapeHtml(metaParts.join(" · "))}</div>
            <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;">
              <span class="chip-audit">Inserito da ${escapeHtml(en.userNome || "—")} · ${formatTimestamp(en.createdAt)}</span>
              ${en.modificatoDaNome ? `<span class="chip-audit">Modificato da ${escapeHtml(en.modificatoDaNome)} · ${formatTimestamp(en.modificatoAt)}</span>` : ""}
              ${en.approvato ? `<span class="chip-audit approvato">Approvato da ${escapeHtml(en.approvatoDaNome || "—")} · ${formatTimestamp(en.approvatoAt)}</span>` : ""}
              ${en.pagamentoOnlineStato === "PAID" ? `<span class="chip-audit approvato">Pagato online CHF ${(en.pagamentoOnlineImporto || 0).toFixed(2)} · ${formatTimestamp(en.pagamentoOnlinePagatoAt)}</span>` : ""}
              ${en.pagamentoOnlineStato === "PENDING" ? `<span class="chip-audit">In attesa di pagamento · CHF ${(en.pagamentoOnlineImporto || 0).toFixed(2)}</span>` : ""}
            </div>
          </div>
          <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;">
            <div class="entry-ore">${(en.ore || 0).toFixed(1)}h</div>
            ${pagamentoOnlineActionHtml(en)}
            ${puoEliminareVoceDiario(en, currentProfile) ? `<button type="button" class="btn btn-danger delete-entry-btn" style="width:auto;padding:6px 10px;font-size:0.65rem;" data-id="${en.id}">Elimina</button>` : ""}
          </div>
        </div>
        ${en.pagamentoOnlineStato === "PENDING" ? `<div class="qr-pagamento hidden" id="qr-pagamento-${en.id}" style="display:flex;justify-content:center;margin:-4px 0 10px;"></div>` : ""}
      </div>
    `;
  }).join("");

  totalEl.textContent = total.toFixed(1);

  wirePagamentoOnlineButtons(list);

  list.querySelectorAll(".delete-entry-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm("Eliminare questa voce? L'operazione non è reversibile.")) return;
      btn.disabled = true;
      try {
        await db.collection("diario").doc(btn.dataset.id).delete();
      } catch (err) {
        showError(document.getElementById("entry-form-error"), "Errore nell'eliminazione: " + err.message);
        btn.disabled = false;
      }
    });
  });
}

function listenToday() {
  if (todayEntriesUnsub) todayEntriesUnsub();

  todayEntriesUnsub = db.collection("diario")
    .where("userId", "==", viewingUserId)
    .where("data", "==", todayISO())
    .orderBy("createdAt", "desc")
    .onSnapshot(
      (snap) => {
        const entries = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderEntries(entries);
      },
      (err) => {
        console.error(err);
        document.getElementById("entries-list").innerHTML =
          `<div class="empty-state"><div class="display">Errore di lettura</div><p>${err.message}</p></div>`;
      }
    );
}

// ---------- Da approvare (permesso diario:approva) ----------

let ultimeVociDaApprovare = [];

function pad2(n) { return String(n).padStart(2, "0"); }
function toISODate(date) { return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`; }
function formatTimestamp(ts) {
  if (!ts || typeof ts.toDate !== "function") return "—";
  const d = ts.toDate();
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} alle ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function formatDataBreve(dataStr) {
  const [y, m, d] = dataStr.split("-");
  return `${d}.${m}.${y}`;
}
function currentMonthRange() {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return [toISODate(first), toISODate(last)];
}
function last7DaysRange() {
  const oggi = new Date();
  const settimanaFa = new Date();
  settimanaFa.setDate(oggi.getDate() - 6);
  return [toISODate(settimanaFa), toISODate(oggi)];
}

function renderVociDaApprovare(entries) {
  const list = document.getElementById("approvazione-list");
  const bulkBtn = document.getElementById("approva-tutte-btn");

  if (entries.length === 0) {
    list.innerHTML = `<div class="empty-state"><div class="display">Nessuna voce da approvare in questo periodo</div></div>`;
    bulkBtn.classList.add("hidden");
    return;
  }

  list.innerHTML = entries.map(en => {
    const metaParts = [formatDataBreve(en.data)];
    if (en.campoNumero) metaParts.push((en.campoDisciplina ? disciplinaLabel(en.campoDisciplina) + " " : "") + "Campo " + en.campoNumero);
    if (en.oraInizio || en.oraFine) metaParts.push(`${en.oraInizio || "—"}–${en.oraFine || "—"}`);
    if (nomiAllievi(en)) metaParts.push("Allievo: " + nomiAllievi(en));
    if (en.prenotataUltimoMinuto) metaParts.push("Ultimo minuto (+CHF 5)");
    if (en.note) metaParts.push(en.note);
    metaParts.push(...metaPrezzo(en));

    return `
      <div class="entry-card">
        <div class="entry-main">
          <span class="badge ${en.disciplina}">${disciplinaLabel(en.disciplina)}</span>
          <div class="entry-tipo">${escapeHtml(en.userNome || "—")} · ${escapeHtml(tipoAttivitaLabelFor(en))}</div>
          <div class="entry-meta">${escapeHtml(metaParts.join(" · "))}</div>
          <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;">
            <span class="chip-audit">Inserito da ${escapeHtml(en.userNome || "—")} · ${formatTimestamp(en.createdAt)}</span>
            ${en.modificatoDaNome ? `<span class="chip-audit">Modificato da ${escapeHtml(en.modificatoDaNome)} · ${formatTimestamp(en.modificatoAt)}</span>` : ""}
            ${en.pagamentoOnlineStato === "PAID" ? `<span class="chip-audit approvato">Pagato online CHF ${(en.pagamentoOnlineImporto || 0).toFixed(2)} · ${formatTimestamp(en.pagamentoOnlinePagatoAt)}</span>` : ""}
            ${en.pagamentoOnlineStato === "PENDING" ? `<span class="chip-audit">In attesa di pagamento · CHF ${(en.pagamentoOnlineImporto || 0).toFixed(2)}</span>` : ""}
          </div>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;">
          <div class="entry-ore">${(en.ore || 0).toFixed(1)}h</div>
          <button type="button" class="btn btn-ghost modifica-voce-btn" style="width:auto;padding:6px 10px;font-size:0.65rem;" data-id="${en.id}">Modifica</button>
          <button type="button" class="btn btn-primary approva-voce-btn" style="width:auto;padding:6px 10px;font-size:0.65rem;" data-id="${en.id}">Approva</button>
        </div>
      </div>
      <div class="modifica-container hidden" data-modifica-id="${en.id}" style="margin:-4px 0 14px;"></div>
    `;
  }).join("");

  bulkBtn.classList.remove("hidden");

  list.querySelectorAll(".approva-voce-btn").forEach(btn => {
    btn.addEventListener("click", () => approvaVoci([btn.dataset.id], btn));
  });
  list.querySelectorAll(".modifica-voce-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const en = ultimeVociDaApprovare.find(e => e.id === btn.dataset.id);
      if (en) toggleModificaVoce(en);
    });
  });
}

// ---------- Modifica di una voce da approvare (permesso diario:approva) ----------
//
// Riusa la stessa riga del form di inserimento (rowHtml/populateRowDependents/
// estraiEntryDaRiga già visti sopra) invece di un form dedicato — stessa
// validazione, un solo posto da tenere allineato se cambia qualcosa nei
// campi del diario. Non tocca userId/userNome/createdAt/approvato: la voce
// resta attribuita a chi l'ha inserita, si aggiunge solo il chip di chi
// l'ha corretta.
// onSalvato: cosa fare dopo un salvataggio riuscito. Dalla lista di
// approvazione si ridisegna la lista; dalla correzione via link non
// esiste nessuna lista, quindi il chiamante passa la propria.
function toggleModificaVoce(en, onSalvato) {
  const container = document.querySelector(`.modifica-container[data-modifica-id="${en.id}"]`);
  if (!container) return;

  if (!container.classList.contains("hidden")) {
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  rowCounter++;
  const rowId = rowCounter;
  container.innerHTML = rowHtml(rowId) + `
    <div class="error-msg modifica-error"></div>
    <button type="button" class="btn btn-primary salva-modifica-btn" style="width:auto;padding:8px 14px;font-size:0.76rem;margin-top:6px;">Salva modifica</button>
  `;
  container.classList.remove("hidden");

  const rowEl = container.querySelector(`[data-row-id="${rowId}"]`);
  // Nascosto (non rimosso dal DOM): updateRemoveButtons(), chiamata dal
  // form di creazione più sopra, interroga ".row-remove" su OGNI
  // ".entry-row" della pagina — rimuoverlo del tutto la farebbe fallire
  // se questa riga di modifica è aperta mentre si usa anche quel form.
  rowEl.querySelector(".row-remove").classList.add("hidden");

  populateSelect(rowEl.querySelector(".row-disciplina"), DISCIPLINE);
  rowEl.querySelector(".row-disciplina").value = en.disciplina;
  populateRowDependents(rowEl);
  precompilaRigaModifica(rowEl, en);

  rowEl.querySelector(".row-disciplina").addEventListener("change", () => {
    populateRowDependents(rowEl);
    syncAllievoField(rowEl);
    syncUltimoMinutoField(rowEl);
  });
  rowEl.querySelector(".row-tipoattivita").addEventListener("change", () => {
    syncAllievoField(rowEl);
    syncUltimoMinutoField(rowEl);
    syncOrarioAuto(rowEl);
    syncCampoField(rowEl);
  });
  rowEl.querySelector(".row-orainizio-auto").addEventListener("change", () => aggiornaOraFineAuto(rowEl));
  rowEl.querySelector(".row-add-allievo-btn").addEventListener("click", () => addAllievoItem(rowEl));

  rowEl.dataset.userId = en.userId;
  rowEl.dataset.data = en.data;
  if (en.prezzoCliente != null) {
    rowEl.querySelector(".row-prezzo").value = en.prezzoCliente.toFixed(2);
    if (en.prezzoCliente !== en.prezzoListino) rowEl.dataset.manuale = "1";
    rowEl.dataset.firma = JSON.stringify(vocePerPrezzo(rowEl));
  }
  wirePrezzo(rowEl);
  aggiornaPrezzoRiga(rowEl);

  container.querySelector(".salva-modifica-btn").addEventListener("click", (e) => onSalvaModificaVoce(en, rowEl, e.currentTarget, onSalvato));
}

// Precompila la riga con i valori esistenti della voce, DOPO che
// populateRowDependents ha già riempito i select in base alla disciplina.
function precompilaRigaModifica(rowEl, en) {
  rowEl.querySelector(".row-tipoattivita").value = en.tipoAttivitaId;
  syncCampoField(rowEl);
  syncOrarioAuto(rowEl);
  syncAllievoField(rowEl);
  syncUltimoMinutoField(rowEl);
  if (en.prenotataUltimoMinuto) rowEl.querySelector(".row-ultimominuto").checked = true;

  if (en.campoNumero) rowEl.querySelector(".row-campo").value = en.campoDisciplina ? en.campoDisciplina + "|" + en.campoNumero : en.campoNumero;
  if (en.tipoGruppoId) {
    const gruppoSel = rowEl.querySelector(".row-gruppo");
    if (gruppoSel) gruppoSel.value = en.tipoGruppoId;
  }
  rowEl.querySelector(".row-note").value = en.note || "";
  if (tipoAPezzo(rowEl)) rowEl.querySelector(".row-quantita").value = quantitaVoce(en) || 1;
  if (en.nrPersone && en.nrPersone !== (en.allievoIds || []).length) rowEl.querySelector(".row-nrpersone").value = en.nrPersone;

  // Orario: quale dei tre input mostrare dipende da disciplina/tipo
  // attività scelti sopra (slot tennis, auto con durata fissa, o libero) —
  // si valorizza solo quello effettivamente visibile per questa riga.
  const slotField = rowEl.querySelector(".row-slot-field");
  const inizioAuto = rowEl.querySelector(".row-orainizio-auto");
  if (en.oraInizio && en.oraFine && !slotField.classList.contains("hidden")) {
    const slotSelect = rowEl.querySelector(".row-slot");
    const valore = `${en.oraInizio}|${en.oraFine}`;
    if ([...slotSelect.options].some(o => o.value === valore)) slotSelect.value = valore;
  } else if (en.oraInizio && !inizioAuto.classList.contains("hidden")) {
    inizioAuto.value = en.oraInizio;
    aggiornaOraFineAuto(rowEl);
  } else {
    if (en.oraInizio) rowEl.querySelector(".row-orainizio-libera").value = en.oraInizio;
    if (en.oraFine) rowEl.querySelector(".row-orafine-libera").value = en.oraFine;
  }
  if ((!en.oraInizio || tipoAPezzo(rowEl)) && en.ore) rowEl.querySelector(".row-nrore").value = en.ore;

  // Allievi: un elemento per ciascuno già associato alla voce, al posto
  // di quello vuoto creato di default da syncAllievoField.
  if (en.allievoIds && en.allievoIds.length > 0) {
    const list = rowEl.querySelector(".row-allievo-list");
    list.innerHTML = "";
    en.allievoIds.forEach((id, i) => {
      addAllievoItem(rowEl);
      const item = list.lastElementChild;
      const sel = item.querySelector(".row-allievo-select");
      if ([...sel.options].some(o => o.value === id)) sel.value = id;
    });
  }
}

async function onSalvaModificaVoce(en, rowEl, btn, onSalvato) {
  const errorEl = rowEl.closest(".modifica-container").querySelector(".modifica-error");
  errorEl.textContent = "";
  btn.disabled = true;
  btn.textContent = "Salvataggio…";
  try {
    const aggiornata = await estraiEntryDaRiga(rowEl, en.data);
    // userId/userNome/createdAt/approvato restano quelli originali: la
    // voce resta attribuita a chi l'ha inserita, qui si aggiornano solo i
    // contenuti + il chip di chi l'ha corretta.
    const { userId, userNome, createdAt, approvato, ...contenuto } = aggiornata;

    // Sovrapposizioni con le altre voci dello stesso utente/giorno (esclusa questa).
    const esistentiSnap = await db.collection("diario")
      .where("userId", "==", en.userId)
      .where("data", "==", en.data)
      .get();
    const conflitto = esistentiSnap.docs
      .filter(d => d.id !== en.id)
      .map(d => d.data())
      .find(altra => vociSiSovrappongono(contenuto, altra));
    if (conflitto) {
      throw new Error(`Questa modifica si sovrappone a un'altra voce su Campo ${conflitto.campoNumero} (${conflitto.oraInizio}–${conflitto.oraFine}).`);
    }

    // Un campo tolto o cambiato va cancellato davvero: l'update() omette i
    // campi assenti da "contenuto", quindi il vecchio valore resterebbe.
    const eliminaSeAssente = {};
    ["campoNumero", "campoDisciplina", "quantita", "nrPersone", "prezzoCliente", "prezzoListino"].forEach(k => {
      if (contenuto[k] == null) eliminaSeAssente[k] = firebase.firestore.FieldValue.delete();
    });

    await db.collection("diario").doc(en.id).update({
      ...eliminaSeAssente,
      ...contenuto,
      modificatoDaUid: currentProfile.uid,
      modificatoDaNome: currentProfile.nome,
      modificatoAt: firebase.firestore.FieldValue.serverTimestamp()
    });

    Object.keys(eliminaSeAssente).forEach(k => { delete en[k]; });
    Object.assign(en, contenuto, { modificatoDaNome: currentProfile.nome });
    if (onSalvato) onSalvato(en);
    else renderVociDaApprovare(ultimeVociDaApprovare);
  } catch (err) {
    showError(errorEl, "Errore nel salvataggio: " + err.message);
    btn.disabled = false;
    btn.textContent = "Salva modifica";
  }
}

// ---------- Correzione di una voce aperta dal Resoconto ----------
//
// Il Resoconto elenca le voci ma non sa modificarle: manda qui con
// ?voce=<id> (più il periodo, per il link di ritorno). Riusa lo stesso
// form di modifica della lista di approvazione, quindi le regole di
// validazione restano scritte in un posto solo.
async function apriCorrezioneDaLink() {
  const params = new URLSearchParams(location.search);
  const voceId = params.get("voce");
  if (!voceId) return;

  const section = document.getElementById("correzione-section");
  const errorEl = document.getElementById("correzione-error");
  section.classList.remove("hidden");

  const dal = params.get("dal");
  const al = params.get("al");
  if (dal && al) {
    document.getElementById("correzione-torna-link").href =
      `resoconto.html?dal=${encodeURIComponent(dal)}&al=${encodeURIComponent(al)}`;
  }

  try {
    const doc = await db.collection("diario").doc(voceId).get();
    if (!doc.exists) {
      showError(errorEl, "Voce non trovata: potrebbe essere stata eliminata nel frattempo.");
      return;
    }
    const en = { id: doc.id, ...doc.data() };
    if (!puoModificareVoceDiario(en, currentProfile)) {
      showError(errorEl, en.approvato === true
        ? "Questa voce è già approvata: solo un amministratore può correggerla."
        : "Non hai i permessi per correggere questa voce.");
      return;
    }
    renderCorrezioneVoce(en);
    section.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    showError(errorEl, "Errore nel caricamento della voce: " + err.message);
  }
}

function renderCorrezioneVoce(en, opts = {}) {
  const metaParts = [formatDataBreve(en.data)];
  if (en.userNome) metaParts.push(en.userNome);
  if (en.campoNumero) metaParts.push((en.campoDisciplina ? disciplinaLabel(en.campoDisciplina) + " " : "") + "Campo " + en.campoNumero);
  if (en.oraInizio || en.oraFine) metaParts.push(`${en.oraInizio || "—"}–${en.oraFine || "—"}`);
  if (nomiAllievi(en)) metaParts.push("Allievo: " + nomiAllievi(en));
  if (en.prenotataUltimoMinuto) metaParts.push("Ultimo minuto (+CHF 5)");

  document.getElementById("correzione-container").innerHTML = `
    <div class="entry-card">
      <div class="entry-main">
        <span class="badge ${en.disciplina}">${disciplinaLabel(en.disciplina)}</span>
        <div class="entry-tipo">${escapeHtml(tipoAttivitaLabelFor(en))}</div>
        <div class="entry-meta">${escapeHtml(metaParts.join(" · "))}</div>
        ${opts.salvata ? `<div style="margin-top:6px;"><span class="chip-audit approvato">Voce corretta · ricalcola il periodo nel Resoconto</span></div>` : ""}
      </div>
      <div class="entry-ore">${(en.ore || 0).toFixed(1)}h</div>
    </div>
    <div class="modifica-container hidden" data-modifica-id="${en.id}" style="margin:-4px 0 14px;"></div>
  `;

  // Aperta subito: si arriva qui apposta per correggere, un ulteriore
  // click su "Modifica" sarebbe solo un passaggio in più.
  if (!opts.salvata) toggleModificaVoce(en, corretta => renderCorrezioneVoce(corretta, { salvata: true }));
}

async function approvaVoci(ids, btn) {
  if (btn) btn.disabled = true;
  const errorEl = document.getElementById("approvazione-error");
  errorEl.textContent = "";
  try {
    const batch = db.batch();
    ids.forEach(id => {
      batch.update(db.collection("diario").doc(id), {
        approvato: true,
        approvatoDaUid: currentProfile.uid,
        approvatoDaNome: currentProfile.nome,
        approvatoAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    });
    await batch.commit();
    ultimeVociDaApprovare = ultimeVociDaApprovare.filter(en => !ids.includes(en.id));
    renderVociDaApprovare(ultimeVociDaApprovare);
  } catch (err) {
    showError(errorEl, "Errore nell'approvazione: " + err.message);
    if (btn) btn.disabled = false;
  }
}

async function caricaVociDaApprovare(e) {
  e.preventDefault();
  const dal = document.getElementById("approvazione-dal").value;
  const al = document.getElementById("approvazione-al").value;
  const btn = document.getElementById("carica-approvazione-btn");
  const errorEl = document.getElementById("approvazione-error");
  errorEl.textContent = "";
  btn.disabled = true;
  btn.textContent = "Caricamento…";

  try {
    const snap = await db.collection("diario")
      .where("data", ">=", dal)
      .where("data", "<=", al)
      .get();

    ultimeVociDaApprovare = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(en => !en.approvato)
      .sort((a, b) => a.data.localeCompare(b.data) || (a.userNome || "").localeCompare(b.userNome || ""));

    renderVociDaApprovare(ultimeVociDaApprovare);
  } catch (err) {
    showError(errorEl, "Errore nel caricamento: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Carica";
  }
}

requireAuth(async (profile) => {
  currentProfile = profile;
  viewingUserId = profile.uid;

  document.getElementById("user-chip").textContent = profile.nome + (profile.ruoloNome ? " · " + profile.ruoloNome : "");

  // Chi ha il permesso di leggere tutti i diari vede un selettore extra (da popolare in futuro)
  if (hasPermission(profile, "diario:leggi_tutti")) {
    document.getElementById("admin-hint").classList.remove("hidden");
  }

  if (hasPermission(profile, "diario:approva")) {
    document.getElementById("approvazione-section").classList.remove("hidden");

    const [meseDal, meseAl] = currentMonthRange();
    document.getElementById("approvazione-dal").value = meseDal;
    document.getElementById("approvazione-al").value = meseAl;
    document.getElementById("approvazione-form").addEventListener("submit", caricaVociDaApprovare);
    document.getElementById("preset-7giorni-approvazione").addEventListener("click", () => {
      const [d, a] = last7DaysRange();
      document.getElementById("approvazione-dal").value = d;
      document.getElementById("approvazione-al").value = a;
      caricaVociDaApprovare(new Event("submit"));
    });
    document.getElementById("preset-mese-approvazione").addEventListener("click", () => {
      const [d, a] = currentMonthRange();
      document.getElementById("approvazione-dal").value = d;
      document.getElementById("approvazione-al").value = a;
      caricaVociDaApprovare(new Event("submit"));
    });
    document.getElementById("approva-tutte-btn").addEventListener("click", (e) => {
      approvaVoci(ultimeVociDaApprovare.map(en => en.id), e.currentTarget);
    });
  }

  await loadDiscipline();
  await loadImpostazioni();
  await loadCatalogs();
  initForm();
  listenToday();

  // Dopo initForm: il form di modifica riusa rowHtml/populateRowDependents,
  // che hanno bisogno dei cataloghi già caricati.
  await apriCorrezioneDaLink();
});

document.getElementById("logout-link").addEventListener("click", (e) => {
  e.preventDefault();
  logout();
});
