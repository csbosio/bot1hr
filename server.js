const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// CREDENCIALES POR VARIABLES DE ENTORNO
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'];

// --- UTILIDADES ---
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function formatDate(timestamp) {
  if (!timestamp) return 'N/A';
  return new Date(timestamp).toISOString().split('T')[0];
}

// --- INDICADORES TÉCNICOS ---
function calculateEMA(prices, period) {
  if (prices.length < period) return null;
  const k = 2 / (period + 1);
  let ema = prices.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < prices.length; i++) {
    ema = prices[i] * k + ema * (1 - k);
  }
  return ema;
}

function calculateRSI(closes, period = 14) {
  if (closes.length <= period) return 50;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;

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

  const rs = avgGain / avgLoss;
  return 100 - (100 / (1 + rs));
}

function calculateATR(klines, period = 14) {
  if (klines.length < period + 1) return 0;
  let trs = [];
  for (let i = 1; i < klines.length; i++) {
    const high = parseFloat(klines[i][2]);
    const low = parseFloat(klines[i][3]);
    const prevClose = parseFloat(klines[i - 1][4]);
    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    trs.push(tr);
  }
  if (trs.length < period) return 0;
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

// --- CONSULTAS Y DESCARGA BINANCE ---
async function fetchKlines(symbol, interval, limit = 300) {
  const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const response = await axios.get(url, { timeout: 8000 });
  return response.data;
}

async function fetchLongHistory(symbol, interval, targetCandles = 1500) {
  let allKlines = [];
  let endTime = null;
  const limit = 1000;

  while (allKlines.length < targetCandles) {
    let url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    if (endTime) url += `&endTime=${endTime}`;

    try {
      const response = await axios.get(url, { timeout: 10000 });
      const data = response.data;
      if (!data || data.length === 0) break;

      allKlines = data.concat(allKlines);
      endTime = data[0][0] - 1;
      if (data.length < limit) break;

      await sleep(30);
    } catch (e) {
      console.error(`Error descargando historial para ${symbol}:`, e.message);
      break;
    }
  }
  return allKlines;
}

// --- GENERACIÓN DE SEÑALES MULTI-TIMEFRAME ---
function generateSignal(klines1h, index1h, klines4h, klines1d) {
  if (!klines1h || index1h < 50 || !klines4h || klines4h.length < 50 || !klines1d || klines1d.length < 200) {
    return { signal: 'HOLD', reason: 'Data insuficiente para MTF' };
  }

  // 1. FILTRO MACRO 1D (EMA200)
  const closes1d = klines1d.map(k => parseFloat(k[4]));
  const ema200_1d = calculateEMA(closes1d, 200);
  const currentPrice1d = closes1d[closes1d.length - 1];

  let macroBias = 'NEUTRAL';
  if (currentPrice1d > ema200_1d) macroBias = 'ALCISTA';
  else if (currentPrice1d < ema200_1d) macroBias = 'BAJISTA';

  // 2. TENDENCIA 4H (EMA20 vs EMA50 + Precio)
  const closes4h = klines4h.map(k => parseFloat(k[4]));
  const ema20_4h = calculateEMA(closes4h, 20);
  const ema50_4h = calculateEMA(closes4h, 50);
  const currentPrice4h = closes4h[closes4h.length - 1];

  let trend4h = 'NEUTRAL';
  if (ema20_4h > ema50_4h && currentPrice4h > ema20_4h) trend4h = 'ALCISTA';
  else if (ema20_4h < ema50_4h && currentPrice4h < ema20_4h) trend4h = 'BAJISTA';

  // 3. SEÑAL 1H (TRIGGER DE ENTRADA)
  const slice1h = klines1h.slice(0, index1h + 1);
  const closes1h = slice1h.map(k => parseFloat(k[4]));
  const currentPrice1h = closes1h[closes1h.length - 1];

  const ema20_1h = calculateEMA(closes1h, 20);
  const ema50_1h = calculateEMA(closes1h, 50);
  const rsi1h = calculateRSI(closes1h, 14);
  const atr1h = calculateATR(slice1h, 14);

  if (macroBias === 'ALCISTA' && trend4h === 'ALCISTA') {
    if (ema20_1h > ema50_1h && currentPrice1h > ema20_1h && rsi1h >= 45 && rsi1h <= 65) {
      return {
        signal: 'BUY',
        price: currentPrice1h,
        rsi: rsi1h,
        atr: atr1h,
        macro: macroBias,
        trend: trend4h
      };
    }
  }

  if (macroBias === 'BAJISTA' && trend4h === 'BAJISTA') {
    if (ema20_1h < ema50_1h && currentPrice1h < ema20_1h && rsi1h >= 35 && rsi1h <= 55) {
      return {
        signal: 'SELL',
        price: currentPrice1h,
        rsi: rsi1h,
        atr: atr1h,
        macro: macroBias,
        trend: trend4h
      };
    }
  }

  return { signal: 'HOLD', rsi: rsi1h, macro: macroBias, trend: trend4h };
}

// --- MOTOR DE BACKTEST CAUSAL (PRECISIÓN FLOTANTE PURA) ---
function runCleanBacktest(klines1h, klines4h, klines1d, riskPerTradePercent = 1.0) {
  const trades = [];
  let inTrade = false;
  let activeTrade = null;

  const minIndex = 100;

  for (let i = minIndex; i < klines1h.length - 1; i++) {
    const current1hTime = klines1h[i][0];

    // Evaluar salidas
    if (inTrade && activeTrade) {
      const high = parseFloat(klines1h[i][2]);
      const low = parseFloat(klines1h[i][3]);
      const close = parseFloat(klines1h[i][4]);

      let exitType = null;
      let exitPrice = 0;
      let rResult = 0;

      if (activeTrade.type === 'BUY') {
        if (low <= activeTrade.sl) {
          exitType = 'LOSS';
          exitPrice = activeTrade.sl;
          rResult = -1.0;
        } else if (high >= activeTrade.tp) {
          exitType = 'WIN';
          exitPrice = activeTrade.tp;
          rResult = 2.0;
        }
      } else if (activeTrade.type === 'SELL') {
        if (high >= activeTrade.sl) {
          exitType = 'LOSS';
          exitPrice = activeTrade.sl;
          rResult = -1.0;
        } else if (low <= activeTrade.tp) {
          exitType = 'WIN';
          exitPrice = activeTrade.tp;
          rResult = 2.0;
        }
      }

      if (!exitType && (i - activeTrade.entryIndex) >= 48) {
        exitType = 'EXPIRED';
        exitPrice = close;
        if (activeTrade.type === 'BUY') {
          rResult = (exitPrice - activeTrade.entryPrice) / activeTrade.riskAmount;
        } else {
          rResult = (activeTrade.entryPrice - exitPrice) / activeTrade.riskAmount;
        }
      }

      if (exitType) {
        trades.push({
          type: activeTrade.type,
          entryPrice: activeTrade.entryPrice,
          exitPrice: exitPrice,
          result: exitType,
          r: rResult, // Precisión flotante interna sin redondear
          durationCandles: i - activeTrade.entryIndex
        });
        inTrade = false;
        activeTrade = null;
      }
      continue;
    }

    // Reconstrucción causal explícita
    const slice1h = klines1h.slice(0, i + 1);
    const valid4h = klines4h.filter(k => k[6] <= current1hTime);
    const valid1d = klines1d.filter(k => k[6] <= current1hTime);

    const sig = generateSignal(slice1h, slice1h.length - 1, valid4h, valid1d);

    if (sig.signal === 'BUY' || sig.signal === 'SELL') {
      const nextCandleOpen = parseFloat(klines1h[i + 1][1]);
      const atr = sig.atr || (nextCandleOpen * 0.015);

      const slDist = 1.5 * atr;
      const riskAmount = slDist;
      const tpDist = 2.0 * riskAmount;

      let slPrice = 0, tpPrice = 0;
      if (sig.signal === 'BUY') {
        slPrice = nextCandleOpen - slDist;
        tpPrice = nextCandleOpen + tpDist;
      } else {
        slPrice = nextCandleOpen + slDist;
        tpPrice = nextCandleOpen - tpDist;
      }

      inTrade = true;
      activeTrade = {
        type: sig.signal,
        entryPrice: nextCandleOpen,
        sl: slPrice,
        tp: tpPrice,
        riskAmount: riskAmount,
        entryIndex: i + 1
      };
    }
  }

  const totalTrades = trades.length;
  if (totalTrades === 0) {
    return { totalTrades: 0, resolvedWinRate: "0%", expiredRate: "0%", profitFactor: 0, expectancyR: "0.00R", netR: "0.00R", maxDrawdownR: "0.00R", maxDrawdownAccount: "0.00%" };
  }

  let wins = 0, losses = 0, expired = 0;
  let grossProfitR = 0, grossLossR = 0;
  let cumR = 0, peakR = 0, maxDrawdownR = 0;

  // Cálculo acumulativo con precisión flotante total
  trades.forEach(t => {
    cumR += t.r;
    if (cumR > peakR) peakR = cumR;
    const dd = peakR - cumR;
    if (dd > maxDrawdownR) maxDrawdownR = dd;

    if (t.result === 'WIN') {
      wins++;
      grossProfitR += t.r;
    } else if (t.result === 'LOSS') {
      losses++;
      grossLossR += Math.abs(t.r);
    } else if (t.result === 'EXPIRED') {
      expired++;
      if (t.r > 0) grossProfitR += t.r;
      else if (t.r < 0) grossLossR += Math.abs(t.r);
    }
  });

  const resolvedTrades = wins + losses;
  const netR = grossProfitR - grossLossR;

  const resolvedWinRate = resolvedTrades > 0 ? ((wins / resolvedTrades) * 100).toFixed(1) : "0.0";
  const expiredRate = ((expired / totalTrades) * 100).toFixed(1);

  const profitFactor = grossLossR > 0 ? (grossProfitR / grossLossR).toFixed(2) : grossProfitR.toFixed(2);
  const expectancyR = (netR / totalTrades).toFixed(2);
  const maxDrawdownAccountPercent = (maxDrawdownR * riskPerTradePercent).toFixed(2);

  const startDate = formatDate(klines1h[0][0]);
  const endDate = formatDate(klines1h[klines1h.length - 1][0]);

  // Formateo visual a 2 decimales solo en la presentación final
  return {
    period: `${startDate} -> ${endDate}`,
    totalTrades,
    wins,
    losses,
    expired,
    resolvedWinRate: `${resolvedWinRate}%`,
    expiredRate: `${expiredRate}%`,
    profitFactor: parseFloat(profitFactor),
    expectancyR: `${expectancyR}R`,
    netR: `${netR.toFixed(2)}R`,
    maxDrawdownR: `-${maxDrawdownR.toFixed(2)}R`,
    maxDrawdownAccount: `-${maxDrawdownAccountPercent}%`,
    grossProfitR: `${grossProfitR.toFixed(2)}R`,
    grossLossR: `${grossLossR.toFixed(2)}R`
  };
}

// --- TELEGRAM ---
async function sendTelegramAlert(message) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
    await axios.post(url, {
      chat_id: TELEGRAM_CHAT_ID,
      text: message,
      parse_mode: 'HTML'
    });
  } catch (err) {
    console.error('Error enviando a Telegram:', err.message);
  }
}

// --- ENDPOINTS ---

app.get('/api/test-telegram', async (req, res) => {
  try {
    await sendTelegramAlert('🚨 <b>PRUEBA BOT 1H</b>\n\nConexión con Telegram 100% verificada.');
    res.json({ status: 'ok', message: 'Mensaje enviado.' });
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

app.get('/api/signals', async (req, res) => {
  try {
    const results = await Promise.all(SYMBOLS.map(async (symbol) => {
      try {
        const [k1h, k4h, k1d] = await Promise.all([
          fetchKlines(symbol, '1h', 200),
          fetchKlines(symbol, '4h', 200),
          fetchKlines(symbol, '1d', 250)
        ]);

        const closed1h = k1h.slice(0, -1);
        const closed4h = k4h.slice(0, -1);
        const closed1d = k1d.slice(0, -1);

        const lastIdx = closed1h.length - 1;
        const sigData = generateSignal(closed1h, lastIdx, closed4h, closed1d);
        const livePrice = parseFloat(k1h[k1h.length - 1][4]);

        return {
          symbol,
          signal: sigData.signal,
          price: livePrice,
          rsi: sigData.rsi ? parseFloat(sigData.rsi.toFixed(1)) : 50.0,
          macro: sigData.macro || 'NEUTRAL',
          trend: sigData.trend || 'NEUTRAL',
          estado: 'Activo'
        };
      } catch (err) {
        return {
          symbol,
          signal: 'HOLD',
          price: 0,
          rsi: 50.0,
          macro: 'NEUTRAL',
          trend: 'NEUTRAL',
          estado: 'Error'
        };
      }
    }));

    res.json(results);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// BACKTEST INDIVIDUAL (Predeterminado 1.500 velas para la web, admite hasta 15.000 via URL)
app.get('/api/backtest', async (req, res) => {
  try {
    const symbol = req.query.symbol || 'BTCUSDT';
    const targetCandles = parseInt(req.query.candles) || 1500;
    const riskPercent = parseFloat(req.query.risk) || 1.0;

    const dailyCandles = Math.max(350, Math.ceil(targetCandles / 24) + 200);
    const h4Candles = Math.max(150, Math.ceil(targetCandles / 4) + 50);

    const [k1h, k4h, k1d] = await Promise.all([
      fetchLongHistory(symbol, '1h', targetCandles),
      fetchLongHistory(symbol, '4h', h4Candles),
      fetchLongHistory(symbol, '1d', dailyCandles)
    ]);

    const report = runCleanBacktest(k1h, k4h, k1d, riskPercent);
    res.json({
      symbol,
      timeframe: '1H',
      candlesAnalyzed: k1h.length,
      approxDays: Math.round(k1h.length / 24),
      report
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// MATRIZ MULTI-ACTIVO (Predeterminado 1.500 velas para la web, admite hasta 15.000 via URL)
app.get('/api/backtest-all', async (req, res) => {
  try {
    const targetCandles = parseInt(req.query.candles) || 1500;
    const riskPercent = parseFloat(req.query.risk) || 1.0;
    const comparisonResults = [];

    const dailyCandles = Math.max(350, Math.ceil(targetCandles / 24) + 200);
    const h4Candles = Math.max(150, Math.ceil(targetCandles / 4) + 50);

    for (const symbol of SYMBOLS) {
      const [k1h, k4h, k1d] = await Promise.all([
        fetchLongHistory(symbol, '1h', targetCandles),
        fetchLongHistory(symbol, '4h', h4Candles),
        fetchLongHistory(symbol, '1d', dailyCandles)
      ]);

      const report = runCleanBacktest(k1h, k4h, k1d, riskPercent);
      comparisonResults.push({
        symbol,
        period: report.period,
        trades: report.totalTrades,
        winRateTP_SL: report.resolvedWinRate,
        expiredRate: report.expiredRate,
        profitFactor: report.profitFactor,
        expectancyR: report.expectancyR,
        netR: report.netR,
        maxDrawdownR: report.maxDrawdownR,
        maxDrawdownAccount: report.maxDrawdownAccount
      });
    }

    res.json({
      title: "MATRIZ DE VALIDACIÓN MULTI-ACTIVO",
      approxDays: Math.round(targetCandles / 24),
      matrix: comparisonResults
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// MONITOREO EN SEGUNDO PLANO
let lastAlerts = {};

async function monitorMarket() {
  try {
    for (const symbol of SYMBOLS) {
      const [k1h, k4h, k1d] = await Promise.all([
        fetchKlines(symbol, '1h', 200),
        fetchKlines(symbol, '4h', 200),
        fetchKlines(symbol, '1d', 250)
      ]);

      const closed1h = k1h.slice(0, -1);
      const closed4h = k4h.slice(0, -1);
      const closed1d = k1d.slice(0, -1);

      const lastIdx = closed1h.length - 1;
      const sigData = generateSignal(closed1h, lastIdx, closed4h, closed1d);

      if (sigData.signal === 'BUY' || sigData.signal === 'SELL') {
        const alertKey = `${symbol}_${sigData.signal}_${closed1h[lastIdx][0]}`;
        if (!lastAlerts[alertKey]) {
          lastAlerts[alertKey] = true;
          const msg = `🚨 <b>SEÑAL DETECTADA EN VIVO (1H)</b>\n\n` +
                      `<b>Activo:</b> #${symbol.replace('USDT', '')}\n` +
                      `<b>Acción:</b> ${sigData.signal === 'BUY' ? '🟢 COMPRA (BUY)' : '🔴 VENTA (SELL)'}\n` +
                      `<b>Cierre Señal:</b> $${sigData.price}\n` +
                      `<b>RSI (1H):</b> ${sigData.rsi ? sigData.rsi.toFixed(1) : '-'}\n` +
                      `<b>Sesgo Macro (1D):</b> ${sigData.macro}\n` +
                      `<b>Tendencia (4H):</b> ${sigData.trend}\n\n` +
                      `🎯 <b>Objetivo (TP):</b> 2.0R\n` +
                      `🛡️ <b>Stop Loss (SL):</b> 1.5x ATR`;
          await sendTelegramAlert(msg);
        }
      }
    }
  } catch (err) {
    console.error('Error en monitoreo:', err.message);
  }
}

setInterval(monitorMarket, 5 * 60 * 1000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor 1H activo en puerto ${PORT}`);
  monitorMarket();
});
