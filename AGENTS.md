# Common Reading Log

A lightweight, warm archival web app for Sean and Ariel's shared reading log, reading group possibilities list, and Spinoza Extravaganza shelf.

## How it works
- **Frontend:** Zero-dependency vanilla HTML, CSS, and JavaScript (`index.html`, `styles.css`, `app.js`). Hosted on GitHub Pages (public repo, zero private data inside).
- **Backend:** Google Sheets + Google Apps Script (`apps-script/Code.gs`). Every add, finish/review, note edit, and delete writes directly to the Google Sheet in real time, serialized with `LockService` so Sean and Ariel can update independently without colliding.
- **Privacy:** The public website holds no reading data, no Sheet ID, and no passphrase. Access requires the shared passphrase (or a `#connect=...` magic link, whose hash fragment is never sent to GitHub).
- **Book Search:** Queries Open Library and Google Books directly from the browser (no API key required) to auto-fill title, author, cover image, page count, and subjects.

## How to run & test locally
1. Double-click `Open Reading Log.cmd` (or open `index.html` in any browser).
2. Click **Open Local Preview (86 imported books)** to test the UI offline with a gitignored snapshot (`local-preview-data.js`).
3. To connect the live Google Sheet, follow `SETUP.md`.

## Key conventions & safety rules
- **Never commit `local-preview-data.js` or any `.xlsx`/`.csv` exports** — `.gitignore` blocks them so personal reading notes never enter a public GitHub repo.
- **Never overwrite Column L** in `Reading Log` (it holds Ariel's summary formulas) or **Columns E–I** in `Reading Group Possibilities` (reading group schedule).
- **CORS rule for Apps Script:** Always send `POST` requests with `Content-Type: text/plain;charset=utf-8` (not `application/json`) so browsers skip the `OPTIONS` preflight that Google Apps Script does not handle.
