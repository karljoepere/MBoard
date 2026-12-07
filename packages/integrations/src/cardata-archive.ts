/**
 * Milestone 10a — reads the BMW CarData archive XML that the owner downloads from the MyBMW
 * portal (ADR-022). Only three things ever leave this module: the root `vin` attribute, the
 * name/value pairs of `basicVehicleData` and the decoded `vehicleImage`. Every other section
 * (position, fault memory, service messages, contracts, the service partner…) is excluded data
 * in MBoard: it is parsed only as far as XML well-formedness requires and then discarded, never
 * stored, logged or returned. The uploaded file itself is not kept.
 *
 * Hardening: invalid UTF-8 and any `<!DOCTYPE` or `<!ENTITY` (checked in the raw text before
 * parsing) are refused, so no DTD or external entity can be declared. The parser's own entity
 * processing is switched off; only the five XML built-in entities are decoded, by this module,
 * in the few values it returns.
 */
import {
  CARDATA_ARCHIVE_MAX_BYTES,
  type CarDataArchiveParseResult,
  type CarDataArchiveParserPort,
  type CarDataBasicValue
} from "@mboard/domain";
import { XMLParser, XMLValidator } from "fast-xml-parser";

const ROOT = "customerArchiveContent";
const BASIC_DATA = "basicVehicleData";
const VALUE = "telematicValue";
const IMAGE = "vehicleImage";
/** Enough for the observed ~60 basic values; a bound against absurd input. */
const MAX_BASIC_VALUES = 500;

const invalid = { ok: false, error: "invalid_archive" } as const;

const BUILT_IN_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  apos: "'",
  quot: '"'
};

/** Decodes only `&lt; &gt; &amp; &apos; &quot;` in one pass; anything else stays literal. */
export function decodeBuiltInEntities(text: string): string {
  return text.replace(
    /&(lt|gt|amp|apos|quot);/g,
    (_, name: string) => BUILT_IN_ENTITIES[name] ?? ""
  );
}

type Node = string | number | boolean | null | undefined | { [key: string]: unknown } | unknown[];

function textOf(node: Node): string {
  if (typeof node === "string") return node;
  if (node && typeof node === "object" && !Array.isArray(node) && "#text" in node)
    return String((node as Record<string, unknown>)["#text"] ?? "");
  return "";
}

function asObject(node: unknown): Record<string, unknown> | null {
  return node && typeof node === "object" && !Array.isArray(node)
    ? (node as Record<string, unknown>)
    : null;
}

/** Strict base64 (whitespace and line breaks allowed between characters). */
export function decodeArchiveImage(text: string): Uint8Array | null | "invalid" {
  const compact = text.replace(/\s+/g, "");
  if (compact === "") return null;
  if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return "invalid";
  const bytes = Buffer.from(compact, "base64");
  if (bytes.length === 0) return "invalid";
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  // No entity processing by the library: no DTD entities, no HTML entities, no numeric
  // references. The five built-ins are decoded by `decodeBuiltInEntities`.
  processEntities: false,
  htmlEntities: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  isArray: (name) => name === VALUE || name === BASIC_DATA || name === IMAGE
});

export class CarDataArchiveParser implements CarDataArchiveParserPort {
  parse(bytes: Uint8Array): CarDataArchiveParseResult {
    if (bytes.length === 0 || bytes.length > CARDATA_ARCHIVE_MAX_BYTES) return invalid;
    let text: string;
    try {
      // `fatal` refuses invalid UTF-8; a leading BOM is consumed.
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return invalid;
    }
    // No document type declaration or entity declaration anywhere (before any parsing).
    if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) return invalid;
    if (XMLValidator.validate(text) !== true) return invalid;

    let document: Record<string, unknown>;
    try {
      document = parser.parse(text) as Record<string, unknown>;
    } catch {
      return invalid;
    }
    const rootNames = Object.keys(document).filter((name) => !name.startsWith("?"));
    if (rootNames.length !== 1 || rootNames[0] !== ROOT) return invalid;
    const root = asObject(document[ROOT]);
    if (!root) return invalid;

    const vin = decodeBuiltInEntities(textOf(root["@_vin"] as Node)).trim();
    if (vin === "") return invalid;

    const basic = root[BASIC_DATA];
    if (!Array.isArray(basic) || basic.length !== 1) return invalid;
    const basicNode = asObject(basic[0]);
    const values = basicNode?.[VALUE];
    if (!Array.isArray(values) || values.length === 0 || values.length > MAX_BASIC_VALUES)
      return invalid;
    const basicData: CarDataBasicValue[] = [];
    for (const entry of values) {
      const node = asObject(entry);
      if (!node) continue;
      const name = decodeBuiltInEntities(textOf(node.name as Node)).trim();
      if (name === "") continue;
      basicData.push({ name, value: decodeBuiltInEntities(textOf(node.value as Node)) });
    }
    if (basicData.length === 0) return invalid;

    let image: Uint8Array | null = null;
    const images = root[IMAGE];
    if (Array.isArray(images)) {
      if (images.length !== 1) return invalid;
      const decoded = decodeArchiveImage(textOf(images[0] as Node));
      if (decoded === "invalid") return invalid;
      image = decoded;
    }
    // Only these three values are returned; the rest of `document` is discarded here.
    return { ok: true, value: { vin, basicData, image } };
  }
}
