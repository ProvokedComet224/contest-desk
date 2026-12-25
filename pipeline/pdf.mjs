// A rules PDF as plain text. The one place the pipeline needs an installed package
// (unpdf, which is pdf.js packed for Node). Every stage takes this function as an
// argument, so a test can pass its own.

/** Returns { text, pages }. Pages are joined with a blank line. */
export async function pdfToText(bytes) {
  const { extractText, getDocumentProxy } = await import("unpdf");
  // pdf.js takes over the buffer it is given, so hand it a copy.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  return { text: text.map((page) => page.trim()).join("\n\n"), pages: totalPages };
}
