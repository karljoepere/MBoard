import { correction, generate } from "lean-qr";
import { describe, expect, it } from "vitest";

import { QR_QUIET_ZONE, qrBitmap, qrPath } from "./qr";

/**
 * Milestone 12b: the setup QR code is generated in the browser by `lean-qr`. These tests read the
 * symbol back with an independent decoder for version 1 (format bits, mask, zigzag placement,
 * Reed–Solomon) and compare it with the worked example of ISO/IEC 18004 ("01234567", 1-M).
 */
type Bitmap = { size: number; get(x: number, y: number): boolean };

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
];

/** Error correction level as stored in the format bits. */
const LEVEL = { L: 1, M: 0, Q: 3, H: 2 } as const;

function formatWord(data: number): number {
  let remainder = data;
  for (let index = 0; index < 10; index += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  }
  return ((data << 10) | remainder) ^ 0x5412;
}

/** The top-left copy of the format information: error correction level and mask. */
function readFormat(bitmap: Bitmap): { level: number; mask: number } {
  const positions: [number, number][] = [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8]
  ];
  let word = 0;
  positions.forEach(([x, y], bit) => {
    if (bitmap.get(x, y)) word |= 1 << bit;
  });
  for (let data = 0; data < 32; data += 1) {
    if (formatWord(data) === word) return { level: data >>> 3, mask: data & 7 };
  }
  throw new Error("No valid format information");
}

function isFunctionModuleV1(x: number, y: number): boolean {
  const size = 21;
  if (x === 6 || y === 6) return true;
  if (x <= 8 && y <= 8) return true;
  if (x >= size - 8 && y <= 8) return true;
  return x <= 8 && y >= size - 8;
}

/** The 26 codewords of a version 1 symbol, unmasked, in placement order. */
function readCodewordsV1(bitmap: Bitmap): number[] {
  const { mask } = readFormat(bitmap);
  const masked = MASKS[mask]!;
  const bits: number[] = [];
  for (let right = 20; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < 21; vert += 1) {
      for (let column = 0; column < 2; column += 1) {
        const x = right - column;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? 20 - vert : vert;
        if (isFunctionModuleV1(x, y)) continue;
        bits.push(Number(bitmap.get(x, y) !== masked(x, y)));
      }
    }
  }
  const codewords: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    codewords.push(bits.slice(index, index + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
  }
  return codewords;
}

function gfMultiply(a: number, b: number): number {
  let result = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    result = (result << 1) ^ ((result >>> 7) * 0x11d);
    if ((b >>> bit) & 1) result ^= a;
  }
  return result & 0xff;
}

/** Reed–Solomon error correction codewords over GF(256) with the QR generator polynomial. */
function reedSolomon(data: readonly number[], degree: number): number[] {
  const generator = new Array<number>(degree).fill(0);
  generator[degree - 1] = 1;
  let root = 1;
  for (let step = 0; step < degree; step += 1) {
    for (let index = 0; index < degree; index += 1) {
      generator[index] = gfMultiply(generator[index]!, root) ^ (generator[index + 1] ?? 0);
    }
    root = gfMultiply(root, 0x02);
  }
  const remainder = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift()!;
    remainder.push(0);
    generator.forEach((coefficient, index) => {
      remainder[index]! ^= gfMultiply(coefficient, factor);
    });
  }
  return remainder;
}

const ISO_DATA = [
  0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11
];
const ISO_CORRECTION = [0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55];

describe("QR code generation (lean-qr)", () => {
  it("the independent Reed–Solomon matches the ISO/IEC 18004 worked example", () => {
    expect(reedSolomon(ISO_DATA, 10)).toEqual(ISO_CORRECTION);
  });

  it("encodes the ISO/IEC 18004 example '01234567' as 1-M with the known codewords", () => {
    const bitmap = generate("01234567", {
      minCorrectionLevel: correction.M,
      maxCorrectionLevel: correction.M,
      maxVersion: 1
    });
    expect(bitmap.size).toBe(21);
    expect(readFormat(bitmap).level).toBe(LEVEL.M);
    expect(readCodewordsV1(bitmap)).toEqual([...ISO_DATA, ...ISO_CORRECTION]);
  });

  it("draws the three finder patterns where a reader looks for them", () => {
    const bitmap = qrBitmap("otpauth://totp/MBoard:owner%40example.test?secret=JBSWY3DPEHPK3PXP");
    const finder = (left: number, top: number) => {
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 7; x += 1) {
          const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
          expect(bitmap.get(left + x, top + y)).toBe(ring !== 2);
        }
      }
    };
    finder(0, 0);
    finder(bitmap.size - 7, 0);
    finder(0, bitmap.size - 7);
  });

  it("uses at least the M error correction level for the setup URI", () => {
    const uri =
      "otpauth://totp/MBoard%20(local):owner%40example.test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=MBoard%20(local)&digits=6&period=30";
    const { level } = readFormat(qrBitmap(uri));
    expect([LEVEL.M, LEVEL.Q, LEVEL.H]).toContain(level);
  });

  it("the SVG path covers exactly the dark modules, inside the quiet zone", () => {
    const bitmap = generate("01234567", {
      minCorrectionLevel: correction.M,
      maxCorrectionLevel: correction.M,
      maxVersion: 1
    });
    const covered = new Set<string>();
    for (const [, x, y, run] of qrPath(bitmap).matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
      for (let step = 0; step < Number(run); step += 1) {
        covered.add(`${Number(x) - QR_QUIET_ZONE + step},${Number(y) - QR_QUIET_ZONE}`);
      }
    }
    const dark = new Set<string>();
    for (let y = 0; y < bitmap.size; y += 1) {
      for (let x = 0; x < bitmap.size; x += 1) if (bitmap.get(x, y)) dark.add(`${x},${y}`);
    }
    expect(covered).toEqual(dark);
    expect(qrPath(bitmap)).toMatch(/^(M\d+ \d+h\d+v1h-\d+z)+$/);
  });
});
