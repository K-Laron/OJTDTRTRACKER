import { buildDTRPdfBlob } from './export-pdf-build.js';
import { buildDTRExcelBlob } from './export-excel-build.js';

// Export rendering runs here so jsPDF/XLSX generation never blocks the UI.
// The sheet model is built on the main thread (it transitively imports the
// store, which cannot run in a worker) and posted in as plain data.
self.onmessage = async (event) => {
  const { id, kind, args } = event.data || {};
  try {
    const blob = kind === 'pdf' ? buildDTRPdfBlob(args) : await buildDTRExcelBlob(args);
    const buffer = await blob.arrayBuffer();
    self.postMessage({ id, ok: true, buffer }, [buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
