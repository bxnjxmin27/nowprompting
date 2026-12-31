// Draws every image in assets/: one animated GIF per agent and activity, and the logo badges. Needs ffmpeg.
import { Resvg } from "@resvg/resvg-js";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const SIZE = 256;
const FRAMES = 24;
const FPS = 12.5;
const out = new URL("../assets/", import.meta.url).pathname;

const COLORS: Record<string, [string, string]> = {
  claude: ["#f3a583", "#d96f45"],
  codex: ["#a7b8ff", "#5f74f2"],
  opencode: ["#f4f4f5", "#b4b4bd"],
  antigravity: ["#7fe0ff", "#2f8ff0"],
  cursor: ["#ffe08a", "#f0ac2b"],
  vibe: ["#ffa06b", "#f0431a"],
  qwen: ["#eab0ff", "#a540ee"],
  grok: ["#d6c4ff", "#9468f0"],
  gemini: ["#9fd0ff", "#7a7cf5"],
  agent: ["#9ff0c4", "#2fbf7d"],
};

/** Files in @lobehub/icons-static-svg. */
const LOGOS: Record<string, string> = {
  claude: "claudecode-color",
  codex: "codex-color",
  opencode: "opencode",
  antigravity: "antigravity-color",
  cursor: "cursor",
  vibe: "mistral-color",
  qwen: "qwen-color",
  grok: "grok",
  gemini: "geminicli-color",
};

const wave = (t: number, phase = 0) => Math.sin((t + phase) * Math.PI * 2);
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const n = (v: number) => v.toFixed(2);

interface Pose { x?: number; y?: number; scale?: number; look?: [number, number]; blink?: boolean; squash?: number; happy?: boolean }

/** The mascot: a text cursor with eyes. x/y is the middle of its foot. */
function cursor({ x = 128, y = 206, scale = 1, look = [0, 0], blink = false, squash = 0, happy = false }: Pose): string {
  const w = 62 * (1 + squash * 0.25);
  const h = 104 * (1 - squash * 0.25);
  const eye = (cx: number) =>
    happy
      ? `<path d="M${n(cx - 7)} ${n(-h + 40)}q7 -10 14 0" stroke="#17181d" stroke-width="5" fill="none" stroke-linecap="round"/>`
      : `<ellipse cx="${n(cx + look[0] * 5)}" cy="${n(-h + 37 + look[1] * 5)}" rx="5.5" ry="${blink ? 1.2 : 8.5}" fill="#17181d"/>`;
  return `<g transform="translate(${n(x)} ${n(y)}) scale(${scale})">
    <ellipse cx="0" cy="3" rx="${n(w * 0.55)}" ry="6" fill="#000" opacity=".35"/>
    <rect x="${n(-w / 2)}" y="${n(-h)}" width="${n(w)}" height="${n(h)}" rx="17" fill="url(#body)"/>
    <rect x="${n(-w / 2 + 6)}" y="${n(-h + 9)}" width="6" height="${n(h * 0.4)}" rx="3" fill="#fff" opacity=".35"/>
    ${eye(-11)}${eye(13)}</g>`;
}

const bar = (x: number, y: number, w: number, color: string, opacity = 1, h = 12) =>
  w > 1 ? `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${h}" rx="${h / 2}" fill="${color}" opacity="${opacity}"/>` : "";

const SCENES: Record<string, (t: number, accent: string) => string> = {
  thinking: (t, accent) =>
    [0, 1, 2].map((i) => `<circle cx="${92 + i * 36}" cy="${n(58 - 9 * Math.max(0, wave(t, -i * 0.16)))}" r="11" fill="${accent}" opacity="${n(0.45 + 0.55 * Math.max(0, wave(t, -i * 0.16)))}"/>`).join("") +
    cursor({ y: 212 + 2 * wave(t), look: [0.5 * wave(t), -1], blink: t > 0.9 }),

  writing: (t, accent) => {
    // The mascot is the caret: it pushes along while the lines fill up.
    const rows = [[44, 84], [68, 104], [68, 72], [44, 58]] as const;
    const progress = clamp(t / 0.88) * rows.length;
    const active = Math.min(rows.length - 1, Math.floor(progress));
    const part = clamp(progress - active);
    const lines = rows.map(([x, w], i) => {
      const width = i < active ? w : i === active ? w * part : 0;
      return bar(x, 52 + i * 46, width * 0.45, accent, 1, 14) + bar(x + width * 0.45 + 8, 52 + i * 46, width * 0.55, "#e8e9ee", 0.8, 14);
    });
    const [x, w] = rows[active]!;
    return lines.join("") + cursor({ x: x + w * part + 36, y: 76 + active * 46, scale: 0.47, look: [-1, 0], squash: 0.12 * wave(t * 8) });
  },

  running: (t, accent) => {
    const shift = (t * 3) % 1;
    const widths = [74, 112, 52, 92, 66, 104];
    const step = Math.floor(t * 3);
    const rows = [0, 1, 2, 3].map((i) => bar(84, 84 + (i - shift) * 24, widths[(i + step) % 3 + (i % 2 ? 3 : 0)]!, i === 3 ? accent : "#e8e9ee", i === 0 ? 0.55 * (1 - shift) : 0.55));
    return `<rect x="36" y="38" width="184" height="142" rx="16" fill="#0c0d10" stroke="#3a3c46" stroke-width="3"/>
      ${["#ff6b61", "#ffc04d", "#4fd36b"].map((c, i) => `<circle cx="${58 + i * 18}" cy="58" r="5.5" fill="${c}"/>`).join("")}
      <path d="M54 92l12 10l-12 10" stroke="${accent}" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
      ${rows.join("")}` + cursor({ x: 196, y: 226 - 7 * Math.abs(wave(t * 2)), scale: 0.72, look: [-0.8, -0.6], squash: 0.25 * Math.max(0, -Math.abs(wave(t * 2)) + 0.3) });
  },

  reading: (t, accent) => {
    const x = 128 + 46 * wave(t);
    const lines = [0, 1, 2, 3].map((i) => bar(62, 50 + i * 21, [120, 96, 132, 78][i]!, "#e8e9ee", 0.5, 10));
    return `<rect x="42" y="30" width="172" height="104" rx="14" fill="#0c0d10" stroke="#3a3c46" stroke-width="3"/>${lines.join("")}
      <g transform="translate(${n(x)} ${n(82 + 12 * wave(t * 2))})"><path d="M17 17L38 38" stroke="${accent}" stroke-width="11" stroke-linecap="round"/>
      <circle r="24" fill="${accent}" fill-opacity=".22" stroke="${accent}" stroke-width="7"/></g>` + cursor({ y: 230, scale: 0.8, look: [wave(t), -1], blink: Math.abs(t - 0.5) < 0.03 });
  },

  browsing: (t, accent) => {
    const meridians = [0, 1, 2, 3].map((i) => {
      const angle = ((i + t * 2) / 4) * Math.PI;
      return `<ellipse rx="${n(Math.abs(Math.cos(angle)) * 62)}" ry="62" fill="none" stroke="${accent}" stroke-width="4" opacity=".75"/>`;
    });
    return `<g transform="translate(128 88)"><circle r="62" fill="#0c0d10" stroke="${accent}" stroke-width="6"/>${meridians.join("")}
      <path d="M-62 0H62M-54 -31H54M-54 31H54" stroke="${accent}" stroke-width="4" opacity=".75"/></g>` + cursor({ y: 234, scale: 0.8, look: [0.8 * wave(t), -1], blink: t > 0.9 });
  },

  waiting: (t, accent) => {
    const hop = Math.max(0, wave(t * 2));
    return `<g transform="translate(176 62) rotate(${n(7 * wave(t))})"><rect x="-38" y="-38" width="76" height="70" rx="22" fill="${accent}"/><path d="M-22 26l-10 24l30 -20z" fill="${accent}"/>
      <path d="M-11 -14a12 12 0 1 1 17 12q-6 3 -6 10" stroke="#17181d" stroke-width="8" fill="none" stroke-linecap="round"/><circle cx="0" cy="20" r="5" fill="#17181d"/></g>` +
      cursor({ x: 104, y: 218 - 22 * hop, look: [0.8, -0.5], squash: hop < 0.05 ? 0.3 : 0 });
  },

  done: (t, accent) => {
    const colors = [accent, "#ff6b61", "#ffc04d", "#4fd36b", "#6bb7ff"];
    const confetti = Array.from({ length: 22 }, (_, i) => {
      const fall = (t + ((i * 7) % 22) / 22) % 1;
      const x = 18 + ((i * 53) % 220) + 9 * wave(t, i / 5);
      return `<rect x="-5" y="-8" width="10" height="16" rx="2.5" fill="${colors[i % 5]}" transform="translate(${n(x)} ${n(-14 + fall * 284)}) rotate(${n((fall * 720 + i * 40) % 360)})"/>`;
    });
    return confetti.join("") + cursor({ y: 214 - 26 * Math.abs(wave(t)), happy: true, scale: 1.12, squash: Math.abs(wave(t)) < 0.12 ? 0.3 : 0 });
  },
};

function frame(scene: string, t: number, [light, dark]: [string, string]): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><defs>
    <linearGradient id="body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
    <radialGradient id="glow" cy=".62" r=".6"><stop offset="0" stop-color="${dark}" stop-opacity=".34"/><stop offset="1" stop-color="${dark}" stop-opacity="0"/></radialGradient></defs>
    <rect width="256" height="256" fill="#1b1c22"/><rect width="256" height="256" fill="url(#glow)"/>${SCENES[scene]!(t, light)}</svg>`;
}

const only = process.argv[2];
mkdirSync(out, { recursive: true });
if (!only || only === "icon") {
  SCENES.icon = () => cursor({ y: 226, scale: 1.9 });
  writeFileSync(`${out}icon.png`, new Resvg(frame("icon", 0, COLORS.agent!), { fitTo: { mode: "width", value: 1024 } }).render().asPng());
  delete SCENES.icon;
}
const icons = new URL("../node_modules/@lobehub/icons-static-svg/icons/", import.meta.url);
for (const [agent, name] of Object.entries(LOGOS)) {
  if (only && only !== agent && only !== "logos") continue;
  // Discord cuts the badge to a circle, so the logo keeps away from the corners.
  const logo = readFileSync(new URL(`${name}.svg`, icons), "utf8").replace(/<svg[^>]*>/, '<svg x="50" y="50" width="156" height="156" viewBox="0 0 24 24" color="#fff" fill="#fff" fill-rule="evenodd">');
  const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" fill="${agent === "qwen" ? "#eceeff" : "#1b1c22"}"/>${logo}</svg>`;
  writeFileSync(`${out}logo-${agent}.png`, new Resvg(badge).render().asPng());
}
for (const [agent, colors] of Object.entries(COLORS)) {
  if (only && only !== agent) continue;
  for (const scene of Object.keys(SCENES)) {
    const raw = Buffer.concat(Array.from({ length: FRAMES }, (_, i) => new Resvg(frame(scene, i / FRAMES, colors), { fitTo: { mode: "width", value: SIZE } }).render().pixels));
    const file = `${out}${agent}-${scene}.gif`;
    const result = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${SIZE}x${SIZE}`, "-r", String(FPS), "-i", "-",
      "-vf", "split[a][b];[a]palettegen=max_colors=96:stats_mode=full[p];[b][p]paletteuse=dither=none", "-loop", "0", file], { input: raw, maxBuffer: 1e9 });
    if (result.status !== 0) throw new Error(`ffmpeg: ${result.error?.message ?? result.stderr}`);
  }
}
