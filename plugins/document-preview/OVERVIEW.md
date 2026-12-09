# Office preview

Read DOCX, XLSX, and PPTX files in Paseo file tabs. Word shows paragraphs, Excel shows named sheets and cached cell values, and PowerPoint shows text in presentation order.

Paseo 0.20.2 or later is required on the host and client. Office preview works on desktop, web, and mobile without an Office installation or account. It reads file bytes through the selected host and renders them on the client.

Previews are read-only. The panel shows text and cell values. It omits images, charts, document layout, and formula recalculation. Files over 12 MB and archives whose selected XML exceeds 8 MB are rejected. Previews show up to 30 sheets or slides, 500 content rows or paragraphs, and the first 24 spreadsheet columns.
