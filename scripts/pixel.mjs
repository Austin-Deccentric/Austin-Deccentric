// Draws the "pixel studio" profile README images from site/data.json into site/pixel/
// Optional: WRAPPED_LAT, WRAPPED_LON (weather in the window), PIXEL_DIR (output folder),
// PIXEL_CONFIG (default pixel.json: { projects: [{ repo, name, description, url }], about: [lines] })

import { readFile, writeFile, mkdir } from "node:fs/promises";

const data = JSON.parse(await readFile(process.env.WRAPPED_OUT || "site/data.json", "utf8"));
const DIR = process.env.PIXEL_DIR || "site/pixel";
const LAT = process.env.WRAPPED_LAT || "6.45";
const LON = process.env.WRAPPED_LON || "3.39";
const config = await readFile(process.env.PIXEL_CONFIG || "pixel.json", "utf8").then(JSON.parse, () => ({}));
const C = { panel: "#151b23", line: "#262c36", ink: "#f0f6fc", dim: "#9198a1", empty: "#212830", green: "#3fb950" };
const MONO = "ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,monospace";
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI','Helvetica Neue',sans-serif";

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const r = (x, y, w, h, fill, extra = "") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${extra}/>`;
const panel = (w, h) => `<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="12" fill="${C.panel}" stroke="${C.line}"/>`;
const svg = (w, h, label, body, style = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">` +
  `<title>${esc(label)}</title><style>${style}@media (prefers-reduced-motion: reduce){*{animation:none!important}}</style>${body}</svg>`;
const hex = (c) => (c.length === 4 ? "#" + [...c.slice(1)].map((x) => x + x).join("") : c);
const mix = (a, b, t) =>
  "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex(a).slice(i, i + 2), 16) * (1 - t) + parseInt(hex(b).slice(i, i + 2), 16) * t).toString(16).padStart(2, "0")).join("");
const hash = (s) => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };
const k = (n) => (n >= 1e4 ? Math.round(n / 1e3) + "K" : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K" : String(n));

// 3x5 pixel font, rows top to bottom
const FONT = {
  A: "010101111101101", B: "110101110101110", C: "011100100100011", D: "110101101101110", E: "111100110100111",
  F: "111100110100100", G: "011100101101011", H: "101101111101101", I: "111010010010111", J: "001001001101010",
  K: "101101110101101", L: "100100100100111", M: "101111111101101", N: "110101101101101", O: "010101101101010",
  P: "110101110100100", Q: "010101101110011", R: "110101110101101", S: "011100010001110", T: "111010010010010",
  U: "101101101101111", V: "101101101101010", W: "101101111111101", X: "101101010101101", Y: "101101010010010",
  Z: "111001010100111", 0: "111101101101111", 1: "010110010010111", 2: "111001111100111", 3: "111001111001111",
  4: "101101111001001", 5: "111100111001111", 6: "111100111101111", 7: "111001001001001", 8: "111101111101111",
  9: "111101111001111", ".": "000000000000010", ">": "100010001010100", "-": "000000111000000", " ": "000000000000000",
};
for (const [ch, g] of Object.entries(FONT)) if (!/^[01]{15}$/.test(g)) throw new Error(`bad glyph ${ch}`);
const textW = (t, s) => t.length * 4 * s - s;
function pixelText(text, x, y, s, fill, extra = "") {
  let d = "";
  [...text.toUpperCase()].forEach((ch, i) => {
    const g = FONT[ch] || FONT[" "];
    for (let b = 0; b < 15; b++) if (g[b] === "1") d += `M${x + i * 4 * s + (b % 3) * s} ${y + Math.floor(b / 3) * s}h${s}v${s}h-${s}z`;
  });
  return `<path d="${d}" fill="${fill}" shape-rendering="crispEdges"${extra}/>`;
}

function disc(cx, cy, rad, fill) {
  let out = "";
  for (let dy = -rad; dy < rad; dy++) {
    const w = Math.round(2 * Math.sqrt(rad * rad - (dy + 0.5) ** 2));
    out += r(cx - Math.floor(w / 2), cy + dy, w, 1, fill);
  }
  return out;
}

// ---------- time + weather ----------
const parts = Object.fromEntries(
  new Intl.DateTimeFormat("en-GB", { timeZone: data.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map((p) => [p.type, Number(p.value)])
);

async function weather() {
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&current=weather_code,is_day`, { signal: AbortSignal.timeout(10000) });
    const { current } = await res.json();
    const code = current.weather_code; // WMO: 0-1 clear, 2-48 cloud/fog, 51+ rain/snow/storm
    return { day: current.is_day === 1, kind: code >= 51 ? "rain" : code >= 2 ? "cloudy" : "clear" };
  } catch (e) {
    console.error(`Weather unavailable, drawing a clear sky: ${e.message}`);
    return { day: parts.hour >= 6 && parts.hour < 18, kind: "clear" };
  }
}

// ---------- room (880x448, drawn on a 220x112 grid at 4x) ----------
function room(w) {
  const sky = (w.day ? { clear: "#7cc4ff", cloudy: "#9fb3c8", rain: "#6b7d91" } : { clear: "#14203a", cloudy: "#1d2638", rain: "#1a2130" })[w.kind];
  const cloud = w.kind === "rain" ? "#8a96a3" : w.day ? "#ffffff" : "#3a4660";
  let win = r(16, 12, 56, 38, sky);
  if (w.kind !== "rain") win += w.day ? disc(28, 21, 5, "#ffd84d") : disc(28, 21, 5, "#e6e1c5") + disc(30, 19, 5, sky);
  if (!w.day && w.kind === "clear")
    [[22, 34], [36, 16], [50, 27], [64, 15], [44, 42], [66, 38]].forEach(([x, y], i) => (win += r(x, y, 1, 1, "#fff", ` class="twinkle" style="animation-delay:-${i * 0.7}s"`)));
  const clouds = w.kind === "clear" ? 1 : 3;
  for (let i = 0; i < clouds; i++)
    win += `<g class="drift" style="animation-delay:-${i * 9}s">${r(41, 15 + (i % 2) * 9, 6, 2, cloud)}${r(38, 17 + (i % 2) * 9, 13, 3, cloud)}</g>`;
  if (w.kind === "rain")
    for (let i = 0; i < 14; i++) win += r(18 + i * 4, 4 + ((i * 7) % 12), 1, 3, "#a9c7e8", ` class="drop" style="animation-delay:-${(i * 0.13).toFixed(2)}s"`);

  const langs = data.languages.slice(0, 8);
  let books = "";
  langs.forEach((l, i) => {
    const h = Math.min(14, 9 + Math.round(l.share * 10));
    books += r(154 + i * 6, 26 - h, 5, h, hex(l.color)) + r(154 + i * 6, 28 - h, 5, 1, "#000", ' fill-opacity=".25"') + r(154 + i * 6, 23, 5, 1, "#000", ' fill-opacity=".25"');
  });

  const recent = data.recent?.length
    ? data.recent.filter((c) => !c.message.startsWith("Merge ")).map((c) => `${c.sha} ${c.message}`)
    : data.repos.filter((x) => !x.private).map((x) => `${x.name}: ${x.commits} commits`);
  const lines = ["$ git log --oneline", ...recent.slice(0, 8)].map((l) => cut(l, 33));
  const LH = 3.4;
  const screenText = [...lines, ...lines]
    .map((l, i) => `<text x="119.5" y="${(37.5 + i * LH).toFixed(1)}" fill="${i % lines.length === 0 ? "#c9d1d9" : "#7ee787"}">${esc(l)}</text>`).join("");

  const mAng = (parts.minute / 60) * 2 * Math.PI;
  const hAng = (((parts.hour % 12) + parts.minute / 60) / 12) * 2 * Math.PI;
  const hand = (a, len) => `<line x1="95" y1="19" x2="${(95 + Math.sin(a) * len).toFixed(2)}" y2="${(19 - Math.cos(a) * len).toFixed(2)}" stroke="#2b2118" stroke-width="1.2" stroke-linecap="round"/>`;

  let stripes = "";
  for (let x = 0; x < 220; x += 10) stripes += r(x, 0, 5, 78, "#232a3b", ' fill-opacity=".35"');

  const body = `
<defs><clipPath id="frame"><rect width="880" height="448" rx="12"/></clipPath>
<clipPath id="win"><rect x="16" y="12" width="56" height="38"/></clipPath>
<clipPath id="screen"><rect x="118" y="34" width="54" height="24"/></clipPath></defs>
<g clip-path="url(#frame)"><g transform="scale(4)" shape-rendering="crispEdges">
${r(0, 0, 220, 80, "#1c2130")}${stripes}${r(0, 78, 220, 2, "#563a27")}
${r(0, 80, 220, 32, "#3a2c24")}${[88, 97, 106].map((y) => r(0, y, 220, 1, "#33261f")).join("")}${[30, 90, 150, 200].map((x, i) => r(x + (i % 2) * 14, 81 + (i % 3) * 9, 1, 7, "#33261f")).join("")}
${w.day ? "" : r(0, 0, 220, 112, "#000", ' fill-opacity=".3"')}
${w.day ? '<polygon points="16,80 72,80 86,112 6,112" fill="#fff6c8" fill-opacity=".06"/>' : ""}
${r(14, 10, 60, 42, "#11151d")}<g clip-path="url(#win)">${win}</g>${r(43, 12, 2, 38, "#11151d")}${r(16, 30, 56, 2, "#11151d")}${r(11, 52, 66, 3, "#6b4a32")}
<g class="sway">${r(63, 37, 1, 9, "#2ea043")}${r(60, 39, 3, 2, "#2ea043")}${r(64, 36, 3, 2, "#3fb950")}${r(58, 42, 3, 2, "#3fb950")}${r(64, 41, 4, 2, "#2ea043")}</g>
${r(60, 46, 7, 6, "#9a5b3a")}${r(59, 46, 9, 1, "#7a4529")}
${disc(95, 19, 9, "#2b2118")}${disc(95, 19, 8, "#f4e9d4")}${r(94, 12, 2, 1, "#2b2118")}${r(94, 25, 2, 1, "#2b2118")}${r(88, 18, 1, 2, "#2b2118")}${r(101, 18, 1, 2, "#2b2118")}
<g shape-rendering="auto">${hand(hAng, 4)}${hand(mAng, 6)}</g>
${books}${r(150, 26, 60, 2, "#6b4a32")}${r(150, 28, 60, 1, "#563a27")}${r(154, 29, 2, 4, "#563a27")}${r(204, 29, 2, 4, "#563a27")}
${r(96, 64, 118, 3, "#6b4a32")}${r(96, 67, 118, 2, "#563a27")}${r(100, 69, 4, 31, "#563a27")}${r(206, 69, 4, 31, "#563a27")}
${r(116, 32, 58, 28, "#3b4252")}${r(118, 34, 54, 24, "#0b1220")}${r(142, 60, 6, 2, "#3b4252")}${r(136, 62, 18, 2, "#3b4252")}
<g clip-path="url(#screen)" shape-rendering="auto" style="font:2.6px ${MONO}"><g class="scroll">${screenText}</g></g>
<polygon class="flicker" points="100,48 110,48 116,64 94,64" fill="#f2cc60" fill-opacity=".16"/>
${r(102, 42, 6, 2, "#f2cc60")}${r(100, 44, 10, 4, "#f2cc60")}${r(103, 48, 4, 1, "#fff6c8")}${r(104, 48, 2, 14, "#3b4252")}${r(101, 62, 8, 2, "#3b4252")}
${r(178, 58, 6, 6, "#d9d2c3")}${r(184, 59, 2, 1, "#d9d2c3")}${r(185, 60, 1, 2, "#d9d2c3")}${r(184, 62, 2, 1, "#d9d2c3")}
${[179, 181, 183].map((x, i) => r(x, 54 - (i % 2) * 2, 1, 2, "#fff", ` class="steam" style="animation-delay:-${i * 0.6}s"`)).join("")}
${r(26, 104, 52, 5, "#4a2f45")}${r(28, 106, 48, 1, "#6b4560")}
<g class="tail">${r(31, 101, 10, 2, "#c47f3a")}${r(30, 99, 2, 2, "#c47f3a")}</g>
<g class="breathe">${r(40, 96, 18, 8, "#e8a65d")}${r(44, 96, 2, 3, "#c47f3a")}${r(48, 96, 2, 3, "#c47f3a")}${r(52, 96, 2, 3, "#c47f3a")}
${r(56, 93, 9, 8, "#e8a65d")}${r(56, 91, 2, 2, "#e8a65d")}${r(63, 91, 2, 2, "#e8a65d")}${r(58, 96, 2, 1, "#2b2118")}${r(62, 96, 2, 1, "#2b2118")}${r(60, 98, 1, 1, "#c47f3a")}</g>
${[0, 1, 2].map((i) => pixelText("z", 66 + i * 3, 86 - i * 4, 1, "#c9d1d9", ` class="zzz" style="animation-delay:-${i}s"`)).join("")}
</g>
<text x="866" y="438" text-anchor="end" font-family="${SANS}" font-size="10" font-weight="600" fill="#fff" fill-opacity=".45">@${esc(data.user.login)} · ${data.year}</text></g>`;

  const style = `
.drift{animation:drift 26s linear infinite}@keyframes drift{from{transform:translateX(-46px)}to{transform:translateX(46px)}}
.drop{animation:drop .8s linear infinite}@keyframes drop{to{transform:translateY(44px)}}
.twinkle{animation:twinkle 2.4s steps(1) infinite}@keyframes twinkle{50%{opacity:.2}}
.sway{transform-box:fill-box;transform-origin:50% 100%;animation:sway 4s ease-in-out infinite}@keyframes sway{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(4deg)}}
.breathe{transform-box:fill-box;transform-origin:50% 100%;animation:breathe 3.2s ease-in-out infinite}@keyframes breathe{50%{transform:scaleY(1.07)}}
.tail{transform-box:fill-box;transform-origin:100% 50%;animation:tail 2.2s ease-in-out infinite}@keyframes tail{0%,100%{transform:rotate(0)}50%{transform:rotate(-12deg)}}
.zzz{animation:zzz 3s linear infinite}@keyframes zzz{0%{transform:translateY(0);opacity:0}30%{opacity:.8}100%{transform:translateY(-8px);opacity:0}}
.steam{animation:steam 1.8s linear infinite}@keyframes steam{0%{transform:translateY(0);opacity:0}40%{opacity:.6}100%{transform:translateY(-6px);opacity:0}}
.flicker{animation:flicker 5s steps(1) infinite}@keyframes flicker{92%{fill-opacity:.08}94%{fill-opacity:.16}96%{fill-opacity:.1}}
.scroll{animation:scroll ${lines.length * 2}s linear infinite}@keyframes scroll{to{transform:translateY(-${(lines.length * LH).toFixed(1)}px)}}`;
  return svg(880, 448, `${data.user.name || data.user.login}'s pixel studio`, body, style);
}

// ---------- stats HUD ----------
function hud() {
  const t = data.totals;
  const stats = [
    ["COMMITS", k(t.commits), "#3fb950"], ["PULL REQS", k(t.pullRequests), "#a371f7"],
    ["ACTIVE DAYS", String(t.activeDays), "#58a6ff"], ["BEST STREAK", `${data.streaks.longest.length}D`, "#f0883e"],
  ];
  const body = panel(880, 84) + stats.map(([label, v, accent], i) => {
    const cx = 110 + i * 220, lx = cx - textW(label, 2) / 2 + 7;
    return (i ? r(i * 220, 18, 1, 48, C.line) : "") + pixelText(v, cx - textW(v, 4) / 2, 16, 4, C.ink) +
      r(lx - 14, 54, 6, 6, accent, ' shape-rendering="crispEdges"') + pixelText(label, lx, 52, 2, C.dim);
  }).join("");
  return svg(880, 84, stats.map(([l, v]) => `${l} ${v}`).join(", "), body);
}

// ---------- section header ----------
function header(title) {
  const x = 4 + textW(`> ${title}`, 4) + 10;
  const body = pixelText(">", 4, 10, 4, C.green) + pixelText(title, 36, 10, 4, C.ink) +
    r(x, 10, 12, 20, C.green, ' class="blink"') + r(x + 26, 19, 876 - x - 26, 2, C.line);
  return svg(880, 40, title, body, ".blink{animation:blink 1s steps(1) infinite}@keyframes blink{50%{opacity:0}}");
}

// ---------- project card (430x168) ----------
function wrap(s, n, max) {
  const lines = [""];
  for (const word of s.split(/\s+/)) {
    const next = `${lines.at(-1)} ${word}`.trim();
    if (next.length > n && lines.at(-1)) lines.push(word); else lines[lines.length - 1] = next;
  }
  const out = lines.slice(0, max).map((l) => cut(l, n));
  if (lines.length > max) out[max - 1] = cut(out[max - 1], n - 1) + "…";
  return out;
}

function card(repo, maxCommits) {
  const col = hex(repo.language?.color || "#8b949e");
  const lang = repo.language?.name || "Code";
  const h = hash(repo.name);
  let cells = "";
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 3; x++)
      if ((h >> (y * 3 + x)) & 1)
        for (const xx of new Set([x, 4 - x])) cells += r(30 + xx * 16, 44 + y * 16, 16, 16, (h >> (15 + y)) & 1 ? col : mix(col, "#0d1117", 0.35));
  const desc = wrap(repo.description || `A ${lang} project.`, 40, 2);
  const filled = Math.max(1, Math.round((10 * repo.commits) / maxCommits));
  let squares = "";
  for (let i = 0; i < 10; i++) squares += r(140 + i * 14, 118, 10, 10, i < filled ? C.green : C.empty, i < filled ? ` rx="2" fill-opacity="${(0.45 + (0.55 * (i + 1)) / filled).toFixed(2)}"` : ' rx="2"');
  const meta = repo.commits ? `${repo.commits} commits${repo.stars ? ` · ★ ${repo.stars}` : ""}` : "";
  const body = panel(430, 168) +
    `<g class="bob"><rect x="20" y="34" width="100" height="100" rx="8" fill="${mix(col, "#0d1117", 0.7)}"/><g shape-rendering="crispEdges">${cells}</g></g>` +
    `<text x="140" y="50" font-family="${MONO}" font-size="15" font-weight="700" fill="${C.ink}">${esc(cut(repo.name, 30))}</text>` +
    desc.map((l, i) => `<text x="140" y="${76 + i * 18}" font-family="${SANS}" font-size="13" fill="${C.dim}">${esc(l)}</text>`).join("") +
    squares +
    `<text x="140" y="152" font-family="${MONO}" font-size="12" fill="${C.dim}">${esc(meta)}</text>` +
    `<circle cx="${Math.round(410 - lang.length * 7.3 - 9)}" cy="148" r="5" fill="${col}"/>` +
    `<text x="410" y="152" text-anchor="end" font-family="${MONO}" font-size="12" fill="${C.dim}">${esc(lang)}</text>`;
  return svg(430, 168, `${repo.name}: ${repo.description || lang}`, body, ".bob{animation:bob 3s ease-in-out infinite}@keyframes bob{50%{transform:translateY(-4px)}}");
}

// ---------- about card ----------
function about(lines) {
  const H = 60 + lines.length * 32;
  const ball = disc(8, 8, 8, C.ink) + r(7, 6, 3, 3, C.panel) + r(2, 9, 2, 3, C.panel) + r(13, 9, 2, 3, C.panel) + r(4, 2, 2, 2, C.panel) + r(11, 2, 2, 2, C.panel) + r(6, 13, 4, 2, C.panel);
  const body = panel(880, H) + pixelText("WHAT I CARE ABOUT", 28, 20, 2, C.green) +
    lines.map((l, i) => r(28, 54 + i * 32, 8, 8, C.green) + `<text x="48" y="${63 + i * 32}" font-family="${SANS}" font-size="15" fill="${C.ink}">${esc(cut(l, 92))}</text>`).join("") +
    `<ellipse cx="804" cy="${H - 22}" rx="22" ry="4" fill="#000" fill-opacity=".35"/>` +
    `<g class="bounce"><g transform="translate(772 ${H - 100}) scale(4)" shape-rendering="crispEdges">${ball}</g></g>`;
  return svg(880, H, `What I care about: ${lines.join("; ")}`, body,
    ".bounce{animation:bounce 1.4s cubic-bezier(.5,0,.5,1) infinite alternate}@keyframes bounce{from{transform:translateY(-26px)}to{transform:translateY(0)}}");
}

// ---------- contribution log (last 26 weeks) ----------
function log() {
  const counts = new Map(data.days.map((d) => [d.date, d.count]));
  const todayStr = new Intl.DateTimeFormat("en-CA", { timeZone: data.timezone }).format(new Date());
  const endStr = todayStr < `${data.year}-12-31` ? todayStr : `${data.year}-12-31`;
  const end = new Date(`${endStr}T00:00:00Z`);
  const start = new Date(end - (end.getUTCDay() + 25 * 7) * 864e5); // Sunday, 26 columns back
  const cells = [];
  for (let c = 0; c < 26; c++)
    for (let d = 0; d < 7; d++) {
      const date = new Date(+start + (c * 7 + d) * 864e5);
      if (date > end) continue;
      const iso = date.toISOString().slice(0, 10);
      cells.push({ c, d, iso, n: counts.get(iso) || 0 });
    }
  const max = Math.max(1, ...cells.map((x) => x.n));
  const shade = (n) => (!n ? C.empty : ["#0e4429", "#006d32", "#26a641", "#39d353"][Math.min(3, Math.floor((4 * n) / (max + 1)))]);
  const total = cells.reduce((s, x) => s + x.n, 0);
  const left = [
    [k(total), "CONTRIBUTIONS", 44], [`${data.streaks.longest.length}D`, "BEST STREAK", 100], [k(data.totals.contributions), `IN ${data.year}`, 156],
  ].map(([v, l, y]) => pixelText(v, 28, y, 4, C.ink) + pixelText(l, 28, y + 26, 2, C.dim)).join("");
  const body = panel(880, 220) + pixelText("LAST 26 WEEKS", 28, 20, 2, C.green) + left +
    cells.map((x) => r(264 + x.c * 22, 33 + x.d * 22, 18, 18, shade(x.n), ` rx="3"${x.iso === endStr ? ' class="pulse"' : ""}`)).join("");
  return svg(880, 220, `${total} contributions in the last 26 weeks, best streak ${data.streaks.longest.length} days, ${data.totals.contributions} in ${data.year}`, body,
    ".pulse{animation:pulse 2s ease-in-out infinite}@keyframes pulse{50%{opacity:.4}}");
}

// ---------- write ----------
const w = await weather();
// Picks from pixel.json (live commit counts come from data.json), else top public repos
const projects = config.projects
  ? config.projects.map((p) => ({ commits: 0, stars: 0, ...data.repos.find((x) => x.fullName === p.repo), ...p }))
  : data.repos.filter((x) => !x.private).slice(0, 4); // private repos 404 for profile visitors
const maxCommits = Math.max(1, ...projects.map((x) => x.commits));
const files = { "room.svg": room(w), "hud.svg": hud(), "projects.svg": header("PROJECTS"), "log.svg": log() };
projects.forEach((p, i) => (files[`card-${i}.svg`] = card(p, maxCommits)));
if (config.about) files["about.svg"] = about(config.about);

await mkdir(DIR, { recursive: true });
for (const [name, content] of Object.entries(files)) await writeFile(`${DIR}/${name}`, content);
console.log(`Wrote ${Object.keys(files).length} files to ${DIR}/ (${w.day ? "day" : "night"}, ${w.kind}).`);
