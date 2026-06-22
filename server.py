import http.server
import socketserver
import json
import os
import re
import zipfile
import threading
import urllib.request
import urllib.parse
import traceback
import datetime
from pathlib import Path
from size_extractor import SizeExtractor

PORT = 8005
DATA_DIR = Path("data")
RAW_DIR = DATA_DIR / "raw"

# Global scrape status
scrape_status = {
    "running": False,
    "progress": "Idle",
    "current": 0,
    "total": 0,
    "error": None
}

# Regex and constants for parsing
qty_each_re = re.compile(r'Qty\s+(\d+)\s*@\s*\$(\d+\.\d+)\s*each')
qty_kg_re = re.compile(r'([\d\.]+)\s*kg\s*(?:NET\s*)?@\s*\$(\d+\.\d+)/kg')
date_in_store_re = re.compile(r'\b(\d{2})/(\d{2})/(\d{4})\b')

def clean_amount(val):
    if not val:
        return 0.0
    val = val.replace('$', '').strip()
    try:
        return float(val)
    except ValueError:
        return 0.0

def clean_desc(desc):
    if not desc:
        return ""
    desc = re.sub(r'^[\*\#\^\s]+', '', desc)
    desc = re.sub(r'^\(Sub\)\s*', '', desc, flags=re.IGNORECASE)
    return desc.strip()

def get_clean_item_key(desc):
    if not desc:
        return ""
    desc = desc.lower()
    desc = re.sub(r'^(qty\s+\d+\s+x\s+)?\s*[\*\#\^\(]\s*', '', desc)
    desc = re.sub(r'\b(pdm|each|pack|ww|essential|essentials|select|brand|offer|promo)\b', '', desc)
    desc = re.sub(r'\b\d+(\.\d+)?\s*(g|kg|l|ml|oz|pts|cm|mm|m)\b', '', desc)
    desc = re.sub(r'\b\d+\s*(pack|pk|x\s*\d+\w*|items?)\b', '', desc)
    desc = re.sub(r'\s+', ' ', desc).strip()
    return desc

keyword_rules = [
    ("fruit|veg|banana|cucumber|apple|lettuce|carrot|tomato|onion|potato|lemon|lime|pear|orange|berr|strawberry|blueberr|raspberr|blackberr|avocado|capsicum|celery|garlic|mushroom|spinach|silverbeet|zucchini|beans|bean|broccoli|broccolini|ginger|pumpkin|herbs|coriander|mint|basil|parsley|chilli|chillies|potatoes|apples|bananas|peach|peaches|nectarine|plum|mandarin|grape|melon|watermelon|mango|corn|sweetcorn|beetroot|cabbage|leek|kale|eggplant|figs", "Fruit & Vegetables"),
    ("chicken|beef|pork|lamb|mince|sausage|steak|chops|meat|ham|bacon|salami|turkey|prosciutto|chorizo|kabana|prawns|salmon|tuna|seafood|deli", "Meat, Deli & Seafood"),
    ("milk|cheese|butter|cream|yogurt|yoghurt|dairy|custard|paneer|curd|margerine|parmesan|cheddar|fetta|ricotta|mozzarella|haloumi|brie|camembert|eggs|egg", "Dairy"),
    ("bread|loaf|loafs|wraps|crust|muffin|croissant|buns|bagels|crumpets|bakery|bakehouse|flatbread|pitta|pita|sourdough|tortilla", "Bakery"),
    ("bag|bags|reusable|paperbag", "Shopping Bags"),
    ("sodastream|cylinder|co2|gas|exchange", "Kitchen"),
    ("dog|cat|pet|flea|ticks|chews|scoop|bird|rawhide", "Pet Care"),
    ("shampoo|soap|paste|oral|face|skin|deodorant|tissues|paracetamol|panadol|ibuprofen|pads|liners|wash|shower|gel|floss|toothbrush|wipes|cotton|balm|lotion|sunscreen", "Health & Beauty"),
    ("towel|towels|napkins|plates|foil|wrap|detergent|cleaner|cleaners|spray|bleach|sponge|sponges|wipes|scrub|liquid|dishwasher|tabs|household|napkin|cup|cups|plate|fork|spoon|knife", "Household"),
    ("weet-bix|weetbix|cereal|cereals|oats|muesli|granola|porridge|nutri-grain|nutrigrain|cornflakes|coco-pops", "Breakfast Foods"),
    ("arnotts|arnott|mcvities|mcvitie|biscuits|bisc|cookies|cookie|chips|crisps|popcorn|pretzel|pretzels|nuts|peanuts|almonds|cashews|crackers|chocolate|choc|candy|confectionery|gum|mints|snack|snacks|bars|pringles|nougat", "Biscuits & Snacks"),
    ("juice|soda|coke|sprite|fanta|drink|drinks|water|tonic|kombucha|tea|coffee|pod|pods|cordial|gingerbeer|lemonade|beer|cider|cdr|wine|whisky|bourbon|rum|alcohol|liqueur|tequila|shiraz|sauvignon|chardonnay|pinot|champagne|prosecco|liqueur|gin|vodka|smirnoff", "Drinks"),
    ("pasta|sauce|rice|oil|vinegar|salt|pepper|spice|spices|curry|gravy|flour|sugar|honey|jam|spread|tuna|beans|canned|soup|soups|noodles|noodle|oil|mustard|mayo|mayonnaise|tomato paste|olives|kalamata|fettuccine|spaghetti|penne|macaroni|lasagne|gnocchi", "Pantry")
]

def parse_date(date_str, is_online=False):
    if not date_str:
        return None
    try:
        if is_online:
            dt = datetime.datetime.strptime(date_str, '%d %b %Y')
            return dt.strftime('%Y-%m-%d')
        else:
            m = date_in_store_re.search(date_str)
            if m:
                return f"{m.group(3)}-{m.group(2)}-{m.group(1)}"
    except Exception:
        pass
    return None

# Helper to run URL requests using only urllib
def make_graphql_request(url, payload, client_id, access_token):
    headers = {
        'client_id': client_id,
        'authorization': "Bearer " + access_token,
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    }
    data_bytes = payload.encode('utf-8')
    req = urllib.request.Request(url, data=data_bytes, headers=headers, method='POST')
    with urllib.request.urlopen(req) as response:
        return json.loads(response.read().decode('utf-8'))

# Background scrape worker
def scrape_worker(client_id, access_token):
    global scrape_status
    scrape_status["running"] = True
    scrape_status["error"] = None
    scrape_status["current"] = 0
    scrape_status["total"] = 0
    
    graphql_url = "https://apigee-prod.api-wr.com/wx/v1/bff/graphql"
    activity_query = "{\"variables\": {\"featureFlags\": { \"activityBreakdown\": true, \"activityBreakdownOnboarding\": true }, \"page\": \"FIRST_PAGE\", \"enableOnlineReceipt\": true     }, \"query\": \"query($page:String!$enableOnlineReceipt:Boolean$featureFlags:RewardsActivityFeedFeatureFlags!){rtlRewardsActivityFeed(pageToken:$page,featureFlags:$featureFlags){list{groups{...on RewardsActivityBanner{__typename id iconUrl title message messageCta action{url type}onDismissCoachMark{text anchor}analytics{label}}...on RewardsActivityFeedGroup{__typename id title items{id displayDate description message displayValue displayValueHandling icon iconUrl transaction{origin amountAsDollars}highlights{iconUrl description value style}receipt(enableOnlineReceipt:$enableOnlineReceipt){receiptId receiptSource}transactionType actionURL showChevron}}}nextPageToken}}}\"}"
    receipt_query = "{\"variables\": {\"id\":\"RECEIPT_ID\"},\"query\":\"query($id:String!){activityDetails(id:$id){__typename defaultTabSelection tabs{__typename navigationTitle navigationTitleAltText label page{...on ActivityBreakdown{__typename cards{...on ActivityBreakdownCardTotalPoints{__typename pointsTitle pointsSubtitle pointsIconUrl locationTitle locationIconUrl altText}...on ActivityBreakdownCardPoints{__typename pointsHeader{bonusPoints{value description note}basePoints{value description note}altText}pointsLineItems{title description iconUrl campaignCode altText altHint}accordionOffset}...on ActivityBreakdownCardBenefitsEnjoyed{__typename benefitsTitle benefitsLineItems{title subtitle iconUrl altText}accordionOffset}...on ActivityBreakdownCardHelp{__typename helpTitle helpNote helpCta{__typename label url}}}}...on ReceiptDetails{__typename download{url filename}details{...on ReceiptDetailsHeader{__typename iconUrl title content storeNo division}...on ReceiptDetailsTotal{__typename total}...on ReceiptDetailsSavings{__typename savings}...on ReceiptDetailsFooter{__typename barcode{value type}transactionDetails abnAndStore}...on ReceiptDetailsItems{__typename header{...receiptLineItem}items{...receiptLineItem}}...on ReceiptDetailsSummary{__typename discounts{...receiptLineItem}summaryItems{...receiptLineItem}gst{...receiptLineItem}receiptTotal{...receiptLineItem}}...on ReceiptDetailsPayments{__typename payments{details{text}description iconUrl altText amount}}...on ReceiptDetailsInfo{__typename header{...receiptLineItem}info{...receiptLineItem}}...on ReceiptDetailsCoupon{__typename headerImageUrl sections{sectionTitle details}footer barcode{value type}}}}...on OnlineReceiptDetails{__typename download{url filename}cards{...on OnlineReceiptHeaderCard{__typename iconUrl heading subheading}...on OnlineReceiptTotalCard{__typename total}...on OnlineReceiptOrderCard{__typename title{__typename description value}orderItems{__typename description value indentLevel strikethrough}}...on OnlineReceiptDepartmentCard{__typename proofOfAge{__typename description value}description{__typename description value}departmentBlocks{__typename department{__typename description value}departmentItems{__typename description value indentLevel strikethrough}}}...on OnlineReceiptSubstitutionsCard{__typename title{__typename description value}totalCount description{__typename description value}substitutionItems{__typename description value indentLevel strikethrough}footer}...on OnlineReceiptOutOfStockCard{__typename title{__typename description value}totalCount description{__typename description value}outOfStockItems{__typename description value indentLevel strikethrough}footer}...on OnlineReceiptSummaryCard{__typename subtotal{__typename subtotalItems{__typename description value indentLevel strikethrough}}invoiceTotal{__typename invoiceTotalDescription invoiceTotalValue gstDescription gstValue invoiceTotalItems{__typename description value indentLevel strikethrough}}}...on OnlineReceiptNoteCard{__typename notes}}}...on ActivityDetailsTabError{__typename title message enableRetry}}}}}fragment receiptLineItem on ReceiptDetailsLineItem{prefixChar description amount}\"}"

    # Open debug log file
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    debug_log_path = DATA_DIR / "scrape_debug.log"
    
    try:
        with open(debug_log_path, "w") as dbg:
            dbg.write(f"Scrape started at {datetime.datetime.now()}\n")
            dbg.flush()
            
            scrape_status["progress"] = "Fetching activity feed..."
            nextPageToken = "FIRST_PAGE"
            feed = []
            
            while nextPageToken is not None:
                scrape_status["progress"] = f"Fetching activity page: {nextPageToken[:12]}..."
                dbg.write(f"Requesting Page Token: {nextPageToken[:20]}...\n")
                dbg.flush()
                
                payload = activity_query.replace("FIRST_PAGE", nextPageToken)
                response_json = make_graphql_request(graphql_url, payload, client_id, access_token)
                
                if 'data' in response_json and 'rtlRewardsActivityFeed' in response_json['data']:
                    feed_data = response_json['data']['rtlRewardsActivityFeed']
                    groups = feed_data.get('list', {}).get('groups', [])
                    page_items = [item for g in groups if 'items' in g for item in g['items']]
                    feed.extend(page_items)
                    
                    nextPageToken = feed_data.get('list', {}).get('nextPageToken')
                    dbg.write(f"  Groups: {len(groups)}, Items: {len(page_items)}\n")
                    dbg.write(f"  Next Page Token: {nextPageToken[:20] if nextPageToken else 'None'}\n")
                    dbg.flush()
                else:
                    dbg.write(f"  ERROR: Invalid response structure: {response_json}\n")
                    dbg.flush()
                    raise Exception("Failed to parse activity feed. Check credentials or API changes.")
        
        # Filter transactions that have receipts
        transactions = feed
        receipt_transactions = [t for t in transactions if t.get('receipt') is not None]
        
        scrape_status["total"] = len(receipt_transactions)
        scrape_status["progress"] = f"Found {len(receipt_transactions)} receipts to fetch."
        
        import base64
        for i, transaction in enumerate(transactions):
            if transaction.get('receipt') is not None:
                scrape_status["current"] = scrape_status["current"] + 1
                scrape_status["progress"] = f"Fetching receipt {scrape_status['current']} of {scrape_status['total']}..."
                
                receipt_data_string = json.dumps(transaction['receipt'])
                encoded_rid = base64.b64encode(receipt_data_string.encode("utf-8")).decode()
                payload = receipt_query.replace("RECEIPT_ID", encoded_rid)
                
                try:
                    response_json = make_graphql_request(graphql_url, payload, client_id, access_token)
                    transaction['ereceipt'] = response_json.get('data')
                except Exception as e:
                    print(f"Error fetching receipt {transaction.get('id')}: {e}")
            
        # Write to file
        RAW_DIR.mkdir(parents=True, exist_ok=True)
        
        # Get dates for filename
        dates = []
        for transaction in transactions:
            if transaction.get('ereceipt') is None:
                continue
            for tab in transaction['ereceipt'].get('activityDetails', {}).get('tabs', []):
                if 'page' not in tab or not tab['page'] or 'cards' not in tab['page']:
                    continue
                for card in tab['page']['cards']:
                    if card.get('__typename') == 'OnlineReceiptOrderCard':
                        for item in card.get('orderItems', []):
                            if item.get('description') == 'Date':
                                dates.append(item.get('value'))
        
        # Standardise dates to datetime objects to get min/max
        parsed_dates = []
        for d in dates:
            try:
                parsed_dates.append(datetime.datetime.strptime(d, '%d %b %Y'))
            except Exception:
                pass
        
        if parsed_dates:
            min_date = min(parsed_dates).strftime('%Y-%m-%d')
            max_date = max(parsed_dates).strftime('%Y-%m-%d')
            filename = f"woolies_ereceipts.{min_date} to {max_date}.json"
        else:
            filename = f"woolies_ereceipts.{datetime.datetime.now().strftime('%Y-%m-%d-%H%M%S')}.json"
            
        filepath = RAW_DIR / filename
        with open(filepath, 'w') as f:
            json.dump(transactions, f)
            
        scrape_status["progress"] = f"Scrape complete! Saved to {filename}"
        scrape_status["running"] = False
    except Exception as e:
        traceback.print_exc()
        scrape_status["error"] = str(e)
        scrape_status["progress"] = "Failed"
        scrape_status["running"] = False

def build_online_category_map(raw_dir):
    category_map = {}
    for filename in os.listdir(raw_dir):
        if not filename.endswith('.json'):
            continue
        filepath = raw_dir / filename
        with open(filepath, 'r') as f:
            try:
                transactions = json.load(f)
                for t in transactions:
                    if not t or 'ereceipt' not in t or not t['ereceipt']:
                        continue
                    tabs = []
                    if 'activityDetails' in t['ereceipt'] and t['ereceipt']['activityDetails']:
                        tabs = t['ereceipt']['activityDetails'].get('tabs', [])
                    for tab in tabs:
                        page = tab.get('page') or {}
                        if 'cards' in page:
                            for c in page['cards']:
                                if c.get('__typename') == 'OnlineReceiptDepartmentCard':
                                    for db in c.get('departmentBlocks', []):
                                        category = db.get('department', {}).get('description')
                                        if not category:
                                            continue
                                        for item in db.get('departmentItems', []):
                                            desc = item.get('description', '')
                                            if not desc:
                                                continue
                                            cleaned = get_clean_item_key(desc)
                                            if cleaned:
                                                category_map[cleaned] = category
            except Exception as e:
                print(f"Error building category map from {filename}: {e}")
    return category_map

# Analytical Parser logic
def run_parsing():
    if not RAW_DIR.exists():
        return 0
        
    all_items = []
    seen_transactions = set()
    online_category_map = build_online_category_map(RAW_DIR)
    # Find all json files in data/raw
    for filename in os.listdir(RAW_DIR):
        if not filename.endswith('.json'):
            continue
        filepath = RAW_DIR / filename
        with open(filepath, 'r') as f:
            try:
                transactions = json.load(f)
            except Exception as e:
                print(f"Error loading {filename}: {e}")
                continue
                
            for t in transactions:
                if not t or not isinstance(t, dict):
                    continue
                if 'ereceipt' not in t or not t['ereceipt']:
                    continue
                
                tabs = []
                if 'activityDetails' in t['ereceipt'] and t['ereceipt']['activityDetails']:
                    tabs = t['ereceipt']['activityDetails'].get('tabs', [])
                elif 'receiptDetails' in t['ereceipt'] and t['ereceipt']['receiptDetails']:
                    mock_tab = {
                        "label": "eReceipt",
                        "__typename": "ActivityDetailsTab",
                        "page": t['ereceipt']['receiptDetails']
                    }
                    tabs = [mock_tab]
                else:
                    continue
                is_online = False
                date_str = None
                location = (t.get('transaction') or {}).get('origin', 'Woolworths') or 'Woolworths'
                if location == 'Woolworths' and t.get('storeName'):
                    location = t['storeName']
                order_or_invoice_no = None
                transaction_details_no = None
                
                for tab in tabs:
                    if 'page' not in tab or not tab['page']:
                        continue
                    if 'cards' in tab['page']:
                        is_online = True
                        for c in tab['page']['cards']:
                            if c.get('__typename') == 'OnlineReceiptOrderCard':
                                for item in c.get('orderItems', []):
                                    if item.get('description') in ['Date', 'Order Date']:
                                        date_str = item.get('value')
                                    if item.get('description') in ['Invoice/Order Number', 'Order Number', 'Invoice Number', 'Order No']:
                                        order_or_invoice_no = item.get('value')
                            elif c.get('__typename') == 'OnlineReceiptHeaderCard':
                                sh = c.get('subheading')
                                if sh and 'ABN' not in sh:
                                    location = sh
                    if 'details' in tab['page']:
                        for d in tab['page']['details']:
                            if d.get('__typename') == 'ReceiptDetailsFooter':
                                td = d.get('transactionDetails', '')
                                transaction_details_no = td
                                m = date_in_store_re.search(td)
                                if m:
                                    date_str = td
                            elif d.get('__typename') == 'ReceiptDetailsHeader':
                                location = d.get('title', location)
                
                parsed_date = parse_date(date_str, is_online)
                if not parsed_date:
                    raw_date = t.get('date') or t.get('displayDate') or t.get('receiptDate') or t.get('transactionDate') or ""
                    parsed_date = parse_date(raw_date, False)
                    if not parsed_date:
                        if t.get('transactionDate'):
                            parsed_date = t['transactionDate'][:10]
                        elif t.get('receiptDate'):
                            parsed_date = t['receiptDate'][:10]
                        else:
                            parsed_date = raw_date
                            
                location = clean_desc(location)
                if is_online:
                    location = "Online"
                else:
                    location = re.sub(r'^\d+\s+', '', location)
                
                # Construct stable fingerprint (date, location, card charge amount)
                card_amt_str = (t.get('transaction') or {}).get('amountAsDollars')
                if card_amt_str is None:
                    card_amt_str = t.get('totalSpent') or t.get('total') or '0.00'
                try:
                    card_amt = float(str(card_amt_str).replace('$', '').strip())
                except:
                    card_amt = 0.0
                    
                fingerprint = f"{parsed_date}_{location}_{card_amt:.2f}"
                
                if fingerprint in seen_transactions:
                    continue
                seen_transactions.add(fingerprint)
                
                for tab in tabs:
                    if 'page' not in tab or not tab['page']:
                        continue
                    
                    if is_online and 'cards' in tab['page']:
                        for c in tab['page']['cards']:
                            if c.get('__typename') == 'OnlineReceiptDepartmentCard':
                                for db in c.get('departmentBlocks', []):
                                    category = db.get('department', {}).get('description')
                                    dept_items = db.get('departmentItems', [])
                                    
                                    i = 0
                                    while i < len(dept_items):
                                        item = dept_items[i]
                                        desc = item.get('description', '')
                                        val_str = item.get('value', '')
                                        strikethrough = item.get('strikethrough', False)
                                        
                                        if strikethrough or desc.startswith('Qty ') or 'kg NET @' in desc:
                                            i += 1
                                            continue
                                            
                                        price = clean_amount(val_str)
                                        qty = 1.0
                                        unit = 'each'
                                        unit_price = price
                                        
                                        if i + 1 < len(dept_items):
                                            next_item = dept_items[i+1]
                                            next_desc = next_item.get('description', '')
                                            
                                            m_each = qty_each_re.match(next_desc)
                                            m_kg = qty_kg_re.match(next_desc)
                                            
                                            if m_each:
                                                qty = float(m_each.group(1))
                                                unit_price = float(m_each.group(2))
                                                unit = 'each'
                                                i += 1
                                            elif m_kg:
                                                qty = float(m_kg.group(1))
                                                unit_price = float(m_kg.group(2))
                                                unit = 'kg'
                                                i += 1
                                                
                                        sz = SizeExtractor.parse_size(desc)
                                        all_items.append({
                                            'date': parsed_date,
                                            'location': location,
                                            'description': clean_desc(desc),
                                            'category': category,
                                            'quantity': qty,
                                            'unit': unit,
                                            'unit_price': unit_price,
                                            'price': price,
                                            'is_online': True,
                                            'transaction_id': t.get('id'),
                                            'size_value': sz['raw_size_value'],
                                            'size_unit': sz['raw_size_unit'],
                                            'std_size_value': sz['std_size_value'],
                                            'std_size_unit': sz['std_size_unit']
                                        })
                                        i += 1
                                        
                    elif not is_online and 'details' in tab['page']:
                        for d in tab['page']['details']:
                            if d.get('__typename') == 'ReceiptDetailsItems':
                                receipt_items = d.get('items', [])
                                i = 0
                                while i < len(receipt_items):
                                    item = receipt_items[i]
                                    desc = item.get('description', '')
                                    amount_str = item.get('amount', '')
                                    
                                    if desc.startswith('Qty ') or 'kg NET @' in desc or 'kg @' in desc:
                                        i += 1
                                        continue
                                        
                                    cleaned_name = clean_desc(desc)
                                    qty = 1.0
                                    unit = 'each'
                                    price = clean_amount(amount_str)
                                    unit_price = price
                                    
                                    if not amount_str and i + 1 < len(receipt_items):
                                        next_item = receipt_items[i+1]
                                        next_desc = next_item.get('description', '')
                                        next_amount = next_item.get('amount', '')
                                        
                                        m_each = qty_each_re.match(next_desc)
                                        m_kg = qty_kg_re.match(next_desc)
                                        
                                        if m_each or m_kg or 'NET @' in next_desc or '@' in next_desc:
                                            price = clean_amount(next_amount)
                                            if m_each:
                                                qty = float(m_each.group(1))
                                                unit_price = float(m_each.group(2))
                                                unit = 'each'
                                            elif m_kg:
                                                qty = float(m_kg.group(1))
                                                unit_price = float(m_kg.group(2))
                                                unit = 'kg'
                                            else:
                                                m_kg_fallback = qty_kg_re.search(next_desc)
                                                if m_kg_fallback:
                                                    qty = float(m_kg_fallback.group(1))
                                                    unit_price = float(m_kg_fallback.group(2))
                                                    unit = 'kg'
                                                else:
                                                    m_each_fallback = qty_each_re.search(next_desc)
                                                    if m_each_fallback:
                                                        qty = float(m_each_fallback.group(1))
                                                        unit_price = float(m_each_fallback.group(2))
                                                        unit = 'each'
                                            i += 1
                                            
                                    # Resolve category
                                    category = None
                                    cleaned = get_clean_item_key(cleaned_name)
                                    if cleaned in online_category_map:
                                        category = online_category_map[cleaned]
                                    else:
                                        for ok, cat in online_category_map.items():
                                            if ok in cleaned or cleaned in ok:
                                                category = cat
                                                break
                                    if not category:
                                        desc_lower = cleaned_name.lower()
                                        for pattern_str, cat in keyword_rules:
                                            if re.search(pattern_str, desc_lower):
                                                category = cat
                                                break
                                    if not category:
                                        category = "Pantry"
                                        
                                    if price < 0 or 'offer' in cleaned_name.lower() or 'discount' in cleaned_name.lower() or 'savings' in cleaned_name.lower() or 'coupon' in cleaned_name.lower():
                                        category = "Discounts"
                                        
                                    sz = SizeExtractor.parse_size(cleaned_name)
                                    all_items.append({
                                        'date': parsed_date,
                                        'location': location,
                                        'description': cleaned_name,
                                        'category': category,
                                        'quantity': qty,
                                        'unit': unit,
                                        'unit_price': unit_price,
                                        'price': price,
                                        'is_online': False,
                                        'transaction_id': t.get('id'),
                                        'size_value': sz['raw_size_value'],
                                        'size_unit': sz['raw_size_unit'],
                                        'std_size_value': sz['std_size_value'],
                                        'std_size_unit': sz['std_size_unit']
                                    })
                                    i += 1
                                    
    # Write processed data
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with open(DATA_DIR / "processed.json", "w") as f:
        json.dump(all_items, f, indent=2)
        
    return len(all_items)

def verify_and_save_receipts(transactions, filename):
    if not isinstance(transactions, list):
        raise ValueError("Invalid data format: Expected a JSON array/list.")
    
    if len(transactions) == 0:
        raise ValueError("Invalid data: The JSON array is empty.")
    
    has_receipt_data = False
    valid_transactions_count = 0
    dates = []
    
    for idx, t in enumerate(transactions):
        if not isinstance(t, dict):
            raise ValueError(f"Transaction at index {idx} is not a dictionary.")
        
        # Check if it has any ereceipt or receipt structure
        if 'ereceipt' in t and t['ereceipt']:
            er = t['ereceipt']
            if ('activityDetails' in er and er['activityDetails']) or ('receiptDetails' in er and er['receiptDetails']):
                has_receipt_data = True
                valid_transactions_count += 1
                
                # Try to extract dates for filename
                tabs = []
                if 'activityDetails' in er and er['activityDetails']:
                    tabs = er['activityDetails'].get('tabs', [])
                elif 'receiptDetails' in er and er['receiptDetails']:
                    tabs = [{"page": er['receiptDetails']}]
                
                for tab in tabs:
                    if not tab or 'page' not in tab or not tab['page']:
                        continue
                    page = tab['page']
                    if 'cards' in page:
                        for c in page['cards']:
                            if c.get('__typename') == 'OnlineReceiptOrderCard':
                                for item in c.get('orderItems', []):
                                    if item.get('description') in ['Date', 'Order Date']:
                                        dates.append(item.get('value'))
                    if 'details' in page:
                        for d in page['details']:
                            if d.get('__typename') == 'ReceiptDetailsFooter':
                                td = d.get('transactionDetails', '')
                                m = date_in_store_re.search(td)
                                if m:
                                    dates.append(f"{m.group(1)} {m.group(2)} {m.group(3)}")
                                    
    if not has_receipt_data or valid_transactions_count == 0:
        raise ValueError("Invalid data: No valid eReceipt or receipt transaction details found.")
        
    # Generate canonical filename if we found valid dates
    parsed_dates = []
    for d in dates:
        # try standard format "06 Mar 2024"
        try:
            parsed_dates.append(datetime.datetime.strptime(d, '%d %b %Y'))
            continue
        except Exception:
            pass
        # try in-store regex capture format "DD MM YYYY"
        try:
            parsed_dates.append(datetime.datetime.strptime(d, '%d %m %Y'))
            continue
        except Exception:
            pass
            
    if parsed_dates:
        min_date = min(parsed_dates).strftime('%Y-%m-%d')
        max_date = max(parsed_dates).strftime('%Y-%m-%d')
        target_filename = f"woolies_ereceipts.{min_date} to {max_date}.json"
    else:
        # Fallback to sanitized original filename
        clean_name = re.sub(r'[^a-zA-Z0-9_\-\.\ ]', '', filename)
        if not clean_name.endswith('.json'):
            clean_name += '.json'
        target_filename = clean_name
        
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    target_filepath = RAW_DIR / target_filename
    
    with open(target_filepath, 'w') as f:
        json.dump(transactions, f)
        
    return target_filename, valid_transactions_count

class ReceiptsHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()
        
    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def do_GET(self):
        url_parsed = urllib.parse.urlparse(self.path)
        
        if url_parsed.path == "/api/status":
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            
            raw_files = []
            if RAW_DIR.exists():
                for f in os.listdir(RAW_DIR):
                    if f.endswith('.json'):
                        p = RAW_DIR / f
                        raw_files.append({
                            "name": f,
                            "size": p.stat().st_size,
                            "mtime": p.stat().st_mtime
                        })
            
            processed_exists = (DATA_DIR / "processed.json").exists()
            processed_size = (DATA_DIR / "processed.json").stat().st_size if processed_exists else 0
            
            res = {
                "raw_files": raw_files,
                "processed_exists": processed_exists,
                "processed_size": processed_size,
                "scrape_status": scrape_status
            }
            self.wfile.write(json.dumps(res).encode('utf-8'))
            
        elif url_parsed.path == "/api/processed":
            filepath = DATA_DIR / "processed.json"
            if filepath.exists():
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                with open(filepath, 'rb') as f:
                    self.wfile.write(f.read())
            else:
                self.send_response(404)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({"error": "processed.json not found. Run process first."}).encode('utf-8'))
                
        elif url_parsed.path == "/api/scrape/status":
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps(scrape_status).encode('utf-8'))
            
        else:
            super().do_GET()

    def do_POST(self):
        url_parsed = urllib.parse.urlparse(self.path)
        content_length = int(self.headers.get('Content-Length', 0))
        post_data = self.rfile.read(content_length) if content_length > 0 else b''
        
        if url_parsed.path == "/api/scrape":
            global scrape_status
            if scrape_status["running"]:
                self.send_response(400)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({"error": "Scraper is already running"}).encode('utf-8'))
                return
                
            try:
                body = json.loads(post_data.decode('utf-8'))
                client_id = body.get('client_id')
                access_token = body.get('access_token')
                
                if not client_id or not access_token:
                    raise Exception("Missing client_id or access_token")
                
                t = threading.Thread(target=scrape_worker, args=(client_id, access_token), daemon=True)
                t.start()
                
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({"status": "started"}).encode('utf-8'))
            except Exception as e:
                self.send_response(400)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({"error": str(e)}).encode('utf-8'))
                
        elif url_parsed.path == "/api/process":
            try:
                total_items = run_parsing()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({"status": "success", "total_items": total_items}).encode('utf-8'))
            except Exception as e:
                traceback.print_exc()
                self.send_response(500)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({"error": str(e)}).encode('utf-8'))
                
        elif url_parsed.path == "/api/upload_json":
            try:
                body = json.loads(post_data.decode('utf-8'))
                filename = body.get('filename')
                transactions = body.get('data')
                
                if not filename or transactions is None:
                    raise Exception("Missing filename or data")
                
                saved_filename, count = verify_and_save_receipts(transactions, filename)
                
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({
                    "status": "success",
                    "filename": saved_filename,
                    "count": count
                }).encode('utf-8'))
            except Exception as e:
                traceback.print_exc()
                self.send_response(400)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({"error": str(e)}).encode('utf-8'))
        else:
            self.send_response(404)
            self.end_headers()

if __name__ == '__main__':
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    handler = ReceiptsHTTPRequestHandler
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("", PORT), handler) as httpd:
        print(f"Serving receipts app at http://localhost:{PORT}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nShutting down server.")
