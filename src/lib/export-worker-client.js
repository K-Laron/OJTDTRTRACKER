import { getCurrentDate, toast } from '../utils.js';
import { buildDTRExportFilename } from './export-filenames.js';
import { buildDtrSheetModel } from './dtr-sheet-model.js';
import { downloadBlob } from './export-download.js';

let worker = null;
let exportSeq = 0;

function getWorker() {
  worker ??= new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' });
  return worker;
}

// Spin up the shared worker during idle time so its chunk is fetched and
// parsed before the first export click. Failures are silent; the export
// path falls back to main-thread rendering.
export function warmExportWorker() {
  try {
    getWorker();
  } catch {
    // Worker unavailable; exports will use the fallback path.
  }
}

function workerExport(kind, args) {
  const w = getWorker();
  const id = ++exportSeq;
  return new Promise((resolve, reject) => {
    const onMessage = (event) => {
      if (event.data?.id !== id) return;
      w.removeEventListener('message', onMessage);
      if (event.data.ok) resolve(event.data.buffer);
      else reject(new Error(event.data.error || 'Worker export failed'));
    };
    w.addEventListener('message', onMessage);
    w.postMessage({ id, kind, args });
  });
}

// Renders the export in a Web Worker so the page stays responsive during
// jsPDF/XLSX generation. Throws on failure; callers fall back to the
// main-thread exporters in export-pdf.js / export-excel.js.
export async function exportDTRViaWorker(kind, { entries, holidays, month, year, profile, settings, username = '', signOff = null }) {
  const sheet = buildDtrSheetModel({ entries, holidays, month, year, profile, settings });
  const filename = buildDTRExportFilename({
    profileName: profile.name,
    username,
    month,
    year,
    exportedDate: getCurrentDate(),
    extension: kind === 'pdf' ? 'pdf' : 'xlsx',
  });
  const args = kind === 'pdf'
    ? { sheet, profile, signOff }
    : { sheet, profile, year };
  const buffer = await workerExport(kind, args);
  const mime = kind === 'pdf'
    ? 'application/pdf'
    : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  downloadBlob(new Blob([buffer], { type: mime }), filename);
  toast(kind === 'pdf' ? 'PDF exported!' : 'Excel exported!', 'success');
}
