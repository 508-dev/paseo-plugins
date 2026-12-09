import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { previewOffice } from "./office";

function archive(parts: Record<string, string>) {
  return zipSync(
    Object.fromEntries(Object.entries(parts).map(([path, contents]) => [path, strToU8(contents)])),
  );
}

test("reads DOCX paragraph text across runs and decodes XML entities", () => {
  const file = archive({
    "word/document.xml":
      '<w:document xmlns:w="word"><w:body><w:p><w:r><w:t>Tea &amp; </w:t></w:r><w:r><w:t>coffee</w:t></w:r></w:p></w:body></w:document>',
  });
  assert.deepEqual(previewOffice(file, "docx"), {
    truncated: false,
    sections: [{ title: "Document", rows: [["Tea & coffee"]] }],
  });
});

test("reads XLSX names, sparse columns, shared strings, inline strings and cached formulas", () => {
  const file = archive({
    "xl/workbook.xml":
      '<workbook xmlns:r="rel"><sheets><sheet name="Costs" r:id="costs"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="costs" Target="/xl/worksheets/sheet3.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><r><t>Unit</t></r><r><t> price</t></r></si></sst>",
    "xl/worksheets/sheet3.xml":
      '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Subtotal</t></is></c></row><row><c r="A2"><v>2</v></c><c r="C2"><f>A2*10</f><v>20</v></c></row></sheetData></worksheet>',
  });
  assert.deepEqual(previewOffice(file, "xlsx"), {
    truncated: false,
    sections: [
      {
        title: "Costs",
        rows: [
          ["Unit price", "", "Subtotal"],
          ["2", "", "20"],
        ],
      },
    ],
  });
});

test("reads slides in presentation order rather than ZIP name order", () => {
  const file = archive({
    "ppt/presentation.xml":
      '<p:presentation xmlns:p="presentation" xmlns:r="rel"><p:sldIdLst><p:sldId r:id="b"/><p:sldId r:id="a"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/></Relationships>',
    "ppt/slides/slide1.xml":
      '<p:sld xmlns:p="presentation" xmlns:a="drawing"><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:sld>',
    "ppt/slides/slide2.xml":
      '<p:sld xmlns:p="presentation" xmlns:a="drawing"><a:p><a:r><a:t>First</a:t></a:r></a:p></p:sld>',
  });
  assert.deepEqual(previewOffice(file, "pptx"), {
    truncated: false,
    sections: [
      { title: "Slide 1", rows: [["First"]] },
      { title: "Slide 2", rows: [["Second"]] },
    ],
  });
});

test("rejects XML document types, missing parts, and oversized expansion", () => {
  assert.throws(
    () =>
      previewOffice(
        archive({
          "word/document.xml":
            '<!DOCTYPE x [<!ENTITY secret SYSTEM "file:///private">]><x>&secret;</x>',
        }),
        "docx",
      ),
    /document types/,
  );
  assert.throws(
    () => previewOffice(archive({ wrong: "other content" }), "docx"),
    /part is missing/,
  );
  const large = "<x>" + "a".repeat(8 * 1024 * 1024) + "</x>";
  assert.throws(
    () => previewOffice(archive({ "word/document.xml": large }), "docx"),
    /preview limit/,
  );
});
