// ============================================================
// prezzi.js — "Prezzo al cliente": quale riga del listino di un maestro
// (users.prezziCliente) vale per una voce diario, e quanto fa. Usato da
// Diario (proposta), Resoconto (voci senza prezzo salvato) e Team, così
// la regola è scritta una volta sola. Richiede utils.js.
//
// Riga: { disciplina, tipoAttivitaId, periodoInizio, periodoFine,
//   tipoGiorno ("feriale" | "domenica_festivo"), oraDalle, oraAlle,
//   durataMinuti, personeDa, personeA, unita ("ora" | "lezione" |
//   "pezzo"), prezzo }. Un campo vuoto vale per tutti i casi.
// ============================================================

const UNITA_PREZZO = [
  { id: "ora", label: "all'ora" },
  { id: "lezione", label: "a lezione" },
  { id: "pezzo", label: "al pezzo" }
];

function unitaPrezzoLabel(id) {
  return (UNITA_PREZZO.find(u => u.id === id) || {}).label || id;
}

// Persone della lezione: il numero scritto nel diario, altrimenti quanti
// allievi ha la voce. null = non si sa, e non si indovina.
function personeVoce(voce) {
  if (voce.nrPersone > 0) return voce.nrPersone;
  if (Array.isArray(voce.allievoIds) && voce.allievoIds.length) return voce.allievoIds.length;
  return voce.allievoId ? 1 : null;
}

// Pezzi di una voce. Quelle registrate prima del campo Quantità hanno solo
// le ore: si conta un pezzo ogni 30 minuti (almeno uno).
function quantitaVoce(voce) {
  if (voce.quantita != null) return voce.quantita;
  return voce.ore > 0 ? Math.max(1, Math.round(voce.ore * 2)) : 0;
}

function durataVoceMinuti(voce) {
  if (voce.oraInizio && voce.oraFine) return Math.round(calcOre(voce.oraInizio, voce.oraFine) * 60);
  return voce.ore ? Math.round(voce.ore * 60) : null;
}

function rigaPrezzoValida(r, voce) {
  if (r.disciplina !== voce.disciplina || r.tipoAttivitaId !== voce.tipoAttivitaId) return false;
  if (r.periodoInizio && voce.data < r.periodoInizio) return false;
  if (r.periodoFine && voce.data > r.periodoFine) return false;
  if (r.tipoGiorno && r.tipoGiorno !== (isDomenicaOFestivo(voce.data) ? "domenica_festivo" : "feriale")) return false;
  // La fascia si decide sull'ora di inizio; "alle" è escluso, così
  // 08:00–17:00 e 17:00–23:00 non si sovrappongono.
  if (r.oraDalle && !(voce.oraInizio && voce.oraInizio >= r.oraDalle)) return false;
  if (r.oraAlle && !(voce.oraInizio && voce.oraInizio < r.oraAlle)) return false;
  if (r.durataMinuti && durataVoceMinuti(voce) !== r.durataMinuti) return false;
  if (r.personeDa || r.personeA) {
    const persone = personeVoce(voce);
    if (persone == null) return false;
    if (r.personeDa && persone < r.personeDa) return false;
    if (r.personeA && persone > r.personeA) return false;
  }
  return true;
}

// Tra più righe valide vince la più dettagliata; a parità, il periodo
// iniziato più di recente.
function trovaRigaPrezzo(listino, voce) {
  const dettaglio = r => [r.periodoInizio || r.periodoFine, r.tipoGiorno, r.oraDalle || r.oraAlle,
    r.durataMinuti, r.personeDa || r.personeA].filter(Boolean).length;
  return (listino || [])
    .filter(r => rigaPrezzoValida(r, voce))
    .sort((a, b) => dettaglio(b) - dettaglio(a) || (b.periodoInizio || "").localeCompare(a.periodoInizio || ""))[0] || null;
}

// Totale della voce secondo il listino, o null se non si può calcolare.
function prezzoDaListino(listino, voce) {
  const r = trovaRigaPrezzo(listino, voce);
  if (!r) return null;
  let fattore = 1;
  if (r.unita === "ora") fattore = voce.ore || 0;
  if (r.unita === "pezzo") fattore = quantitaVoce(voce);
  if (!fattore) return null;
  return Math.round(r.prezzo * fattore * 100) / 100;
}

// "MM-GG" di inizio estate e inverno (impostazioni/generale), ripetuti
// ogni anno. null se le stagioni non sono configurate.
function stagioneDi(dataIso) {
  const estate = IMPOSTAZIONI.inizioEstate;
  const inverno = IMPOSTAZIONI.inizioInverno;
  if (!estate || !inverno) return null;
  const md = dataIso.slice(5);
  const inEstate = estate < inverno ? (md >= estate && md < inverno) : (md >= estate || md < inverno);
  return inEstate ? "estate" : "inverno";
}
