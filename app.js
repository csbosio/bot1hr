// REGISTRO DE SERVICE WORKER
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js')
      .then(reg => console.log('Service Worker registrado:', reg.scope))
      .catch(err => console.error('Error al registrar SW:', err));
  });
}

// CONFIGURACIÓN DE TELEGRAM
const TELEGRAM_BOT_TOKEN = '8756957773:AAHBL-6vy8MplBKxMYU8ua07KrWcdOpz478';
const TELEGRAM_CHAT_ID = '973693047';

const monitoredCrypto = {
  'BTC': { symbol: 'BTCUSDT', name: 'Bitcoin' },
  'ETH': { symbol: 'ETHUSDT', name: 'Ethereum' },
  'SOL': { symbol: 'SOLUSDT', name: 'Solana' },
  'BNB': { symbol: 'BNBUSDT', name: 'Binance Coin' }
};

let signals = [];
let selectedIndex = -1;
let signalHistory = [];
let audioCtx = null;
let audioEnabled = false;
let lastSignalBySymbol = {};

async function sendTelegramNotification(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: text,
        parse_mode: 'HTML'
      })
    });
  } catch (e) {
    console.error('Error enviando a Telegram:', e);
  }
}

window.toggleAudio = function() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  audioEnabled = !audioEnabled;
  const btn = document.getElementById('alarm-btn');
  btn.textContent = audioEnabled ? '🔔 Alarma Web ACTIVADA' : '🔕 Alarma Sonora Web';
  btn.classList.toggle('active', audioEnabled);

  if (audioEnabled && "Notification" in window && Notification.permission === "default") {
    Notification.requestPermission();
  }
};

function playBeep(freq = 600, duration = 0.2) {
  if (!audioEnabled || !audioCtx) return;
  try {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.3, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch(e) {}
}

function formatPrice(symbol, price) {
  if (!price || isNaN(price)) return '-';
  const num = parseFloat(price);
  return num > 1000 ? num.toFixed(2) : num.toFixed(4);
}

function calcEMA(closes, period) {
  if (!closes || closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b) / period;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return ema;
}

function calcRSI(closes, period = 14) {
  if (!closes || closes.length <= period) return 50;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff; else losses -= diff;
  }
  let avgGain = gains / period, avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) {
      avgGain = (avgGain * (period - 1) + diff) / period;
      avgLoss = (avgLoss * (period - 1)) / period;
    } else {
      avgGain = (avgGain * (period - 1)) / period;
      avgLoss = (avgLoss * (period - 1) - diff) / period;
    }
  }
  if (avgGain === 0 && avgLoss === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;
  return 100 - (100 / (1 + (avgGain / avgLoss)));
}

function calcATR(klines, period = 14) {
  if (!klines || klines.length < period) return 0;
  let tr = [];
  for (let i = 0; i < klines.length; i++) {
    const high = parseFloat(klines[i][2]), low = parseFloat(klines[i][3]), close = parseFloat(klines[i][4]);
    const prevClose = i > 0 ? parseFloat(klines[i-1][4]) : close;
    tr.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  let atr = tr.slice(0, period).reduce((a, b) => a + b) / period;
  for (let i = period; i < tr.length; i++) atr = (atr * (period - 1) + tr[i]) / period;
  return atr;
}

async function fetchKlines(symbol, interval, limit = 1000) {
  try {
    const res = await fetch(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
    return await res.json();
  } catch (e) {
    return null;
  }
}

function generateSignal(klines, i, klines4h = null, klines1d = null) {
  if (i < 210) return { signal: 'HOLD', atr: 0 };

  const closedKlines = klines.slice(0, i);
  const closes = closedKlines.map(k => parseFloat(k[4]));

  const ema20 = calcEMA(closes, 20);
  const ema50 = calcEMA(closes, 50);
  const rsi = calcRSI(closes, 14);
  const atr = calcATR(closedKlines, 14);
  const lastClose = closes[closes.length - 1];

  let macroOkBuy = true, macroOkSell = true;

  if (klines1d && klines4h) {
    const lastClosedTime = closedKlines[closedKlines.length - 1][0];
    const sub1dCloses = klines1d.filter(k => k[6] <= lastClosedTime).map(k => parseFloat(k[4]));
    const sub4hCloses = klines4h.filter(k => k[6] <= lastClosedTime).map(k => parseFloat(k[4]));

    if (sub1dCloses.length >= 200 && sub4hCloses.length >= 50) {
      const ema200_1d = calcEMA(sub1dCloses, 200);
      const ema20_4h = calcEMA(sub4hCloses, 20);
      const ema50_4h = calcEMA(sub4hCloses, 50);
      const close1d = sub1dCloses[sub1dCloses.length - 1];
      const close4h = sub4hCloses[sub4hCloses.length - 1];

      macroOkBuy = (close1d > ema200_1d) && (close4h > ema20_4h && ema20_4h > ema50_4h);
      macroOkSell = (close1d < ema200_1d) && (close4h < ema20_4h && ema20_4h < ema50_4h);
    }
  }

  let signal = 'HOLD';
  if (lastClose > ema20 && ema20 > ema50 && rsi >= 48 && rsi <= 65 && macroOkBuy) {
    signal = 'BUY';
  } else if (lastClose < ema20 && ema20 < ema50 && rsi >= 43 && rsi <= 55 && macroOkSell) {
    signal = 'SELL';
  }

  return { signal, atr, rsi: rsi.toFixed(1) };
}

function executeEntry(klines, i, sigData) {
  if (sigData.signal === 'HOLD') return null;

  const entryPrice = parseFloat(klines[i][1]);
  const atr = sigData.atr;

  let sl, tp1, tp2, tp3;

  if (sigData.signal === 'BUY') {
    sl = entryPrice - (atr * 1.2);
    tp1 = entryPrice + (atr * 1.0);
    tp2 = entryPrice + (atr * 2.0);
    tp3 = entryPrice + (atr * 3.0);
  } else {
    sl = entryPrice + (atr * 1.5);
    tp1 = entryPrice - (atr * 1.0);
    tp2 = entryPrice - (atr * 2.0);
    tp3 = entryPrice - (atr * 3.0);
  }

  return { signal: sigData.signal, entryPrice, entryIndex: i, sl, tp1, tp2, tp3 };
}

function checkExit(klines, entry, i) {
  const high = parseFloat(klines[i][2]);
  const low = parseFloat(klines[i][3]);

  if (entry.signal === 'BUY') {
    const hitSL = low <= entry.sl;
    const hitTP3 = high >= entry.tp3;
    const hitTP2 = high >= entry.tp2;
    const hitTP1 = high >= entry.tp1;

    if (hitSL && hitTP1) return { type: 'AMBIGUOUS', r: 0 };
    if (hitSL) return { type: 'LOSS', r: -1 };
    if (hitTP3) return { type: 'WIN', r: 3 };
    if (hitTP2) return { type: 'WIN', r: 2 };
    if (hitTP1) return { type: 'WIN', r: 1 };
  } else {
    const hitSL = high >= entry.sl;
    const hitTP3 = low <= entry.tp3;
    const hitTP2 = low <= entry.tp2;
    const hitTP1 = low <= entry.tp1;

    if (hitSL && hitTP1) return { type: 'AMBIGUOUS', r: 0 };
    if (hitSL) return { type: 'LOSS', r: -1 };
    if (hitTP3) return { type: 'WIN', r: 3 };
    if (hitTP2) return { type: 'WIN', r: 2 };
    if (hitTP1) return { type: 'WIN', r: 1 };
  }

  return null;
}

async function analyzeTopDownLive(assetKey, config) {
  const klines1h = await fetchKlines(config.symbol, '1h', 300);
  const klines4h = await fetchKlines(config.symbol, '4h', 300);
  const klines1d = await fetchKlines(config.symbol, '1d', 300);

  if (!klines1h || !klines4h || !klines1d) return null;

  const currentIndex = klines1h.length - 1;
  const livePrice = parseFloat(klines1h[currentIndex][4]);

  const sigData = generateSignal(klines1h, currentIndex, klines4h, klines1d);
  const entry = executeEntry(klines1h, currentIndex, sigData);

  return {
    symbol: assetKey,
    tf: '1h',
    precio_vivo: livePrice,
    signal: sigData.signal,
    rsi: sigData.rsi || '50.0',
    trend4h: sigData.signal !== 'HOLD' ? 'Alineado con Tendencia (4H)' : 'Sin Tendencia Clara',
    macroText: sigData.signal !== 'HOLD' ? 'Filtro Macro Aprobado (1D)' : 'Neutral / En Espera',
    sl: entry ? entry.sl : 0,
    tp1: entry ? entry.tp1 : 0,
    tp2: entry ? entry.tp2 : 0,
    tp3: entry ? entry.tp3 : 0
  };
}

function initSignals() {
  signals = Object.keys(monitoredCrypto).map(key => ({
    symbol: key, tf: '1h', precio_vivo: 0, signal: 'HOLD', rsi: '50.0',
    trend4h: 'Cargando...', macroText: 'Analizando...', sl: 0, tp1: 0, tp2: 0, tp3: 0
  }));
}

function renderTable() {
  const buy = signals.filter(s => s.signal === 'BUY').length;
  const sell = signals.filter(s => s.signal === 'SELL').length;
  const hold = signals.filter(s => s.signal === 'HOLD').length;
  document.getElementById('signal-count').textContent = `${buy} / ${sell} / ${hold}`;

  let html = '';
  signals.forEach((s, i) => {
    const isSelected = i === selectedIndex;
    const cls = (isSelected ? 'selected ' : '') + (s.signal === 'BUY' ? 'buy-row' : s.signal === 'SELL' ? 'sell-row' : 'hold-row');
    html += `<tr class="${cls}" onclick="selectSignal(${i})">
      <td><span class="code">${s.symbol}</span></td>
      <td style="color:#00d4ff; font-weight:bold;">1H</td>
      <td><span class="badge badge-${s.signal.toLowerCase()}">${s.signal}</span></td>
      <td style="color: #00d4ff; font-weight: bold;">$${formatPrice(s.symbol, s.precio_vivo)}</td>
      <td>${s.rsi}</td>
      <td style="color: ${s.signal !== 'HOLD' ? '#4caf50' : '#888'};">${s.trend4h}</td>
    </tr>`;
  });
  document.getElementById('body').innerHTML = html;
}

async function updateMarketData() {
  for (let i = 0; i < signals.length; i++) {
    const key = signals[i].symbol;
    const data = await analyzeTopDownLive(key, monitoredCrypto[key]);
    if (data) {
      signals[i] = data;
      if (data.signal === 'BUY' || data.signal === 'SELL') logSignal(data);
    }
  }
  renderTable();
  document.getElementById('timestamp').textContent = new Date().toLocaleTimeString('es-AR');
  if (selectedIndex >= 0) updatePanel(selectedIndex);
}

function logSignal(trade) {
  if (lastSignalBySymbol[trade.symbol] === trade.signal) return;

  lastSignalBySymbol[trade.symbol] = trade.signal;

  signalHistory.unshift({ ...trade, timestamp: new Date().toLocaleTimeString('es-AR') });
  if (signalHistory.length > 30) signalHistory.pop();

  if (trade.signal === 'BUY') playBeep(800, 0.2);
  else if (trade.signal === 'SELL') playBeep(500, 0.2);

  const emoji = trade.signal === 'BUY' ? '🟢' : '🔴';
  const msg = `${emoji} <b>NUEVA SEÑAL ${trade.signal} - ${trade.symbol} (1H)</b>\n\n` +
              `💵 <b>Precio Entrada:</b> $${formatPrice(trade.symbol, trade.precio_vivo)}\n` +
              `🛑 <b>Stop Loss:</b> $${formatPrice(trade.symbol, trade.sl)}\n` +
              `🎯 <b>TP1:</b> $${formatPrice(trade.symbol, trade.tp1)}\n` +
              `🎯 <b>TP2:</b> $${formatPrice(trade.symbol, trade.tp2)}\n` +
              `🎯 <b>TP3:</b> $${formatPrice(trade.symbol, trade.tp3)}\n` +
              `⏱ <b>Hora:</b> ${new Date().toLocaleTimeString('es-AR')}`;
  
  sendTelegramNotification(msg);

  if ("Notification" in window && Notification.permission === "granted") {
    new Notification(`⚡ Nueva Señal ${trade.signal} en ${trade.symbol} (1H)`, {
      body: `Precio: $${formatPrice(trade.symbol, trade.precio_vivo)} | SL: $${formatPrice(trade.symbol, trade.sl)}`
    });
  }

  updateHistoryUI();
}

function updateHistoryUI() {
  document.getElementById('total-ops').textContent = signalHistory.length;
  let html = '';
  signalHistory.forEach((h) => {
    const color = h.signal === 'BUY' ? '#4caf50' : '#ef4444';
    html += `<div class="history-item">
      <span style="color:#00d4ff; font-weight:bold;">${h.symbol}</span>
      <span style="color:${color}; font-weight:bold;">${h.signal}</span>
      <span>$${formatPrice(h.symbol, h.precio_vivo)}</span>
      <div style="color: #888; font-size: 0.75em; margin-top:2px;">⏱ ${h.timestamp} | SL: $${formatPrice(h.symbol, h.sl)}</div>
    </div>`;
  });
  document.getElementById('history-list').innerHTML = html;
}

function updatePanel(idx) {
  const s = signals[idx];
  if (!s) return;
  document.getElementById('panel-asset').textContent = s.symbol;
  document.getElementById('panel-macro').textContent = s.macroText;
  document.getElementById('panel-trend').textContent = s.trend4h;
  document.getElementById('panel-price').textContent = '$' + formatPrice(s.symbol, s.precio_vivo);
  document.getElementById('panel-signal-type').textContent = s.signal;

  if (s.signal !== 'HOLD') {
    document.getElementById('panel-sl').textContent = '$' + formatPrice(s.symbol, s.sl);
    document.getElementById('panel-tp').textContent = `$${formatPrice(s.symbol, s.tp1)} / $${formatPrice(s.symbol, s.tp2)} / $${formatPrice(s.symbol, s.tp3)}`;
  } else {
    document.getElementById('panel-sl').textContent = 'Sin Entrada';
    document.getElementById('panel-tp').textContent = 'Sin Entrada';
  }
}

window.selectSignal = function(idx) {
  if (selectedIndex === idx) { window.closeLivePanel(); return; }
  selectedIndex = idx;
  renderTable();
  updatePanel(idx);
  document.getElementById('panel').classList.remove('hidden');
};

window.closeLivePanel = function() {
  selectedIndex = -1;
  renderTable();
  document.getElementById('panel').classList.add('hidden');
};

window.openBacktestModal = function() {
  document.getElementById('backtest-modal').classList.remove('hidden');
};

window.closeBacktestModal = function() {
  document.getElementById('backtest-modal').classList.add('hidden');
};

function runBacktest(klines, timeframe) {
  let trades = [];
  let activeEntry = null;

  for (let i = 210; i < klines.length; i++) {
    if (!activeEntry) {
      const sigData = generateSignal(klines, i);
      if (sigData.signal !== 'HOLD') {
        activeEntry = executeEntry(klines, i, sigData);
      }
    }

    if (activeEntry) {
      const exit = checkExit(klines, activeEntry, i);

      if (exit) {
        trades.push({
          timeframe,
          entryIndex: activeEntry.entryIndex,
          exitIndex: i,
          signal: activeEntry.signal,
          result: exit.type,
          r: exit.r
        });
        activeEntry = null;
        continue;
      }

      if ((i - activeEntry.entryIndex) >= 40) {
        trades.push({
          timeframe,
          entryIndex: activeEntry.entryIndex,
          exitIndex: i,
          signal: activeEntry.signal,
          result: 'EXPIRED',
          r: 0
        });
        activeEntry = null;
      }
    }
  }
  return trades;
}

function calculateTfMetrics(trades) {
  const wins = trades.filter(t => t.result === 'WIN').length;
  const losses = trades.filter(t => t.result === 'LOSS').length;
  const expired = trades.filter(t => t.result === 'EXPIRED').length;
  const resolved = wins + losses;

  const winRate = resolved > 0 ? ((wins / resolved) * 100).toFixed(1) : '0.0';
  let totalR = 0;
  trades.forEach(t => totalR += t.r);

  const expectancy = resolved > 0 ? (totalR / resolved).toFixed(2) : '0.00';
  const grossProfitR = wins * 2.0;
  const grossLossR = losses * 1.0;
  const profitFactor = grossLossR > 0 ? (grossProfitR / grossLossR).toFixed(2) : (grossProfitR > 0 ? '∞' : '0.00');

  return { total: trades.length, wins, losses, expired, winRate, totalR: totalR.toFixed(2), expectancy, profitFactor };
}

window.runHistoricalBacktest = async function() {
  const symbol = document.getElementById('backtest-symbol-select').value;
  const container = document.getElementById('backtest-results-content');
  container.innerHTML = `⏳ Descargando datasets para 15m, 1h, 4h y 1d (${symbol})...`;

  const timeframes = ['15m', '1h', '4h', '1d'];
  let allTrades = [];

  for (const tf of timeframes) {
    container.innerHTML = `⏳ Procesando temporalidad <b>${tf}</b> para ${symbol}...`;
    const klines = await fetchKlines(symbol, tf, 1000);
    if (klines && klines.length > 210) {
      const trades = runBacktest(klines, tf);
      allTrades.push(...trades);
    }
  }

  if (allTrades.length === 0) {
    container.innerHTML = '❌ No se pudieron descargar velas o no hubo señales en los periodos.';
    return;
  }

  let html = `<div style="font-size: 1.1em; font-weight: bold; margin-bottom: 15px; color: #00d4ff;">
    Resultados Comparativos por Timeframe (${symbol})
  </div>`;

  timeframes.forEach(tf => {
    const tfTrades = allTrades.filter(t => t.timeframe === tf);
    const m = calculateTfMetrics(tfTrades);
    const expColor = parseFloat(m.expectancy) >= 0 ? '#4caf50' : '#ef4444';

    html += `
      <div style="background: rgba(255,255,255,0.03); border: 1px solid #333; padding: 12px; border-radius: 8px; margin-bottom: 12px;">
        <div style="font-weight: bold; color: #ff9800; font-size: 1em; margin-bottom: 6px;">⏱ Timeframe: ${tf.toUpperCase()}</div>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 0.85em;">
          <div><b>Trades Totales:</b> ${m.total}</div>
          <div><b>Desglose:</b> <span style="color:#4caf50">${m.wins}W</span> / <span style="color:#ef4444">${m.losses}L</span> / ${m.expired}E</div>
          <div><b>Win Rate:</b> <span style="color:#4caf50">${m.winRate}%</span></div>
          <div><b>Profit Factor:</b> ${m.profitFactor}</div>
          <div><b>Expectativa Matem.:</b> <span style="color:${expColor}">${m.expectancy} R</span></div>
          <div><b>Resultado Neto:</b> <span style="color:${expColor}">${m.totalR} R</span></div>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
};

// INICIALIZACIÓN
initSignals();
renderTable();
updateMarketData();
setInterval(updateMarketData, 20000);