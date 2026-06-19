# Woolworths Everyday Rewards Receipt Analyzer

A lightweight, zero-dependency static web application designed to run on `localhost`. It provides tools to scrape Everyday Rewards eReceipts directly from the Woolworths GraphQL API, store them locally, standardise the receipt structures, and perform spend analytics and item co-occurrence (market basket) rule mining.

## Features

- **Receipt Scraper**: Runs directly from your local machine, avoiding rate limit or CORS blocks by using a local backend proxy.
- **Data Standardisation**: Automatically parses both **Online** and **In-store** receipts, aligning transaction date, store location, categories (for online), product descriptions, quantity, unit price, and total item price.
- **Analytics Dashboard**:
  - Total Spend & shopping frequency.
  - Spend over time (weekly/monthly charts).
  - Department distribution.
  - Top regularly purchased items.
- **Search & Multi-Select Aggregation**:
  - Search items (e.g., "milk") to view a table of matches with counts, date ranges, and price ranges.
  - Click a row to see the price timeline of that individual product.
  - Check multiple items (e.g., matching "milk" but excluding "milk chocolate") to view aggregated spend and average price trends over time.
- **Smart Insights (Association Rules)**:
  - Finds items that are bought together in the same transaction (e.g., "When you buy X, you also buy Y").
  - Adjustable thresholds for confidence (conditional probability) and support.
  - Computes Lift ratio to filter out noise.

## Quick Start

1. Ensure you have Python 3 installed.
2. Clone or navigate to this folder:
   ```bash
   cd woolies-receipts
   ```
3. Run the local backend server:
   ```bash
   python3 server.py
   ```
4. Open your browser and navigate to **`http://localhost:8000`**.

## Getting Data

### Option A: Import Existing Archive (Recommended First Step)

If you have `/tmp/ww.zip` on your machine containing previously scraped receipt JSON logs:
1. Open the app at `http://localhost:8000`.
2. Click the **Data & Scraper** tab.
3. Under *Local Directory Manager*, click **Import Archive** to extract the receipts to your local data folder.
4. Click **Parse & Standardise** to convert the raw logs into standardised data (`processed.json`).
5. Return to the **Dashboard** tab to view your stats!

### Option B: Scrape New Receipts

To fetch receipts directly from Woolworths:
1. Open Google Chrome or Firefox and log in to [Everyday Rewards Activity](https://www.everyday.com.au/index.html#/my-activity).
2. Open the developer tools console (<kbd>Ctrl + Shift + I</kbd> or <kbd>Cmd + Opt + I</kbd>).
3. Type `defaultClientId` in the console prompt and copy the returned string (prefills automatically in Settings).
4. Select the **Network** tab in devtools. In the filter box, type `graphql`.
5. Perform an action like refreshing the page, and click on any matching `graphql` request.
6. Under **Headers** -> **Request Headers**, look for the **authorization** header and copy the entire string (e.g. `Bearer ey...`).
7. In the Web App's **Data & Scraper** settings, paste the authorization header into the **Access Token** field.
8. Click **Start Fetching Receipts**.
9. Once completed, click **Parse & Standardise**.

## File Structure

- `server.py`: Local Python 3 HTTP & API server (zero-dependencies).
- `index.html`: Main dashboard UI dashboard structure.
- `app.js`: Main client-side script containing statistics aggregation, Chart.js render scripts, and co-occurrence association mining.
- `styles.css`: Scrollbar and tab styling additions.
- `data/raw/`: Folder containing raw scraped receipt JSON chunks.
- `data/processed.json`: Consolidated, standardised dataset loaded by the charts.
