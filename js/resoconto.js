// ============================================================
// resoconto.js — totale ore per periodo (dal/al), con breakdown
// per disciplina (vista personale) e, per chi ha il permesso
// diario:leggi_tutti, per dipendente e per tipo di attività con
// cumulo dei costi (in base alle tariffe configurate), quota campo
// dovuta al circolo dai collaboratori/tipi attività marcati come
// soggetti, compenso dovuto ai collaboratori (tariffa oraria per
// utente sui tipi attività marcati come retribuibili), e totale
// complessivo. Ogni dipendente è spaccato per disciplina (ore, compenso
// dal club, quota campo al club): le tariffe orarie sono per disciplina,
// quindi è lì che i conti si possono verificare. La vista personale
// mostra le stesse tre colonne per le proprie voci, calcolate dalla
// stessa funzione (importiPerEntry), così il maestro e la segretaria
// non possono leggere numeri diversi.
// Richiede firebase-config.js, utils.js e auth.js già caricati.
// ============================================================

let currentProfile = null;
let ultimoTutti = null; // risultato dell'ultimo calcolo admin, per dettaglio/stampa
let ultimoPersonal = null; // { entries } dell'ultimo calcolo personale, per dettaglio/stampa
let ultimoPeriodo = null; // { dal, al } dell'ultimo calcolo

// Sovrapprezzo fisso per le voci diario con prenotataUltimoMinuto (vedi
// diario.js/configurazione.js), a prescindere dalla durata della lezione.
const SOVRAPPREZZO_ULTIMO_MINUTO = 5;

function pad2(n) {
  return String(n).padStart(2, "0");
}

function toISO(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatDataBreve(dataStr) {
  const [y, m, d] = dataStr.split("-");
  return `${d}.${m}.${y}`;
}

function currentMonthRange() {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return [toISO(first), toISO(last)];
}

function last7DaysRange() {
  const oggi = new Date();
  const settimanaFa = new Date();
  settimanaFa.setDate(oggi.getDate() - 6);
  return [toISO(settimanaFa), toISO(oggi)];
}

// Configurazione che serve sia al calcolo personale sia a quello admin:
// tipi attività, campi e quote campo. Caricata una volta sola da
// calcola() e passata a entrambi — sono le stesse tre collection, e chi
// ha diario:leggi_tutti esegue i due calcoli uno dopo l'altro.
// Tutte e tre sono leggibili da qualsiasi utente loggato (firestore.rules),
// quindi anche un collaboratore senza permessi speciali può calcolarsi
// la propria quota campo e il proprio compenso.
async function loadConfigCalcoli() {
  const [tipiSnap, campiSnap, quoteCampoSnap, tariffeCampiSnap] = await Promise.all([
    db.collection("tipiAttivita").get(),
    db.collection("campi").get(),
    db.collection("quoteCampo").get(),
    db.collection("tariffeCampi").get()
  ]);

  const tipiById = {};
  tipiSnap.docs.forEach(d => { tipiById[d.id] = { id: d.id, ...d.data() }; });

  const campiById = {};
  campiSnap.docs.forEach(d => {
    const c = d.data();
    campiById[c.disciplina + "|" + c.numero] = c;
  });

  // Le quote disattivate dalla lista in Configurazione sono escluse dal
  // calcolo: finché non lo erano, il pulsante Attivo/Disattivato non
  // aveva alcun effetto e una quota "spenta" continuava ad applicarsi.
  const quoteCampoList = quoteCampoSnap.docs
    .map(d => d.data())
    .filter(q => q.attivo !== false);

  // Serve solo per il padel di domenica/festivo, dove la quota campo è la
  // tariffa "esterno" (vedi trovaQuotaCampoMatch). Leggibile da chiunque.
  const tariffeCampiList = tariffeCampiSnap.docs.map(d => d.data());

  return { tipiById, campiById, quoteCampoList, tariffeCampiList };
}

// Quota campo e compenso di una singola voce di diario. È l'unico punto
// in cui queste due regole sono scritte: la vista personale e quella
// admin lo chiamano entrambe, così i numeri che il maestro vede sul
// proprio telefono e quelli che la segretaria stampa non possono
// divergere.
// L'importo torna null quando la voce *è* soggetta ma la tariffa o la
// quota corrispondente non è configurata: è un errore da segnalare,
// diverso da "non dovuto" (soggettaQuota/retribuita a false).
// Tariffa oraria del collaboratore per una disciplina a una certa data.
// Due formati convivono, senza migrazione dei dati:
// - tariffe: [{disciplina, importo, periodoInizio, periodoFine}] — con
//   validità nel tempo, così ricalcolare un periodo già chiuso non lo
//   rivaluta alla tariffa di oggi;
// - tariffeOrarie: {disciplina: importo} — formato storico senza periodo,
//   vale "da sempre", per gli utenti mai ripassati dalla scheda in Team.
// Se l'array c'è comanda da solo: una disciplina che non vi compare non
// ha tariffa (e la voce viene segnalata), invece di ricadere su un
// vecchio valore che l'amministratore aveva appena tolto.
function tariffaOrariaPerData(utente, disciplina, dataStr) {
  if (!utente) return null;

  if (Array.isArray(utente.tariffe)) {
    const candidate = utente.tariffe
      .filter(t => t.disciplina === disciplina)
      .filter(t => !t.periodoInizio || dataStr >= t.periodoInizio)
      .filter(t => !t.periodoFine || dataStr <= t.periodoFine)
      .sort((a, b) => (b.periodoInizio || "").localeCompare(a.periodoInizio || ""))[0];
    return candidate ? candidate.importo : null;
  }

  return utente.tariffeOrarie ? utente.tariffeOrarie[disciplina] : null;
}

function importiPerEntry(e, utente, config) {
  const tipo = e.tipoAttivitaId ? config.tipiById[e.tipoAttivitaId] : null;

  const soggettaQuota = !!(utente && utente.soggettoQuotaCampo && tipo && tipo.soggettoQuotaCampo);
  // Stipendio fisso (es. Manuel Mazzella): le ore restano nel conteggio
  // (accumulaDisciplina le somma comunque), ma non generano compenso né
  // finiscono tra le "voci senza tariffa" — non è un errore di
  // configurazione, è una scelta voluta.
  const retribuita = !!(tipo && tipo.retribuitoCollaboratore) && !(utente && utente.stipendioFisso);
  const tariffaDisciplina = tariffaOrariaPerData(utente, e.disciplina, e.data);

  return {
    tipo,
    soggettaQuota,
    quotaCampo: soggettaQuota ? quotaCampoPerEntry(e, config.campiById, config.quoteCampoList, config.tariffeCampiList) : null,
    retribuita,
    compenso: retribuita && tariffaDisciplina ? (e.ore || 0) * tariffaDisciplina : null
  };
}

// Somma una voce nella riga della sua disciplina. Conta a parte le voci
// rimaste senza importo: sono quelle da correggere in configurazione, e
// senza questo contatore una disciplina con la tariffa mancante
// mostrerebbe uno zero indistinguibile da un "non dovuto".
function accumulaDisciplina(mappa, e, importi) {
  const id = e.disciplina || "";
  if (!mappa[id]) {
    mappa[id] = { disciplina: id, ore: 0, quotaCampo: 0, compenso: 0, pagatoOnline: 0, vociSenzaQuotaCampo: 0, vociSenzaCompenso: 0 };
  }
  const riga = mappa[id];

  riga.ore += (e.ore || 0);
  if (e.pagamentoOnlineStato === "PAID") riga.pagatoOnline += (e.pagamentoOnlineImporto || 0);

  if (importi.soggettaQuota) {
    if (importi.quotaCampo != null) riga.quotaCampo += importi.quotaCampo;
    else riga.vociSenzaQuotaCampo++;
  }
  if (importi.retribuita) {
    if (importi.compenso != null) riga.compenso += importi.compenso;
    else riga.vociSenzaCompenso++;
  }
  return riga;
}

function sommaRighe(righe, campo) {
  return righe.reduce((s, r) => s + (r[campo] || 0), 0);
}

// Quanto paga il cliente per una voce. In ordine: l'incasso online (soldi
// veri), il prezzo scritto nel diario, il listino del maestro (stima, per
// le voci precedenti al campo). null = non si sa.
function incassoPerEntry(e, utente) {
  if (e.pagamentoOnlineStato === "PAID") return { importo: e.pagamentoOnlineImporto || 0, stimato: false };
  if (e.prezzoCliente != null) return { importo: e.prezzoCliente, stimato: false };
  const stima = prezzoDaListino(utente && utente.prezziCliente, e);
  return stima == null ? null : { importo: stima, stimato: true };
}

// Incasso dai clienti per maestro e prestazione, diviso per stagione. Una
// voce senza prezzo è segnalata solo se la sua attività è in vendita
// (compare in almeno un listino): "Amministrazione" non è un errore.
function incassiPerMaestro(entries, usersById) {
  const inVendita = new Set(Object.values(usersById).flatMap(u => (u.prezziCliente || []).map(r => r.tipoAttivitaId)));
  const aPezzo = new Set(Object.values(usersById).flatMap(u => (u.prezziCliente || []).filter(r => r.unita === "pezzo").map(r => r.tipoAttivitaId)));
  const maestri = {};
  entries.forEach(e => {
    const utente = usersById[e.userId];
    const incasso = incassoPerEntry(e, utente);
    if (!incasso && !inVendita.has(e.tipoAttivitaId)) return;

    if (!maestri[e.userId]) maestri[e.userId] = { uid: e.userId, nome: e.userNome || (utente && utente.nome) || e.userId, perIlClub: !!(utente && utente.stipendioFisso), righe: {}, voci: [], online: 0, stimato: 0, senzaPrezzo: 0 };
    const m = maestri[e.userId];
    const chiave = (e.tipoAttivitaId || "") + "|" + (e.disciplina || "");
    if (!m.righe[chiave]) m.righe[chiave] = { nome: tipoAttivitaLabelFor(e), disciplina: e.disciplina, estate: { ore: 0, pezzi: 0, chf: 0 }, inverno: { ore: 0, pezzi: 0, chf: 0 }, totale: { ore: 0, pezzi: 0, chf: 0 } };
    const riga = m.righe[chiave];
    const stagione = stagioneDi(e.data);
    const pezzi = aPezzo.has(e.tipoAttivitaId) ? quantitaVoce(e) : (e.quantita || 0);
    m.voci.push({
      id: e.id, data: e.data, oraInizio: e.oraInizio, oraFine: e.oraFine, disciplina: e.disciplina,
      nome: riga.nome, allievi: nomiAllievi(e) || "", ore: e.ore || 0, pezzi,
      importo: incasso ? incasso.importo : null,
      origine: !incasso ? "senza prezzo" : e.pagamentoOnlineStato === "PAID" ? "pagato online" : incasso.stimato ? "stimato dal listino" : "dal diario"
    });
    [riga.totale, stagione ? riga[stagione] : null].filter(Boolean).forEach(c => {
      c.ore += e.ore || 0;
      c.pezzi += pezzi;
      c.chf += incasso ? incasso.importo : 0;
    });
    if (!incasso) m.senzaPrezzo++;
    else if (incasso.stimato) m.stimato += incasso.importo;
    if (e.pagamentoOnlineStato === "PAID") m.online += incasso.importo;
  });

  return Object.values(maestri)
    .map(m => ({ ...m, righe: Object.values(m.righe).sort((a, b) => b.totale.chf - a.totale.chf) }))
    .sort((a, b) => Number(b.perIlClub) - Number(a.perIlClub) || a.nome.localeCompare(b.nome));
}

// ---------- Incassato per il club (solo stipendio fisso) ----------
//
// Stessi importi di "Incasso dai clienti", raggruppati per disciplina:
// chi ha lo stipendio fisso incassa per il club, gli altri per sé.
function totaleIncasso(m, colonna = "totale") {
  return m ? m.righe.reduce((s, r) => s + r[colonna].chf, 0) : 0;
}

// Cosa rende incompleto o presunto il totale: va sempre letto accanto
// all'importo.
function noteIncasso(m) {
  if (!m) return "";
  return [
    m.stimato ? `di cui stimato dal listino CHF ${m.stimato.toFixed(2)}` : "",
    m.senzaPrezzo ? `${m.senzaPrezzo} voci senza prezzo, non contate` : ""
  ].filter(Boolean).join(" · ");
}

// Le voci che compongono il totale, comprese quelle senza prezzo (da
// sistemare). Il link per correggere c'è solo a schermo.
function vociIncassoHtml(m, stampa) {
  const voci = m.voci.slice().sort((a, b) => a.data.localeCompare(b.data) || (a.oraInizio || "").localeCompare(b.oraInizio || ""));
  const righe = voci.map(v => `
    <tr>
      <td>${formatDataBreve(v.data)}${v.oraInizio ? `<br><small>${v.oraInizio}–${v.oraFine || "—"}</small>` : ""}</td>
      <td>${escapeHtml(disciplinaLabel(v.disciplina) || "—")} · ${escapeHtml(v.nome)}</td>
      <td>${escapeHtml(v.allievi || "—")}</td>
      <td>${[v.ore ? v.ore.toFixed(2) + "h" : "", v.pezzi ? v.pezzi + " pz" : ""].filter(Boolean).join(" · ") || "—"}</td>
      <td>${v.importo == null ? "—" : "CHF " + v.importo.toFixed(2)}</td>
      <td>${v.origine}${!stampa && v.importo == null && v.id ? ` · <a href="${linkCorrezioneVoce(v)}">correggi</a>` : ""}</td>
    </tr>`).join("");

  return `
    <table class="app-table">
      <thead><tr><th>Data</th><th>Prestazione</th><th>Allievi</th><th>Ore / pezzi</th><th>Incasso</th><th>Prezzo</th></tr></thead>
      <tbody>${righe}</tbody>
      <tfoot><tr><td colspan="4"><strong>Totale</strong></td><td><strong>CHF ${totaleIncasso(m).toFixed(2)}</strong></td><td></td></tr></tfoot>
    </table>
  `;
}

function incassoClubHtml(d, stampa = false) {
  if (!d.stipendioFisso) return "";
  const m = d.incasso;
  if (!m) return "<p><strong>Incassato per il club:</strong> nessun importo (controlla i prezzi al cliente in Team).</p>";

  const colonne = IMPOSTAZIONI.inizioEstate && IMPOSTAZIONI.inizioInverno ? ["estate", "inverno", "totale"] : ["totale"];
  const titoli = { estate: "Estate", inverno: "Inverno", totale: "Totale" };
  const discipline = [...new Set(m.righe.map(r => r.disciplina))];
  const chf = v => v > 0 ? "CHF " + v.toFixed(2) : "—";
  const perDisciplina = (disc, col) => totaleIncasso({ righe: m.righe.filter(r => r.disciplina === disc) }, col);
  const note = noteIncasso(m);

  return `
    <table class="app-table">
      <thead><tr><th>Incassato per il club</th>${colonne.map(c => `<th>${titoli[c]}</th>`).join("")}</tr></thead>
      <tbody>${discipline.map(disc => `
        <tr><td>${escapeHtml(disciplinaLabel(disc) || "—")}</td>${colonne.map(c => `<td>${chf(perDisciplina(disc, c))}</td>`).join("")}</tr>`).join("")}
      </tbody>
      <tfoot><tr><td><strong>Totale</strong></td>${colonne.map(c => `<td><strong>CHF ${totaleIncasso(m, c).toFixed(2)}</strong></td>`).join("")}</tr></tfoot>
    </table>
    ${note ? `<p style="font-size:0.82rem;">Incasso: ${note}.</p>` : ""}
    ${stampa
      ? `<h2>Voci incassate per il club</h2>${vociIncassoHtml(m, true)}`
      : `<details style="margin:6px 0 12px;"><summary>Dettaglio voci incassate (${m.voci.length})</summary>${vociIncassoHtml(m, false)}</details>`}
  `;
}

// Stesso HTML a schermo e in stampa.
function incassiHtml(maestri) {
  if (maestri.length === 0) return "<p>Nessun incasso nel periodo. I prezzi si impostano in Team, sulla scheda di ogni maestro.</p>";
  const stagioni = !!(IMPOSTAZIONI.inizioEstate && IMPOSTAZIONI.inizioInverno);
  const colonne = stagioni ? ["estate", "inverno", "totale"] : ["totale"];
  const titoli = { estate: "Estate", inverno: "Inverno", totale: "Totale" };
  const cella = c => {
    if (!c.ore && !c.pezzi && !c.chf) return "—";
    const quanto = [c.ore ? c.ore.toFixed(1) + "h" : "", c.pezzi ? c.pezzi + " pz" : ""].filter(Boolean).join(" · ");
    return `${quanto} · CHF ${c.chf.toFixed(2)}`;
  };
  const totaleDi = (m, col) => m.righe.reduce((s, r) => s + r[col].chf, 0);

  const blocchi = maestri.map(m => `
    <h3 style="margin:16px 0 4px;">${escapeHtml(m.nome)} — incassato ${m.perIlClub ? "per il club" : "per sé"}</h3>
    <table class="app-table">
      <thead><tr><th>Prestazione</th>${colonne.map(c => `<th>${titoli[c]}</th>`).join("")}</tr></thead>
      <tbody>${m.righe.map(r => `
        <tr><td>${escapeHtml(disciplinaLabel(r.disciplina) || "—")} · ${escapeHtml(r.nome)}</td>${colonne.map(c => `<td>${cella(r[c])}</td>`).join("")}</tr>`).join("")}
      </tbody>
      <tfoot><tr><td><strong>Totale</strong></td>${colonne.map(c => `<td><strong>CHF ${totaleDi(m, c).toFixed(2)}</strong></td>`).join("")}</tr></tfoot>
    </table>
    <p style="font-size:0.82rem;">${[
      m.stimato ? `Di cui stimato dal listino: CHF ${m.stimato.toFixed(2)}.` : "",
      m.online ? `Di cui pagato online, sul conto del club${m.perIlClub ? "" : " (da riversare al maestro)"}: CHF ${m.online.toFixed(2)}.` : "",
      m.senzaPrezzo ? `${m.senzaPrezzo} voci senza prezzo, non contate.` : ""
    ].filter(Boolean).join(" ")}</p>
  `).join("");

  const somma = club => maestri.filter(m => m.perIlClub === club).reduce((s, m) => s + totaleDi(m, "totale"), 0);
  return blocchi + `
    <p><strong>Incassato per il club: CHF ${somma(true).toFixed(2)} · Incassato dai collaboratori per sé: CHF ${somma(false).toFixed(2)}</strong></p>
    ${stagioni ? "" : "<p>Per dividere tra estate e inverno imposta le stagioni in Configurazione → Impostazioni generali.</p>"}`;
}

function stampaIncassi() {
  if (!ultimoTutti) return;
  document.getElementById("print-area").innerHTML = `
    <h1>Incasso dai clienti</h1>
    <p>Periodo: ${formatDataBreve(ultimoPeriodo.dal)} – ${formatDataBreve(ultimoPeriodo.al)}</p>
    ${incassiHtml(ultimoTutti.incassi)}
  `;
  window.print();
}

// Vista personale: le stesse ore di prima, ma ora anche quota campo e
// compenso per disciplina, calcolati con la stessa funzione della vista
// admin. Serve il proprio doc users (tariffe orarie e flag quota campo),
// leggibile dal proprietario.
async function loadPersonal(uid, dal, al, config) {
  const [diarioSnap, userDoc] = await Promise.all([
    db.collection("diario")
      .where("userId", "==", uid)
      .where("data", ">=", dal)
      .where("data", "<=", al)
      .get(),
    db.collection("users").doc(uid).get()
  ]);

  const entries = diarioSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  const utente = userDoc.exists ? userDoc.data() : null;

  const mappa = {};
  entries.forEach(e => accumulaDisciplina(mappa, e, importiPerEntry(e, utente, config)));
  const perDisciplina = ordinaPerDisciplina(mappa);

  return {
    totale: entries.reduce((s, e) => s + (e.ore || 0), 0),
    perDisciplina,
    quotaCampo: sommaRighe(perDisciplina, "quotaCampo"),
    compenso: sommaRighe(perDisciplina, "compenso"),
    dettaglioCosti: dettaglioCostiPerTipoAttivita(entries, utente, config),
    entries
  };
}

function fasciaOrariaFor(oraInizio) {
  if (!oraInizio) return null;
  return oraInizio < "17:00" ? "prima_17" : "dopo_17";
}

// Trova la quota campo dovuta per una voce diario, incrociando
// disciplina, tipo attività, posizione del campo usato, data (periodo) e
// — solo per il padel — durata effettiva della lezione e fascia oraria.
// IMPOSTAZIONI.festivi (js/utils.js) distingue solo la domenica dai
// festivi infrasettimanali, come richiesto — il sabato resta feriale.
function domenicaOFestivo(dataIso) {
  const giorno = new Date(dataIso + "T00:00:00").getDay();
  return giorno === 0 || (IMPOSTAZIONI.festivi || []).includes(dataIso);
}

// Le righe create col vecchio form (selezione singola) hanno tipoAttivitaId
// invece di tipoAttivitaIds: normalizzato qui così il resto della funzione
// ragiona sempre su un array, senza bisogno di migrare i dati esistenti.
function quotaCampoTipoAttivitaIds(q) {
  if (Array.isArray(q.tipoAttivitaIds) && q.tipoAttivitaIds.length) return q.tipoAttivitaIds;
  if (q.tipoAttivitaId) return [q.tipoAttivitaId];
  return [];
}

// Isolata da quotaCampoPerEntry perché il dettaglio costi per tipo
// attività deve mostrare la tariffa unitaria (CHF/ora o CHF/lezione), non
// solo il totale già moltiplicato per ore/lezione.
//
// Eccezione padel: di domenica/festivo il maestro paga il campo come un
// utente esterno, quindi l'importo è la tariffa "esterno" di Tariffe
// campi per quello slot (fascia e durata dalla voce), non una riga di
// Quote campo. Se quella tariffa non è configurata si ripiega sulla
// quota campo normale (che può avere già una riga domenica/festivo).
function trovaQuotaCampoMatch(entry, campiById, quoteCampoList, tariffeCampiList) {
  if (!entry.campoNumero) return null;

  if (entry.disciplina === "padel") {
    const tariffaEsterno = tariffaEsternoPadelDomenicale(tariffeCampiList, entry.data, entry.oraInizio, entry.oraFine);
    if (tariffaEsterno != null) return { importo: tariffaEsterno, tariffaEsterno: true };
  }

  const campo = campiById[(entry.campoDisciplina || entry.disciplina) + "|" + entry.campoNumero];
  // I campi squash non hanno una posizione impostata, ma sono interni:
  // senza questo una quota "Interno" non li troverebbe mai.
  const discCampo = entry.campoDisciplina || entry.disciplina;
  const posizione = campo ? (campo.posizione || (discCampo === "squash" ? "interno" : null)) : null;
  const tipoGiorno = domenicaOFestivo(entry.data) ? "domenica_festivo" : "feriale";

  let candidates = quoteCampoList
    .filter(q => q.disciplina === entry.disciplina)
    .filter(q => {
      const ids = quotaCampoTipoAttivitaIds(q);
      return ids.length === 0 || ids.includes(entry.tipoAttivitaId);
    })
    .filter(q => !q.posizione || q.posizione === posizione)
    .filter(q => !q.tipoGiorno || q.tipoGiorno === tipoGiorno)
    .filter(q => !q.periodoInizio || entry.data >= q.periodoInizio)
    .filter(q => !q.periodoFine || entry.data <= q.periodoFine);

  if (entry.disciplina === "padel") {
    const durataEffettiva = entry.oraInizio && entry.oraFine
      ? Math.round(calcOre(entry.oraInizio, entry.oraFine) * 60)
      : null;
    const fascia = fasciaOrariaFor(entry.oraInizio);
    candidates = candidates
      .filter(q => q.fasciaOraria === fascia)
      .filter(q => durataEffettiva != null && q.durataMinuti === durataEffettiva);
  }

  if (candidates.length === 0) return null;

  // preferisci la quota più specifica: tipo attività indicato invece di
  // "tutti", poi giorno indicato invece di "tutti", poi posizione indicata
  // invece di "tutti", poi il periodo con inizio più recente
  candidates.sort((a, b) => {
    const aTipo = quotaCampoTipoAttivitaIds(a).length ? 1 : 0;
    const bTipo = quotaCampoTipoAttivitaIds(b).length ? 1 : 0;
    if (aTipo !== bTipo) return bTipo - aTipo;
    const aGiorno = a.tipoGiorno ? 1 : 0;
    const bGiorno = b.tipoGiorno ? 1 : 0;
    if (aGiorno !== bGiorno) return bGiorno - aGiorno;
    const aSpecific = a.posizione ? 1 : 0;
    const bSpecific = b.posizione ? 1 : 0;
    if (aSpecific !== bSpecific) return bSpecific - aSpecific;
    return (b.periodoInizio || "").localeCompare(a.periodoInizio || "");
  });

  return candidates[0];
}

function quotaCampoPerEntry(entry, campiById, quoteCampoList, tariffeCampiList) {
  const match = trovaQuotaCampoMatch(entry, campiById, quoteCampoList, tariffeCampiList);
  if (!match) return null;
  const base = entry.disciplina === "padel" ? match.importo : (entry.ore || 0) * match.importo;
  return entry.prenotataUltimoMinuto ? base + SOVRAPPREZZO_ULTIMO_MINUTO : base;
}

// Dettaglio dei costi di un dipendente spaccato per tipo attività: a
// differenza del riepilogo per disciplina (che somma tutto insieme), qui
// ogni riga è tenuta separata anche per la tariffa effettivamente
// applicata — una stessa "Lezione privata" può aver pagato CHF 20/ora
// fino a metà periodo e CHF 22/ora dopo un aumento, o una quota campo
// diversa feriale/festivo: sommarle in un'unica riga darebbe un
// "ore totali × tariffa" che non torna con la somma reale delle voci.
function dettaglioCostiPerTipoAttivita(entries, utente, config) {
  const compensoMap = {};
  const quotaMap = {};

  entries.forEach(e => {
    const tipo = e.tipoAttivitaId ? config.tipiById[e.tipoAttivitaId] : null;
    const nomeTipo = tipoAttivitaLabelFor(e);
    const chiaveTipo = e.tipoAttivitaId || ("legacy:" + (e.tipoAttivita || "altro"));
    const ore = e.ore || 0;

    // Stipendio fisso: stesse ore mostrate nel dettaglio, ma nessuna riga
    // di compenso — vedi la stessa condizione in importiPerEntry.
    if (tipo && tipo.retribuitoCollaboratore && !(utente && utente.stipendioFisso)) {
      const tariffa = tariffaOrariaPerData(utente, e.disciplina, e.data);
      if (tariffa != null) {
        const chiave = chiaveTipo + "|" + tariffa;
        if (!compensoMap[chiave]) {
          compensoMap[chiave] = { tipoNome: nomeTipo, disciplina: e.disciplina, unita: "ora", tariffa, quantita: 0, totale: 0 };
        }
        compensoMap[chiave].quantita += ore;
        compensoMap[chiave].totale += ore * tariffa;
      }
    }

    const soggettaQuota = !!(utente && utente.soggettoQuotaCampo && tipo && tipo.soggettoQuotaCampo);
    if (soggettaQuota) {
      const match = trovaQuotaCampoMatch(e, config.campiById, config.quoteCampoList, config.tariffeCampiList);
      if (match) {
        const unita = e.disciplina === "padel" ? "lezione" : "ora";
        const quantitaRiga = unita === "lezione" ? 1 : ore;
        const totaleRiga = unita === "lezione" ? match.importo : ore * match.importo;
        // Il padel di domenica/festivo a tariffa esterno è una riga a
        // parte, anche a parità di importo con una quota feriale.
        const chiave = chiaveTipo + "|" + unita + "|" + match.importo + (match.tariffaEsterno ? "|esterno" : "");
        if (!quotaMap[chiave]) {
          quotaMap[chiave] = { tipoNome: match.tariffaEsterno ? nomeTipo + " (domenica/festivo, tariffa esterno)" : nomeTipo, disciplina: e.disciplina, unita, tariffa: match.importo, quantita: 0, totale: 0 };
        }
        quotaMap[chiave].quantita += quantitaRiga;
        quotaMap[chiave].totale += totaleRiga;

        // Sovrapprezzo ultimo minuto: riga a parte (tariffa fissa a
        // lezione, non oraria) così non altera la tariffa/ora mostrata
        // sopra — vedi SOVRAPPREZZO_ULTIMO_MINUTO in quotaCampoPerEntry.
        if (e.prenotataUltimoMinuto) {
          const chiaveSupp = chiaveTipo + "|ultimominuto";
          if (!quotaMap[chiaveSupp]) {
            quotaMap[chiaveSupp] = { tipoNome: nomeTipo + " (ultimo minuto)", disciplina: e.disciplina, unita: "lezione", tariffa: SOVRAPPREZZO_ULTIMO_MINUTO, quantita: 0, totale: 0 };
          }
          quotaMap[chiaveSupp].quantita += 1;
          quotaMap[chiaveSupp].totale += SOVRAPPREZZO_ULTIMO_MINUTO;
        }
      }
    }
  });

  const ordina = mappa => Object.values(mappa).sort((a, b) => b.totale - a.totale);
  return { compenso: ordina(compensoMap), quotaCampo: ordina(quotaMap) };
}

async function loadTutti(dal, al, config) {
  const [diarioSnap, usersSnap] = await Promise.all([
    db.collection("diario").where("data", ">=", dal).where("data", "<=", al).get(),
    db.collection("users").get()
  ]);

  const entries = diarioSnap.docs.map(d => ({ id: d.id, ...d.data() }));

  const usersById = {};
  usersSnap.docs.forEach(d => { usersById[d.id] = d.data(); });

  const perUtente = {};
  const perTipo = {};
  const perAllievo = {};
  let totaleOre = 0;
  let totalePagatoOnline = 0;

  entries.forEach(e => {
    const ore = e.ore || 0;
    totaleOre += ore;

    if (!perUtente[e.userId]) perUtente[e.userId] = { uid: e.userId, nome: e.userNome || e.userId, stipendioFisso: !!(usersById[e.userId] && usersById[e.userId].stipendioFisso), totale: 0, quotaCampo: 0, compenso: 0, pagatoOnline: 0, perDisciplina: {}, entries: [] };
    perUtente[e.userId].totale += ore;
    perUtente[e.userId].entries.push(e);

    const importi = importiPerEntry(e, usersById[e.userId], config);

    // Le righe per disciplina sono la base del conteggio: i totali del
    // dipendente sono la loro somma (vedi sotto), così quello che si
    // legge riga per riga torna col totale per costruzione, invece di
    // essere una seconda somma che potrebbe divergere.
    accumulaDisciplina(perUtente[e.userId].perDisciplina, e, importi);

    if (e.pagamentoOnlineStato === "PAID") totalePagatoOnline += (e.pagamentoOnlineImporto || 0);

    const tipoKey = (e.tipoAttivitaId || ("legacy:" + (e.tipoAttivita || "altro"))) + "|" + (e.disciplina || "");
    if (!perTipo[tipoKey]) perTipo[tipoKey] = { nome: tipoAttivitaLabelFor(e), disciplina: e.disciplina, ore: 0, compenso: 0, quotaCampo: 0 };
    perTipo[tipoKey].ore += ore;
    // Stessi importi delle righe per dipendente (null = non dovuto o non
    // configurato), così i totali delle due viste coincidono.
    perTipo[tipoKey].compenso += importi.compenso || 0;
    perTipo[tipoKey].quotaCampo += importi.quotaCampo || 0;

    // Lezioni di gruppo: più allievi sulla stessa voce (allievoIds), tutti
    // presenti per l'intera durata — ognuno riceve le stesse ore. Le voci
    // storiche hanno solo il singolare allievoId/allievoNome.
    const idsAllievo = Array.isArray(e.allievoIds) && e.allievoIds.length > 0
      ? e.allievoIds
      : (e.allievoId ? [e.allievoId] : []);
    const nomiAllievoArr = Array.isArray(e.allievoNomi) && e.allievoNomi.length > 0
      ? e.allievoNomi
      : (e.allievoNome ? [e.allievoNome] : []);
    idsAllievo.forEach((aid, i) => {
      const nome = (nomiAllievoArr[i] || aid || "").toString();
      // Raggruppato per nome normalizzato, non per allievoId: la stessa
      // persona può avere più record "allievi" (creati al volo dal
      // diario se il nome non trovava una corrispondenza esatta, es.
      // maiuscole/spazi diversi) — senza questo, lo stesso allievo
      // comparirebbe come righe separate invece di una sola con le ore
      // sommate. "aid" resta il nome normalizzato: usato solo come chiave
      // opaca per data-aid/toggle/stampa qui sotto, mai come vero id
      // Firestore — niente spazi (finiscono anche in un id HTML, dove
      // uno spazio letterale non è valido anche se i browser lo tollerano).
      const chiave = nome.trim().toLowerCase().replace(/\s+/g, "-");
      if (!perAllievo[chiave]) perAllievo[chiave] = { aid: chiave, nome: nome.trim(), totale: 0, entries: [] };
      perAllievo[chiave].totale += ore;
      perAllievo[chiave].entries.push(e);
    });
  });

  // Totali del dipendente ricavati dalle sue righe per disciplina, non
  // accumulati a parte: è ciò che rende impossibile una scheda in cui le
  // righe non tornano col totale.
  const perDipendente = Object.values(perUtente).map(u => {
    const perDisciplina = ordinaPerDisciplina(u.perDisciplina);
    return {
      ...u,
      perDisciplina,
      quotaCampo: sommaRighe(perDisciplina, "quotaCampo"),
      compenso: sommaRighe(perDisciplina, "compenso"),
      pagatoOnline: sommaRighe(perDisciplina, "pagatoOnline"),
      vociSenzaQuotaCampo: sommaRighe(perDisciplina, "vociSenzaQuotaCampo"),
      vociSenzaCompenso: sommaRighe(perDisciplina, "vociSenzaCompenso"),
      dettaglioCosti: dettaglioCostiPerTipoAttivita(u.entries, usersById[u.uid], config)
    };
  }).sort((a, b) => b.totale - a.totale);

  const incassi = incassiPerMaestro(entries, usersById);
  perDipendente.forEach(d => { d.incasso = d.stipendioFisso ? incassi.find(m => m.uid === d.uid) || null : null; });

  const totaleQuotaCampo = sommaRighe(perDipendente, "quotaCampo");
  const totaleCompenso = sommaRighe(perDipendente, "compenso");
  const vociSenzaQuotaCampo = sommaRighe(perDipendente, "vociSenzaQuotaCampo");
  const vociSenzaCompenso = sommaRighe(perDipendente, "vociSenzaCompenso");

  return {
    perDipendente,
    incassi,
    perTipoAttivita: Object.values(perTipo).sort((a, b) => b.ore - a.ore),
    perAllievo: Object.values(perAllievo).sort((a, b) => a.nome.localeCompare(b.nome)),
    totaleOre,
    totaleQuotaCampo,
    totaleCompenso,
    totalePagatoOnline,
    vociSenzaQuotaCampo,
    vociSenzaCompenso
  };
}

// Ore per disciplina ricavate dalle sole voci: la vista personale e
// quella per allievo non passano da loadTutti, quindi non hanno importi
// da mostrare — bastano le ore per il riepilogo in testa alla stampa.
function perDisciplinaDaEntries(entries) {
  const mappa = {};
  (entries || []).forEach(en => {
    const id = en.disciplina || "";
    if (!mappa[id]) mappa[id] = { disciplina: id, ore: 0, quotaCampo: 0, compenso: 0, pagatoOnline: 0, vociSenzaQuotaCampo: 0, vociSenzaCompenso: 0 };
    mappa[id].ore += (en.ore || 0);
  });
  return ordinaPerDisciplina(mappa);
}

// Le righe per disciplina seguono lo stesso ordine di DISCIPLINE
// (configurabile), non l'ordine casuale in cui compaiono le voci: così
// un maestro ritrova sempre le sue discipline nella stessa posizione da
// un periodo all'altro. Le discipline non più configurate finiscono in
// fondo invece di sparire — le ore storiche vanno comunque mostrate.
function ordinaPerDisciplina(mappa) {
  const ordine = DISCIPLINE.map(d => d.id);
  const rango = id => {
    const i = ordine.indexOf(id);
    return i === -1 ? ordine.length : i;
  };
  return Object.values(mappa).sort((a, b) => rango(a.disciplina) - rango(b.disciplina));
}

// Tabella per disciplina, usata sia nella scheda del dipendente (vista
// admin) sia in cima alla vista personale del collaboratore: stessi
// numeri, stesso ordine di colonne, così chi guarda i due schermi non
// deve reinterpretare nulla.
// Le colonne di denaro sono etichettate in modo esplicito ("dal club" /
// "al club") invece che dal punto di vista di chi legge: la stessa riga
// la guardano il maestro e la segretaria, e un "da ricevere" per l'uno
// è un "da pagare" per l'altra.
function disciplineTableHtml(dip, opts = {}) {
  const righe = dip.perDisciplina || [];
  if (righe.length === 0) return "";

  // Le colonne compaiono se la persona è soggetta a quota campo o
  // compenso, anche quando l'importo non si è potuto calcolare: è
  // proprio il caso da mostrare, non da nascondere.
  const mostraImporti = righe.some(r =>
    r.quotaCampo > 0 || r.compenso > 0 || r.vociSenzaQuotaCampo > 0 || r.vociSenzaCompenso > 0);

  const cella = (valore, mancanti, motivo) => {
    const testo = valore > 0 ? "CHF " + valore.toFixed(2) : "—";
    if (!mancanti) return testo;
    return `${testo}<div class="cella-nota">${mancanti} ${mancanti === 1 ? "voce" : "voci"} ${motivo}</div>`;
  };
  const cellaCompenso = r => cella(r.compenso, r.vociSenzaCompenso, "senza tariffa oraria");
  const cellaQuota = r => cella(r.quotaCampo, r.vociSenzaQuotaCampo, "senza quota configurata");

  const totali = {
    compenso: sommaRighe(righe, "compenso"),
    quotaCampo: sommaRighe(righe, "quotaCampo"),
    vociSenzaCompenso: sommaRighe(righe, "vociSenzaCompenso"),
    vociSenzaQuotaCampo: sommaRighe(righe, "vociSenzaQuotaCampo")
  };

  return `
    <div class="${opts.wrapperClass || "dipendente-discipline"}">
      <table class="app-table">
        <thead>
          <tr>
            <th>Disciplina</th>
            <th>Ore</th>
            ${mostraImporti ? "<th>Compenso dal club</th><th>Quota campo al club</th>" : ""}
          </tr>
        </thead>
        <tbody>
          ${righe.map(r => `
            <tr>
              <td><span class="badge ${escapeHtml(r.disciplina)}">${escapeHtml(disciplinaLabel(r.disciplina) || "—")}</span></td>
              <td>${r.ore.toFixed(1)}h</td>
              ${mostraImporti ? `<td>${cellaCompenso(r)}</td><td>${cellaQuota(r)}</td>` : ""}
            </tr>
          `).join("")}
        </tbody>
        <tfoot>
          <tr>
            <td><strong>Totale</strong></td>
            <td><strong>${sommaRighe(righe, "ore").toFixed(1)}h</strong></td>
            ${mostraImporti ? `<td><strong>${cellaCompenso(totali)}</strong></td><td><strong>${cellaQuota(totali)}</strong></td>` : ""}
          </tr>
        </tfoot>
      </table>
    </div>
  `;
}

// Dettaglio "ore/lezioni × tariffa = totale" per tipo attività, più
// preciso del riepilogo per disciplina qui sopra: ogni riga rappresenta
// una tariffa effettivamente applicata, quindi lo stesso tipo attività
// può comparire più volte nel periodo se la tariffa (o la quota campo,
// feriale/festivo) è cambiata — vedi dettaglioCostiPerTipoAttivita.
function dettaglioCostiTableHtml(dettaglio, opts = {}) {
  if (!dettaglio || (dettaglio.compenso.length === 0 && dettaglio.quotaCampo.length === 0)) return "";

  // table-layout:fixed con larghezze di colonna fisse (css/style.css,
  // .dettaglio-costi-table): senza, ogni tabella si adatta al proprio
  // contenuto e le colonne di due dipendenti diversi non si allineano
  // più tra una card e l'altra.
  const sezione = (titolo, righe) => {
    if (righe.length === 0) return "";
    const totale = righe.reduce((s, r) => s + r.totale, 0);
    return `
      <div class="${opts.wrapperClass || "dipendente-discipline"}">
        <div class="row-label">${titolo}</div>
        <table class="app-table dettaglio-costi-table">
          <thead>
            <tr><th>Disciplina</th><th>Tipo attività</th><th>Ore/lezioni</th><th>Tariffa</th><th>Totale</th></tr>
          </thead>
          <tbody>
            ${righe.map(r => `
              <tr>
                <td><span class="badge ${escapeHtml(r.disciplina)}">${escapeHtml(disciplinaLabel(r.disciplina) || "—")}</span></td>
                <td>${escapeHtml(r.tipoNome)}</td>
                <td>${r.unita === "lezione" ? r.quantita + (r.quantita === 1 ? " lezione" : " lezioni") : r.quantita.toFixed(1) + "h"}</td>
                <td>CHF ${r.tariffa.toFixed(2)}<span class="unita-tariffa">${r.unita === "lezione" ? "/lezione" : "/ora"}</span></td>
                <td>CHF ${r.totale.toFixed(2)}</td>
              </tr>
            `).join("")}
          </tbody>
          <tfoot>
            <tr><td colspan="4"><strong>Totale</strong></td><td><strong>CHF ${totale.toFixed(2)}</strong></td></tr>
          </tfoot>
        </table>
      </div>
    `;
  };

  return sezione("Compenso da retribuire (dal club)", dettaglio.compenso)
    + sezione("Quota campo da incassare (al club)", dettaglio.quotaCampo);
}

function renderDipendenti(lista) {
  const el = document.getElementById("dipendenti-list");

  if (lista.length === 0) {
    el.innerHTML = `<div class="empty-state"><div class="display">Nessuna voce nel periodo</div></div>`;
    return;
  }

  el.innerHTML = lista.map(d => `
    <div class="dipendente-block" data-uid="${d.uid}">
      <div class="entry-card">
        <div class="entry-main">
          <div class="entry-tipo">${escapeHtml(d.nome)}</div>
          ${d.stipendioFisso || d.pagatoOnline > 0 ? `<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">${d.stipendioFisso ? `<span class="chip-audit">Stipendio fisso — ore elencate, escluse dal compenso</span>` : ""}${d.pagatoOnline > 0 ? `<span class="chip-audit approvato">Incassato online CHF ${d.pagatoOnline.toFixed(2)}</span>` : ""}</div>` : ""}
        </div>
        <div class="entry-ore">${d.totale.toFixed(1)}h</div>
      </div>
      ${disciplineTableHtml(d)}
      ${dettaglioCostiTableHtml(d.dettaglioCosti)}
      <div style="overflow-x:auto;">${incassoClubHtml(d)}</div>
      <div class="dipendente-actions">
        <button type="button" class="btn btn-ghost toggle-dettaglio-btn" data-uid="${d.uid}">Dettaglio</button>
        <button type="button" class="btn btn-ghost stampa-btn" data-uid="${d.uid}">Stampa / PDF</button>
      </div>
      <div class="dettaglio-giorni hidden" id="dettaglio-${d.uid}"></div>
    </div>
  `).join("");

  el.querySelectorAll(".toggle-dettaglio-btn").forEach(btn => {
    btn.addEventListener("click", () => toggleDettaglioDipendente(btn.dataset.uid));
  });
  el.querySelectorAll(".stampa-btn").forEach(btn => {
    btn.addEventListener("click", () => stampaReportDipendente(btn.dataset.uid));
  });
}

function renderAllievi(lista) {
  const el = document.getElementById("allievi-list-report");

  if (lista.length === 0) {
    el.innerHTML = `<div class="empty-state"><div class="display">Nessun allievo nel periodo</div></div>`;
    return;
  }

  el.innerHTML = lista.map(a => `
    <div class="allievo-block" data-aid="${a.aid}">
      <button type="button" class="allievo-row toggle-dettaglio-allievo-btn" data-aid="${a.aid}" aria-expanded="false">
        <span class="allievo-nome">${escapeHtml(a.nome)}</span>
        <span class="allievo-ore">${a.totale.toFixed(1)}h</span>
        <span class="allievo-toggle-icon">+</span>
      </button>
      <div class="dettaglio-giorni hidden" id="dettaglio-allievo-${a.aid}"></div>
    </div>
  `).join("");

  el.querySelectorAll(".toggle-dettaglio-allievo-btn").forEach(btn => {
    btn.addEventListener("click", () => toggleDettaglioAllievo(btn.dataset.aid));
  });
}

// Filtra perAllievo per nome (case-insensitive) in base al campo ricerca
// e ridisegna la lista — puramente client-side, i dati sono già in memoria.
function filtraERenderAllievi() {
  const tutti = (ultimoTutti && ultimoTutti.perAllievo) || [];
  const query = document.getElementById("allievi-search-input").value.trim().toLowerCase();
  const filtrati = query ? tutti.filter(a => a.nome.toLowerCase().includes(query)) : tutti;
  renderAllievi(filtrati);
}

function toggleDettaglioAllievo(aid) {
  const container = document.getElementById(`dettaglio-allievo-${aid}`);
  const row = document.querySelector(`.toggle-dettaglio-allievo-btn[data-aid="${aid}"]`);
  const icon = row ? row.querySelector(".allievo-toggle-icon") : null;
  if (!container) return;

  if (!container.classList.contains("hidden")) {
    container.classList.add("hidden");
    if (row) row.setAttribute("aria-expanded", "false");
    if (icon) icon.textContent = "+";
    return;
  }

  const allievo = (ultimoTutti.perAllievo || []).find(a => a.aid === aid);
  container.innerHTML = `
    <button type="button" class="btn btn-ghost stampa-allievo-btn" data-aid="${aid}" style="margin-bottom:10px;">Stampa / PDF</button>
    ${renderDettaglioGiorniHtml(allievo, { mostraMaestro: true })}
  `;
  container.querySelector(".stampa-allievo-btn").addEventListener("click", () => stampaReportAllievo(aid));
  container.querySelectorAll(".delete-diario-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm("Eliminare questa voce? L'operazione non è reversibile.")) return;
      btn.disabled = true;
      try {
        await db.collection("diario").doc(btn.dataset.id).delete();
        await calcola();
      } catch (err) {
        showError(document.getElementById("resoconto-error"), "Errore nell'eliminazione: " + err.message);
        btn.disabled = false;
      }
    });
  });
  container.classList.remove("hidden");
  if (row) row.setAttribute("aria-expanded", "true");
  if (icon) icon.textContent = "−";
}

function stampaReportAllievo(aid) {
  const allievo = (ultimoTutti.perAllievo || []).find(a => a.aid === aid);
  if (!allievo) return;
  stampaReport({ nome: allievo.nome, entries: allievo.entries, totale: allievo.totale, quotaCampo: 0, compenso: 0, perDisciplina: perDisciplinaDaEntries(allievo.entries) });
}

// Raggruppa le voci di un dipendente per data (più recente prima), con
// un mini-totale per giorno, riusando lo stesso stile card del diario.
function renderDettaglioGiorniHtml(dipendente, opts = {}) {
  if (!dipendente || dipendente.entries.length === 0) {
    return `<div class="empty-state"><div class="display">Nessuna voce</div></div>`;
  }

  const perGiorno = {};
  dipendente.entries.forEach(en => {
    if (!perGiorno[en.data]) perGiorno[en.data] = [];
    perGiorno[en.data].push(en);
  });

  const giorni = Object.keys(perGiorno).sort().reverse();

  return giorni.map(data => {
    const entries = perGiorno[data];
    const totaleGiorno = entries.reduce((s, en) => s + (en.ore || 0), 0);
    return `
      <div class="row-label">${formatDataBreve(data)} · ${totaleGiorno.toFixed(1)}h</div>
      ${entries.map(en => entryRowHtml(en, opts)).join("")}
    `;
  }).join("");
}

// La correzione di una voce vive nel Diario, dove il form di modifica
// esiste già con tutte le sue regole (slot orari, campo obbligatorio o
// meno, allievi, gruppi padel): duplicarlo qui vorrebbe dire due
// implementazioni che col tempo si disallineano. Il periodo viaggia nel
// link così il ritorno riporta il Resoconto sulle stesse date, invece
// che sul mese corrente di default.
function linkCorrezioneVoce(en) {
  const params = new URLSearchParams({ voce: en.id });
  if (ultimoPeriodo) {
    params.set("dal", ultimoPeriodo.dal);
    params.set("al", ultimoPeriodo.al);
  }
  return "diario.html?" + params.toString();
}

function entryRowHtml(en, opts = {}) {
  const metaParts = [];
  if (en.campoNumero) metaParts.push((en.campoDisciplina ? disciplinaLabel(en.campoDisciplina) + " " : "") + "Campo " + en.campoNumero);
  if (en.tipoGruppoNome) metaParts.push(en.tipoGruppoNome);
  if (nomiAllievi(en)) metaParts.push("Allievo: " + nomiAllievi(en));
  if (opts.mostraMaestro && en.userNome) metaParts.push("Maestro: " + en.userNome);
  if (en.oraInizio || en.oraFine) metaParts.push(`${en.oraInizio || "—"}–${en.oraFine || "—"}`);
  if (en.note) metaParts.push(en.note);

  return `
    <div class="entry-card">
      <div class="entry-main">
        <span class="badge ${en.disciplina}">${disciplinaLabel(en.disciplina)}</span>
        <div class="entry-tipo">${escapeHtml(tipoAttivitaLabelFor(en))}</div>
        <div class="entry-meta">${escapeHtml(metaParts.join(" · "))}</div>
        ${en.pagamentoOnlineStato === "PAID" ? `<div style="margin-top:6px;"><span class="chip-audit approvato">Pagato online CHF ${(en.pagamentoOnlineImporto || 0).toFixed(2)}</span></div>` : ""}
      </div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;">
        <div class="entry-ore">${(en.ore || 0).toFixed(1)}h</div>
        ${puoModificareVoceDiario(en, currentProfile) ? `<a class="btn btn-ghost" style="width:auto;padding:6px 10px;font-size:0.65rem;" href="${linkCorrezioneVoce(en)}">Modifica</a>` : ""}
        ${puoEliminareVoceDiario(en, currentProfile) ? `<button type="button" class="btn btn-danger delete-diario-btn" style="width:auto;padding:6px 10px;font-size:0.65rem;" data-id="${en.id}">Elimina</button>` : ""}
      </div>
    </div>
  `;
}

function toggleDettaglioDipendente(uid) {
  const container = document.getElementById(`dettaglio-${uid}`);
  if (!container) return;

  if (!container.classList.contains("hidden")) {
    container.classList.add("hidden");
    return;
  }

  const dipendente = (ultimoTutti.perDipendente || []).find(d => d.uid === uid);
  container.innerHTML = renderDettaglioGiorniHtml(dipendente);
  container.querySelectorAll(".delete-diario-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm("Eliminare questa voce? L'operazione non è reversibile.")) return;
      btn.disabled = true;
      try {
        await db.collection("diario").doc(btn.dataset.id).delete();
        await calcola();
      } catch (err) {
        showError(document.getElementById("resoconto-error"), "Errore nell'eliminazione: " + err.message);
        btn.disabled = false;
      }
    });
  });
  container.classList.remove("hidden");
}

// Riepilogo per disciplina in testa alla stampa: è la parte che il
// maestro si porta via e su cui fa il controllo. Le colonne di denaro
// compaiono solo se ci sono importi — nel report personale il
// collaboratore ha solo le ore, quota campo e compenso li calcola la
// vista admin.
function riepilogoDisciplineStampaHtml(perDisciplina) {
  if (!perDisciplina || perDisciplina.length === 0) return "";

  const mostraImporti = perDisciplina.some(r =>
    r.compenso > 0 || r.quotaCampo > 0 || r.vociSenzaCompenso > 0 || r.vociSenzaQuotaCampo > 0);
  const totali = {
    ore: sommaRighe(perDisciplina, "ore"),
    compenso: sommaRighe(perDisciplina, "compenso"),
    quotaCampo: sommaRighe(perDisciplina, "quotaCampo"),
    vociSenzaCompenso: sommaRighe(perDisciplina, "vociSenzaCompenso"),
    vociSenzaQuotaCampo: sommaRighe(perDisciplina, "vociSenzaQuotaCampo")
  };

  // Le voci senza importo restano scritte accanto al numero anche sul
  // cartaceo: è la copia su cui maestro e segretaria si confrontano, e
  // un totale più basso del dovuto senza spiegazione è peggio di un
  // totale con la riga da sistemare indicata.
  const cella = (valore, mancanti) => {
    const testo = valore > 0 ? valore.toFixed(2) : "—";
    return mancanti ? `${testo} (${mancanti} da sistemare)` : testo;
  };

  return `
    <h2>Riepilogo per disciplina</h2>
    <table>
      <thead>
        <tr>
          <th>Disciplina</th>
          <th>Ore</th>
          ${mostraImporti ? "<th>Compenso dal club (CHF)</th><th>Quota campo al club (CHF)</th>" : ""}
        </tr>
      </thead>
      <tbody>
        ${perDisciplina.map(r => `
          <tr>
            <td>${escapeHtml(disciplinaLabel(r.disciplina) || "—")}</td>
            <td>${r.ore.toFixed(2)}</td>
            ${mostraImporti ? `<td>${cella(r.compenso, r.vociSenzaCompenso)}</td><td>${cella(r.quotaCampo, r.vociSenzaQuotaCampo)}</td>` : ""}
          </tr>
        `).join("")}
      </tbody>
      <tfoot>
        <tr>
          <th>Totale</th>
          <th>${totali.ore.toFixed(2)}</th>
          ${mostraImporti ? `<th>${cella(totali.compenso, totali.vociSenzaCompenso)}</th><th>${cella(totali.quotaCampo, totali.vociSenzaQuotaCampo)}</th>` : ""}
        </tr>
      </tfoot>
    </table>
  `;
}

// Versione a stampa di dettaglioCostiTableHtml: stesse due sezioni
// (compenso, quota campo) spaccate per tipo attività e tariffa applicata,
// con i <table>/<th> semplici già usati dal resto del cartaceo invece
// delle classi CSS pensate per lo schermo.
function dettaglioCostiStampaHtml(dettaglio) {
  if (!dettaglio || (dettaglio.compenso.length === 0 && dettaglio.quotaCampo.length === 0)) return "";

  const sezione = (titolo, righe) => {
    if (righe.length === 0) return "";
    const totale = righe.reduce((s, r) => s + r.totale, 0);
    return `
      <h2>${titolo}</h2>
      <table>
        <thead>
          <tr><th>Disciplina</th><th>Tipo attività</th><th>Ore/lezioni</th><th>Tariffa (CHF)</th><th>Totale (CHF)</th></tr>
        </thead>
        <tbody>
          ${righe.map(r => `
            <tr>
              <td>${escapeHtml(disciplinaLabel(r.disciplina) || "—")}</td>
              <td>${escapeHtml(r.tipoNome)}</td>
              <td>${r.unita === "lezione" ? r.quantita + (r.quantita === 1 ? " lezione" : " lezioni") : r.quantita.toFixed(2)}</td>
              <td>${r.tariffa.toFixed(2)}${r.unita === "lezione" ? "/lezione" : "/ora"}</td>
              <td>${r.totale.toFixed(2)}</td>
            </tr>
          `).join("")}
        </tbody>
        <tfoot>
          <tr><th colspan="4">Totale</th><th>${totale.toFixed(2)}</th></tr>
        </tfoot>
      </table>
    `;
  };

  return sezione("Dettaglio compenso per tipo attività", dettaglio.compenso)
    + sezione("Dettaglio quota campo per tipo attività", dettaglio.quotaCampo);
}

// Tabella di stampa condivisa tra il report di un singolo dipendente
// (vista admin) e il report personale (vista collaboratore).
function stampaReport({ nome, entries, totale, quotaCampo, compenso, pagatoOnline, perDisciplina, dettaglioCosti, incassoHtml = "" }) {
  const perGiorno = {};
  entries.forEach(en => {
    if (!perGiorno[en.data]) perGiorno[en.data] = [];
    perGiorno[en.data].push(en);
  });
  const giorni = Object.keys(perGiorno).sort();

  const righe = giorni.flatMap(data =>
    perGiorno[data].map(en => `
      <tr>
        <td>${formatDataBreve(data)}</td>
        <td>${escapeHtml(disciplinaLabel(en.disciplina))}</td>
        <td>${escapeHtml(tipoAttivitaLabelFor(en))}</td>
        <td>${en.campoNumero ? escapeHtml(String(en.campoNumero)) : "—"}</td>
        <td>${escapeHtml(nomiAllievi(en) || "—")}</td>
        <td>${en.oraInizio || "—"}–${en.oraFine || "—"}</td>
        <td>${(en.ore || 0).toFixed(2)}</td>
        <td>${en.pagamentoOnlineStato === "PAID" ? "CHF " + (en.pagamentoOnlineImporto || 0).toFixed(2) : "—"}</td>
        <td>${escapeHtml(en.note || "")}</td>
      </tr>
    `)
  ).join("");

  const totaliParts = [`<p><strong>Totale ore:</strong> ${totale.toFixed(2)}</p>`];
  if (quotaCampo > 0) totaliParts.push(`<p><strong>Quota campo al club:</strong> CHF ${quotaCampo.toFixed(2)}</p>`);
  if (compenso > 0) totaliParts.push(`<p><strong>Compenso dal club:</strong> CHF ${compenso.toFixed(2)}</p>`);
  if (pagatoOnline > 0) totaliParts.push(`<p><strong>Pagato online dai clienti:</strong> CHF ${pagatoOnline.toFixed(2)}</p>`);

  document.getElementById("print-area").innerHTML = `
    <h1>${escapeHtml(nome)}</h1>
    <p>Periodo: ${formatDataBreve(ultimoPeriodo.dal)} – ${formatDataBreve(ultimoPeriodo.al)}</p>
    ${riepilogoDisciplineStampaHtml(perDisciplina)}
    ${dettaglioCostiStampaHtml(dettaglioCosti)}
    ${incassoHtml}
    <h2>Dettaglio</h2>
    <table>
      <thead>
        <tr><th>Data</th><th>Disciplina</th><th>Tipo attività</th><th>Campo</th><th>Allievo</th><th>Orario</th><th>Ore</th><th>Pagato online</th><th>Note</th></tr>
      </thead>
      <tbody>${righe}</tbody>
    </table>
    ${totaliParts.join("")}
  `;

  window.print();
}

function stampaReportDipendente(uid) {
  const dipendente = (ultimoTutti.perDipendente || []).find(d => d.uid === uid);
  if (!dipendente) return;
  stampaReport({ nome: dipendente.nome, entries: dipendente.entries, totale: dipendente.totale, quotaCampo: dipendente.quotaCampo, compenso: dipendente.compenso, pagatoOnline: dipendente.pagatoOnline, perDisciplina: dipendente.perDisciplina, dettaglioCosti: dipendente.dettaglioCosti, incassoHtml: incassoClubHtml(dipendente, true) });
}

function stampaReportPersonale() {
  if (!ultimoPersonal) return;
  stampaReport({
    nome: currentProfile.nome,
    entries: ultimoPersonal.entries,
    totale: ultimoPersonal.totale,
    quotaCampo: ultimoPersonal.quotaCampo,
    compenso: ultimoPersonal.compenso,
    perDisciplina: ultimoPersonal.perDisciplina,
    dettaglioCosti: ultimoPersonal.dettaglioCosti
  });
}

function togglePersonalDettaglio() {
  const container = document.getElementById("personal-dettaglio");
  if (!container || !ultimoPersonal) return;

  if (!container.classList.contains("hidden")) {
    container.classList.add("hidden");
    return;
  }

  container.innerHTML = renderDettaglioGiorniHtml(ultimoPersonal);
  container.querySelectorAll(".delete-diario-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm("Eliminare questa voce? L'operazione non è reversibile.")) return;
      btn.disabled = true;
      try {
        await db.collection("diario").doc(btn.dataset.id).delete();
        await calcola();
      } catch (err) {
        showError(document.getElementById("resoconto-error"), "Errore nell'eliminazione: " + err.message);
        btn.disabled = false;
      }
    });
  });
  container.classList.remove("hidden");
}

// Tabella consolidata pensata per segretaria/contabile: un colpo
// d'occhio su ore, quanto retribuire e quanto ricevere per ciascun
// dipendente, con totali di riga.
function renderRiepilogoContabilita(lista) {
  const el = document.getElementById("riepilogo-contabilita-table");

  if (lista.length === 0) {
    el.innerHTML = `<div class="empty-state"><div class="display">Nessuna voce nel periodo</div></div>`;
    return;
  }

  const totOre = lista.reduce((s, d) => s + d.totale, 0);
  const totCompenso = lista.reduce((s, d) => s + d.compenso, 0);
  const totQuota = lista.reduce((s, d) => s + d.quotaCampo, 0);
  const totOnline = lista.reduce((s, d) => s + d.pagatoOnline, 0);
  const totClub = lista.reduce((s, d) => s + totaleIncasso(d.incasso), 0);

  el.innerHTML = `
    <table class="app-table">
      <thead>
        <tr><th>Dipendente</th><th>Ore</th><th>Compenso dal club</th><th>Quota campo al club</th><th>Pagato online</th><th>Incassato per il club</th></tr>
      </thead>
      <tbody>
        ${lista.map(d => `
          <tr>
            <td>${escapeHtml(d.nome)}</td>
            <td>${d.totale.toFixed(1)}h</td>
            <td>${d.compenso > 0 ? "CHF " + d.compenso.toFixed(2) : "—"}</td>
            <td>${d.quotaCampo > 0 ? "CHF " + d.quotaCampo.toFixed(2) : "—"}</td>
            <td>${d.pagatoOnline > 0 ? `<span class="chip-audit approvato">Incassato online CHF ${d.pagatoOnline.toFixed(2)}</span>` : "—"}</td>
            <td>${d.incasso ? `CHF ${totaleIncasso(d.incasso).toFixed(2)}${noteIncasso(d.incasso) ? `<br><small>${noteIncasso(d.incasso)}</small>` : ""}` : "—"}</td>
          </tr>
        `).join("")}
      </tbody>
      <tfoot>
        <tr>
          <td><strong>Totale</strong></td>
          <td><strong>${totOre.toFixed(1)}h</strong></td>
          <td><strong>CHF ${totCompenso.toFixed(2)}</strong></td>
          <td><strong>CHF ${totQuota.toFixed(2)}</strong></td>
          <td><strong>CHF ${totOnline.toFixed(2)}</strong></td>
          <td><strong>CHF ${totClub.toFixed(2)}</strong></td>
        </tr>
      </tfoot>
    </table>
  `;
}

// Stesso dettaglio costi già calcolato per ogni dipendente (dettaglioCosti,
// vedi loadTutti/dettaglioCostiPerTipoAttivita), solo appiattito in due
// liste con il nome del dipendente attaccato a ogni riga — non ricalcola
// nulla, quindi i numeri restano identici a quelli delle singole card.
function dettaglioCostiCompleto(perDipendente) {
  const compenso = [];
  const quotaCampo = [];
  perDipendente.forEach(d => {
    (d.dettaglioCosti.compenso || []).forEach(r => compenso.push({ ...r, dipendenteNome: d.nome }));
    (d.dettaglioCosti.quotaCampo || []).forEach(r => quotaCampo.push({ ...r, dipendenteNome: d.nome }));
  });
  const ordina = arr => arr.sort((a, b) => a.dipendenteNome.localeCompare(b.dipendenteNome) || b.totale - a.totale);
  return { compenso: ordina(compenso), quotaCampo: ordina(quotaCampo) };
}

function renderDettaglioCostiCompleto(dettaglio) {
  const el = document.getElementById("dettaglio-costi-completo-table");
  if (!el) return;

  if (dettaglio.compenso.length === 0 && dettaglio.quotaCampo.length === 0) {
    el.innerHTML = `<div class="empty-state"><div class="display">Nessuna voce nel periodo</div></div>`;
    return;
  }

  const sezione = (titolo, righe) => {
    if (righe.length === 0) return "";
    const totale = righe.reduce((s, r) => s + r.totale, 0);
    return `
      <div class="row-label">${titolo}</div>
      <table class="app-table dettaglio-costi-completo-table" style="margin-bottom:18px;">
        <thead>
          <tr><th>Dipendente</th><th>Disciplina</th><th>Tipo attività</th><th>Ore/lezioni</th><th>Tariffa</th><th>Totale</th></tr>
        </thead>
        <tbody>
          ${righe.map(r => `
            <tr>
              <td>${escapeHtml(r.dipendenteNome)}</td>
              <td><span class="badge ${escapeHtml(r.disciplina)}">${escapeHtml(disciplinaLabel(r.disciplina) || "—")}</span></td>
              <td>${escapeHtml(r.tipoNome)}</td>
              <td>${r.unita === "lezione" ? r.quantita + (r.quantita === 1 ? " lezione" : " lezioni") : r.quantita.toFixed(1) + "h"}</td>
              <td>CHF ${r.tariffa.toFixed(2)}<span class="unita-tariffa">${r.unita === "lezione" ? "/lezione" : "/ora"}</span></td>
              <td>CHF ${r.totale.toFixed(2)}</td>
            </tr>
          `).join("")}
        </tbody>
        <tfoot>
          <tr><td colspan="5"><strong>Totale</strong></td><td><strong>CHF ${totale.toFixed(2)}</strong></td></tr>
        </tfoot>
      </table>
    `;
  };

  el.innerHTML = sezione("Compenso da retribuire (dal club)", dettaglio.compenso)
    + sezione("Quota campo da incassare (al club)", dettaglio.quotaCampo);
}

function stampaDettaglioCostiCompleto() {
  if (!ultimoTutti || !ultimoTutti.perDipendente) return;
  const dettaglio = dettaglioCostiCompleto(ultimoTutti.perDipendente);

  const sezione = (titolo, righe) => {
    if (righe.length === 0) return `<h2>${titolo}</h2><p>Nessuna voce nel periodo.</p>`;
    const totale = righe.reduce((s, r) => s + r.totale, 0);
    return `
      <h2>${titolo}</h2>
      <table>
        <thead>
          <tr><th>Dipendente</th><th>Disciplina</th><th>Tipo attività</th><th>Ore/lezioni</th><th>Tariffa (CHF)</th><th>Totale (CHF)</th></tr>
        </thead>
        <tbody>
          ${righe.map(r => `
            <tr>
              <td>${escapeHtml(r.dipendenteNome)}</td>
              <td>${escapeHtml(disciplinaLabel(r.disciplina) || "—")}</td>
              <td>${escapeHtml(r.tipoNome)}</td>
              <td>${r.unita === "lezione" ? r.quantita + (r.quantita === 1 ? " lezione" : " lezioni") : r.quantita.toFixed(2)}</td>
              <td>${r.tariffa.toFixed(2)}${r.unita === "lezione" ? "/lezione" : "/ora"}</td>
              <td>${r.totale.toFixed(2)}</td>
            </tr>
          `).join("")}
        </tbody>
        <tfoot>
          <tr><th colspan="5">Totale</th><th>${totale.toFixed(2)}</th></tr>
        </tfoot>
      </table>
    `;
  };

  document.getElementById("print-area").innerHTML = `
    <h1>Dettaglio costi per tipo attività — tutti i dipendenti</h1>
    <p>Periodo: ${formatDataBreve(ultimoPeriodo.dal)} – ${formatDataBreve(ultimoPeriodo.al)}</p>
    ${sezione("Compenso da retribuire (dal club)", dettaglio.compenso)}
    ${sezione("Quota campo da incassare (al club)", dettaglio.quotaCampo)}
  `;

  window.print();
}

function stampaRiepilogoCompleto() {
  if (!ultimoTutti || !ultimoTutti.perDipendente) return;
  const lista = ultimoTutti.perDipendente;

  // Riga del dipendente col totale, poi una sotto-riga per disciplina:
  // in un unico PDF la segretaria ha sia il colpo d'occhio sia il
  // dettaglio con cui verificare ore × tariffa, senza stampare il report
  // di ogni maestro uno per uno.
  const importo = v => (v > 0 ? v.toFixed(2) : "—");
  const cella = (valore, mancanti) => (mancanti ? `${importo(valore)} (${mancanti} da sistemare)` : importo(valore));
  const righe = lista.map(d => `
    <tr>
      <td><strong>${escapeHtml(d.nome)}</strong></td>
      <td><strong>${d.totale.toFixed(2)}</strong></td>
      <td><strong>${importo(d.compenso)}</strong></td>
      <td><strong>${importo(d.quotaCampo)}</strong></td>
      <td><strong>${importo(d.pagatoOnline)}</strong></td>
      <td><strong>${d.incasso ? importo(totaleIncasso(d.incasso)) : "—"}</strong>${noteIncasso(d.incasso) ? `<br><small>${noteIncasso(d.incasso)}</small>` : ""}</td>
    </tr>
    ${(d.perDisciplina || []).map(r => `
      <tr>
        <td style="padding-left:22px;">${escapeHtml(disciplinaLabel(r.disciplina) || "—")}</td>
        <td>${r.ore.toFixed(2)}</td>
        <td>${cella(r.compenso, r.vociSenzaCompenso)}</td>
        <td>${cella(r.quotaCampo, r.vociSenzaQuotaCampo)}</td>
        <td>${importo(r.pagatoOnline)}</td>
        <td>${d.incasso ? importo(totaleIncasso({ righe: d.incasso.righe.filter(x => x.disciplina === r.disciplina) })) : "—"}</td>
      </tr>
    `).join("")}
    <tr class="spacer"><td colspan="6"></td></tr>
  `).join("");

  const totOre = lista.reduce((s, d) => s + d.totale, 0);
  const totCompenso = lista.reduce((s, d) => s + d.compenso, 0);
  const totQuota = lista.reduce((s, d) => s + d.quotaCampo, 0);
  const totOnline = lista.reduce((s, d) => s + d.pagatoOnline, 0);
  const totClub = lista.reduce((s, d) => s + totaleIncasso(d.incasso), 0);

  document.getElementById("print-area").innerHTML = `
    <h1>Riepilogo complessivo dipendenti</h1>
    <p>Periodo: ${formatDataBreve(ultimoPeriodo.dal)} – ${formatDataBreve(ultimoPeriodo.al)}</p>
    <table>
      <thead>
        <tr><th>Dipendente / disciplina</th><th>Ore</th><th>Compenso dal club (CHF)</th><th>Quota campo al club (CHF)</th><th>Pagato online (CHF)</th><th>Incassato per il club (CHF)</th></tr>
      </thead>
      <tbody>${righe}</tbody>
      <tfoot>
        <tr>
          <th>Totale</th>
          <th>${totOre.toFixed(2)}</th>
          <th>${totCompenso.toFixed(2)}</th>
          <th>${totQuota.toFixed(2)}</th>
          <th>${totOnline.toFixed(2)}</th>
          <th>${totClub.toFixed(2)}</th>
        </tr>
      </tfoot>
    </table>
  `;

  window.print();
}

// Listato compatto (nome + ore) di tutti gli allievi correntemente
// mostrati (rispetta il filtro di ricerca), per stampa/PDF — separato
// dallo stampa-singolo-allievo, che porta invece il dettaglio giorno per
// giorno di un solo allievo.
function stampaListaAllievi() {
  const query = document.getElementById("allievi-search-input").value.trim().toLowerCase();
  const tutti = (ultimoTutti && ultimoTutti.perAllievo) || [];
  const lista = query ? tutti.filter(a => a.nome.toLowerCase().includes(query)) : tutti;
  if (lista.length === 0) return;

  const righe = lista.map(a => `
    <tr>
      <td>${escapeHtml(a.nome)}</td>
      <td>${a.totale.toFixed(2)}</td>
    </tr>
  `).join("");

  const totOre = lista.reduce((s, a) => s + a.totale, 0);

  document.getElementById("print-area").innerHTML = `
    <h1>Lista allievi</h1>
    <p>Periodo: ${formatDataBreve(ultimoPeriodo.dal)} – ${formatDataBreve(ultimoPeriodo.al)}</p>
    <table>
      <thead><tr><th>Allievo</th><th>Ore</th></tr></thead>
      <tbody>${righe}</tbody>
      <tfoot><tr><th>Totale</th><th>${totOre.toFixed(2)}</th></tr></tfoot>
    </table>
  `;

  window.print();
}

function renderPerTipoAttivita(lista) {
  const el = document.getElementById("tipoattivita-list");

  if (lista.length === 0) {
    el.innerHTML = `<div class="empty-state"><div class="display">Nessuna voce nel periodo</div></div>`;
    return;
  }

  const importo = v => v > 0 ? "CHF " + v.toFixed(2) : "—";

  el.innerHTML = `
    <table class="app-table">
      <thead>
        <tr><th>Tipo attività</th><th>Ore</th><th>Compenso dal club</th><th>Quota campo al club</th></tr>
      </thead>
      <tbody>
        ${lista.map(t => `
          <tr>
            <td><span class="badge ${t.disciplina}">${escapeHtml(disciplinaLabel(t.disciplina))}</span> ${escapeHtml(t.nome)}</td>
            <td>${t.ore.toFixed(1)}h</td>
            <td>${importo(t.compenso)}</td>
            <td>${importo(t.quotaCampo)}</td>
          </tr>
        `).join("")}
      </tbody>
      <tfoot>
        <tr>
          <td><strong>Totale</strong></td>
          <td><strong>${sommaRighe(lista, "ore").toFixed(1)}h</strong></td>
          <td><strong>CHF ${sommaRighe(lista, "compenso").toFixed(2)}</strong></td>
          <td><strong>CHF ${sommaRighe(lista, "quotaCampo").toFixed(2)}</strong></td>
        </tr>
      </tfoot>
    </table>
  `;
}

async function calcola() {
  const dal = document.getElementById("dal").value;
  const al = document.getElementById("al").value;
  const btn = document.getElementById("calcola-btn");
  const errorEl = document.getElementById("resoconto-error");
  errorEl.innerHTML = "";
  btn.disabled = true;
  btn.textContent = "Calcolo…";

  try {
    ultimoPeriodo = { dal, al };

    // Una sola lettura di tipi attività/campi/quote campo per entrambi i
    // calcoli: chi ha diario:leggi_tutti li esegue tutti e due di fila.
    const config = await loadConfigCalcoli();

    const personal = await loadPersonal(currentProfile.uid, dal, al, config);
    ultimoPersonal = personal;
    document.getElementById("totale-ore").innerHTML = `${personal.totale.toFixed(1)}<small>h</small>`;
    document.getElementById("disciplina-breakdown").innerHTML =
      disciplineTableHtml(personal, { wrapperClass: "tabella-discipline" });
    document.getElementById("personal-dettaglio-costi").innerHTML =
      dettaglioCostiTableHtml(personal.dettaglioCosti, { wrapperClass: "tabella-discipline" });

    const personalDettaglioEl = document.getElementById("personal-dettaglio");
    personalDettaglioEl.innerHTML = "";
    personalDettaglioEl.classList.add("hidden");

    if (hasPermission(currentProfile, "diario:leggi_tutti")) {
      const tutti = await loadTutti(dal, al, config);
      ultimoTutti = tutti;
      renderDipendenti(tutti.perDipendente);
      renderRiepilogoContabilita(tutti.perDipendente);
      renderDettaglioCostiCompleto(dettaglioCostiCompleto(tutti.perDipendente));
      renderPerTipoAttivita(tutti.perTipoAttivita);
      document.getElementById("incassi-clienti").innerHTML = incassiHtml(tutti.incassi);
      filtraERenderAllievi();

      document.getElementById("totale-complessivo-ore").innerHTML = `${tutti.totaleOre.toFixed(1)}<small>h</small>`;
      document.getElementById("totale-quotacampo").textContent = `CHF ${tutti.totaleQuotaCampo.toFixed(2)}`;
      document.getElementById("totale-compenso").textContent = `CHF ${tutti.totaleCompenso.toFixed(2)}`;
      document.getElementById("totale-pagato-online").textContent = `CHF ${tutti.totalePagatoOnline.toFixed(2)}`;

      const quotaWarningEl = document.getElementById("quotacampo-warning");
      quotaWarningEl.textContent = tutti.vociSenzaQuotaCampo > 0
        ? `${tutti.vociSenzaQuotaCampo} voci soggette a quota campo ma senza tariffa corrispondente (escluse dal totale).`
        : "";

      const compensoWarningEl = document.getElementById("compenso-warning");
      compensoWarningEl.textContent = tutti.vociSenzaCompenso > 0
        ? `${tutti.vociSenzaCompenso} voci retribuibili ma senza tariffa oraria impostata sul collaboratore per quella disciplina (escluse dal totale).`
        : "";
    }
  } catch (err) {
    showError(errorEl, "Errore nel calcolo: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Calcola";
  }
}

requireAuth(async (profile) => {
  currentProfile = profile;
  document.getElementById("user-chip").textContent = profile.nome + (profile.ruoloNome ? " · " + profile.ruoloNome : "");

  // Tornando dalla correzione di una voce nel Diario il periodo arriva
  // nel link: si riapre su quello che si stava guardando, non sul mese
  // corrente.
  const params = new URLSearchParams(location.search);
  const [meseDal, meseAl] = currentMonthRange();
  document.getElementById("dal").value = params.get("dal") || meseDal;
  document.getElementById("al").value = params.get("al") || meseAl;

  if (hasPermission(profile, "diario:leggi_tutti")) {
    document.getElementById("admin-section").classList.remove("hidden");
    document.getElementById("totale-label").textContent = "Le tue ore nel periodo";
    initStatistiche();
  }

  document.getElementById("period-form").addEventListener("submit", (e) => {
    e.preventDefault();
    calcola();
  });

  document.getElementById("personal-dettaglio-btn").addEventListener("click", togglePersonalDettaglio);
  document.getElementById("personal-stampa-btn").addEventListener("click", stampaReportPersonale);

  document.getElementById("preset-7giorni").addEventListener("click", () => {
    const [d, a] = last7DaysRange();
    document.getElementById("dal").value = d;
    document.getElementById("al").value = a;
    calcola();
  });

  document.getElementById("preset-mese-corrente").addEventListener("click", () => {
    const [d, a] = currentMonthRange();
    document.getElementById("dal").value = d;
    document.getElementById("al").value = a;
    calcola();
  });

  document.getElementById("stampa-incassi-btn").addEventListener("click", stampaIncassi);
  document.getElementById("stampa-tutti-btn").addEventListener("click", stampaRiepilogoCompleto);
  document.getElementById("stampa-dettaglio-completo-btn").addEventListener("click", stampaDettaglioCostiCompleto);
  document.getElementById("allievi-search-input").addEventListener("input", filtraERenderAllievi);
  document.getElementById("stampa-lista-allievi-btn").addEventListener("click", stampaListaAllievi);

  await loadDiscipline();
  await loadImpostazioni();
  calcola();
});

document.getElementById("logout-link").addEventListener("click", (e) => {
  e.preventDefault();
  logout();
});
