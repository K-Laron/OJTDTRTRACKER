import { getCurrentDate, toast } from '../utils.js';
import { buildDTRExportFilename } from './export-filenames.js';
import { buildDtrSheetModel } from './dtr-sheet-model.js';
import { buildDTRExcelBlob } from './export-excel-build.js';
import { downloadBlob } from './export-download.js';

// Main-thread wrapper kept as the fallback path when Web Workers are
// unavailable (see export-worker-client.js). Rendering lives in
// export-excel-build.js so it can run in a worker.
export async function exportDTRtoExcel(entries, holidays, month, year, profile, settings, username = '') {
  try {
    const sheet = buildDtrSheetModel({ entries, holidays, month, year, profile, settings });
    const blob = await buildDTRExcelBlob({ sheet, profile, year });
    downloadBlob(blob, buildDTRExportFilename({
      profileName: profile.name,
      username,
      month,
      year,
      exportedDate: getCurrentDate(),
      extension: 'xlsx',
    }));
    toast('Excel exported!', 'success');
  } catch (err) {
    console.error('Excel export error:', err);
    toast('Excel export failed', 'error');
  }
}
