# Common Reading Log

A lightweight web app for Sean and Ariel's shared reading log.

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

## Views
- `#log` (home), `#calendar`, and `#book=<id>`. `showView()` in `app.js` reads the address and shows the right one, so Back and bookmarks work.
- Clicking a title anywhere opens the book view: all books in a side list, one book with its full notes. The side list is hidden below 940px.
- A book with no cover in the sheet has one looked up when it scrolls into view: Open Library first, then Apple Books, with a strict title and author match. Results are remembered in that browser only and never written to the sheet. Do not commit a list of covers: this repository is public and it would reveal the reading list.

## Scope
- The site shows only the `Reading Log` tab. The reading group and Spinoza tabs stay in the Google Sheet (removed from the site at Sean's request, 2026-12-29). `Code.gs` can still read and write them, but nothing on the site uses that.

## Design rules
- **Facing pages.** Sean is always the left page, Ariel the right, with months down the middle. One reader at a time, and phones, use a single column.
- **Colour means "whose".** Green is Sean, red is Ariel, blue is shared. Do not use them as decoration. The page itself is white (near-black in dark mode).
- **No cream paper, Palatino-style serif with a rust accent, tracked capitals, monospace labels, pill badges, cards or rules between every row.** Sean rejected that look as "Claudish".
- **Type:** Alegreya for titles and notes, Alegreya Sans for everything else. Both are stored in `fonts/` (Latin, extended Latin, Cyrillic; Open Font License).
- **Covers appear only when there is a real one.** Never draw placeholder covers in the log.
- Author names and formats are tidied on screen only (`displayAuthor`, `displayFormat`); the sheet keeps what was typed.
- After changing `styles.css` or `app.js`, raise the `?v=` number in `index.html` so browsers fetch the new files.
