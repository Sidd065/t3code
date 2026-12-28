// Draws the pictures in fork/brand/pictures. Needed only after a change to mark.mjs.
// usage: node fork/brand/draw.mjs
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { BACKGROUND, LINE, MARK_PARTS, MARK_FRAME, PROMPT, STAR } from "./mark.mjs";

const HERE = import.meta.dirname;
const PICTURES = NodePath.join(HERE, "pictures");
const require = NodeModule.createRequire(NodePath.join(HERE, "../../apps/web/package.json"));
const { chromium } = require("playwright");

const ON_DARK = { prompt: ["#8AB4FF", "#B39DFF"], line: "#E9ECF8", star: ["#FFD58A", "#FF9E7A"] };
const ON_LIGHT = { prompt: ["#3D6FE0", "#7B57D6"], line: "#262C4A", star: ["#F2A93B", "#E9683C"] };

const gradient = (id, [from, to]) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`;

const drawing = ([prompt, line, star], colours) =>
  `<defs>${gradient("p", colours.prompt)}${gradient("s", colours.star)}</defs>` +
  `<path fill="url(#p)" d="${prompt}"/><path fill="${colours.line}" d="${line}"/><path fill="url(#s)" d="${star}"/>`;

const FINE = [PROMPT, LINE, STAR];
const svg = (frame, content) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${frame}">${content}</svg>`;

/** The icon on its dark tile. `margin` is empty space around the tile, `radius` its round corners. */
function tile({ margin = 0, radius = 0, bold = false }) {
  const size = 100 - 2 * margin;
  // The bold mark is wider than high; the fine one is a square that brings its own space along.
  const scale = bold ? (size * 0.8) / MARK_FRAME.width : (size * 0.78) / 24;
  const inner = bold
    ? `translate(${50 - (MARK_FRAME.x + MARK_FRAME.width / 2) * scale} ${50 - (MARK_FRAME.y + MARK_FRAME.height / 2) * scale}) scale(${scale})`
    : `translate(${50 - 12.65 * scale} ${50 - 11.6 * scale}) scale(${scale})`;
  return svg(
    "0 0 100 100",
    `<rect x="${margin}" y="${margin}" width="${size}" height="${size}" rx="${radius * size}" fill="${BACKGROUND}"/>` +
      `<g transform="${inner}">${drawing(bold ? MARK_PARTS : FINE, ON_DARK)}</g>`,
  );
}

const ROUNDED = { radius: 0.225 };
const SMALL = { ...ROUNDED, bold: true };

/** The mark alone in the frame T3's welcome picture has for its own: 345 of 420 wide. */
const welcome = (colours) => {
  const scale = 300 / MARK_FRAME.width;
  return svg(
    "0 0 420 324",
    `<g transform="translate(${210 - (MARK_FRAME.x + MARK_FRAME.width / 2) * scale} ${162 - (MARK_FRAME.y + MARK_FRAME.height / 2) * scale}) scale(${scale})">${drawing(MARK_PARTS, colours)}</g>`,
  );
};

const PNGS = [
  ["icon-16.png", 16, 16, tile(SMALL)],
  ["icon-32.png", 32, 32, tile(SMALL)],
  ["icon-192.png", 192, 192, tile(ROUNDED)],
  ["icon-512.png", 512, 512, tile(ROUNDED)],
  ["icon-1024.png", 1024, 1024, tile(ROUNDED)],
  ["icon-touch-180.png", 180, 180, tile({})],
  ["icon-mac-1024.png", 1024, 1024, tile({ ...ROUNDED, margin: 8 })],
  ["welcome-dark.png", 420, 324, welcome(ON_DARK)],
  ["welcome-light.png", 420, 324, welcome(ON_LIGHT)],
];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

/** An .ico file is a table of contents followed by PNG files. */
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  for (const [index, { size, data }] of images.entries()) {
    const at = 6 + 16 * index;
    head.writeUInt8(size % 256, at);
    head.writeUInt8(size % 256, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(data.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += data.length;
  }
  return Buffer.concat([head, ...images.map(({ data }) => data)]);
}

const browser = await chromium.launch();
async function draw(width, height, picture) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${width}px;height:${height}px}</style>${picture}`,
  );
  const data = await page.screenshot({ omitBackground: true });
  await page.close();
  return data;
}

NodeFS.mkdirSync(PICTURES, { recursive: true });
for (const [name, width, height, picture] of PNGS) {
  NodeFS.writeFileSync(NodePath.join(PICTURES, name), await draw(width, height, picture));
}
const images = [];
for (const size of ICO_SIZES) {
  images.push({ size, data: await draw(size, size, tile(size < 48 ? SMALL : ROUNDED)) });
}
NodeFS.writeFileSync(NodePath.join(PICTURES, "icon.ico"), ico(images));
NodeFS.writeFileSync(NodePath.join(PICTURES, "icon.svg"), `${tile(ROUNDED)}\n`);
await browser.close();
