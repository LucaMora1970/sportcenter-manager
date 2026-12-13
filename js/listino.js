// ============================================================
// listino.js — tutti i prezzi configurati in un unico documento
// stampabile (PDF dalla finestra di stampa del browser). Sola lettura.
// Richiede firebase-config.js, utils.js e auth.js già caricati.
// ============================================================

let datiListino = null;

const chf = v => (v == null || v === "" || isNaN(v)) ? "—" : "CHF " + Number(v).toFixed(2);
const dataCh = d => d ? d.split("-").reverse().join(".") : "";
const periodo = (dal, al) => (dal || al) ? `${dataCh(dal) || "…"} – ${dataCh(al) || "…"}` : "Sempre";
const posizioneTesto = p => p === "interno" ? "Interno" : p === "esterno" ? "Esterno" : "Tutti i campi";
const spento = it => it.attivo === false ? " (disattivato)" : "";

// Una collection che non si riesce a leggere non deve far sparire il resto:
// la sezione lo dice invece di sembrare vuota.
async function leggi(nome) {
  try {
    const snap = await db.collection(nome).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    return { errore: err.message };
  }
}

// righe: array di array di testi (l'escape avviene qui).
function sezione(titolo, intestazioni, fonte, costruisciRighe) {
  let corpo;
  if (fonte && fonte.errore) {
    corpo = `<p>Non leggibile: ${escapeHtml(fonte.errore)}</p>`;
  } else {
    const righe = costruisciRighe(fonte);
    corpo = righe.length === 0 ? "<p>Nessun prezzo configurato.</p>" : `
      <table>
        <thead><tr>${intestazioni.map(h => `<th>${h}</th>`).join("")}</tr></thead>
        <tbody>${righe.map(r => `<tr>${r.map(c => `<td>${escapeHtml(String(c))}</td>`).join("")}</tr>`).join("")}</tbody>
      </table>`;
  }
  return `<h2>${titolo}</h2>${corpo}`;
}

function renderListino() {
  const d = datiListino;
  const lista = x => Array.isArray(x) ? x : [];
  const nomi = Object.fromEntries([
    ...lista(d.categorieSocio), ...lista(d.aziende), { id: "maestro", nome: "Maestro" }
  ].map(c => [c.id, c.nome]));
  const categoria = id => nomi[id] || (id === "esterno" ? "Utenti" : id === "azienda" ? "Azienda partner" : id);
  const ordineDisc = id => { const i = DISCIPLINE.findIndex(x => x.id === id); return i < 0 ? 99 : i; };
  // Ordine per disciplina, poi per il testo della riga.
  const perDisciplina = (arr, chiave) => arr.slice().sort((a, b) =>
    ordineDisc(a.disciplina) - ordineDisc(b.disciplina) || chiave(a).localeCompare(chiave(b), "it", { numeric: true }));
  const tipiNome = Object.fromEntries(lista(d.tipiAttivita).map(t => [t.id, t.nome]));
  const g = d.generale || {};

  let html = `<h1>Listino prezzi</h1><p>Stato al ${new Date().toLocaleDateString("it-CH")}</p>`;

  html += sezione("Tariffe campi (prezzo per l'intero slot)",
    ["Disciplina", "Categoria", "Posizione", "Giorni", "Orario", "Durata", "Prezzo"], d.tariffeCampi,
    arr => perDisciplina(arr, t => categoria(t.categoria) + (t.posizione || "") + (t.oraInizio || "")).map(t => [
      disciplinaLabel(t.disciplina),
      categoria(t.categoria),
      t.disciplina === "padel" ? "—" : posizioneTesto(t.posizione),
      (t.giorniSettimana || []).length ? t.giorniSettimana.map(x => (GIORNI_SETTIMANA.find(y => y.id === x) || {}).label || x).join(", ") : "Tutti",
      t.oraInizio && t.oraFine ? `${t.oraInizio}–${t.oraFine}` : "Tutta la giornata",
      t.durataMinuti ? t.durataMinuti + "'" : "Qualunque",
      chf(t.prezzo)
    ]));

  html += sezione("Forfait stagionali (campo a CHF 0)",
    ["Disciplina", "Posizione", "Periodo", "Categorie incluse"], d.forfaitCampi,
    arr => perDisciplina(arr, f => f.periodoInizio || "").map(f => [
      disciplinaLabel(f.disciplina), posizioneTesto(f.posizione),
      periodo(f.periodoInizio, f.periodoFine), (f.categorie || []).map(categoria).join(", ")
    ]));

  html += sezione("Quote sociali / forfait per categoria",
    ["Categoria", "Età", "Quota"], d.categorieSocio,
    arr => arr.slice().sort((a, b) => (a.ordine ?? 99) - (b.ordine ?? 99)).map(c => [
      c.nome + spento(c),
      c.etaMin == null && c.etaMax == null ? "—" : `${c.etaMin ?? "…"} – ${c.etaMax ?? "…"} anni`,
      chf(c.costoForfait)
    ]));

  html += sezione("Abbonamento fisso (stagione)", ["Utenza", "Prezzo", "Settimane"], d.generale,
    () => [["Socio", chf(g.prezzoAbbonamentoSocio)], ["Esterno", chf(g.prezzoAbbonamentoEsterno)]]
      .map(r => [...r, g.numeroSettimaneAbbonamentoDefault ?? 30]));

  html += sezione("Quote campo (dovute al club dai collaboratori)",
    ["Disciplina", "Tipi attività", "Posizione", "Giorni", "Periodo", "Durata e fascia", "Importo"], d.quoteCampo,
    arr => perDisciplina(arr, q => q.posizione || "").map(q => {
      const ids = q.tipoAttivitaIds?.length ? q.tipoAttivitaIds : (q.tipoAttivitaId ? [q.tipoAttivitaId] : []);
      const padel = q.disciplina === "padel";
      return [
        disciplinaLabel(q.disciplina) + spento(q),
        ids.length ? ids.map(i => tipiNome[i] || "tipo eliminato").join(", ") : "Tutti",
        posizioneTesto(q.posizione),
        q.tipoGiorno === "feriale" ? "Feriali" : q.tipoGiorno ? "Domenica e festivi" : "Tutti",
        periodo(q.periodoInizio, q.periodoFine),
        padel ? `${q.durataMinuti || "—"}' ${q.fasciaOraria === "dopo_17" ? "dopo le 17" : "prima delle 17"}` : "—",
        chf(q.importo) + (padel ? " a lezione" : "/ora")
      ];
    }));

  html += sezione("Tipi attività: campo Prezzo/ora attuale",
    ["Disciplina", "Tipo attività", "Utenza", "Periodo", "CHF/ora"], d.tipiAttivita,
    arr => perDisciplina(arr, t => t.nome || "").flatMap(t => (t.prezzi?.length ? t.prezzi : [null]).map(p => [
      disciplinaLabel(t.disciplina), t.nome + spento(t),
      p ? (p.tipoUtenzaNome || "Tutti") : "—",
      p ? periodo(p.periodoInizio, p.periodoFine) : "—",
      p ? chf(p.prezzoOra) : "Non impostato"
    ])));

  html += sezione("Prezzi al cliente per maestro",
    ["Maestro", "Disciplina", "Prestazione", "Periodo", "Condizioni", "Prezzo"], d.users,
    arr => arr.filter(u => u.attivo !== false)
      .sort((a, b) => (a.nome || "").localeCompare(b.nome || ""))
      .flatMap(u => perDisciplina(u.prezziCliente || [], r => (tipiNome[r.tipoAttivitaId] || "") + (r.oraDalle || "")).map(r => [
        u.nome, disciplinaLabel(r.disciplina), tipiNome[r.tipoAttivitaId] || "tipo eliminato",
        periodo(r.periodoInizio, r.periodoFine),
        [
          r.tipoGiorno === "feriale" ? "feriali" : r.tipoGiorno ? "domenica e festivi" : "",
          r.oraDalle || r.oraAlle ? `ore ${r.oraDalle || "…"}–${r.oraAlle || "…"}` : "",
          r.durataMinuti ? r.durataMinuti + "'" : "",
          r.personeDa || r.personeA ? `${r.personeDa || "…"}–${r.personeA || "…"} persone` : ""
        ].filter(Boolean).join(", ") || "—",
        chf(r.prezzo) + " " + unitaPrezzoLabel(r.unita)
      ])));

  html += sezione("Corsi", ["Disciplina", "Corso", "Periodo", "Prezzo"], d.corsi,
    arr => perDisciplina(arr, c => (c.dal || "") + (c.nome || "")).map(c => [
      disciplinaLabel(c.disciplina), c.nome || "—", periodo(c.dal, c.al),
      listinoCorso(c).length ? listinoCorsoTesto(c) : chf(c.prezzoRichiesto)
    ]));

  html += sezione("Articoli di cassa", ["Articolo", "Prezzo"], d.articoli,
    arr => arr.slice().sort((a, b) => (a.nome || "").localeCompare(b.nome || "")).map(a =>
      [a.nome + spento(a), a.prezzoDefault ? chf(a.prezzoDefault) : "Importo libero"]));

  if (document.getElementById("con-compensi").checked) {
    html += sezione("Compensi orari dei collaboratori",
      ["Collaboratore", "Disciplina", "Periodo", "CHF/ora"], d.users,
      arr => arr.filter(u => u.attivo !== false)
        .sort((a, b) => (a.nome || "").localeCompare(b.nome || ""))
        .flatMap(u => {
          if (u.stipendioFisso) return [[u.nome, "Tutte", "—", "Stipendio fisso"]];
          // Stessi due formati letti dal Resoconto (tariffaOrariaPerData).
          const tariffe = Array.isArray(u.tariffe) ? u.tariffe
            : Object.entries(u.tariffeOrarie || {}).map(([disciplina, importo]) => ({ disciplina, importo }));
          return tariffe.map(t => [u.nome, disciplinaLabel(t.disciplina), periodo(t.periodoInizio, t.periodoFine), chf(t.importo)]);
        }));
  }

  document.getElementById("print-area").innerHTML = html;
}

requireAuth(async (profile) => {
  const area = document.getElementById("print-area");
  if (!hasPermission(profile, "config:gestisci")) {
    area.textContent = "Pagina riservata a chi gestisce la configurazione.";
    return;
  }
  await loadDiscipline();
  const nomi = ["tariffeCampi", "forfaitCampi", "categorieSocio", "aziende", "quoteCampo", "tipiAttivita", "corsi", "articoli", "users"];
  const risultati = await Promise.all(nomi.map(leggi));
  datiListino = Object.fromEntries(nomi.map((n, i) => [n, risultati[i]]));
  try {
    const doc = await db.collection("impostazioni").doc("generale").get();
    datiListino.generale = doc.exists ? doc.data() : {};
  } catch (err) {
    datiListino.generale = { errore: err.message };
  }
  renderListino();
  const btn = document.getElementById("stampa-btn");
  btn.disabled = false;
  btn.addEventListener("click", () => window.print());
  document.getElementById("con-compensi").addEventListener("change", renderListino);
});
