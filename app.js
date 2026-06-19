// Application state
let receiptItems = [];
let charts = {};
let selectedDescriptions = new Set();
let currentSpendChartTimeframe = 'month';
let activeTab = 'dashboard';
let currentSearchTerm = '';

// Dom Elements
const loadingOverlay = document.getElementById('loading-overlay');
const loadingText = document.getElementById('loading-text');
const scrapeBadge = document.getElementById('scrape-badge');

// Initial Load
document.addEventListener('DOMContentLoaded', () => {
    initApp();
});

async function initApp() {
    // Populate credentials from localStorage
    const savedClientId = localStorage.getItem('ww_client_id');
    const savedAccessToken = localStorage.getItem('ww_access_token');
    if (savedClientId) document.getElementById('client-id').value = savedClientId;
    if (savedAccessToken) document.getElementById('access-token').value = savedAccessToken;

    showLoading("Checking data status...");
    try {
        const response = await fetch('/api/status');
        const status = await response.json();
        
        updateFilesList(status.raw_files);
        updateScraperStatusUI(status.scrape_status);
        
        if (status.processed_exists) {
            await loadProcessedData();
        } else {
            // No processed data, guide user to settings
            hideLoading();
            switchTab('settings');
            alert("Welcome! No processed data found. Please click 'Import Archive' if you have /tmp/ww.zip, or enter credentials and click 'Start Fetching Receipts'. After raw files are ready, click 'Parse & Standardise'.");
        }
    } catch (e) {
        console.error(e);
        hideLoading();
        alert("Error connecting to server. Please ensure python server.py is running on localhost:8000.");
    }
}

// Load and process data
async function loadProcessedData() {
    showLoading("Loading transactions...");
    try {
        const response = await fetch('/api/processed');
        if (!response.ok) throw new Error("Data file not found");
        
        receiptItems = await response.json();
        hideLoading();
        
        // Render all views
        renderDashboard();
        runCooccurrenceAnalysis();
    } catch (e) {
        console.error(e);
        hideLoading();
        alert("Failed to load processed items. Try parsing raw files again in Settings.");
    }
}

// Tab Switching
function switchTab(tabId) {
    activeTab = tabId;
    document.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));
    document.getElementById(`tab-${tabId}`).classList.remove('hidden');
    
    // Update button states
    document.querySelectorAll('[id^="tab-btn-"]').forEach(btn => {
        btn.classList.remove('bg-teal-800', 'text-white');
        btn.classList.add('hover:bg-teal-600', 'text-teal-100');
    });
    const activeBtn = document.getElementById(`tab-btn-${tabId}`);
    activeBtn.classList.remove('hover:bg-teal-600', 'text-teal-100');
    activeBtn.classList.add('bg-teal-800', 'text-white');
    
    // Special tab resize hooks (Chart.js needs resize when tabs become visible)
    if (tabId === 'dashboard') {
        Object.values(charts).forEach(chart => chart.resize && chart.resize());
    }
}

// Helper to show/hide loading
function showLoading(text) {
    loadingText.innerText = text;
    loadingOverlay.classList.remove('hidden');
}

function hideLoading() {
    loadingOverlay.classList.add('hidden');
}

// ==========================================
// 1. DASHBOARD VIEW
// ==========================================
function renderDashboard() {
    if (!receiptItems || receiptItems.length === 0) return;
    
    // Sort items by date ascending
    receiptItems.sort((a, b) => new Date(a.date) - new Date(b.date));
    
    // Stats calculation
    const totalSpend = receiptItems.reduce((sum, item) => sum + item.price, 0);
    const totalItemsCount = receiptItems.reduce((sum, item) => sum + item.quantity, 0);
    
    // Get unique trips
    const trips = {};
    receiptItems.forEach(item => {
        const id = item.transaction_id || item.date;
        if (!trips[id]) {
            trips[id] = {
                date: item.date,
                spend: 0
            };
        }
        trips[id].spend += item.price;
    });
    const tripsCount = Object.keys(trips).length;
    
    // Date Range
    const firstDateStr = receiptItems[0].date;
    const lastDateStr = receiptItems[receiptItems.length - 1].date;
    const firstDate = new Date(firstDateStr);
    const lastDate = new Date(lastDateStr);
    const dateSpanDays = Math.max(1, Math.round((lastDate - firstDate) / (1000 * 60 * 60 * 24)));
    
    // Update Stats Card UI
    document.getElementById('stat-total-spend').innerText = `$${totalSpend.toFixed(2)}`;
    document.getElementById('stat-date-range').innerText = `Between ${firstDateStr} and ${lastDateStr}`;
    
    document.getElementById('stat-total-items').innerText = Math.round(totalItemsCount);
    const avgBasket = tripsCount > 0 ? totalSpend / tripsCount : 0;
    document.getElementById('stat-average-basket').innerText = `Average $${avgBasket.toFixed(2)} / trip`;
    
    document.getElementById('stat-trips-count').innerText = tripsCount;
    const frequencyDays = tripsCount > 1 ? dateSpanDays / (tripsCount - 1) : 0;
    document.getElementById('stat-frequency').innerText = frequencyDays > 0 
        ? `Shop every ${frequencyDays.toFixed(1)} days` 
        : 'Single trip recorded';
        
    // Online vs Instore Pct
    const onlineSpend = receiptItems.filter(it => it.is_online).reduce((sum, it) => sum + it.price, 0);
    const instoreSpend = totalSpend - onlineSpend;
    const onlinePct = totalSpend > 0 ? (onlineSpend / totalSpend) * 100 : 0;
    const instorePct = totalSpend > 0 ? (instoreSpend / totalSpend) * 100 : 0;
    document.getElementById('stat-pct-online').innerText = `${onlinePct.toFixed(0)}%`;
    document.getElementById('stat-pct-instore').innerText = `${instorePct.toFixed(0)}%`;
    
    // Primary Location
    const locations = {};
    receiptItems.forEach(it => {
        locations[it.location] = (locations[it.location] || 0) + it.price;
    });
    let topLoc = 'None';
    let topLocSpend = 0;
    for (const loc in locations) {
        if (locations[loc] > topLocSpend) {
            topLocSpend = locations[loc];
            topLoc = loc;
        }
    }
    document.getElementById('stat-primary-location').innerText = `Main: ${topLoc} ($${topLocSpend.toFixed(0)})`;

    // Render charts
    renderSpendChart();
    renderCategoryChart();
    renderRegularsTable();
}

function updateSpendChartTimeframe(tf) {
    currentSpendChartTimeframe = tf;
    document.getElementById('tf-week').className = tf === 'week' 
        ? 'px-3 py-1 text-xs rounded bg-teal-100 text-teal-700 hover:bg-teal-200 font-medium'
        : 'px-3 py-1 text-xs rounded bg-gray-100 text-gray-600 hover:bg-gray-200 font-medium';
    document.getElementById('tf-month').className = tf === 'month' 
        ? 'px-3 py-1 text-xs rounded bg-teal-100 text-teal-700 hover:bg-teal-200 font-medium'
        : 'px-3 py-1 text-xs rounded bg-gray-100 text-gray-600 hover:bg-gray-200 font-medium';
    renderSpendChart();
}

// Generate Date ranges keys for charts
function getYearWeekKey(date) {
    const d = new Date(date);
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    const year = d.getUTCFullYear();
    const week = Math.ceil((((d - new Date(Date.UTC(year, 0, 1))) / 86400000) + 1) / 7);
    return `${year}-W${week.toString().padStart(2, '0')}`;
}

function getYearMonthKey(date) {
    const d = new Date(date);
    const m = d.getMonth() + 1;
    return `${d.getFullYear()}-${m.toString().padStart(2, '0')}`;
}

function renderSpendChart() {
    const canvas = document.getElementById('spendChart');
    if (charts.spend) charts.spend.destroy();
    
    // Group and aggregate
    const groups = {};
    receiptItems.forEach(item => {
        if (!item.date) return;
        const key = currentSpendChartTimeframe === 'week' ? getYearWeekKey(item.date) : getYearMonthKey(item.date);
        groups[key] = (groups[key] || 0) + item.price;
    });
    
    // Sort keys chronologically
    const sortedKeys = Object.keys(groups).sort();
    
    // If no records
    if (sortedKeys.length === 0) return;
    
    // Generate complete timeline to fill missing periods
    const timelineData = [];
    const timelineLabels = [];
    
    // Fill in gaps
    let currentKey = sortedKeys[0];
    const lastKey = sortedKeys[sortedKeys.length - 1];
    
    if (currentSpendChartTimeframe === 'month') {
        let [curYr, curMo] = currentKey.split('-').map(Number);
        const [lastYr, lastMo] = lastKey.split('-').map(Number);
        
        while (curYr < lastYr || (curYr === lastYr && curMo <= lastMo)) {
            const keyStr = `${curYr}-${curMo.toString().padStart(2, '0')}`;
            timelineLabels.push(keyStr);
            timelineData.push(groups[keyStr] || 0.0);
            
            curMo++;
            if (curMo > 12) {
                curMo = 1;
                curYr++;
            }
        }
    } else {
        // Weekly gaps
        let [curYr, curWk] = currentKey.split('-W').map(Number);
        const [lastYr, lastWk] = lastKey.split('-W').map(Number);
        
        while (curYr < lastYr || (curYr === lastYr && curWk <= lastWk)) {
            const keyStr = `${curYr}-W${curWk.toString().padStart(2, '0')}`;
            timelineLabels.push(keyStr);
            timelineData.push(groups[keyStr] || 0.0);
            
            curWk++;
            if (curWk > 53) { // rough approximation
                curWk = 1;
                curYr++;
            }
        }
    }

    charts.spend = new Chart(canvas, {
        type: 'line',
        data: {
            labels: timelineLabels,
            datasets: [{
                label: 'Spend ($)',
                data: timelineData,
                borderColor: '#0f766e',
                backgroundColor: 'rgba(15, 118, 110, 0.1)',
                borderWidth: 2,
                fill: true,
                tension: 0.15
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: { callback: value => `$${value}` }
                }
            }
        }
    });
}

function renderCategoryChart() {
    const canvas = document.getElementById('categoryChart');
    if (charts.category) charts.category.destroy();
    
    const categories = {};
    receiptItems.forEach(item => {
        if (item.category) {
            categories[item.category] = (categories[item.category] || 0) + item.price;
        }
    });
    
    // Sort categories by spend descending
    const sortedCats = Object.entries(categories)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8); // Top 8
        
    charts.category = new Chart(canvas, {
        type: 'doughnut',
        data: {
            labels: sortedCats.map(c => c[0]),
            datasets: [{
                data: sortedCats.map(c => c[1]),
                backgroundColor: [
                    '#0f766e', '#0d9488', '#14b8a6', '#2dd4bf', 
                    '#5eead4', '#99f6e4', '#ccfbf1', '#f0fdfa'
                ]
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'right' }
            }
        }
    });
}

function renderRegularsTable() {
    const tableBody = document.getElementById('regulars-table-body');
    tableBody.innerHTML = '';
    
    // Group and count
    const freqs = {};
    const lastPrice = {};
    
    receiptItems.forEach(item => {
        const desc = item.description;
        freqs[desc] = (freqs[desc] || 0) + 1;
        lastPrice[desc] = item.unit_price; // Will keep the latest chronologically because receiptItems is sorted ascending
    });
    
    const sorted = Object.entries(freqs)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10);
        
    if (sorted.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="3" class="px-4 py-8 text-center text-gray-400">No purchase history.</td></tr>';
        return;
    }
    
    sorted.forEach(([desc, count]) => {
        const tr = document.createElement('tr');
        tr.className = 'cursor-pointer hover:bg-teal-50';
        tr.onclick = () => {
            switchTab('search');
            document.getElementById('search-input').value = desc;
            executeSearch();
            selectSingleItemRow(desc);
        };
        
        tr.innerHTML = `
            <td class="px-4 py-3 font-medium text-gray-900">${desc}</td>
            <td class="px-4 py-3 text-center text-gray-600 font-semibold">${count}</td>
            <td class="px-4 py-3 text-right font-mono text-gray-600">$${lastPrice[desc].toFixed(2)}</td>
        `;
        tableBody.appendChild(tr);
    });
}

// ==========================================
// 2. SEARCH & FILTER TAB
// ==========================================
function handleSearchKeyUp(event) {
    if (event.key === 'Enter') {
        executeSearch();
    }
}

function executeSearch() {
    const query = document.getElementById('search-input').value.toLowerCase().trim();
    currentSearchTerm = query;
    if (!query) return;
    
    // Group unique descriptions matching the query
    const groups = {};
    receiptItems.forEach(item => {
        const desc = item.description;
        if (desc.toLowerCase().includes(query)) {
            if (!groups[desc]) {
                groups[desc] = {
                    description: desc,
                    count: 0,
                    qtySum: 0,
                    dates: [],
                    prices: []
                };
            }
            groups[desc].count++;
            groups[desc].qtySum += item.quantity;
            if (item.date) groups[desc].dates.push(new Date(item.date));
            groups[desc].prices.push(item.unit_price);
        }
    });
    
    const results = Object.values(groups).sort((a, b) => b.count - a.count);
    renderSearchResultsTable(results);
    
    // Reset selections and aggregate charts
    selectedDescriptions.clear();
    updateAggregateStats();
    
    document.getElementById('search-controls').classList.remove('hidden');
    document.getElementById('search-results-count').innerText = results.length;
}

function renderSearchResultsTable(results) {
    const tableBody = document.getElementById('search-table-body');
    tableBody.innerHTML = '';
    
    if (results.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="6" class="px-4 py-8 text-center text-gray-400">No items found matching the query.</td></tr>';
        return;
    }
    
    results.forEach(group => {
        const tr = document.createElement('tr');
        tr.id = `search-row-${btoa(encodeURIComponent(group.description))}`;
        tr.className = 'cursor-pointer transition duration-75 hover:bg-teal-50/30';
        
        // Calculate ranges
        const minDate = new Date(Math.min(...group.dates)).toISOString().split('T')[0];
        const maxDate = new Date(Math.max(...group.dates)).toISOString().split('T')[0];
        const minPrice = Math.min(...group.prices);
        const maxPrice = Math.max(...group.prices);
        
        const dateRangeStr = minDate === maxDate ? minDate : `${minDate} to ${maxDate}`;
        const priceRangeStr = minPrice === maxPrice 
            ? `$${minPrice.toFixed(2)}` 
            : `$${minPrice.toFixed(2)} - $${maxPrice.toFixed(2)}`;
            
        // Checkbox state
        const isChecked = selectedDescriptions.has(group.description);
        
        tr.innerHTML = `
            <td class="px-4 py-3 text-center" onclick="event.stopPropagation()">
                <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="toggleItemSelection('${group.description.replace(/'/g, "\\'")}', this.checked)" class="rounded text-teal-600 focus:ring-teal-500 h-4 w-4">
            </td>
            <td class="px-4 py-3 font-semibold text-gray-900" onclick="selectSingleItemRow('${group.description.replace(/'/g, "\\'")}')">${group.description}</td>
            <td class="px-4 py-3 text-center text-gray-600" onclick="selectSingleItemRow('${group.description.replace(/'/g, "\\'")}')">${group.count}</td>
            <td class="px-4 py-3 text-center text-gray-600 font-mono" onclick="selectSingleItemRow('${group.description.replace(/'/g, "\\'")}')">${group.qtySum.toFixed(1)}</td>
            <td class="px-4 py-3 text-center text-gray-500 text-xs" onclick="selectSingleItemRow('${group.description.replace(/'/g, "\\'")}')">${dateRangeStr}</td>
            <td class="px-4 py-3 text-right font-mono text-gray-600" onclick="selectSingleItemRow('${group.description.replace(/'/g, "\\'")}')">${priceRangeStr}</td>
        `;
        tableBody.appendChild(tr);
    });
}

function selectAllSearch(select) {
    const checkboxes = document.querySelectorAll('#search-table-body input[type="checkbox"]');
    checkboxes.forEach(cb => {
        cb.checked = select;
    });
    
    // Update state
    const rows = document.querySelectorAll('#search-table-body tr');
    rows.forEach(row => {
        const descCell = row.cells[1];
        if (descCell) {
            const desc = descCell.innerText;
            if (select) {
                selectedDescriptions.add(desc);
            } else {
                selectedDescriptions.delete(desc);
            }
        }
    });
    
    updateAggregateStats();
}

function toggleItemSelection(description, isChecked) {
    if (isChecked) {
        selectedDescriptions.add(description);
    } else {
        selectedDescriptions.delete(description);
    }
    updateAggregateStats();
}

// Single Item price timeline click
function selectSingleItemRow(description) {
    // Highlight row in UI
    document.querySelectorAll('#search-table-body tr').forEach(r => r.classList.remove('bg-teal-100/30'));
    const rowId = `search-row-${btoa(encodeURIComponent(description))}`;
    const row = document.getElementById(rowId);
    if (row) {
        row.classList.add('bg-teal-100/30');
    }
    
    document.getElementById('single-item-title').innerText = description;
    
    // Load chart data
    const matched = receiptItems.filter(it => it.description === description);
    
    const chartContainer = document.getElementById('single-item-chart-container');
    chartContainer.classList.remove('hidden');
    
    const canvas = document.getElementById('singleItemChart');
    if (charts.singleItem) charts.singleItem.destroy();
    
    // Sort chronologically
    matched.sort((a, b) => new Date(a.date) - new Date(b.date));
    
    charts.singleItem = new Chart(canvas, {
        type: 'line',
        data: {
            labels: matched.map(m => m.date),
            datasets: [
                {
                    label: 'Unit Price ($)',
                    data: matched.map(m => m.unit_price),
                    borderColor: '#b45309',
                    backgroundColor: '#f59e0b',
                    pointRadius: 4,
                    borderWidth: 2,
                    yAxisID: 'y'
                },
                {
                    label: 'Qty Bought',
                    data: matched.map(m => m.quantity),
                    borderColor: '#6b7280',
                    backgroundColor: 'rgba(107, 114, 128, 0.2)',
                    type: 'bar',
                    yAxisID: 'y1',
                    barThickness: 6
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    type: 'linear',
                    display: true,
                    position: 'left',
                    ticks: { callback: v => `$${v}` },
                    title: { display: true, text: 'Price ($)' }
                },
                y1: {
                    type: 'linear',
                    display: true,
                    position: 'right',
                    grid: { drawOnChartArea: false },
                    title: { display: true, text: 'Quantity' },
                    ticks: { stepSize: 1 }
                }
            }
        }
    });
}

// Update Aggregated Selection analysis
function updateAggregateStats() {
    const count = selectedDescriptions.size;
    document.getElementById('agg-badge').innerText = `${count} Selected`;
    
    const statsContainer = document.getElementById('agg-stats');
    const chartContainer = document.getElementById('agg-chart-container');
    const descText = document.getElementById('agg-description');
    
    const purchasesContainer = document.getElementById('selected-purchases-container');
    
    if (count === 0) {
        statsContainer.classList.add('hidden');
        chartContainer.classList.add('hidden');
        purchasesContainer.classList.add('hidden');
        descText.classList.remove('hidden');
        if (charts.agg) charts.agg.destroy();
        return;
    }
    
    descText.classList.add('hidden');
    statsContainer.classList.remove('hidden');
    chartContainer.classList.remove('hidden');
    purchasesContainer.classList.remove('hidden');
    
    // Gather matching items
    const matched = receiptItems.filter(it => selectedDescriptions.has(it.description));
    
    const totalSpend = matched.reduce((sum, it) => sum + it.price, 0);
    const avgPrice = matched.length > 0 ? (matched.reduce((sum, it) => sum + it.unit_price, 0) / matched.length) : 0;
    
    document.getElementById('agg-total-spend').innerText = `$${totalSpend.toFixed(2)}`;
    document.getElementById('agg-avg-price').innerText = `$${avgPrice.toFixed(2)}`;
    
    // Render individual purchase records
    const purchasesBody = document.getElementById('purchases-table-body');
    purchasesBody.innerHTML = '';
    
    // Sort matched items by date descending (most recent first)
    const sortedMatched = [...matched].sort((a, b) => new Date(b.date) - new Date(a.date));
    
    document.getElementById('purchase-records-count').innerText = `${sortedMatched.length} Records`;
    
    if (sortedMatched.length === 0) {
        purchasesBody.innerHTML = `
            <tr>
                <td colspan="7" class="px-4 py-8 text-center text-gray-400">No purchase records found for the selected items.</td>
            </tr>
        `;
    } else {
        sortedMatched.forEach(item => {
            const tr = document.createElement('tr');
            tr.className = 'hover:bg-gray-50';
            tr.innerHTML = `
                <td class="px-4 py-2 whitespace-nowrap text-gray-600 font-mono">${item.date || 'N/A'}</td>
                <td class="px-4 py-2 font-medium text-gray-800">${item.description}</td>
                <td class="px-4 py-2 text-gray-600">${item.location || 'N/A'}</td>
                <td class="px-4 py-2 text-center text-gray-700">${item.quantity || 1}</td>
                <td class="px-4 py-2 text-center text-gray-500">${item.unit || 'each'}</td>
                <td class="px-4 py-2 text-right text-gray-700 font-mono">$${(item.unit_price || 0).toFixed(2)}</td>
                <td class="px-4 py-2 text-right text-teal-700 font-bold font-mono">$${(item.price || 0).toFixed(2)}</td>
            `;
            purchasesBody.appendChild(tr);
        });
    }
    
    // Group spend by date to show timeline of this combined cohort
    const dateSpends = {};
    matched.forEach(it => {
        if (it.date) {
            dateSpends[it.date] = (dateSpends[it.date] || 0) + it.price;
        }
    });
    
    // Sort dates
    const sortedDates = Object.keys(dateSpends).sort();
    
    const canvas = document.getElementById('aggChart');
    if (charts.agg) charts.agg.destroy();
    
    charts.agg = new Chart(canvas, {
        type: 'bar',
        data: {
            labels: sortedDates,
            datasets: [{
                label: 'Combined Spend ($)',
                data: sortedDates.map(d => dateSpends[d]),
                backgroundColor: '#0d9488',
                borderRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: { callback: v => `$${v}` }
                }
            }
        }
    });
}

// ==========================================
// 3. COOCCURRENCE / INSIGHTS
// ==========================================
function runCooccurrenceAnalysis() {
    const tableBody = document.getElementById('insights-table-body');
    tableBody.innerHTML = '';
    
    if (!receiptItems || receiptItems.length === 0) return;
    
    const minSupport = parseInt(document.getElementById('min-support').value, 10);
    const minConfidence = parseInt(document.getElementById('min-confidence').value, 10) / 100.0;
    
    // Group items by transaction_id
    const transactions = {};
    const itemFreq = {};
    let totalTransactions = 0;
    
    receiptItems.forEach(item => {
        const txId = item.transaction_id || item.date;
        if (!transactions[txId]) {
            transactions[txId] = new Set();
        }
        transactions[txId].add(item.description);
    });
    
    totalTransactions = Object.keys(transactions).length;
    
    // Count frequencies of single items
    Object.values(transactions).forEach(itemSet => {
        itemSet.forEach(item => {
            itemFreq[item] = (itemFreq[item] || 0) + 1;
        });
    });
    
    // Count pair frequencies
    const pairFreq = {};
    Object.values(transactions).forEach(itemSet => {
        const items = Array.from(itemSet);
        for (let i = 0; i < items.length; i++) {
            for (let j = i + 1; j < items.length; j++) {
                const a = items[i];
                const b = items[j];
                // sort key to count bi-direction co-occurrences
                const key = a < b ? `${a}|||${b}` : `${b}|||${a}`;
                pairFreq[key] = (pairFreq[key] || 0) + 1;
            }
        }
    });
    
    // Generate rules
    const rules = [];
    Object.entries(pairFreq).forEach(([key, count]) => {
        // Count represents support (co-occurrence frequency)
        if (count < minSupport) return;
        
        const [a, b] = key.split('|||');
        
        // Calculate Support ratio
        const support = count;
        
        // Rule A -> B
        // Confidence = P(B|A) = count(A & B) / count(A)
        const confA = count / itemFreq[a];
        // Lift = P(A & B) / (P(A) * P(B)) = (count(A & B)/T) / ((count(A)/T) * (count(B)/T))
        const lift = (count / totalTransactions) / ((itemFreq[a] / totalTransactions) * (itemFreq[b] / totalTransactions));
        
        if (confA >= minConfidence) {
            rules.push({
                itemA: a,
                itemB: b,
                confidence: confA,
                support: support,
                lift: lift
            });
        }
        
        // Rule B -> A
        const confB = count / itemFreq[b];
        if (confB >= minConfidence) {
            rules.push({
                itemA: b,
                itemB: a,
                confidence: confB,
                support: support,
                lift: lift
            });
        }
    });
    
    // Sort rules by lift descending, then confidence descending
    rules.sort((x, y) => y.lift - x.lift || y.confidence - x.confidence);
    
    if (rules.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="6" class="px-6 py-12 text-center text-gray-400">No co-occurrence patterns match your filter. Try lowering the thresholds.</td></tr>';
        return;
    }
    
    rules.forEach(rule => {
        const tr = document.createElement('tr');
        tr.className = 'hover:bg-teal-50/10';
        tr.innerHTML = `
            <td class="px-6 py-4 font-semibold text-teal-800">${rule.itemA}</td>
            <td class="px-6 py-4 text-center font-bold text-gray-400">&rarr;</td>
            <td class="px-6 py-4 font-semibold text-gray-900">${rule.itemB}</td>
            <td class="px-6 py-4 text-center font-mono">
                <div class="flex items-center justify-center space-x-2">
                    <span class="font-bold text-teal-700">${(rule.confidence * 100).toFixed(0)}%</span>
                    <span class="text-3xs text-gray-400">probability</span>
                </div>
            </td>
            <td class="px-6 py-4 text-center font-semibold text-gray-600 font-mono">${rule.support} trips</td>
            <td class="px-6 py-4 text-center">
                <span class="px-2 py-1 rounded text-xs font-bold ${rule.lift > 2.0 ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-700'}">
                    ${rule.lift.toFixed(2)}x
                </span>
            </td>
        `;
        tableBody.appendChild(tr);
    });
}

// ==========================================
// 4. SETTINGS / DATA SCRAPER
// ==========================================
let scrapePollInterval = null;

function updateFilesList(files) {
    const list = document.getElementById('raw-files-list');
    list.innerHTML = '';
    
    if (!files || files.length === 0) {
        list.innerHTML = '<li class="p-2 text-center text-gray-400">No files in data/raw.</li>';
        return;
    }
    
    files.forEach(f => {
        const li = document.createElement('li');
        li.className = 'p-2 flex justify-between items-center hover:bg-gray-50';
        const dateStr = new Date(f.mtime * 1000).toLocaleString();
        const sizeKb = (f.size / 1024).toFixed(0);
        
        li.innerHTML = `
            <span class="font-medium text-gray-700 font-mono truncate max-w-xs" title="${f.name}">${f.name}</span>
            <span class="text-3xs text-gray-400 font-mono">${sizeKb} KB - ${dateStr}</span>
        `;
        list.appendChild(li);
    });
}

function updateScraperStatusUI(status) {
    const btn = document.getElementById('btn-start-scrape');
    const statusText = document.getElementById('scraper-status-text');
    const progressContainer = document.getElementById('scraper-progress-container');
    const progressBar = document.getElementById('scraper-progress-bar');
    const progressDetails = document.getElementById('scraper-details');
    const progressPercent = document.getElementById('scraper-percent');
    
    if (status.running) {
        scrapeBadge.classList.remove('hidden');
        scrapeBadge.classList.add('bg-teal-500', 'active-pulse');
        btn.disabled = true;
        btn.classList.add('opacity-50', 'cursor-not-allowed');
        
        statusText.innerText = "Scraping...";
        progressContainer.classList.remove('hidden');
        progressDetails.innerText = status.progress || "Scraping receipts...";
        
        const pct = status.total > 0 ? Math.round((status.current / status.total) * 100) : 0;
        progressBar.style.width = `${pct}%`;
        progressPercent.innerText = `${pct}%`;
        
        // Start polling if not already
        if (!scrapePollInterval) {
            scrapePollInterval = setInterval(pollScrapeStatus, 1500);
        }
    } else {
        scrapeBadge.classList.add('hidden');
        btn.disabled = false;
        btn.classList.remove('opacity-50', 'cursor-not-allowed');
        
        if (status.error) {
            statusText.innerHTML = `<span class="text-red-600 font-bold">Error: ${status.error}</span>`;
            progressContainer.classList.add('hidden');
        } else {
            statusText.innerText = status.progress || "Idle";
            if (status.progress.includes("complete")) {
                progressContainer.classList.add('hidden');
            }
        }
        
        if (scrapePollInterval) {
            clearInterval(scrapePollInterval);
            scrapePollInterval = null;
            // Reload raw file lists
            fetch('/api/status')
                .then(r => r.json())
                .then(st => updateFilesList(st.raw_files));
        }
    }
}

async function startScrape() {
    let accessToken = document.getElementById('access-token').value.trim();
    const clientId = document.getElementById('client-id').value.trim();
    
    if (!clientId) {
        alert("Please enter the Everyday Rewards Client ID first!");
        return;
    }
    if (!accessToken) {
        alert("Please enter the Everyday Rewards access token (Authorization header value) first!");
        return;
    }
    
    // Clean header Bearer text prefix if present
    if (accessToken.toLowerCase().startsWith('bearer ')) {
        accessToken = accessToken.substring(7).trim();
    }
    
    // Save to localStorage
    localStorage.setItem('ww_client_id', clientId);
    localStorage.setItem('ww_access_token', accessToken);
    
    showLoading("Initiating scraper thread...");
    try {
        const response = await fetch('/api/scrape', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: clientId,
                access_token: accessToken
            })
        });
        
        const res = await response.json();
        hideLoading();
        
        if (res.error) {
            alert(`Error: ${res.error}`);
        } else {
            // Started successfully
            pollScrapeStatus();
        }
    } catch (e) {
        hideLoading();
        alert("Scrape failed: network error.");
    }
}

async function pollScrapeStatus() {
    try {
        const response = await fetch('/api/scrape/status');
        const status = await response.json();
        updateScraperStatusUI(status);
    } catch (e) {
        console.error("Error polling scrape status:", e);
    }
}

async function importLocalZip() {
    showLoading("Extracting /tmp/ww.zip on host...");
    try {
        const response = await fetch('/api/import_local_zip', { method: 'POST' });
        const res = await response.json();
        hideLoading();
        
        if (res.error) {
            alert(`Import failed: ${res.error}`);
        } else {
            alert(`Successfully imported ${res.files_imported.length} raw files from /tmp/ww.zip!`);
            // Refresh file list
            const stRes = await fetch('/api/status');
            const status = await stRes.json();
            updateFilesList(status.raw_files);
        }
    } catch (e) {
        hideLoading();
        alert("Zip import failed: network error.");
    }
}

async function parseRawFiles() {
    showLoading("Parsing raw logs and saving standardised processed.json...");
    try {
        const response = await fetch('/api/process', { method: 'POST' });
        const res = await response.json();
        hideLoading();
        
        if (res.error) {
            alert(`Parsing failed: ${res.error}`);
        } else {
            alert(`Success! Parsed and standardised ${res.total_items} item records. Reloading dashboard.`);
            await loadProcessedData();
            switchTab('dashboard');
        }
    } catch (e) {
        hideLoading();
        alert("Parsing failed: network error.");
    }
}
