// Register Chart.js zoom plugin globally if loaded
if (typeof Chart !== 'undefined') {
    const zoomPlugin = window.ChartZoom || window.ChartjsPluginZoom;
    if (zoomPlugin) {
        Chart.register(zoomPlugin);
    }
}

// Application state
let receiptItems = [];
let charts = {};
let selectedDescriptions = new Set();
let currentSpendChartTimeframe = 'month';
let activeTab = 'dashboard';
let currentSearchTerm = '';
let sizeOverrides = {};
let renderedOverrideDescriptions = new Set();
let currentSearchResults = [];
let activeSearchCategory = null;
let onlyShowSelected = false;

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
            alert("Welcome! No processed data found. Please upload your .json export files in the 'Import existing exports' section, or enter credentials and click 'Start Fetching Receipts'. After raw files are ready, click 'Parse & Standardise'.");
        }
    } catch (e) {
        console.error(e);
        hideLoading();
        alert("Error connecting to server. Please ensure python server.py is running on localhost:8005.");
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
        executeSearch();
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
function renderDashboard(startDate, endDate, fromZoom = false) {
    if (!receiptItems || receiptItems.length === 0) return;
    
    // Sort items by date ascending
    receiptItems.sort((a, b) => new Date(a.date) - new Date(b.date));
    
    const startMs = startDate ? new Date(startDate).getTime() : null;
    const endMs = endDate ? new Date(endDate).getTime() : null;
    
    const filteredItems = receiptItems.filter(item => {
        if (!item.date) return false;
        if (startMs || endMs) {
            const itemTime = new Date(item.date).getTime();
            if (startMs && itemTime < startMs) return false;
            if (endMs && itemTime > endMs) return false;
        }
        return true;
    });

    if (filteredItems.length === 0) {
        document.getElementById('stat-total-spend').innerText = "$0.00";
        document.getElementById('stat-date-range').innerText = "No records in range";
        document.getElementById('stat-total-items').innerText = "0";
        document.getElementById('stat-average-basket').innerText = "Average $0.00 / trip";
        document.getElementById('stat-trips-count').innerText = "0";
        document.getElementById('stat-frequency').innerText = "No trips recorded";
        document.getElementById('stat-pct-online').innerText = "0%";
        document.getElementById('stat-pct-instore').innerText = "0%";
        document.getElementById('stat-primary-location').innerText = "Main: None ($0)";
        return;
    }
    
    // Stats calculation
    const totalSpend = filteredItems.reduce((sum, item) => sum + item.price, 0);
    const totalItemsCount = filteredItems.reduce((sum, item) => sum + item.quantity, 0);
    
    // Get unique trips
    const trips = {};
    filteredItems.forEach(item => {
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
    const firstDateStr = filteredItems[0].date;
    const lastDateStr = filteredItems[filteredItems.length - 1].date;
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
    const onlineSpend = filteredItems.filter(it => it.is_online).reduce((sum, it) => sum + it.price, 0);
    const instoreSpend = totalSpend - onlineSpend;
    const onlinePct = totalSpend > 0 ? (onlineSpend / totalSpend) * 100 : 0;
    const instorePct = totalSpend > 0 ? (instoreSpend / totalSpend) * 100 : 0;
    document.getElementById('stat-pct-online').innerText = `${onlinePct.toFixed(0)}%`;
    document.getElementById('stat-pct-instore').innerText = `${instorePct.toFixed(0)}%`;
    
    // Primary Location
    const locations = {};
    filteredItems.forEach(it => {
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
    if (!fromZoom) {
        renderSpendChart();
    }
    renderCategoryChart(startDate, endDate);
    renderRegularsTable(startDate, endDate);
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
    const day = d.getDay();
    const diff = d.getDate() - day + (day === 0 ? -6 : 1);
    const monday = new Date(d.setDate(diff));
    const y = monday.getFullYear();
    const m = (monday.getMonth() + 1).toString().padStart(2, '0');
    const r = monday.getDate().toString().padStart(2, '0');
    return `${y}-${m}-${r}`;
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
        let currentDate = new Date(sortedKeys[0]);
        const endDate = new Date(sortedKeys[sortedKeys.length - 1]);
        
        while (currentDate <= endDate) {
            const y = currentDate.getFullYear();
            const m = (currentDate.getMonth() + 1).toString().padStart(2, '0');
            const r = currentDate.getDate().toString().padStart(2, '0');
            const keyStr = `${y}-${m}-${r}`;
            
            timelineLabels.push(keyStr);
            timelineData.push(groups[keyStr] || 0.0);
            
            currentDate.setDate(currentDate.getDate() + 7);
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
                legend: { display: false },
                zoom: {
                    pan: {
                        enabled: false
                    },
                    zoom: {
                        drag: {
                            enabled: true,
                            backgroundColor: 'rgba(15, 118, 110, 0.15)',
                            borderColor: '#0f766e',
                            borderWidth: 1
                        },
                        mode: 'x',
                        onZoomComplete: ({chart}) => handleSpendChartRangeChange(chart)
                    }
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: { callback: value => `$${value}` }
                }
            }
        }
    });
    
    canvas.ondblclick = resetSpendChartZoom;
}

function labelToDateRange(label, timeframe) {
    if (timeframe === 'month') {
        const [year, month] = label.split('-').map(Number);
        const startDate = new Date(year, month - 1, 1, 0, 0, 0, 0);
        const endDate = new Date(year, month, 0, 23, 59, 59, 999);
        return { startDate, endDate };
    } else {
        const startDate = new Date(label);
        startDate.setHours(0, 0, 0, 0);
        
        const endDate = new Date(startDate.getTime());
        endDate.setDate(endDate.getDate() + 6);
        endDate.setHours(23, 59, 59, 999);
        
        return { startDate, endDate };
    }
}

function handleSpendChartRangeChange(chart) {
    if (!chart || !chart.scales || !chart.scales.x) return;
    const minIndex = Math.max(0, Math.floor(chart.scales.x.min));
    const maxIndex = Math.min(chart.data.labels.length - 1, Math.ceil(chart.scales.x.max));
    
    if (minIndex > maxIndex) return;
    
    const startLabel = chart.data.labels[minIndex];
    const endLabel = chart.data.labels[maxIndex];
    
    if (!startLabel || !endLabel) return;
    
    const startRange = labelToDateRange(startLabel, currentSpendChartTimeframe);
    const endRange = labelToDateRange(endLabel, currentSpendChartTimeframe);
    
    renderDashboard(startRange.startDate, endRange.endDate, true);
}

function resetSpendChartZoom() {
    if (charts.spend) {
        charts.spend.resetZoom();
        renderDashboard();
    }
}

function renderCategoryChart(startDate, endDate) {
    const canvas = document.getElementById('categoryChart');
    if (charts.category) charts.category.destroy();
    
    const categories = {};
    const startMs = startDate ? startDate.getTime() : null;
    const endMs = endDate ? endDate.getTime() : null;
    
    receiptItems.forEach(item => {
        if (!item.category) return;
        if (startMs || endMs) {
            if (!item.date) return;
            const itemTime = new Date(item.date).getTime();
            if (startMs && itemTime < startMs) return;
            if (endMs && itemTime > endMs) return;
        }
        categories[item.category] = (categories[item.category] || 0) + item.price;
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

function renderRegularsTable(startDate, endDate) {
    const tableBody = document.getElementById('regulars-table-body');
    tableBody.innerHTML = '';
    
    if (!receiptItems || receiptItems.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="3" class="px-4 py-8 text-center text-gray-400">No purchase history.</td></tr>';
        return;
    }
    
    const startMs = startDate ? startDate.getTime() : null;
    const endMs = endDate ? endDate.getTime() : null;
    
    const filteredItems = receiptItems.filter(item => {
        if (!item.date) return false;
        if (startMs || endMs) {
            const itemTime = new Date(item.date).getTime();
            if (startMs && itemTime < startMs) return false;
            if (endMs && itemTime > endMs) return false;
        }
        return true;
    });
    
    // Group and count
    const freqs = {};
    const lastPrice = {};
    
    filteredItems.forEach(item => {
        const desc = item.description;
        freqs[desc] = (freqs[desc] || 0) + 1;
        lastPrice[desc] = item.unit_price; // Will keep the latest chronologically because receiptItems is sorted ascending
    });
    
    const sorted = Object.entries(freqs)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10);
        
    if (sorted.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="3" class="px-4 py-8 text-center text-gray-400">No purchase history in this window.</td></tr>';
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
    
    // Group unique descriptions matching the query
    const groups = {};
    receiptItems.forEach(item => {
        const desc = item.description;
        if (desc.toLowerCase().includes(query)) {
            if (!groups[desc]) {
                groups[desc] = {
                    description: desc,
                    category: item.category || 'Other / General',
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
    
    currentSearchResults = Object.values(groups).sort((a, b) => b.count - a.count);
    activeSearchCategory = null;
    
    buildCategoryFilters(currentSearchResults);
    renderSearchResultsTable();
    
    // Reset aggregate charts but keep selection
    updateAggregateStats();
    
    document.getElementById('search-controls').classList.remove('hidden');
}

function renderSearchResultsTable() {
    const tableBody = document.getElementById('search-table-body');
    tableBody.innerHTML = '';
    
    const results = currentSearchResults;
    
    if (results.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="6" class="px-4 py-8 text-center text-gray-400">No items found matching the query.</td></tr>';
        document.getElementById('search-results-count').innerText = '0';
        return;
    }
    
    // Filter results based on active category
    let filteredResults = activeSearchCategory 
        ? results.filter(item => (item.category || 'Other / General') === activeSearchCategory)
        : results;
        
    // Filter to only show selected if toggle is active
    if (onlyShowSelected) {
        filteredResults = filteredResults.filter(item => selectedDescriptions.has(item.description));
    }
        
    // Update results count display
    const countSpan = document.getElementById('search-results-count');
    if (activeSearchCategory) {
        countSpan.innerText = `Showing ${filteredResults.length} of ${results.length}`;
    } else {
        countSpan.innerText = results.length;
    }
    
    if (filteredResults.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="6" class="px-4 py-8 text-center text-gray-400">No items found in this category.</td></tr>';
        return;
    }
    
    filteredResults.forEach(group => {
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

function buildCategoryFilters(results) {
    const counts = {};
    let total = results.length;
    
    results.forEach(item => {
        const cat = item.category || 'Other / General';
        counts[cat] = (counts[cat] || 0) + 1;
    });
    
    const sortedCats = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    
    const container = document.getElementById('search-category-filters');
    container.innerHTML = '';
    
    if (total === 0) {
        container.classList.add('hidden');
        return;
    }
    container.classList.remove('hidden');
    
    // Create 'All' pill
    const allBtn = createCategoryPill('All', total, true);
    container.appendChild(allBtn);
    
    sortedCats.forEach(([cat, count]) => {
        const btn = createCategoryPill(cat, count, false);
        container.appendChild(btn);
    });
}

function createCategoryPill(category, count, isActive) {
    const btn = document.createElement('button');
    btn.className = `px-2 py-0.5 rounded-full border text-xs transition duration-150 ` +
        (isActive 
            ? 'bg-teal-50 border-teal-500 text-teal-700 font-semibold' 
            : 'bg-white border-gray-300 text-gray-600 hover:bg-gray-50');
    btn.innerText = `${category} (${count})`;
    btn.onclick = () => setSearchCategory(category === 'All' ? null : category);
    return btn;
}

function setSearchCategory(category) {
    activeSearchCategory = category;
    
    // Update the active styling of the pills
    const container = document.getElementById('search-category-filters');
    const buttons = container.querySelectorAll('button');
    
    buttons.forEach(btn => {
        const text = btn.innerText;
        const parenIndex = text.lastIndexOf(' (');
        const catName = parenIndex !== -1 ? text.substring(0, parenIndex) : text;
        
        const isPillActive = (category === null && catName === 'All') || (category !== null && catName === category);
        
        if (isPillActive) {
            btn.className = 'px-2 py-0.5 rounded-full border text-xs transition duration-150 bg-teal-50 border-teal-500 text-teal-700 font-semibold';
        } else {
            btn.className = 'px-2 py-0.5 rounded-full border text-xs transition duration-150 bg-white border-gray-300 text-gray-600 hover:bg-gray-50';
        }
    });
    
    renderSearchResultsTable();
}

function selectAllSearch(select) {
    const checkboxes = document.querySelectorAll('#search-table-body input[type="checkbox"]');
    checkboxes.forEach(cb => {
        cb.checked = select;
    });
    
    // Update state
    const rows = document.querySelectorAll('#search-table-body tr');
    rows.forEach(row => {
        const checkbox = row.querySelector('input[type="checkbox"]');
        if (!checkbox) return; // Skip rows without a checkbox (e.g. empty states)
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
    
    if (onlyShowSelected) {
        renderSearchResultsTable();
    }
}

function toggleOnlyShowSelected(checked) {
    onlyShowSelected = checked;
    renderSearchResultsTable();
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
            plugins: {
                zoom: {
                    pan: {
                        enabled: true,
                        mode: 'x'
                    },
                    zoom: {
                        wheel: {
                            enabled: true,
                            speed: 0.01
                        },
                        pinch: {
                            enabled: true
                        },
                        mode: 'x'
                    }
                }
            },
            scales: {
                y: {
                    type: 'linear',
                    display: true,
                    position: 'left',
                    beginAtZero: true,
                    ticks: { callback: v => `$${v}` },
                    title: { display: true, text: 'Price ($)' }
                },
                y1: {
                    type: 'linear',
                    display: true,
                    position: 'right',
                    beginAtZero: true,
                    grid: { drawOnChartArea: false },
                    title: { display: true, text: 'Quantity' },
                    ticks: { stepSize: 1 }
                }
            }
        }
    });
}

// Helper functions for dynamic aggregation
function getTimeKey(dateStr, timeAgg) {
    if (!dateStr) return 'Unknown';
    if (timeAgg === 'individual') {
        return dateStr;
    } else if (timeAgg === 'weekly') {
        return getYearWeekKey(dateStr);
    } else if (timeAgg === 'monthly') {
        return getYearMonthKey(dateStr);
    } else if (timeAgg === 'yearly') {
        return dateStr.substring(0, 4);
    } else if (timeAgg === 'full') {
        return 'Full Period';
    }
    return dateStr;
}

function getDatasetColor(index, total) {
    const presetColors = [
        '#0f766e', '#b45309', '#0284c7', '#7c3aed', '#db2777', 
        '#ea580c', '#16a34a', '#e11d48', '#4f46e5', '#ca8a04'
    ];
    if (index < presetColors.length) {
        return presetColors[index];
    }
    const hue = (index * 360 / total) % 360;
    return `hsl(${hue}, 70%, 45%)`;
}

function getItemQtyAndUnit(item) {
    const qty = item.quantity || 1;
    let unit = item.std_size_unit;
    let value = item.std_size_value;
    
    // Check for override
    const override = sizeOverrides[item.description];
    if (override) {
        unit = override.std_size_unit;
        value = override.std_size_value;
    }
    
    const targetUnit = unit || 'count';
    const targetVal = (value !== null && value !== undefined) ? value : 1;
    
    if (targetUnit === 'ml') {
        return { qty: (qty * targetVal) / 1000.0, unit: 'L' };
    } else if (targetUnit === 'g') {
        return { qty: (qty * targetVal) / 1000.0, unit: 'kg' };
    } else {
        return { qty: qty * targetVal, unit: 'items' };
    }
}

// Update Aggregated Selection analysis
function updateAggregateStats() {
    const count = selectedDescriptions.size;
    document.getElementById('agg-badge').innerText = `${count} Selected`;
    
    const selCountSpan = document.getElementById('selected-items-count');
    if (selCountSpan) {
        selCountSpan.innerText = `${count} selected total`;
    }
    
    const statsContainer = document.getElementById('agg-stats');
    const controlsContainer = document.getElementById('agg-controls');
    const chartContainer = document.getElementById('agg-chart-container');
    const descText = document.getElementById('agg-description');
    const purchasesContainer = document.getElementById('selected-purchases-container');
    
    if (count === 0) {
        statsContainer.classList.add('hidden');
        controlsContainer.classList.add('hidden');
        chartContainer.classList.add('hidden');
        purchasesContainer.classList.add('hidden');
        descText.classList.remove('hidden');
        
        document.getElementById('size-overrides-section').classList.add('hidden');
        document.getElementById('pace-charts-grid').classList.add('hidden');
        
        if (charts.agg) charts.agg.destroy();
        if (charts.lifespan) charts.lifespan.destroy();
        if (charts.lifespanInterval) charts.lifespanInterval.destroy();
        return;
    }
    
    descText.classList.add('hidden');
    statsContainer.classList.remove('hidden');
    controlsContainer.classList.remove('hidden');
    chartContainer.classList.remove('hidden');
    purchasesContainer.classList.remove('hidden');
    
    // Render Size Overrides widget
    renderSizeOverridesWidget();
    
    // Gather matching items
    const matched = receiptItems.filter(it => selectedDescriptions.has(it.description));
    
    const totalSpend = matched.reduce((sum, it) => sum + it.price, 0);
    const avgPrice = matched.length > 0 ? (matched.reduce((sum, it) => sum + it.unit_price, 0) / matched.length) : 0;
    
    document.getElementById('agg-total-spend').innerText = `$${totalSpend.toFixed(2)}`;
    document.getElementById('agg-avg-price').innerText = `$${avgPrice.toFixed(2)}`;
    
    // Calculate total quantity/volume sums
    const sums = { ml: 0, g: 0, count: 0 };
    matched.forEach(item => {
        const qty = item.quantity || 1;
        
        let unit = item.std_size_unit;
        let value = item.std_size_value;
        
        // Check for override
        const override = sizeOverrides[item.description];
        if (override) {
            unit = override.std_size_unit;
            value = override.std_size_value;
        }
        
        const targetUnit = unit || 'count';
        const targetVal = (value !== null && value !== undefined) ? value : 1;
        
        sums[targetUnit] += qty * targetVal;
    });
    
    // Find min and max date among matched items
    const dates = matched.filter(it => it.date).map(it => new Date(it.date));
    let totalDays = 0;
    if (dates.length >= 2) {
        const minDate = new Date(Math.min(...dates));
        const maxDate = new Date(Math.max(...dates));
        totalDays = Math.max(1, Math.round((maxDate - minDate) / (1000 * 60 * 60 * 24)));
    }
    
    // Dynamic aggregation options
    const timeAgg = document.getElementById('agg-time').value;
    const chartType = document.getElementById('agg-type').value;
    const groupAgg = document.getElementById('agg-group').value;
    
    const multiplierInput = document.getElementById('lifespan-unit-multiplier');
    const multiplier = multiplierInput ? (parseFloat(multiplierInput.value) || 1.0) : 1.0;

    // Update stat cards
    document.getElementById('agg-total-qty').innerText = formatGroupTotal(sums);
    document.getElementById('agg-pace').innerText = formatPace(sums, totalDays, timeAgg);
    document.getElementById('agg-lifespan').innerText = formatLifespan(sums, totalDays, multiplier);
    
    // Render individual purchase records
    const purchasesBody = document.getElementById('purchases-table-body');
    purchasesBody.innerHTML = '';
    
    // Sort matched items by date descending (most recent first)
    const sortedMatched = [...matched].sort((a, b) => new Date(b.date) - new Date(a.date));
    
    document.getElementById('purchase-records-count').innerText = `${sortedMatched.length} Records`;
    
    if (sortedMatched.length === 0) {
        purchasesBody.innerHTML = `
            <tr>
                <td colspan="8" class="px-4 py-8 text-center text-gray-400">No purchase records found for the selected items.</td>
            </tr>
        `;
    } else {
        sortedMatched.forEach(item => {
            const tr = document.createElement('tr');
            tr.className = 'hover:bg-gray-50';
            const sizeStr = getItemSizeDisplay(item);
            tr.innerHTML = `
                <td class="px-4 py-2 whitespace-nowrap text-gray-600 font-mono">${item.date || 'N/A'}</td>
                <td class="px-4 py-2 font-medium text-gray-800">${item.description}</td>
                <td class="px-4 py-2 text-gray-600">${sizeStr}</td>
                <td class="px-4 py-2 text-gray-600">${item.location || 'N/A'}</td>
                <td class="px-4 py-2 text-center text-gray-700">${item.quantity || 1}</td>
                <td class="px-4 py-2 text-center text-gray-500">${item.unit || 'each'}</td>
                <td class="px-4 py-2 text-right text-gray-700 font-mono">$${(item.unit_price || 0).toFixed(2)}</td>
                <td class="px-4 py-2 text-right text-teal-700 font-bold font-mono">$${(item.price || 0).toFixed(2)}</td>
            `;
            purchasesBody.appendChild(tr);
        });
    }
    
    // Group and aggregate for chart
    const metric = document.getElementById('agg-metric').value;
    const timeKeysSet = new Set();
    let datasets = [];
    let sortedTimeKeys = [];

    if (metric === 'both') {
        const nestedData = {
            'Group Spend ($)': {},
            'Group Vol (L)': {},
            'Group Weight (kg)': {},
            'Group Count': {}
        };
        
        let hasVol = false;
        let hasWeight = false;
        let hasCount = false;
        
        matched.forEach(item => {
            const timeKey = getTimeKey(item.date, timeAgg);
            timeKeysSet.add(timeKey);
            
            // Spend
            nestedData['Group Spend ($)'][timeKey] = (nestedData['Group Spend ($)'][timeKey] || 0) + item.price;
            
            // Qty
            const qtyInfo = getItemQtyAndUnit(item);
            if (qtyInfo.unit === 'L') {
                nestedData['Group Vol (L)'][timeKey] = (nestedData['Group Vol (L)'][timeKey] || 0) + qtyInfo.qty;
                hasVol = true;
            } else if (qtyInfo.unit === 'kg') {
                nestedData['Group Weight (kg)'][timeKey] = (nestedData['Group Weight (kg)'][timeKey] || 0) + qtyInfo.qty;
                hasWeight = true;
            } else {
                nestedData['Group Count'][timeKey] = (nestedData['Group Count'][timeKey] || 0) + qtyInfo.qty;
                hasCount = true;
            }
        });
        
        sortedTimeKeys = Array.from(timeKeysSet).sort();
        
        // Always add Group Spend ($) dataset
        const spendData = sortedTimeKeys.map(timeKey => nestedData['Group Spend ($)'][timeKey] || 0);
        datasets.push({
            label: 'Group Spend ($)',
            data: spendData,
            borderColor: '#0d9488', // Teal
            backgroundColor: chartType === 'bar' ? '#0d9488' : '#0d948833',
            borderWidth: 2,
            fill: chartType === 'line' ? false : true,
            tension: 0.15,
            borderRadius: chartType === 'bar' ? 4 : 0,
            yAxisID: 'y'
        });
        
        // Add Qty datasets if present
        const qtyConfigs = [
            { key: 'Group Vol (L)', label: 'Group Vol (L)', color: '#3b82f6', active: hasVol }, // Blue
            { key: 'Group Weight (kg)', label: 'Group Weight (kg)', color: '#f59e0b', active: hasWeight }, // Amber
            { key: 'Group Count', label: 'Group Count', color: '#10b981', active: hasCount } // Emerald
        ];
        
        qtyConfigs.forEach(cfg => {
            if (cfg.active) {
                const data = sortedTimeKeys.map(timeKey => nestedData[cfg.key][timeKey] || 0);
                datasets.push({
                    label: cfg.label,
                    data: data,
                    borderColor: cfg.color,
                    backgroundColor: chartType === 'bar' ? cfg.color : cfg.color + '33',
                    borderWidth: 2,
                    fill: chartType === 'line' ? false : true,
                    tension: 0.15,
                    borderRadius: chartType === 'bar' ? 4 : 0,
                    yAxisID: 'y1'
                });
            }
        });
    } else {
        const breakdownKeysSet = new Set();
        const nestedData = {};
        const breakdownUnits = {};
        
        matched.forEach(item => {
            const timeKey = getTimeKey(item.date, timeAgg);
            const breakdownKey = groupAgg === 'description' 
                ? item.description 
                : (item.category || 'Other / General');
                
            timeKeysSet.add(timeKey);
            breakdownKeysSet.add(breakdownKey);
            
            if (!nestedData[breakdownKey]) {
                nestedData[breakdownKey] = {};
            }
            
            const qtyInfo = getItemQtyAndUnit(item);
            
            if (!breakdownUnits[breakdownKey]) {
                breakdownUnits[breakdownKey] = new Set();
            }
            breakdownUnits[breakdownKey].add(qtyInfo.unit);
            
            if (!nestedData[breakdownKey][timeKey]) {
                nestedData[breakdownKey][timeKey] = {
                    spend: 0,
                    qty: 0,
                    purchasedQty: 0
                };
            }
            
            nestedData[breakdownKey][timeKey].spend += item.price;
            nestedData[breakdownKey][timeKey].qty += qtyInfo.qty;
            nestedData[breakdownKey][timeKey].purchasedQty += (item.quantity || 1);
        });
        
        sortedTimeKeys = Array.from(timeKeysSet).sort();
        
        datasets = Array.from(breakdownKeysSet).map((breakdownKey, index) => {
            const color = getDatasetColor(index, breakdownKeysSet.size);
            const data = sortedTimeKeys.map(timeKey => {
                const entry = nestedData[breakdownKey][timeKey];
                if (!entry) return 0;
                if (metric === 'spend') {
                    return entry.spend;
                } else if (metric === 'qty') {
                    return entry.qty;
                } else if (metric === 'unit_price') {
                    return entry.qty > 0 ? (entry.spend / entry.qty) : 0;
                } else if (metric === 'package_size') {
                    return entry.purchasedQty > 0 ? (entry.qty / entry.purchasedQty) : 0;
                }
                return 0;
            });
            
            let label = breakdownKey;
            if (metric === 'qty' || metric === 'package_size') {
                const unitsStr = Array.from(breakdownUnits[breakdownKey]).join(', ');
                label = `${breakdownKey} (${unitsStr})`;
            } else if (metric === 'unit_price') {
                const unitsStr = Array.from(breakdownUnits[breakdownKey]).join(', ');
                label = `${breakdownKey} ($/${unitsStr})`;
            }
            
            return {
                label: label,
                data: data,
                borderColor: color,
                backgroundColor: chartType === 'bar' ? color : color + '33',
                borderWidth: 2,
                fill: chartType === 'line' ? false : true,
                tension: 0.15,
                borderRadius: chartType === 'bar' ? 4 : 0
            };
        });
    }
    
    const canvas = document.getElementById('aggChart');
    if (charts.agg) charts.agg.destroy();
    
    let scalesConfig = {};
    if (metric === 'both') {
        scalesConfig = {
            x: {
                stacked: chartType === 'bar'
            },
            y: {
                stacked: chartType === 'bar',
                beginAtZero: true,
                position: 'left',
                ticks: { callback: v => `$${v}` },
                title: { display: true, text: 'Spend ($)' }
            },
            y1: {
                beginAtZero: true,
                position: 'right',
                grid: { drawOnChartArea: false },
                title: { display: true, text: 'Quantity / Volume' }
            }
        };
    } else {
        let yTitle = 'Quantity';
        if (metric === 'spend') yTitle = 'Spend ($)';
        else if (metric === 'unit_price') yTitle = 'Unit Price ($/unit)';
        else if (metric === 'package_size') yTitle = 'Package Size';

        const isStacked = (metric === 'unit_price' || metric === 'package_size') ? false : (chartType === 'bar');

        scalesConfig = {
            x: {
                stacked: isStacked
            },
            y: {
                stacked: isStacked,
                beginAtZero: true,
                ticks: { 
                    callback: v => (metric === 'spend' || metric === 'unit_price') ? `$${v}` : v 
                },
                title: { 
                    display: true, 
                    text: yTitle
                }
            }
        };
    }

    charts.agg = new Chart(canvas, {
        type: chartType,
        data: {
            labels: sortedTimeKeys,
            datasets: datasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: { boxWidth: 12, font: { size: 10 } }
                },
                zoom: {
                    pan: {
                        enabled: true,
                        mode: 'x'
                    },
                    zoom: {
                        wheel: {
                            enabled: true,
                            speed: 0.01
                        },
                        pinch: {
                            enabled: true
                        },
                        mode: 'x'
                    }
                }
            },
            scales: scalesConfig
        }
    });
    
    // Calculate Unit Lifespan Consumption Chart
    // Sort matched items by date ascending
    const sortedAsc = [...matched].sort((a, b) => new Date(a.date) - new Date(b.date));
    
    // 1. Determine cohort type
    let cohortType = 'count';
    if (sums.ml > 0) {
        cohortType = 'ml';
    } else if (sums.g > 0) {
        cohortType = 'g';
    }
    
    // 2. Calculate Aj (standard quantities) per unique date for items matching cohort type
    const dateQuantities = {};
    sortedAsc.forEach(item => {
        if (!item.date) return;
        const d = item.date;
        
        let unit = item.std_size_unit;
        let value = item.std_size_value;
        
        const override = sizeOverrides[item.description];
        if (override) {
            unit = override.std_size_unit;
            value = override.std_size_value;
        }
        
        const itemUnit = unit || 'count';
        const itemVal = (value !== null && value !== undefined) ? value : 1;
        const qty = item.quantity || 1;
        
        // Determine if item belongs to the cohortType
        let matchesCohort = false;
        if (cohortType === 'ml' && itemUnit === 'ml') {
            matchesCohort = true;
        } else if (cohortType === 'g' && itemUnit === 'g') {
            matchesCohort = true;
        } else if (cohortType === 'count' && itemUnit !== 'ml' && itemUnit !== 'g') {
            matchesCohort = true;
        }
        
        if (matchesCohort) {
            let amount = 0;
            if (cohortType === 'ml') {
                amount = (qty * itemVal) / 1000;
            } else if (cohortType === 'g') {
                amount = (qty * itemVal) / 1000;
            } else {
                amount = qty * itemVal;
            }
            dateQuantities[d] = (dateQuantities[d] || 0) + amount;
        }
    });
    
    // Filter to dates with valid quantities (and sort)
    const sortedDates = Object.keys(dateQuantities).filter(d => dateQuantities[d] > 0).sort();
    
    const paceChartsGrid = document.getElementById('pace-charts-grid');
    if (sortedDates.length < 2) {
        paceChartsGrid.classList.add('hidden');
        if (charts.lifespan) charts.lifespan.destroy();
        if (charts.lifespanInterval) charts.lifespanInterval.destroy();
    } else {
        paceChartsGrid.classList.remove('hidden');
        
        const intervalValues = [];
        const lifespanValues = [];
        const labels = [];
        
        // Dynamically set #lifespan-unit-label label
        let displayUnit = 'items';
        if (cohortType === 'ml') displayUnit = 'L';
        else if (cohortType === 'g') displayUnit = 'kg';
        
        const unitLabelElement = document.getElementById('lifespan-unit-label');
        if (unitLabelElement) {
            unitLabelElement.innerText = displayUnit;
        }
        
        // Plot L_j = (D_j / A_j) * multiplier for all except the last date
        for (let i = 0; i < sortedDates.length - 1; i++) {
            const currentDateStr = sortedDates[i];
            const nextDateStr = sortedDates[i + 1];
            
            const currentDate = new Date(currentDateStr);
            const nextDate = new Date(nextDateStr);
            
            const diffTime = nextDate - currentDate;
            const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));
            
            const Aj = dateQuantities[currentDateStr];
            const Lj = (diffDays / Aj) * multiplier;
            
            labels.push(currentDateStr);
            intervalValues.push(diffDays);
            lifespanValues.push(Lj);
        }
        
        renderLifespanIntervalChart(labels, intervalValues);
        renderLifespanChart(labels, lifespanValues, cohortType, multiplier);
    }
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

async function handleJsonUpload(files) {
    console.log("handleJsonUpload called with files:", files);
    try {
        if (!files || files.length === 0) {
            console.log("No files selected.");
            return;
        }
        
        const statusDiv = document.getElementById('upload-status');
        if (!statusDiv) {
            throw new Error("Could not find upload-status element in DOM.");
        }
        
        statusDiv.classList.remove('hidden', 'text-red-600', 'text-teal-600');
        statusDiv.classList.add('text-gray-500');
        statusDiv.innerText = "Starting uploads...";
        
        let successCount = 0;
        let failMessages = [];
        
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            console.log(`Processing file ${i + 1}/${files.length}: ${file.name}, size: ${file.size} bytes`);
            statusDiv.innerText = `Uploading and verifying ${file.name} (${i + 1}/${files.length})...`;
            
            try {
                // Read file content
                const fileContent = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = (e) => resolve(e.target.result);
                    reader.onerror = (err) => reject(err);
                    reader.readAsText(file);
                });
                
                // Parse as JSON to check basic validity client-side
                let json;
                try {
                    json = JSON.parse(fileContent);
                } catch (err) {
                    throw new Error("Invalid JSON file format.");
                }
                
                console.log(`JSON parsed successfully. Sending POST request to /api/upload_json for ${file.name}...`);
                // Send to server
                const response = await fetch('/api/upload_json', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        filename: file.name,
                        data: json
                    })
                });
                
                const res = await response.json();
                console.log(`Server response for ${file.name}:`, res);
                if (!response.ok || res.error) {
                    throw new Error(res.error || "Server validation failed");
                }
                
                successCount++;
            } catch (err) {
                console.error(`Error uploading ${file.name}:`, err);
                failMessages.push(`${file.name}: ${err.message}`);
            }
        }
        
        // Complete
        if (failMessages.length === 0) {
            statusDiv.className = "text-2xs text-teal-600 font-semibold mt-1";
            statusDiv.innerText = `Successfully uploaded and verified ${successCount} files!`;
            alert(`Successfully imported ${successCount} export files!`);
        } else {
            statusDiv.className = "text-2xs text-red-600 font-semibold mt-1";
            statusDiv.innerText = `Failed to upload some files. Check console.`;
            alert(`Import completed with errors:\n\nSuccessfully imported: ${successCount} files\nFailed:\n- ${failMessages.join('\n- ')}`);
        }
        
        // Refresh files list
        try {
            const stRes = await fetch('/api/status');
            const status = await stRes.json();
            updateFilesList(status.raw_files);
        } catch (e) {
            console.error("Error refreshing file status after upload:", e);
        }
    } catch (globalErr) {
        console.error("Global error in handleJsonUpload:", globalErr);
        alert("Global upload error: " + globalErr.message + "\nStack: " + globalErr.stack);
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

// ==========================================
// 5. CONSUMPTION ANALYSIS HELPERS
// ==========================================

function parseSizeString(str) {
    if (!str) return null;
    const match = str.trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*(l|ml|kg|g|count|pk|pcs|each)$/i);
    if (!match) return null;
    
    const value = parseFloat(match[1]);
    const unit = match[2].toLowerCase();
    
    let std_unit = unit;
    let std_value = value;
    
    if (unit === 'l') {
        std_unit = 'ml';
        std_value = value * 1000;
    } else if (unit === 'kg') {
        std_unit = 'g';
        std_value = value * 1000;
    } else if (unit === 'pk' || unit === 'pcs' || unit === 'each') {
        std_unit = 'count';
    }
    
    return {
        size_value: value,
        size_unit: unit,
        std_size_value: std_value,
        std_size_unit: std_unit,
        raw_text: str.trim()
    };
}

function getDefaultSizeStr(desc) {
    const item = receiptItems.find(it => it.description === desc && it.size_value !== null);
    if (item && item.size_value && item.size_unit) {
        return `${item.size_value} ${item.size_unit}`;
    }
    return '';
}

function handleSizeOverrideChange(desc, value) {
    if (!value.trim()) {
        delete sizeOverrides[desc];
        updateAggregateStats();
        return;
    }
    
    const parsed = parseSizeString(value);
    if (parsed) {
        sizeOverrides[desc] = parsed;
        updateAggregateStats();
    } else {
        alert(`Invalid size format: "${value}". Please use format like "3 L", "500 g", "1.5 kg", "12 count", "10 pk".`);
        const override = sizeOverrides[desc];
        const input = document.getElementById(`size-override-input-${btoa(encodeURIComponent(desc))}`);
        if (input) {
            input.value = override ? override.raw_text : getDefaultSizeStr(desc);
        }
    }
}

function getItemSizeDisplay(item) {
    const override = sizeOverrides[item.description];
    if (override) {
        return override.raw_text;
    }
    if (item.size_value !== null && item.size_value !== undefined && item.size_unit) {
        return `${item.size_value} ${item.size_unit}`;
    }
    return '-';
}

function renderSizeOverridesWidget() {
    const listContainer = document.getElementById('size-overrides-list');
    const sectionContainer = document.getElementById('size-overrides-section');
    
    if (selectedDescriptions.size === 0) {
        sectionContainer.classList.add('hidden');
        renderedOverrideDescriptions.clear();
        listContainer.innerHTML = '';
        return;
    }
    
    sectionContainer.classList.remove('hidden');
    
    let setsEqual = selectedDescriptions.size === renderedOverrideDescriptions.size;
    if (setsEqual) {
        for (let desc of selectedDescriptions) {
            if (!renderedOverrideDescriptions.has(desc)) {
                setsEqual = false;
                break;
            }
        }
    }
    
    if (setsEqual) {
        for (let desc of selectedDescriptions) {
            const input = document.getElementById(`size-override-input-${btoa(encodeURIComponent(desc))}`);
            if (input) {
                const override = sizeOverrides[desc];
                const currentVal = override ? override.raw_text : getDefaultSizeStr(desc);
                if (input.value !== currentVal) {
                    input.value = currentVal;
                }
            }
        }
        return;
    }
    
    listContainer.innerHTML = '';
    renderedOverrideDescriptions = new Set(selectedDescriptions);
    
    for (let desc of selectedDescriptions) {
        const override = sizeOverrides[desc];
        const currentVal = override ? override.raw_text : getDefaultSizeStr(desc);
        
        const div = document.createElement('div');
        div.className = 'flex items-center justify-between space-x-2';
        
        const label = document.createElement('span');
        label.className = 'text-gray-700 font-medium truncate flex-grow';
        label.title = desc;
        label.innerText = desc;
        
        const input = document.createElement('input');
        input.type = 'text';
        input.id = `size-override-input-${btoa(encodeURIComponent(desc))}`;
        input.placeholder = 'e.g. 1 L, 500 g';
        input.value = currentVal;
        input.className = 'w-24 px-1.5 py-0.5 border border-gray-300 rounded text-right focus:ring-teal-500 focus:border-teal-500';
        input.onchange = (e) => handleSizeOverrideChange(desc, e.target.value);
        
        div.appendChild(label);
        div.appendChild(input);
        listContainer.appendChild(div);
    }
}

function formatGroupTotal(sums) {
    const parts = [];
    if (sums.ml > 0) {
        if (sums.ml >= 1000) {
            parts.push(`${(sums.ml / 1000).toFixed(1)} L`);
        } else {
            parts.push(`${sums.ml.toFixed(0)} ml`);
        }
    }
    if (sums.g > 0) {
        if (sums.g >= 1000) {
            parts.push(`${(sums.g / 1000).toFixed(1)} kg`);
        } else {
            parts.push(`${sums.g.toFixed(0)} g`);
        }
    }
    if (sums.count > 0) {
        parts.push(`${Math.round(sums.count)} count`);
    }
    return parts.length > 0 ? parts.join(' + ') : '0';
}

function formatPace(sums, totalDays, timeAgg) {
    if (totalDays <= 0) return 'N/A';
    
    let divisor = 7;
    let timeLabel = 'week';
    if (timeAgg === 'monthly') {
        divisor = 30.4375;
        timeLabel = 'month';
    } else if (timeAgg === 'yearly') {
        divisor = 365.25;
        timeLabel = 'year';
    }
    
    const periods = totalDays / divisor;
    
    const parts = [];
    if (sums.ml > 0) {
        const rate = sums.ml / periods;
        if (rate >= 1000) {
            parts.push(`${(rate / 1000).toFixed(1)} L / ${timeLabel}`);
        } else {
            parts.push(`${rate.toFixed(0)} ml / ${timeLabel}`);
        }
    }
    if (sums.g > 0) {
        const rate = sums.g / periods;
        if (rate >= 1000) {
            parts.push(`${(rate / 1000).toFixed(1)} kg / ${timeLabel}`);
        } else {
            parts.push(`${rate.toFixed(0)} g / ${timeLabel}`);
        }
    }
    if (sums.count > 0) {
        const rate = sums.count / periods;
        parts.push(`${rate.toFixed(1)} count / ${timeLabel}`);
    }
    
    return parts.length > 0 ? parts.join(' + ') : '0';
}

function formatLifespan(sums, totalDays, multiplier = 1.0) {
    if (totalDays <= 0) return 'N/A';
    
    const parts = [];
    if (sums.ml > 0) {
        const daysPerUnit = (totalDays / (sums.ml / 1000)) * multiplier;
        const displayUnit = multiplier === 1 ? '1 L' : `${multiplier} L`;
        parts.push(`${displayUnit} lasts ${daysPerUnit.toFixed(1)} days`);
    }
    if (sums.g > 0) {
        const daysPerUnit = (totalDays / (sums.g / 1000)) * multiplier;
        const displayUnit = multiplier === 1 ? '1 kg' : `${multiplier} kg`;
        parts.push(`${displayUnit} lasts ${daysPerUnit.toFixed(1)} days`);
    }
    if (sums.count > 0) {
        const daysPerUnit = (totalDays / sums.count) * multiplier;
        const displayUnit = multiplier === 1 ? '1 item' : `${multiplier} items`;
        parts.push(`${displayUnit} lasts ${daysPerUnit.toFixed(1)} days`);
    }
    
    return parts.length > 0 ? parts.join(', ') : '-';
}

function renderLifespanChart(labels, data, cohortType, multiplier = 1.0) {
    const canvas = document.getElementById('lifespanChart');
    if (charts.lifespan) charts.lifespan.destroy();
    
    let unitLabel = multiplier === 1 ? '1 item' : `${multiplier} items`;
    if (cohortType === 'ml') {
        unitLabel = multiplier === 1 ? '1 L' : `${multiplier} L`;
    } else if (cohortType === 'g') {
        unitLabel = multiplier === 1 ? '1 kg' : `${multiplier} kg`;
    }
    
    const labelText = `Days ${unitLabel} lasts`;
    
    charts.lifespan = new Chart(canvas, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: labelText,
                data: data,
                borderColor: '#0284c7',
                backgroundColor: 'rgba(2, 132, 199, 0.1)',
                borderWidth: 2,
                fill: true,
                tension: 0.15,
                pointRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                title: {
                    display: true,
                    text: labelText,
                    font: { size: 12, weight: 'bold' }
                },
                zoom: {
                    pan: {
                        enabled: true,
                        mode: 'x'
                    },
                    zoom: {
                        wheel: {
                            enabled: true,
                            speed: 0.01
                        },
                        pinch: {
                            enabled: true
                        },
                        mode: 'x'
                    }
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    title: { display: true, text: labelText }
                }
            }
        }
    });
}

function renderLifespanIntervalChart(labels, data) {
    const canvas = document.getElementById('lifespanIntervalChart');
    if (charts.lifespanInterval) charts.lifespanInterval.destroy();
    
    charts.lifespanInterval = new Chart(canvas, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: 'Days Between Purchases',
                data: data,
                borderColor: '#b45309',
                backgroundColor: 'rgba(180, 83, 9, 0.1)',
                borderWidth: 2,
                fill: true,
                tension: 0.15,
                pointRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                title: {
                    display: true,
                    text: 'Days Between Purchases',
                    font: { size: 12, weight: 'bold' }
                },
                zoom: {
                    pan: {
                        enabled: true,
                        mode: 'x'
                    },
                    zoom: {
                        wheel: {
                            enabled: true,
                            speed: 0.01
                        },
                        pinch: {
                            enabled: true
                        },
                        mode: 'x'
                    }
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    title: { display: true, text: 'Days' }
                }
            }
        }
    });
}
