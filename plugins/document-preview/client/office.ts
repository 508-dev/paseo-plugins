import { Unzip, UnzipInflate, strFromU8 } from "fflate";
import { SaxesParser, type SaxesTagPlain } from "saxes";

export const maxFileBytes = 12 * 1024 * 1024;
const maxXmlBytes = 8 * 1024 * 1024;
const maxParts = 600;
const maxItems = 500;
const maxColumns = 24;

export interface PreviewSection {
  title: string;
  rows: string[][];
}
export interface OfficePreview {
  sections: PreviewSection[];
  truncated: boolean;
}

interface XmlNode {
  name: string;
  attributes: SaxesTagPlain["attributes"];
  children: XmlNode[];
  text: string;
}

function selectParts(bytes: Uint8Array, extension: string) {
  if (bytes.length > maxFileBytes) throw new Error("Files over 12 MB exceed the preview limit.");
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b)
    throw new Error("The file is not an Office Open XML archive.");

  const include = {
    docx: /^word\/document\.xml$/,
    pptx: /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml)$/,
    xlsx: /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/,
  }[extension];
  if (!include) throw new Error("This Office format is unsupported.");

  const parts = new Map<string, string>();
  let uncompressed = 0;
  let count = 0;
  const zip = new Unzip((file) => {
    if (++count > maxParts) throw new Error("This file contains too many Office parts.");
    if (!include.test(file.name)) return;
    if ((file.originalSize ?? 0) + uncompressed > maxXmlBytes) {
      throw new Error("The document content exceeds the preview limit.");
    }

    let size = 0;
    const chunks: Uint8Array[] = [];
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      uncompressed += chunk.length;
      if (uncompressed > maxXmlBytes)
        throw new Error("The document content exceeds the preview limit.");
      size += chunk.length;
      chunks.push(chunk);
      if (final) {
        const combined = new Uint8Array(size);
        let offset = 0;
        for (const value of chunks) {
          combined.set(value, offset);
          offset += value.length;
        }
        if (parts.has(file.name)) throw new Error("The archive contains a duplicate Office part.");
        parts.set(file.name, strFromU8(combined));
      }
    };
    file.start();
  });
  zip.register(UnzipInflate);
  // Feed the inflater bounded chunks so the size check also covers inaccurate ZIP headers.
  for (let offset = 0; offset < bytes.length; offset += 1024) {
    zip.push(bytes.subarray(offset, offset + 1024), offset + 1024 >= bytes.length);
  }
  return parts;
}

function parseXml(source: string | undefined): XmlNode {
  if (!source) throw new Error("An expected Office part is missing.");
  const root: XmlNode = { name: "", attributes: {}, children: [], text: "" };
  const stack = [root];
  const parser = new SaxesParser();
  parser.on("doctype", () => {
    throw new Error("Office preview rejects XML document types.");
  });
  parser.on("opentag", (tag) => {
    if (stack.length > 96) throw new Error("The document has too many nested elements.");
    const node: XmlNode = {
      name: tag.name.slice(tag.name.lastIndexOf(":") + 1),
      attributes: tag.attributes,
      children: [],
      text: "",
    };
    stack.at(-1)?.children.push(node);
    stack.push(node);
  });
  const appendText = (value: string) => {
    const node = stack.at(-1);
    if (node) node.text += value;
  };
  parser.on("text", appendText);
  parser.on("cdata", appendText);
  parser.on("closetag", () => {
    stack.pop();
  });
  parser.write(source).close();
  return root;
}

function* descendants(node: XmlNode, name: string): Generator<XmlNode> {
  for (const child of node.children) {
    if (child.name === name) yield child;
    yield* descendants(child, name);
  }
}

function textRuns(node: XmlNode): string {
  return Array.from(descendants(node, "t"), (run) => run.text).join("");
}

function relationshipTargets(parts: Map<string, string>, name: string, base: string) {
  const targets = new Map<string, string>();
  for (const { attributes } of descendants(parseXml(parts.get(name)), "Relationship")) {
    if (attributes.TargetMode === "External" || !attributes.Target || !attributes.Id) continue;
    const target = attributes.Target.startsWith("/")
      ? attributes.Target.slice(1)
      : base + attributes.Target;
    if (parts.has(target)) targets.set(attributes.Id, target);
  }
  return targets;
}

function orderedParts(parts: Map<string, string>, master: string, child: string, base: string) {
  const targets = relationshipTargets(parts, `${base}_rels/${master}.xml.rels`, base);
  return Array.from(descendants(parseXml(parts.get(`${base}${master}.xml`)), child)).flatMap(
    ({ attributes }) => {
      const path = targets.get(attributes["r:id"] ?? "");
      return path ? [{ path, name: attributes.name }] : [];
    },
  );
}

function columnNumber(reference: string | undefined): number | undefined {
  const letters = reference?.match(/^[A-Z]{1,3}/)?.[0];
  if (!letters) return undefined;
  return (
    Array.from(letters).reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1
  );
}

export function previewOffice(bytes: Uint8Array, extension: string): OfficePreview {
  const parts = selectParts(bytes, extension);
  if (extension === "docx") {
    const paragraphs = Array.from(
      descendants(parseXml(parts.get("word/document.xml")), "p"),
      textRuns,
    ).filter(Boolean);
    return {
      sections: [{ title: "Document", rows: paragraphs.slice(0, maxItems).map((text) => [text]) }],
      truncated: paragraphs.length > maxItems,
    };
  }

  const workbook = extension === "xlsx";
  const ordered = workbook
    ? orderedParts(parts, "workbook", "sheet", "xl/")
    : orderedParts(parts, "presentation", "sldId", "ppt/");
  const sharedStrings =
    workbook && parts.has("xl/sharedStrings.xml")
      ? Array.from(descendants(parseXml(parts.get("xl/sharedStrings.xml")), "si"), textRuns)
      : [];
  let remaining = maxItems;
  let truncated = ordered.length > 30;
  const sections: PreviewSection[] = [];
  for (const [index, { path, name }] of ordered.slice(0, 30).entries()) {
    const rows: string[][] = [];
    const xml = parseXml(parts.get(path));
    for (const node of descendants(xml, workbook ? "row" : "p")) {
      if (!remaining) {
        truncated = true;
        break;
      }
      const row: string[] = [];
      if (workbook) {
        for (const cell of node.children.filter((child) => child.name === "c")) {
          const column = columnNumber(cell.attributes.r) ?? row.length;
          if (column >= maxColumns) {
            truncated = true;
            continue;
          }
          const value = cell.children.find((child) => child.name === "v")?.text ?? "";
          const type = cell.attributes.t;
          row[column] =
            type === "s" && value
              ? (sharedStrings[Number(value)] ?? "")
              : type === "inlineStr"
                ? textRuns(cell)
                : type === "b"
                  ? value === "1"
                    ? "TRUE"
                    : "FALSE"
                  : value;
        }
      } else {
        row.push(textRuns(node));
      }
      if (row.some(Boolean)) {
        rows.push(Array.from(row, (value) => value ?? ""));
        remaining -= 1;
      }
    }
    sections.push({
      title: name ?? (workbook ? `Sheet ${index + 1}` : `Slide ${index + 1}`),
      rows,
    });
  }
  return { sections, truncated };
}
