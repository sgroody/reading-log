(() => {
  'use strict';

  // ==================== CONFIG & STORAGE KEYS ====================
  // Fixed Google Apps Script backend URL (updating deployment versions keeps this URL unchanged)
  const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbxj7x3PoL7pvPtedW7xL_yJKmyTDWIEaoQDHaSJ4_M23fZl33c99iV-Ftk22TSt2U3zlA/exec';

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
    return /^https?:\/\//i.test(s) ? s : '';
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
    return Math.max(1, Math.round((d2.getTime() - d1.getTime()) / 86400000) + 1);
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

  function renderCoverHtml(book, sizeClass = '') {
    const url = safeUrl(book.coverUrl);
    const img = url ? `<img src="${escapeHtml(url)}" alt="" loading="lazy" onerror="this.remove()" />` : '';
    return `<div class="book-cover ${sizeClass}">${img}</div>`;
  }

  // Shelves and log entries show a cover only when there is a real one.
  function realCoverHtml(book) {
    const url = safeUrl(book.coverUrl);
    return url
      ? `<div class="book-cover"><img src="${escapeHtml(url)}" alt="" loading="lazy" onerror="this.parentElement.remove()" /></div>`
      : '';
  }

  function readerSlug(reader) {
    const r = String(reader || '').trim().toLowerCase();
    return r === 'sean' || r === 'ariel' ? r : 'none';
  }

  function readerNameHtml(reader) {
    return `<span class="name-${readerSlug(reader)}">${escapeHtml(String(reader || '').trim() || 'No reader set')}</span>`;
  }

  // "Main Title: Subtitle" -> strong main title, lighter subtitle
  function titleHtml(title) {
    const s = String(title || 'Untitled');
    const i = s.indexOf(': ');
    if (i < 1) return escapeHtml(s);
    return `${escapeHtml(s.slice(0, i + 1))} <span class="subtitle">${escapeHtml(s.slice(i + 2))}</span>`;
  }

  // The sheet mixes "Last, First" and "First Last"; show one style without changing the sheet.
  function displayAuthor(author) {
    const names = String(author || '').split(';').map((part) => {
      const m = part.trim().match(/^([^,]+),\s*([^,(]+?)\s*(\(.*\))?$/);
      return m ? [m[2], m[1], m[3]].filter(Boolean).join(' ') : part.trim();
    }).filter(Boolean);
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] || '');
  }

  function displayFormat(format) {
    return String(format || '').replace(/\b(epub|pdf)\b/gi, (m) => m.toUpperCase());
  }

  function starsHtml(rating) {
    if (rating === null || rating === undefined || rating === '' || isNaN(Number(rating))) return '';
    const r = Number(rating);
    return `<span class="stars" role="img" aria-label="${r} out of 5" title="${r} out of 5"><i style="width:${Math.min(100, r * 20)}%"></i></span>`;
  }

  const plural = (n, word) => `${Number(n).toLocaleString()} ${word}${Number(n) === 1 ? '' : 's'}`;

  // Compact date range; the year is left out when a month heading already gives it.
  function dateRange(book, showYear) {
    const a = parseIsoDate(book.startDate);
    const b = parseIsoDate(book.endDate);
    const fmt = (d, year, month = true) => d.toLocaleDateString('en-US', {
      ...(month ? { month: 'short' } : {}), day: 'numeric', ...(year ? { year: 'numeric' } : {}),
    });
    if (a && b && book.startDate !== book.endDate) {
      const sameYear = a.getFullYear() === b.getFullYear();
      const sameMonth = sameYear && a.getMonth() === b.getMonth();
      if (sameMonth) return `${fmt(a, false)}–${b.getDate()}${showYear ? `, ${b.getFullYear()}` : ''}`;
      return `${fmt(a, !sameYear)} – ${fmt(b, showYear || !sameYear)}`;
    }
    if (b || !a) return b ? fmt(b, showYear) : '';
    return `Started ${fmt(a, showYear)}`;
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

  // ==================== SHARED-BOOK MATCHING ====================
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
      if (obj && obj.k) {
        return {
          url: String(obj.u || DEFAULT_API_URL).trim(),
          key: String(obj.k).trim(),
        };
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  // ==================== BACKEND API ====================
  async function apiCall(action, extra = {}) {
    if (state.mode === 'preview') {
      return localPreviewMutation(action, extra);
    }
    if (!state.conn || !state.conn.url || !state.conn.key) {
      throw new Error('Not signed in.');
    }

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
      throw new Error(`Sync failed (HTTP ${res.status}).`);
    }

    let json;
    try {
      json = await res.json();
    } catch (_) {
      throw new Error('Unexpected response from Google Sheets.');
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
    if (action === 'bootstrap' || action === 'ping') return { ok: true, data };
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

  // ==================== BOOK SEARCH ====================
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

  // ==================== THEME & READER ====================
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
    document.documentElement.setAttribute('data-reader', state.activeReader);
    qsa('[data-active-reader]').forEach((btn) => {
      const on = btn.dataset.activeReader === state.activeReader;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  // ==================== RATING PICKER ====================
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
      $(readoutId).textContent = current !== null ? `${current} out of 5` : 'none yet';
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
    const el = $('btn-refresh');
    if (!el) return;
    const when = state.data.syncedAt
      ? new Date(state.data.syncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : '';
    el.title = state.isSyncing ? 'Syncing…' : when ? `Refresh (last synced ${when})` : 'Refresh';
  }

  function renderAll() {
    updateSyncStatusText();
    $('preview-banner').hidden = state.mode !== 'preview';

    populateYearFilter();
    renderBoards();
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
    select.innerHTML = '<option value="all">All years</option>' +
      sorted.map((y) => `<option value="${escapeHtml(y)}">${escapeHtml(y)}</option>`).join('');
    select.value = sorted.includes(prev) ? prev : 'all';
    state.filters.year = select.value;
  }

  // The two boards: what each reader has open now, with their totals.
  function renderBoards() {
    const year = state.filters.year;
    const today = todayIso();
    const board = (name) => {
      const mine = state.data.books.filter((b) => readerSlug(b.reader) === name.toLowerCase());
      const open = mine
        .filter((b) => entryStatus(b) === 'reading')
        .sort((a, b) => entrySortDate(b).localeCompare(entrySortDate(a)));
      const done = mine.filter((b) => entryStatus(b) === 'finished' && (year === 'all' || entryYear(b) === year));
      const rated = done.map((b) => b.rating).filter((r) => typeof r === 'number' && !isNaN(r));
      const pages = done.reduce((sum, b) => sum + (Number(b.pages) || 0), 0);
      const stats = [
        `${done.length} finished${year === 'all' ? '' : ` in ${year}`}`,
        rated.length ? `${(rated.reduce((x, y) => x + y, 0) / rated.length).toFixed(1)} stars on average` : '',
        pages ? `${pages.toLocaleString()} pages` : '',
      ].filter(Boolean).join(', ');

      return `
        <section class="board board-${name.toLowerCase()}">
          <div class="board-head">
            <h2 class="board-name">${name}</h2>
            <p class="board-stats">${escapeHtml(stats)}</p>
          </div>
          ${open.map((b) => boardBook(b, today)).join('') || '<p class="board-empty">Nothing open right now.</p>'}
        </section>`;
    };
    $('boards').innerHTML = board('Sean') + board('Ariel');
  }

  function boardBook(book, today) {
    const day = book.startDate ? diffDaysInclusive(book.startDate, today) : null;
    const line = [
      day ? `Day ${day}` : '',
      displayFormat(book.format),
      book.pages ? plural(book.pages, 'page') : '',
    ].filter(Boolean).join(', ');
    const id = escapeHtml(book.id);
    return `
      <article class="now">
        ${realCoverHtml(book)}
        <div class="now-body">
          <h3 class="now-title">${escapeHtml(book.title)}</h3>
          ${book.author ? `<p>${escapeHtml(displayAuthor(book.author))}</p>` : ''}
          ${book.notes ? `<p class="now-note">${escapeHtml(book.notes)}</p>` : ''}
          <div class="now-foot">
            <p class="now-line"${book.startDate ? ` title="Started ${escapeHtml(formatShortDate(book.startDate))}"` : ''}>${escapeHtml(line)}</p>
            <div class="now-actions">
              <button type="button" class="btn" data-action="finish" data-id="${id}">Done</button>
              <button type="button" class="text-action" data-action="edit" data-id="${id}">Edit</button>
              <button type="button" class="text-action" data-action="dnf" data-id="${id}">Did not finish</button>
            </div>
          </div>
        </div>
      </article>`;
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

    if (state.filters.reader === 'both' && state.viewMode === 'editorial') {
      const { groups } = computeSharedGroups(list);
      $('results-count').textContent = plural(groups.length, 'book');
      container.innerHTML = groups.length
        ? groups.map(renderPair).join('')
        : '<div class="empty-state">No shared books match these filters.</div>';
      return;
    }

    $('results-count').textContent = plural(list.length, 'book');
    if (!list.length) {
      container.innerHTML = '<div class="empty-state">Nothing matches. Try a shorter search or a different filter.</div>';
    } else if (state.viewMode === 'table') {
      container.innerHTML = renderLedgerTable(list, sharedIds);
    } else {
      container.innerHTML = renderPages(list, sharedIds);
    }
  }

  const narrowScreen = window.matchMedia('(max-width: 760px)');

  // Facing pages when both readers are shown on a wide screen; otherwise one column.
  // Date sorts are broken up by month, other sorts run straight through.
  function renderPages(list, sharedIds) {
    const byDate = state.filters.sort === 'recent' || state.filters.sort === 'oldest';
    const facing = state.filters.reader === 'all' && !narrowScreen.matches;
    const showReader = state.filters.reader === 'all' && !facing;

    const groups = [];
    for (const b of list) {
      const key = byDate ? entrySortDate(b).slice(0, 7) : '';
      let g = groups[groups.length - 1];
      if (!g || g.key !== key) groups.push(g = { key, books: [] });
      g.books.push(b);
    }
    const monthHtml = (key) => {
      if (!key) return '';
      const d = parseIsoDate(`${key}-01`);
      const label = key.startsWith('0000') || !d
        ? 'No date'
        : d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      return `<h2 class="month-name">${label}</h2>`;
    };
    const entries = (books, named) => books
      .map((b) => renderEntry(b, { shared: sharedIds.has(b.id), named, showYear: !byDate })).join('');

    if (!facing) {
      return groups.map((g) => `
        <section class="${g.key ? 'month-single' : 'single-plain'}">
          ${monthHtml(g.key)}<div>${entries(g.books, showReader)}</div>
        </section>`).join('');
    }

    const side = (books, slug) => books.filter((b) => readerSlug(b.reader) === slug);
    return `
      <div class="spread leaf-heads" aria-hidden="true">
        <div class="leaf name-sean">Sean</div><div class="leaf name-ariel">Ariel</div>
      </div>` + groups.map((g) => {
        const loose = side(g.books, 'none');
        return `
          <section class="month">
            ${monthHtml(g.key)}
            <div class="spread">
              <div class="leaf">${entries(side(g.books, 'sean'))}</div>
              <div class="leaf">${entries(side(g.books, 'ariel'))}</div>
            </div>
            ${loose.length ? `<div class="unplaced">${entries(loose, true)}</div>` : ''}
          </section>`;
      }).join('');
  }

  function metaHtml(book, { shared = false, showYear = true } = {}) {
    const st = entryStatus(book);
    const parts = [
      st === 'dnf' ? '<span class="entry-flag">Did not finish</span>' : '',
      escapeHtml(dateRange(book, showYear)),
      st === 'finished' && book.days > 1 ? plural(book.days, 'day') : '',
      book.pages ? plural(book.pages, 'page') : '',
      escapeHtml(displayFormat(book.format)),
      escapeHtml(book.subject),
      shared ? '<span class="entry-both">Read by both</span>' : '',
    ].filter(Boolean).map((p) => (p.startsWith('<') ? p : `<span>${p}</span>`));
    const id = escapeHtml(book.id);
    if (st === 'reading') parts.push(`<button type="button" class="text-action" data-action="finish" data-id="${id}">Done</button>`);
    parts.push(`<button type="button" class="text-action" data-action="edit" data-id="${id}" aria-label="Edit ${escapeHtml(book.title)}">Edit</button>`);
    return `<div class="entry-meta">${parts.join('')}</div>`;
  }

  function notesHtml(book) {
    const notes = String(book.notes || '').trim();
    if (!notes) return '';
    const long = notes.length > 290 || notes.split('\n').length > 4;
    const open = state.expandedNotes.has(book.id);
    return `
      <div class="entry-notes ${long && !open ? 'is-clamped' : ''}">${escapeHtml(notes)}</div>
      ${long ? `<button type="button" class="btn-link notes-toggle" data-action="toggle-notes" data-id="${escapeHtml(book.id)}">${open ? 'Show less' : 'Read all the notes'}</button>` : ''}`;
  }

  function renderEntry(book, { shared, named, showYear }) {
    const side = starsHtml(book.rating) + realCoverHtml(book);
    return `
      <article class="entry by-${readerSlug(book.reader)}">
        <div class="entry-main">
          <h3 class="entry-title">${titleHtml(book.title)}</h3>
          <p class="entry-author">${escapeHtml(displayAuthor(book.author))}${named ? `${book.author ? ' &nbsp; ' : ''}<strong>${readerNameHtml(book.reader)}</strong>` : ''}</p>
          ${metaHtml(book, { shared, showYear })}
          ${notesHtml(book)}
        </div>
        ${side ? `<div class="entry-side">${side}</div>` : ''}
      </article>`;
  }

  // One book both have read: title over the spine, a page each.
  function renderPair(g) {
    const page = (book) => `
      <div class="leaf by-${readerSlug(book.reader)}">
        <div class="pair-reader">${readerNameHtml(book.reader)}${starsHtml(book.rating)}</div>
        ${metaHtml(book)}
        ${notesHtml(book)}
      </div>`;
    return `
      <article class="pair">
        <header class="pair-head">
          <h2 class="entry-title">${titleHtml(g.title)}</h2>
          <p class="entry-author">${escapeHtml(displayAuthor(g.author))}</p>
        </header>
        <div class="spread">${page(g.sean)}${page(g.ariel)}</div>
      </article>`;
  }

  function renderLedgerTable(list, sharedIds) {
    return `
      <div class="table-wrap">
        <table class="ledger-table">
          <thead>
            <tr>
              <th>Reader</th><th>Book</th><th>Subject</th><th>Dates</th>
              <th class="td-num">Days</th><th class="td-num">Rating</th><th class="td-num">Pages</th>
              <th>Format</th><th>Notes</th><th><span class="sr-only">Edit</span></th>
            </tr>
          </thead>
          <tbody>
            ${list.map((b) => `
              <tr>
                <td><strong>${readerNameHtml(b.reader)}</strong></td>
                <td>
                  <div class="td-title">${titleHtml(b.title)}</div>
                  ${escapeHtml(displayAuthor(b.author))}${sharedIds.has(b.id) ? ' &nbsp;<span class="entry-both">Read by both</span>' : ''}
                </td>
                <td>${escapeHtml(b.subject)}</td>
                <td class="td-dates">${escapeHtml(dateRange(b, true))}${entryStatus(b) === 'dnf' ? '<br />Did not finish' : ''}</td>
                <td class="td-num">${b.days ?? ''}</td>
                <td class="td-num">${b.rating ?? ''}</td>
                <td class="td-num">${b.pages ? Number(b.pages).toLocaleString() : ''}</td>
                <td>${escapeHtml(displayFormat(b.format))}</td>
                <td><div class="td-note-preview">${escapeHtml(b.notes)}</div></td>
                <td><button type="button" class="text-action" data-action="edit" data-id="${escapeHtml(b.id)}" aria-label="Edit ${escapeHtml(b.title)}">Edit</button></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }

  function shelfRow(item, kind, inLog) {
    const data = `data-title="${escapeHtml(item.title)}" data-author="${escapeHtml(item.author)}"`;
    return `
      <article class="index-row">
        <div>
          <h3 class="index-title">${titleHtml(item.title)}</h3>
          <p class="index-author">${escapeHtml([displayAuthor(item.author), inLog ? 'already in the log' : ''].filter(Boolean).join(', '))}</p>
        </div>
        <div class="index-row-actions">
          <button type="button" class="text-action text-action-accent" data-action="promote-${kind}" ${data}>Start</button>
          <button type="button" class="text-action" data-action="delete-${kind}" data-row="${item.rowNumber}" data-title="${escapeHtml(item.title)}">Remove</button>
        </div>
      </article>`;
  }

  function shelfHtml(nameHtml, items, kind) {
    const logged = new Set(state.data.books.map((b) => normalizeTitleKey(b.title)));
    return `
      <section class="shelf">
        <h2 class="shelf-name">${nameHtml} <span class="count-label">${plural(items.length, 'book')}</span></h2>
        <div class="shelf-rows ${items.length < 6 ? 'is-short' : ''}">
          ${items.map((p) => shelfRow(p, kind, logged.has(normalizeTitleKey(p.title)))).join('')}
        </div>
      </section>`;
  }

  function renderPossibilities() {
    const q = state.filters.possSearch.trim().toLowerCase();
    const who = state.filters.possSuggester;
    const sched = state.data.schedule || [];
    const drawer = $('schedule-drawer');
    if (sched.length) {
      drawer.hidden = false;
      $('schedule-count').textContent = `${sched.length} weeks`;
      $('schedule-table-wrap').innerHTML = `
        <table class="ledger-table">
          <thead>
            <tr><th>Week</th><th>Section</th><th>Pages</th><th>Core pages</th></tr>
          </thead>
          <tbody>
            ${sched.map((s) => `
              <tr>
                <td class="td-dates">${escapeHtml(s.week)}</td>
                <td>${escapeHtml(s.section)}</td>
                <td class="td-dates">${escapeHtml(s.pages)}</td>
                <td class="td-dates">${escapeHtml(s.realPages)}</td>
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
      el.innerHTML = `<div class="empty-state">Nothing matches that search.</div>`;
      return;
    }

    el.innerHTML = ['Sean', 'Ariel', '']
      .map((who) => [who, items.filter((p) => readerSlug(p.suggester) === (who.toLowerCase() || 'none'))])
      .filter(([, books]) => books.length)
      .map(([who, books]) => shelfHtml(who ? readerNameHtml(who) : 'Unsigned', books, 'possibility'))
      .join('');
  }

  function renderSpinoza() {
    const sp = state.data.spinoza || { books: [], links: [] };
    const linksEl = $('spinoza-links');
    const listEl = $('spinoza-list');

    linksEl.innerHTML = (sp.links || []).map((lk) => {
      const href = safeUrl(lk.url);
      if (!href) return '';
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${escapeHtml(lk.label)}</a>`;
    }).join('');

    if (!sp.books || !sp.books.length) {
      listEl.innerHTML = `<div class="empty-state">No texts listed yet.</div>`;
      return;
    }

    listEl.innerHTML = shelfHtml('Secondary reading', sp.books, 'spinoza');
  }

  // ==================== MODALS ====================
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
    if (btn) btn.textContent = 'Delete entry';
  }

  function openStartBookModal(prefill = null) {
    $('start-step-search').hidden = false;
    $('start-confirm-form').hidden = true;
    $('book-search-input').value = '';
    $('book-search-results').innerHTML = '';
    $('book-search-status').textContent = '';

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

    status.textContent = `Searching for "${query}"…`;
    resultsEl.innerHTML = '';
    btn.disabled = true;

    try {
      const results = await searchBooksApi(query);
      if (!results.length) {
        status.textContent = 'No matching books found — enter details manually below.';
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

      status.textContent = `Found ${results.length} ${results.length === 1 ? 'match' : 'matches'}. Select the right edition:`;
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
            </div>
          </div>
          <span class="search-result-pick">Select</span>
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
      status.textContent = 'Book lookup unavailable — enter details manually below.';
    } finally {
      btn.disabled = false;
    }
  }

  function populateStartConfirmForm(book) {
    $('start-step-search').hidden = true;
    $('start-confirm-form').hidden = false;

    $('start-preview-heading').textContent = book.title || 'New Book';
    $('start-cover-preview').innerHTML = realCoverHtml({
      title: book.title || 'New Book',
      author: book.author || '',
      reader: state.activeReader,
      coverUrl: book.coverUrl || '',
    });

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
    $('start-submit-btn').textContent = endDate ? 'Add finished book' : 'Start reading';
  }

  function openFinishModal(bookId, defaultOutcome = 'finished') {
    const book = state.data.books.find((b) => b.id === bookId);
    if (!book) return;

    $('finish-entry-id').value = book.id;
    $('finish-book-summary').innerHTML = `
      ${realCoverHtml(book)}
      <div>
        <div class="entry-title-row">
          <strong class="finish-title">${escapeHtml(book.title)}</strong>
        </div>
        ${book.author ? `<div>${escapeHtml(displayAuthor(book.author))}</div>` : ''}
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
    $('finish-submit-btn').textContent = isDnf ? 'Save as not finished' : 'Save to the log';

    const hint = $('finish-days-hint');
    if (!isDnf && book && book.startDate && $('finish-end-date').value) {
      const days = diffDaysInclusive(book.startDate, $('finish-end-date').value);
      hint.textContent = days ? `${days} ${days === 1 ? 'day' : 'days'} total` : '';
    } else {
      hint.textContent = '';
    }
  }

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

    $('edit-cover-preview').innerHTML = realCoverHtml(book);

    state.pickerValues.edit = (book.rating !== null && book.rating !== undefined) ? Number(book.rating) : null;
    renderRatingPicker('edit-rating-picker', 'edit', 'edit-rating-readout');

    openModal('modal-edit');
  }

  function openSuggestModal(mode) {
    $('suggest-mode').value = mode;
    $('modal-suggest-title').textContent = mode === 'spinoza' ? 'Add a Spinoza text' : 'Suggest a book';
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

  function openSettingsModal() {
    const shareBox = $('settings-share-box');
    const openSheetBtn = $('btn-open-sheet');
    const connSummary = $('settings-conn-summary');

    if (state.mode === 'live' && state.conn) {
      shareBox.hidden = false;
      connSummary.textContent = 'Connected to your live Google Sheet.';
      if (safeUrl(state.data.spreadsheetUrl)) {
        openSheetBtn.href = state.data.spreadsheetUrl;
        openSheetBtn.hidden = false;
      } else {
        openSheetBtn.hidden = true;
      }
    } else {
      shareBox.hidden = true;
      connSummary.textContent = 'Local preview mode (browser only).';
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
    toast('Downloaded CSV.');
  }

  function exportJson() {
    downloadFile(`reading-log-${todayIso()}.json`, JSON.stringify(state.data, null, 2), 'application/json;charset=utf-8');
    toast('Downloaded JSON.');
  }

  // ==================== SYNC / AUTH ====================
  async function connectLive(url, key, silent = false) {
    const cleanUrl = String(url || DEFAULT_API_URL).trim();
    const cleanKey = String(key || '').trim();
    if (!cleanKey) throw new Error('Please enter the password.');

    state.conn = { url: cleanUrl, key: cleanKey };
    state.mode = 'live';
    state.isSyncing = true;
    updateSyncStatusText();

    try {
      const res = await apiCall('bootstrap');
      state.data = res.data;
      localStorage.setItem(STORAGE.CONN, JSON.stringify(state.conn));
      showAppScreen();
      renderAll();
      if (!silent) toast('Signed in.');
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
  }

  async function refreshFromRemote() {
    if (state.mode !== 'live') {
      renderAll();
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
      toast('Synced.');
    } catch (err) {
      toast(err.message || 'Could not refresh.', true);
    } finally {
      state.isSyncing = false;
      btn.classList.remove('is-spinning');
      updateSyncStatusText();
    }
  }

  function showConnectScreen() {
    $('connect-screen').hidden = false;
    $('app-shell').hidden = true;
    $('connect-error').hidden = true;
    $('connect-key').value = '';
    $('local-preview-btn').hidden = !window.__LOCAL_PREVIEW_DATA__;
    setTimeout(() => $('connect-key').focus(), 40);
  }

  function showAppScreen() {
    $('connect-screen').hidden = true;
    $('app-shell').hidden = false;
    setActiveReader(state.activeReader);
  }

  // ==================== EVENTS ====================
  function wireEvents() {
    $('btn-theme').addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    qsa('[data-active-reader]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setActiveReader(btn.dataset.activeReader);
        toast(`Logging as ${state.activeReader}.`);
      });
    });

    qsa('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.tab;
        qsa('.nav-tab').forEach((b) => b.classList.toggle('is-active', b === btn));
        $('tab-log').hidden = state.activeTab !== 'log';
        $('tab-possibilities').hidden = state.activeTab !== 'possibilities';
        $('tab-spinoza').hidden = state.activeTab !== 'spinoza';
      });
    });

    $('connect-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const errBox = $('connect-error');
      const submit = $('connect-submit');
      errBox.hidden = true;
      submit.disabled = true;
      submit.textContent = '…';
      try {
        const key = $('connect-key').value.trim();
        await connectLive(DEFAULT_API_URL, key, true);
      } catch (err) {
        errBox.textContent = err.message || 'Incorrect password.';
        errBox.hidden = false;
        $('connect-key').select();
      } finally {
        submit.disabled = false;
        submit.textContent = 'Enter';
      }
    });

    $('local-preview-btn').addEventListener('click', enterLocalPreview);
    $('btn-connect-live-from-banner').addEventListener('click', showConnectScreen);

    $('btn-start-book').addEventListener('click', () => openStartBookModal());
    $('btn-refresh').addEventListener('click', refreshFromRemote);
    $('btn-settings').addEventListener('click', openSettingsModal);

    $('filter-search').addEventListener('input', (ev) => {
      state.filters.search = ev.target.value;
      renderLedger();
    });
    qsa('[data-reader-filter]').forEach((tab) => {
      tab.addEventListener('click', () => {
        state.filters.reader = tab.dataset.readerFilter;
        qsa('[data-reader-filter]').forEach((t) => t.classList.toggle('is-active', t === tab));
        renderLedger();
      });
    });
    $('filter-year').addEventListener('change', (ev) => {
      state.filters.year = ev.target.value;
      renderBoards();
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

    narrowScreen.addEventListener('change', () => { if (!$('app-shell').hidden) renderLedger(); });

    $('poss-search').addEventListener('input', (ev) => {
      state.filters.possSearch = ev.target.value;
      renderPossibilities();
    });
    qsa('[data-sugg-filter]').forEach((tab) => {
      tab.addEventListener('click', () => {
        state.filters.possSuggester = tab.dataset.suggFilter;
        qsa('[data-sugg-filter]').forEach((t) => t.classList.toggle('is-active', t === tab));
        renderPossibilities();
      });
    });

    $('btn-add-possibility').addEventListener('click', () => openSuggestModal('possibility'));
    $('btn-add-spinoza').addEventListener('click', () => openSuggestModal('spinoza'));

    document.addEventListener('click', async (ev) => {
      if (ev.target.closest('[data-close-modal]') || ev.target.classList.contains('modal-backdrop')) {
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
          toast('Removed.');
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
          toast('Removed.');
        } catch (err) {
          toast(err.message, true);
        }
      }
    });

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
      btn.textContent = 'Saving…';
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
        toast(entry.endDate ? `Added "${entry.title}".` : `Started "${entry.title}".`);
      } catch (err) {
        toast(err.message || 'Could not save.', true);
      } finally {
        btn.disabled = false;
        updateStartSubmitLabel();
      }
    });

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
      btn.textContent = 'Saving…';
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
        toast(outcome === 'dnf' ? `Marked "${book.title}" as DNF.` : `Finished "${book.title}".`);
      } catch (err) {
        toast(err.message || 'Could not save.', true);
      } finally {
        btn.disabled = false;
        updateFinishModalState(book);
      }
    });

    $('btn-edit-today').addEventListener('click', () => {
      $('edit-end-date').value = todayIso();
    });

    $('btn-edit-lookup').addEventListener('click', async () => {
      const q = `${$('edit-title').value} ${$('edit-author').value}`.trim();
      if (!q) return;
      const btn = $('btn-edit-lookup');
      const box = $('edit-lookup-results');
      btn.disabled = true;
      btn.textContent = 'Searching…';
      box.hidden = false;
      box.innerHTML = '<div class="field-hint" style="padding:8px 0;">Searching…</div>';
      try {
        const results = await searchBooksApi(q);
        if (!results.length) {
          box.innerHTML = '<div class="field-hint" style="padding:8px 0;">No matches found.</div>';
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
            <span class="search-result-pick">Use</span>
          </button>`).join('');
        box.onclick = (ev) => {
          const item = ev.target.closest('[data-edit-pick]');
          if (!item) return;
          const r = results[Number(item.dataset.editPick)];
          if (!r) return;
          if (r.coverUrl) {
            $('edit-cover-url').value = r.coverUrl;
            $('edit-cover-preview').innerHTML = realCoverHtml({
              title: $('edit-title').value,
              author: $('edit-author').value,
              coverUrl: r.coverUrl,
            });
          }
          if (!$('edit-pages').value && r.pages) $('edit-pages').value = r.pages;
          if (!$('edit-subject').value && r.subject) $('edit-subject').value = r.subject;
          box.hidden = true;
          toast('Applied — click Save changes to keep.');
        };
      } finally {
        btn.disabled = false;
        btn.textContent = 'Find cover & details';
      }
    });

    $('edit-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const orig = state.data.books.find((b) => b.id === $('edit-entry-id').value);
      if (!orig) return;
      const btn = $('edit-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Saving…';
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
        toast(`Saved "${entry.title}".`);
      } catch (err) {
        toast(err.message || 'Could not save.', true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save changes';
      }
    });

    $('btn-delete-entry').addEventListener('click', async () => {
      const btn = $('btn-delete-entry');
      if (!state.pendingDeleteArmed) {
        state.pendingDeleteArmed = true;
        btn.textContent = 'Click again to delete';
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
        toast(err.message || 'Could not delete.', true);
      } finally {
        btn.disabled = false;
        resetDeleteArm();
      }
    });

    $('suggest-search-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const q = $('suggest-search-input').value.trim();
      if (!q) return;
      const box = $('suggest-search-results');
      box.hidden = false;
      box.innerHTML = '<div class="field-hint" style="padding:8px 0;">Searching…</div>';
      const results = await searchBooksApi(q);
      if (!results.length) {
        box.innerHTML = '<div class="field-hint" style="padding:8px 0;">No matches found — type below.</div>';
        return;
      }
      box.innerHTML = results.slice(0, 5).map((r, i) => `
        <button type="button" class="search-result-item" data-sugg-pick="${i}">
          ${renderCoverHtml(r, 'book-cover-sm')}
          <div class="search-result-meta">
            <div class="search-result-title">${escapeHtml(r.title)}</div>
            <div class="search-result-author">${escapeHtml(r.author)}</div>
          </div>
          <span class="search-result-pick">Fill</span>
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
      btn.textContent = 'Adding…';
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
        toast(err.message || 'Could not add.', true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Add to list';
      }
    });

    $('btn-copy-invite').addEventListener('click', async () => {
      if (!state.conn) return;
      const base = window.location.origin + window.location.pathname;
      const link = `${base}#connect=${encodeConnectHash(state.conn.url, state.conn.key)}`;
      try {
        await navigator.clipboard.writeText(link);
        toast('One-click link copied.');
      } catch (_) {
        window.prompt('Copy this link:', link);
      }
    });
    $('btn-export-csv').addEventListener('click', exportCsv);
    $('btn-export-json').addEventListener('click', exportJson);
    $('btn-disconnect').addEventListener('click', () => {
      localStorage.removeItem(STORAGE.CONN);
      state.conn = null;
      state.mode = 'disconnected';
      closeAllModals();
      showConnectScreen();
    });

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

    const hash = window.location.hash || '';
    if (hash.startsWith('#connect=')) {
      const parsed = decodeConnectHash(hash.slice('#connect='.length));
      try {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch (_) {
        window.location.hash = '';
      }
      if (parsed) {
        try {
          await connectLive(parsed.url, parsed.key, true);
          return;
        } catch (err) {
          showConnectScreen();
          $('connect-error').textContent = err.message || 'Could not sign in.';
          $('connect-error').hidden = false;
          return;
        }
      }
    }

    try {
      const raw = localStorage.getItem(STORAGE.CONN);
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved && saved.key) {
          await connectLive(saved.url || DEFAULT_API_URL, saved.key, true);
          return;
        }
      }
    } catch (_) {
      localStorage.removeItem(STORAGE.CONN);
    }

    showConnectScreen();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
