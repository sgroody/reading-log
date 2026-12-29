# Connecting Your Live Google Sheet (2-Minute One-Time Setup)

This website stores **zero reading data** on GitHub. Your Google Sheet remains the live home of your reading log, and both you and Ariel can add, edit, and finish books from the website independently — updating the spreadsheet in real time.

## Step 1: Make sure the spreadsheet is a native Google Sheet
1. Open your reading log in Google Sheets.
2. Look next to the document title at the top left:
   - If you see a green **`.XLSX`** badge, click **File → Save as Google Sheets**.
   - *(Why? Google only allows Apps Script to attach to native Google Sheets, not `.xlsx` files. This creates an identical native Google Sheet copy with all 3 tabs, notes, links, and formulas intact. Remember to share the new native sheet with Ariel if you both still want to view it directly.)*

## Step 2: Paste the sync script
1. In your native Google Sheet, click **Extensions → Apps Script** in the top menu.
2. Delete any starter code in `Code.gs`.
3. Open `apps-script/Code.gs` from this folder, copy everything, and paste it into the Apps Script editor.
4. Near the top of `Code.gs`, find this line:
   ```javascript
   const PASSPHRASE = 'CHANGE_ME_BEFORE_DEPLOY';
   ```
   Replace `CHANGE_ME_BEFORE_DEPLOY` with a shared secret phrase just for you and Ariel (for example, `'byzantium-spinoza-2026'`).
5. Press **Ctrl+S** to save (you can name the script project *Common Reading Log API*).

## Step 3: Deploy it as a Web App
1. Click the blue **Deploy** button (top right) → **New deployment**.
2. Click the gear icon next to *Select type* and choose **Web app**.
3. Set:
   - **Description:** `Reading Log API v1`
   - **Execute as:** `Me`
   - **Who has access:** `Anyone` *(Don't worry — the script rejects every request unless it includes your secret passphrase!)*
4. Click **Deploy**.
5. Google will ask you to authorize the script on your account:
   - Click **Authorize access**, pick your Google account.
   - If Google shows *"Google hasn't verified this app"*, click **Advanced → Go to Common Reading Log API (unsafe) → Allow**. *(This warning always appears for your own personal Apps Scripts.)*
6. Copy the **Web app URL** (it starts with `https://script.google.com/macros/s/` and ends with `/exec`).

## Step 4: Connect the website & invite Ariel
1. Open your published website (e.g., `https://sgroody.github.io/reading-log/`) or double-click `Open Reading Log.cmd`.
2. Paste your Web app URL and your passphrase, pick **Sean**, and click **Open Reading Log**.
3. Once inside, click the **Settings (gear)** button in the top right and click **Copy Magic Invite Link**.
4. Send that link to Ariel! When she opens it on her phone or laptop, it connects automatically and hides the passphrase from the address bar — she just switches the top-right toggle to **Ariel** once and she's set.

## How your spreadsheet stays clean
- **Columns A–K** stay in your exact original format (`Reader`, `Title`, `Author`, `Subject`, `Start Date`, `End Date`, `Days`, `Rating`, `Core Page Count`, `Format`, `Notes`).
- **Column L** (Ariel's running page count & average formulas) is **never overwritten**.
- **Columns M–N** (`Cover URL` and `Entry ID`) are added quietly at the far right so book covers load cleanly and edits always update the exact right row.
- **Reading Group Possibilities** only writes to Columns **A–C**, leaving the 10-week schedule table in Columns **E–I** untouched.
- If either of you edits the spreadsheet directly, clicking the **Refresh** icon on the website pulls those edits right in.
