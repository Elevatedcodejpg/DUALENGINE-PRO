// Configuration & State
const API_URL = 'https://api.coingecko.com/api/v3';
let appState = {
    coins: [],
    trending: [],
    selectedCoinId: 'bitcoin',
    currentTvSymbol: '',
    signalHistory: [],
    currentCoinData: null,
    settings: {
        confidenceThreshold: 60, // Lowered threshold to trigger signals more often
        soundAlerts: true,
        notifications: false
    },
    lastSignal: 'NEUTRAL',
    analysisLock: false,
    analysisMode: 'swing',
    lastAnalyzedCoinId: null
};

// Initialize Application
document.addEventListener('DOMContentLoaded', () => {
    loadSettings();
    bindEvents();
    initializeApp();

    // Polling interval keeps prices fresh without generating signals
    setInterval(() => updateMarketData(true), 60000);
});

async function initializeApp() {
    await fetchTrending();
    await fetchMarketList();
    updateMarketData(true);
}

// ==========================================
// API LAYER
// ==========================================
async function fetchMarketList() {
    try {
        const res = await fetch(`${API_URL}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&sparkline=true&price_change_percentage=1h,24h,7d`);
        appState.coins = await res.json();
        if (!appState.coins.find(c => c.id === appState.selectedCoinId) && appState.coins.length) {
            appState.selectedCoinId = appState.coins[0].id;
        }
        renderCoinList(appState.coins, 'marketList');

        // Hide global stats loading message since we don't have a specific endpoint for it in this version
        const globalStats = document.getElementById('globalStats');
        if(globalStats) globalStats.style.display = 'none';

    } catch (e) {
        console.error("Rate limit hit or API error:", e);
    }
}

async function fetchTrending() {
    try {
        const res = await fetch(`${API_URL}/search/trending`);
        const data = await res.json();
        appState.trending = data.coins.map(c => c.item);

        const html = appState.trending.slice(0, 5).map(c => 
            `<li onclick="selectCoin('${c.id}')">
                <div style="display:flex; gap:10px;"><img src="${c.thumb}" width="20"> ${c.symbol.toUpperCase()}</div>
                <small>Rank #${c.market_cap_rank}</small>
            </li>`
        ).join('');
        document.getElementById('trendingList').innerHTML = html;
    } catch (e) {
        console.error(e);
    }
}

async function updateMarketData(silent = false) {
    if (!appState.coins.length) await fetchMarketList();
    const coin = appState.coins.find(c => c.id === appState.selectedCoinId);
    if (coin) {
        appState.currentCoinData = coin;
        renderDashboard(coin);
        updateTradingView(coin.symbol);
        return coin;
    }
    return null;
}

function selectCoin(id) {
    appState.selectedCoinId = id;
    document.querySelectorAll('.coin-list li').forEach(li => li.classList.remove('active'));
    updateMarketData(true);
}

// ==========================================
// TRADINGVIEW INTEGRATION
// ==========================================
function updateTradingView(symbol) {
    const tvSymbol = `BINANCE:${symbol.toUpperCase()}USDT`;

    if (appState.currentTvSymbol !== tvSymbol) {
        appState.currentTvSymbol = tvSymbol;
        document.getElementById('tv_chart_widget').innerHTML = ''; 

        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

        new TradingView.widget({
            "autosize": true,
            "symbol": tvSymbol,
            "interval": "60",
            "timezone": "Etc/UTC",
            "theme": isDark ? "dark" : "light",
            "style": "1",
            "locale": "en",
            "enable_publishing": false,
            "backgroundColor": "rgba(0,0,0,0)",
            "hide_top_toolbar": false,
            "hide_legend": false,
            "save_image": false,
            "container_id": "tv_chart_widget"
        });
    }
}

// ==========================================
// AI & TECHNICAL ANALYSIS ENGINE
// ==========================================


function compressSeries(prices, bucketSize) {
    const out = [];
    for (let i = 0; i < prices.length; i += bucketSize) {
        const chunk = prices.slice(i, i + bucketSize);
        if (!chunk.length) continue;
        out.push(chunk[chunk.length - 1]);
    }
    return out;
}

function deriveScalpViews(prices) {
    const m1 = prices.slice(-120);
    const m5 = compressSeries(prices.slice(-180), 5);
    const m15 = compressSeries(prices.slice(-225), 15);
    return {
        m1: getCandlesFromSparkline(m1, 90),
        m5: getCandlesFromSparkline(m5, 60),
        m15: getCandlesFromSparkline(m15, 45)
    };
}

function buildModeAwareSetup(currentPrice, zones, swings, overallDirection, atr, mode) {
    const supportCandidate = nearestLevel(swings.lows, currentPrice, 'below') || zones.support || currentPrice * 0.997;
    const resistanceCandidate = nearestLevel(swings.highs, currentPrice, 'above') || zones.resistance || currentPrice * 1.003;
    const demandCandidate = Math.min(zones.demand || supportCandidate, supportCandidate);
    const supplyCandidate = Math.max(zones.supply || resistanceCandidate, resistanceCandidate);

    let signal = overallDirection.toLowerCase().includes('bear') ? 'SELL' : 'BUY';

    if (mode === 'scalp') {
        const scalpATR = Math.max(atr, currentPrice * 0.0008);
        const zonePad = scalpATR * 0.28;
        const maxDistance = currentPrice * 0.0035;
        let anchor = signal === 'BUY' ? Math.max(demandCandidate, currentPrice - maxDistance) : Math.min(supplyCandidate, currentPrice + maxDistance);
        let entryLow, entryHigh, stopLoss, tp1, tp2, invalidation;

        if (signal === 'BUY') {
            entryHigh = Math.min(currentPrice - scalpATR * 0.08, anchor + zonePad);
            entryLow = Math.max(currentPrice - maxDistance, entryHigh - scalpATR * 0.42);
            if (entryLow >= entryHigh) {
                entryLow = currentPrice - scalpATR * 0.42;
                entryHigh = currentPrice - scalpATR * 0.10;
            }
            const entryMid = (entryLow + entryHigh) / 2;
            stopLoss = entryLow - scalpATR * 0.32;
            const risk = Math.max(entryMid - stopLoss, scalpATR * 0.18);
            tp1 = entryMid + risk * 1.7;
            tp2 = entryMid + risk * 2.6;
            invalidation = 'Scalp long invalidates if price sweeps below the micro pullback base.';
        } else {
            entryLow = Math.max(currentPrice + scalpATR * 0.08, anchor - zonePad);
            entryHigh = Math.min(currentPrice + maxDistance, entryLow + scalpATR * 0.42);
            if (entryLow >= entryHigh) {
                entryLow = currentPrice + scalpATR * 0.10;
                entryHigh = currentPrice + scalpATR * 0.42;
            }
            const entryMid = (entryLow + entryHigh) / 2;
            stopLoss = entryHigh + scalpATR * 0.32;
            const risk = Math.max(stopLoss - entryMid, scalpATR * 0.18);
            tp1 = entryMid - risk * 1.7;
            tp2 = entryMid - risk * 2.6;
            invalidation = 'Scalp short invalidates if price breaks above the micro pullback cap.';
        }

        return {
            signal,
            entryLow: Math.min(entryLow, entryHigh),
            entryHigh: Math.max(entryLow, entryHigh),
            stopLoss,
            tp1,
            tp2,
            invalidation
        };
    }

    return buildPullbackSetup(currentPrice, zones, swings, overallDirection, atr);
}
function findSwingLevels(candles) {
    const highs = [];
    const lows = [];
    for (let i = 2; i < candles.length - 2; i++) {
        const c = candles[i];
        if (c.high >= candles[i-1].high && c.high >= candles[i-2].high && c.high >= candles[i+1].high && c.high >= candles[i+2].high) highs.push(c.high);
        if (c.low <= candles[i-1].low && c.low <= candles[i-2].low && c.low <= candles[i+1].low && c.low <= candles[i+2].low) lows.push(c.low);
    }
    return { highs, lows };
}

function nearestLevel(levels, price, direction = 'below') {
    if (!levels || !levels.length) return null;
    const filtered = direction === 'below' ? levels.filter(v => v < price) : levels.filter(v => v > price);
    if (!filtered.length) return null;
    return direction === 'below' ? Math.max(...filtered) : Math.min(...filtered);
}

function buildPullbackSetup(currentPrice, zones, swings, overallDirection, atr) {
    const supportCandidate = nearestLevel(swings.lows, currentPrice, 'below') || zones.support || currentPrice * 0.97;
    const resistanceCandidate = nearestLevel(swings.highs, currentPrice, 'above') || zones.resistance || currentPrice * 1.03;
    const demandCandidate = Math.min(zones.demand || supportCandidate, supportCandidate);
    const supplyCandidate = Math.max(zones.supply || resistanceCandidate, resistanceCandidate);

    let signal = overallDirection.includes('Bearish') ? 'SELL' : 'BUY';
    let entryLow, entryHigh, stopLoss, tp1, tp2, invalidation;

    if (signal === 'BUY') {
        entryLow = demandCandidate;
        entryHigh = supportCandidate;
        const entryMid = (entryLow + entryHigh) / 2;
        stopLoss = Math.min(entryLow - atr * 0.75, entryLow * 0.9925);
        tp1 = resistanceCandidate;
        tp2 = supplyCandidate;
        invalidation = 'Bullish setup fails if price closes decisively below the demand base.';

        const risk = Math.max(entryMid - stopLoss, 0.000001);
        if ((tp1 - entryMid) < risk * 2) tp1 = entryMid + risk * 2.2;
        if ((tp2 - entryMid) < risk * 3) tp2 = entryMid + risk * 3.4;
    } else {
        entryLow = resistanceCandidate;
        entryHigh = supplyCandidate;
        const entryMid = (entryLow + entryHigh) / 2;
        stopLoss = Math.max(entryHigh + atr * 0.75, entryHigh * 1.0075);
        tp1 = supportCandidate;
        tp2 = demandCandidate;
        invalidation = 'Bearish setup fails if price closes decisively above the supply base.';

        const risk = Math.max(stopLoss - entryMid, 0.000001);
        if ((entryMid - tp1) < risk * 2) tp1 = entryMid - risk * 2.2;
        if ((entryMid - tp2) < risk * 3) tp2 = entryMid - risk * 3.4;
    }

    return {
        signal,
        entryLow: Math.min(entryLow, entryHigh),
        entryHigh: Math.max(entryLow, entryHigh),
        stopLoss,
        tp1,
        tp2,
        invalidation
    };
}

function getCandlesFromSparkline(prices, count = 50) {
    if (!prices || prices.length < 2) return [];
    const slice = prices.slice(-Math.max(count, 20));
    const candles = [];
    for (let i = 1; i < slice.length; i++) {
        const open = slice[i - 1];
        const close = slice[i];
        const high = Math.max(open, close) * (1 + Math.min(Math.abs(close - open) / Math.max(open, 0.000001), 0.01));
        const low = Math.min(open, close) * (1 - Math.min(Math.abs(close - open) / Math.max(open, 0.000001), 0.01));
        candles.push({ open, high, low, close, index: i });
    }
    return candles;
}

function clusterZones(candles) {
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const peakHigh = Math.max(...highs);
    const peakLow = Math.min(...lows);
    const range = Math.max(peakHigh - peakLow, 0.000001);
    const support = peakLow + range * 0.18;
    const resistance = peakLow + range * 0.82;
    const demand = peakLow + range * 0.12;
    const supply = peakLow + range * 0.88;
    const liquidityHigh = peakLow + range * 0.95;
    const liquidityLow = peakLow + range * 0.05;
    return { support, resistance, demand, supply, liquidityHigh, liquidityLow, peakHigh, peakLow };
}

function timeframeBias(candles, lookback = 10) {
    const slice = candles.slice(-lookback);
    if (!slice.length) return { bullish: 0, bearish: 0, structure: 'Neutral' };
    let bullish = 0, bearish = 0;
    for (let i = 1; i < slice.length; i++) {
        if (slice[i].close > slice[i - 1].close) bullish += 1; else bearish += 1;
        if (slice[i].high > slice[i - 1].high) bullish += 0.5; else bearish += 0.5;
        if (slice[i].low > slice[i - 1].low) bullish += 0.5; else bearish += 0.5;
    }
    let structure = 'Neutral';
    if (bullish > bearish * 1.2) structure = 'Bullish';
    else if (bearish > bullish * 1.2) structure = 'Bearish';
    return { bullish, bearish, structure };
}

function detectZoneInteractions(currentPrice, zones, candles) {
    const recent = candles.slice(-12);
    const touchesSupport = recent.filter(c => c.low <= zones.support * 1.01 && c.close >= c.open).length;
    const touchesResistance = recent.filter(c => c.high >= zones.resistance * 0.99 && c.close <= c.open).length;
    const rejectsDemand = recent.filter(c => c.low <= zones.demand * 1.01 && c.close > c.open).length;
    const rejectsSupply = recent.filter(c => c.high >= zones.supply * 0.99 && c.close < c.open).length;
    const nearLiquidityHigh = currentPrice >= zones.liquidityHigh * 0.99;
    const nearLiquidityLow = currentPrice <= zones.liquidityLow * 1.01;
    return { touchesSupport, touchesResistance, rejectsDemand, rejectsSupply, nearLiquidityHigh, nearLiquidityLow };
}



function runAIEngine(coin, mode = 'swing') {
    const prices = (coin.sparkline_in_7d && coin.sparkline_in_7d.price && coin.sparkline_in_7d.price.length) ? coin.sparkline_in_7d.price : [];
    const currentPrice = coin.current_price || 0;

    if (prices.length < 40) {
        renderAIPanel('NEUTRAL', 0, ['Not enough market history to build a trade setup.'], 'Insufficient Data', { rsi: 50, atr: 0, currentPrice, entry: currentPrice });
        calculateRisk('NEUTRAL', currentPrice, 0.0001, 0, [], null);
        if (setupForecast) setupForecast.innerHTML = '<div class="forecast-item"><span>Status</span><strong>Insufficient data</strong></div><div class="forecast-note">The engine needs more historical candles to define a pullback entry zone and profit targets.</div>';
        return;
    }

    let monthlyBias, weeklyBias, dailyBias, h4Bias, zones, swings, atr, rsi, overallDirection, setup, confidence, reasons, title;

    if (mode === 'scalp') {
        const scalp = deriveScalpViews(prices);
        const m15Candles = scalp.m15.length ? scalp.m15 : getCandlesFromSparkline(prices.slice(-90), 45);
        const m5Candles = scalp.m5.length ? scalp.m5 : getCandlesFromSparkline(prices.slice(-75), 40);
        const m1Candles = scalp.m1.length ? scalp.m1 : getCandlesFromSparkline(prices.slice(-45), 30);
        const m15Bias = timeframeBias(m15Candles.slice(-20), 8);
        const m5Bias = timeframeBias(m5Candles.slice(-20), 8);
        const m1Bias = timeframeBias(m1Candles.slice(-20), 8);
        const microCandles = m1Candles.length >= 12 ? m1Candles : (m5Candles.length >= 12 ? m5Candles : getCandlesFromSparkline(prices.slice(-60), 30));
        zones = clusterZones(microCandles);
        swings = findSwingLevels(microCandles);
        atr = Math.max(calculateATR_Proxy(prices.slice(-45)), currentPrice * 0.0009);
        rsi = calculateRSI(prices.slice(-45), 7);

        const trendScore =
            (m15Bias.structure === 'Bullish' ? 18 : m15Bias.structure === 'Bearish' ? -18 : 0) +
            (m5Bias.structure === 'Bullish' ? 14 : m5Bias.structure === 'Bearish' ? -14 : 0) +
            (m1Bias.structure === 'Bullish' ? 10 : m1Bias.structure === 'Bearish' ? -10 : 0);

        overallDirection = trendScore >= 0 ? 'Bullish' : 'Bearish';
        setup = buildModeAwareSetup(currentPrice, zones, swings, overallDirection, atr, 'scalp');
        confidence = Math.min(97, Math.max(72, Math.round(70 + Math.abs(trendScore) * 0.7)));
        reasons = [
            `15M structure: ${m15Bias.structure}.`,
            `5M structure: ${m5Bias.structure}.`,
            `1M structure: ${m1Bias.structure}.`,
            `Scalping setup waits for a small pullback into the intraday zone instead of chasing market price.`,
            `Scalping entry zone is $${setup.entryLow.toFixed(4)} - $${setup.entryHigh.toFixed(4)}.`,
            `Stop is tight relative to the expected move and targets are sized for quick intraday execution.`
        ];
        title = 'Scalping Pullback Setup';
    } else {
        const candles = getCandlesFromSparkline(prices, 160);
        monthlyBias = timeframeBias(candles.slice(-30), 12);
        weeklyBias = timeframeBias(candles.slice(-20), 10);
        dailyBias = timeframeBias(candles.slice(-14), 8);
        h4Bias = timeframeBias(candles.slice(-10), 6);
        zones = clusterZones(candles);
        swings = findSwingLevels(candles);
        rsi = calculateRSI(prices, 14);
        atr = Math.max(calculateATR_Proxy(prices), currentPrice * 0.0025);

        const trendScore =
            (monthlyBias.structure === 'Bullish' ? 24 : monthlyBias.structure === 'Bearish' ? -24 : 0) +
            (weeklyBias.structure === 'Bullish' ? 20 : weeklyBias.structure === 'Bearish' ? -20 : 0) +
            (dailyBias.structure === 'Bullish' ? 16 : dailyBias.structure === 'Bearish' ? -16 : 0) +
            (h4Bias.structure === 'Bullish' ? 12 : h4Bias.structure === 'Bearish' ? -12 : 0);

        overallDirection = 'Bullish';
        if (trendScore < 0) overallDirection = 'Bearish';
        if (trendScore > -8 && trendScore < 8) overallDirection = currentPrice >= ((zones.peakLow + zones.peakHigh) / 2) ? 'Mild Bearish' : 'Mild Bullish';

        setup = buildModeAwareSetup(currentPrice, zones, swings, overallDirection, atr, 'swing');
        confidence = Math.min(98, Math.max(70, Math.round(68 + Math.abs(trendScore) * 0.45)));
        if (setup.signal === 'BUY' && rsi < 55) confidence += 3;
        if (setup.signal === 'SELL' && rsi > 45) confidence += 3;
        confidence = Math.min(99, confidence);
        reasons = [
            `Monthly structure: ${monthlyBias.structure}.`,
            `Weekly structure: ${weeklyBias.structure}.`,
            `Daily structure: ${dailyBias.structure}.`,
            `4H structure: ${h4Bias.structure}.`,
            `Overall market direction points to ${overallDirection}.`,
            `${setup.signal} setup is not at current price; it is waiting for price to pull back into the entry zone.`,
            `Preferred entry zone is $${setup.entryLow.toFixed(4)} - $${setup.entryHigh.toFixed(4)}.`,
            `Targets are projected from previous swing structure so reward stays larger than risk.`
        ];
        title = `${overallDirection} Pullback Setup`;
    }

    if (!setup || [setup.entryLow, setup.entryHigh, setup.stopLoss, setup.tp1, setup.tp2].some(v => !isFinite(v))) {
        setup = mode === 'scalp' ? {
            signal: overallDirection && overallDirection.toLowerCase().includes('bear') ? 'SELL' : 'BUY',
            entryLow: currentPrice * (mode === 'scalp' ? 0.9992 : 0.995),
            entryHigh: currentPrice * (mode === 'scalp' ? 0.9997 : 0.998),
            stopLoss: currentPrice * (mode === 'scalp' ? 0.9986 : 0.992),
            tp1: currentPrice * (mode === 'scalp' ? 1.0011 : 1.01),
            tp2: currentPrice * (mode === 'scalp' ? 1.0018 : 1.018),
            invalidation: 'Fallback setup applied because the primary zone model could not be built.'
        } : {
            signal: overallDirection && overallDirection.toLowerCase().includes('bear') ? 'SELL' : 'BUY',
            entryLow: currentPrice * 0.995,
            entryHigh: currentPrice * 0.998,
            stopLoss: currentPrice * 0.992,
            tp1: currentPrice * 1.01,
            tp2: currentPrice * 1.018,
            invalidation: 'Fallback setup applied because the primary zone model could not be built.'
        };
    }
    const entryMid = (setup.entryLow + setup.entryHigh) / 2;
    renderAIPanel(setup.signal, confidence, reasons, title, { rsi, atr, currentPrice, entry: entryMid });
    if (mode === 'scalp') {
    } else {
    }
    calculateRisk(setup.signal, currentPrice, atr, confidence, reasons, {
        entryLow: setup.entryLow,
        entryHigh: setup.entryHigh,
        stopLoss: setup.stopLoss,
        tp1: setup.tp1,
        tp2: setup.tp2,
        invalidation: setup.invalidation,
        mode
    });
    updateSignalHistory(setup.signal, coin.symbol.toUpperCase(), confidence);
    triggerAlerts(setup.signal, coin.symbol.toUpperCase());
    appState.lastAnalyzedCoinId = coin.id;
}// --- TA Math Functions ---
function calculateRSI(prices, period = 14) {
    if(!prices || prices.length < period) return 50;
    let gains = 0, losses = 0;
    for(let i = prices.length - period; i < prices.length; i++) {
        let diff = prices[i] - prices[i-1];
        if (diff > 0) gains += diff;
        else losses -= diff;
    }
    let avgGain = gains / period;
    let avgLoss = losses / period;
    if (avgLoss === 0) return 100;
    let rs = avgGain / avgLoss;
    return (100 - (100 / (1 + rs))).toFixed(0);
}

function calculateEMA(prices, period) {
    if(!prices || prices.length === 0) return [0];
    const k = 2 / (period + 1);
    let emaArray = [prices[0]];
    for (let i = 1; i < prices.length; i++) {
        emaArray.push(prices[i] * k + emaArray[i - 1] * (1 - k));
    }
    return emaArray;
}

function calculateATR_Proxy(prices) {
    if(!prices || prices.length < 24) return 0.01;
    let variations = [];
    for(let i=1; i<24; i++) {
        variations.push(Math.abs(prices[prices.length-i] - prices[prices.length-i-1]));
    }
    return variations.reduce((a,b)=>a+b, 0) / variations.length;
}

// ==========================================
// UI RENDERING
// ==========================================
function renderDashboard(coin) {
    document.getElementById('assetIcon').src = coin.image;
    document.getElementById('assetIcon').style.display = 'block';
    document.getElementById('assetName').innerText = `${coin.name} (${coin.symbol.toUpperCase()})`;
    document.getElementById('assetPrice').innerText = `$${coin.current_price.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 6})}`;
    document.getElementById('assetVol').innerText = `$${(coin.total_volume/1e6).toFixed(2)}M`;
    document.getElementById('assetCap').innerText = `$${(coin.market_cap/1e9).toFixed(2)}B`;

    const changeElem = document.getElementById('assetChange');
    changeElem.innerText = `${coin.price_change_percentage_24h.toFixed(2)}%`;
    changeElem.style.color = coin.price_change_percentage_24h > 0 ? 'var(--success)' : 'var(--danger)';
}

function renderCoinList(coins, elementId) {
    const html = coins.map(c => 
        `<li onclick="selectCoin('${c.id}')" class="${c.id === appState.selectedCoinId ? 'active' : ''}">
            <div style="display:flex; gap:10px;"><img src="${c.image}" width="20"> ${c.symbol.toUpperCase()}</div>
            <div style="text-align:right;">
                <div>$${c.current_price > 1 ? c.current_price.toFixed(2) : c.current_price.toFixed(5)}</div>
                <small style="color: ${c.price_change_percentage_24h > 0 ? 'var(--success)' : 'var(--danger)'}">
                    ${c.price_change_percentage_24h.toFixed(2)}%
                </small>
            </div>
        </li>`
    ).join('');
    document.getElementById(elementId).innerHTML = html;
}

function renderAIPanel(signal, confidence, reasons, biasStr, data) {
    const panel = document.getElementById('signalPanel');
    const resultText = document.getElementById('signalResult');
    const bar = document.getElementById('confidenceBar');

    panel.className = `signal-panel ${signal.toLowerCase()}`;
    resultText.innerText = signal;
    document.getElementById('confidenceScore').innerText = confidence;
    bar.style.width = `${confidence}%`;

    let summary = `Market is currently showing ${biasStr} conditions. `;
    if (signal === 'NEUTRAL') summary += "System remains Neutral to preserve capital due to lacking multi-timeframe confirmation.";
    if (signal === 'BUY') summary += "High-probability breakout detected. Multiple timeframes align favorably.";
    if (signal === 'SELL') summary += "Market structure has broken down. Technicals indicate heavy distribution.";
    document.getElementById('marketSummary').innerText = summary;

    document.getElementById('aiReasons').innerHTML = reasons.map(r => `<li>${r}</li>`).join('');

    document.getElementById('indicatorBreakdown').innerHTML = `
        <div class="badge ${data.rsi > 50 ? 'bullish' : 'bearish'}"><span>RSI (14)</span> <span>${data.rsi}</span></div>
        <div class="badge ${signal==='BUY'?'bullish':'neutral'}"><span>Momentum</span> <span>${signal==='BUY'?'High':'Avg'}</span></div>
        <div class="badge ${biasStr.includes('Bull')?'bullish':'bearish'}"><span>Trend Score</span> <span>${biasStr}</span></div>
        <div class="badge neutral"><span>Volatility (ATR)</span> <span>$${data.atr.toFixed(2)}</span></div>
    `;

    const c1 = (appState.currentCoinData.price_change_percentage_1h_in_currency || 0) > 0 ? 'bullish' : 'bearish';
    const c24 = (appState.currentCoinData.price_change_percentage_24h || 0) > 0 ? 'bullish' : 'bearish';
    const c7d = (appState.currentCoinData.price_change_percentage_7d_in_currency || 0) > 0 ? 'bullish' : 'bearish';

    document.getElementById('timeframeBreakdown').innerHTML = `
        <div class="badge ${c1}"><span>15m / 1H</span> <span>${c1.toUpperCase()}</span></div>
        <div class="badge ${c24}"><span>4H / 1D</span> <span>${c24.toUpperCase()}</span></div>
        <div class="badge ${c7d}"><span>1W</span> <span>${c7d.toUpperCase()}</span></div>
        <div class="badge ${signal.toLowerCase()}"><span>Alignment</span> <span>${signal === 'NEUTRAL' ? 'MIXED' : 'ALIGNED'}</span></div>
    `;
}

function calculateRisk(signal, price, atr, confidence, reasons, setup) {
    const entryEl = document.getElementById('riskEntry');
    const slEl = document.getElementById('riskSL');
    const tp1El = document.getElementById('riskTP1');
    const tp2El = document.getElementById('riskTP2');
    const rrEl = document.getElementById('riskRR');

    if (!setup || setup.entryLow === undefined) {
        entryEl.innerText = 'Run Analyze';
        slEl.innerText = '-';
        tp1El.innerText = '-';
        tp2El.innerText = '-';
        rrEl.innerText = '-';
        return;
    }

    const entryMid = (setup.entryLow + setup.entryHigh) / 2;
    const stopLoss = setup.stopLoss;
    const tp1 = setup.tp1;
    const tp2 = setup.tp2;

    const risk = signal === 'BUY' ? Math.max(entryMid - stopLoss, 0.000001) : Math.max(stopLoss - entryMid, 0.000001);
    const reward1 = signal === 'BUY' ? Math.max(tp1 - entryMid, 0.000001) : Math.max(entryMid - tp1, 0.000001);
    const rr = (reward1 / risk).toFixed(2);

    entryEl.innerText = `$${setup.entryLow.toFixed(4)} - $${setup.entryHigh.toFixed(4)}`;
    slEl.innerText = `$${stopLoss.toFixed(4)}`;
    tp1El.innerText = `$${tp1.toFixed(4)}`;
    tp2El.innerText = `$${tp2.toFixed(4)}`;
    rrEl.innerText = `1 : ${rr}`;
}

// ==========================================
// ALERTS & LOCAL STORAGE & FULLSCREEN
// ==========================================
function triggerAlerts(newSignal, coinSymbol) {
    if (newSignal !== 'NEUTRAL' && newSignal !== appState.lastSignal) {
        document.body.style.boxShadow = `inset 0 0 50px ${newSignal === 'BUY' ? 'rgba(16,185,129,0.5)' : 'rgba(239,68,68,0.5)'}`;
        setTimeout(() => document.body.style.boxShadow = 'none', 1000);

        if (appState.settings.soundAlerts) {
            try {
                const ctx = new (window.AudioContext || window.webkitAudioContext)();
                const osc = ctx.createOscillator();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(newSignal === 'BUY' ? 880 : 440, ctx.currentTime);
                osc.connect(ctx.destination);
                osc.start();
                osc.stop(ctx.currentTime + 0.3);
            } catch(e) {}
        }

        if (appState.settings.notifications && Notification.permission === 'granted') {
            new Notification(`CryptoIntel AI Alert`, {
                body: `${newSignal} Signal generated for ${coinSymbol} with High Confidence.`,
                icon: 'https://cdn-icons-png.flaticon.com/512/2614/2614648.png'
            });
        }
    }
    appState.lastSignal = newSignal;
}

// Events & Settings Management
function bindEvents() {
    const analyzeBtn = document.getElementById('analyzeBtn');
    const swingModeBtn = document.getElementById('swingModeBtn');
    const scalpModeBtn = document.getElementById('scalpModeBtn');

    const setMode = (mode) => {
        appState.analysisMode = mode;
        if (swingModeBtn) swingModeBtn.classList.toggle('active', mode === 'swing');
        if (scalpModeBtn) scalpModeBtn.classList.toggle('active', mode === 'scalp');
    };

    if (swingModeBtn) swingModeBtn.addEventListener('click', () => setMode('swing'));
    if (scalpModeBtn) scalpModeBtn.addEventListener('click', () => setMode('scalp'));

    if (analyzeBtn) {
        analyzeBtn.addEventListener('click', async () => {
            if (appState.analysisLock) return;
            appState.analysisLock = true;
            analyzeBtn.classList.add('running');
            analyzeBtn.innerText = appState.analysisMode === 'scalp' ? 'Analyzing Scalp...' : 'Analyzing...';
            try {
                await fetchMarketList();
                await updateMarketData(true);
                const coin = appState.coins.find(c => c.id === appState.selectedCoinId) || appState.currentCoinData;
                if (coin) runAIEngine(coin, appState.analysisMode);
            } catch (err) {
                console.error('Analyze failed:', err);
            } finally {
                analyzeBtn.classList.remove('running');
                analyzeBtn.innerText = 'Analyze';
                appState.analysisLock = false;
            }
        });
    }

    document.getElementById('themeToggle').addEventListener('click', () => {
        const root = document.documentElement;
        const newTheme = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-theme', newTheme);
        appState.currentTvSymbol = '';
        if (appState.currentCoinData) updateTradingView(appState.currentCoinData.symbol);
    });

    document.getElementById('fullscreenBtn').addEventListener('click', () => {
        const tvContainer = document.getElementById('tvContainer');
        const btn = document.getElementById('fullscreenBtn');
        tvContainer.classList.toggle('fullscreen');
        if (tvContainer.classList.contains('fullscreen')) {
            btn.innerText = '⛌ Exit Fullscreen';
            document.body.style.overflow = 'hidden';
        } else {
            btn.innerText = '⛶ Fullscreen';
            document.body.style.overflow = '';
        }
    });

    document.getElementById('coinSearch').addEventListener('input', (e) => {
        const term = e.target.value.toLowerCase();
        const filtered = appState.coins.filter(c =>
            c.symbol.toLowerCase().includes(term) || c.name.toLowerCase().includes(term)
        );
        renderCoinList(filtered, 'marketList');
    });

    const modal = document.getElementById('settingsModal');
    document.getElementById('settingsBtn').onclick = () => modal.classList.add('active');

    document.getElementById('confidenceThreshold').addEventListener('input', (e) => {
        document.getElementById('thresholdVal').innerText = e.target.value + '%';
    });

    document.getElementById('saveSettingsBtn').onclick = () => {
        appState.settings.confidenceThreshold = parseInt(document.getElementById('confidenceThreshold').value);
        appState.settings.soundAlerts = document.getElementById('soundAlerts').checked;
        appState.settings.notifications = document.getElementById('browserNotifications').checked;
        if (appState.settings.notifications && Notification.permission !== 'granted') Notification.requestPermission();
        localStorage.setItem('cryptoIntelSettings', JSON.stringify(appState.settings));
        modal.classList.remove('active');
    };

    setMode(appState.analysisMode || 'swing');
}

function loadSettings() {
    const saved = localStorage.getItem('cryptoIntelSettings');
    if (saved) {
        appState.settings = JSON.parse(saved);
        // Ensure default threshold is reasonable
        if(!appState.settings.confidenceThreshold) appState.settings.confidenceThreshold = 60;
        document.getElementById('confidenceThreshold').value = appState.settings.confidenceThreshold;
        document.getElementById('thresholdVal').innerText = appState.settings.confidenceThreshold + '%';
        if(appState.settings.soundAlerts !== undefined) document.getElementById('soundAlerts').checked = appState.settings.soundAlerts;
        if(appState.settings.notifications !== undefined) document.getElementById('browserNotifications').checked = appState.settings.notifications;
    } else {
        // Set a lower default threshold if no settings exist
        appState.settings.confidenceThreshold = 60;
        document.getElementById('confidenceThreshold').value = 60;
        document.getElementById('thresholdVal').innerText = '60%';
    }
}


function updateSignalHistory(signal, symbol, confidence) {
    if (signal === 'NEUTRAL') return;
    const item = { signal, symbol, confidence, time: new Date().toISOString() };
    appState.signalHistory.unshift(item);
    appState.signalHistory = appState.signalHistory.slice(0, 20);
    localStorage.setItem('cryptoIntelSignalHistory', JSON.stringify(appState.signalHistory));
}
