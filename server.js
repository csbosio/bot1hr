const express = require('express');
const cron = require('node-cron');

const app = express();
const PORT = process.env.PORT || 3000;

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const monitoredCrypto = {
  'BTC': 'BTCUSDT',
  'ETH': 'ETHUSDT',
  'SOL': 'SOLUSDT',
  'BNB': 'BNBUSDT'
};

let lastSignalBySymbol = {};

async function fetchKlines(symbol, interval, limit = 300) {
  try {
    const res = await fetch(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
    return await res.json();
  } catch (e) {
    return null;
  }
}

function calcEMA(closes, period) {
  if (!closes || closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b) / period;
  for (let i = period; i < closes.length; i++) ema = closes[i] * k + ema * (1 - k);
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
  return avgLoss === 0 ? 100 : 100 - (100 / (1 + (avgGain / avgLoss)));
}

function calcATR(klines, period = 14) {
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

async function sendTelegramNotification(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.error('Faltan configurar las variables de entorno TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID');
    return;
  }
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text, parse_mode: 'HTML' })
    });
  } catch (e) {
    console.error('Error enviando notificacion a Telegram:', e);
  }
}

async function analyzeAsset(key, symbol) {
  const klines1h = await fetchKlines(symbol, '1h', 300);
  const klines4h = await fetchKlines(symbol, '4h', 300);
  const klines1d = await fetchKlines(symbol, '1d', 300);

  if (!klines1h || !klines4h || !klines1d) return;

  const closes1h = klines1h.slice(0, -1).map(k => parseFloat(k[4]));
  const closes4h = klines4h.slice(0, -1).map(k => parseFloat(k[4]));
  const closes1d = klines1d.slice(0, -1).map(k => parseFloat(k[4]));

  const lastClose = closes1h[closes1h.length - 1];
  const ema20 = calcEMA(closes1h, 20);
  const ema50 = calcEMA(closes1h, 50);
  const rsi = calcRSI(closes1h, 14);
  const atr = calcATR(klines1h.slice(0, -1), 14);

  const ema200_1d = calcEMA(closes1d, 200);
  const ema20_4h = calcEMA(closes4h, 20);
  const ema50_4h = calcEMA(closes4h, 50);

  const macroBuy = closes1d[closes1d.length - 1] > ema200_1d && closes4h[closes4h.length - 1] > ema20_4h && ema20_4h > ema50_4h;
  const macroSell = closes1d[closes1d.length - 1] < ema200_1d && closes4h[closes4h.length - 1] < ema20_4h && ema20_4h < ema50_4h;

  let signal = 'HOLD';
  if (lastClose > ema20 && ema20 > ema50 && rsi >= 48 && rsi <= 65 && macroBuy) signal = 'BUY';
  if (lastClose < ema20 && ema20 < ema50 && rsi >= 43 && rsi <= 55 && macroSell) signal = 'SELL';

  if (signal !== 'HOLD' && lastSignalBySymbol[key] !== signal) {
    lastSignalBySymbol[key] = signal;

    const sl = signal === 'BUY' ? lastClose - (atr * 1.2) : lastClose + (atr * 1.5);
    const tp1 = signal === 'BUY' ? lastClose + (atr * 1.0) : lastClose - (atr * 1.0);
    const tp2 = signal === 'BUY' ? lastClose + (atr * 2.0) : lastClose - (atr * 2.0);
    const tp3 = signal === 'BUY' ? lastClose + (atr * 3.0) : lastClose - (atr * 3.0);

    const fmt = (val) => val > 1000 ? val.toFixed(2) : val.toFixed(4);
    const emoji = signal === 'BUY' ? '🟢' : '🔴';

    const msg = `${emoji} <b>NUEVA SEÑAL ${signal} - ${key} (1H) [24/7]</b>\n\n` +
                `💵 <b>Precio:</b> $${fmt(lastClose)}\n` +
                `🛑 <b>SL:</b> $${fmt(sl)}\n` +
                `🎯 <b>TP1:</b> $${fmt(tp1)}\n` +
                `🎯 <b>TP2:</b> $${fmt(tp2)}\n` +
                `🎯 <b>TP3:</b> $${fmt(tp3)}`;

    await sendTelegramNotification(msg);
  }
}

cron.schedule('*/5 * * * *', async () => {
  console.log('🔍 Ejecutando análisis programado:', new Date().toISOString());
  for (const [key, symbol] of Object.entries(monitoredCrypto)) {
    await analyzeAsset(key, symbol);
  }
});

app.get('/ping', (req, res) => res.send('Bot OK'));
app.use(express.static('.'));

app.listen(PORT, () => {
  console.log(`Servidor iniciado en puerto ${PORT}`);
});
