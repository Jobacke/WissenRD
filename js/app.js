// Wissen RD – Hauptlogik
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.4/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
  setPersistence, browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/10.12.4/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, writeBatch, serverTimestamp, increment
} from "https://www.gstatic.com/firebasejs/10.12.4/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { BEREICHE } from "./bereiche.js";
import {
  norm, schluesselFuer, slugFuer, markdownFuer, vorlesetextFuer, htmlAusText, suche, funkListe
} from "./text.js";

const VERSION = `Version ${self.APP_VERSION}`;
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

const $ = s => document.querySelector(s);
const inhalt = $("#inhalt");
const st = { user: null, eintraege: [], geladen: false, datenversion: 0, abmelden: [],
  reihenfolge: lokaleReihenfolge(), anordnen: false };   // anordnen = gerade wird eine Kachel gezogen

// ---------------- Reihenfolge der Bereiche (frei anordnbar, in meta/einstellungen gespeichert) ----------------
function lokaleReihenfolge() {
  try { return JSON.parse(localStorage.getItem("wrd-reihenfolge")) || []; } catch { return []; }
}
function bereicheSortiert(reihenfolge = st.reihenfolge) {
  const alle = Object.keys(BEREICHE);
  const ord = [...reihenfolge.filter(k => alle.includes(k)), ...alle.filter(k => !reihenfolge.includes(k))];
  return ord.map(k => [k, BEREICHE[k]]);
}

const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function hinweis(text, fehler = false) {
  const t = $("#toast");
  t.textContent = text;
  t.className = "toast sichtbar" + (fehler ? " fehler" : "");
  clearTimeout(hinweis._t);
  hinweis._t = setTimeout(() => (t.className = "toast"), 3500);
}

// ---------------- Start & Anmeldung ----------------
const checkWissenUpdate = async () => {
  const applyReload = async () => {
    try {
      if ("caches" in window) {
        const ks = await caches.keys();
        await Promise.all(ks.map(k => caches.delete(k)));
      }
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.update().catch(() => {})));
      }
    } catch {}
    const u = new URL(location.href);
    u.searchParams.set("_r", String(Date.now()));
    location.replace(u.toString());
  };
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const d = await res.json();
    const remoteVer = d && typeof d.version === "string" ? d.version.trim() : "";
    const remoteBuild = d && d.build ? Number(d.build) : null;
    if ((remoteVer && remoteVer !== String(self.APP_VERSION)) || (remoteBuild && remoteBuild > Number(self.APP_BUILD))) {
      hinweis(`Neue Version v${remoteVer || self.APP_VERSION} gefunden – wird geladen…`);
      setTimeout(applyReload, 500);
    } else {
      hinweis(`✓ Wissen RD v${self.APP_VERSION} ist aktuell!`);
    }
  } catch {
    hinweis(`Installiert: v${self.APP_VERSION} (Update-Check offline nicht möglich)`);
  }
};
const verBadge = $("#version-badge");
if (verBadge) {
  verBadge.textContent = `v${self.APP_VERSION}`;
  verBadge.addEventListener("click", checkWissenUpdate);
}
const verEl = $("#version");
if (verEl) {
  verEl.textContent = `v${self.APP_VERSION}`;
  verEl.style.cursor = "pointer";
  verEl.title = "Tippen zum Prüfen & Laden neuer Versionen";
  verEl.addEventListener("click", checkWissenUpdate);
}

function passwortSchutzAn() {
  return localStorage.getItem("wrd-passwort-schutz") === "an";
}

const LOKALE_DATEIEN = [
  "daten/aelrd-bayern-import.json",
  "daten/abkuerzungen-import.json",
  "daten/ergaenzungen-import.json",
  "daten/kliniken-muenchen-import.json",
  "daten/leitstellen-import.json",
  "daten/symptome-import.json"
];

async function ladeLokaleDatenbank() {
  try {
    const gespeicherteEdits = JSON.parse(localStorage.getItem("wrd-lokale-edits") || "{}");
    let map = new Map();
    const cacheRaw = localStorage.getItem("wrd-eintraege-cache");
    if (cacheRaw) {
      const parsed = JSON.parse(cacheRaw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        parsed.forEach(e => map.set(e.id, e));
      }
    }
    if (map.size === 0) {
      const antworten = await Promise.all(
        LOKALE_DATEIEN.map(u => fetch(u).then(r => r.ok ? r.json() : { eintraege: [] }).catch(() => ({ eintraege: [] })))
      );
      for (const paket of antworten) {
        const liste = Array.isArray(paket) ? paket : (paket.eintraege || []);
        for (const roh of liste) {
          const daten = bereinigt(roh);
          const id = roh.id || slugFuer(daten);
          daten.id = id;
          daten.schluessel = roh.schluessel || schluesselFuer(daten);
          daten.markdown = roh.markdown || markdownFuer(daten);
          daten.vorlesen = roh.vorlesen || vorlesetextFuer(daten);
          map.set(id, daten);
        }
      }
    }
    for (const [id, ed] of Object.entries(gespeicherteEdits)) {
      map.set(id, ed);
    }
    st.eintraege = [...map.values()].sort((a, b) => a.titel.localeCompare(b.titel, "de"));
    st.geladen = true;
    st.datenversion = st.datenversion || st.eintraege.length;
    zeigeStand();
    starteIlsWache();
    route();
  } catch (e) {
    console.error("Lokales Laden fehlgeschlagen:", e);
  }
}

// ?q=ACS aus dem Kurzbefehl → Suche
const startParam = new URLSearchParams(location.search).get("q");
if (startParam) {
  history.replaceState(null, "", location.pathname + "#/suche/" + encodeURIComponent(startParam));
}

setPersistence(auth, browserLocalPersistence).catch(() => {});
onAuthStateChanged(auth, async user => {
  st.abmelden.forEach(f => f());
  st.abmelden = [];
  if (!user) {
    if (passwortSchutzAn() || st.forceLogin) {
      st.user = null;
      document.body.classList.remove("angemeldet");
      st.eintraege = [];
      st.geladen = false;
      stoppeIlsWache();
      zeigeLogin();
      return;
    }
    st.user = { email: "backhaus.johannes@gmail.com", displayName: "Johannes", localMode: true };
    document.body.classList.add("angemeldet");
    await ladeLokaleDatenbank();
    return;
  }
  st.forceLogin = false;
  st.user = user;
  document.body.classList.toggle("angemeldet", !!user);
  st.syncGeprueft = false;
  setTimeout(() => { st.syncGeprueft = true; zeigeStand(); }, 4000);
  st.abmelden.push(onSnapshot(collection(db, "eintraege"), { includeMetadataChanges: true }, snap => {
    // Offline-Status: Daten liegen dauerhaft im Gerätespeicher (persistentLocalCache)
    st.ausCache = snap.metadata.fromCache;
    if (!snap.metadata.fromCache) merkeSync();
    zeigeStand();
    if (st.geladen && snap.docChanges().length === 0) return; // nur Statuswechsel, nichts neu zeichnen
    st.eintraege = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => a.titel.localeCompare(b.titel, "de"));
    try { localStorage.setItem("wrd-eintraege-cache", JSON.stringify(st.eintraege)); } catch { /* egal */ }
    const ersterLauf = !st.geladen;
    st.geladen = true;
    if (ersterLauf) starteIlsWache();
    // Formulare nicht durch Live-Updates überschreiben
    if (ersterLauf || !/^#\/(neu|bearbeiten|einstellungen)/.test(location.hash)) route();
  }, err => hinweis("Laden fehlgeschlagen: " + err.message, true)));
  st.abmelden.push(onSnapshot(doc(db, "meta", "einstellungen"), d => {
    const r = d.exists() ? d.data().bereichReihenfolge || [] : [];
    if (JSON.stringify(r) === JSON.stringify(st.reihenfolge)) return;
    st.reihenfolge = r;
    try { localStorage.setItem("wrd-reihenfolge", JSON.stringify(r)); } catch { /* egal */ }
    if (st.geladen && !st.anordnen) route();
  }, () => {}));
  st.abmelden.push(onSnapshot(doc(db, "meta", "stand"), d => {
    st.datenversion = d.exists() ? d.data().datenversion || 0 : 0;
    zeigeStand();
  }));
});

// ---------------- Offline-Anzeige ----------------
function merkeSync() {
  try { localStorage.setItem("wrd-sync", new Date().toISOString()); } catch { /* egal */ }
}
function letzterSync() {
  try {
    const v = localStorage.getItem("wrd-sync");
    return v ? new Date(v).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  } catch { return ""; }
}
function zeigeStand() {
  const el = $("#datenstand");
  if (!el) return;
  const offline = !navigator.onLine || (st.ausCache && st.syncGeprueft);
  let t = "Daten #" + st.datenversion;
  if (offline) {
    const s = letzterSync();
    t += " · offline" + (s ? " (Stand " + s + ")" : "");
  }
  el.textContent = t;
  el.classList.toggle("offline", offline);
}
window.addEventListener("online", zeigeStand);
window.addEventListener("offline", zeigeStand);

function zeigeLogin() {
  inhalt.innerHTML = `
    <section class="karte login">
      <h2>Anmelden</h2>
      <p class="leise">Die Wissensdatenbank ist nur für dich zugänglich.</p>
      <label>E-Mail<input id="l-mail" type="email" autocomplete="username"></label>
      <label>Passwort<input id="l-pw" type="password" autocomplete="current-password"></label>
      <button id="l-go" class="primaer">Anmelden</button>
      <button id="l-skip" class="link" style="margin-top:8px">Ohne Passwort direkt starten</button>
      <button id="l-reset" class="link">Passwort vergessen?</button>
    </section>`;
  $("#l-go").onclick = async () => {
    try { await signInWithEmailAndPassword(auth, $("#l-mail").value.trim(), $("#l-pw").value); }
    catch (e) { hinweis("Anmeldung fehlgeschlagen", true); }
  };
  $("#l-skip").onclick = async () => {
    st.forceLogin = false;
    localStorage.setItem("wrd-passwort-schutz", "aus");
    st.user = { email: "backhaus.johannes@gmail.com", displayName: "Johannes", localMode: true };
    document.body.classList.add("angemeldet");
    await ladeLokaleDatenbank();
  };
  $("#l-pw").onkeydown = ev => { if (ev.key === "Enter") $("#l-go").click(); };
  $("#l-reset").onclick = async () => {
    const m = $("#l-mail").value.trim();
    if (!m) return hinweis("Bitte zuerst E-Mail eintragen", true);
    await sendPasswordResetEmail(auth, m).catch(() => {});
    hinweis("Falls die Adresse existiert, kommt eine E-Mail.");
  };
}

// ---------------- Routing ----------------
window.addEventListener("hashchange", () => { stoppeVorlesen(); route(); });
function route() {
  if (!st.user) return;
  const h = decodeURIComponent(location.hash.slice(1) || "/");
  const [, teil, rest = ""] = h.split("/");
  const sucheFeld = $("#suche");
  if (teil !== "suche" && document.activeElement !== sucheFeld) sucheFeld.value = "";
  setzeZurueck(teil, rest);
  setzeBereichsleiste(teil, rest);
  if (teil === "suche" && rest) oeffneSuche(false); else if (document.activeElement !== sucheFeld) schliesseSuche();
  if (!st.geladen) { inhalt.innerHTML = `<p class="leise mitte">Lade Wissen …</p>`; return; }
  switch (teil) {
    case "": return zeigeStart();
    case "suche": sucheFeld.value = rest; return zeigeSuche(rest);
    case "b": return zeigeBereich(rest);
    case "e": return zeigeEintrag(rest);
    case "neu": return zeigeEditor(null, rest);
    case "bearbeiten": return zeigeEditor(rest);
    case "einstellungen": return zeigeEinstellungen();
    default: return zeigeStart();
  }
}

// Zurück-Button: Eintrag → sein Bereich (bzw. Bearbeiten → Eintrag), alles andere → Startseite
function setzeZurueck(teil, rest) {
  const z = $("#zurueck");
  if (!z) return;
  let ziel = "#/";
  if (teil === "e") {
    const e = st.eintraege.find(x => x.id === rest);
    if (e && BEREICHE[e.bereich]) ziel = "#/b/" + e.bereich;
  } else if (teil === "bearbeiten" && rest) ziel = "#/e/" + rest;
  else if (teil === "neu" && BEREICHE[rest]) ziel = "#/b/" + rest;
  z.href = ziel;
  z.hidden = !teil;
}

// ---------------- Bereichsleiste: direkt in jeden Bereich springen ----------------
const KURZNAME = { diagnose: "Diagnosen", algorithmus: "Algorithmen" };
function setzeBereichsleiste(teil, rest) {
  const nav = $("#bereichsleiste");
  if (!nav) return;
  const zeigen = ["b", "e", "suche", "neu", "bearbeiten"].includes(teil);
  nav.hidden = !zeigen;
  if (!zeigen) return;
  let aktiv = "";
  if (teil === "b") aktiv = rest;
  else if (teil === "e" || teil === "bearbeiten") aktiv = st.eintraege.find(x => x.id === rest)?.bereich || "";
  else if (teil === "neu") aktiv = rest;
  nav.innerHTML = bereicheSortiert().map(([k, b]) =>
    `<a class="bchip${k === aktiv ? " aktiv" : ""}" data-b="${k}" href="#/b/${k}"><span>${b.icon}</span>${esc(KURZNAME[k] || b.name)}</a>`).join("");
  const a = nav.querySelector(".aktiv");
  if (a) a.scrollIntoView({ block: "nearest", inline: "center" });
}

// ---------------- Suche: Lupe → Feld, Suchverlauf ----------------
const kopf = $(".kopf");
const VERLAUF = "wrd-suchverlauf";
const TAG = 864e5;
function verlaufLaden() {
  try { return JSON.parse(localStorage.getItem(VERLAUF)) || []; } catch { return []; }
}
function verlaufSpeichern(l) {
  try { localStorage.setItem(VERLAUF, JSON.stringify(l.slice(0, 40))); } catch { /* egal */ }
}
function merkeSuche(q) {
  q = String(q || "").trim();
  if (norm(q).length < 2) return;
  const l = verlaufLaden().filter(x => norm(x.q) !== norm(q));
  l.unshift({ q, t: Date.now() });
  verlaufSpeichern(l);
}
function tagesbeginn(versatz = 0) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  return d.getTime() - versatz * TAG;
}
// art: "heute" | "gestern" | "7tage" | "alles" → Anzahl gelöschter Einträge
function loescheVerlauf(art) {
  const l = verlaufLaden(), heute = tagesbeginn(0), gestern = tagesbeginn(1), sieben = Date.now() - 7 * TAG;
  const weg = {
    heute: x => x.t >= heute,
    gestern: x => x.t >= gestern && x.t < heute,
    "7tage": x => x.t >= sieben,
    alles: () => true
  }[art];
  const rest = l.filter(x => !weg(x));
  verlaufSpeichern(rest);
  return l.length - rest.length;
}
const VERLAUF_ARTEN = [["heute", "Heute"], ["gestern", "Gestern"], ["7tage", "Letzte 7 Tage"], ["alles", "Alles"]];
function verlaufLoeschenFragen(art) {
  const name = VERLAUF_ARTEN.find(a => a[0] === art)[1];
  if (!confirm(`Suchverlauf „${name}“ löschen?`)) return false;
  const n = loescheVerlauf(art);
  hinweis(n ? `${n} Suche${n === 1 ? "" : "n"} gelöscht` : "Nichts zu löschen");
  return true;
}
function zeitText(t) {
  const d = new Date(t);
  if (t >= tagesbeginn(0)) return "heute " + d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  if (t >= tagesbeginn(1)) return "gestern";
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
}
function zeigeVerlauf() {
  const box = $("#verlauf");
  if (!box) return;
  if ($("#suche").value.trim()) { box.hidden = true; return; }
  const l = verlaufLaden().slice(0, 8);
  box.innerHTML = (l.length ? `<div class="v-titel">Zuletzt gesucht</div>` + l.map(x =>
      `<button type="button" class="v-zeile" data-q="${esc(x.q)}"><span>🕘 ${esc(x.q)}</span><small>${zeitText(x.t)}</small></button>`).join("")
      : `<div class="v-leer">Noch kein Suchverlauf</div>`) +
    `<div class="v-loeschen"><span>Löschen:</span>${VERLAUF_ARTEN.map(([k, n]) =>
      `<button type="button" class="v-weg" data-art="${k}">${n}</button>`).join("")}</div>`;
  box.hidden = false;
}
function oeffneSuche(fokus = true) {
  kopf.classList.add("sucht");
  if (fokus) { $("#suche").focus(); zeigeVerlauf(); }
}
function schliesseSuche() {
  if ($("#suche").value.trim()) return;
  kopf.classList.remove("sucht");
  $("#verlauf").hidden = true;
}
$("#such-knopf").onclick = () => oeffneSuche(true);
$("#claude-knopf").onclick = () => {
  const [, teil, rest] = decodeURIComponent(location.hash.slice(1) || "/").split("/");
  oeffneClaude("", teil === "e" ? st.eintraege.find(x => x.id === rest) : null);
};
$("#suche").addEventListener("focus", zeigeVerlauf);
$("#suche").addEventListener("blur", () => setTimeout(() => {
  if (document.activeElement !== $("#suche")) { $("#verlauf").hidden = true; schliesseSuche(); }
}, 150));
// Klicks im Verlauf dürfen das Suchfeld nicht schließen
$("#verlauf").addEventListener("pointerdown", ev => ev.preventDefault());
$("#verlauf").addEventListener("click", ev => {
  const z = ev.target.closest(".v-zeile"), w = ev.target.closest(".v-weg");
  if (z) {
    const q = z.dataset.q;
    $("#suche").value = q;
    merkeSuche(q);
    $("#verlauf").hidden = true;
    location.hash = "#/suche/" + encodeURIComponent(q);
  } else if (w) {
    if (verlaufLoeschenFragen(w.dataset.art)) zeigeVerlauf();
  }
});

let merkTimer;
$("#suche").addEventListener("input", ev => {
  const q = ev.target.value;
  history.replaceState(null, "", "#/suche/" + encodeURIComponent(q));
  zeigeVerlauf();
  zeigeSuche(q);
  clearTimeout(merkTimer);
  merkTimer = setTimeout(() => merkeSuche(q), 2000);   // nach kurzer Tipp-Pause merken
});
$("#suche").addEventListener("keydown", ev => {
  if (ev.key === "Enter") { clearTimeout(merkTimer); merkeSuche(ev.target.value); ev.target.blur(); }
  if (ev.key === "Escape") { ev.target.value = ""; ev.target.blur(); location.hash = "#/"; }
});
// Treffer aus der Suche geöffnet → Suchbegriff merken
document.addEventListener("click", ev => {
  if (ev.target.closest("#inhalt .zeile") && location.hash.startsWith("#/suche/")) {
    clearTimeout(merkTimer); merkeSuche($("#suche").value);
  }
});
if (startParam) merkeSuche(startParam);

// ---------------- Claude fragen ----------------
// Öffnet die Claude-App (claude://-Link) mit vorausgefüllter Frage. Gesendet wird erst in Claude selbst.
const CLAUDE_KONTEXT = "Kontext: Ich arbeite im Rettungsdienst in Bayern. Antworte nach den aktuell gültigen Vorgaben " +
  "des ÄLRD Bayern. Wenn etwas nicht aus Bayern stammt oder du dir nicht sicher bist, kennzeichne das ausdrücklich – " +
  "nichts aus anderen Bundesländern ergänzen.";
const C_MAX = 9000;   // Claude kürzt vorausgefüllten Text bei ca. 14.000 Zeichen – mit Reserve
function claudeOption(k, std) { try { const v = localStorage.getItem("wrd-claude-" + k); return v === null ? std : v === "1"; } catch { return std; } }
function merkeClaudeOption(k, v) { try { localStorage.setItem("wrd-claude-" + k, v ? "1" : "0"); } catch {} }

function claudeText(frage, e, mitKontext, mitEintrag) {
  const teile = [];
  if (mitKontext) teile.push(CLAUDE_KONTEXT);
  if (e && mitEintrag) {
    let md = markdownFuer(e);
    if (md.length > C_MAX - 1500) md = md.slice(0, C_MAX - 1500) + "\n… (gekürzt)";
    teile.push(`Es geht um diesen Eintrag aus meiner Wissensdatenbank:\n\n${md.trim()}`);
  } else if (e) teile.push(`Thema: ${e.titel}${e.kurz && e.kurz !== e.titel ? " (" + e.kurz + ")" : ""}`);
  if (frage.trim()) teile.push((teile.length ? "Meine Frage: " : "") + frage.trim());
  return teile.join("\n\n").slice(0, C_MAX);
}

function starteClaude(text) {
  const q = text ? "?q=" + encodeURIComponent(text) : "";
  let weg = false;
  const merk = () => { if (document.hidden) weg = true; };
  document.addEventListener("visibilitychange", merk);
  location.href = "claude://claude.ai/new" + q;          // App öffnen
  setTimeout(() => {                                      // App nicht da → claude.ai im Browser
    document.removeEventListener("visibilitychange", merk);
    if (!weg && !document.hidden) window.open("https://claude.ai/new" + q, "_blank");
  }, 1800);
}

// Gemini kennt keine vorausgefüllte Frage per Link → Text in die Zwischenablage, dann Gemini öffnen.
// Kopieren synchron (execCommand), damit es sicher fertig ist, bevor iOS die App wechselt.
function kopiere(text) {
  let ok = false;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
  document.body.appendChild(ta);
  ta.focus();
  ta.setSelectionRange(0, text.length);
  try { ok = document.execCommand("copy"); } catch {}
  ta.remove();
  if (!ok) try { navigator.clipboard?.writeText(text); ok = true; } catch {}
  return ok;
}
function starteGemini(text) {
  if (text) { const ok = kopiere(text); hinweis(ok ? "Frage kopiert – in Gemini lange tippen → Einfügen" : "Kopieren nicht möglich", !ok); }
  window.open("https://gemini.google.com/app", "_blank");
}

function oeffneClaude(vorgabe = "", e = null) {
  stoppeVorlesen();
  if (!vorgabe) try {
    const l = JSON.parse(sessionStorage.getItem("wrd-ki-frage") || "null");
    if (l && Date.now() - l.t < 15 * 60e3 && l.id === (e?.id || "")) vorgabe = l.q;
  } catch {}
  $("#c-schleier")?.remove();
  const box = document.createElement("div");
  box.id = "c-schleier";
  box.className = "c-schleier";
  box.innerHTML = `
    <div class="c-blatt" role="dialog" aria-label="KI fragen">
      <div class="c-griff"></div>
      <div class="c-kopf"><span class="c-stern">✦</span><strong>KI fragen</strong><button class="c-zu" id="c-zu" aria-label="Schließen">✕</button></div>
      <textarea id="c-frage" placeholder="${e ? "Frage zu „" + esc(e.titel) + "“ …" : "Deine Frage …"}" enterkeyhint="send">${esc(vorgabe)}</textarea>
      <div class="c-optionen">
        <label class="c-option"><span>Bayern-Kontext voranstellen<small>Vorgaben ÄLRD Bayern, Abweichungen kennzeichnen</small></span>
          <span class="umschalter" style="flex:none"><input type="checkbox" id="c-kontext" ${claudeOption("kontext", true) ? "checked" : ""}><i></i></span></label>
        ${e ? `<label class="c-option"><span>Eintrag mitschicken<small>${esc(e.titel)} – kompletter Inhalt</small></span>
          <span class="umschalter" style="flex:none"><input type="checkbox" id="c-eintrag" ${claudeOption("eintrag", false) ? "checked" : ""}><i></i></span></label>` : ""}
      </div>
      <div class="c-knoepfe">
        <button class="primaer" id="c-los">✦ Claude</button>
        <button class="sekundaer c-gemini" id="c-gemini">◆ Gemini</button>
      </div>
      <p class="c-hinweis">Bei Claude wird die Frage vorausgefüllt – dort nur noch absenden. Bei Gemini wird sie kopiert: dort lange ins Feld tippen → Einfügen. Das Fenster bleibt offen – für die Zweitmeinung einfach den anderen Knopf tippen.</p>
    </div>`;
  document.body.appendChild(box);
  const zu = () => box.remove();
  box.addEventListener("click", ev => { if (ev.target === box) zu(); });
  $("#c-zu").onclick = zu;
  $("#c-kontext").onchange = ev => merkeClaudeOption("kontext", ev.target.checked);
  const ce = $("#c-eintrag");
  if (ce) ce.onchange = ev => merkeClaudeOption("eintrag", ev.target.checked);
  const text = () => claudeText($("#c-frage").value, e, $("#c-kontext").checked, !!ce?.checked);
  // Fenster bleibt offen → nach der Antwort von Claude direkt Gemini als Zweitmeinung (und umgekehrt)
  const merkeFrage = () => { try { sessionStorage.setItem("wrd-ki-frage", JSON.stringify({ q: $("#c-frage").value, id: e?.id || "", t: Date.now() })); } catch {} };
  const los = () => { merkeFrage(); $("#c-frage").blur(); starteClaude(text()); };
  $("#c-los").onclick = los;
  $("#c-gemini").onclick = () => { merkeFrage(); $("#c-frage").blur(); starteGemini(text()); };
  $("#c-frage").addEventListener("keydown", ev => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); los(); } });
  setTimeout(() => $("#c-frage").focus(), 60);
}

// ---------------- Ansichten ----------------
function eintragZeile(e, mitBereich = true, rechts = "") {
  const b = BEREICHE[e.bereich] || { icon: "📌", name: e.bereich };
  return `<a class="zeile" data-b="${esc(e.bereich)}" href="#/e/${esc(e.id)}">
    <span class="z-icon">${b.icon}</span>
    <span class="z-text"><strong>${esc(e.titel)}</strong>${e.kurz && e.kurz !== e.titel ? ` <span class="kurz">${esc(e.kurz)}</span>` : ""}
    ${mitBereich ? `<small>${esc(b.name)}</small>` : ""}</span>${rechts ? `<span class="dist">${esc(rechts)}</span>` : ""}<span class="pfeil">›</span></a>`;
}

function zeigeStart() {
  const kacheln = bereicheSortiert().map(([k, b]) => {
    const n = st.eintraege.filter(e => e.bereich === k).length;
    const name = b.name.replace("Verdachtsdiagnosen", "Verdachts\u00ADdiagnosen").replace("Abkürzungen", "Abkür\u00ADzungen");
    return `<a class="kachel" data-b="${k}" href="#/b/${k}"><span class="k-icon">${b.icon}</span>
      <span class="k-name">${name}</span><small>${n}</small></a>`;
  }).join("");
  const zuletzt = [...st.eintraege]
    .sort((a, b) => (b.geaendert?.seconds || 0) - (a.geaendert?.seconds || 0)).slice(0, 5);
  inhalt.innerHTML = `
    <section class="kacheln" id="kacheln">${kacheln}</section>
    ${zuletzt.length ? `<div class="start-leiste"><details class="zuletzt"><summary>🕘 Zuletzt geändert</summary>
        <section class="liste">${zuletzt.map(e => eintragZeile(e)).join("")}</section></details></div>`
      : `<p class="leise">Noch keine Einträge – lege den ersten an oder importiere Daten (⚙️).</p>`}
    <a class="fab" href="#/neu/" title="Neuer Eintrag" aria-label="Neuer Eintrag">＋</a>`;
  aktiviereZiehen($("#kacheln"));
}

// Kachel gedrückt halten (≈0,45 s) → anheben und verschieben; Loslassen speichert sofort.
// Kurzes Tippen öffnet wie gewohnt den Bereich, normales Wischen scrollt.
function aktiviereZiehen(box) {
  const HALTEN = 450, TOLERANZ = 10;
  let timer = null, start = null, zieht = null, vorher = "", klickSperre = false;
  const abbrechen = () => { clearTimeout(timer); timer = null; start = null; };
  box.addEventListener("pointerdown", ev => {
    const k = ev.target.closest(".kachel");
    if (!k || (ev.pointerType === "mouse" && ev.button !== 0)) return;
    start = { x: ev.clientX, y: ev.clientY, id: ev.pointerId };
    timer = setTimeout(() => {
      timer = null;
      zieht = k;
      st.anordnen = true;            // Live-Updates während des Ziehens nicht neu zeichnen
      vorher = [...box.children].map(x => x.dataset.b).join();
      k.classList.add("zieht");
      box.classList.add("ordnet");
      try { k.setPointerCapture(start.id); } catch { /* egal */ }
      if (navigator.vibrate) navigator.vibrate(15);
    }, HALTEN);
  });
  box.addEventListener("pointermove", ev => {
    if (timer && start && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > TOLERANZ) abbrechen();
    if (!zieht) return;
    const unter = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".kachel");
    if (!unter || unter === zieht || unter.parentNode !== box) return;
    const kinder = [...box.children];
    if (kinder.indexOf(zieht) < kinder.indexOf(unter)) unter.after(zieht); else unter.before(zieht);
    if (navigator.vibrate) navigator.vibrate(8);
  });
  // Während des Ziehens darf die Seite nicht scrollen (iPhone)
  box.addEventListener("touchmove", ev => { if (zieht) ev.preventDefault(); }, { passive: false });
  // Kein Kontextmenü / keine Link-Vorschau beim langen Drücken
  box.addEventListener("contextmenu", ev => ev.preventDefault());
  box.addEventListener("dragstart", ev => ev.preventDefault());
  const ende = () => {
    abbrechen();
    if (!zieht) return;
    zieht.classList.remove("zieht");
    box.classList.remove("ordnet");
    zieht = null;
    st.anordnen = false;
    klickSperre = true;              // den Klick nach dem Loslassen nicht als „Bereich öffnen“ werten
    setTimeout(() => (klickSperre = false), 400);
    const r = [...box.children].map(x => x.dataset.b);
    if (r.join() !== vorher) speichereReihenfolge(r);
  };
  box.addEventListener("pointerup", ende);
  box.addEventListener("pointercancel", ende);
  box.addEventListener("click", ev => { if (klickSperre) { ev.preventDefault(); ev.stopPropagation(); } }, true);
}

async function speichereReihenfolge(r) {
  st.reihenfolge = r;
  try { localStorage.setItem("wrd-reihenfolge", JSON.stringify(r)); } catch { /* egal */ }
  setzeBereichsleiste("", "");
  try {
    const b = writeBatch(db);
    b.set(doc(db, "meta", "einstellungen"), { bereichReihenfolge: r, geaendert: serverTimestamp() }, { merge: true });
    await b.commit();
    hinweis(r.length ? "Reihenfolge gespeichert" : "Standard-Reihenfolge wiederhergestellt");
  } catch (err) {
    hinweis("Nur auf diesem Gerät gespeichert: " + err.message, true);
  }
}

function zeigeSuche(q) {
  const t = suche(st.eintraege, q);
  if (!norm(q)) return zeigeStart();
  // Genau ein exakter Treffer (z. B. vom Kurzbefehl) → direkt öffnen
  const exakt = t.filter(x => x._punkte === 100);
  const vonSiri = !!startParam && norm(q) === norm(startParam);
  if (vonSiri && exakt.length === 1) {
    history.replaceState(null, "", "#/e/" + exakt[0].id);
    return zeigeEintrag(exakt[0].id);
  }
  // Lernschleife: kein exakter Treffer → Begriff einem Eintrag zuordnen
  const lernen = !exakt.length && norm(q).length >= 2 && st.eintraege.length ? lernBlock(q, t, vonSiri) : "";
  inhalt.innerHTML = `
    ${vonSiri ? lernen : ""}
    <h3>${t.length} Treffer für „${esc(q)}“</h3>
    <section class="liste">${t.map(e => eintragZeile(e)).join("")}</section>
    ${t.length ? "" : `<p class="leise">Nichts gefunden.</p>`}
    <button class="${t.length ? "sekundaer" : "primaer"} breit claude-frage" id="claude-suche">✦ KI fragen: „${esc(q)}“</button>
    ${!vonSiri && lernen ? `<details class="lernen-klein"><summary>„${esc(q)}“ einem Eintrag als Suchbegriff zuordnen</summary>${lernen}</details>` : ""}
    <a class="sekundaer breit" id="neu-aus-suche" href="#/neu/">＋ „${esc(q)}“ neu anlegen</a>`;
  $("#neu-aus-suche").onclick = () => { sessionStorage.setItem("neuTitel", q); };
  $("#claude-suche").onclick = () => { merkeSuche(q); oeffneClaude(q); };
  inhalt.querySelectorAll("button.lern").forEach(b => (b.onclick = () => lerneBegriff(b.dataset.id, q)));
  const ok = $("#lern-ok");
  if (ok) ok.onclick = () => {
    const id = $("#lern-auswahl").value;
    if (!id) return hinweis("Bitte einen Eintrag auswählen", true);
    lerneBegriff(id, q);
  };
}

function lernBlock(q, treffer, prominent) {
  const vorschlaege = treffer.slice(0, 4);
  const optionen = Object.entries(BEREICHE).map(([k, b]) => {
    const l = st.eintraege.filter(e => e.bereich === k);
    return l.length ? `<optgroup label="${b.icon} ${esc(b.name)}">${l.map(e =>
      `<option value="${esc(e.id)}">${esc(e.titel)}${e.kurz && e.kurz !== e.titel ? " (" + esc(e.kurz) + ")" : ""}</option>`).join("")}</optgroup>` : "";
  }).join("");
  return `<section class="karte lernen${prominent ? " siri" : ""}">
    <h3>${prominent ? `🎙️ Siri hat „${esc(q)}“ verstanden` : `„${esc(q)}“ zuordnen`}</h3>
    <p class="leise">Zu welchem Eintrag gehört das? „${esc(q)}“ wird dort als Suchbegriff gespeichert – beim nächsten Mal findet Siri den Eintrag direkt.</p>
    ${vorschlaege.length ? `<div class="chips">${vorschlaege.map(e =>
      `<button class="chip lern" data-id="${esc(e.id)}">${esc(e.kurz || e.titel)}</button>`).join("")}</div>` : ""}
    <div class="lern-zeile"><select id="lern-auswahl"><option value="">anderer Eintrag …</option>${optionen}</select>
      <button id="lern-ok" class="sekundaer">Zuordnen</button></div>
  </section>`;
}

async function lerneBegriff(id, begriff) {
  const alt = st.eintraege.find(x => x.id === id);
  if (!alt) return;
  begriff = begriff.trim();
  if ((alt.schluessel || []).includes(norm(begriff))) { location.hash = "#/e/" + id; return; }
  try {
    await speichere({ ...alt, suchbegriffe: [...(alt.suchbegriffe || []), begriff] }, alt);
    hinweis(`„${begriff}“ gehört jetzt zu ${alt.kurz || alt.titel}`);
    location.hash = "#/e/" + id;
  } catch (err) {
    hinweis("Speichern fehlgeschlagen: " + (err.code === "permission-denied" ? "keine Schreibrechte" : err.message), true);
  }
}

function zeigeBereich(k) {
  const b = BEREICHE[k];
  if (!b) return zeigeStart();
  const liste = st.eintraege.filter(e => e.bereich === k);
  if (k === "klinik") return zeigeKliniken(b, liste);
  if (k === "leitstelle") return zeigeLeitstellen(b, liste);
  if (k === "symptom" && liste.some(e => e.kategorie)) return zeigeSymptomCheck(b, liste);
  inhalt.innerHTML = `
    <h2>${b.icon} ${b.name} <span class="kurz">${liste.length}</span></h2>
    <section class="liste">${liste.map(e => eintragZeile(e, false)).join("") || `<p class="leise">Noch leer.</p>`}</section>
    <a class="fab" href="#/neu/${k}" title="Neuer Eintrag in ${esc(b.name)}" aria-label="Neuer Eintrag">＋</a>`;
}

// ---------------- Standort: Kliniken nach Entfernung (Luftlinie) ----------------
const hatGeo = e => Number.isFinite(e?.geo?.lat) && Number.isFinite(e?.geo?.lon);
const istUebersicht = e => (e.id || "").startsWith("klinik-uebersicht");
function haversine(a, b) {
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmtDist = m => m < 1000 ? Math.round(m / 10) * 10 + " m"
  : (m / 1000).toLocaleString("de-DE", { maximumFractionDigits: m < 10000 ? 1 : 0 }) + " km";
const POS_ALTER = 60000;   // Standort 1 Minute wiederverwenden
function holePosition(maxAlter = POS_ALTER) {
  if (st.pos && Date.now() - st.pos.t < maxAlter) return Promise.resolve(st.pos);
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error("Standort wird nicht unterstützt"));
    navigator.geolocation.getCurrentPosition(
      p => { st.pos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }; res(st.pos); },
      e => rej(new Error(e.code === 1 ? "Standortzugriff verweigert" : "Standort nicht verfügbar")),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
  });
}
// Fahrstrecke und Fahrzeit über OSRM (OpenStreetMap-Straßennetz, Pkw, ohne Verkehr / Sonderrechte).
// Ein Abruf liefert die Werte zu allen Kliniken; ohne Netz bleibt die Luftlinie als Notlösung.
const ROUTER = ["https://routing.openstreetmap.de/routed-car", "https://router.project-osrm.org"];
async function holeRouten(pos) {
  if (st.routen?.key === pos.t) return st.routen.werte;
  const ziele = st.eintraege.filter(e => e.bereich === "klinik" && !istUebersicht(e) && hatGeo(e));
  if (!ziele.length) return {};
  const coords = [pos, ...ziele.map(e => e.geo)].map(p => `${(+p.lon).toFixed(5)},${(+p.lat).toFixed(5)}`).join(";");
  for (const basis of ROUTER) {
    try {
      const ctrl = new AbortController();
      const uhr = setTimeout(() => ctrl.abort(), 7000);
      const r = await fetch(`${basis}/table/v1/driving/${coords}?sources=0&annotations=distance,duration`, { signal: ctrl.signal });
      clearTimeout(uhr);
      const j = await r.json();
      if (j.code !== "Ok") throw new Error(j.code);
      const werte = {};
      ziele.forEach((e, i) => {
        const m = j.distances?.[0]?.[i + 1], sek = j.durations?.[0]?.[i + 1];
        if (Number.isFinite(m) && Number.isFinite(sek)) werte[e.id] = { m, s: sek };
      });
      st.routen = { key: pos.t, werte };
      return werte;
    } catch { /* nächsten Router versuchen */ }
  }
  throw new Error("Fahrstrecke nicht abrufbar");
}
const fmtZeit = sek => sek < 3600 ? Math.max(1, Math.round(sek / 60)) + " min"
  : `${Math.floor(sek / 3600)} h ${String(Math.round((sek % 3600) / 60)).padStart(2, "0")} min`;
const routeFuer = e => (st.pos && st.routen?.key === st.pos.t) ? st.routen.werte[e.id] : null;

// art: "klinik" → Fahrstrecken holen, "leitstelle" → zuständigen Landkreis holen
function ermittleStandort(danach, art = "klinik") {
  if (st.posLaeuft) return;
  st.posLaeuft = true; st.posVersuch = Date.now();
  holePosition(0)
    .then(async pos => {
      st.posFehler = "";
      if (art === "leitstelle") await ladeKreis(pos);
      else await ladeRouten(pos);
    })
    .catch(err => { st.posFehler = err.message; })
    .finally(() => { st.posLaeuft = false; danach(); });
}

async function ladeRouten(pos) {
  st.routenVersuch = pos.t;
  try { await holeRouten(pos); st.routenFehler = ""; } catch (err) { st.routenFehler = err.message; }
}
async function ladeKreis(pos) {
  st.kreisVersuch = pos.t;
  try { await holeKreis(pos); st.kreisFehler = ""; } catch { st.kreisFehler = "Zuständige ILS nicht abrufbar (offline?)"; }
}
// Standort aus einem anderen Bereich (< 1 Min. alt) wiederverwenden, fehlende Zusatzdaten nachladen
function ergaenzeStandort(pos, art, danach) {
  if (!pos || st.posLaeuft) return;
  const fehlt = art === "leitstelle" ? (st.kreis?.key !== pos.t && st.kreisVersuch !== pos.t)
                                     : (st.routen?.key !== pos.t && st.routenVersuch !== pos.t);
  if (!fehlt) return;
  st.posLaeuft = true;
  (art === "leitstelle" ? ladeKreis(pos) : ladeRouten(pos)).finally(() => { st.posLaeuft = false; danach(); });
  danach();
}
const POS_HILFE = `<p class="standort-hilfe">Einschalten: iPhone-Einstellungen → Datenschutz & Sicherheit → Ortungsdienste → <b>Safari-Websites</b> → „Beim Verwenden der App“. Danach Wissen RD neu öffnen.</p>`;

function zeigeKliniken(b, liste) {
  const pos = st.pos;
  const mitGeo = liste.filter(e => !istUebersicht(e) && hatGeo(e));
  const ohneGeo = liste.filter(e => !istUebersicht(e) && !hatGeo(e));
  const uebersichten = liste.filter(istUebersicht);
  // Sortierung nach Fahrstrecke; fehlt sie (offline), vorläufig nach Luftlinie – klar gekennzeichnet
  const label = {};
  if (pos) {
    mitGeo.forEach(e => {
      const r = routeFuer(e);
      e._d = r ? r.m : haversine(pos, e.geo);
      label[e.id] = r ? `${fmtDist(r.m)} · ${fmtZeit(r.s)}` : `≈ ${fmtDist(e._d)} Luftlinie`;
    });
    mitGeo.sort((x, y) => x._d - y._d);
  }
  const mitRoute = pos && mitGeo.some(e => routeFuer(e));
  const status = st.posLaeuft ? "📍 Standort und Fahrstrecken werden ermittelt …"
    : pos ? (mitRoute
        ? `🚗 Nächste zuerst nach Fahrstrecke (Straße, Pkw, ohne Verkehr und Sonderrechte) · Standort ±${Math.round(pos.acc)} m · <button class="link" id="pos-neu">aktualisieren</button>`
        : `⚠️ Fahrstrecke nicht abrufbar (offline?) – vorläufig nach Luftlinie · <button class="link" id="pos-neu">nochmal versuchen</button>`)
    : st.posFehler ? `📍 ${esc(st.posFehler)} · <button class="link" id="pos-neu">nochmal versuchen</button>` : "";
  const hilfe = st.posFehler === "Standortzugriff verweigert" ? POS_HILFE : "";
  inhalt.innerHTML = `
    <h2>${b.icon} ${b.name} <span class="kurz">${liste.length}</span></h2>
    <p class="standort">${status}</p>${hilfe}
    <section class="liste">${mitGeo.map(e => eintragZeile(e, false, pos ? label[e.id] : "")).join("")}${
      ohneGeo.map(e => eintragZeile(e, false, pos ? "ohne Position" : "")).join("")}</section>
    ${uebersichten.length ? `<h3 class="zwischen">Übersichten</h3>
    <section class="liste">${uebersichten.map(e => eintragZeile(e, false)).join("")}</section>` : ""}
    <a class="fab" href="#/neu/klinik" title="Neuer Eintrag in ${esc(b.name)}" aria-label="Neuer Eintrag">＋</a>`;
  const neuZeichnen = () => { if (location.hash === "#/b/klinik") zeigeBereich("klinik"); };
  const knopf = $("#pos-neu");
  if (knopf) knopf.onclick = () => { st.pos = null; st.posFehler = ""; ermittleStandort(neuZeichnen); neuZeichnen(); };
  const veraltet = !pos || Date.now() - pos.t > POS_ALTER;
  if (veraltet && !st.posLaeuft && Date.now() - (st.posVersuch || 0) > POS_ALTER) {
    ermittleStandort(neuZeichnen);
    neuZeichnen();
  } else if (!veraltet) ergaenzeStandort(pos, "klinik", neuZeichnen);
}

// ---------------- Leitstellen: zuständige ILS am Standort + nächste zuerst ----------------
// Landkreis über OpenStreetMap (Nominatim) ermitteln, dann über die Zuständigkeitsliste (AVBayRDG Anlage 1) zuordnen.
const kreisSchluessel = name => norm(String(name || "")
  .replace(/^(Landkreis|Kreisfreie Stadt|Stadt|Kreis)\s+/i, "")
  .replace(/\s*\((Stadt|Landkreis)\)\s*$/i, "")
  .replace(/\ba\.\s*d\.\s*/gi, "an der ").replace(/\bi\.\s*d\.\s*/gi, "in der ")
  .replace(/\ba\.\s*/gi, "am ").replace(/\bi\.\s*/gi, "im ").replace(/OPf\./g, "Oberpfalz"));
async function kreisAbfrage(lat, lon) {
  const ctrl = new AbortController();
  const uhr = setTimeout(() => ctrl.abort(), 7000);
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&zoom=10&addressdetails=1&accept-language=de`, { signal: ctrl.signal });
  clearTimeout(uhr);
  if (!r.ok) throw new Error("HTTP " + r.status);
  const a = (await r.json()).address || {};
  return { name: a.county || a.city || a.town || a.municipality || "", land: a.state || "" };
}
async function holeKreis(pos) {
  if (st.kreis?.key === pos.t) return st.kreis;
  st.kreis = { key: pos.t, ...(await kreisAbfrage(pos.lat, pos.lon)) };
  return st.kreis;
}

// ---------------- Leitstellenwechsel melden (läuft nur, solange die App geöffnet ist) ----------------
// Eigene, sparsame Standortbeobachtung: Abfrage des Landkreises höchstens 1× pro Minute und nur nach ≥ 300 m Bewegung.
const ILS_WACHE = { abstand: 300, pause: 60000 };
const ilsWacheAn = () => localStorage.getItem("wrd-ils-wache") !== "aus";
function starteIlsWache() {
  stoppeIlsWache();
  if (!ilsWacheAn() || !navigator.geolocation || !st.user) return;
  st.ilsWatch = navigator.geolocation.watchPosition(p => pruefeIls({ lat: p.coords.latitude, lon: p.coords.longitude }),
    () => {}, { enableHighAccuracy: false, maximumAge: 60000, timeout: 30000 });
}
function stoppeIlsWache() {
  if (st.ilsWatch != null) navigator.geolocation.clearWatch(st.ilsWatch);
  st.ilsWatch = null;
}
async function pruefeIls(p) {
  const jetzt = Date.now(), letzte = st.ilsPruef;
  if (st.ilsLaeuft || !st.geladen) return;
  if (letzte && (jetzt - letzte.t < ILS_WACHE.pause || haversine(letzte, p) < ILS_WACHE.abstand)) return;
  st.ilsLaeuft = true;
  try {
    const k = await kreisAbfrage(p.lat, p.lon);
    st.ilsPruef = { ...p, t: Date.now() };
    const ils = /bayern/i.test(k.land) ? zustaendigeILS(k.name) : null;
    const neu = ils ? ils.id : "ausserhalb";
    const alt = localStorage.getItem("wrd-ils");
    localStorage.setItem("wrd-ils", neu);
    if (alt && alt !== neu) meldeIlsWechsel(ils, k);
    if (location.hash === "#/b/leitstelle") zeigeBereich("leitstelle");
  } catch { /* offline – beim nächsten Standort erneut */ }
  finally { st.ilsLaeuft = false; }
}
function meldeIlsWechsel(ils, k) {
  $("#ils-meldung")?.remove();
  const box = document.createElement("div");
  box.id = "ils-meldung";
  box.className = "ils-meldung";
  box.setAttribute("role", "alert");
  const name = ils ? ils.titel.replace(/^Integrierte Leitstelle /, "ILS ") : "Keine bayerische ILS";
  const funk = ils?.funk?.length ? `<div class="ils-funk">📻 ${ils.funk.map(esc).join("<br>📻 ")}</div>` : "";
  box.innerHTML = `
    <small>📡 Leitstellenwechsel</small>
    <strong>Jetzt zuständig: ${esc(name)}</strong>
    <span>${esc(k.name || k.land || "")}${ils ? "" : " – außerhalb Bayerns"}</span>
    ${funk}
    <div class="ils-knoepfe">${ils ? `<a class="primaer" href="#/e/${esc(ils.id)}">Öffnen</a>` : ""}<button class="sekundaer" id="ils-ok">OK</button></div>`;
  document.body.appendChild(box);
  if (navigator.vibrate) navigator.vibrate([120, 80, 120]);
  const zu = () => box.remove();
  $("#ils-ok").onclick = zu;
  box.querySelector("a")?.addEventListener("click", zu);
}
function zustaendigeILS(kreisName) {
  const k = kreisSchluessel(kreisName);
  if (!k) return null;
  const ils = st.eintraege.filter(e => e.bereich === "leitstelle" && Array.isArray(e.kreise));
  return ils.find(e => e.kreise.some(x => kreisSchluessel(x) === k))
    || ils.find(e => e.kreise.some(x => { const y = kreisSchluessel(x); return y.length >= 4 && (k.startsWith(y) || y.startsWith(k)); }))
    || null;
}

function zeigeLeitstellen(b, liste) {
  const pos = st.pos;
  const mitGeo = liste.filter(e => hatGeo(e));
  const rest = liste.filter(e => !hatGeo(e));
  if (pos) {
    mitGeo.forEach(e => (e._d = haversine(pos, e.geo)));
    mitGeo.sort((x, y) => x._d - y._d || x.titel.localeCompare(y.titel, "de"));
  }
  const kreis = pos && st.kreis?.key === pos.t ? st.kreis : null;
  const inBayern = kreis && /bayern/i.test(kreis.land);
  const zust = inBayern ? zustaendigeILS(kreis.name) : null;
  let kopf = "";
  if (st.posLaeuft) kopf = `<p class="standort">📍 Standort und zuständige ILS werden ermittelt …</p>`;
  else if (pos) {
    if (zust) kopf = `<a class="zust-karte" href="#/e/${esc(zust.id)}"><small>📍 An deinem Standort zuständig</small>
        <strong>${esc(zust.titel)}</strong><span>${esc(kreis.name)}</span>${
        zust.funk?.length ? `<span class="ils-funk">📻 ${zust.funk.map(esc).join(" · ")}</span>` : ""}</a>`;
    else if (kreis && !inBayern) kopf = `<p class="standort-hilfe">Standort außerhalb Bayerns (${esc(kreis.name || kreis.land || "unbekannt")}) – dafür sind keine Leitstellen hinterlegt.</p>`;
    else if (kreis) kopf = `<p class="standort-hilfe">Für „${esc(kreis.name || "unbekannt")}“ wurde keine ILS gefunden.</p>`;
    else if (st.kreisFehler) kopf = `<p class="standort-hilfe">⚠️ ${esc(st.kreisFehler)}</p>`;
    kopf += `<p class="standort">📍 Nächste zuerst (Luftlinie zum Ort der ILS) · Standort ±${Math.round(pos.acc)} m · <button class="link" id="pos-neu">aktualisieren</button></p>`;
  } else if (st.posFehler) {
    kopf = `<p class="standort">📍 ${esc(st.posFehler)} · <button class="link" id="pos-neu">nochmal versuchen</button></p>`
      + (st.posFehler === "Standortzugriff verweigert" ? POS_HILFE : "");
  }
  inhalt.innerHTML = `
    <h2>${b.icon} ${b.name} <span class="kurz">${liste.length}</span></h2>
    ${kopf}
    <section class="liste">${mitGeo.map(e => eintragZeile(e, false, pos ? "≈ " + fmtDist(e._d) : "")).join("")}${
      rest.map(e => eintragZeile(e, false)).join("")}</section>
    <a class="fab" href="#/neu/leitstelle" title="Neuer Eintrag in ${esc(b.name)}" aria-label="Neuer Eintrag">＋</a>`;
  if (zust) inhalt.querySelector(`.liste a[href="#/e/${CSS.escape(zust.id)}"]`)?.classList.add("zustaendig");
  const neuZeichnen = () => { if (location.hash === "#/b/leitstelle") zeigeBereich("leitstelle"); };
  const knopf = $("#pos-neu");
  if (knopf) knopf.onclick = () => { st.pos = null; st.posFehler = ""; ermittleStandort(neuZeichnen, "leitstelle"); neuZeichnen(); };
  const veraltet = !pos || Date.now() - pos.t > POS_ALTER;
  if (veraltet && !st.posLaeuft && Date.now() - (st.posVersuch || 0) > POS_ALTER) {
    ermittleStandort(neuZeichnen, "leitstelle");
    neuZeichnen();
  } else if (!veraltet) ergaenzeStandort(pos, "leitstelle", neuZeichnen);
}

// ---------------- Symptom-Check: Symptome antippen → mögliche Verdachtsdiagnosen ----------------
const SYM_KAT = ["Schmerz", "Atmung", "Kreislauf", "Bewusstsein & Neurologie", "Haut & Temperatur", "Magen-Darm & Blutung", "Situation / Anamnese"];
function symAuswahl() {
  try { return new Set(JSON.parse(sessionStorage.getItem("wrd-sym")) || []); } catch { return new Set(); }
}
function symMerken(set) { try { sessionStorage.setItem("wrd-sym", JSON.stringify([...set])); } catch { /* egal */ } }
const symName = e => e.titel.replace(/ \(Symptom\)$/, "");

function zeigeSymptomCheck(b, liste) {
  const symptome = liste.filter(e => e.kategorie).sort((x, y) => (x.reihe ?? 999) - (y.reihe ?? 999) || x.titel.localeCompare(y.titel, "de"));
  const kats = [...SYM_KAT, ...new Set(symptome.map(e => e.kategorie).filter(k => !SYM_KAT.includes(k)))];
  const ohneKat = liste.filter(e => !e.kategorie);
  const gewaehlt = symAuswahl();
  inhalt.innerHTML = `
    <h2>${b.icon} ${b.name} <span class="kurz">Symptom-Check</span></h2>
    <p class="standort">Symptome antippen – passende Verdachtsdiagnosen erscheinen oben. Hilfe zur Einordnung, keine Diagnose.</p>
    <section id="sym-ergebnis"></section>
    ${kats.map(k => {
      const teil = symptome.filter(e => e.kategorie === k);
      return teil.length ? `<h3 class="zwischen">${esc(k)}</h3><div class="sym-chips">${teil.map(e =>
        `<button class="sym" data-id="${esc(e.id)}">${esc(symName(e))}</button>`).join("")}</div>` : "";
    }).join("")}
    ${ohneKat.length ? `<h3 class="zwischen">Weitere Einträge</h3><section class="liste">${ohneKat.map(e => eintragZeile(e, false)).join("")}</section>` : ""}
    <button id="sym-bar" class="sym-bar" hidden></button>`;
  const zeichneErgebnis = () => {
    const sel = symAuswahl();
    const box = $("#sym-ergebnis"), bar = $("#sym-bar");
    if (!sel.size) { box.innerHTML = ""; bar.hidden = true; return; }
    const namen = Object.fromEntries(symptome.map(e => [e.id, symName(e)]));
    const treffer = st.eintraege.filter(e => e.bereich === "diagnose" && (e.symptome || []).length)
      .map(e => ({ e, m: e.symptome.filter(x => sel.has(x)) }))
      .filter(t => t.m.length)
      .sort((x, y) => y.m.length - x.m.length || x.e.titel.localeCompare(y.e.titel, "de"));   // Anzahl Treffer, dann alphabetisch
    box.innerHTML = `
      <div class="sym-kopf"><strong>${treffer.length ? `${treffer.length} mögliche Verdachtsdiagnose${treffer.length === 1 ? "" : "n"}` : "Keine passende Verdachtsdiagnose"}</strong>
        <span>${sel.size} Symptom${sel.size === 1 ? "" : "e"} gewählt · <button class="link" id="sym-leeren">alle abwählen</button></span></div>
      <section class="liste">${treffer.slice(0, 12).map(({ e, m }) => `
        <a class="zeile${m.length === sel.size ? " sym-alle" : ""}" data-b="diagnose" href="#/e/${esc(e.id)}">
          <span class="z-icon">🩺</span>
          <span class="z-text"><strong>${esc(e.titel)}</strong><small>✓ ${m.map(x => esc(namen[x] || x)).join(" · ")}</small></span>
          <span class="dist">${m.length}/${sel.size}</span><span class="pfeil">›</span></a>`).join("")}</section>`;
    $("#sym-leeren").onclick = () => { symMerken(new Set()); zeigeBereich("symptom"); };
    bar.hidden = false;
    bar.textContent = `▲ ${treffer.length} Verdachtsdiagnose${treffer.length === 1 ? "" : "n"} · ${sel.size} gewählt`;
  };
  // Widersprüchliche Symptome (z. B. schneller / langsamer Puls) sind nur entweder/oder wählbar
  const gegen = Object.fromEntries(symptome.map(e => [e.id, e.gegenteil || []]));
  const symptomName = Object.fromEntries(symptome.map(e => [e.id, symName(e)]));
  const knoepfe = [...inhalt.querySelectorAll("button.sym")];
  const zeichneKnoepfe = () => {
    const sel = symAuswahl();
    for (const k of knoepfe) {
      const an = sel.has(k.dataset.id);
      const gesperrt = !an && (gegen[k.dataset.id] || []).some(g => sel.has(g));
      k.classList.toggle("an", an);
      k.classList.toggle("gesperrt", gesperrt);
      k.setAttribute("aria-pressed", an);
      k.title = gesperrt ? "Widerspricht einem gewählten Symptom – Antippen tauscht die Auswahl" : "";
    }
  };
  knoepfe.forEach(knopf => (knopf.onclick = () => {
    const id = knopf.dataset.id;
    const sel = symAuswahl();
    if (sel.has(id)) sel.delete(id);
    else {
      const raus = (gegen[id] || []).filter(g => sel.has(g));
      raus.forEach(g => sel.delete(g));
      sel.add(id);
      if (raus.length) hinweis(`„${raus.map(g => symptomName[g]).join("“, „")}“ abgewählt – widerspricht „${symptomName[id]}“`);
    }
    symMerken(sel);
    zeichneKnoepfe();
    zeichneErgebnis();
  }));
  zeichneKnoepfe();
  $("#sym-bar").onclick = () => $("#sym-ergebnis").scrollIntoView({ behavior: "smooth", block: "start" });
  zeichneErgebnis();
}

// Klinik-Eintrag: Entfernung, Route, Position vor Ort speichern
function geoZeile(e) {
  if (e.bereich !== "klinik" || istUebersicht(e)) return "";
  const teile = [];
  if (hatGeo(e)) {
    const r = routeFuer(e);
    if (r) teile.push(`<span class="dist">🚗 ${fmtDist(r.m)} · ${fmtZeit(r.s)} Fahrt</span>`);
    else if (st.pos) teile.push(`<span class="dist">≈ ${fmtDist(haversine(st.pos, e.geo))} Luftlinie</span>`);
    teile.push(`<a class="pille" href="https://maps.apple.com/?daddr=${e.geo.lat},${e.geo.lon}&dirflg=d" target="_blank" rel="noopener">🧭 Route</a>`);
  }
  teile.push(`<button class="pille" id="geo-speichern">📍 ${hatGeo(e) ? "Position hier neu speichern" : "Position hier speichern"}</button>`);
  const q = hatGeo(e) ? `Position: ${esc(e.geo.quelle || "ohne Angabe")}` : "Noch keine Position – direkt an der Notaufnahme speichern, dann wird die Klinik nach Entfernung einsortiert.";
  return `<div class="geo-zeile">${teile.join("")}<span class="q">${q}</span></div>`;
}
async function speichereGeo(e) {
  if (!confirm(`Aktuellen Standort als Position von „${e.titel}“ speichern?\nNur direkt an der Notaufnahme / Anfahrt verwenden.`)) return;
  try {
    const p = await holePosition(0);
    if (p.acc > 100 && !confirm(`Standort ist ungenau (±${Math.round(p.acc)} m). Trotzdem speichern?`)) return;
    const geo = { lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6),
      quelle: `vor Ort gespeichert ${new Date().toLocaleDateString("de-DE")} (±${Math.round(p.acc)} m)` };
    const b = writeBatch(db);
    b.set(doc(db, "eintraege", e.id), { geo }, { merge: true });
    b.set(doc(db, "meta", "stand"), { datenversion: increment(1), geaendert: serverTimestamp() }, { merge: true });
    await b.commit();
    st.routen = null;
    hinweis("Position gespeichert");
  } catch (err) {
    hinweis("Position nicht gespeichert: " + (err.code === "permission-denied" ? "keine Schreibrechte" : err.message), true);
  }
}

// „Siehe auch“: direkt zum Eintrag springen – Titel, dann Kurzform, dann eindeutiger Suchschlüssel
function sieheZiel(text, eigeneId) {
  const n = norm(text);
  if (!n) return null;
  const andere = st.eintraege.filter(x => x.id !== eigeneId);
  const exakt = andere.find(x => norm(x.titel) === n) || andere.find(x => x.kurz && norm(x.kurz) === n);
  if (exakt) return exakt;
  const treffer = andere.filter(x => (x.schluessel || []).includes(n));
  return treffer.length === 1 ? treffer[0] : null;
}

function zeigeEintrag(id) {
  const e = st.eintraege.find(x => x.id === id);
  if (!e) { inhalt.innerHTML = `<p class="leise mitte">Eintrag nicht gefunden.</p>`; return; }
  const b = BEREICHE[e.bereich] || { icon: "📌", name: e.bereich };
  const tel = !!b.telefon;
  const abschnitte = (e.abschnitte || []).filter(a => a.text && a.text.trim()).map(a => `
    <section class="abschnitt"><h4>${esc(a.titel)}</h4>${htmlAusText(a.text, tel)}</section>`).join("");
  const funk = funkListe(e).length ? `<section class="abschnitt"><h4>📻 Funkgruppen</h4><ul>${
    funkListe(e).map(f => `<li>${esc(f)}</li>`).join("")}</ul></section>` : "";
  const siehe = (e.siehe || []).map(s => {
    const z = sieheZiel(s, e.id);
    return `<a class="chip" href="${z ? "#/e/" + encodeURIComponent(z.id) : "#/suche/" + encodeURIComponent(s)}">${esc(s)}</a>`;
  }).join("");
  const geaendert = e.geaendert?.toDate ? e.geaendert.toDate().toLocaleString("de-DE") : "";
  inhalt.innerHTML = `
    <article class="eintrag">
      <a class="badge" href="#/b/${esc(e.bereich)}">${b.icon} ${esc(b.name)}</a>
      <h2>${esc(e.titel)}${e.kurz && e.kurz !== e.titel ? ` <span class="kurz">${esc(e.kurz)}</span>` : ""}</h2>
      <div class="aktionen">
        <button id="vorlesen" class="primaer">🔊 Vorlesen</button>
        <a class="sekundaer" href="#/bearbeiten/${esc(e.id)}">✏️ Bearbeiten</a>
        <button id="claude-eintrag" class="sekundaer">✦ KI fragen</button>
      </div>
      ${geoZeile(e)}
      ${funk}
      ${abschnitte || (funk ? "" : `<p class="leise">Noch kein Inhalt.</p>`)}
      ${siehe ? `<section class="abschnitt"><h4>Siehe auch</h4><div class="chips">${siehe}</div></section>` : ""}
      <footer class="meta">${e.quelle ? "Quelle: " + esc(e.quelle) + "<br>" : ""}
        ${e.stand ? "Stand: " + esc(e.stand) + " · " : ""}Rev. ${e.revision || 1}${geaendert ? " · geändert " + geaendert : ""}</footer>
    </article>`;
  const gs = $("#geo-speichern");
  if (gs) gs.onclick = () => speichereGeo(e);
  $("#claude-eintrag").onclick = () => oeffneClaude("", e);
  $("#vorlesen").onclick = () => {
    if (speechSynthesis.speaking) { stoppeVorlesen(); return; }
    vorlesen(e.vorlesen || vorlesetextFuer(e));
  };
}

// ---------------- Editor ----------------
function zeigeEditor(id, bereichVorgabe) {
  const alt = id ? st.eintraege.find(x => x.id === id) : null;
  if (id && !alt) return zeigeStart();
  const startBereich = alt?.bereich || (BEREICHE[bereichVorgabe] ? bereichVorgabe : "diagnose");
  const neuTitel = sessionStorage.getItem("neuTitel") || "";
  sessionStorage.removeItem("neuTitel");
  const e = alt ? structuredClone({ ...alt, geaendert: null, erstellt: null }) : {
    bereich: startBereich, titel: neuTitel, kurz: "", suchbegriffe: [], siehe: [],
    abschnitte: BEREICHE[startBereich].vorlage.map(t => ({ titel: t, text: "" })),
    sprechtext: "", quelle: "", stand: new Date().toISOString().slice(0, 7)
  };
  let abschnitteBeruehrt = !!alt;

  inhalt.innerHTML = `
    <section class="karte editor">
      <h2>${alt ? "Eintrag bearbeiten" : "Neuer Eintrag"}</h2>
      <label>Bereich<select id="f-bereich">${bereicheSortiert().map(([k, b]) =>
        `<option value="${k}" ${k === e.bereich ? "selected" : ""}>${b.icon} ${b.name}</option>`).join("")}</select></label>
      <label>Titel<input id="f-titel" value="${esc(e.titel)}" placeholder="z. B. Akutes Koronarsyndrom"></label>
      <label>Kurzform / Abkürzung<input id="f-kurz" value="${esc(e.kurz)}" placeholder="z. B. ACS"></label>
      <label>Weitere Suchbegriffe <small>(kommagetrennt – so, wie du es zu Siri sagen würdest)</small>
        <input id="f-such" value="${esc((e.suchbegriffe || []).join(", "))}" placeholder="Herzinfarkt, STEMI, Brustschmerz"></label>
      <div id="f-ils" ${e.bereich === "leitstelle" ? "" : "hidden"}>
        <label>📻 Funkgruppen <small>(eine pro Zeile, z. B. „RD_ILS_ED – Kurzwahl 1913“ – erscheinen oben im Eintrag, in der Standort-Karte, bei der Wechselmeldung und beim Vorlesen)</small>
          <textarea id="f-funk" rows="3" autocapitalize="off" autocorrect="off" spellcheck="false">${esc(funkListe(e).join("\n"))}</textarea></label>
        <label>Zuständige Landkreise / kreisfreie Städte <small>(einer pro Zeile, nur bei Integrierten Leitstellen – daraus ermittelt die App die zuständige ILS, z. B. „Mühldorf a.Inn“, „Rosenheim (Stadt)“)</small>
          <textarea id="f-kreise" rows="4">${esc((Array.isArray(e.kreise) ? e.kreise : []).join("\n"))}</textarea></label>
        <label>Ort der ILS <small>(Breite, Länge – für „nächste zuerst“)</small>
          <input id="f-geo" value="${hatGeo(e) ? e.geo.lat + ", " + e.geo.lon : ""}" placeholder="48.156007, 11.555468" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
      </div>
      <div id="f-abschnitte"></div>
      <button id="f-plus" class="sekundaer">＋ Abschnitt</button>
      <p class="leise">Formatierung: Zeile mit „- “ = Aufzählung, **fett**.</p>
      <label>Eigener Vorlesetext <small>(optional – sonst wird der Inhalt vorgelesen)</small>
        <textarea id="f-sprech" rows="3">${esc(e.sprechtext)}</textarea></label>
      <label>Siehe auch <small>(kommagetrennt)</small><input id="f-siehe" value="${esc((e.siehe || []).join(", "))}"></label>
      <label>Quelle<input id="f-quelle" value="${esc(e.quelle)}" placeholder="z. B. SAA ÄLRD Bayern 2025"></label>
      <label>Stand<input id="f-stand" value="${esc(e.stand)}" placeholder="JJJJ-MM"></label>
      <div class="aktionen">
        <button id="f-speichern" class="primaer">💾 Speichern</button>
        <a class="sekundaer" href="${alt ? "#/e/" + esc(alt.id) : "#/"}">Abbrechen</a>
        ${alt ? `<button id="f-loeschen" class="gefahr">🗑 Löschen</button>` : ""}
      </div>
    </section>`;

  const box = $("#f-abschnitte");
  const zeichne = () => {
    box.innerHTML = e.abschnitte.map((a, i) => `
      <div class="abschnitt-edit">
        <div class="ae-kopf">
          <input data-i="${i}" data-f="titel" value="${esc(a.titel)}">
          <button data-i="${i}" data-a="hoch" title="nach oben">↑</button>
          <button data-i="${i}" data-a="runter" title="nach unten">↓</button>
          <button data-i="${i}" data-a="weg" title="entfernen">✕</button>
        </div>
        <textarea data-i="${i}" data-f="text" rows="${Math.max(3, (a.text.match(/\n/g) || []).length + 2)}">${esc(a.text)}</textarea>
      </div>`).join("");
  };
  zeichne();
  box.addEventListener("input", ev => {
    const i = ev.target.dataset.i, f = ev.target.dataset.f;
    if (i !== undefined && f) { e.abschnitte[i][f] = ev.target.value; abschnitteBeruehrt = true; }
  });
  box.addEventListener("click", ev => {
    const i = +ev.target.dataset.i, a = ev.target.dataset.a;
    if (!a) return;
    const L = e.abschnitte;
    if (a === "weg") L.splice(i, 1);
    if (a === "hoch" && i > 0) [L[i - 1], L[i]] = [L[i], L[i - 1]];
    if (a === "runter" && i < L.length - 1) [L[i + 1], L[i]] = [L[i], L[i + 1]];
    abschnitteBeruehrt = true;
    zeichne();
  });
  $("#f-plus").onclick = () => { e.abschnitte.push({ titel: "Neuer Abschnitt", text: "" }); zeichne(); };
  $("#f-bereich").onchange = ev => {
    e.bereich = ev.target.value;
    $("#f-ils").hidden = e.bereich !== "leitstelle";
    if (!abschnitteBeruehrt) {
      e.abschnitte = BEREICHE[e.bereich].vorlage.map(t => ({ titel: t, text: "" }));
      zeichne();
    }
  };
  const liste = s => s.split(",").map(x => x.trim()).filter(Boolean);

  $("#f-speichern").onclick = async () => {
    e.titel = $("#f-titel").value.trim();
    if (!e.titel) return hinweis("Titel fehlt", true);
    e.kurz = $("#f-kurz").value.trim();
    e.suchbegriffe = liste($("#f-such").value);
    e.siehe = liste($("#f-siehe").value);
    e.sprechtext = $("#f-sprech").value.trim();
    e.quelle = $("#f-quelle").value.trim();
    e.stand = $("#f-stand").value.trim();
    if (e.bereich === "leitstelle") {
      const zeilen = sel => $(sel).value.split(/\r?\n/).map(x => x.trim().replace(/\s+/g, " ")).filter(Boolean);
      e.funk = zeilen("#f-funk");
      const kreise = zeilen("#f-kreise");
      if (kreise.length || Array.isArray(e.kreise)) e.kreise = kreise;
      // Ein Landkreis darf nur bei einer ILS stehen
      const andere = st.eintraege.filter(x => x.bereich === "leitstelle" && x.id !== alt?.id && Array.isArray(x.kreise));
      for (const k of kreise) {
        const d = andere.find(x => x.kreise.some(y => kreisSchluessel(y) === kreisSchluessel(k)));
        if (d) return hinweis(`„${k}“ ist schon bei ${d.titel} eingetragen`, true);
      }
      const g = $("#f-geo").value.trim();
      if (g) {
        const m = g.match(/(-?\d{1,2}[.,]\d+)\s*[,;\s]\s*(-?\d{1,3}[.,]\d+)/);
        if (!m) return hinweis("Ort nicht erkannt – Format: 48.123456, 11.654321", true);
        const lat = +(+m[1].replace(",", ".")).toFixed(6), lon = +(+m[2].replace(",", ".")).toFixed(6);
        if (!hatGeo(e) || e.geo.lat !== lat || e.geo.lon !== lon)
          e.geo = { lat, lon, quelle: `eigene Angabe ${new Date().toLocaleDateString("de-DE")}` };
      }
    }
    try {
      const neueId = await speichere(e, alt);
      hinweis("Gespeichert");
      location.hash = "#/e/" + neueId;
    } catch (err) {
      hinweis("Speichern fehlgeschlagen: " + (err.code === "permission-denied" ? "keine Schreibrechte" : err.message), true);
    }
  };
  if (alt) $("#f-loeschen").onclick = async () => {
    if (!confirm(`„${alt.titel}“ endgültig löschen?`)) return;
    try {
      const b = writeBatch(db);
      b.delete(doc(db, "eintraege", alt.id));
      b.set(doc(db, "meta", "stand"), { datenversion: increment(1), geaendert: serverTimestamp() }, { merge: true });
      await b.commit();
      hinweis("Gelöscht");
      location.hash = "#/b/" + alt.bereich;
    } catch (err) { hinweis("Löschen fehlgeschlagen: " + err.message, true); }
  };
}

function bereinigt(e) {
  return {
    bereich: e.bereich, titel: e.titel, kurz: e.kurz || "",
    suchbegriffe: e.suchbegriffe || [], siehe: e.siehe || [],
    abschnitte: (e.abschnitte || []).map(a => ({ titel: a.titel || "", text: a.text || "" })),
    sprechtext: e.sprechtext || "", quelle: e.quelle || "", stand: e.stand || "",
    ...(hatGeo(e) ? { geo: { lat: +e.geo.lat, lon: +e.geo.lon, quelle: e.geo.quelle || "" } } : {}),
    ...(Array.isArray(e.symptome) ? { symptome: e.symptome.filter(x => typeof x === "string") } : {}),
    ...(Array.isArray(e.gegenteil) ? { gegenteil: e.gegenteil.filter(x => typeof x === "string") } : {}),
    ...(e.kategorie ? { kategorie: String(e.kategorie) } : {}),
    ...(Number.isFinite(e.reihe) ? { reihe: e.reihe } : {}),
    ...(Array.isArray(e.kreise) ? { kreise: e.kreise.filter(x => typeof x === "string") } : {}),
    ...(Array.isArray(e.funk) ? { funk: e.funk.filter(x => typeof x === "string" && x.trim()) } : {})
  };
}

function eindeutigeId(e) {
  const basis = slugFuer(e);
  let id = basis, n = 2;
  while (st.eintraege.some(x => x.id === id)) id = basis + "-" + n++;
  return id;
}

// Speichert einen Eintrag inkl. der für Siri vorberechneten Felder
async function speichere(e, alt, batch = null) {
  const id = alt?.id || e.id && !st.eintraege.some(x => x.id === e.id) && e.id || eindeutigeId(e);
  const daten = bereinigt(e);
  daten.revision = (alt?.revision || 0) + 1;
  daten.schluessel = schluesselFuer(daten);
  daten.markdown = markdownFuer(daten);
  daten.vorlesen = vorlesetextFuer(daten);
  if (st.user?.localMode) {
    const mitId = { id, ...daten };
    const idx = st.eintraege.findIndex(x => x.id === id);
    if (idx >= 0) st.eintraege[idx] = mitId;
    else st.eintraege.push(mitId);
    st.eintraege.sort((a, b) => a.titel.localeCompare(b.titel, "de"));
    try {
      const edits = JSON.parse(localStorage.getItem("wrd-lokale-edits") || "{}");
      edits[id] = mitId;
      localStorage.setItem("wrd-lokale-edits", JSON.stringify(edits));
    } catch { /* egal */ }
    return id;
  }
  daten.geaendert = serverTimestamp();
  daten.geaendertVon = st.user?.email || "";
  if (!alt) daten.erstellt = serverTimestamp();
  const eigen = !batch;
  const b = batch || writeBatch(db);
  b.set(doc(db, "eintraege", id), daten, { merge: true });
  if (eigen) {
    b.set(doc(db, "meta", "stand"), { datenversion: increment(1), geaendert: serverTimestamp() }, { merge: true });
    await b.commit();
  }
  return id;
}

// ---------------- Einstellungen ----------------
function zeigeEinstellungen() {
  const rate = localStorage.getItem("rate") || "1.0";
  const verlaufText = () => `${verlaufLaden().length} gespeichert`;
  inhalt.innerHTML = `
    <section class="einst">
      <div class="einst-kopf">
        <h2>Einstellungen</h2>
        <div class="einst-meta"><span>Version ${esc(self.APP_VERSION)}</span><span>Daten #${st.datenversion}</span><span>${st.eintraege.length} Einträge</span></div>
      </div>

      <div class="gruppe">
        <div class="g-titel">Vorlesen</div>
        <div class="reihe"><span>Tempo</span><div class="r-rechts"><input id="rate" type="range" min="0.7" max="1.5" step="0.1" value="${rate}"><output id="rate-w">${rate}</output></div></div>
        <div class="reihe"><span>Stimme</span><div class="r-rechts"><select id="stimme"></select><button id="test-stimme" class="mini" title="Probe vorlesen">🔊</button></div></div>
      </div>

      <div class="gruppe">
        <div class="g-titel">Anzeige &amp; Standort</div>
        <div class="reihe"><span>Leitstellenwechsel melden<small>nur bei geöffneter App · max. 1×/Min.</small></span>
          <label class="umschalter"><input type="checkbox" id="ils-wache" ${ilsWacheAn() ? "checked" : ""}><i></i></label></div>
        <div class="reihe"><span>Passwortanmeldung beim Start<small>Optional · Standard: Direktstart ohne Passwort</small></span>
          <label class="umschalter"><input type="checkbox" id="pw-schutz" ${passwortSchutzAn() ? "checked" : ""}><i></i></label></div>
        <div class="reihe"><span>Bereiche<small>Kachel gedrückt halten zum Verschieben</small></span><button id="ord-standard" class="mini">Standard</button></div>
      </div>

      <div class="gruppe">
        <div class="g-titel">Suchverlauf <em id="verlauf-anzahl">${verlaufText()}</em></div>
        <div class="reihe"><span>Löschen</span><div class="segment">${VERLAUF_ARTEN.map(([k, n]) =>
          `<button class="v-weg-e" data-art="${k}">${k === "7tage" ? "7 Tage" : n}</button>`).join("")}</div></div>
      </div>

      <div class="gruppe">
        <div class="g-titel">Daten</div>
        <div class="reihe"><span>JSON<small>Import ersetzt gleiche IDs</small></span>
          <div class="r-rechts"><button id="export" class="mini">⬇ Export</button>
          <label class="mini datei">⬆ Import<input id="import" type="file" accept=".json,application/json" hidden></label></div></div>
      </div>

      <div class="gruppe">
        <details class="klapp"><summary>Siri-Kurzbefehl</summary>
          <dl class="info klein">
            <dt>API-Key</dt><dd><code>${esc(firebaseConfig.apiKey)}</code></dd>
            <dt>Projekt-ID</dt><dd><code>${esc(firebaseConfig.projectId)}</code></dd>
            <dt>App-URL</dt><dd><code>${esc(location.origin + location.pathname)}</code></dd>
          </dl></details>
        <details class="klapp"><summary>Änderungsprotokoll</summary><pre id="changelog" class="changelog">lädt …</pre></details>
        <div class="reihe"><span class="leise-zeile">${esc(st.user?.localMode ? "Johannes (Direktstart ohne Passwort)" : (st.user?.email || ""))}</span>${st.user?.localMode ? '<button id="cloud-login" class="mini">Cloud-Anmeldung</button>' : '<button id="abmelden" class="mini rot">Abmelden</button>'}</div>
      </div>
    </section>`;

  $("#pw-schutz").onchange = ev => {
    localStorage.setItem("wrd-passwort-schutz", ev.target.checked ? "an" : "aus");
    hinweis(ev.target.checked ? "Passwortabfrage beim Start aktiviert" : "Passwortabfrage beim Start deaktiviert");
  };
  $("#ils-wache").onchange = ev => {
    localStorage.setItem("wrd-ils-wache", ev.target.checked ? "an" : "aus");
    if (ev.target.checked) { st.ilsPruef = null; starteIlsWache(); } else stoppeIlsWache();
  };
  $("#ord-standard").onclick = () => {
    if (confirm("Bereiche wieder in der Standard-Reihenfolge anzeigen?")) speichereReihenfolge([]);
  };
  inhalt.querySelectorAll(".v-weg-e").forEach(b => (b.onclick = () => {
    if (verlaufLoeschenFragen(b.dataset.art)) $("#verlauf-anzahl").textContent = verlaufText();
  }));
  $("#rate").oninput = ev => { localStorage.setItem("rate", ev.target.value); $("#rate-w").textContent = ev.target.value; };
  const fuelleStimmen = () => {
    const sel = $("#stimme"); if (!sel) return;
    const gew = localStorage.getItem("stimme") || "";
    const st2 = speechSynthesis.getVoices().filter(v => v.lang.replace("_", "-").startsWith("de"));
    const auto = besteStimme();
    sel.innerHTML = `<option value="">Automatisch (${esc(auto ? auto.name : "Deutsch")})</option>` +
      st2.map(v => `<option value="${esc(v.name)}" ${v.name === gew ? "selected" : ""}>${esc(v.name)}${v.localService ? "" : " ☁️"}</option>`).join("");
  };
  fuelleStimmen();
  speechSynthesis.onvoiceschanged = fuelleStimmen;
  $("#stimme").onchange = ev => localStorage.setItem("stimme", ev.target.value);
  $("#test-stimme").onclick = () => vorlesen("Akutes Koronarsyndrom. 12-Kanal-EKG innerhalb von 10 Minuten.");

  $("#export").onclick = () => {
    const daten = st.eintraege.map(e => ({ id: e.id, ...bereinigt(e) }));
    const blob = new Blob([JSON.stringify({ app: "Wissen RD", version: self.APP_VERSION,
      exportiert: new Date().toISOString(), eintraege: daten }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `wissen-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };
  $("#import").onchange = async ev => {
    const datei = ev.target.files[0]; if (!datei) return;
    try {
      const json = JSON.parse(await datei.text());
      const liste = Array.isArray(json) ? json : json.eintraege;
      if (!Array.isArray(liste)) throw new Error("Keine Einträge in der Datei");
      if (!confirm(`${liste.length} Einträge importieren?`)) return;
      for (let i = 0; i < liste.length; i += 400) {
        const b = writeBatch(db);
        for (const roh of liste.slice(i, i + 400)) {
          const alt = roh.id ? st.eintraege.find(x => x.id === roh.id) : null;
          // eigene / per Siri gelernte Suchbegriffe beim Überschreiben behalten
          if (alt) roh.suchbegriffe = [...new Set([...(roh.suchbegriffe || []), ...(alt.suchbegriffe || [])])];
          // vor Ort gespeicherte Klinik-Positionen haben Vorrang vor importierten
          if (alt?.geo?.quelle?.startsWith("vor Ort") || (alt && hatGeo(alt) && !hatGeo(roh))) roh.geo = alt.geo;
          await speichere(roh, alt, b);
        }
        b.set(doc(db, "meta", "stand"), { datenversion: increment(1), geaendert: serverTimestamp() }, { merge: true });
        await b.commit();
      }
      hinweis(`${liste.length} Einträge importiert`);
    } catch (err) { hinweis("Import fehlgeschlagen: " + err.message, true); }
    ev.target.value = "";
  };
  fetch("CHANGELOG.md", { cache: "no-store" }).then(r => r.text())
    .then(t => { const c = $("#changelog"); if (c) c.textContent = t; })
    .catch(() => { const c = $("#changelog"); if (c) c.textContent = "offline nicht verfügbar"; });
  if ($("#abmelden")) $("#abmelden").onclick = () => { st.forceLogin = true; signOut(auth); };
  if ($("#cloud-login")) $("#cloud-login").onclick = () => { st.forceLogin = true; zeigeLogin(); };
}

// ---------------- Vorlesen ----------------
// Beste deutsche Stimme: gewählte > Premium/Erweitert > Google > irgendeine deutsche
function besteStimme() {
  const alle = speechSynthesis.getVoices().filter(v => v.lang.replace("_", "-").startsWith("de"));
  const name = localStorage.getItem("stimme");
  return alle.find(v => v.name === name)
    || alle.find(v => /premium|erweitert|enhanced|siri/i.test(v.name + " " + v.voiceURI))
    || alle.find(v => /google/i.test(v.name))
    || alle.find(v => v.lang.replace("_", "-") === "de-DE") || alle[0] || null;
}
// Text in größere Stücke teilen (ca. 250 Zeichen, an Satzgrenzen) – flüssiger als Satz für Satz,
// aber kurz genug, dass Chrome/iOS lange Texte nicht abbrechen
function stuecke(text, max = 250) {
  const saetze = text.match(/[^.!?]+[.!?]*\s*/g) || [text];
  const out = []; let akt = "";
  for (const s of saetze) {
    if ((akt + s).length > max && akt) { out.push(akt.trim()); akt = ""; }
    akt += s;
  }
  if (akt.trim()) out.push(akt.trim());
  return out;
}
function vorlesen(text) {
  stoppeVorlesen();
  const rate = parseFloat(localStorage.getItem("rate") || "1.0");
  const stimme = besteStimme();
  const teile = stuecke(text);
  teile.forEach((s, i) => {
    const u = new SpeechSynthesisUtterance(s);
    u.lang = "de-DE"; u.rate = rate; if (stimme) u.voice = stimme;
    if (i === teile.length - 1) u.onend = setzeKnopf;
    speechSynthesis.speak(u);
  });
  setzeKnopf(true);
}
function stoppeVorlesen() { if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel(); setzeKnopf(); }
function setzeKnopf(laeuft = false) {
  const k = $("#vorlesen"); if (k) k.textContent = laeuft === true ? "⏹ Stopp" : "🔊 Vorlesen";
}

// ---------------- Service Worker & Updates ----------------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then(reg => {
    const zeigeUpdate = w => {
      const leiste = $("#update");
      leiste.hidden = false;
      leiste.onclick = () => w.postMessage("skipWaiting");
    };
    if (reg.waiting) zeigeUpdate(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w.addEventListener("statechange", () => {
        if (w.state === "installed" && navigator.serviceWorker.controller) zeigeUpdate(w);
      });
    });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update(); });
  });
  let neuGeladen = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!neuGeladen) { neuGeladen = true; location.reload(); }
  });
}
