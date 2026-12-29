/**
 * Common Reading Log — Google Apps Script Backend
 * =================================================
 * Turns your Google Sheet into a private, real-time API for the Reading Log website.
 *
 * ONE-TIME SETUP (about 2 minutes):
 * 1. If your spreadsheet still has an ".XLSX" badge next to its title in Google Sheets,
 *    click: File -> Save as Google Sheets (Apps Script only runs on native Google Sheets).
 * 2. In your native Google Sheet, click: Extensions -> Apps Script.
 * 3. Delete any starter code in Code.gs and paste this entire file.
 * 4. Change PASSPHRASE below from 'CHANGE_ME_BEFORE_DEPLOY' to a shared secret phrase
 *    just for you and Ariel (e.g. 'byzantium-spinoza-2026').
 * 5. Click Save (Ctrl+S), then Deploy -> New deployment:
 *      - Type: Web app
 *      - Execute as: Me
 *      - Who has access: Anyone
 *    Click Deploy, authorize when Google asks, and copy the Web App URL (ends in /exec).
 * 6. Paste that Web App URL and your passphrase into the Reading Log website!
 */

// ==================== CONFIGURATION ====================
const PASSPHRASE = 'CHANGE_ME_BEFORE_DEPLOY';

const SHEET_LOG = 'Reading Log';
const SHEET_POSSIBILITIES = 'Reading Group Possibilities';
const SHEET_SPINOZA = 'Spinoza Extravaganza';

// Column indices (1-based) in "Reading Log"
// A=1 Reader, B=2 Title, C=3 Author, D=4 Subject, E=5 Start Date, F=6 End Date,
// G=7 Days, H=8 Rating, I=9 Core Page Count, J=10 Format, K=11 Notes,
// L=12 (Ariel's summary formulas — NEVER OVERWRITTEN!),
// M=13 Cover URL (optional web metadata), N=14 Entry ID (stable row identifier)
const COL = {
  READER: 1,
  TITLE: 2,
  AUTHOR: 3,
  SUBJECT: 4,
  START_DATE: 5,
  END_DATE: 6,
  DAYS: 7,
  RATING: 8,
  PAGES: 9,
  FORMAT: 10,
  NOTES: 11,
  RESERVED_L: 12,
  COVER_URL: 13,
  ENTRY_ID: 14,
};

// ==================== HTTP ENTRYPOINTS ====================

function doGet() {
  return jsonResponse({
    ok: true,
    app: 'Common Reading Log API',
    configured: isConfigured(),
    message: isConfigured()
      ? 'API is live. Connect from the Reading Log website using this URL and your passphrase.'
      : 'API is live, but PASSPHRASE is still set to CHANGE_ME_BEFORE_DEPLOY in Code.gs.',
  });
}

function doPost(e) {
  try {
    if (!isConfigured()) {
      return jsonResponse({
        ok: false,
        error: 'The Google Apps Script passphrase has not been changed yet. Open Code.gs and replace CHANGE_ME_BEFORE_DEPLOY.',
      });
    }

    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const payload = JSON.parse(raw);

    if (!payload || String(payload.key || '').trim().toLowerCase() !== getPassphrase().toLowerCase()) {
      return jsonResponse({ ok: false, error: 'Incorrect passphrase.' });
    }

    const action = String(payload.action || '');
    if (action === 'bootstrap' || action === 'ping') {
      return jsonResponse({
        ok: true,
        data: readAllData(),
      });
    }

    // Serialize all write operations so two people editing at the same moment never collide
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      let result = null;
      if (action === 'addBook') {
        result = handleAddBook(payload.entry || {});
      } else if (action === 'updateBook') {
        result = handleUpdateBook(payload.entry || {});
      } else if (action === 'deleteBook') {
        result = handleDeleteBook(payload);
      } else if (action === 'addPossibility') {
        result = handleAddPossibility(payload.item || {});
      } else if (action === 'deletePossibility') {
        result = handleDeletePossibility(payload);
      } else if (action === 'addSpinoza') {
        result = handleAddSpinoza(payload.item || {});
      } else if (action === 'deleteSpinoza') {
        result = handleDeleteSpinoza(payload);
      } else {
        return jsonResponse({ ok: false, error: 'Unknown action: ' + action });
      }

      return jsonResponse({
        ok: true,
        result: result,
        data: readAllData(),
      });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: (err && err.message) ? err.message : String(err),
    });
  }
}

// ==================== AUTH HELPERS ====================

function getPassphrase() {
  const prop = PropertiesService.getScriptProperties().getProperty('READING_LOG_PASSPHRASE');
  if (prop && prop.trim()) return prop.trim();
  return String(PASSPHRASE || '').trim();
}

function isConfigured() {
  const p = getPassphrase();
  return Boolean(p && p !== 'CHANGE_ME_BEFORE_DEPLOY');
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ==================== READ ALL SHEETS ====================

function readAllData() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return {
    spreadsheetTitle: ss.getName(),
    spreadsheetUrl: ss.getUrl(),
    syncedAt: new Date().toISOString(),
    books: readLogSheet(ss),
    possibilities: readPossibilitiesSheet(ss),
    schedule: readScheduleFromPossibilities(ss),
    spinoza: readSpinozaSheet(ss),
  };
}

function readLogSheet(ss) {
  const sheet = ss.getSheetByName(SHEET_LOG) || ss.getSheets()[0];
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const numCols = Math.max(sheet.getLastColumn(), COL.ENTRY_ID);
  const values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();
  const displays = sheet.getRange(2, 1, lastRow - 1, numCols).getDisplayValues();
  const entries = [];

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const disp = displays[i];
    const rowNumber = i + 2;

    const reader = cleanText(disp[COL.READER - 1]);
    const title = cleanText(disp[COL.TITLE - 1]);
    const author = cleanText(disp[COL.AUTHOR - 1]);
    if (!title && !author && !reader) continue;

    const subject = cleanText(disp[COL.SUBJECT - 1]);
    const startDate = formatDateValue(row[COL.START_DATE - 1], disp[COL.START_DATE - 1]);
    const endDate = formatDateValue(row[COL.END_DATE - 1], disp[COL.END_DATE - 1]);
    const daysNum = parseNumberOrNull(row[COL.DAYS - 1]);
    const ratingNum = parseNumberOrNull(row[COL.RATING - 1]);
    const pagesNum = parseNumberOrNull(row[COL.PAGES - 1]);
    const format = cleanText(disp[COL.FORMAT - 1]);
    const notes = String(disp[COL.NOTES - 1] || '').trim();
    const coverUrl = numCols >= COL.COVER_URL ? cleanText(disp[COL.COVER_URL - 1]) : '';
    const entryId = numCols >= COL.ENTRY_ID ? cleanText(disp[COL.ENTRY_ID - 1]) : '';

    entries.push({
      id: entryId || ('row_' + rowNumber),
      rowNumber: rowNumber,
      hasStoredId: Boolean(entryId),
      reader: reader,
      title: title,
      author: author,
      subject: subject,
      startDate: startDate,
      endDate: endDate,
      days: daysNum,
      rating: ratingNum,
      pages: pagesNum,
      format: format,
      notes: notes,
      coverUrl: coverUrl,
    });
  }

  return entries;
}

function readPossibilitiesSheet(ss) {
  const sheet = ss.getSheetByName(SHEET_POSSIBILITIES);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const displays = sheet.getRange(2, 1, lastRow - 1, 3).getDisplayValues();
  const items = [];
  for (let i = 0; i < displays.length; i++) {
    const suggester = cleanText(displays[i][0]);
    const title = cleanText(displays[i][1]);
    const author = cleanText(displays[i][2]);
    if (!title && !author) continue;
    items.push({
      rowNumber: i + 2,
      suggester: normalizeReaderCase(suggester),
      title: title,
      author: author,
    });
  }
  return items;
}

function readScheduleFromPossibilities(ss) {
  const sheet = ss.getSheetByName(SHEET_POSSIBILITIES);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2 || sheet.getLastColumn() < 7) return [];

  const displays = sheet.getRange(1, 5, lastRow, Math.min(5, sheet.getLastColumn() - 4)).getDisplayValues();
  const rows = [];
  for (let i = 0; i < displays.length; i++) {
    const r = displays[i].map(cleanText);
    if (!r.some(Boolean)) continue;
    // Skip header row ("Week | Week | Section | Pages | Real Pagecount")
    if (r[0].toLowerCase() === 'week' && (r[2] || '').toLowerCase() === 'section') continue;
    rows.push({
      week: r[0] || r[1] || '',
      section: r[2] || '',
      pages: r[3] || '',
      realPages: r[4] || '',
    });
  }
  return rows;
}

function readSpinozaSheet(ss) {
  const sheet = ss.getSheetByName(SHEET_SPINOZA);
  if (!sheet) return { books: [], links: [] };
  const lastRow = sheet.getLastRow();
  if (lastRow < 1) return { books: [], links: [] };

  const books = [];
  if (lastRow >= 2) {
    const displays = sheet.getRange(2, 1, lastRow - 1, 2).getDisplayValues();
    for (let i = 0; i < displays.length; i++) {
      const title = cleanText(displays[i][0]);
      const author = cleanText(displays[i][1]);
      if (!title && !author) continue;
      books.push({
        rowNumber: i + 2,
        title: title,
        author: author,
      });
    }
  }

  // Extract clickable links from Column C (e.g. Google Drive PDFs, The Map, Notes Doc)
  const links = [];
  if (sheet.getLastColumn() >= 3) {
    const linkRows = Math.min(lastRow, 15);
    const richValues = sheet.getRange(1, 3, linkRows, 1).getRichTextValues();
    for (let i = 0; i < richValues.length; i++) {
      const rt = richValues[i][0];
      if (!rt) continue;
      const label = cleanText(rt.getText());
      let url = rt.getLinkUrl();
      if (!url) {
        const runs = rt.getRuns();
        for (let j = 0; j < runs.length; j++) {
          if (runs[j].getLinkUrl()) {
            url = runs[j].getLinkUrl();
            break;
          }
        }
      }
      if (label && url) {
        links.push({ label: label, url: url });
      }
    }
  }

  return { books: books, links: links };
}

// ==================== WRITE HANDLERS ====================

function ensureMetadataHeaders(sheet) {
  if (!cleanText(sheet.getRange(1, COL.COVER_URL).getDisplayValue())) {
    sheet.getRange(1, COL.COVER_URL).setValue('Cover URL');
  }
  if (!cleanText(sheet.getRange(1, COL.ENTRY_ID).getDisplayValue())) {
    sheet.getRange(1, COL.ENTRY_ID).setValue('Entry ID');
  }
}

function handleAddBook(entry) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_LOG) || ss.getSheets()[0];
  ensureMetadataHeaders(sheet);

  const title = cleanText(entry.title);
  if (!title) throw new Error('Book title is required.');

  const newRow = findNextLogRow(sheet);
  const entryId = 'rl_' + Utilities.getUuid().slice(0, 12);
  writeLogRow(sheet, newRow, entry, entryId);
  return { id: entryId, rowNumber: newRow };
}

function handleUpdateBook(entry) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_LOG) || ss.getSheets()[0];
  ensureMetadataHeaders(sheet);

  const rowNumber = findLogRow(sheet, entry.id, entry.rowNumber, entry.originalTitle || entry.title);
  if (!rowNumber) {
    throw new Error('Could not find that book row in the spreadsheet. Try refreshing first.');
  }

  const existingId = cleanText(sheet.getRange(rowNumber, COL.ENTRY_ID).getDisplayValue());
  const entryId = existingId || ('rl_' + Utilities.getUuid().slice(0, 12));
  writeLogRow(sheet, rowNumber, entry, entryId);
  return { id: entryId, rowNumber: rowNumber };
}

function handleDeleteBook(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_LOG) || ss.getSheets()[0];
  const rowNumber = findLogRow(sheet, payload.id, payload.rowNumber, payload.title);
  if (!rowNumber) {
    throw new Error('Could not find that book row to delete.');
  }
  // Never delete row 2..4 outright if Column L holds Ariel's summary formulas!
  // Instead, clear A:K and M:N if L has a formula, otherwise delete the row safely.
  const colLFormula = sheet.getRange(rowNumber, COL.RESERVED_L).getFormula();
  const colLValue = sheet.getRange(rowNumber, COL.RESERVED_L).getDisplayValue();
  if (colLFormula || colLValue) {
    sheet.getRange(rowNumber, 1, 1, 11).clearContent();
    sheet.getRange(rowNumber, COL.COVER_URL, 1, 2).clearContent();
  } else {
    sheet.deleteRow(rowNumber);
  }
  return { deletedRow: rowNumber };
}

function writeLogRow(sheet, rowNumber, entry, entryId) {
  const startVal = parseDateInput(entry.startDate);
  const endVal = parseDateInput(entry.endDate);
  const daysFormula = '=IF(AND(E' + rowNumber + '<>"",F' + rowNumber + '<>"",ISNUMBER(F' + rowNumber + ')),F' + rowNumber + '-E' + rowNumber + '+1,"")';
  const ratingVal = (entry.rating !== '' && entry.rating !== null && entry.rating !== undefined)
    ? Number(entry.rating)
    : '';
  const pagesVal = (entry.pages !== '' && entry.pages !== null && entry.pages !== undefined)
    ? Number(entry.pages)
    : '';

  // Write A:K ONLY — intentionally leaves Column L (Ariel's summary formulas) untouched!
  const rowValues = [[
    cleanText(entry.reader),
    cleanText(entry.title),
    cleanText(entry.author),
    cleanText(entry.subject),
    startVal,
    endVal,
    daysFormula,
    isNaN(ratingVal) ? '' : ratingVal,
    isNaN(pagesVal) ? '' : pagesVal,
    cleanText(entry.format),
    String(entry.notes || '').trim(),
  ]];
  sheet.getRange(rowNumber, 1, 1, 11).setValues(rowValues);

  // Format date cells cleanly if they are Date objects
  if (startVal instanceof Date) {
    sheet.getRange(rowNumber, COL.START_DATE).setNumberFormat('yyyy-mm-dd');
  }
  if (endVal instanceof Date) {
    sheet.getRange(rowNumber, COL.END_DATE).setNumberFormat('yyyy-mm-dd');
  }

  // Write web metadata to M:N
  sheet.getRange(rowNumber, COL.COVER_URL, 1, 2).setValues([[
    cleanText(entry.coverUrl),
    entryId,
  ]]);
}

function findNextLogRow(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 2;
  const colAB = sheet.getRange(2, 1, lastRow - 1, 2).getDisplayValues();
  let lastFilled = 1;
  for (let i = 0; i < colAB.length; i++) {
    if (cleanText(colAB[i][0]) || cleanText(colAB[i][1])) {
      lastFilled = i + 2;
    }
  }
  return lastFilled + 1;
}

function findLogRow(sheet, id, rowNumber, expectedTitle) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;

  // 1. Exact match by Entry ID in Column N (most reliable)
  if (id && !String(id).startsWith('row_') && sheet.getLastColumn() >= COL.ENTRY_ID) {
    const ids = sheet.getRange(2, COL.ENTRY_ID, lastRow - 1, 1).getDisplayValues();
    for (let i = 0; i < ids.length; i++) {
      if (cleanText(ids[i][0]) === String(id).trim()) {
        return i + 2;
      }
    }
  }

  // 2. Legacy fallback: check rowNumber + title sanity check
  if (rowNumber && rowNumber >= 2 && rowNumber <= lastRow) {
    const rowTitle = cleanText(sheet.getRange(rowNumber, COL.TITLE).getDisplayValue());
    if (!expectedTitle || rowTitle.toLowerCase() === cleanText(expectedTitle).toLowerCase()) {
      return rowNumber;
    }
  }

  // 3. Final fallback: scan titles for exact match
  if (expectedTitle) {
    const titles = sheet.getRange(2, COL.TITLE, lastRow - 1, 1).getDisplayValues();
    const target = cleanText(expectedTitle).toLowerCase();
    for (let i = 0; i < titles.length; i++) {
      if (cleanText(titles[i][0]).toLowerCase() === target) {
        return i + 2;
      }
    }
  }
  return null;
}

// ==================== POSSIBILITIES & SPINOZA WRITES ====================

function handleAddPossibility(item) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_POSSIBILITIES);
  if (!sheet) throw new Error('Sheet "' + SHEET_POSSIBILITIES + '" not found.');

  const title = cleanText(item.title);
  if (!title) throw new Error('Book title is required.');

  // Find next empty row in A:C ONLY so we never disturb the schedule table in E:I
  const lastRow = Math.max(sheet.getLastRow(), 1);
  const colABC = lastRow >= 2 ? sheet.getRange(2, 1, lastRow - 1, 3).getDisplayValues() : [];
  let targetRow = 2;
  for (let i = 0; i < colABC.length; i++) {
    if (cleanText(colABC[i][0]) || cleanText(colABC[i][1]) || cleanText(colABC[i][2])) {
      targetRow = i + 3;
    }
  }
  sheet.getRange(targetRow, 1, 1, 3).setValues([[
    cleanText(item.suggester),
    title,
    cleanText(item.author),
  ]]);
  return { rowNumber: targetRow };
}

function handleDeletePossibility(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_POSSIBILITIES);
  if (!sheet) throw new Error('Sheet "' + SHEET_POSSIBILITIES + '" not found.');

  const rowNumber = Number(payload.rowNumber);
  if (!rowNumber || rowNumber < 2 || rowNumber > sheet.getLastRow()) {
    throw new Error('Could not find that suggestion row.');
  }
  const currentTitle = cleanText(sheet.getRange(rowNumber, 2).getDisplayValue());
  if (payload.title && currentTitle.toLowerCase() !== cleanText(payload.title).toLowerCase()) {
    throw new Error('Row changed since you loaded the page. Refresh and try again.');
  }
  // Clear A:C instead of deleting the whole row so E:I schedule rows never shift!
  sheet.getRange(rowNumber, 1, 1, 3).clearContent();
  return { clearedRow: rowNumber };
}

function handleAddSpinoza(item) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_SPINOZA);
  if (!sheet) throw new Error('Sheet "' + SHEET_SPINOZA + '" not found.');

  const title = cleanText(item.title);
  if (!title) throw new Error('Book title is required.');

  const lastRow = Math.max(sheet.getLastRow(), 1);
  const colAB = lastRow >= 2 ? sheet.getRange(2, 1, lastRow - 1, 2).getDisplayValues() : [];
  let targetRow = 2;
  for (let i = 0; i < colAB.length; i++) {
    if (cleanText(colAB[i][0]) || cleanText(colAB[i][1])) {
      targetRow = i + 3;
    }
  }
  sheet.getRange(targetRow, 1, 1, 2).setValues([[title, cleanText(item.author)]]);
  return { rowNumber: targetRow };
}

function handleDeleteSpinoza(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_SPINOZA);
  if (!sheet) throw new Error('Sheet "' + SHEET_SPINOZA + '" not found.');

  const rowNumber = Number(payload.rowNumber);
  if (!rowNumber || rowNumber < 2 || rowNumber > sheet.getLastRow()) {
    throw new Error('Could not find that row.');
  }
  sheet.getRange(rowNumber, 1, 1, 2).clearContent();
  return { clearedRow: rowNumber };
}

// ==================== VALUE PARSERS ====================

function cleanText(v) {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function normalizeReaderCase(name) {
  const s = cleanText(name);
  if (!s) return '';
  if (s.toLowerCase() === 'sean') return 'Sean';
  if (s.toLowerCase() === 'ariel') return 'Ariel';
  return s;
}

function parseNumberOrNull(v) {
  if (v === '' || v === null || v === undefined) return null;
  if (typeof v === 'number' && !isNaN(v)) return v;
  const n = Number(String(v).trim());
  return isNaN(n) ? null : n;
}

function formatDateValue(rawVal, displayVal) {
  const disp = cleanText(displayVal);
  if (!disp) return '';
  if (disp.toUpperCase() === 'DNF') return 'DNF';
  if (rawVal instanceof Date && !isNaN(rawVal.getTime())) {
    return Utilities.formatDate(rawVal, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(disp)) return disp;
  const parsed = new Date(disp);
  if (!isNaN(parsed.getTime())) {
    return Utilities.formatDate(parsed, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  return disp;
}

function parseDateInput(val) {
  const s = cleanText(val);
  if (!s) return '';
  if (s.toUpperCase() === 'DNF') return 'DNF';
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  return s;
}
