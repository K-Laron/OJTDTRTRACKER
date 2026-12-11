import { getCurrentDate, toast } from '../utils.js';
import { buildDTRExportFilename } from './export-filenames.js';
import { buildDtrSheetModel } from './dtr-sheet-model.js';
import { buildDTRPdfBlob } from './export-pdf-build.js';
import { downloadBlob } from './export-download.js';

// Main-thread wrapper kept as the fallback path when Web Workers are
// unavailable (see export-worker-client.js). Rendering lives in
// export-pdf-build.js so it can run in a worker.
export function exportDTRtoPDF(entries, holidays, month, year, profile, settings, username = '', signOff = null) {
  try {
    const sheet = buildDtrSheetModel({ entries, holidays, month, year, profile, settings });
    const blob = buildDTRPdfBlob({ sheet, profile, signOff });
    downloadBlob(blob, buildDTRExportFilename({
      profileName: profile.name,
      username,
      month,
      year,
      exportedDate: getCurrentDate(),
      extension: 'pdf',
    }));
    toast('PDF exported!', 'success');
  } catch (err) {
    console.error('PDF export error:', err);
    toast('PDF export failed', 'error');
  }
}
