// Builds Oakland city government meeting calendars (.ics) into docs/ for GitHub Pages.
// Sources:
//   1. Legistar public Web API — City Council and its committees (oakland.legistar.com)
//   2. oaklandca.gov Public Meetings — boards and commissions
// Run: node build.mjs
import { writeFileSync, mkdirSync } from "node:fs";

const CLIENT = "oakland";
const DAYS_BACK = 90;
const DEFAULT_HOURS = 2;
const OUT = "docs";

async function mapLimit(items, n, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await fn(queue.shift()); }));
}

const slugify = s => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const baseBody = e => cleanName(e.EventBodyName).replace(/\s+[–-]\s+.*$/, "").replace(/^Special\s+/i, "").replace(/\s*\(Cancel\w*\)\s*$/i, "").trim();

async function main() {
  const [council, boards] = await Promise.all([
    getLegistarEvents().catch(e => { console.error("Legistar failed:", e.message); return null; }),
    getCityWebsiteEvents().catch(e => { console.error("City site failed:", e.message); return null; }),
  ]);
  if (!council && !boards) throw new Error("Both sources failed; keeping previous files");
  console.log(`Legistar: ${council ? council.length : "FAILED"}  City site: ${boards ? boards.length : "FAILED"}`);

  mkdirSync(`${OUT}/bodies`, { recursive: true });
  const write = (f, evs, name) => writeFileSync(`${OUT}/${f}`, buildICS(evs, name));
  // If one source failed this run, don't overwrite its feeds with nothing
  if (council && boards) write("oakland.ics", council.concat(boards), "Oakland City Meetings");
  if (council) write("council.ics", council, "Oakland City Council & Committees");
  if (boards) write("boards.ics", boards, "Oakland Boards & Commissions");

  const groups = {};
  for (const [src, evs] of [["council", council], ["boards", boards]]) {
    if (!evs) continue;
    for (const e of evs) {
      const b = baseBody(e); if (!b) continue;
      (groups[b] ||= { src, evs: [] }).evs.push(e);
    }
  }
  for (const [b, g] of Object.entries(groups)) write(`bodies/${slugify(b)}.ics`, g.evs, `Oakland: ${b}`);

  const pagesUrl = process.env.PAGES_URL || "";
  const host = pagesUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const link = (f, label) => `<li><a href="webcal://${host}/${f}">${label}</a> · <a href="${f}">.ics</a></li>`;
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Oakland City Meeting Calendars</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;color:#222}a{color:#0b5cad}li{margin:.3rem 0}small{color:#666}</style></head><body>
<h1>Oakland City Meeting Calendars</h1>
<p>Tap a calendar on your iPhone or Mac to subscribe in Apple Calendar. Updated hourly from <a href="https://oakland.legistar.com/Calendar.aspx">Legistar</a> and the city's <a href="https://www.oaklandca.gov/Government/Meetings-Agendas/Public-Meetings">Public Meetings</a> list.</p>
<h2>Combined</h2><ul>${link("oakland.ics", "<b>All city meetings</b>")}${link("council.ics", "City Council &amp; committees")}${link("boards.ics", "Boards &amp; commissions")}</ul>
<h2>By body</h2><ul>${Object.keys(groups).sort().map(b => link(`bodies/${slugify(b)}.ics`, b.replace(/&/g, "&amp;"))).join("")}</ul>
<p><small>Unofficial. Always confirm with the official agenda.</small></p></body></html>`;
  writeFileSync(`${OUT}/index.html`, html);
  writeFileSync(`${OUT}/.nojekyll`, "");
}

// ---------- Source 1: Legistar calendar page (City Council + committees) ----------
// The Legistar Web API omits some full-Council and joint meetings, so the primary source is the
// public Calendar.aspx grid switched to "All Years" (newest first, 100 rows ≈ 6 months).
const LEG = "https://oakland.legistar.com/";
const LEG_UA = { "User-Agent": "Mozilla/5.0 (oakland-meetings-ics; +https://github.com/notkimroberts/oakland-meetings)" };

async function getLegistarEvents() {
  try {
    const evs = await getLegistarCalendar();
    if (evs.length) return evs;
    throw new Error("no rows");
  } catch (e) {
    console.error("Legistar calendar page failed, falling back to API:", e.message);
    return getLegistarApi();
  }
}

async function getLegistarCalendar() {
  const r1 = await fetch(LEG + "Calendar.aspx", { headers: LEG_UA });
  if (!r1.ok) throw new Error(`Calendar.aspx ${r1.status}`);
  const cookies = (r1.headers.getSetCookie?.() || []).map(c => c.split(";")[0]).join("; ");
  const h = await r1.text();
  const form = new URLSearchParams();
  for (const m of h.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
    const n = /name="([^"]*)"/.exec(m[0])?.[1];
    if (n) form.set(n, decode(/value="([^"]*)"/.exec(m[0])?.[1] ?? ""));
  }
  const val = "All Years";
  form.set("__EVENTTARGET", "ctl00$ContentPlaceHolder1$lstYears");
  form.set("__EVENTARGUMENT", "");
  form.set("ctl00$ContentPlaceHolder1$lstYears", val);
  form.set("ctl00_ContentPlaceHolder1_lstYears_ClientState", JSON.stringify({ logEntries: [], value: val, text: val, enabled: true, checkedIndices: [], checkedItemsTextOverflows: false }));
  const r2 = await fetch(LEG + "Calendar.aspx", {
    method: "POST", body: form.toString(),
    headers: { ...LEG_UA, Cookie: cookies, "Content-Type": "application/x-www-form-urlencoded" },
  });
  if (!r2.ok) throw new Error(`Calendar.aspx POST ${r2.status}`);
  return parseLegistarGrid(await r2.text());
}

function parseLegistarGrid(html) {
  const since = new Date(Date.now() - DAYS_BACK * 86400000);
  const out = [];
  for (const [row] of html.matchAll(/<tr[^>]*class="rg(?:Alt)?Row"[\s\S]*?<\/tr>/g)) {
    const grab = id => (new RegExp(`id="[^"]*_${id}"[^>]*>([\\s\\S]*?)<\\/(?:a|span)>`).exec(row) || [])[1];
    const href = id => { const m = new RegExp(`id="[^"]*_${id}"[^>]*href="([^"]+)"`).exec(row); return m && !/^(#|javascript:)/i.test(m[1]) ? LEG + decode(m[1]) : null; };
    const body = stripTags(grab("hypBody") || "");
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]);
    const dm = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(cells[1] || "");
    if (!body || !dm) continue;
    const date = new Date(Date.UTC(+dm[3], +dm[1] - 1, +dm[2]));
    if (date < since) continue;
    const detail = href("hypMeetingDetail");
    const ical = href("hypiCal");
    const id = (/ID=(\d+)/.exec(detail || ical || "") || [])[1];
    if (!id) continue;
    const locHtml = cells[4] || "";
    const loc = stripTags(locHtml.split(/<br\s*\/?>/i)[0] || "");
    const locNote = stripTags((/<em>([\s\S]*?)<\/em>/i.exec(locHtml) || [])[1] || "");
    out.push({
      EventId: id,
      EventBodyName: body,
      EventDate: `${dm[3]}-${pad(+dm[1])}-${pad(+dm[2])}T00:00:00`,
      EventTime: stripTags(grab("lblTime") || "") || null,
      EventLocation: loc || null,
      EventComment: locNote || null,
      EventAgendaFile: href("hypAgenda"),
      EventMinutesFile: href("hypMinutes"),
      EventDocs: [
        ["Agenda", href("hypAgenda")], ["Agenda packet", href("hypAgendaPacket")], ["Minutes", href("hypMinutes")],
      ].filter(([, u]) => u).map(([title, url]) => ({ title, url, type: "pdf" })),
      EventVideoPath: href("hypVideo"),
      EventInSiteURL: detail || LEG + "Calendar.aspx",
    });
  }
  return out;
}

// Fallback: Legistar Web API (misses some full-Council meetings)
async function getLegistarApi() {
  const since = new Date(Date.now() - DAYS_BACK * 86400000).toISOString().slice(0, 10);
  let events = [];
  for (let skip = 0; skip < 3000; skip += 1000) {
    const api = `https://webapi.legistar.com/v1/${CLIENT}/events` +
      `?$filter=EventDate ge datetime'${since}'&$orderby=EventDate&$top=1000&$skip=${skip}`;
    const res = await fetch(api);
    if (!res.ok) throw new Error(`Legistar ${res.status}`);
    const page = await res.json();
    events = events.concat(page);
    if (page.length < 1000) break;
  }
  return events;
}

// ---------- Source 2: oaklandca.gov Public Meetings (boards & commissions) ----------
// The list is an ASP.NET page: 10 meetings per page, newest first, paged by form POST.
// Each meeting's details (time, location, agenda) come from a JSON endpoint keyed by data-cvid.
const SITE = "https://www.oaklandca.gov";
const LIST_URL = SITE + "/Government/Meetings-Agendas/Public-Meetings";
const DETAIL_URL = SITE + "/OCServiceHandler.axd?url=ocsvc/City/meetings/documentrenderer&keywords=&cvid=";
const PAGE_SELECT = "ctl10$ctl00$ctl08";
const GO_BUTTON = "ctl10$ctl00$ctl09";
const MAX_LIST_PAGES = 25;
const MAX_DETAILS = 400;
const CITY_DAYS_BACK = 60;
const UA = { "User-Agent": "Mozilla/5.0 (oakland-meetings-ics)" };

function decode(s) {
  return String(s).replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&#x27;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
}
const stripTags = h => decode(h.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
function parseLongDate(s) {
  const m = /([A-Za-z]+)\.? (\d{1,2}),? (\d{4})/.exec(s || "");
  if (!m) return null;
  const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
  return mo ? { y: +m[3], mo, da: +m[2] } : null;
}

function parseListing(html) {
  const out = [];
  const re = /data-cvid="([0-9a-f-]{36})"[\s\S]*?class="minutes-date">([^<]+)<[\s\S]*?class="meeting-type">([^<]+)</gi;
  let m;
  while ((m = re.exec(html))) {
    const date = parseLongDate(m[2]);
    if (date) out.push({ cvid: m[1], date, name: decode(m[3]).trim() });
  }
  return out;
}

// Collect the form's fields so later pages can be requested by POST
function formFields(html) {
  const form = (/<form\b[\s\S]*?<\/form>/i.exec(html) || [html])[0];
  const f = new URLSearchParams();
  for (const m of form.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0];
    const type = (/type="([^"]*)"/i.exec(tag) || [])[1] || "text";
    const name = (/name="([^"]*)"/i.exec(tag) || [])[1];
    if (!name || !/^(hidden|text|search)$/i.test(type)) continue;
    f.set(decode(name), decode((/value="([^"]*)"/i.exec(tag) || [, ""])[1]));
  }
  for (const m of form.matchAll(/<select\b[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/select>/gi)) {
    const sel = /<option[^>]*selected[^>]*value="([^"]*)"|<option[^>]*value="([^"]*)"[^>]*selected/i.exec(m[2]);
    f.set(decode(m[1]), sel ? decode(sel[1] ?? sel[2]) : "");
  }
  return f;
}

// Every document file linked from a meeting (agenda, packets, staff reports, minutes…)
function parseDocs(h) {
  const docs = [], seen = new Set();
  const re = /<h3[^>]*>([\s\S]*?)<\/h3>|<a\b[^>]*href="([^"]*\/files\/[^"]+)"[^>]*>([\s\S]*?)<\/a>(\s*<span[^>]*>\s*\(([^)]*)\))?/gi;
  let heading = "", m;
  while ((m = re.exec(h))) {
    if (m[1] !== undefined) { heading = stripTags(m[1]); continue; }
    const url = decode(m[2]).startsWith("http") ? decode(m[2]) : SITE + decode(m[2]);
    if (seen.has(url) || /zipall/i.test(url)) continue;
    seen.add(url);
    let title = stripTags(m[3]);
    if (!title || /^(pdf|view|download|word|html|accessible)\b/i.test(title) || title.length < 4) title = heading || "Document";
    const ext = (/\.([a-z0-9]{2,5})(?:$|\?)/i.exec(url) || [])[1];
    docs.push({ title, url, type: ext ? ext.toLowerCase() : null });
  }
  return docs;
}

function parseDetailHtml(h) {
  const first = (/<div class="meeting-container">\s*<p>([\s\S]*?)<\/p>/i.exec(h) || [])[1] || "";
  const note = stripTags(first);
  const time = /class='meeting-time'>[\s\S]*?<\/h3>\s*([^<]+)/i.exec(h) || /class="meeting-time">[\s\S]*?<\/h3>\s*([^<]+)/i.exec(h);
  let start = null, end = null;
  if (time) {
    const t = time[1].match(/\d{1,2}:\d{2}\s*[AP]M/gi) || [];
    start = t[0] || null; end = t[1] || null;
  }
  // Location: the paragraph that carries the "View Map" link
  const locP = (/<p>((?:(?!<p>)[\s\S])*?)<a [^>]*maps\.google[^>]*>View Map/i.exec(h) || [])[1];
  let location = locP ? stripTags(locP).replace(/^Meeting Location:\s*/i, "").replace(/\s*,\s*/g, ", ") : null;
  if (location && location.length < 12) location = null; // just "Oakland, CA"
  const zoom = (/href="(https:\/\/[^"]*zoom\.us\/[^"]+)"/i.exec(h) || [])[1];
  const docs = parseDocs(h);
  const agenda = (docs.find(d => /agenda/i.test(d.title)) || docs[0] || {}).url || null;
  return {
    note, start, end, location, zoom, agenda, docs,
    cancelled: /\bcancel+(ed|ation)\b/i.test(note),
  };
}

async function getCityWebsiteEvents() {
  const now = new Date(Date.now() - 8 * 3600000);
  const n8 = d => d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
  const ymd = x => x.y * 10000 + x.mo * 100 + x.da;
  const todayN = n8(now), cutoffN = n8(new Date(now - CITY_DAYS_BACK * 86400000));

  const res1 = await fetch(LIST_URL, { headers: UA });
  if (!res1.ok) throw new Error(`city list ${res1.status}`);
  const html1 = await res1.text();
  let items = parseListing(html1);
  const fields = formFields(html1);

  for (let n = 2; n <= MAX_LIST_PAGES; n++) {
    if (!items.length || Math.min(...items.map(i => ymd(i.date))) < cutoffN) break;
    const body = new URLSearchParams(fields);
    body.set(PAGE_SELECT, String(n)); body.set(GO_BUTTON, "Go");
    const r = await fetch(LIST_URL, {
      method: "POST", body: body.toString(),
      headers: { ...UA, "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (!r.ok) break;
    const page = parseListing(await r.text());
    if (!page.length || page[0].cvid === items[0].cvid) break; // paging not honored
    items = items.concat(page);
  }

  const seen = new Set();
  items = items.filter(i => ymd(i.date) >= cutoffN && !seen.has(i.cvid) && seen.add(i.cvid));

  // Details: upcoming first (soonest first), then recent past
  const ordered = [
    ...items.filter(i => ymd(i.date) >= todayN).sort((a, b) => ymd(a.date) - ymd(b.date)),
    ...items.filter(i => ymd(i.date) < todayN),
  ].slice(0, MAX_DETAILS);
  await mapLimit(ordered, 6, async i => {
    try {
      const r = await fetch(DETAIL_URL + i.cvid, { headers: UA });
      const j = await r.json();
      if (j && j.html) i.detail = parseDetailHtml(j.html);
    } catch { /* keep listing data */ }
  });

  return items.map(i => {
    const d = i.detail || {};
    const note = d.note && d.note.length < 120 && !/^regular( meeting)?$/i.test(d.note) ? d.note : null;
    let name = i.name;
    const sub = /\b((?:(?:[A-Z][\w&'-]*|&|of|and)\s+)+Committee)\b/.exec(d.note || "");
    if (sub && !/committee/i.test(name)) name += ` – ${sub[1]}`;
    else if (note && /special/i.test(note) && !/special/i.test(name)) name = `Special ${name}`;
    return {
      EventId: "web-" + i.cvid,
      EventBodyName: name,
      EventDate: `${i.date.y}-${pad(i.date.mo)}-${pad(i.date.da)}T00:00:00`,
      EventTime: d.start || null,
      EventEndTime: d.end || null,
      EventLocation: d.location || null,
      EventAgendaFile: d.agenda || null,
      EventDocs: d.docs || [],
      EventZoom: d.zoom || null,
      EventComment: d.cancelled ? ("Cancelled. " + (d.note || "")).trim() : (d.note && d.note.length >= 120 ? d.note : null),
      EventInSiteURL: LIST_URL,
    };
  });
}

function cleanName(s) { return (s || "").replace(/^\*+/, "").trim(); }

function esc(s) {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

// Fold lines to 75 octets per RFC 5545
function fold(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out = []; let cur = ""; let len = 0; let limit = 75;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (len + n > limit) { out.push(cur); cur = ""; len = 0; limit = 74; }
    cur += ch; len += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const pad = n => String(n).padStart(2, "0");

function parseStart(e) {
  const d = (e.EventDate || "").slice(0, 10); // YYYY-MM-DD
  const m = /(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(e.EventTime || "");
  if (!d) return null;
  const [y, mo, da] = d.split("-").map(Number);
  if (!m) return { allDay: true, y, mo, da };
  let h = Number(m[1]) % 12; if (m[3].toUpperCase() === "PM") h += 12;
  return { allDay: false, y, mo, da, h, mi: Number(m[2]) };
}

function localStamp(y, mo, da, h, mi) {
  // normalize overflow (e.g. 23:00 + 2h) via UTC math on wall-clock values
  const t = new Date(Date.UTC(y, mo - 1, da, h, mi));
  return `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}00`;
}

const VTIMEZONE = [
  "BEGIN:VTIMEZONE", "TZID:America/Los_Angeles",
  "BEGIN:DAYLIGHT", "TZOFFSETFROM:-0800", "TZOFFSETTO:-0700", "TZNAME:PDT",
  "DTSTART:19700308T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "END:DAYLIGHT",
  "BEGIN:STANDARD", "TZOFFSETFROM:-0700", "TZOFFSETTO:-0800", "TZNAME:PST",
  "DTSTART:19701101T020000", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU", "END:STANDARD",
  "END:VTIMEZONE",
];

function buildICS(events, calName = "Oakland City Meetings") {
  const STAMP = "20260101T000000Z";
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Oakland Legistar Feed//EN",
    "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(calName)}`, "X-WR-TIMEZONE:America/Los_Angeles",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H",
    ...VTIMEZONE,
  ];

  for (const e of events) {
    const s = parseStart(e);
    if (!s) continue;
    const name = cleanName(e.EventBodyName);
    const text = `${name} ${e.EventComment || ""} ${e.EventLocation || ""}`;
    const cancelled = /cancel/i.test(text);
    const desc = [
      e.EventComment,
      ...(e.EventDocs && e.EventDocs.length
        ? ["Documents:", ...e.EventDocs.map(d => `• ${d.title}: ${d.url}`)]
        : [e.EventAgendaFile && `Agenda: ${e.EventAgendaFile}`, e.EventMinutesFile && `Minutes: ${e.EventMinutesFile}`]),
      e.EventVideoPath && `Video: ${e.EventVideoPath}`,
      e.EventZoom && `Join online: ${e.EventZoom}`,
      e.EventInSiteURL && `Details: ${e.EventInSiteURL}`,
      e.EventAgendaStatusName && `Agenda status: ${e.EventAgendaStatusName}`,
    ].filter(Boolean).join("\n");

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${/^\d+$/.test(String(e.EventId)) && String(e.EventId).length > 6 ? "legistar-mtg-" : String(e.EventId).startsWith("web-") ? "" : "legistar-" + CLIENT + "-"}${e.EventId}@oakland-feed`);
    lines.push(`DTSTAMP:${e.EventLastModifiedUtc ? e.EventLastModifiedUtc.replace(/[-:]/g, "").replace(/\.\d+/, "") + "Z" : STAMP}`);
    if (e.EventLastModifiedUtc) {
      lines.push(`LAST-MODIFIED:${e.EventLastModifiedUtc.replace(/[-:]/g, "").replace(/\.\d+/, "")}Z`);
    }
    if (s.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${s.y}${pad(s.mo)}${pad(s.da)}`);
    } else {
      lines.push(`DTSTART;TZID=America/Los_Angeles:${localStamp(s.y, s.mo, s.da, s.h, s.mi)}`);
      const e2 = /(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(e.EventEndTime || "");
      let eh = s.h + DEFAULT_HOURS, emi = s.mi;
      if (e2) { eh = Number(e2[1]) % 12 + (e2[3].toUpperCase() === "PM" ? 12 : 0); emi = Number(e2[2]); if (eh * 60 + emi <= s.h * 60 + s.mi) eh += 24; }
      lines.push(`DTEND;TZID=America/Los_Angeles:${localStamp(s.y, s.mo, s.da, eh, emi)}`);
    }
    lines.push(`SUMMARY:${esc((cancelled && !/cancel/i.test(name) ? "CANCELLED: " : "") + name)}`);
    if (e.EventLocation) lines.push(`LOCATION:${esc(e.EventLocation)}`);
    if (desc) lines.push(`DESCRIPTION:${esc(desc)}`);
    if (e.EventInSiteURL) lines.push(`URL:${e.EventInSiteURL}`);
    const mime = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", doc: "application/msword", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
    for (const d of e.EventDocs || []) {
      const fmt = mime[d.type] ? `;FMTTYPE=${mime[d.type]}` : "";
      lines.push(`ATTACH${fmt};X-APPLE-FILENAME="${d.title.replace(/["\\\r\n]/g, "")}":${d.url}`);
    }
    lines.push(`STATUS:${cancelled ? "CANCELLED" : "CONFIRMED"}`);
    if (!cancelled) {
      lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${esc(cleanName(e.EventBodyName))}`, "TRIGGER:-PT10M", "END:VALARM");
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

await main();
