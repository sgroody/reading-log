(() => {
  'use strict';

  // ==================== CONSTANTS & STORAGE KEYS ====================
  const STORAGE = {
    CONN: 'crl_connection_v1',
    READER: 'crl_active_reader_v1',
    THEME: 'crl_theme_v1',
    VIEW: 'crl_view_mode_v1',
    LOCAL_DATA: 'crl_local_preview_data_v1',
  };

  const RATING_STEPS = [null, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];

  const NOISY_SUBJECTS = new Set([
    'accessible book', 'protected daisy', 'in library', 'lending library',
    'overdrive', 'internet archive wishlist', 'large type books',
    'new york times bestseller', 'reading level-grade 11', 'reading level-grade 12',
    'open library staff picks', 'fiction', 'nonfiction', 'general',
  ]);

  // ==================== APP STATE ====================
  const state = {
    mode: 'disconnected', // 'live' | 'preview' | 'disconnected'
    conn: null,           // { url, key }
    activeReader: localStorage.getItem(STORAGE.READER) || 'Sean',
    theme: localStorage.getItem(STORAGE.THEME) || 'light',
    viewMode: localStorage.getItem(STORAGE.VIEW) || 'editorial',
    activeTab: 'log',
    data: {
      spreadsheetTitle: '',
      spreadsheetUrl: '',
      syncedAt: '',
      books: [],
      possibilities: [],
      schedule: [],
      spinoza: { books: [], links: [] },
    },
    filters: {
      search: '',
      reader: 'all',
      year: 'all',
      status: 'completed',
      sort: 'recent',
      possSearch: '',
      possSuggester: 'all',
    },
    expandedNotes: new Set(),
    pickerValues: {
      start: null,
      finish: null,
      edit: null,
    },
    pendingDeleteArmed: false,
    pendingDeleteTimer: null,
    isSyncing: false,
  };

  // ==================== DOM HELPERS ====================
  const $ = (id) => document.getElementById(id);
  const qs = (sel, root = document) => root.querySelector(sel);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(url) {
    const s = String(url || '').trim();
    if (/^https?:\/\//i.test(s)) return s;
    return '';
  }

  function todayIso() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function parseIsoDate(s) {
    const m = String(s || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function diffDaysInclusive(startStr, endStr) {
    const d1 = parseIsoDate(startStr);
    const d2 = parseIsoDate(endStr);
    if (!d1 || !d2) return null;
    const ms = d2.getTime() - d1.getTime();
    return Math.max(1, Math.round(ms / 86400000) + 1);
  }

  function formatShortDate(iso) {
    if (!iso) return '';
    if (String(iso).toUpperCase() === 'DNF') return 'DNF';
    const d = parseIsoDate(iso);
    if (!d) return iso;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function entryStatus(book) {
    const end = String(book.endDate || '').trim();
    if (!end) return 'reading';
    if (end.toUpperCase() === 'DNF') return 'dnf';
    return 'finished';
  }

  function entryYear(book) {
    const end = parseIsoDate(book.endDate);
    if (end) return String(end.getFullYear());
    const start = parseIsoDate(book.startDate);
    if (start) return String(start.getFullYear());
    return '';
  }

  function entrySortDate(book) {
    if (parseIsoDate(book.endDate)) return book.endDate;
    if (parseIsoDate(book.startDate)) return book.startDate;
    return '0000-00-00';
  }

  function formatStars(rating) {
    if (rating === null || rating === undefined || rating === '') return '';
    const r = Number(rating);
    if (isNaN(r)) return '';
    const full = Math.floor(r);
    const half = (r - full) >= 0.45 ? 1 : 0;
    const empty = Math.max(0, 5 - full - half);
    return '★'.repeat(full) + (half ? '½' : '') + '☆'.repeat(empty);
  }

  function coverTone(book) {
    const reader = String(book.reader || '').toLowerCase();
    if (reader === 'sean') return 'sherwood';
    if (reader === 'ariel') return 'oxblood';
    const tones = ['navy', 'umber', 'slate', 'oxblood', 'sherwood'];
    const hash = Array.from(String(book.title || 'x')).reduce((a, c) => a + c.charCodeAt(0), 0);
    return tones[hash % tones.length];
  }

  function renderCoverHtml(book, sizeClass = '') {
    const url = safeUrl(book.coverUrl);
    if (url) {
      return `
        <div class="book-cover ${sizeClass}">
          <img src="${escapeHtml(url)}" alt="" loading="lazy"
            onerror="this.parentElement.innerHTML=window.__fallbackCoverPlate(${escapeHtml(JSON.stringify({ title: book.title || '', author: book.author || '', tone: coverTone(book) }))})" />
        </div>`;
    }
    return `<div class="book-cover ${sizeClass}">${buildCoverPlate(book.title, book.author, coverTone(book))}</div>`;
  }

  function buildCoverPlate(title, author, tone) {
    return `
      <div class="cover-plate" data-tone="${escapeHtml(tone || 'navy')}">
        <span class="cover-plate-title">${escapeHtml(title || 'Untitled')}</span>
        <span class="cover-plate-author">${escapeHtml(author || '')}</span>
      </div>`;
  }
  window.__fallbackCoverPlate = ({ title, author, tone }) => buildCoverPlate(title, author, tone);

  function readerBadgeHtml(reader) {
    const r = String(reader || '').trim();
    if (r.toLowerCase() === 'sean') return '<span class="badge badge-sean">Sean</span>';
    if (r.toLowerCase() === 'ariel') return '<span class="badge badge-ariel">Ariel</span>';
    return `<span class="badge badge-unassigned">${escapeHtml(r || 'Unassigned')}</span>`;
  }

  function toast(message, isError = false) {
    const region = $('toast-region');
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' toast-error' : '');
    el.textContent = message;
    region.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, isError ? 4600 : 2800);
  }

  // ==================== SHARED-BOOK MATCHING ("READ BY BOTH") ====================
  function normalizeTitleKey(title) {
    let s = String(title || '')
      .toLowerCase()
      .replace(/[“”"'’`.,;!?()\[\]]/g, '')
      .replace(/^(the|a|an)\s+/, '')
      .trim();
    const colon = s.indexOf(':');
    if (colon >= 10) s = s.slice(0, colon).trim();
    return s.replace(/\s+/g, ' ');
  }

  function authorTokens(author) {
    return String(author || '')
      .toLowerCase()
      .replace(/[^a-z\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && t !== 'ed' && t !== 'eds');
  }

  function authorsCompatible(a1, a2) {
    const t1 = authorTokens(a1);
    const t2 = authorTokens(a2);
    if (!t1.length || !t2.length) return true;
    const set2 = new Set(t2);
    return t1.some((t) => set2.has(t));
  }

  function computeSharedGroups(books) {
    const byTitle = new Map();
    for (const b of books) {
      const k = normalizeTitleKey(b.title);
      if (!k) continue;
      if (!byTitle.has(k)) byTitle.set(k, []);
      byTitle.get(k).push(b);
    }

    const sharedIds = new Set();
    const groups = [];
    for (const [, list] of byTitle) {
      if (list.length < 2) continue;
      const seans = list.filter((b) => String(b.reader || '').toLowerCase() === 'sean');
      const ariels = list.filter((b) => String(b.reader || '').toLowerCase() === 'ariel');
      if (!seans.length || !ariels.length) continue;

      for (const sb of seans) {
        const match = ariels.find((ab) => authorsCompatible(sb.author, ab.author));
        if (match) {
          sharedIds.add(sb.id);
          sharedIds.add(match.id);
          groups.push({
            key: normalizeTitleKey(sb.title) + '::' + (sb.author || match.author),
            title: sb.title.length >= match.title.length ? sb.title : match.title,
            author: sb.author || match.author,
            subject: sb.subject || match.subject,
            coverUrl: sb.coverUrl || match.coverUrl,
            sean: sb,
            ariel: match,
            latestDate: entrySortDate(sb) >= entrySortDate(match) ? entrySortDate(sb) : entrySortDate(match),
          });
        }
      }
    }
    groups.sort((a, b) => b.latestDate.localeCompare(a.latestDate));
    return { sharedIds, groups };
  }

  // ==================== MAGIC LINK ENCODE / DECODE ====================
  function encodeConnectHash(url, key) {
    const json = JSON.stringify({ u: url, k: key });
    const bytes = new TextEncoder().encode(json);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeConnectHash(token) {
    try {
      let b64 = token.replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      const bin = atob(b64);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const obj = JSON.parse(new TextDecoder().decode(bytes));
      if (obj && obj.u && obj.k) return { url: String(obj.u).trim(), key: String(obj.k).trim() };
    } catch (_) {
      return null;
    }
    return null;
  }

  // ==================== BACKEND API (GOOGLE APPS SCRIPT OR LOCAL PREVIEW) ====================
  async function apiCall(action, extra = {}) {
    if (state.mode === 'preview') {
      return localPreviewMutation(action, extra);
    }
    if (!state.conn || !state.conn.url || !state.conn.key) {
      throw new Error('Not connected to Google Sheets.');
    }

    // Use text/plain to avoid CORS OPTIONS preflight against Google Apps Script
    const res = await fetch(state.conn.url, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action,
        key: state.conn.key,
        ...extra,
      }),
    });

    if (!res.ok) {
      throw new Error(`Sync failed (HTTP ${res.status}). Check your Apps Script deployment.`);
    }

    let json;
    try {
      json = await res.json();
    } catch (_) {
      throw new Error('Google Apps Script returned an unexpected response. Make sure deployment access is set to "Anyone".');
    }

    if (!json.ok) {
      throw new Error(json.error || 'Sync failed.');
    }
    return json;
  }

  function loadLocalPreviewStore() {
    try {
      const saved = localStorage.getItem(STORAGE.LOCAL_DATA);
      if (saved) return JSON.parse(saved);
    } catch (_) {}
    if (window.__LOCAL_PREVIEW_DATA__) {
      const clone = JSON.parse(JSON.stringify(window.__LOCAL_PREVIEW_DATA__));
      localStorage.setItem(STORAGE.LOCAL_DATA, JSON.stringify(clone));
      return clone;
    }
    return null;
  }

  function saveLocalPreviewStore(data) {
    data.syncedAt = new Date().toISOString();
    localStorage.setItem(STORAGE.LOCAL_DATA, JSON.stringify(data));
  }

  function localPreviewMutation(action, extra) {
    const data = state.data;
    if (action === 'bootstrap' || action === 'ping') {
      return { ok: true, data };
    }
    if (action === 'addBook') {
      const e = extra.entry || {};
      const id = 'local_' + Math.random().toString(36).slice(2, 10);
      const days = (e.startDate && e.endDate && e.endDate !== 'DNF')
        ? diffDaysInclusive(e.startDate, e.endDate)
        : null;
      data.books.push({
        id,
        rowNumber: data.books.length + 2,
        hasStoredId: true,
        reader: e.reader || '',
        title: e.title || '',
        author: e.author || '',
        subject: e.subject || '',
        startDate: e.startDate || '',
        endDate: e.endDate || '',
        days,
        rating: e.rating === '' || e.rating === null || e.rating === undefined ? null : Number(e.rating),
        pages: e.pages === '' || e.pages === null || e.pages === undefined ? null : Number(e.pages),
        format: e.format || '',
        notes: e.notes || '',
        coverUrl: e.coverUrl || '',
      });
    } else if (action === 'updateBook') {
      const e = extra.entry || {};
      const idx = data.books.findIndex((b) => b.id === e.id);
      if (idx === -1) throw new Error('Book not found.');
      const days = (e.startDate && e.endDate && e.endDate !== 'DNF')
        ? diffDaysInclusive(e.startDate, e.endDate)
        : null;
      data.books[idx] = {
        ...data.books[idx],
        reader: e.reader || '',
        title: e.title || '',
        author: e.author || '',
        subject: e.subject || '',
        startDate: e.startDate || '',
        endDate: e.endDate || '',
        days,
        rating: e.rating === '' || e.rating === null || e.rating === undefined ? null : Number(e.rating),
        pages: e.pages === '' || e.pages === null || e.pages === undefined ? null : Number(e.pages),
        format: e.format || '',
        notes: e.notes || '',
        coverUrl: e.coverUrl || '',
      };
    } else if (action === 'deleteBook') {
      data.books = data.books.filter((b) => b.id !== extra.id);
    } else if (action === 'addPossibility') {
      const item = extra.item || {};
      data.possibilities.push({
        rowNumber: data.possibilities.length + 2,
        suggester: item.suggester || '',
        title: item.title || '',
        author: item.author || '',
      });
    } else if (action === 'deletePossibility') {
      data.possibilities = data.possibilities.filter((p) => p.rowNumber !== extra.rowNumber);
    } else if (action === 'addSpinoza') {
      const item = extra.item || {};
      data.spinoza.books.push({
        rowNumber: data.spinoza.books.length + 2,
        title: item.title || '',
        author: item.author || '',
      });
    } else if (action === 'deleteSpinoza') {
      data.spinoza.books = data.spinoza.books.filter((s) => s.rowNumber !== extra.rowNumber);
    }
    saveLocalPreviewStore(data);
    return { ok: true, data };
  }

  // ==================== BOOK SEARCH (OPEN LIBRARY + GOOGLE BOOKS) ====================
  function cleanSubjects(list) {
    if (!Array.isArray(list)) return '';
    const out = [];
    const seen = new Set();
    for (const raw of list) {
      const s = String(raw || '').trim();
      if (!s || s.length > 36 || s.includes('--') || s.includes(':')) continue;
      const lower = s.toLowerCase();
      if (NOISY_SUBJECTS.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      out.push(s);
      if (out.length >= 3) break;
    }
    return out.join(', ');
  }

  async function searchBooksApi(query) {
    const q = String(query || '').trim();
    if (!q) return [];

    const olUrl = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=8&fields=key,title,subtitle,author_name,first_publish_year,number_of_pages_median,cover_i,subject`;
    const gbUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=8&printType=books`;

    const fetchWithTimeout = (url, ms = 7500) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ms);
      return fetch(url, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
        .finally(() => clearTimeout(timer));
    };

    const [gbData, olData] = await Promise.all([
      fetchWithTimeout(gbUrl),
      fetchWithTimeout(olUrl),
    ]);

    const candidates = [];

    if (gbData && Array.isArray(gbData.items)) {
      for (const item of gbData.items) {
        const info = item.volumeInfo || {};
        if (!info.title) continue;
        const title = info.subtitle ? `${info.title}: ${info.subtitle}` : info.title;
        const author = Array.isArray(info.authors) ? info.authors.join('; ') : '';
        const cover = info.imageLinks && (info.imageLinks.thumbnail || info.imageLinks.smallThumbnail)
          ? String(info.imageLinks.thumbnail || info.imageLinks.smallThumbnail).replace(/^http:\/\//i, 'https://')
          : '';
        const yearMatch = String(info.publishedDate || '').match(/\d{4}/);
        candidates.push({
          source: 'Google Books',
          title,
          author,
          year: yearMatch ? yearMatch[0] : '',
          pages: info.pageCount ? Number(info.pageCount) : null,
          subject: cleanSubjects(info.categories),
          coverUrl: cover,
        });
      }
    }

    if (olData && Array.isArray(olData.docs)) {
      for (const doc of olData.docs) {
        if (!doc.title) continue;
        const title = doc.subtitle ? `${doc.title}: ${doc.subtitle}` : doc.title;
        const author = Array.isArray(doc.author_name) ? doc.author_name.slice(0, 3).join('; ') : '';
        const cover = doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : '';
        candidates.push({
          source: 'Open Library',
          title,
          author,
          year: doc.first_publish_year ? String(doc.first_publish_year) : '',
          pages: doc.number_of_pages_median ? Number(doc.number_of_pages_median) : null,
          subject: cleanSubjects(doc.subject),
          coverUrl: cover,
        });
      }
    }

    // Deduplicate & merge best metadata
    const merged = [];
    for (const c of candidates) {
      const key = normalizeTitleKey(c.title);
      const existing = merged.find(
        (m) => normalizeTitleKey(m.title) === key && authorsCompatible(m.author, c.author)
      );
      if (existing) {
        if (!existing.coverUrl && c.coverUrl) existing.coverUrl = c.coverUrl;
        if (!existing.pages && c.pages) existing.pages = c.pages;
        if (!existing.subject && c.subject) existing.subject = c.subject;
        if (!existing.year && c.year) existing.year = c.year;
      } else {
        merged.push(c);
      }
    }

    return merged.slice(0, 10);
  }

  // ==================== THEME & READER IDENTITY ====================
  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    localStorage.setItem(STORAGE.THEME, state.theme);
    const moon = $('theme-icon-moon');
    const sun = $('theme-icon-sun');
    if (moon && sun) {
      moon.toggleAttribute('hidden', state.theme === 'dark');
      sun.toggleAttribute('hidden', state.theme !== 'dark');
    }
  }

  function setActiveReader(reader) {
    state.activeReader = reader === 'Ariel' ? 'Ariel' : 'Sean';
    localStorage.setItem(STORAGE.READER, state.activeReader);
    qsa('[data-active-reader]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.activeReader === state.activeReader);
    });
  }

  // ==================== RATING PICKER WIDGET ====================
  function renderRatingPicker(containerId, pickerKey, readoutId = null) {
    const el = $(containerId);
    if (!el) return;
    const current = state.pickerValues[pickerKey];
    el.innerHTML = RATING_STEPS.map((val) => {
      const selected = current === val;
      const label = val === null ? 'None' : String(val);
      return `<button type="button" class="rating-btn ${selected ? 'is-selected' : ''}" data-rating="${val === null ? '' : val}">${label}</button>`;
    }).join('');

    if (readoutId && $(readoutId)) {
      $(readoutId).textContent = current !== null ? `${formatStars(current)} (${current}/5)` : 'Unrated';
    }

    el.onclick = (ev) => {
      const btn = ev.target.closest('.rating-btn');
      if (!btn) return;
      const raw = btn.dataset.rating;
      state.pickerValues[pickerKey] = raw === '' ? null : Number(raw);
      renderRatingPicker(containerId, pickerKey, readoutId);
    };
  }

  // ==================== RENDERING ====================
  function updateSyncStatusText() {
    const el = $('sync-status');
    if (!el) return;
    if (state.mode === 'preview') {
      el.textContent = `Local Preview · ${state.data.books.length} books`;
      return;
    }
    if (state.isSyncing) {
      el.textContent = 'Syncing with Google Sheets...';
      return;
    }
    const when = state.data.syncedAt
      ? new Date(state.data.syncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : '';
    el.textContent = when
      ? `Synced with Google Sheets · ${when}`
      : 'Connected to Google Sheets';
  }

  function renderAll() {
    updateSyncStatusText();
    $('preview-banner').hidden = state.mode !== 'preview';

    $('tab-count-log').textContent = state.data.books.length;
    $('tab-count-possibilities').textContent = state.data.possibilities.length;
    $('tab-count-spinoza').textContent = (state.data.spinoza && state.data.spinoza.books)
      ? state.data.spinoza.books.length
      : 0;

    populateYearFilter();
    renderCurrentlyReading();
    renderStats();
    renderLedger();
    renderPossibilities();
    renderSpinoza();
  }

  function populateYearFilter() {
    const select = $('filter-year');
    const prev = state.filters.year;
    const years = new Set();
    state.data.books.forEach((b) => {
      const y = entryYear(b);
      if (y) years.add(y);
    });
    const sorted = Array.from(years).sort((a, b) => b.localeCompare(a));
    select.innerHTML = '<option value="all">All Years</option>' +
      sorted.map((y) => `<option value="${escapeHtml(y)}">${escapeHtml(y)}</option>`).join('');
    select.value = sorted.includes(prev) ? prev : 'all';
    state.filters.year = select.value;
  }

  function renderCurrentlyReading() {
    const grid = $('active-books-grid');
    const active = state.data.books
      .filter((b) => entryStatus(b) === 'reading')
      .sort((a, b) => {
        // Put the current user's active reads first, then most recently started
        const aMine = a.reader === state.activeReader ? 0 : 1;
        const bMine = b.reader === state.activeReader ? 0 : 1;
        if (aMine !== bMine) return aMine - bMine;
        return entrySortDate(b).localeCompare(entrySortDate(a));
      });

    $('active-shelf-sub').textContent = active.length
      ? `${active.length} active ${active.length === 1 ? 'book' : 'books'} across Sean & Ariel`
      : 'Nothing actively being read right now — start a book to add it here.';

    if (!active.length) {
      grid.innerHTML = `
        <div class="empty-shelf">
          No books currently in progress. Click <strong>Start a Book</strong> above to search a title and begin tracking.
        </div>`;
      return;
    }

    const today = todayIso();
    grid.innerHTML = active.map((book) => {
      const daysSoFar = book.startDate ? diffDaysInclusive(book.startDate, today) : null;
      const metaParts = [];
      if (book.startDate) metaParts.push(`Started ${formatShortDate(book.startDate)}`);
      if (book.format) metaParts.push(book.format);
      if (book.pages) metaParts.push(`${book.pages} pp.`);
      if (book.subject) metaParts.push(book.subject);

      return `
        <article class="active-card" data-entry-id="${escapeHtml(book.id)}">
          ${renderCoverHtml(book)}
          <div class="active-card-body">
            <div class="active-card-top">
              ${readerBadgeHtml(book.reader)}
              ${daysSoFar ? `<span class="day-pill">Day ${daysSoFar}</span>` : ''}
            </div>
            <h3 class="active-card-title">${escapeHtml(book.title)}</h3>
            ${book.author ? `<p class="active-card-author">${escapeHtml(book.author)}</p>` : ''}
            ${metaParts.length ? `<div class="active-card-meta">${metaParts.map((m) => `<span>${escapeHtml(m)}</span>`).join('')}</div>` : ''}
            ${book.notes ? `<p class="active-card-note">${escapeHtml(book.notes)}</p>` : ''}
            <div class="active-card-actions">
              <button type="button" class="btn btn-sherwood btn-sm" data-action="finish" data-id="${escapeHtml(book.id)}">Mark Done</button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="edit" data-id="${escapeHtml(book.id)}">Edit</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="dnf" data-id="${escapeHtml(book.id)}">DNF</button>
            </div>
          </div>
        </article>`;
    }).join('');
  }

  function renderStats() {
    const strip = $('stats-strip');
    const year = state.filters.year;
    const pool = state.data.books.filter((b) => year === 'all' || entryYear(b) === year);
    const finished = pool.filter((b) => entryStatus(b) === 'finished');

    const byReader = (name) => finished.filter((b) => String(b.reader || '').toLowerCase() === name);
    const seanBooks = byReader('sean');
    const arielBooks = byReader('ariel');

    const avgRating = (arr) => {
      const rated = arr.map((b) => b.rating).filter((r) => typeof r === 'number' && !isNaN(r));
      if (!rated.length) return null;
      return (rated.reduce((s, x) => s + x, 0) / rated.length).toFixed(2);
    };
    const sumPages = (arr) => arr.reduce((s, b) => s + (Number(b.pages) || 0), 0);

    const { groups } = computeSharedGroups(pool);
    const arielPages = sumPages(arielBooks);
    const seanPages = sumPages(seanBooks);
    const seanAvg = avgRating(seanBooks);
    const arielAvg = avgRating(arielBooks);
    const scopeLabel = year === 'all' ? 'All Time' : year;

    strip.innerHTML = `
      <div class="stat-item">
        <div class="stat-label">Finished (${escapeHtml(scopeLabel)})</div>
        <div class="stat-value">${finished.length} books</div>
        <div class="stat-detail">${pool.filter((b) => entryStatus(b) === 'reading').length} reading · ${pool.filter((b) => entryStatus(b) === 'dnf').length} DNF</div>
      </div>
      <div class="stat-item">
        <div class="stat-label">Sean</div>
        <div class="stat-value">${seanBooks.length} finished</div>
        <div class="stat-detail">${seanAvg ? `Avg ★ ${seanAvg}` : 'No ratings yet'}${seanPages ? ` · ${seanPages.toLocaleString()} pp.` : ''}</div>
      </div>
      <div class="stat-item">
        <div class="stat-label">Ariel</div>
        <div class="stat-value">${arielBooks.length} finished</div>
        <div class="stat-detail">${arielAvg ? `Avg ★ ${arielAvg}` : 'No ratings yet'}${arielPages ? ` · ${arielPages.toLocaleString()} pp.` : ''}</div>
      </div>
      <div class="stat-item">
        <div class="stat-label">Read by Both</div>
        <div class="stat-value">${groups.length} shared</div>
        <div class="stat-detail">Side-by-side notes &amp; ratings</div>
      </div>`;
  }

  function getFilteredBooks() {
    const q = state.filters.search.trim().toLowerCase();
    const { reader, year, status, sort } = state.filters;
    const { sharedIds } = computeSharedGroups(state.data.books);

    let list = state.data.books.filter((b) => {
      const st = entryStatus(b);
      if (status === 'completed' && st === 'reading') return false;
      if (status === 'finished' && st !== 'finished') return false;
      if (status === 'reading' && st !== 'reading') return false;
      if (status === 'dnf' && st !== 'dnf') return false;
      if (status === 'notes' && !String(b.notes || '').trim()) return false;

      if (year !== 'all' && entryYear(b) !== year) return false;
      if (reader === 'Sean' && String(b.reader || '').toLowerCase() !== 'sean') return false;
      if (reader === 'Ariel' && String(b.reader || '').toLowerCase() !== 'ariel') return false;
      if (reader === 'both' && !sharedIds.has(b.id)) return false;

      if (q) {
        const hay = `${b.title} ${b.author} ${b.subject} ${b.notes} ${b.format} ${b.reader}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sort === 'recent') return entrySortDate(b).localeCompare(entrySortDate(a)) || (b.rowNumber - a.rowNumber);
      if (sort === 'oldest') return entrySortDate(a).localeCompare(entrySortDate(b)) || (a.rowNumber - b.rowNumber);
      if (sort === 'rating-desc') return (b.rating ?? -1) - (a.rating ?? -1) || entrySortDate(b).localeCompare(entrySortDate(a));
      if (sort === 'rating-asc') return (a.rating ?? 99) - (b.rating ?? 99) || entrySortDate(b).localeCompare(entrySortDate(a));
      if (sort === 'pages-desc') return (b.pages ?? -1) - (a.pages ?? -1);
      if (sort === 'days-desc') return (b.days ?? -1) - (a.days ?? -1);
      if (sort === 'title') return String(a.title || '').localeCompare(String(b.title || ''));
      if (sort === 'author') return String(a.author || '').localeCompare(String(b.author || ''));
      return 0;
    });

    return { list, sharedIds };
  }

  function renderLedger() {
    const container = $('ledger-container');
    const { list, sharedIds } = getFilteredBooks();

    // Special side-by-side comparison mode when "Read by Both" filter is active in Editorial view
    if (state.filters.reader === 'both' && state.viewMode === 'editorial') {
      const { groups } = computeSharedGroups(list);
      $('results-count').textContent = `${groups.length} shared ${groups.length === 1 ? 'book' : 'books'}`;
      if (!groups.length) {
        container.innerHTML = `<div class="empty-state">No shared books match your current filters.</div>`;
        return;
      }
      container.innerHTML = `<div class="ledger-stream">${groups.map(renderSharedGroupCard).join('')}</div>`;
      return;
    }

    $('results-count').textContent = `${list.length} ${list.length === 1 ? 'entry' : 'entries'}`;

    if (!list.length) {
      container.innerHTML = `<div class="empty-state">No entries match your current search or filters.</div>`;
      return;
    }

    if (state.viewMode === 'table') {
      container.innerHTML = renderLedgerTable(list, sharedIds);
    } else {
      container.innerHTML = `<div class="ledger-stream">${list.map((b) => renderEditorialEntry(b, sharedIds.has(b.id))).join('')}</div>`;
    }
  }

  function renderEditorialEntry(book, isShared) {
    const st = entryStatus(book);
    const hasNotes = Boolean(book.notes && book.notes.trim());
    const longNotes = hasNotes && (book.notes.length > 290 || book.notes.split('\n').length > 4);
    const isExpanded = state.expandedNotes.has(book.id);

    const dateStr = st === 'reading'
      ? `Started ${formatShortDate(book.startDate)}`
      : st === 'dnf'
        ? `${formatShortDate(book.startDate)} → DNF`
        : (book.startDate && book.endDate && book.startDate !== book.endDate)
          ? `${formatShortDate(book.startDate)} – ${formatShortDate(book.endDate)}`
          : formatShortDate(book.endDate || book.startDate);

    const daysText = (st === 'finished' && book.days)
      ? `${book.days} ${book.days === 1 ? 'day' : 'days'}`
      : '';

    return `
      <article class="ledger-entry" data-entry-id="${escapeHtml(book.id)}">
        ${renderCoverHtml(book, 'book-cover-sm')}
        <div class="entry-main">
          <div class="entry-head">
            <div>
              <div class="entry-title-row">
                <h3 class="entry-title">${escapeHtml(book.title)}</h3>
                ${readerBadgeHtml(book.reader)}
                ${isShared ? '<span class="badge badge-brass">Read by Both</span>' : ''}
                ${st === 'dnf' ? '<span class="badge badge-dnf">DNF</span>' : ''}
                ${st === 'reading' ? '<span class="badge badge-subtle">Reading</span>' : ''}
              </div>
              ${book.author ? `<p class="entry-author">${escapeHtml(book.author)}</p>` : ''}
            </div>

            ${book.rating !== null && book.rating !== undefined ? `
              <div class="entry-rating-block" title="Rated ${book.rating} out of 5">
                <span class="stars">${formatStars(book.rating)}</span>
                <span class="rating-num">${book.rating}</span>
              </div>` : ''}
          </div>

          <div class="entry-meta">
            ${dateStr ? `<span class="meta-mono">${escapeHtml(dateStr)}</span>` : ''}
            ${daysText ? `<span class="meta-mono">${escapeHtml(daysText)}</span>` : ''}
            ${book.pages ? `<span class="meta-mono">${book.pages} pp.</span>` : ''}
            ${book.format ? `<span>${escapeHtml(book.format)}</span>` : ''}
            ${book.subject ? `<span>${escapeHtml(book.subject)}</span>` : ''}
          </div>

          ${hasNotes ? `
            <div class="entry-notes ${longNotes && !isExpanded ? 'is-clamped' : ''}">${escapeHtml(book.notes)}</div>
            ${longNotes ? `
              <button type="button" class="btn-link notes-toggle" data-action="toggle-notes" data-id="${escapeHtml(book.id)}">
                ${isExpanded ? 'Show less' : 'Read full notes'}
              </button>` : ''}
          ` : ''}

          <div class="entry-actions">
            ${st === 'reading' ? `<button type="button" class="btn btn-sherwood btn-sm" data-action="finish" data-id="${escapeHtml(book.id)}">Mark Done</button>` : ''}
            <button type="button" class="btn btn-ghost btn-sm" data-action="edit" data-id="${escapeHtml(book.id)}">Edit</button>
          </div>
        </div>
      </article>`;
  }

  function renderSharedGroupCard(g) {
    const renderCol = (book) => {
      const dateStr = book.endDate === 'DNF'
        ? `${formatShortDate(book.startDate)} → DNF`
        : book.endDate
          ? `${formatShortDate(book.startDate)} – ${formatShortDate(book.endDate)}`
          : `Started ${formatShortDate(book.startDate)}`;
      return `
        <div class="shared-col">
          <div class="shared-col-head">
            ${readerBadgeHtml(book.reader)}
            ${book.rating !== null && book.rating !== undefined
              ? `<span><span class="stars">${formatStars(book.rating)}</span><span class="rating-num">${book.rating}</span></span>`
              : '<span class="field-hint">Unrated</span>'}
          </div>
          <div class="entry-meta">
            ${dateStr ? `<span class="meta-mono">${escapeHtml(dateStr)}</span>` : ''}
            ${book.days ? `<span class="meta-mono">${book.days}d</span>` : ''}
            ${book.pages ? `<span class="meta-mono">${book.pages} pp.</span>` : ''}
            ${book.format ? `<span>${escapeHtml(book.format)}</span>` : ''}
          </div>
          ${book.notes
            ? `<div class="entry-notes">${escapeHtml(book.notes)}</div>`
            : `<p class="field-hint" style="margin-top:8px;">No notes recorded.</p>`}
          <div class="entry-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-action="edit" data-id="${escapeHtml(book.id)}">Edit</button>
          </div>
        </div>`;
    };

    return `
      <article class="shared-card">
        <div class="shared-card-head">
          ${renderCoverHtml({ title: g.title, author: g.author, coverUrl: g.coverUrl }, 'book-cover-sm')}
          <div>
            <div class="entry-title-row">
              <h3 class="entry-title">${escapeHtml(g.title)}</h3>
              <span class="badge badge-brass">Read by Both</span>
            </div>
            ${g.author ? `<p class="entry-author">${escapeHtml(g.author)}</p>` : ''}
            ${g.subject ? `<p class="field-hint">${escapeHtml(g.subject)}</p>` : ''}
          </div>
        </div>
        <div class="shared-columns">
          ${renderCol(g.sean)}
          ${renderCol(g.ariel)}
        </div>
      </article>`;
  }

  function renderLedgerTable(list, sharedIds) {
    return `
      <div class="table-wrap">
        <table class="ledger-table">
          <thead>
            <tr>
              <th>Reader</th>
              <th>Title &amp; Author</th>
              <th>Subject</th>
              <th>Dates</th>
              <th>Days</th>
              <th>Rating</th>
              <th>Pages</th>
              <th>Format</th>
              <th>Notes</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${list.map((b) => `
              <tr>
                <td>${readerBadgeHtml(b.reader)}</td>
                <td>
                  <div class="td-title">${escapeHtml(b.title)} ${sharedIds.has(b.id) ? '<span class="badge badge-brass">Shared</span>' : ''}</div>
                  <div class="td-author">${escapeHtml(b.author)}</div>
                </td>
                <td>${escapeHtml(b.subject)}</td>
                <td class="td-mono">${escapeHtml(b.startDate || '')}${b.endDate ? ` → ${escapeHtml(b.endDate)}` : ' (reading)'}</td>
                <td class="td-mono">${b.days ?? ''}</td>
                <td class="td-mono">${b.rating !== null && b.rating !== undefined ? `★ ${b.rating}` : ''}</td>
                <td class="td-mono">${b.pages ?? ''}</td>
                <td>${escapeHtml(b.format)}</td>
                <td><div class="td-note-preview">${escapeHtml(b.notes)}</div></td>
                <td><button type="button" class="btn btn-ghost btn-sm" data-action="edit" data-id="${escapeHtml(b.id)}">Edit</button></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderPossibilities() {
    const q = state.filters.possSearch.trim().toLowerCase();
    const who = state.filters.possSuggester;
    const loggedKeys = new Set(state.data.books.map((b) => normalizeTitleKey(b.title)));

    // Schedule drawer (preserved from columns E:I)
    const sched = state.data.schedule || [];
    const drawer = $('schedule-drawer');
    if (sched.length) {
      drawer.hidden = false;
      $('schedule-count').textContent = `${sched.length} weeks`;
      $('schedule-table-wrap').innerHTML = `
        <table class="ledger-table">
          <thead>
            <tr><th>Week</th><th>Section</th><th>Pages</th><th>Core Pages</th></tr>
          </thead>
          <tbody>
            ${sched.map((s) => `
              <tr>
                <td class="td-mono">${escapeHtml(s.week)}</td>
                <td>${escapeHtml(s.section)}</td>
                <td class="td-mono">${escapeHtml(s.pages)}</td>
                <td class="td-mono">${escapeHtml(s.realPages)}</td>
              </tr>`).join('')}
          </tbody>
        </table>`;
    } else {
      drawer.hidden = true;
    }

    const items = (state.data.possibilities || []).filter((p) => {
      if (who !== 'all' && String(p.suggester || '').toLowerCase() !== who.toLowerCase()) return false;
      if (q && !`${p.title} ${p.author} ${p.suggester}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const el = $('possibilities-list');
    if (!items.length) {
      el.innerHTML = `<div class="empty-state">No reading group possibilities match that filter.</div>`;
      return;
    }

    el.innerHTML = items.map((p) => {
      const alreadyLogged = loggedKeys.has(normalizeTitleKey(p.title));
      return `
        <article class="catalog-card">
          <div class="catalog-card-top">
            <div>
              <h3 class="catalog-title">${escapeHtml(p.title)}</h3>
              ${p.author ? `<p class="catalog-author">${escapeHtml(p.author)}</p>` : ''}
            </div>
            ${readerBadgeHtml(p.suggester)}
          </div>
          <div class="catalog-actions">
            <div style="display:flex; gap:6px; align-items:center;">
              <button type="button" class="btn btn-secondary btn-sm"
                data-action="promote-possibility"
                data-title="${escapeHtml(p.title)}"
                data-author="${escapeHtml(p.author)}">Start Reading</button>
              ${alreadyLogged ? '<span class="badge badge-subtle">In Log</span>' : ''}
            </div>
            <button type="button" class="btn btn-ghost btn-sm"
              data-action="delete-possibility"
              data-row="${p.rowNumber}"
              data-title="${escapeHtml(p.title)}"
              title="Remove from possibilities">Remove</button>
          </div>
        </article>`;
    }).join('');
  }

  function renderSpinoza() {
    const sp = state.data.spinoza || { books: [], links: [] };
    const linksEl = $('spinoza-links');
    const listEl = $('spinoza-list');
    const loggedKeys = new Set(state.data.books.map((b) => normalizeTitleKey(b.title)));

    linksEl.innerHTML = (sp.links || []).map((lk) => {
      const href = safeUrl(lk.url);
      if (!href) return '';
      return `
        <a class="resource-link-card" href="${escapeHtml(href)}" target="_blank" rel="noopener">
          <span>${escapeHtml(lk.label)}</span>
          <span aria-hidden="true">&nearr;</span>
        </a>`;
    }).join('');

    if (!sp.books || !sp.books.length) {
      listEl.innerHTML = `<div class="empty-state">No Spinoza texts listed yet.</div>`;
      return;
    }

    listEl.innerHTML = sp.books.map((b) => {
      const inLog = loggedKeys.has(normalizeTitleKey(b.title));
      return `
        <article class="catalog-card">
          <div>
            <h3 class="catalog-title">${escapeHtml(b.title)}</h3>
            ${b.author ? `<p class="catalog-author">${escapeHtml(b.author)}</p>` : ''}
          </div>
          <div class="catalog-actions">
            <div style="display:flex; gap:6px; align-items:center;">
              <button type="button" class="btn btn-secondary btn-sm"
                data-action="promote-spinoza"
                data-title="${escapeHtml(b.title)}"
                data-author="${escapeHtml(b.author)}">Start Reading</button>
              ${inLog ? '<span class="badge badge-subtle">In Log</span>' : ''}
            </div>
            <button type="button" class="btn btn-ghost btn-sm"
              data-action="delete-spinoza"
              data-row="${b.rowNumber}"
              data-title="${escapeHtml(b.title)}">Remove</button>
          </div>
        </article>`;
    }).join('');
  }

  // ==================== MODALS MANAGEMENT ====================
  function openModal(id) {
    $(id).hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeAllModals() {
    qsa('.modal-backdrop').forEach((m) => { m.hidden = true; });
    document.body.style.overflow = '';
    resetDeleteArm();
  }

  function resetDeleteArm() {
    state.pendingDeleteArmed = false;
    clearTimeout(state.pendingDeleteTimer);
    const btn = $('btn-delete-entry');
    if (btn) btn.textContent = 'Delete Entry';
  }

  // ==================== START BOOK MODAL ====================
  function openStartBookModal(prefill = null) {
    $('start-step-search').hidden = false;
    $('start-confirm-form').hidden = true;
    $('book-search-input').value = '';
    $('book-search-results').innerHTML = '';
    $('book-search-status').textContent = 'Search Open Library & Google Books to auto-fill title, author, cover, page count, and subject.';

    const backfill = qs('.backfill-toggle', $('modal-start'));
    if (backfill) backfill.open = false;

    state.pickerValues.start = null;
    renderRatingPicker('start-rating-picker', 'start');

    openModal('modal-start');

    if (prefill && prefill.title) {
      const q = `${prefill.title} ${prefill.author || ''}`.trim();
      $('book-search-input').value = q;
      runStartBookSearch(q, prefill);
    } else {
      setTimeout(() => $('book-search-input').focus(), 40);
    }
  }

  async function runStartBookSearch(query, fallbackPrefill = null) {
    const status = $('book-search-status');
    const resultsEl = $('book-search-results');
    const btn = $('book-search-btn');

    status.textContent = `Searching for "${query}"...`;
    resultsEl.innerHTML = '';
    btn.disabled = true;

    try {
      const results = await searchBooksApi(query);
      if (!results.length) {
        status.textContent = 'No matching books found online — you can enter the details manually below.';
        if (fallbackPrefill) {
          populateStartConfirmForm({
            title: fallbackPrefill.title,
            author: fallbackPrefill.author || '',
            subject: fallbackPrefill.subject || '',
            pages: '',
            coverUrl: '',
          });
        }
        return;
      }

      status.textContent = `Found ${results.length} ${results.length === 1 ? 'match' : 'matches'}. Click the right edition to confirm:`;
      resultsEl.innerHTML = results.map((r, idx) => `
        <button type="button" class="search-result-item" data-pick-idx="${idx}">
          ${renderCoverHtml(r, 'book-cover-sm')}
          <div class="search-result-meta">
            <div class="search-result-title">${escapeHtml(r.title)}</div>
            <div class="search-result-author">${escapeHtml(r.author || 'Unknown author')}</div>
            <div class="search-result-sub">
              ${r.year ? `<span>${escapeHtml(r.year)}</span>` : ''}
              ${r.pages ? `<span>${r.pages} pp.</span>` : ''}
              ${r.subject ? `<span>${escapeHtml(r.subject)}</span>` : ''}
              <span>${escapeHtml(r.source)}</span>
            </div>
          </div>
          <span class="search-result-pick">Select &rarr;</span>
        </button>`).join('');

      resultsEl.onclick = (ev) => {
        const item = ev.target.closest('[data-pick-idx]');
        if (!item) return;
        const chosen = results[Number(item.dataset.pickIdx)];
        if (chosen) {
          populateStartConfirmForm({
            ...chosen,
            subject: chosen.subject || (fallbackPrefill && fallbackPrefill.subject) || '',
          });
        }
      };
    } catch (_) {
      status.textContent = 'Book lookup is unavailable right now — enter details manually below.';
    } finally {
      btn.disabled = false;
    }
  }

  function populateStartConfirmForm(book) {
    $('start-step-search').hidden = true;
    $('start-confirm-form').hidden = false;

    $('start-preview-heading').textContent = book.title || 'New Book';
    $('start-cover-preview').innerHTML = renderCoverHtml({
      title: book.title || 'New Book',
      author: book.author || '',
      reader: state.activeReader,
      coverUrl: book.coverUrl || '',
    }, 'book-cover-sm');

    $('start-title').value = book.title || '';
    $('start-author').value = book.author || '';
    $('start-reader').value = state.activeReader;
    $('start-date').value = todayIso();
    $('start-pages').value = book.pages || '';
    $('start-subject').value = book.subject || '';
    $('start-format').value = '';
    $('start-notes').value = '';
    $('start-end-date').value = '';
    $('start-cover-url').value = book.coverUrl || '';
    state.pickerValues.start = null;
    renderRatingPicker('start-rating-picker', 'start');

    updateStartSubmitLabel();
    setTimeout(() => $('start-format').focus(), 40);
  }

  function updateStartSubmitLabel() {
    const endDate = $('start-end-date').value.trim();
    $('start-submit-btn').textContent = endDate ? 'Add Finished Book' : 'Start Reading';
  }

  // ==================== FINISH & REVIEW MODAL ====================
  function openFinishModal(bookId, defaultOutcome = 'finished') {
    const book = state.data.books.find((b) => b.id === bookId);
    if (!book) return;

    $('finish-entry-id').value = book.id;
    $('finish-book-summary').innerHTML = `
      ${renderCoverHtml(book, 'book-cover-sm')}
      <div>
        <div class="entry-title-row">
          <strong>${escapeHtml(book.title)}</strong>
          ${readerBadgeHtml(book.reader)}
        </div>
        ${book.author ? `<div class="field-hint">${escapeHtml(book.author)}</div>` : ''}
        ${book.startDate ? `<div class="field-hint">Started ${escapeHtml(formatShortDate(book.startDate))}</div>` : ''}
      </div>`;

    const radio = qs(`input[name="finish-outcome"][value="${defaultOutcome}"]`);
    if (radio) radio.checked = true;

    $('finish-end-date').value = (book.endDate && book.endDate !== 'DNF') ? book.endDate : todayIso();
    $('finish-pages').value = book.pages ?? '';
    $('finish-format').value = book.format || '';
    $('finish-notes').value = book.notes || '';

    state.pickerValues.finish = (book.rating !== null && book.rating !== undefined) ? Number(book.rating) : null;
    renderRatingPicker('finish-rating-picker', 'finish', 'finish-rating-readout');

    updateFinishModalState(book);
    openModal('modal-finish');
    setTimeout(() => $('finish-notes').focus(), 40);
  }

  function updateFinishModalState(book) {
    const outcome = qs('input[name="finish-outcome"]:checked')?.value || 'finished';
    const isDnf = outcome === 'dnf';
    $('finish-end-date-field').hidden = isDnf;
    $('finish-submit-btn').textContent = isDnf ? 'Save as DNF' : 'Save & Mark Done';

    const hint = $('finish-days-hint');
    if (!isDnf && book && book.startDate && $('finish-end-date').value) {
      const days = diffDaysInclusive(book.startDate, $('finish-end-date').value);
      hint.textContent = days ? `${days} ${days === 1 ? 'day' : 'days'} total` : '';
    } else {
      hint.textContent = '';
    }
  }

  // ==================== EDIT ENTRY MODAL ====================
  function openEditModal(bookId) {
    const book = state.data.books.find((b) => b.id === bookId);
    if (!book) return;

    resetDeleteArm();
    $('edit-lookup-results').hidden = true;
    $('edit-lookup-results').innerHTML = '';

    $('edit-entry-id').value = book.id;
    $('edit-title').value = book.title || '';
    $('edit-author').value = book.author || '';
    $('edit-reader').value = book.reader || '';
    $('edit-start-date').value = parseIsoDate(book.startDate) ? book.startDate : '';
    $('edit-end-date').value = book.endDate || '';
    $('edit-subject').value = book.subject || '';
    $('edit-pages').value = book.pages ?? '';
    $('edit-format').value = book.format || '';
    $('edit-notes').value = book.notes || '';
    $('edit-cover-url').value = book.coverUrl || '';

    $('edit-cover-preview').innerHTML = renderCoverHtml(book, 'book-cover-sm');

    state.pickerValues.edit = (book.rating !== null && book.rating !== undefined) ? Number(book.rating) : null;
    renderRatingPicker('edit-rating-picker', 'edit', 'edit-rating-readout');

    openModal('modal-edit');
  }

  // ==================== SUGGEST BOOK MODAL ====================
  function openSuggestModal(mode) {
    $('suggest-mode').value = mode;
    $('modal-suggest-eyebrow').textContent = mode === 'spinoza'
      ? 'Spinoza Extravaganza'
      : 'Reading Group Possibilities';
    $('modal-suggest-title').textContent = mode === 'spinoza'
      ? 'Add Spinoza Reading'
      : 'Suggest a Book';
    $('suggest-who-field').hidden = mode === 'spinoza';
    $('suggest-who').value = state.activeReader;
    $('suggest-title').value = '';
    $('suggest-author').value = '';
    $('suggest-search-input').value = '';
    $('suggest-search-results').hidden = true;
    $('suggest-search-results').innerHTML = '';
    openModal('modal-suggest');
    setTimeout(() => $('suggest-search-input').focus(), 40);
  }

  // ==================== SETTINGS & EXPORT ====================
  function openSettingsModal() {
    const shareBox = $('settings-share-box');
    const openSheetBtn = $('btn-open-sheet');
    const connSummary = $('settings-conn-summary');

    if (state.mode === 'live' && state.conn) {
      shareBox.hidden = false;
      const shortUrl = state.conn.url.length > 56
        ? state.conn.url.slice(0, 40) + '...' + state.conn.url.slice(-14)
        : state.conn.url;
      connSummary.textContent = `Live Google Sheet sync active (${shortUrl}).`;
      if (safeUrl(state.data.spreadsheetUrl)) {
        openSheetBtn.href = state.data.spreadsheetUrl;
        openSheetBtn.hidden = false;
      } else {
        openSheetBtn.hidden = true;
      }
    } else {
      shareBox.hidden = true;
      connSummary.textContent = 'Currently in Local Preview Mode (changes stay in this browser until you connect your Google Sheet).';
    }

    openModal('modal-settings');
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCsv() {
    const headers = ['Reader', 'Title', 'Author', 'Subject', 'Start Date', 'End Date', 'Days', 'Rating', 'Core Page Count', 'Format', 'Notes'];
    const esc = (v) => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = [headers.join(',')];
    for (const b of state.data.books) {
      rows.push([
        b.reader, b.title, b.author, b.subject, b.startDate, b.endDate,
        b.days ?? '', b.rating ?? '', b.pages ?? '', b.format, b.notes,
      ].map(esc).join(','));
    }
    downloadFile(`reading-log-${todayIso()}.csv`, rows.join('\r\n'), 'text/csv;charset=utf-8');
    toast('Downloaded CSV backup.');
  }

  function exportJson() {
    downloadFile(`reading-log-${todayIso()}.json`, JSON.stringify(state.data, null, 2), 'application/json;charset=utf-8');
    toast('Downloaded JSON backup.');
  }

  // ==================== SYNC / BOOTSTRAP ====================
  async function connectLive(url, key, reader, silent = false) {
    const cleanUrl = String(url || '').trim();
    const cleanKey = String(key || '').trim();
    if (!cleanUrl || !cleanKey) throw new Error('Please enter both the Apps Script URL and passphrase.');

    state.conn = { url: cleanUrl, key: cleanKey };
    state.mode = 'live';
    state.isSyncing = true;
    updateSyncStatusText();

    try {
      const res = await apiCall('bootstrap');
      state.data = res.data;
      localStorage.setItem(STORAGE.CONN, JSON.stringify(state.conn));
      if (reader) setActiveReader(reader);
      showAppScreen();
      renderAll();
      if (!silent) toast('Connected to Google Sheets.');
    } catch (err) {
      state.mode = 'disconnected';
      throw err;
    } finally {
      state.isSyncing = false;
      updateSyncStatusText();
    }
  }

  function enterLocalPreview() {
    const data = loadLocalPreviewStore();
    if (!data) {
      toast('No local preview data found.', true);
      return;
    }
    state.mode = 'preview';
    state.data = data;
    showAppScreen();
    renderAll();
    toast('Opened local preview with 86 imported books.');
  }

  async function refreshFromRemote() {
    if (state.mode !== 'live') {
      renderAll();
      toast('Local preview is up to date.');
      return;
    }
    const btn = $('btn-refresh');
    btn.classList.add('is-spinning');
    state.isSyncing = true;
    updateSyncStatusText();
    try {
      const res = await apiCall('bootstrap');
      state.data = res.data;
      renderAll();
      toast('Synced with Google Sheets.');
    } catch (err) {
      toast(err.message || 'Could not refresh.', true);
    } finally {
      state.isSyncing = false;
      btn.classList.remove('is-spinning');
      updateSyncStatusText();
    }
  }

  function showConnectScreen(prefillConn = null) {
    $('connect-screen').hidden = false;
    $('app-shell').hidden = true;
    $('connect-error').hidden = true;

    const previewBtn = $('local-preview-btn');
    previewBtn.hidden = !window.__LOCAL_PREVIEW_DATA__;

    if (prefillConn) {
      $('connect-url').value = prefillConn.url || '';
      $('connect-key').value = prefillConn.key || '';
    }
    const radio = qs(`input[name="connect-reader"][value="${state.activeReader}"]`);
    if (radio) radio.checked = true;
  }

  function showAppScreen() {
    $('connect-screen').hidden = true;
    $('app-shell').hidden = false;
    setActiveReader(state.activeReader);
  }

  // ==================== EVENT WIRING ====================
  function wireEvents() {
    // Theme toggle
    $('btn-theme').addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    // Reader identity switcher
    qsa('[data-active-reader]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setActiveReader(btn.dataset.activeReader);
        renderCurrentlyReading();
        toast(`Now logging as ${state.activeReader}.`);
      });
    });

    // Tabs
    qsa('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.tab;
        qsa('.tab-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
        $('tab-log').hidden = state.activeTab !== 'log';
        $('tab-possibilities').hidden = state.activeTab !== 'possibilities';
        $('tab-spinoza').hidden = state.activeTab !== 'spinoza';
      });
    });

    // Connect form
    $('connect-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const errBox = $('connect-error');
      const submit = $('connect-submit');
      errBox.hidden = true;
      submit.disabled = true;
      submit.textContent = 'Connecting...';
      try {
        const url = $('connect-url').value.trim();
        const key = $('connect-key').value.trim();
        const reader = qs('input[name="connect-reader"]:checked')?.value || 'Sean';
        await connectLive(url, key, reader);
      } catch (err) {
        errBox.textContent = err.message || 'Could not connect.';
        errBox.hidden = false;
      } finally {
        submit.disabled = false;
        submit.textContent = 'Open Reading Log';
      }
    });

    $('local-preview-btn').addEventListener('click', enterLocalPreview);
    $('btn-connect-live-from-banner').addEventListener('click', () => showConnectScreen(state.conn));

    // Top bar actions
    $('btn-start-book').addEventListener('click', () => openStartBookModal());
    $('btn-start-book-inline').addEventListener('click', () => openStartBookModal());
    $('btn-refresh').addEventListener('click', refreshFromRemote);
    $('btn-settings').addEventListener('click', openSettingsModal);

    // Filters
    $('filter-search').addEventListener('input', (ev) => {
      state.filters.search = ev.target.value;
      renderLedger();
    });
    qsa('[data-reader-filter]').forEach((pill) => {
      pill.addEventListener('click', () => {
        state.filters.reader = pill.dataset.readerFilter;
        qsa('[data-reader-filter]').forEach((p) => p.classList.toggle('is-active', p === pill));
        renderLedger();
      });
    });
    $('filter-year').addEventListener('change', (ev) => {
      state.filters.year = ev.target.value;
      renderStats();
      renderLedger();
    });
    $('filter-status').addEventListener('change', (ev) => {
      state.filters.status = ev.target.value;
      renderLedger();
    });
    $('filter-sort').addEventListener('change', (ev) => {
      state.filters.sort = ev.target.value;
      renderLedger();
    });
    qsa('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.viewMode = btn.dataset.view;
        localStorage.setItem(STORAGE.VIEW, state.viewMode);
        qsa('[data-view]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderLedger();
      });
    });

    // Possibilities filters
    $('poss-search').addEventListener('input', (ev) => {
      state.filters.possSearch = ev.target.value;
      renderPossibilities();
    });
    qsa('[data-sugg-filter]').forEach((pill) => {
      pill.addEventListener('click', () => {
        state.filters.possSuggester = pill.dataset.suggFilter;
        qsa('[data-sugg-filter]').forEach((p) => p.classList.toggle('is-active', p === pill));
        renderPossibilities();
      });
    });

    $('btn-add-possibility').addEventListener('click', () => openSuggestModal('possibility'));
    $('btn-add-spinoza').addEventListener('click', () => openSuggestModal('spinoza'));

    // Delegated clicks inside main content
    document.addEventListener('click', async (ev) => {
      const closeBtn = ev.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeAllModals();
        return;
      }
      if (ev.target.classList.contains('modal-backdrop')) {
        closeAllModals();
        return;
      }

      const chip = ev.target.closest('.chip[data-chip]');
      if (chip) {
        const targetId = chip.parentElement?.dataset.targetInput;
        if (targetId && $(targetId)) $(targetId).value = chip.dataset.chip;
        return;
      }

      const actEl = ev.target.closest('[data-action]');
      if (!actEl) return;
      const action = actEl.dataset.action;

      if (action === 'finish') {
        openFinishModal(actEl.dataset.id, 'finished');
      } else if (action === 'dnf') {
        openFinishModal(actEl.dataset.id, 'dnf');
      } else if (action === 'edit') {
        openEditModal(actEl.dataset.id);
      } else if (action === 'toggle-notes') {
        const id = actEl.dataset.id;
        if (state.expandedNotes.has(id)) state.expandedNotes.delete(id);
        else state.expandedNotes.add(id);
        renderLedger();
      } else if (action === 'promote-possibility') {
        openStartBookModal({ title: actEl.dataset.title, author: actEl.dataset.author });
      } else if (action === 'promote-spinoza') {
        openStartBookModal({ title: actEl.dataset.title, author: actEl.dataset.author, subject: 'Philosophy, Spinoza' });
      } else if (action === 'delete-possibility') {
        if (!actEl.dataset.armed) {
          actEl.dataset.armed = '1';
          actEl.textContent = 'Confirm?';
          setTimeout(() => { delete actEl.dataset.armed; actEl.textContent = 'Remove'; }, 3500);
          return;
        }
        actEl.disabled = true;
        try {
          const res = await apiCall('deletePossibility', {
            rowNumber: Number(actEl.dataset.row),
            title: actEl.dataset.title,
          });
          state.data = res.data;
          renderAll();
          toast('Removed from Reading Group Possibilities.');
        } catch (err) {
          toast(err.message, true);
        }
      } else if (action === 'delete-spinoza') {
        if (!actEl.dataset.armed) {
          actEl.dataset.armed = '1';
          actEl.textContent = 'Confirm?';
          setTimeout(() => { delete actEl.dataset.armed; actEl.textContent = 'Remove'; }, 3500);
          return;
        }
        actEl.disabled = true;
        try {
          const res = await apiCall('deleteSpinoza', {
            rowNumber: Number(actEl.dataset.row),
            title: actEl.dataset.title,
          });
          state.data = res.data;
          renderAll();
          toast('Removed from Spinoza Extravaganza.');
        } catch (err) {
          toast(err.message, true);
        }
      }
    });

    // Start Book Search
    $('book-search-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const q = $('book-search-input').value.trim();
      if (q) runStartBookSearch(q);
    });
    $('btn-enter-manually').addEventListener('click', () => {
      populateStartConfirmForm({ title: $('book-search-input').value.trim(), author: '', pages: '', subject: '', coverUrl: '' });
      setTimeout(() => $('start-title').focus(), 40);
    });
    $('btn-back-to-search').addEventListener('click', () => {
      $('start-confirm-form').hidden = true;
      $('start-step-search').hidden = false;
      $('book-search-input').focus();
    });
    $('start-end-date').addEventListener('input', updateStartSubmitLabel);

    $('start-confirm-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = $('start-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Saving...';
      try {
        const entry = {
          reader: $('start-reader').value,
          title: $('start-title').value.trim(),
          author: $('start-author').value.trim(),
          subject: $('start-subject').value.trim(),
          startDate: $('start-date').value.trim(),
          endDate: $('start-end-date').value.trim(),
          rating: state.pickerValues.start,
          pages: $('start-pages').value.trim(),
          format: $('start-format').value.trim(),
          notes: $('start-notes').value.trim(),
          coverUrl: $('start-cover-url').value.trim(),
        };
        const res = await apiCall('addBook', { entry });
        state.data = res.data;
        closeAllModals();
        renderAll();
        toast(entry.endDate ? `Added "${entry.title}" to the log.` : `Started reading "${entry.title}".`);
      } catch (err) {
        toast(err.message || 'Could not save book.', true);
      } finally {
        btn.disabled = false;
        updateStartSubmitLabel();
      }
    });

    // Finish & Review Modal
    qsa('input[name="finish-outcome"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const book = state.data.books.find((b) => b.id === $('finish-entry-id').value);
        updateFinishModalState(book);
      });
    });
    $('finish-end-date').addEventListener('input', () => {
      const book = state.data.books.find((b) => b.id === $('finish-entry-id').value);
      updateFinishModalState(book);
    });

    $('finish-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const book = state.data.books.find((b) => b.id === $('finish-entry-id').value);
      if (!book) return;
      const btn = $('finish-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Saving...';
      try {
        const outcome = qs('input[name="finish-outcome"]:checked')?.value || 'finished';
        const updated = {
          ...book,
          originalTitle: book.title,
          endDate: outcome === 'dnf' ? 'DNF' : ($('finish-end-date').value.trim() || todayIso()),
          rating: state.pickerValues.finish,
          pages: $('finish-pages').value.trim(),
          format: $('finish-format').value.trim(),
          notes: $('finish-notes').value.trim(),
        };
        const res = await apiCall('updateBook', { entry: updated });
        state.data = res.data;
        closeAllModals();
        renderAll();
        toast(outcome === 'dnf' ? `Marked "${book.title}" as DNF.` : `Finished "${book.title}" — saved to log!`);
      } catch (err) {
        toast(err.message || 'Could not save review.', true);
      } finally {
        btn.disabled = false;
        updateFinishModalState(book);
      }
    });

    // Edit Modal
    $('btn-edit-today').addEventListener('click', () => {
      $('edit-end-date').value = todayIso();
    });

    $('btn-edit-lookup').addEventListener('click', async () => {
      const q = `${$('edit-title').value} ${$('edit-author').value}`.trim();
      if (!q) return;
      const btn = $('btn-edit-lookup');
      const box = $('edit-lookup-results');
      btn.disabled = true;
      btn.textContent = 'Searching...';
      box.hidden = false;
      box.innerHTML = '<div class="field-hint">Searching Open Library & Google Books...</div>';
      try {
        const results = await searchBooksApi(q);
        if (!results.length) {
          box.innerHTML = '<div class="field-hint">No matches found.</div>';
          return;
        }
        box.innerHTML = results.slice(0, 5).map((r, i) => `
          <button type="button" class="search-result-item" data-edit-pick="${i}">
            ${renderCoverHtml(r, 'book-cover-sm')}
            <div class="search-result-meta">
              <div class="search-result-title">${escapeHtml(r.title)}</div>
              <div class="search-result-author">${escapeHtml(r.author)}</div>
              <div class="search-result-sub">
                ${r.pages ? `<span>${r.pages} pp.</span>` : ''}
                ${r.subject ? `<span>${escapeHtml(r.subject)}</span>` : ''}
              </div>
            </div>
            <span class="search-result-pick">Use &rarr;</span>
          </button>`).join('');
        box.onclick = (ev) => {
          const item = ev.target.closest('[data-edit-pick]');
          if (!item) return;
          const r = results[Number(item.dataset.editPick)];
          if (!r) return;
          if (r.coverUrl) {
            $('edit-cover-url').value = r.coverUrl;
            $('edit-cover-preview').innerHTML = renderCoverHtml({
              title: $('edit-title').value,
              author: $('edit-author').value,
              coverUrl: r.coverUrl,
            }, 'book-cover-sm');
          }
          if (!$('edit-pages').value && r.pages) $('edit-pages').value = r.pages;
          if (!$('edit-subject').value && r.subject) $('edit-subject').value = r.subject;
          box.hidden = true;
          toast('Applied cover & details — click Save Changes to keep.');
        };
      } finally {
        btn.disabled = false;
        btn.textContent = 'Find Cover & Details';
      }
    });

    $('edit-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const orig = state.data.books.find((b) => b.id === $('edit-entry-id').value);
      if (!orig) return;
      const btn = $('edit-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Saving...';
      try {
        const entry = {
          id: orig.id,
          rowNumber: orig.rowNumber,
          originalTitle: orig.title,
          reader: $('edit-reader').value,
          title: $('edit-title').value.trim(),
          author: $('edit-author').value.trim(),
          subject: $('edit-subject').value.trim(),
          startDate: $('edit-start-date').value.trim(),
          endDate: $('edit-end-date').value.trim(),
          rating: state.pickerValues.edit,
          pages: $('edit-pages').value.trim(),
          format: $('edit-format').value.trim(),
          notes: $('edit-notes').value.trim(),
          coverUrl: $('edit-cover-url').value.trim(),
        };
        const res = await apiCall('updateBook', { entry });
        state.data = res.data;
        closeAllModals();
        renderAll();
        toast(`Saved changes to "${entry.title}".`);
      } catch (err) {
        toast(err.message || 'Could not save changes.', true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save Changes';
      }
    });

    $('btn-delete-entry').addEventListener('click', async () => {
      const btn = $('btn-delete-entry');
      if (!state.pendingDeleteArmed) {
        state.pendingDeleteArmed = true;
        btn.textContent = 'Click again to confirm delete';
        state.pendingDeleteTimer = setTimeout(resetDeleteArm, 4000);
        return;
      }
      const orig = state.data.books.find((b) => b.id === $('edit-entry-id').value);
      if (!orig) return;
      btn.disabled = true;
      try {
        const res = await apiCall('deleteBook', {
          id: orig.id,
          rowNumber: orig.rowNumber,
          title: orig.title,
        });
        state.data = res.data;
        closeAllModals();
        renderAll();
        toast(`Deleted "${orig.title}".`);
      } catch (err) {
        toast(err.message || 'Could not delete entry.', true);
      } finally {
        btn.disabled = false;
        resetDeleteArm();
      }
    });

    // Suggest Modal
    $('suggest-search-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const q = $('suggest-search-input').value.trim();
      if (!q) return;
      const box = $('suggest-search-results');
      box.hidden = false;
      box.innerHTML = '<div class="field-hint">Searching...</div>';
      const results = await searchBooksApi(q);
      if (!results.length) {
        box.innerHTML = '<div class="field-hint">No matches found — type title and author below.</div>';
        return;
      }
      box.innerHTML = results.slice(0, 5).map((r, i) => `
        <button type="button" class="search-result-item" data-sugg-pick="${i}">
          ${renderCoverHtml(r, 'book-cover-sm')}
          <div class="search-result-meta">
            <div class="search-result-title">${escapeHtml(r.title)}</div>
            <div class="search-result-author">${escapeHtml(r.author)}</div>
          </div>
          <span class="search-result-pick">Fill &rarr;</span>
        </button>`).join('');
      box.onclick = (e) => {
        const item = e.target.closest('[data-sugg-pick]');
        if (!item) return;
        const r = results[Number(item.dataset.suggPick)];
        if (r) {
          $('suggest-title').value = r.title;
          $('suggest-author').value = r.author;
          box.hidden = true;
        }
      };
    });

    $('suggest-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const mode = $('suggest-mode').value;
      const btn = $('suggest-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Adding...';
      try {
        const item = {
          suggester: $('suggest-who').value,
          title: $('suggest-title').value.trim(),
          author: $('suggest-author').value.trim(),
        };
        const res = await apiCall(mode === 'spinoza' ? 'addSpinoza' : 'addPossibility', { item });
        state.data = res.data;
        closeAllModals();
        renderAll();
        toast(`Added "${item.title}".`);
      } catch (err) {
        toast(err.message || 'Could not add item.', true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Add to List';
      }
    });

    // Settings Modal
    $('btn-copy-invite').addEventListener('click', async () => {
      if (!state.conn) return;
      const base = window.location.origin + window.location.pathname;
      const link = `${base}#connect=${encodeConnectHash(state.conn.url, state.conn.key)}`;
      try {
        await navigator.clipboard.writeText(link);
        toast('Magic invite link copied! Send it to Ariel — one click connects her device.');
      } catch (_) {
        window.prompt('Copy this magic invite link for Ariel:', link);
      }
    });
    $('btn-export-csv').addEventListener('click', exportCsv);
    $('btn-export-json').addEventListener('click', exportJson);
    $('btn-change-connection').addEventListener('click', () => {
      closeAllModals();
      showConnectScreen(state.conn);
    });
    $('btn-disconnect').addEventListener('click', () => {
      localStorage.removeItem(STORAGE.CONN);
      state.conn = null;
      state.mode = 'disconnected';
      closeAllModals();
      showConnectScreen();
      toast('Locked and signed out on this browser.');
    });

    // Global Keyboard Shortcuts
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        closeAllModals();
        return;
      }
      if ($('app-shell').hidden) return;
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';
      const anyModalOpen = qsa('.modal-backdrop').some((m) => !m.hidden);
      if (inInput || anyModalOpen) return;

      if (ev.key === '/' && state.activeTab === 'log') {
        ev.preventDefault();
        $('filter-search').focus();
      } else if ((ev.key === 'n' || ev.key === 'N') && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault();
        openStartBookModal();
      }
    });
  }

  // ==================== BOOTSTRAP ====================
  async function init() {
    applyTheme(state.theme);
    qsa('[data-view]').forEach((b) => b.classList.toggle('is-active', b.dataset.view === state.viewMode));
    wireEvents();

    // 1. Check for magic invite link in URL hash (#connect=...)
    const hash = window.location.hash || '';
    if (hash.startsWith('#connect=')) {
      const parsed = decodeConnectHash(hash.slice('#connect='.length));
      // Strip hash immediately so passphrase never lingers in address bar
      try {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch (_) {
        window.location.hash = '';
      }
      if (parsed) {
        try {
          await connectLive(parsed.url, parsed.key, state.activeReader);
          return;
        } catch (err) {
          showConnectScreen(parsed);
          $('connect-error').textContent = err.message || 'Magic link could not connect.';
          $('connect-error').hidden = false;
          return;
        }
      }
    }

    // 2. Check saved live connection in localStorage
    try {
      const raw = localStorage.getItem(STORAGE.CONN);
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved && saved.url && saved.key) {
          await connectLive(saved.url, saved.key, state.activeReader, true);
          return;
        }
      }
    } catch (err) {
      showConnectScreen();
      $('connect-error').textContent = err.message || 'Saved connection failed — please reconnect.';
      $('connect-error').hidden = false;
      return;
    }

    // 3. Otherwise show the Lock / Connect screen (with Local Preview button if local-preview-data.js is present)
    showConnectScreen();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
