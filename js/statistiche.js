// ============================================================
// statistiche.js — scheda "Statistiche" del Resoconto: attività del
// team mese per mese, per categoria (tipo attività del Diario), con
// riepilogo per membro. Solo per chi ha diario:leggi_tutti. Conta le
// voci del Diario (approvate o no, come il resto del Resoconto), mai
// importi: quelli restano nel Resoconto.
// Richiede utils.js e resoconto.js già caricati.
// ============================================================

const STAT_MESI = ["Gen", "Feb", "Mar", "Apr", "Mag", "Giu", "Lug", "Ago", "Set", "Ott", "Nov", "Dic"];
const STAT_MAX_COLORI = 7; // le categorie oltre queste finiscono in "Altro"
const STAT_ALTRO = "__altro";
// Contratto di chi ha stipendio fisso, se in Team non è indicato altro.
const STAT_ORE_SETTIMANALI = 42;
const STAT_SETTIMANE_VACANZA = 4;

let statDati = null; // { anno, entries, precedenti, tipiById }
let statRichiesta = 0; // scarta le risposte superate (cambio anno veloce)

function statEl(id) {
  return document.getElementById(id);
}

function statCategoria(e, tipiById) {
  const tipo = e.tipoAttivitaId ? tipiById[e.tipoAttivitaId] : null;
  return String((tipo && tipo.nome) || tipoAttivitaLabelFor(e)).trim();
}

function statMisura() {
  return statEl("stat-misura").value;
}

function statValore(e) {
  return statMisura() === "ore" ? (e.ore || 0) : 1;
}

function statNumero(v) {
  return statMisura() === "ore" ? String(Math.round(v * 10) / 10) : String(v);
}

function statConUnita(v) {
  return statNumero(v) + (statMisura() === "ore" ? "h" : " attività");
}

function statSomma(entries) {
  return entries.reduce((s, e) => s + statValore(e), 0);
}

// Righe × 12 mesi, ordinate per totale decrescente.
function statPivot(entries, chiaveDi, nomeDi) {
  const mappa = new Map();
  entries.forEach(e => {
    const chiave = chiaveDi(e);
    if (!mappa.has(chiave)) mappa.set(chiave, { chiave, nome: nomeDi(e), mesi: new Array(12).fill(0), totale: 0 });
    const riga = mappa.get(chiave);
    const v = statValore(e);
    riga.mesi[Number(e.data.slice(5, 7)) - 1] += v;
    riga.totale += v;
  });
  return [...mappa.values()].sort((a, b) => b.totale - a.totale || a.nome.localeCompare(b.nome, "it"));
}

function statPerMembro(entries) {
  return statPivot(entries, e => e.userId, e => e.userNome || e.userId);
}

function statPerCategoria(entries) {
  const cat = e => statCategoria(e, statDati.tipiById);
  return statPivot(entries, cat, cat);
}

// Il colore segue la categoria, non la sua posizione nel filtro: si
// assegna sulle ore dell'intero anno di tutto il team, così scegliendo
// un membro o una disciplina le categorie non cambiano colore.
function statColori() {
  const ore = {};
  statDati.entries.forEach(e => {
    const c = statCategoria(e, statDati.tipiById);
    ore[c] = (ore[c] || 0) + (e.ore || 0);
  });
  const nomi = Object.keys(ore).sort((a, b) => ore[b] - ore[a] || a.localeCompare(b, "it"));
  return new Map(nomi.slice(0, STAT_MAX_COLORI).map((n, i) => [n, `var(--viz-${i + 1})`]));
}

function statFiltra(entries, { conMembro = true } = {}) {
  const disciplina = statEl("stat-disciplina").value;
  const membro = statEl("stat-membro").value;
  return entries.filter(e =>
    (!disciplina || e.disciplina === disciplina) &&
    (!conMembro || !membro || e.userId === membro));
}

function statOpzioni(select, opzioni, tutti) {
  const scelto = select.value;
  select.innerHTML = `<option value="">${tutti}</option>` +
    opzioni.map(([v, l]) => `<option value="${escapeHtml(v)}">${escapeHtml(l)}</option>`).join("");
  if (opzioni.some(([v]) => v === scelto)) select.value = scelto;
}

async function statCarica() {
  const anno = Number(statEl("stat-anno").value);
  const richiesta = ++statRichiesta;
  const errorEl = statEl("stat-error");
  errorEl.innerHTML = "";
  statEl("stat-contenuto").classList.add("hidden");
  statEl("stat-caricamento").classList.remove("hidden");

  try {
    const [diarioSnap, tipiSnap, usersSnap] = await Promise.all([
      db.collection("diario").where("data", ">=", `${anno - 1}-01-01`).where("data", "<=", `${anno}-12-31`).get(),
      db.collection("tipiAttivita").get(),
      db.collection("users").get()
    ]);
    if (richiesta !== statRichiesta) return;

    const tipiById = {};
    tipiSnap.docs.forEach(d => { tipiById[d.id] = d.data(); });
    const tutte = diarioSnap.docs.map(d => d.data());

    statDati = {
      anno,
      tipiById,
      fissi: usersSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(u => u.stipendioFisso && u.attivo !== false),
      entries: tutte.filter(e => e.data.startsWith(anno + "-")),
      precedenti: tutte.filter(e => e.data.startsWith((anno - 1) + "-"))
    };

    const discipline = [...new Set(statDati.entries.map(e => e.disciplina).filter(Boolean))]
      .map(id => [id, disciplinaLabel(id)]).sort((a, b) => a[1].localeCompare(b[1], "it"));
    statOpzioni(statEl("stat-disciplina"), discipline, "Tutte");
    const membri = [...new Map(statDati.entries.map(e => [e.userId, e.userNome || e.userId]))]
      .sort((a, b) => a[1].localeCompare(b[1], "it"));
    statOpzioni(statEl("stat-membro"), membri, "Tutto il team");

    statEl("stat-contenuto").classList.remove("hidden");
    statRender();
  } catch (err) {
    if (richiesta === statRichiesta) showError(errorEl, "Errore nel caricamento: " + err.message);
  } finally {
    if (richiesta === statRichiesta) statEl("stat-caricamento").classList.add("hidden");
  }
}

function statRender() {
  const entries = statFiltra(statDati.entries);
  const categorie = statPerCategoria(entries);
  const membro = statEl("stat-membro");
  statEl("stat-ambito").textContent = membro.value ? membro.options[membro.selectedIndex].text : "Tutto il team";

  statRenderRiquadri(entries, categorie);
  statRenderOccupazione();
  statRenderGrafico(entries);
  statEl("stat-categorie").innerHTML = statTabellaMesi("Categoria", categorie);
  statRenderMatrice();
  statEl("stat-riepilogo").innerHTML = statTabellaRiepilogo(statPerMembro(entries), categorie, entries);
}

function statRenderRiquadri(entries, categorie) {
  // Per l'anno in corso il confronto si ferma a oggi in entrambi gli
  // anni: un anno intero contro uno a metà direbbe sempre "in calo".
  const oggi = toISO(new Date());
  const inCorso = statDati.anno === Number(oggi.slice(0, 4));
  const finoA = e => !inCorso || e.data.slice(5) <= oggi.slice(5);
  const ora = statSomma(entries.filter(finoA));
  const prima = statSomma(statFiltra(statDati.precedenti).filter(finoA));

  let confronto = "—";
  if (prima > 0) {
    const delta = Math.round((ora - prima) / prima * 100);
    confronto = (delta > 0 ? "+" : "") + delta + "%";
  }

  const riquadro = (titolo, valore, nota) => `
    <div class="stat-riquadro">
      <div class="stat-riquadro-titolo">${titolo}</div>
      <div class="stat-riquadro-valore">${escapeHtml(valore)}</div>
      <div class="stat-riquadro-nota">${escapeHtml(nota)}</div>
    </div>`;

  statEl("stat-riquadri").innerHTML =
    riquadro(statMisura() === "ore" ? "Ore " + statDati.anno : "Attività " + statDati.anno, statNumero(statSomma(entries)), "voci del Diario: " + entries.length) +
    riquadro("Rispetto al " + (statDati.anno - 1), confronto, prima > 0 ? (inCorso ? "stesso periodo, fino a oggi" : "anno intero") : "nessun dato da confrontare") +
    riquadro("Membri attivi", String(new Set(entries.map(e => e.userId)).size), "con almeno una voce") +
    riquadro("Categoria principale", categorie.length ? categorie[0].nome : "—", categorie.length ? statConUnita(categorie[0].totale) : "");
}

// Ore dovute e registrate, mese per mese, di chi ha un contratto fisso.
// Dovute: un quinto delle ore settimanali per ogni giorno lun–ven non
// festivo, meno le vacanze distribuite in parti uguali sull'anno (il
// Diario non dice quando sono state prese). Si conta fino a oggi, e
// dall'inizio del contratto se indicato.
function statOccupazione(utente) {
  const anno = statDati.anno;
  const oreSettimanali = utente.oreSettimanali || STAT_ORE_SETTIMANALI;
  const settimaneVacanza = utente.settimaneVacanza != null ? utente.settimaneVacanza : STAT_SETTIMANE_VACANZA;
  const inizio = [utente.inizioContratto || "", anno + "-01-01"].sort()[1];
  const fine = [toISO(new Date()), anno + "-12-31"].sort()[0];
  const giorniAnno = (Date.UTC(anno + 1, 0, 1) - Date.UTC(anno, 0, 1)) / 86400000;
  const vacanzaAlGiorno = settimaneVacanza * oreSettimanali / giorniAnno;
  const festivi = new Set(IMPOSTAZIONI.festivi || []);

  const mesi = STAT_MESI.map(nome => ({ nome, dovute: 0, registrate: 0, nelPeriodo: false }));
  for (let g = new Date(anno, 0, 1); g.getFullYear() === anno; g.setDate(g.getDate() + 1)) {
    const data = toISO(g);
    if (data < inizio || data > fine) continue;
    const mese = mesi[g.getMonth()];
    const lavorativo = g.getDay() !== 0 && g.getDay() !== 6 && !festivi.has(data);
    mese.nelPeriodo = true;
    mese.dovute += (lavorativo ? oreSettimanali / 5 : 0) - vacanzaAlGiorno;
  }

  const voci = statDati.entries.filter(e => e.userId === utente.id);
  voci.forEach(e => {
    if (e.data >= inizio && e.data <= fine) mesi[Number(e.data.slice(5, 7)) - 1].registrate += (e.ore || 0);
  });

  const attivi = mesi.filter(m => m.nelPeriodo);
  return {
    nome: utente.nome || utente.id,
    oreSettimanali,
    settimaneVacanza,
    inizio,
    fine,
    inizioIndicato: !!utente.inizioContratto,
    primaVoce: voci.map(e => e.data).sort()[0],
    festivi: [...festivi].filter(d => d >= inizio && d <= fine).length,
    mesi: attivi,
    dovute: attivi.reduce((s, m) => s + m.dovute, 0),
    registrate: attivi.reduce((s, m) => s + m.registrate, 0)
  };
}

function statPercentuale(registrate, dovute) {
  return dovute > 0 ? Math.round(registrate / dovute * 100) + "%" : "—";
}

function statOccupazioneHtml(o) {
  const ore = v => String(Math.round(v * 10) / 10);
  const riga = (nome, dovute, registrate, tag) => {
    const diff = Math.round((registrate - dovute) * 10) / 10;
    return `<tr><td><${tag}>${nome}</${tag}></td><td>${ore(dovute)}</td><td>${ore(registrate)}</td><td>${diff > 0 ? "+" : ""}${diff}</td><td><strong>${statPercentuale(registrate, dovute)}</strong></td></tr>`;
  };
  return `
    <table class="app-table stat-tabella">
      <thead><tr><th>Mese</th><th>Ore dovute</th><th>Ore registrate</th><th>Differenza</th><th>Occupazione</th></tr></thead>
      <tbody>${o.mesi.map(m => riga(m.nome, m.dovute, m.registrate, "span")).join("")}</tbody>
      <tfoot>${riga("Totale", o.dovute, o.registrate, "strong")}</tfoot>
    </table>`;
}

function statOccupazioneNota(o) {
  return `${o.oreSettimanali} ore a settimana, ${o.settimaneVacanza} settimane di vacanza all'anno, dal ${formatDataBreve(o.inizio)} al ${formatDataBreve(o.fine)}, giorni festivi nel periodo: ${o.festivi}.`;
}

// Chi ha lo stipendio fisso, con tutte le sue ore: il filtro disciplina
// non si applica, il grado di occupazione vale sul totale.
function statOccupazioni() {
  const membro = statEl("stat-membro").value;
  const scelti = statDati.fissi.filter(u => u.id === membro);
  return (scelti.length ? scelti : statDati.fissi).map(statOccupazione).filter(o => o.mesi.length);
}

function statRenderOccupazione() {
  const lista = statOccupazioni();
  statEl("stat-occupazione-sezione").classList.toggle("hidden", !lista.length);
  statEl("stat-occupazione").innerHTML = lista.map(o => `
    <div class="stat-riquadro stat-occupazione-testa">
      <div class="stat-riquadro-titolo">${escapeHtml(o.nome)}</div>
      <div class="stat-riquadro-valore">${statPercentuale(o.registrate, o.dovute)}</div>
      <div class="stat-riquadro-nota">${Math.round(o.registrate)} ore registrate su ${Math.round(o.dovute)} dovute</div>
      <div class="stat-misuratore"><div style="width:${o.dovute > 0 ? Math.min(100, o.registrate / o.dovute * 100) : 0}%;"></div></div>
      <div class="stat-riquadro-nota">${statOccupazioneNota(o)}</div>
      ${!o.inizioIndicato && o.primaVoce && o.primaVoce.slice(5, 7) !== "01" ? `<div class="error-msg">La prima voce dell'anno è del ${formatDataBreve(o.primaVoce)}: se il contratto è iniziato dopo il 1° gennaio, indica la data in Team.</div>` : ""}
    </div>
    <div class="stat-scorri">${statOccupazioneHtml(o)}</div>
  `).join("");
}

// Barre mensili impilate per categoria, in HTML puro.
function statRenderGrafico(entries) {
  const colori = statColori();
  const serie = statPivot(entries,
    e => { const c = statCategoria(e, statDati.tipiById); return colori.has(c) ? c : STAT_ALTRO; },
    e => { const c = statCategoria(e, statDati.tipiById); return colori.has(c) ? c : "Altro"; });
  // Ordine fisso (quello dei colori), "Altro" in cima.
  const ordine = [...colori.keys(), STAT_ALTRO];
  serie.sort((a, b) => ordine.indexOf(a.chiave) - ordine.indexOf(b.chiave));
  const colore = s => colori.get(s.chiave) || "var(--viz-altro)";

  const totali = STAT_MESI.map((_, m) => serie.reduce((s, r) => s + r.mesi[m], 0));
  const massimo = Math.max(...totali);

  if (!massimo) {
    statEl("stat-grafico").innerHTML = `<div class="empty-state"><div class="display">Nessuna voce</div></div>`;
    return;
  }

  statEl("stat-grafico").innerHTML = `
    <div class="stat-barre">
      ${STAT_MESI.map((mese, m) => `
        <div class="stat-colonna">
          <div class="stat-area">
            <div class="stat-totale">${totali[m] ? statNumero(totali[m]) : ""}</div>
            <div class="stat-pila" style="height:${totali[m] / massimo * 100}%;">
              ${serie.filter(r => r.mesi[m] > 0).map(r => `
                <div class="stat-segmento" tabindex="0" style="flex:${r.mesi[m]} 1 0;background:${colore(r)};"
                  data-tip="${escapeHtml(`${mese} · ${r.nome}: ${statConUnita(r.mesi[m])}`)}"></div>
              `).join("")}
            </div>
          </div>
          <div class="stat-mese">${mese}</div>
        </div>
      `).join("")}
    </div>
    <div class="stat-legenda">
      ${serie.map(r => `<span><i style="background:${colore(r)};"></i>${escapeHtml(r.nome)}</span>`).join("")}
    </div>
    <div class="stat-tip" id="stat-tip">Tocca o passa sopra un colore per il dettaglio.</div>
  `;

  statEl("stat-grafico").querySelectorAll(".stat-segmento").forEach(seg => {
    const mostra = () => { statEl("stat-tip").textContent = seg.dataset.tip; };
    seg.title = seg.dataset.tip;
    ["mouseenter", "focus", "click"].forEach(ev => seg.addEventListener(ev, mostra));
  });
}

function statTabellaMesi(intestazione, righe) {
  if (!righe.length) return `<div class="empty-state"><div class="display">Nessuna voce</div></div>`;
  const cella = v => (v ? statNumero(v) : "—");
  const totaliMese = STAT_MESI.map((_, m) => righe.reduce((s, r) => s + r.mesi[m], 0));
  return `
    <table class="app-table stat-tabella">
      <thead><tr><th>${intestazione}</th>${STAT_MESI.map(m => `<th>${m}</th>`).join("")}<th>Totale</th></tr></thead>
      <tbody>
        ${righe.map(r => `<tr><td>${escapeHtml(r.nome)}</td>${r.mesi.map(v => `<td>${cella(v)}</td>`).join("")}<td><strong>${cella(r.totale)}</strong></td></tr>`).join("")}
      </tbody>
      <tfoot><tr><td><strong>Totale</strong></td>${totaliMese.map(v => `<td><strong>${cella(v)}</strong></td>`).join("")}<td><strong>${cella(righe.reduce((s, r) => s + r.totale, 0))}</strong></td></tr></tfoot>
    </table>`;
}

// Membri × mesi: più intenso il fondo, più alto il valore. Segue
// disciplina e misura ma non il filtro membro, perché serve a
// confrontare le persone e a sceglierne una.
function statRenderMatrice() {
  const righe = statPerMembro(statFiltra(statDati.entries, { conMembro: false }));
  const el = statEl("stat-matrice");
  if (!righe.length) {
    el.innerHTML = `<div class="empty-state"><div class="display">Nessuna voce</div></div>`;
    return;
  }
  const massimo = Math.max(...righe.flatMap(r => r.mesi));
  const scelto = statEl("stat-membro").value;

  el.innerHTML = `
    <table class="app-table stat-tabella">
      <thead><tr><th>Membro</th>${STAT_MESI.map(m => `<th>${m}</th>`).join("")}<th>Totale</th></tr></thead>
      <tbody>
        ${righe.map(r => `
          <tr>
            <td><button type="button" class="stat-nome" data-uid="${escapeHtml(r.chiave)}" aria-pressed="${r.chiave === scelto}">${escapeHtml(r.nome)}</button></td>
            ${r.mesi.map(v => v
              ? `<td style="background:color-mix(in srgb, var(--viz-1) ${Math.round(12 + v / massimo * 48)}%, transparent);">${statNumero(v)}</td>`
              : "<td>—</td>").join("")}
            <td><strong>${statNumero(r.totale)}</strong></td>
          </tr>
        `).join("")}
      </tbody>
    </table>`;

  el.querySelectorAll(".stat-nome").forEach(btn => {
    btn.addEventListener("click", () => {
      const select = statEl("stat-membro");
      select.value = select.value === btn.dataset.uid ? "" : btn.dataset.uid;
      statRender();
    });
  });
}

// Membri × categorie sull'intero anno.
function statTabellaRiepilogo(membri, categorie, entries) {
  if (!membri.length) return `<div class="empty-state"><div class="display">Nessuna voce</div></div>`;
  const valori = {};
  entries.forEach(e => {
    const k = e.userId + "|" + statCategoria(e, statDati.tipiById);
    valori[k] = (valori[k] || 0) + statValore(e);
  });
  const cella = v => (v ? statNumero(v) : "—");
  return `
    <table class="app-table stat-tabella">
      <thead><tr><th>Membro</th>${categorie.map(c => `<th>${escapeHtml(c.nome)}</th>`).join("")}<th>Totale</th></tr></thead>
      <tbody>
        ${membri.map(m => `<tr><td>${escapeHtml(m.nome)}</td>${categorie.map(c => `<td>${cella(valori[m.chiave + "|" + c.chiave])}</td>`).join("")}<td><strong>${cella(m.totale)}</strong></td></tr>`).join("")}
      </tbody>
      <tfoot><tr><td><strong>Totale</strong></td>${categorie.map(c => `<td><strong>${cella(c.totale)}</strong></td>`).join("")}<td><strong>${cella(statSomma(entries))}</strong></td></tr></tfoot>
    </table>`;
}

// Un blocco per membro con le sue categorie mese per mese: è la base
// sia della stampa sia del file Excel.
function statDettaglioMembri() {
  const entries = statFiltra(statDati.entries);
  return statPerMembro(entries).map(m => ({
    ...m,
    categorie: statPerCategoria(entries.filter(e => e.userId === m.chiave))
  }));
}

function statSottotitolo() {
  const disciplina = statEl("stat-disciplina").value;
  return [
    "Anno " + statDati.anno,
    disciplina ? disciplinaLabel(disciplina) : "tutte le discipline",
    statMisura() === "ore" ? "valori in ore" : "numero di attività"
  ].join(" · ");
}

function statStampa() {
  if (!statDati) return;
  const entries = statFiltra(statDati.entries);
  const html = `
    <div class="stat-stampa">
      <h1>Statistiche attività del team</h1>
      <p>${escapeHtml(statSottotitolo())}</p>
      ${statOccupazioni().map(o => `<h2>Occupazione — ${escapeHtml(o.nome)}</h2><p>${statOccupazioneNota(o)}</p>${statOccupazioneHtml(o)}`).join("")}
      <h2>Riepilogo per membro e categoria</h2>
      ${statTabellaRiepilogo(statPerMembro(entries), statPerCategoria(entries), entries)}
      ${statDettaglioMembri().map(m => `<h2>${escapeHtml(m.nome)}</h2>${statTabellaMesi("Categoria", m.categorie)}`).join("")}
    </div>`;
  // Su carta servono le tabelle semplici del resto delle stampe: le
  // classi per lo schermo porterebbero i colori del tema scuro sul bianco.
  statEl("print-area").innerHTML = html.replace(/ class="app-table stat-tabella"/g, "");
  window.print();
}

// CSV con ";" e virgola decimale: Excel in italiano/svizzero lo apre
// già in colonne. L'apostrofo davanti a = + - @ evita che un nome venga
// eseguito come formula.
function statCsv() {
  if (!statDati) return;
  const testo = v => {
    const s = String(v);
    return `"${(/^[=+\-@]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
  };
  const numero = v => String(Math.round(v * 100) / 100).replace(".", ",");
  const righe = [["Membro", "Categoria", ...STAT_MESI, "Totale"].map(testo)];
  statDettaglioMembri().forEach(m => {
    m.categorie.forEach(c => righe.push([testo(m.nome), testo(c.nome), ...c.mesi.map(numero), numero(c.totale)]));
  });
  const blob = new Blob(["﻿" + righe.map(r => r.join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `statistiche-${statDati.anno}-${statMisura()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function statMostraScheda(nome) {
  statEl("resoconto-view").classList.toggle("hidden", nome !== "resoconto");
  statEl("statistiche-view").classList.toggle("hidden", nome !== "statistiche");
  document.querySelectorAll("#schede-resoconto button").forEach(b => {
    b.setAttribute("aria-pressed", String(b.dataset.scheda === nome));
  });
  // Ricaricate a ogni apertura: nel frattempo il Diario può essere cambiato.
  if (nome === "statistiche") statCarica();
}

function initStatistiche() {
  const annoCorrente = new Date().getFullYear();
  statEl("stat-anno").innerHTML = [0, 1, 2, 3]
    .map(i => `<option value="${annoCorrente - i}">${annoCorrente - i}</option>`).join("");

  statEl("schede-resoconto").classList.remove("hidden");
  document.querySelectorAll("#schede-resoconto button").forEach(b => {
    b.addEventListener("click", () => statMostraScheda(b.dataset.scheda));
  });
  statEl("stat-anno").addEventListener("change", statCarica);
  ["stat-disciplina", "stat-membro", "stat-misura"].forEach(id => {
    statEl(id).addEventListener("change", () => { if (statDati) statRender(); });
  });
  statEl("stat-stampa-btn").addEventListener("click", statStampa);
  statEl("stat-csv-btn").addEventListener("click", statCsv);
}
