/**
 * `pnpm icons`: writes every app icon from the single source `apps/web/icons/mboard-icon.svg`.
 * The files are committed; run this only after changing the source.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import sharp from "sharp";

const web = resolve(import.meta.dirname, "../../../apps/web");
const source = await readFile(join(web, "icons", "mboard-icon.svg"), "utf8");
const background = /<rect width="512" height="512" fill="(#[0-9a-f]{6})"\/>/.exec(source)?.[1];
const stripes = /<g id="stripes"[\s\S]*?<\/g>/.exec(source)?.[0];
if (!background || !stripes) throw new Error("The icon source has an unexpected structure.");

/**
 * The stripes enlarged or reduced about the centre: on a full-bleed background (the installed app
 * and the phone's home screen) or alone on a transparent one (the browser tab).
 */
function icon(scale: number, tile: boolean): string {
  const rect = tile ? `<rect width="512" height="512" fill="${background}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${rect}<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${stripes?.replace(/\s+/g, " ")}</g></svg>\n`;
}

/** Half the height on ordinary icons; 40% (inside the mask's safe zone) on the maskable one. */
const REGULAR = 1;
const MASKABLE = 0.8;
/** Browser tabs are tiny: the same stripes as wide as fits, each about 3 px wide at 16 px. */
const TAB = 1.6;

async function png(svg: string, size: number, opaque: boolean): Promise<Buffer> {
  // Rendered at four times the size and reduced, for clean slanted edges.
  const large = await sharp(Buffer.from(svg), { density: (72 * size * 4) / 512 })
    .resize(size * 4, size * 4)
    .png()
    .toBuffer();
  const reduced = sharp(large).resize(size, size, { kernel: "lanczos3" });
  return (opaque ? reduced.flatten({ background }).removeAlpha() : reduced)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** An .ico container around PNG images (each entry 16 bytes after a 6-byte header). */
function ico(images: ReadonlyArray<{ size: number; data: Buffer }>): Buffer {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size, entry);
    header.writeUInt8(size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(({ data }) => data)]);
}

const publicDirectory = join(web, "public");
await mkdir(publicDirectory, { recursive: true });
await writeFile(join(publicDirectory, "icon-192.png"), await png(icon(REGULAR, true), 192, true));
await writeFile(join(publicDirectory, "icon-512.png"), await png(icon(REGULAR, true), 512, true));
await writeFile(
  join(publicDirectory, "icon-maskable-512.png"),
  await png(icon(MASKABLE, true), 512, true)
);
await writeFile(
  join(publicDirectory, "apple-touch-icon.png"),
  await png(icon(REGULAR, true), 180, true)
);
const tabIcon = icon(TAB, false);
await writeFile(join(web, "app", "icon.svg"), tabIcon);
await writeFile(
  join(web, "app", "favicon.ico"),
  ico(
    await Promise.all(
      [16, 32, 48].map(async (size) => ({ size, data: await png(tabIcon, size, false) }))
    )
  )
);
process.stdout.write("Wrote the MBoard icons.\n");
