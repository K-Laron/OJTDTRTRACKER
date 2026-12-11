import ExcelJS from 'exceljs';

// Pure spreadsheet rendering from a prebuilt sheet model. No store/DOM
// imports so this module can run inside a Web Worker (see export-worker.js).
//
// ExcelJS replaced SheetJS: the last SheetJS release on npm (0.18.5) has
// unpatched prototype pollution and ReDoS advisories with no fix
// available through the registry.

const HEADERS = [
  'Day', 'Day Name', 'AM In', 'AM Out', 'PM In', 'PM Out',
  'Hours Rendered', 'Overtime', 'Late (min)', 'Undertime (min)', 'Activities', 'Remarks',
];
const DAY_NAME_COLUMN = 1;
const HOURS_COLUMN = 6;
const OVERTIME_COLUMN = 7;
const LATE_COLUMN = 8;
const UNDERTIME_COLUMN = 9;
const ACTIVITIES_COLUMN = 10;
const HEADER_ROW_COUNT = 8;

const timeCell = (value) => (value === '--' ? '' : value);
const hoursCell = (value) => Number(value.toFixed(2));
// Numeric cells, so a spreadsheet can still sum and sort these columns.
const numberCell = (value) => (value > 0 ? value : '');

// A text cell that starts with =, +, -, @, tab, or carriage return can be
// executed as a formula by spreadsheet apps. Prefix it so the export
// stays inert data. Only free-text cells need this.
const safeTextCell = (value) => {
  const text = value == null ? '' : String(value);
  return /^[=+@\t\r-]/.test(text) ? `'${text}` : text;
};

function toRowValues(row) {
  return [
    row.day,
    row.dayName,
    timeCell(row.amTimeIn),
    timeCell(row.amTimeOut),
    timeCell(row.pmTimeIn),
    timeCell(row.pmTimeOut),
    row.hasClockOut ? hoursCell(row.hoursRendered) : '',
    numberCell(row.overtimeHours),
    numberCell(row.lateMinutes),
    numberCell(row.undertimeMinutes),
    safeTextCell(row.activities),
    safeTextCell(row.remarks),
  ];
}

export async function buildDTRExcelBlob({ sheet, profile, year }) {
  const data = [
    ['DAILY TIME RECORD'],
    ['Civil Service Form No. 48'],
    [],
    [`Name: ${profile.name || ''}`, '', '', `Department: ${profile.department || ''}`],
    [`Month/Year: ${sheet.monthLabel}`, '', '', `Supervisor: ${profile.supervisor || ''}`],
    [`Position: ${profile.position || 'OJT Trainee'}`, '', '', `Schedule: ${sheet.scheduleText}`],
    [],
    HEADERS,
  ];

  sheet.rows.forEach(row => data.push(toRowValues(row)));

  data.push([]);
  data.push([
    '', '', '', '', '', 'TOTAL:',
    hoursCell(sheet.totals.totalHours),
    hoursCell(sheet.totals.totalOvertime),
  ]);

  const workbook = new ExcelJS.Workbook();
  const monthShort = String(sheet.monthLabel || '').split(' ')[0].slice(0, 3);
  const ws = workbook.addWorksheet(`DTR ${monthShort} ${year}`);
  ws.columns = [
    { width: 5 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 10 },
    { width: 10 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 },
    { width: 40 }, { width: 20 },
  ];
  ws.addRows(data);

  // Body rows start right below the header row (1-based sheet rows).
  for (let rowNumber = HEADER_ROW_COUNT + 1; rowNumber <= data.length; rowNumber += 1) {
    const row = ws.getRow(rowNumber);
    row.getCell(DAY_NAME_COLUMN + 1).alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
    row.getCell(ACTIVITIES_COLUMN + 1).alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
    for (const column of [HOURS_COLUMN, OVERTIME_COLUMN, LATE_COLUMN, UNDERTIME_COLUMN]) {
      row.getCell(column + 1).alignment = { horizontal: 'right' };
    }
  }

  ws.pageMargins = { left: 0.25, right: 0.25, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 };
  ws.pageSetup = { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
