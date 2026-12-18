import React, { useState, useMemo, useCallback, useRef } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  AreaChart,
  Area,
  BarChart,
  ComposedChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceDot,
  ReferenceLine,
} from "recharts";
import { Trash2, Plus, TrendingUp, TrendingDown, Activity, FlaskConical } from "lucide-react";
import MARKET_DATA from "./data/market_data.json";
import USDTWD from "./data/usdtwd.json";
import FED_RATES from "./data/fed_rates.json";
import US_CPI from "./data/us_cpi.json";
import US_PCE from "./data/us_pce.json";
import US_CORE_PCE from "./data/us_core_pce.json";

/* ---------- 市場設定 ----------
   資料來自 Excel 的各市場分頁（scripts/parse-xlsx.mjs 轉成 market_data.json）：
   標的清單由欄位自動偵測，之後在 Excel 新增 ETF 欄位即可出現在下拉選單，不需改程式。 */
const MARKET_META = {
  TW: { label: "台股", defaultBull: "00631L", defaultBear: "00635U", defaultSignal: "0050", vixLookback: 1000 },
};
const assetShort = (k) => (k === "CASH" ? "現金" : k === "USD" ? "美元" : k);

// 手動新增策略使用的色盤：刻意避開下方 5 個預設策略各自固定的顏色，避免圖表撞色
// 自訂策略線色：與五組範本策略（藍／洋紅／黃／綠／紅）以及對照組（白／淺青／淺橘…）彼此拉開色相
const RUN_COLORS = ["#26d0ce", "#ff9f43", "#a78bfa", "#b8f04a", "#ff80ab", "#d6d6d6"];
// 對照組（Buy & Hold）：亮色＋不同虛線樣式，避免和實線策略混淆
const BENCH_COLORS = { "0050": "#ffffff", "00631L": "#8ae6ff", "00635U": "#ffcf8a", "00713": "#d0b3ff", "00632R": "#ffa3a3", "2546": "#c8ff7a", "2330": "#ff9ecb", SPY: "#ffffff", SSO: "#8ae6ff", GLD: "#ffcf8a" };
const BENCH_DASHES = ["7 4", "2 3", "9 3 2 3", "4 4"];
const BENCH_PALETTE = ["#ffffff", "#8ae6ff", "#ffcf8a", "#d0b3ff", "#ffa3a3", "#b5ffb0"];
const benchColor = (k, idx) => BENCH_COLORS[k] || BENCH_PALETTE[idx % BENCH_PALETTE.length];
const MAX_RUNS = 12; // 7 個預設策略（含測試中的 Hybrid III／IV）＋最多 5 組自訂比較

const THEME = {
  bg: "#0a0e14",
  panel: "#10161d",
  panelAlt: "#131b23",
  border: "#202932",
  borderSoft: "#171e26",
  text: "#e7edf3",
  textMuted: "#8a97a6",
  textFaint: "#55626f",
  heading: "#c9a688", // 標題：暖沙色
  accent: "#c9805f", // 主色點綴：暖陶土
  teal: "#34d399", // 語意用綠（正報酬／多方）
  rose: "#ff6b6b",
  gold: "#fbbf24",
};
const FONT_SANS = "'Noto Sans TC', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const FONT_MONO = "'JetBrains Mono', ui-monospace, 'SF Mono', 'Cascadia Code', Menlo, monospace";
const FONT_HEAD = "'Space Grotesk', 'Noto Sans TC', ui-sans-serif, sans-serif";

/* ---------- 資料前處理 ---------- */
function buildDataset(mk) {
  // mk: { dates, anchor, rollYield, vix, assets: { 代號: { c: 收盤價[], o: 開盤價[] | null } } }
  const { dates, rollYield, vix } = mk;
  const n = dates.length;
  const retOf = (arr) => {
    const r = new Array(n).fill(0);
    for (let i = 1; i < n; i++) {
      r[i] = arr[i - 1] > 0 ? (arr[i] - arr[i - 1]) / arr[i - 1] : 0;
    }
    return r;
  };
  const prices = {};
  const opens = {};
  const returns = { CASH: new Array(n).fill(0) };
  const assetInfo = {};
  for (const key of Object.keys(mk.assets)) {
    const { c, o } = mk.assets[key];
    prices[key] = c;
    if (o) opens[key] = o;
    returns[key] = retOf(c);
    // 偵測上市前的「佔位資料」：開頭連續不變的價格（Excel 內以第一筆有效價回填）。
    // validFromIdx = 價格第一次變動的前一天；之前的報酬為 0%，不是真實行情。
    const firstChange = c.findIndex((v, i) => i > 0 && (v !== c[0] || (o && o[i] !== o[0])));
    const validFromIdx = firstChange === -1 ? n - 1 : Math.max(0, firstChange - 1);
    assetInfo[key] = { tradeable: !!o, validFromIdx, validFromDate: dates[validFromIdx] };
  }
  const assetKeys = Object.keys(assetInfo).filter((k) => assetInfo[k].tradeable); // 可輪動持有
  const signalKeys = Object.keys(assetInfo); // 可作為均線訊號標的
  // 對照組（Buy & Hold）：可輪動標的＋只有收盤價的個股（2330，不能輪動但可做買進持有對照）
  const benchKeys = [...assetKeys, ...(assetInfo["2330"] && !assetInfo["2330"].tradeable ? ["2330"] : [])];
  return { dates, prices, opens, rollYield, vix, returns, n, assetInfo, assetKeys, benchKeys, signalKeys, anchor: mk.anchor };
}

// 模組層級只計算一次（各市場各一份），供元件初始 state（含開機自動載入的預設策略）共用
const DATASETS = {};
for (const k of Object.keys(MARKET_DATA)) DATASETS[k] = buildDataset(MARKET_DATA[k]);
const MARKET_KEYS = Object.keys(DATASETS);
const INITIAL_DATASET = DATASETS.TW;
// 各市場「可選擇的最早回測起始日」＝錨點標的（0050）真正開始有行情的那天
const marketFloorDate = (ds) => ds.dates[ds.assetInfo[ds.anchor].validFromIdx];

/* ---------- 訊號計算 ---------- */
function computeSMA(arr, period) {
  const n = arr.length;
  const out = new Array(n).fill(null);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += arr[i];
    if (i >= period) sum -= arr[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function computeMASignal(closePrices, openPrices, period, biasPctThreshold, priceBasis) {
  const n = closePrices.length;
  const biasThresh = biasPctThreshold / 100;
  const sig = new Array(n).fill(null);
  if (priceBasis === "open") {
    // 對應「MA Rotation II」：以「當日開盤價」與「當日開盤 + 前(period-1)日收盤」的均線比較，
    // 可在當日開盤時就取得訊號（不需等到當日收盤）。
    for (let t = period - 1; t < n; t++) {
      let sum = openPrices[t];
      for (let k = 1; k <= period - 1; k++) sum += closePrices[t - k];
      const ma = sum / period;
      if (ma === 0) continue;
      const price = openPrices[t];
      const bias = (price - ma) / ma;
      sig[t] = price > ma ? (bias < biasThresh ? "BULL" : "BEAR") : "BEAR";
    }
  } else {
    // 對應「MA Rotation」：標準以收盤價計算的簡單移動平均
    const ma = computeSMA(closePrices, period);
    for (let i = 0; i < n; i++) {
      if (ma[i] == null) continue;
      const bias = (closePrices[i] - ma[i]) / ma[i];
      sig[i] = closePrices[i] > ma[i] ? (bias < biasThresh ? "BULL" : "BEAR") : "BEAR";
    }
  }
  return sig;
}

function percentileLinear(sortedArr, pct) {
  const n = sortedArr.length;
  if (n === 0) return null;
  if (n === 1) return sortedArr[0];
  const idx = (pct / 100) * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sortedArr[lo] + (sortedArr[hi] - sortedArr[lo]) * frac;
}

function computeRollingSortedWindows(rollYield, lookback) {
  // 昂貴的排序步驟獨立出來，供同一 lookback 的不同門檻設定重複利用（PBO 網格搜尋時大幅加速）
  const n = rollYield.length;
  const windows = new Array(n).fill(null);
  for (let i = lookback - 1; i < n; i++) {
    windows[i] = rollYield.slice(i - lookback + 1, i + 1).sort((a, b) => a - b);
  }
  return windows;
}

function computeVixSignalFromSorted(rollYield, sortedWindows, lookback, mode, highPct, lowPct, extremeLowPct) {
  const n = rollYield.length;
  const raw = new Array(n).fill(null);
  for (let i = lookback - 1; i < n; i++) {
    const window = sortedWindows[i];
    const high = percentileLinear(window, highPct);
    const value = rollYield[i];
    if (value > high) {
      raw[i] = "BULL";
    } else if (mode === "advanced") {
      const extremeLow = percentileLinear(window, extremeLowPct);
      const low = percentileLinear(window, lowPct);
      if (value < extremeLow) raw[i] = "BULL";
      else if (value < low) raw[i] = "INERTIA";
      else raw[i] = "BEAR";
    } else {
      raw[i] = "BEAR";
    }
  }
  // 慣性區(INERTIA)：沿用前一天已解析出的訊號
  const sig = new Array(n).fill(null);
  let prevResolved = null;
  for (let i = 0; i < n; i++) {
    if (raw[i] == null) continue;
    if (raw[i] === "INERTIA") {
      sig[i] = prevResolved != null ? prevResolved : "BEAR";
    } else {
      sig[i] = raw[i];
    }
    prevResolved = sig[i];
  }
  return sig;
}

/* 「抄底日」遮罩：RollYield 落在近 lookback 天的極低分位以下（且不屬於高位多方）的日子。
   僅在進階模式（有極低分位規則）下有意義；簡易模式回傳全 false。 */
function computeVixBtdMask(rollYield, sortedWindows, lookback, mode, highPct, extremeLowPct) {
  const n = rollYield.length;
  const mask = new Array(n).fill(false);
  if (mode !== "advanced") return mask;
  for (let i = lookback - 1; i < n; i++) {
    const w = sortedWindows[i];
    if (rollYield[i] > percentileLinear(w, highPct)) continue;
    if (rollYield[i] < percentileLinear(w, extremeLowPct)) mask[i] = true;
  }
  return mask;
}

// 合併方式的實際解析：HOLD_BTD＝HOLD 並啟用抄底特例；btdOverride 旗標可對任一合併方式額外啟用
function resolveCombine(cfg) {
  const isHoldBtd = cfg.combineMode === "HOLD_BTD";
  return { mode: isHoldBtd ? "HOLD" : cfg.combineMode, btd: isHoldBtd || !!cfg.btdOverride };
}

function computeVixSignal(rollYield, lookback, mode, highPct, lowPct, extremeLowPct) {
  const sortedWindows = computeRollingSortedWindows(rollYield, lookback);
  return computeVixSignalFromSorted(rollYield, sortedWindows, lookback, mode, highPct, lowPct, extremeLowPct);
}

/* btdMask（可選）：抄底日強制為多方，並成為 HOLD 規則的「前一日已解析訊號」；其餘日子照原規則。 */
function combineSignals(sigA, sigB, mode, btdMask) {
  const n = sigA.length;
  const out = new Array(n).fill(null);
  let prevResolved = null;
  for (let i = 0; i < n; i++) {
    if (sigA[i] == null || sigB[i] == null) continue;
    if (btdMask && btdMask[i]) {
      out[i] = "BULL";
    } else if (mode === "AND") {
      out[i] = sigA[i] === "BULL" && sigB[i] === "BULL" ? "BULL" : "BEAR";
    } else if (mode === "OR") {
      out[i] = sigA[i] === "BULL" || sigB[i] === "BULL" ? "BULL" : "BEAR";
    } else {
      // HOLD：訊號相同時採用該訊號；訊號分歧時維持前一日已解析出的訊號（不輪動）
      if (sigA[i] === sigB[i]) {
        out[i] = sigA[i];
      } else {
        out[i] = prevResolved != null ? prevResolved : "BEAR";
      }
    }
    prevResolved = out[i];
  }
  return out;
}

/* ---------- 回測執行 ----------
   輪動發生時（持有標的與前一日不同）以「開盤價」進場：
     equity = 前日equity
              × (1+隔夜報酬：舊標的 前日收盤→今日開盤)
              × (1-賣出成本：手續費+證交稅，若舊標的非現金)
              × (1-買進成本：手續費，若新標的非現金)
              × (1+盤中報酬：新標的 今日開盤→今日收盤)
   未輪動時沿用一般收盤對收盤報酬，不產生交易成本。
   同時記錄每一段「持倉區間」（trades）：從某次輪動買進到下次輪動賣出視為一筆交易，
   進出場equity皆已扣除當次手續費/證交稅，可直接算出該筆交易的真實報酬率。
------------------------------------------------------------ */
function runBacktest(dataset, signal, bullAsset, bearAsset, costConfig) {
  const { n, dates, returns, prices, opens } = dataset;
  const commissionRate = (costConfig?.commissionRate ?? 0) / 100;
  const taxRate = (costConfig?.taxRate ?? 0) / 100;
  const equity = new Array(n).fill(1);
  const appliedAsset = new Array(n).fill("CASH");
  let trades = 0;
  let totalCostDrag = 0; // 累計因交易成本損失的權益（相對值，粗估）

  const tradeList = [];
  let openTrade = null; // { asset, entryDate, entryIdx, entryEquity }

  for (let i = 1; i < n; i++) {
    const prevAsset = appliedAsset[i - 1];
    const prevSignal = signal[i - 1];
    const requiredAsset = prevSignal == null ? "CASH" : prevSignal === "BULL" ? bullAsset : bearAsset;

    if (requiredAsset === prevAsset) {
      const ret = requiredAsset === "CASH" ? 0 : returns[requiredAsset][i];
      equity[i] = equity[i - 1] * (1 + ret);
    } else {
      const overnightRet =
        prevAsset === "CASH" ? 0 : (opens[prevAsset][i] - prices[prevAsset][i - 1]) / prices[prevAsset][i - 1];
      const intradayRet =
        requiredAsset === "CASH" ? 0 : (prices[requiredAsset][i] - opens[requiredAsset][i]) / opens[requiredAsset][i];
      const sellCost = prevAsset === "CASH" ? 0 : commissionRate + taxRate;
      const buyCost = requiredAsset === "CASH" ? 0 : commissionRate;

      let eq = equity[i - 1] * (1 + overnightRet);
      const eqAfterOvernight = eq;
      eq = eq * (1 - sellCost); // 賣出舊倉（若有）
      const eqAfterSell = eq;

      if (prevAsset !== "CASH" && openTrade) {
        tradeList.push({
          asset: openTrade.asset,
          entryDate: openTrade.entryDate,
          exitDate: dates[i],
          entryEquity: openTrade.entryEquity,
          exitEquity: eqAfterSell,
          returnPct: eqAfterSell / openTrade.entryEquity - 1,
          holdingDays: i - openTrade.entryIdx,
          open: false,
        });
        openTrade = null;
      }

      eq = eq * (1 - buyCost); // 買進新倉（若有）
      totalCostDrag += eqAfterOvernight - eq;

      if (requiredAsset !== "CASH") {
        openTrade = { asset: requiredAsset, entryDate: dates[i], entryIdx: i, entryEquity: eq };
      }

      eq = eq * (1 + intradayRet);
      equity[i] = eq;
      trades += 1;
    }
    appliedAsset[i] = requiredAsset;
  }

  // 資料結尾時若仍持有部位，列為「未平倉」交易（以最後一天equity作為暫估出場值）
  if (openTrade) {
    tradeList.push({
      asset: openTrade.asset,
      entryDate: openTrade.entryDate,
      exitDate: dates[n - 1],
      entryEquity: openTrade.entryEquity,
      exitEquity: equity[n - 1],
      returnPct: equity[n - 1] / openTrade.entryEquity - 1,
      holdingDays: n - 1 - openTrade.entryIdx,
      open: true,
    });
  }

  return { equity, appliedAsset, trades, totalCostDrag, tradeList };
}

function buyHoldCurve(dataset, asset) {
  const { n, returns } = dataset;
  const equity = new Array(n).fill(1);
  for (let i = 1; i < n; i++) {
    equity[i] = equity[i - 1] * (1 + returns[asset][i]);
  }
  return equity;
}

function sliceAndNormalize(equity, startIdx, endIdx) {
  const base = equity[startIdx];
  const out = [];
  for (let i = startIdx; i <= endIdx; i++) out.push(equity[i] / base);
  return out;
}

function computeStats(equitySlice, tradesInRange, riskFreeRatePct) {
  const n = equitySlice.length;
  const totalReturn = equitySlice[n - 1] / equitySlice[0] - 1;
  const tradingDays = n - 1;
  const years = tradingDays / 252;
  const cagr = years > 0 ? Math.pow(equitySlice[n - 1] / equitySlice[0], 252 / tradingDays) - 1 : 0;
  const dailyReturns = [];
  for (let i = 1; i < n; i++) dailyReturns.push(equitySlice[i] / equitySlice[i - 1] - 1);
  const mean = dailyReturns.reduce((a, b) => a + b, 0) / (dailyReturns.length || 1);
  const variance =
    dailyReturns.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (dailyReturns.length || 1);
  const dailyStd = Math.sqrt(variance);
  const annualVol = dailyStd * Math.sqrt(252);
  const annualRet = mean * 252;
  const rf = riskFreeRatePct / 100;
  const sharpe = annualVol > 0 ? (annualRet - rf) / annualVol : 0;

  // Sortino ratio：以日化無風險利率為 MAR，只取下方（低於 MAR）的波動
  const dailyMAR = rf / 252;
  const downsideSqSum = dailyReturns.reduce((a, r) => {
    const d = Math.min(r - dailyMAR, 0);
    return a + d * d;
  }, 0);
  const downsideDeviation = Math.sqrt(downsideSqSum / (dailyReturns.length || 1)) * Math.sqrt(252);
  const sortino = downsideDeviation > 0 ? (annualRet - rf) / downsideDeviation : null;

  let peak = equitySlice[0];
  let maxDD = 0;
  let ulcerSqSum = 0;
  for (const e of equitySlice) {
    if (e > peak) peak = e;
    const dd = (e - peak) / peak;
    if (dd < maxDD) maxDD = dd;
    ulcerSqSum += (dd * 100) * (dd * 100);
  }
  const ulcerIndex = Math.sqrt(ulcerSqSum / n); // 以「%」為單位的均方根回撤深度
  const upi = ulcerIndex > 0 ? (cagr * 100 - riskFreeRatePct) / ulcerIndex : null; // Ulcer Performance Index (Martin Ratio)

  const winRate =
    dailyReturns.length > 0 ? dailyReturns.filter((r) => r > 0).length / dailyReturns.length : 0;
  const calmar = maxDD !== 0 ? cagr / Math.abs(maxDD) : null;
  return { totalReturn, cagr, annualVol, sharpe, sortino, maxDD, ulcerIndex, upi, winRate, calmar, trades: tradesInRange,
    tradeFreqDays: tradesInRange > 0 ? tradingDays / tradesInRange : null };
}

/* ---------- 交易區間分析（依每次輪動的持倉區間）---------- */
function computeTradeStats(trades) {
  const closed = trades.filter((t) => !t.open);
  if (closed.length === 0) {
    return { tradeCount: 0, winRate: null, avgWin: null, avgLoss: null, plRatio: null, expectancy: null };
  }
  const wins = closed.filter((t) => t.returnPct > 0);
  const losses = closed.filter((t) => t.returnPct <= 0);
  const winRate = wins.length / closed.length;
  const avgWin = wins.length > 0 ? wins.reduce((a, t) => a + t.returnPct, 0) / wins.length : 0;
  const avgLoss = losses.length > 0 ? losses.reduce((a, t) => a + t.returnPct, 0) / losses.length : 0;
  const plRatio = avgLoss !== 0 ? Math.abs(avgWin / avgLoss) : null;
  const expectancy = winRate * avgWin + (1 - winRate) * avgLoss;
  return { tradeCount: closed.length, winRate, avgWin, avgLoss, plRatio, expectancy };
}

/* 皮爾森相關係數（PBO 候選策略相關性使用） */
function pearsonCorr(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  let sumX = 0, sumY = 0;
  for (let i = 0; i < n; i++) { sumX += xs[i]; sumY += ys[i]; }
  const meanX = sumX / n, meanY = sumY / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX, dy = ys[i] - meanY;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/* ============================================================
   Alpha 分析（單因子 CAPM）
   策略超額報酬 ＝ α ＋ β × 基準超額報酬 ＋ 誤差（超額＝日報酬 − 無風險利率/252）。
   t 值用 Newey-West（Bartlett 核）異質變異與自相關一致標準誤，落後 5 期。
   另算：資訊比率、上下行 β（β⁺／β⁻，虛擬變數迴歸）、Treynor-Mazuy 的 γ（凸性／擇時）。
   ============================================================ */
function matInvert(A) {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c];
    for (let j = 0; j < 2 * n; j++) M[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      if (f !== 0) for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((row) => row.slice(n));
}
function olsHac(X, y, L = 5) {
  const n = X.length;
  const k = X[0].length;
  const XtX = Array.from({ length: k }, () => new Array(k).fill(0));
  const Xty = new Array(k).fill(0);
  for (let t = 0; t < n; t++) {
    for (let i = 0; i < k; i++) {
      Xty[i] += X[t][i] * y[t];
      for (let j = 0; j < k; j++) XtX[i][j] += X[t][i] * X[t][j];
    }
  }
  const inv = matInvert(XtX);
  if (!inv) return null;
  const beta = inv.map((row) => row.reduce((acc, v, j) => acc + v * Xty[j], 0));
  const e = X.map((row, t) => y[t] - row.reduce((acc, v, j) => acc + v * beta[j], 0));
  const S = Array.from({ length: k }, () => new Array(k).fill(0));
  for (let t = 0; t < n; t++) {
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) S[i][j] += e[t] * e[t] * X[t][i] * X[t][j];
  }
  for (let l = 1; l <= L; l++) {
    const w = 1 - l / (L + 1);
    for (let t = l; t < n; t++) {
      const g = e[t] * e[t - l] * w;
      for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) S[i][j] += g * (X[t][i] * X[t - l][j] + X[t - l][i] * X[t][j]);
    }
  }
  // V = (X'X)^-1 S (X'X)^-1
  const tmp = inv.map((row) => S[0].map((_, j) => row.reduce((acc, v, m) => acc + v * S[m][j], 0)));
  const V = tmp.map((row) => inv[0].map((_, j) => row.reduce((acc, v, m) => acc + v * inv[m][j], 0)));
  return { beta, V };
}
/* rS、rB：同一組交易日的策略／基準日報酬；rf：年化無風險利率（小數） */
function computeAlphaStats(rS, rB, rf) {
  const n = rS.length;
  if (n < 60) return null;
  const rfd = rf / 252;
  const y = rS.map((v) => v - rfd);
  const x = rB.map((v) => v - rfd);
  const capm = olsHac(x.map((v) => [1, v]), y);
  if (!capm) return null;
  const alpha = capm.beta[0] * 252;
  const tAlpha = capm.beta[0] / Math.sqrt(capm.V[0][0]);
  const beta = capm.beta[1];
  // 資訊比率：(策略 − 基準) 年化報酬 / 追蹤誤差
  const d = rS.map((v, i) => v - rB[i]);
  const dm = d.reduce((a, b) => a + b, 0) / n;
  const dsd = Math.sqrt(d.reduce((a, b) => a + (b - dm) * (b - dm), 0) / (n - 1));
  const ir = dsd > 0 ? (dm * 252) / (dsd * Math.sqrt(252)) : null;
  // 上下行 β：β⁺（基準超額報酬>0 的日子）、β⁻（≤0）；差值以虛擬變數迴歸 + HAC 檢定
  const ud = olsHac(x.map((v) => (v > 0 ? [1, 0, 0, v] : [0, 1, v, 0])), y);
  let betaUp = null, betaDn = null, betaDiff = null, tDiff = null;
  if (ud) {
    betaDn = ud.beta[2];
    betaUp = ud.beta[3];
    betaDiff = betaUp - betaDn;
    const c = [0, 0, -1, 1];
    let v = 0;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) v += c[i] * ud.V[i][j] * c[j];
    tDiff = v > 0 ? betaDiff / Math.sqrt(v) : null;
  }
  // Treynor-Mazuy：y = α + β x + γ x²
  const tm = olsHac(x.map((v) => [1, v, v * v]), y);
  const tmAlpha = tm ? tm.beta[0] * 252 : null;
  const gamma = tm ? tm.beta[2] : null;
  const tGamma = tm ? tm.beta[2] / Math.sqrt(tm.V[2][2]) : null;
  return { n, alpha, tAlpha, beta, ir, betaUp, betaDn, betaDiff, tDiff, tmAlpha, gamma, tGamma };
}

/* ============================================================
   共用：由一組完整設定(cfg)建立一個可加入比較清單的 run 物件。
   handleAddRun（手動加入）與預設策略（開機自動載入／按鈕載入）皆呼叫此函式，
   確保計算邏輯（含交易明細、IC序列）完全一致。
   ============================================================ */
/* ---------- FED 週期防禦：升息期且策略持空方標的時，改持美元 ----------
   制度＝「最近一次調整利率的方向」（升息期／降息期），FOMC 決議日（美東）的下一個台股交易日起生效。
   美元報酬＝USD/TWD 日報酬 +（聯邦基金利率 − 利差）/252；進出美元各扣一次換匯成本（單邊）。
   僅作用於權益曲線：appliedAsset／交易明細仍以原本的空方標的記錄，並另外回傳 usdMask（哪些日子實際持有美元）。 */
const fedUsdCache = new WeakMap();
function getFedUsdSeries(dataset) {
  if (fedUsdCache.has(dataset)) return fedUsdCache.get(dataset);
  const { dates, n } = dataset;
  const fx = new Array(n).fill(null);
  let j = 0;
  let last = USDTWD.close[0];
  for (let i = 0; i < n; i++) {
    while (j < USDTWD.dates.length && USDTWD.dates[j] <= dates[i]) {
      last = USDTWD.close[j];
      j++;
    }
    fx[i] = last;
  }
  const ret = fx.map((v, i) => (i === 0 ? 0 : v / fx[i - 1] - 1));
  const hike = new Array(n).fill(false);
  const ff = new Array(n).fill(FED_RATES.initialMid / 100);
  let d = 0;
  let mid = FED_RATES.initialMid;
  let regime = false;
  for (let i = 0; i < n; i++) {
    while (d < FED_RATES.decisions.length && FED_RATES.decisions[d][0] < dates[i]) {
      const nm = FED_RATES.decisions[d][1];
      regime = nm > mid;
      mid = nm;
      d++;
    }
    hike[i] = regime;
    ff[i] = mid / 100;
  }
  const align = (releases) => {
    const arr = new Array(n).fill(null);
    let c = 0;
    let cv = null;
    for (let i = 0; i < n; i++) {
      while (c < releases.length && releases[c][0] <= dates[i]) {
        cv = releases[c][1];
        c++;
      }
      arr[i] = cv;
    }
    return arr;
  };
  const infl = { CPI: align(US_CPI.releases), PCE: align(US_PCE.releases), CORE_PCE: align(US_CORE_PCE.releases) };
  const out = { ret, hike, ff, infl };
  fedUsdCache.set(dataset, out);
  return out;
}

// 美元部位 ETF 收盤價對齊到回測日期（上市前＝null）。
//   ETF682：00682U（富邦美元指數 ETF，追蹤 DXY 期貨指數，流動性差）
//   ETF865：00865B（國泰US短期公債 ETF，台幣計價不避險＝USD/TWD＋短天期美債利息，流動性較佳）
// 使用資料檔（Stock_data_collection.xlsx）內的對應欄位（每日自動更新）；資料檔沒有該欄位則全程 null（不啟用）。
const USD_ETFS = {
  ETF682: { key: "00682U", listing: "2017-03-14", defaultSlip: 1 },
  ETF865: { key: "00865B", listing: "2019-11-26", defaultSlip: 0.1 },
  // 混合：00865B 上市（2019-11-26）起持 00865B，之前（00682U 2017-03-14 上市後）持 00682U；上市前兩者都不存在則不啟用
  ETF865X: { key: "00865B", listing: "2017-03-14", defaultSlip: 0.1, preKey: "00682U", preSlip: 1, switchDate: "2019-11-26" },
};
// 第 i 天美元 ETF 單邊額外滑價（小數）：混合模式在 00865B 上市前用 00682U 的滑價（preSlip，預設 1%）
function usdSlipAt(dataset, cfg, i) {
  const info = USD_ETFS[cfg.fedUsdAsset ?? "FX"];
  if (info && info.preKey && dataset.dates[i] < info.switchDate) return (cfg.fedUsdSlipPre ?? info.preSlip) / 100;
  return (cfg.fedUsdSlip ?? usdEtfSlipDefault(cfg)) / 100;
}
const isUsdEtf = (cfg) => !!USD_ETFS[cfg.fedUsdAsset ?? "FX"];
const usdEtfSlipDefault = (cfg) => (USD_ETFS[cfg.fedUsdAsset ?? "FX"] || USD_ETFS.ETF682).defaultSlip;
const usdEtfName = (cfg) => (USD_ETFS[cfg.fedUsdAsset ?? "FX"] || USD_ETFS.ETF682).key;
const usdEtfCache = new WeakMap();
function getUsdEtfSeries(dataset, cfg) {
  const info = USD_ETFS[cfg.fedUsdAsset ?? "FX"] || USD_ETFS.ETF682;
  let m = usdEtfCache.get(dataset);
  if (!m) usdEtfCache.set(dataset, (m = {}));
  const mkey = (inf) => (inf.preKey ? inf.key + "+" + inf.preKey : inf.key);
  if (m[mkey(info)]) return m[mkey(info)];
  const { dates, n } = dataset;
  const px = new Array(n).fill(null);
  const own = dataset.prices && dataset.prices[info.key];
  if (info.preKey) {
    // 串接：switchDate 前用 00682U，switchDate 起用 00865B（以切換日 00682U 價位為基準縮放，切換日報酬沿用 00682U）
    const pre = dataset.prices && dataset.prices[info.preKey];
    let scale = null;
    for (let i = 0; i < n; i++) {
      if (dates[i] < info.switchDate) {
        if (pre && dates[i] >= info.listing && pre[i] > 0) px[i] = pre[i];
      } else if (own && own[i] > 0) {
        if (scale == null) {
          if (px[i - 1] == null || !(pre && pre[i] > 0)) { scale = -1; }
          else scale = pre[i] / own[i];
        }
        if (scale > 0) px[i] = own[i] * scale;
        else px[i] = null;
      }
    }
    return (m[mkey(info)] = px);
  }
  if (own) for (let i = 0; i < n; i++) px[i] = dates[i] >= info.listing && own[i] > 0 ? own[i] : null;
  return (m[info.key] = px);
}

/* ---------- 升息期 00635U 趨勢篩選----------
   升息期且 Hybrid 持空方標的（00635U）時：前一日 00635U 收盤在自己的 N 日均線之上才持 00635U；
   破線則賣出 00635U，先持台幣現金 wait 天（T+2 交割），之後若仍破線才換成美元（USD/TWD＋利息，換匯單邊成本 fedUsdCost）；
   轉回 00635U（或回到多方）時換回。非升息期的防禦段維持持 00635U。
   進出 00635U 計手續費（買）／手續費＋證交稅（賣）。近似：以收盤對收盤計。 */
function applyGoldFilterOverlay(dataset, equity, appliedAsset, bearAsset, cfg) {
  const { n } = dataset;
  const fx = getFedUsdSeries(dataset);
  const hikeFlags = getHikeFlags(fx, cfg);
  const G = dataset.prices[bearAsset];
  const L = Math.max(2, Math.round(cfg.fedGoldMA ?? 60));
  const comm = (cfg.commissionRate ?? 0.1425) / 100;
  const tax = (cfg.taxRate ?? 0.1) / 100;
  const fxc = (cfg.fedUsdCost ?? 0.3) / 100;
  const spread = (cfg.fedUsdSpread ?? 0.5) / 100;
  const useEtf = isUsdEtf(cfg); // 破線改持美元 ETF（00682U／00865B，交易所掛牌，免換匯、免 T+2 等待）
  const etf = useEtf ? getUsdEtfSeries(dataset, cfg) : null;
  const etfName = usdEtfName(cfg);
  const wait = useEtf ? 0 : Math.max(0, Math.round(cfg.fedUsdWait ?? 2));
  const ma = new Array(n).fill(null);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += G[i];
    if (i >= L) acc -= G[i - L];
    if (i >= L - 1) ma[i] = acc / L;
  }
  const usdMask = new Array(n).fill(false);
  const usdLabel = new Array(n).fill(null);
  const eq = new Array(n).fill(1);
  let prev = "gold";
  let since = 0;
  for (let i = 1; i < n; i++) {
    let r = equity[i] / equity[i - 1] - 1;
    if (appliedAsset[i] !== bearAsset) {
      prev = "gold";
      since = 0;
      eq[i] = eq[i - 1] * (1 + r);
      continue;
    }
    const filterOn = hikeFlags[i];
    const etfOk = !useEtf || (etf[i] != null && etf[i - 1] != null); // 美元 ETF 上市前不啟用篩選
    const goldOK = !filterOn || !etfOk || (ma[i - 1] != null && G[i - 1] > ma[i - 1]);
    let h;
    if (goldOK) {
      h = "gold";
      since = 0;
    } else {
      since++;
      h = since > wait ? "usd" : "cash";
    }
    if (useEtf) {
      if (h === "gold") {
        if (prev === "usd") r -= comm + tax + usdSlipAt(dataset, cfg, i) + comm; // 賣美元 ETF（手續費＋證交稅＋滑價）＋買 00635U（手續費）
      } else {
        r = etf[i] / etf[i - 1] - 1; // 收盤對收盤（近似）
        if (prev === "gold") r -= comm + tax + comm + usdSlipAt(dataset, cfg, i); // 賣 00635U（手續費＋證交稅）＋買美元 ETF（手續費＋滑價）
      }
    } else if (h === "gold") {
      if (prev !== "gold") r -= comm + (prev === "usd" ? fxc : 0);
    } else if (h === "cash") {
      r = -(prev === "gold" ? comm + tax : prev === "usd" ? fxc : 0);
    } else {
      const ru = (1 + fx.ret[i]) * (1 + Math.max(0, fx.ff[i] - spread) / 252) - 1;
      r = ru - (prev === "gold" ? comm + tax + fxc : prev === "cash" ? fxc : 0);
    }
    if (h !== "gold") {
      usdMask[i] = true;
      usdLabel[i] = h === "usd" ? (useEtf ? etfName : "USD") : "CASH";
    }
    prev = h;
    eq[i] = eq[i - 1] * (1 + r);
  }
  return { equity: eq, usdMask, usdLabel };
}

// 升息期旗標；若啟用通膨條件，另需美國通膨年增率（CPI／PCE／核心 PCE，已公布的最新值）≥ 門檻才算
function getHikeFlags(fx, cfg) {
  if (!cfg.fedCpiFilter) return fx.hike;
  const th = cfg.fedCpiMin ?? 3;
  const series = fx.infl[cfg.fedInflSrc ?? "PCE"] || fx.infl.PCE;
  return fx.hike.map((h, i) => h && series[i] != null && series[i] >= th);
}

function applyFedUsdOverlay(dataset, equity, appliedAsset, bearAsset, cfg) {
  if (cfg.fedGoldFilter) return applyGoldFilterOverlay(dataset, equity, appliedAsset, bearAsset, cfg);
  const { n } = dataset;
  const fx = getFedUsdSeries(dataset);
  const hikeFlags = getHikeFlags(fx, cfg);
  const useEtf = isUsdEtf(cfg);
  const etf = useEtf ? getUsdEtfSeries(dataset, cfg) : null;
  const cost = (cfg.fedUsdCost ?? 0.3) / 100;
  const spread = (cfg.fedUsdSpread ?? 0.5) / 100;
  const comm = (cfg.commissionRate ?? 0.1425) / 100;
  const tax = (cfg.taxRate ?? 0.1) / 100;
  const w = Math.min(1, Math.max(0, (cfg.fedUsdWeight ?? 100) / 100)); // 防禦段中「美元」的比重（其餘仍持空方標的）
  const hikeOnly = !!cfg.fedUsdHikeOnly; // true＝僅升息期；false＝所有防禦段
  const usdMask = new Array(n).fill(false);
  const eq = new Array(n).fill(1);
  const wait = Math.max(0, Math.round(cfg.fedUsdWait ?? 0)); // 賣出多方後的 T+2 交割等待：防禦段前 wait 天，美元部位暫以台幣現金持有
  let prevShare = 0;
  let prevUsd = 0;
  let segDay = 0; // 目前連續持空方標的的第幾天
  for (let i = 1; i < n; i++) {
    segDay = appliedAsset[i] === bearAsset ? segDay + 1 : 0;
    const listed = !useEtf || (etf[i] != null && etf[i - 1] != null); // 美元 ETF 上市前不啟用
    const share = appliedAsset[i] === bearAsset && (!hikeOnly || hikeFlags[i]) && listed ? w : 0;
    usdMask[i] = share > 0;
    let r = equity[i] / equity[i - 1] - 1;
    const inCash = !useEtf && wait > 0 && share > 0 && segDay <= wait; // 等待交割期間：該比重持台幣現金（報酬 0、尚未換匯）
    if (inCash) {
      r = (1 - share) * r - (segDay === 1 ? share * (comm + tax) : 0); // 多方賣出成本仍要付（該比重沒買空方標的）
    } else if (share > 0) {
      const ru = useEtf
        ? etf[i] / etf[i - 1] - 1 // 近似：以收盤對收盤計（進出場日的開盤價效果忽略）
        : (1 + fx.ret[i]) * (1 + Math.max(0, fx.ff[i] - spread) / 252) - 1;
      r = (1 - share) * r + share * ru;
    }
    const usdShare = inCash ? 0 : share; // 真正持有美元的比重（換匯成本只對它的變動計）
    const d = useEtf ? share - prevShare : usdShare - prevUsd;
    if (useEtf) { const sl = usdSlipAt(dataset, cfg, i); r -= d > 0 ? d * (comm + sl) : -d * (comm + tax + sl); } // 買：手續費＋滑價；賣：手續費＋證交稅＋滑價
    else r -= cost * Math.abs(d);
    prevShare = share;
    prevUsd = usdShare;
    eq[i] = eq[i - 1] * (1 + r);
  }
  return { equity: eq, usdMask };
}

/* ============================================================
   Hybrid IV：MA 集成 ＋ 偏離帶 ＋ Hybrid III 美元覆蓋（測試中）
   1. 集成：cfg.ensembleMAs（預設 40/50/60/70/80）各自跑完整 Hybrid 訊號（MA＋BIAS、VIX HOLD、BTD），
      00631L 目標權重＝看多的比例，其餘持空方標的（00635U）。
   2. 偏離帶：目標權重（0.1 級距）與目前持倉相差 > cfg.ensembleBand 才調整；目標為 0 或 1（全數一致）時一律到位。
   3. 美元覆蓋：同 Hybrid III（升息期＋PCE≥門檻＋00635U 前日收盤≤自己的 N 日均線），空方部位改持美元 ETF。
   成交：t 日訊號、t+1 開盤成交；換倉日＝舊部位隔夜報酬 ×（1−賣出成本）×（1−買進成本）× 新部位盤中報酬，
   未換倉日以收盤對收盤計（權重視為固定，不計漂移再平衡成本）。 */
function computeEnsembleWeights(signals, band) {
  const n = signals[0].length;
  const k = signals.length;
  const held = new Array(n).fill(null);
  let prev = null;
  for (let i = 0; i < n; i++) {
    let known = false;
    let bull = 0;
    for (let j = 0; j < k; j++) {
      if (signals[j][i] != null) known = true;
      if (signals[j][i] === "BULL") bull++;
    }
    if (!known) continue;
    const t = Math.round((bull / k) * 10) / 10;
    let w;
    if (prev == null || t === 0 || t === 1) w = t;
    else if (Math.abs(t - prev) > band + 1e-9) w = t;
    else w = prev;
    held[i] = w;
    prev = w;
  }
  return held;
}

// 美元覆蓋旗標：第 i 天的空方部位是否改持美元 ETF（判斷只用到 i-1 日以前的資料）
function computeUsdTrigger(dataset, cfg, etf) {
  const { n } = dataset;
  const out = new Array(n).fill(false);
  if (!(cfg.fedUsdEnabled && cfg.fedGoldFilter && etf)) return out;
  const fx = getFedUsdSeries(dataset);
  const hikeFlags = getHikeFlags(fx, cfg);
  const G = dataset.prices[cfg.bearAsset];
  const L = Math.max(2, Math.round(cfg.fedGoldMA ?? 60));
  const ma = new Array(n).fill(null);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += G[i];
    if (i >= L) acc -= G[i - L];
    if (i >= L - 1) ma[i] = acc / L;
  }
  for (let i = 1; i < n; i++) {
    const etfOk = etf[i] != null && etf[i - 1] != null;
    const goldOK = ma[i - 1] != null && G[i - 1] > ma[i - 1];
    out[i] = !!hikeFlags[i] && etfOk && !goldOK;
  }
  return out;
}

function runEnsembleBacktest(dataset, held, cfg, usdActive, etf) {
  const { n, dates, prices, opens, returns } = dataset;
  const comm = (cfg.commissionRate ?? 0) / 100;
  const tax = (cfg.taxRate ?? 0) / 100;
  const slipAt = (i) => (etf ? usdSlipAt(dataset, cfg, i) : 0);
  const bull = cfg.bullAsset;
  const bear = cfg.bearAsset;
  const USD = "__USD__";
  const px = (a) => (a === USD ? etf : prices[a]);
  const opx = (a) => (a === USD ? etf : opens[a] || prices[a]);
  const sellRate = (a, i) => comm + tax + (a === USD ? slipAt(i) : 0);
  const buyRate = (a, i) => comm + (a === USD ? slipAt(i) : 0);
  const posAt = (i) => {
    // 第 i 天持有的部位：{資產: 比重}；held[i-1] 為前一日收盤決定的 00631L 權重
    const w = held[i - 1];
    if (w == null) return {};
    const sleeve = usdActive[i] ? USD : bear;
    const o = {};
    if (w > 0) o[bull] = w;
    if (w < 1) o[sleeve] = (o[sleeve] || 0) + (1 - w);
    return o;
  };
  const equity = new Array(n).fill(1);
  const appliedAsset = new Array(n).fill("CASH");
  const weights = new Array(n).fill(null);
  const usdMask = new Array(n).fill(false);
  const usdLabel = new Array(n).fill(null);
  let trades = 0;
  let totalCostDrag = 0;
  const tradeList = [];
  let openTrade = null;
  let pos = {};
  for (let i = 1; i < n; i++) {
    const np = posAt(i);
    const w = held[i - 1];
    weights[i] = w;
    const dom = w == null ? "CASH" : w >= 0.5 ? bull : bear;
    const same = Object.keys(np).length === Object.keys(pos).length && Object.keys(np).every((a) => Math.abs((pos[a] || 0) - np[a]) < 1e-12);
    if (same) {
      let r = 0;
      for (const a of Object.keys(np)) r += np[a] * (a === USD ? etf[i] / etf[i - 1] - 1 : returns[a][i]);
      equity[i] = equity[i - 1] * (1 + r);
    } else {
      let ov = 0;
      for (const a of Object.keys(pos)) ov += pos[a] * ((opx(a)[i] - px(a)[i - 1]) / px(a)[i - 1]);
      let sellC = 0;
      let buyC = 0;
      const assets = new Set([...Object.keys(pos), ...Object.keys(np)]);
      for (const a of assets) {
        const d = (np[a] || 0) - (pos[a] || 0);
        if (d > 1e-12) buyC += d * buyRate(a, i);
        else if (d < -1e-12) sellC += -d * sellRate(a, i);
      }
      let id = 0;
      for (const a of Object.keys(np)) id += np[a] * ((px(a)[i] - opx(a)[i]) / opx(a)[i]);
      const e0 = equity[i - 1] * (1 + ov);
      const eAfterSell = e0 * (1 - sellC);
      const eAfterBuy = eAfterSell * (1 - buyC);
      totalCostDrag += e0 - eAfterBuy;
      // 逐筆交易：以「主要持倉（權重≥0.5 的一方）」變化切段
      const prevDom = appliedAsset[i - 1];
      if (dom !== prevDom) {
        if (prevDom !== "CASH" && openTrade) {
          tradeList.push({
            asset: openTrade.asset,
            entryDate: openTrade.entryDate,
            exitDate: dates[i],
            entryEquity: openTrade.entryEquity,
            exitEquity: eAfterSell,
            returnPct: eAfterSell / openTrade.entryEquity - 1,
            holdingDays: i - openTrade.entryIdx,
            open: false,
          });
          openTrade = null;
        }
        if (dom !== "CASH") openTrade = { asset: dom, entryDate: dates[i], entryIdx: i, entryEquity: eAfterBuy };
      }
      equity[i] = eAfterBuy * (1 + id);
      if (Math.abs((held[i - 1] ?? 0) - (i >= 2 ? held[i - 2] ?? 0 : 0)) > 1e-12 || (i === 1 && w != null)) trades += 1;
    }
    appliedAsset[i] = dom;
    if (np[USD] > 0) {
      usdMask[i] = true;
      usdLabel[i] = np[USD] >= 1 - 1e-12 ? usdEtfName(cfg) : usdEtfName(cfg) + "/" + bull;
    }
    pos = np;
  }
  if (openTrade) {
    tradeList.push({
      asset: openTrade.asset,
      entryDate: openTrade.entryDate,
      exitDate: dates[n - 1],
      entryEquity: openTrade.entryEquity,
      exitEquity: equity[n - 1],
      returnPct: equity[n - 1] / openTrade.entryEquity - 1,
      holdingDays: n - 1 - openTrade.entryIdx,
      open: true,
    });
  }
  return { equity, appliedAsset, weights, usdMask, usdLabel, trades, totalCostDrag, tradeList };
}

function buildRunFromConfig(dataset, cfg, name, color, lastAssetEndIdx) {
  let sigA = null;
  let sigB = null;
  if (cfg.maEnabled) {
    const sa = cfg.signalAsset || dataset.anchor;
    sigA = computeMASignal(dataset.prices[sa], dataset.opens[sa] || dataset.prices[sa], cfg.maPeriod, cfg.maBias, cfg.maPriceBasis || "close");
  }
  let btdMask = null;
  const comb = resolveCombine(cfg);
  if (cfg.vixEnabled) {
    const windows = computeRollingSortedWindows(dataset.rollYield, cfg.vixLookback);
    sigB = computeVixSignalFromSorted(dataset.rollYield, windows, cfg.vixLookback, cfg.vixMode, cfg.vixHigh, cfg.vixLow, cfg.vixExtremeLow);
    if (comb.btd && cfg.maEnabled) btdMask = computeVixBtdMask(dataset.rollYield, windows, cfg.vixLookback, cfg.vixMode, cfg.vixHigh, cfg.vixExtremeLow);
  }
  let finalSignal = cfg.maEnabled && cfg.vixEnabled ? combineSignals(sigA, sigB, comb.mode, btdMask) : cfg.maEnabled ? sigA : sigB;

  // Hybrid IV：MA 集成＋偏離帶＋美元覆蓋（測試中）
  let ens = null;
  if (cfg.ensembleMAs && cfg.ensembleMAs.length && cfg.maEnabled) {
    const sa = cfg.signalAsset || dataset.anchor;
    const sigs = cfg.ensembleMAs.map((p) => {
      const a = computeMASignal(dataset.prices[sa], dataset.opens[sa] || dataset.prices[sa], p, cfg.maBias, cfg.maPriceBasis || "close");
      return cfg.vixEnabled ? combineSignals(a, sigB, comb.mode, btdMask) : a;
    });
    const held = computeEnsembleWeights(sigs, cfg.ensembleBand ?? 0.3);
    const etf = cfg.fedUsdEnabled && isUsdEtf(cfg) ? getUsdEtfSeries(dataset, cfg) : null;
    const usdActive = computeUsdTrigger(dataset, cfg, etf);
    ens = runEnsembleBacktest(dataset, held, cfg, usdActive, etf);
    finalSignal = held.map((w) => (w == null ? null : w >= 0.5 ? "BULL" : "BEAR")); // 持倉統計用「主要持倉」訊號
    ens.held = held;
  }

  const bt =
    ens ||
    runBacktest(dataset, finalSignal, cfg.bullAsset, cfg.bearAsset, {
      commissionRate: cfg.commissionRate,
      taxRate: cfg.taxRate,
    });
  const { appliedAsset, trades, tradeList } = bt;
  let equity = bt.equity;
  let usdMask = ens ? ens.usdMask : null;
  let usdLabel = ens ? ens.usdLabel : null;
  if (!ens && cfg.fedUsdEnabled && dataset.anchor === "0050") {
    const ov = applyFedUsdOverlay(dataset, bt.equity, appliedAsset, cfg.bearAsset, cfg);
    equity = ov.equity;
    usdMask = ov.usdMask;
    usdLabel = ov.usdLabel || null;
  }

  const endIdx = lastAssetEndIdx == null ? dataset.n - 1 : lastAssetEndIdx;
  let lastAsset = null;
  for (let i = endIdx; i >= 0; i--) {
    if (ens && ens.weights[i] != null) {
      const w = ens.weights[i];
      const sleeve = usdMask && usdMask[i] ? usdEtfName(cfg) : cfg.bearAsset;
      lastAsset = w >= 1 ? cfg.bullAsset : w <= 0 ? sleeve : `${cfg.bullAsset} ${Math.round(w * 100)}%／${sleeve} ${Math.round((1 - w) * 100)}%`;
      break;
    }
    if (appliedAsset[i]) {
      lastAsset = usdLabel && usdLabel[i] ? usdLabel[i] : usdMask && usdMask[i] ? (isUsdEtf(cfg) ? ((cfg.fedUsdWeight ?? 100) >= 100 ? usdEtfName(cfg) : usdEtfName(cfg) + "/" + appliedAsset[i]) : (cfg.fedUsdWeight ?? 100) >= 100 ? "USD" : "USD/" + appliedAsset[i]) : appliedAsset[i];
      break;
    }
  }

  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name,
    color,
    config: { ...cfg },
    equity,
    appliedAsset,
    usdMask,
    usdLabel,
    trades,
    tradeList,
    lastAsset,
    weights: ens ? ens.weights : null,
  };
}

/* ============================================================
   預設策略：對應「台股波動率輪換策略儀表板」每日追蹤的 5 種策略
   （來源：00631L_00635U_MARS_VRS_Hybrid.xlsx 之公式解析）
   ============================================================ */
const PRESET_BASE = {
  bullAsset: "00631L",
  bearAsset: "00635U",
  riskFreeRate: 1.5,
  commissionRate: 0.1425, // 標準（未折扣）手續費率；如有broker折扣可自行調整
  taxRate: 0.1,
};
const PRESETS_HYBRID_CFG = {
  ...PRESET_BASE,
  maEnabled: true,
  maPeriod: 60,
  maBias: 20,
  maPriceBasis: "open",
  vixEnabled: true,
  vixLookback: 1000,
  vixMode: "advanced",
  vixHigh: 28,
  vixLow: 1,
  vixExtremeLow: 0.5,
  combineMode: "HOLD",
  btdOverride: true,
};

const PRESETS = [
  {
    id: "ma_rotation",
    name: "MA Rotation (0050 60MA+BIAS)",
    color: "#4c9dff",
    config: {
      ...PRESET_BASE,
      maEnabled: true,
      maPeriod: 60,
      maBias: 20,
      maPriceBasis: "close",
      vixEnabled: false,
      vixLookback: 1000,
      vixMode: "advanced",
      vixHigh: 28,
      vixLow: 1,
      vixExtremeLow: 0.5,
      combineMode: "AND",
    },
  },
  {
    id: "ma_rotation_ii",
    name: "MA Rotation II (0050 60MA+BIAS)",
    color: "#ff5fd2",
    config: {
      ...PRESET_BASE,
      maEnabled: true,
      maPeriod: 60,
      maBias: 20,
      maPriceBasis: "open",
      vixEnabled: false,
      vixLookback: 1000,
      vixMode: "advanced",
      vixHigh: 28,
      vixLow: 1,
      vixExtremeLow: 0.5,
      combineMode: "AND",
    },
  },
  {
    id: "vix_btd",
    name: "VIX Rotation+BTD (R4Y28_4Y.5)",
    color: "#ffd23f",
    config: {
      ...PRESET_BASE,
      maEnabled: false,
      maPeriod: 60,
      maBias: 20,
      maPriceBasis: "close",
      vixEnabled: true,
      vixLookback: 1000,
      vixMode: "advanced",
      vixHigh: 28,
      vixLow: 1,
      vixExtremeLow: 0.5,
      combineMode: "AND",
    },
  },
  {
    id: "hybrid",
    name: "MARS+VRS Hybrid",
    color: "#2ee59d",
    config: {
      ...PRESET_BASE,
      maEnabled: true,
      maPeriod: 60,
      maBias: 20,
      maPriceBasis: "open",
      vixEnabled: true,
      vixLookback: 1000,
      vixMode: "advanced",
      vixHigh: 28,
      vixLow: 1,
      vixExtremeLow: 0.5,
      combineMode: "HOLD",
      btdOverride: true, // 2026-11-21 起：BTD 特例併入 Hybrid（VIX 極低分位抄底日強制多方）
    },
  },
  {
    id: "hybrid_ii",
    name: "MARS+VRS Hybrid II",
    color: "#ff5252",
    config: {
      ...PRESET_BASE,
      maEnabled: true,
      maPeriod: 60,
      maBias: 20,
      maPriceBasis: "open",
      vixEnabled: true,
      vixLookback: 1000,
      vixMode: "advanced",
      vixHigh: 28,
      vixLow: 1,
      vixExtremeLow: 0.5,
      combineMode: "OR",
    },
  },
  {
    id: "hybrid_iii",
    name: "MARS+VRS Hybrid III",
    color: "#ff8a65",
    // Hybrid + FED 升息期且 PCE 年增率≥3% 時，防禦段 00635U 跌破 60MA → 改持 00865B（美元；00865B 上市前用 00682U）
    config: {
      ...PRESETS_HYBRID_CFG,
      fedUsdEnabled: true,
      fedUsdAsset: "ETF865X",
      fedUsdHikeOnly: true,
      fedUsdSlip: 0.1,
      fedGoldFilter: true,
      fedGoldMA: 60,
      fedCpiFilter: true,
      fedInflSrc: "PCE",
      fedCpiMin: 3,
    },
  },
  {
    id: "hybrid_iv",
    name: "MARS+VRS Hybrid IV（測試中）",
    color: "#c084fc",
    // MA40–80 五組完整 Hybrid 訊號集成（00631L 權重＝看多比例）＋偏離帶 0.3＋Hybrid III 美元覆蓋（美元 ETF 用 00865B）
    config: {
      ...PRESETS_HYBRID_CFG,
      ensembleMAs: [40, 50, 60, 70, 80],
      ensembleBand: 0.3,
      fedUsdEnabled: true,
      fedUsdAsset: "ETF865X",
      fedUsdHikeOnly: true,
      fedUsdSlip: 0.1,
      fedGoldFilter: true,
      fedGoldMA: 60,
      fedCpiFilter: true,
      fedInflSrc: "PCE",
      fedCpiMin: 3,
    },
  },
];

/* ============================================================
   回測過擬合機率 (PBO) — Combinatorially Symmetric Cross-Validation
   參考：Bailey, Borwein, López de Prado, Zhu (2015)
   ============================================================ */
function getAvailableParams(draft) {
  const opts = [];
  if (draft.maEnabled) {
    opts.push({ key: "maPeriod", label: "均線天數", isInt: true, defMin: 20, defMax: 120 });
    opts.push({ key: "maBias", label: "乖離率門檻(%)", isInt: false, defMin: 5, defMax: 40 });
  }
  if (draft.vixEnabled) {
    opts.push({ key: "vixLookback", label: "VIX滾動視窗(天)", isInt: true, defMin: 504, defMax: 1512 });
    opts.push({ key: "vixHigh", label: "VIX高分位門檻(%)", isInt: false, defMin: 15, defMax: 45 });
    if (draft.vixMode === "advanced") {
      opts.push({ key: "vixLow", label: "VIX低分位門檻(%)", isInt: false, defMin: 0.5, defMax: 5 });
      opts.push({ key: "vixExtremeLow", label: "VIX極低分位門檻(%)", isInt: false, defMin: 0.1, defMax: 2 });
    }
  }
  return opts;
}

function linspace(min, max, steps, isInt) {
  const s = Math.max(1, Math.round(steps));
  if (s === 1) return [isInt ? Math.round(min) : min];
  const out = [];
  for (let i = 0; i < s; i++) {
    let v = min + ((max - min) * i) / (s - 1);
    if (isInt) v = Math.round(v);
    out.push(v);
  }
  return Array.from(new Set(out));
}

function sharpeLike(returns) {
  const n = returns.length;
  if (n === 0) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / n;
  const variance = returns.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n;
  const std = Math.sqrt(variance);
  if (std === 0) return mean === 0 ? 0 : mean > 0 ? 1e9 : -1e9;
  return mean / std;
}

function kCombinations(n, k) {
  const result = [];
  const combo = new Array(k);
  function backtrack(start, depth) {
    if (depth === k) { result.push(combo.slice()); return; }
    for (let i = start; i <= n - (k - depth); i++) {
      combo[depth] = i;
      backtrack(i + 1, depth + 1);
    }
  }
  backtrack(0, 0);
  return result;
}

function histogram(values, bins = 14) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return [{ bin: min, count: values.length }];
  const width = (max - min) / bins;
  const counts = new Array(bins).fill(0);
  for (const v of values) {
    let idx = Math.floor((v - min) / width);
    if (idx >= bins) idx = bins - 1;
    if (idx < 0) idx = 0;
    counts[idx]++;
  }
  return counts.map((c, i) => ({ bin: min + i * width, label: (min + i * width).toFixed(2), count: c }));
}

/* 報酬分布比較：固定寬度分箱（每格 5 個百分點），依所有策略的報酬範圍自動延伸覆蓋 */
const RETURN_DIST_BIN_WIDTH = 0.05;

// Silverman's rule of thumb 頻寬：對極端分布（標準差被離群值撐大）改用 std 與 IQR/1.34 取小者
function silvermanBandwidth(sortedValues) {
  const n = sortedValues.length;
  if (n < 2) return null;
  const mean = sortedValues.reduce((a, b) => a + b, 0) / n;
  const variance = sortedValues.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1);
  const std = Math.sqrt(variance);
  const iqr = percentileLinear(sortedValues, 75) - percentileLinear(sortedValues, 25);
  const spread = iqr > 0 ? Math.min(std, iqr / 1.34) : std;
  if (!(spread > 0)) return null;
  const h = 0.9 * spread * Math.pow(n, -1 / 5);
  return h > 0 ? h : null;
}

function kdeDensityAt(sortedValues, bandwidth, x) {
  const n = sortedValues.length;
  if (n === 0 || !bandwidth) return null;
  let sum = 0;
  for (const v of sortedValues) {
    const z = (x - v) / bandwidth;
    sum += Math.exp(-0.5 * z * z);
  }
  return sum / (n * bandwidth * Math.sqrt(2 * Math.PI));
}

function buildReturnDistribution(runsData, binWidth = RETURN_DIST_BIN_WIDTH) {
  const statsByRun = {};
  let hasData = false;

  // 第一輪：先算每個策略自身的統計量（十分位、Max/Min/平均/標準差），與分箱無關
  for (const r of runsData) {
    const n = r.values.length;
    const sorted = [...r.values].sort((a, b) => a - b);
    let mean = null, std = null, min = null, max = null;
    const deciles = [];
    if (n > 0) {
      mean = sorted.reduce((a, b) => a + b, 0) / n;
      std = n > 1 ? Math.sqrt(sorted.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1)) : 0;
      min = sorted[0];
      max = sorted[n - 1];
      for (let p = 10; p <= 90; p += 10) deciles.push({ p, value: percentileLinear(sorted, p) });
      hasData = true;
    }
    statsByRun[r.id] = { id: r.id, name: r.name, color: r.color, tradeCount: n, mean, std, min, max, deciles, sorted };
  }

  if (!hasData) return { points: [], hasData: false, statsByRun };

  // 所有策略共用同一組「每格 5 個百分點」的固定分箱，範圍依全部策略的報酬極值自動延伸
  const all = runsData.flatMap((r) => r.values);
  const lo = Math.floor(Math.min(...all) / binWidth) * binWidth;
  const hi = Math.ceil(Math.max(...all) / binWidth) * binWidth;
  const numBins = Math.max(1, Math.round((hi - lo) / binWidth));

  const points = [];
  for (let i = 0; i < numBins; i++) {
    const binLo = lo + i * binWidth;
    const binHi = binLo + binWidth;
    points.push({ bin: `${(binLo * 100).toFixed(0)}~${(binHi * 100).toFixed(0)}%`, center: binLo + binWidth / 2 });
  }

  for (const r of runsData) {
    const st = statsByRun[r.id];
    const n = st.tradeCount;
    // 當交易報酬高度集中（如大量近乎相同金額的停損出場）時，IQR 可能塌縮到接近 0，
    // 導致 Silverman 頻寬失真為近似 0；設下限（分箱寬度的 1/4）避免 KDE 曲線退化成看不見的尖峰。
    const rawBandwidth = n > 1 ? silvermanBandwidth(st.sorted) : null;
    const bandwidth = rawBandwidth ? Math.max(rawBandwidth, binWidth / 4) : null;
    const counts = new Array(numBins).fill(0);
    for (const v of r.values) {
      let idx = Math.floor((v - lo) / binWidth);
      if (idx >= numBins) idx = numBins - 1;
      if (idx < 0) idx = 0;
      counts[idx]++;
    }
    points.forEach((pt, i) => {
      pt[r.id] = n > 0 ? (counts[i] / n) * 100 : 0;
      const density = bandwidth ? kdeDensityAt(st.sorted, bandwidth, pt.center) : null;
      pt[`${r.id}__kde`] = density == null ? null : density * binWidth * 100;
    });
  }

  return { points, hasData, statsByRun };
}

function cartesianProduct(paramDefs) {
  let combos = [{}];
  for (const p of paramDefs) {
    const next = [];
    for (const c of combos) {
      for (const v of p.values) next.push({ ...c, [p.key]: v });
    }
    combos = next;
  }
  return combos;
}

/* ---------- 常態分布輔助函式（供 Deflated Sharpe Ratio 使用） ---------- */
function normCDF(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const t = 1 / (1 + p * ax);
  const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-ax * ax);
  return 0.5 * (1 + sign * y);
}

function invNormCDF(p) {
  // Acklam 有理逼近法，誤差約 1e-9
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pLow = 0.02425, pHigh = 1 - pLow;
  let q, r;
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= pHigh) {
    q = p - 0.5;
    r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
}

function computeSkewKurtosis(returns) {
  const n = returns.length;
  const mean = returns.reduce((a, b) => a + b, 0) / n;
  let m2 = 0, m3 = 0, m4 = 0;
  for (const r of returns) {
    const d = r - mean;
    m2 += d * d; m3 += d * d * d; m4 += d * d * d * d;
  }
  m2 /= n; m3 /= n; m4 /= n;
  const std = Math.sqrt(m2);
  const skew = std > 0 ? m3 / (std * std * std) : 0;
  const kurt = std > 0 ? m4 / (std * std * std * std) : 3;
  return { skew, kurt };
}

/* 候選策略間平均報酬相關係數：N 較大時以隨機抽樣估計，避免 O(N^2) 全配對造成運算爆炸 */
function estimateAvgPairwiseCorr(returnsMatrix, maxSamples = 3000) {
  const N = returnsMatrix.length;
  if (N < 2) return null;
  const totalPairs = (N * (N - 1)) / 2;
  let sum = 0, cnt = 0;
  if (totalPairs <= maxSamples) {
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const c = pearsonCorr(returnsMatrix[i], returnsMatrix[j]);
        if (c != null) { sum += c; cnt++; }
      }
    }
  } else {
    for (let k = 0; k < maxSamples; k++) {
      const i = Math.floor(Math.random() * N);
      let j = Math.floor(Math.random() * N);
      if (j === i) j = (j + 1) % N;
      const c = pearsonCorr(returnsMatrix[i], returnsMatrix[j]);
      if (c != null) { sum += c; cnt++; }
    }
  }
  return cnt > 0 ? sum / cnt : null;
}

/* ---------- Deflated Sharpe Ratio (Bailey & López de Prado, 2014) ----------
   針對「N組候選策略中挑出樣本內Sharpe最高者」這個搜索過程本身做多重檢定修正：
   估計「純靠運氣、搜索N次後預期能挑到的最大Sharpe」，並用該最佳策略報酬的
   偏態/峰態調整標準誤，換算成一個 0~1 的機率（DSR），代表其真實Sharpe
   高於「搜索所致最大值」的信心程度。
------------------------------------------------------------ */
function computeDeflatedSharpe(returnsMatrix) {
  const N = returnsMatrix.length;
  const sharpes = returnsMatrix.map((rets) => {
    const n = rets.length;
    const mean = rets.reduce((a, b) => a + b, 0) / n;
    const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n;
    const std = Math.sqrt(variance);
    return std > 0 ? mean / std : 0;
  });
  let bestIdx = 0;
  for (let i = 1; i < N; i++) if (sharpes[i] > sharpes[bestIdx]) bestIdx = i;
  const srHat = sharpes[bestIdx];
  const meanSR = sharpes.reduce((a, b) => a + b, 0) / N;
  const varSR = sharpes.reduce((a, b) => a + (b - meanSR) * (b - meanSR), 0) / N;
  const sigmaSR = Math.sqrt(varSR);
  const gamma = 0.5772156649015329; // Euler-Mascheroni 常數
  const expectedMaxSR =
    N > 1 ? sigmaSR * ((1 - gamma) * invNormCDF(1 - 1 / N) + gamma * invNormCDF(1 - 1 / (N * Math.E))) : 0;
  const bestReturns = returnsMatrix[bestIdx];
  const T = bestReturns.length;
  const { skew, kurt } = computeSkewKurtosis(bestReturns);
  const denom = 1 - skew * srHat + ((kurt - 1) / 4) * srHat * srHat;
  const dsr = denom > 0 && T > 1 ? normCDF(((srHat - expectedMaxSR) * Math.sqrt(T - 1)) / Math.sqrt(denom)) : null;
  return { dsr, srHat, expectedMaxSR, sigmaSR, bestIdx, skew, kurt, T };
}

/* ---------- 前向分析 (Walk Forward Analysis) ----------
   沿用 PBO 的同一組候選策略網格：每一折先在「樣本內(IS)視窗」挑出 Sharpe 最高的參數組合，
   再看它在緊接著的「樣本外(OS)視窗」表現，之後視窗整體往前推進一個 OS 長度，重複直到資料用完。
   把每折選出者的 OS 報酬串接起來，就是一條「從未用未來資料挑參數」的樣本外績效。
   注意：各候選策略的日報酬來自完整期間的單次回測再切片（與 CSCV 做法一致），
   因此持倉狀態會跨視窗延續，視窗邊界不另計換倉成本。 */
const TRADING_DAYS_PER_YEAR = 252;
const TRADING_DAYS_PER_MONTH = 21;

function compoundReturn(rets) {
  let eq = 1;
  for (const r of rets) eq *= 1 + r;
  return eq - 1;
}
function maxDrawdownOfReturns(rets) {
  let eq = 1, peak = 1, mdd = 0;
  for (const r of rets) {
    eq *= 1 + r;
    if (eq > peak) peak = eq;
    const dd = eq / peak - 1;
    if (dd < mdd) mdd = dd;
  }
  return mdd;
}

function runWalkForward(returnsMatrix, variants, dateOf, cfg) {
  const N = returnsMatrix.length;
  const T = returnsMatrix[0].length;
  const isLen = Math.round(cfg.isYears * TRADING_DAYS_PER_YEAR);
  const osLen = Math.round(cfg.osMonths * TRADING_DAYS_PER_MONTH);
  const anchored = cfg.mode === "anchored";
  const annF = Math.sqrt(TRADING_DAYS_PER_YEAR);

  const folds = [];
  for (let osStart = isLen; osStart + osLen <= T; osStart += osLen) {
    const isStart = anchored ? 0 : osStart - isLen;
    const osEnd = osStart + osLen;
    let bestIdx = 0, bestIS = -Infinity;
    const osSharpes = new Array(N);
    for (let v = 0; v < N; v++) {
      const rets = returnsMatrix[v];
      const isS = sharpeLike(rets.slice(isStart, osStart));
      osSharpes[v] = sharpeLike(rets.slice(osStart, osEnd));
      if (isS > bestIS) { bestIS = isS; bestIdx = v; }
    }
    const selOS = osSharpes[bestIdx];
    let beaten = 0;
    for (let v = 0; v < N; v++) if (osSharpes[v] < selOS) beaten++;
    const sortedOS = [...osSharpes].sort((a, b) => a - b);
    const medianOS = sortedOS[Math.floor(N / 2)];
    const osRets = returnsMatrix[bestIdx].slice(osStart, osEnd);
    folds.push({
      isFrom: dateOf(isStart), isTo: dateOf(osStart - 1),
      osFrom: dateOf(osStart), osTo: dateOf(osEnd - 1),
      params: variants[bestIdx],
      paramKey: JSON.stringify(variants[bestIdx]),
      isSharpe: bestIS * annF,
      osSharpe: selOS * annF,
      osReturn: compoundReturn(osRets),
      rankPct: N > 1 ? beaten / (N - 1) : 0.5,
      medianOsSharpe: medianOS * annF,
      osRets,
    });
  }
  if (folds.length < 2) {
    return { error: `前向分析所需資料不足：目前設定（樣本內 ${cfg.isYears} 年、樣本外 ${cfg.osMonths} 個月）在所選期間只能切出 ${folds.length} 折，至少需要 2 折。請縮短樣本內／樣本外長度，或延長回測期間。` };
  }

  const stitched = folds.flatMap((f) => f.osRets);
  const nDays = stitched.length;
  const oosSharpe = sharpeLike(stitched) * annF;
  const oosTotal = compoundReturn(stitched);
  const oosCagr = nDays > 0 ? Math.pow(1 + oosTotal, TRADING_DAYS_PER_YEAR / nDays) - 1 : null;
  const oosMdd = maxDrawdownOfReturns(stitched);
  const meanIS = folds.reduce((a, f) => a + f.isSharpe, 0) / folds.length;
  const wfe = meanIS > 0 ? oosSharpe / meanIS : null;
  const posFolds = folds.filter((f) => f.osReturn > 0).length / folds.length;
  const beatMedian = folds.filter((f) => f.rankPct > 0.5).length / folds.length;
  const meanRankPct = folds.reduce((a, f) => a + f.rankPct, 0) / folds.length;
  const medianCandSharpe = folds.reduce((a, f) => a + f.medianOsSharpe, 0) / folds.length;
  const counts = new Map();
  for (const f of folds) counts.set(f.paramKey, (counts.get(f.paramKey) || 0) + 1);
  const topShare = Math.max(...counts.values()) / folds.length;
  return {
    folds: folds.map(({ osRets, ...rest }) => rest),
    foldCount: folds.length, isYears: cfg.isYears, osMonths: cfg.osMonths, mode: cfg.mode,
    oosSharpe, oosCagr, oosTotal, oosMdd, meanIS, wfe, posFolds, beatMedian, meanRankPct, medianCandSharpe,
    distinctParams: counts.size, topShare, oosDays: nDays,
  };
}

/* ---------- 過擬合綜合評價（規則式） ----------
   把 PBO、DSR、前向分析三項各給 0~2 分（好=2、尚可=1、差=0），總分比例決定整體結論；
   候選策略平均相關係數不計分，只用來調整「PBO／DSR 這兩個數字有多大參考價值」的說明。 */
function evaluateOverfitting(r) {
  const items = [];
  const notes = [];

  const pbo = r.pbo;
  items.push({
    key: "PBO", valueText: pct(pbo, 1),
    score: pbo < 0.2 ? 2 : pbo < 0.5 ? 1 : 0,
    verdict: pbo < 0.2 ? "良好" : pbo < 0.5 ? "尚可" : "偏高",
    detail: pbo < 0.2
      ? "樣本內最佳的參數組合，在樣本外多半仍排在中位數以上。"
      : pbo < 0.5
      ? "樣本內最佳組合在樣本外仍有一定機率落後中位數，穩健度普通。"
      : "樣本內最佳組合在樣本外有一半以上機率落後中位數，挑參數的行為很可能在擬合雜訊。",
    rule: "<20% 良好・20~50% 尚可・≥50% 偏高",
  });

  const dsr = r.dsr.dsr;
  if (dsr == null) {
    items.push({ key: "DSR", valueText: "—", score: null, verdict: "無法計算", detail: "樣本長度或報酬分布不足以計算 DSR。", rule: "≥95% 良好・50~95% 尚可・<50% 偏低" });
  } else {
    items.push({
      key: "DSR", valueText: pct(dsr, 1),
      score: dsr >= 0.95 ? 2 : dsr >= 0.5 ? 1 : 0,
      verdict: dsr >= 0.95 ? "良好" : dsr >= 0.5 ? "尚可" : "偏低",
      detail: dsr >= 0.95
        ? "扣除搜索 N 組參數的多重比較效應後，最佳策略的 Sharpe 仍高度可能優於純運氣。"
        : dsr >= 0.5
        ? "證據尚不足以排除「最佳策略只是搜索出來的運氣」。"
        : "最佳策略的 Sharpe 很可能只是搜索多組參數挑出來的運氣。",
      rule: "≥95% 良好・50~95% 尚可・<50% 偏低",
    });
  }

  const w = r.wfa;
  if (!w || w.error) {
    items.push({ key: "前向分析 (WFA)", valueText: "—", score: null, verdict: "無法計算", detail: w?.error || "未執行前向分析。", rule: "以 4 項檢查通過數計分" });
  } else {
    const checks = [
      { ok: w.oosSharpe > 0, text: `串接樣本外 Sharpe ${num(w.oosSharpe, 2)} ${w.oosSharpe > 0 ? ">" : "≤"} 0` },
      { ok: w.wfe != null && w.wfe >= 0.5, text: `WFE ${w.wfe == null ? "—（樣本內 Sharpe ≤ 0）" : num(w.wfe, 2)} ${w.wfe != null && w.wfe >= 0.5 ? "≥" : "<"} 0.5` },
      { ok: w.posFolds >= 0.6, text: `樣本外正報酬折數 ${pct(w.posFolds, 0)} ${w.posFolds >= 0.6 ? "≥" : "<"} 60%` },
      { ok: w.beatMedian >= 0.5, text: `選出者勝過候選中位數的折數 ${pct(w.beatMedian, 0)} ${w.beatMedian >= 0.5 ? "≥" : "<"} 50%` },
    ];
    const passed = checks.filter((c) => c.ok).length;
    items.push({
      key: "前向分析 (WFA)", valueText: `${passed}/4 項通過`,
      score: passed >= 3 ? 2 : passed === 2 ? 1 : 0,
      verdict: passed >= 3 ? "良好" : passed === 2 ? "尚可" : "偏差",
      detail: checks.map((c) => `${c.ok ? "✓" : "✗"} ${c.text}`).join("；"),
      rule: "4 項檢查通過 ≥3 良好・2 尚可・≤1 偏差",
    });
  }

  const scored = items.filter((i) => i.score != null);
  const total = scored.reduce((a, i) => a + i.score, 0);
  const maxTotal = scored.length * 2;
  const ratio = maxTotal > 0 ? total / maxTotal : 0;
  let level, tone;
  const unstable = r.wfa && !r.wfa.error && r.wfa.topShare < 0.4;
  if (ratio >= 0.8 && unstable) { level = "整體偏穩健，但參數不穩定，風險中等"; tone = "gold"; }
  else if (ratio >= 0.8) { level = "過擬合風險較低"; tone = "teal"; }
  else if (ratio >= 0.5) { level = "風險中等，建議補充驗證"; tone = "gold"; }
  else { level = "過擬合風險偏高"; tone = "rose"; }

  // 相關係數：調整其他指標的可信度說明
  const corr = r.avgPairwiseCorr;
  if (corr != null && corr >= 0.85) {
    notes.push(`候選策略平均相關係數 ${num(corr, 2)} 偏高：網格裡的策略大多是彼此相似的變體，實際獨立嘗試的次數比 N=${r.N} 少很多。這會讓 PBO 傾向被低估或失真、DSR 的多重比較修正被高估，上面的好結果請打折看待。`);
  } else if (corr != null && corr < 0.5) {
    notes.push(`候選策略平均相關係數 ${num(corr, 2)} 不高：網格內的策略差異夠大，PBO 與 DSR 的資訊量較足，結論相對可信。`);
  } else if (corr != null) {
    notes.push(`候選策略平均相關係數 ${num(corr, 2)}，屬中等相似度，PBO 與 DSR 可正常參考。`);
  }

  // 指標之間是否互相矛盾
  const pboItem = items[0], dsrItem = items[1], wfaItem = items[2];
  if (pboItem.score === 2 && dsrItem.score === 0) {
    notes.push("PBO 很低但 DSR 偏低：PBO 只看「選出的最佳者相對其他候選的排名」，不管整體 Sharpe 本身是否顯著；若所有候選都差不多好（或差），PBO 會低，但最佳策略的 Sharpe 仍可能只是運氣。請以 DSR 的警訊為主。");
  }
  if (pboItem.score === 0 && dsrItem.score === 2) {
    notes.push("PBO 偏高但 DSR 良好：代表整個網格普遍有優勢，但「挑哪一組」不穩定。策略大方向可能有效，可是不該迷信單一最佳參數，建議改用參數區間或多組參數平均。");
  }
  if (wfaItem.score != null && wfaItem.score === 0 && pboItem.score === 2) {
    notes.push("PBO 良好但前向分析偏差：CSCV 會打亂時間順序做切分，前向分析則嚴格遵守時間先後，後者更接近實際操作情境，通常也更嚴格。請特別重視前向分析的結果。");
  }
  const w2 = r.wfa;
  if (w2 && !w2.error) {
    if (w2.topShare < 0.4) notes.push(`前向分析每折選出的參數相當分散（${w2.foldCount} 折中出現 ${w2.distinctParams} 種組合，最常見者只佔 ${pct(w2.topShare, 0)}）：最佳參數會隨時期大幅跳動，是參數不穩定、容易過擬合的跡象。`);
    else if (w2.topShare >= 0.6) notes.push(`前向分析每折選出的參數相當一致（最常見的組合佔 ${pct(w2.topShare, 0)}），參數穩定性佳。`);
    if (w2.wfe != null && w2.wfe > 1.2) notes.push(`WFE ${num(w2.wfe, 2)} 明顯大於 1：樣本外比樣本內還好，多半是樣本外剛好遇到有利行情，而非策略特別穩健，不宜過度解讀。`);
  }
  if (r.T < 750) notes.push(`樣本長度僅 ${r.T} 個交易日（約 ${(r.T / 252).toFixed(1)} 年），各項統計量的信賴區間都很寬，結論參考性有限。`);

  const advice = [];
  if (pboItem.score === 0) advice.push("減少可調參數或縮小參數範圍，並改採「參數穩健區間」而非單點最佳值。");
  if (dsrItem.score === 0) advice.push("降低搜索規模（少一點網格），或用不重疊的新資料（如之後累積的實盤／紙上交易）做真正的樣本外驗證。");
  if (wfaItem.score === 0) advice.push("前向分析偏差時，不建議直接上線；可試著拉長樣本內視窗，或固定參數後觀察新資料表現。");
  if (unstable) advice.push("每折選到的參數差異大時，不要押單一最佳參數；可改用多組相鄰參數分散，或只採用多個時期都表現不差的參數區間。");
  if (items.every((i) => i.score === 2)) advice.push("三項檢驗皆過關，仍建議先用小部位實盤驗證，並持續追蹤新資料上的表現。");
  else if (advice.length === 0) advice.push("沒有明顯警訊，但有指標只達「尚可」，建議持續追蹤新資料上的表現，再決定是否加碼。");

  return { items, total, maxTotal, ratio, level, tone, notes, advice };
}

function runPBOAnalysis(dataset, baseDraft, paramDefs, S, rangeIdx, wfaCfg) {
  const { startIdx, endIdx } = rangeIdx;
  const variants = cartesianProduct(paramDefs); // 每個元素為 {參數key: 值, ...} 的組合
  const N = variants.length;

  // 快取：均線訊號與 VIX 排序視窗／訊號皆按實際用到的參數組合快取，
  // 避免在網格搜尋中對同一 lookback 重複做昂貴的排序運算。
  const maCache = new Map();
  const vixWindowCache = new Map();
  const vixSignalCache = new Map();

  const getMASignal = (cfg) => {
    const sa = cfg.signalAsset || dataset.anchor;
    const k = `${sa}|${cfg.maPeriod}|${cfg.maBias}|${cfg.maPriceBasis || "close"}`;
    if (!maCache.has(k))
      maCache.set(k, computeMASignal(dataset.prices[sa], dataset.opens[sa] || dataset.prices[sa], cfg.maPeriod, cfg.maBias, cfg.maPriceBasis || "close"));
    return maCache.get(k);
  };
  const getVixSignal = (cfg) => {
    const k = `${cfg.vixLookback}|${cfg.vixMode}|${cfg.vixHigh}|${cfg.vixLow}|${cfg.vixExtremeLow}`;
    if (!vixSignalCache.has(k)) {
      if (!vixWindowCache.has(cfg.vixLookback)) {
        vixWindowCache.set(cfg.vixLookback, computeRollingSortedWindows(dataset.rollYield, cfg.vixLookback));
      }
      const windows = vixWindowCache.get(cfg.vixLookback);
      vixSignalCache.set(
        k,
        computeVixSignalFromSorted(dataset.rollYield, windows, cfg.vixLookback, cfg.vixMode, cfg.vixHigh, cfg.vixLow, cfg.vixExtremeLow)
      );
    }
    return vixSignalCache.get(k);
  };

  const btdMaskCache = new Map();
  const getBtdMask = (cfg) => {
    const k = `${cfg.vixLookback}|${cfg.vixMode}|${cfg.vixHigh}|${cfg.vixExtremeLow}`;
    if (!btdMaskCache.has(k)) {
      if (!vixWindowCache.has(cfg.vixLookback)) vixWindowCache.set(cfg.vixLookback, computeRollingSortedWindows(dataset.rollYield, cfg.vixLookback));
      btdMaskCache.set(k, computeVixBtdMask(dataset.rollYield, vixWindowCache.get(cfg.vixLookback), cfg.vixLookback, cfg.vixMode, cfg.vixHigh, cfg.vixExtremeLow));
    }
    return btdMaskCache.get(k);
  };

  const returnsMatrix = variants.map((v) => {
    const cfg = { ...baseDraft, ...v };
    const sigA = cfg.maEnabled ? getMASignal(cfg) : null;
    const sigB = cfg.vixEnabled ? getVixSignal(cfg) : null;
    const comb = resolveCombine(cfg);
    const btdMask = comb.btd && cfg.maEnabled && cfg.vixEnabled ? getBtdMask(cfg) : null;
    const finalSignal = cfg.maEnabled && cfg.vixEnabled ? combineSignals(sigA, sigB, comb.mode, btdMask) : cfg.maEnabled ? sigA : sigB;
    const { equity } = runBacktest(dataset, finalSignal, cfg.bullAsset, cfg.bearAsset, {
      commissionRate: cfg.commissionRate,
      taxRate: cfg.taxRate,
    });
    const rets = [];
    for (let i = Math.max(startIdx, 1); i <= endIdx; i++) rets.push(equity[i] / equity[i - 1] - 1);
    return rets;
  });

  const avgPairwiseCorr = estimateAvgPairwiseCorr(returnsMatrix);
  const dsrResult = computeDeflatedSharpe(returnsMatrix);
  const bestParams = variants[dsrResult.bestIdx];

  const T = returnsMatrix[0].length;
  const blockLen = Math.floor(T / S);
  if (blockLen < 5) {
    throw new Error("所選期間過短，不足以切成足夠區塊，請延長回測期間或減少區塊數 S。");
  }
  const blocks = [];
  for (let b = 0; b < S; b++) {
    const s = b * blockLen;
    const e = b === S - 1 ? T : s + blockLen;
    blocks.push([s, e]);
  }
  const isCombos = kCombinations(S, S / 2);
  let overfitCount = 0;
  const logits = [];
  for (const isBlockIdx of isCombos) {
    const isSet = new Set(isBlockIdx);
    const isSharpe = new Array(N);
    const osSharpe = new Array(N);
    for (let vI = 0; vI < N; vI++) {
      const rets = returnsMatrix[vI];
      const isRets = [];
      const osRets = [];
      for (let b = 0; b < S; b++) {
        const [s, e] = blocks[b];
        const target = isSet.has(b) ? isRets : osRets;
        for (let t = s; t < e; t++) target.push(rets[t]);
      }
      isSharpe[vI] = sharpeLike(isRets);
      osSharpe[vI] = sharpeLike(osRets);
    }
    let bestIdx = 0;
    for (let vI = 1; vI < N; vI++) if (isSharpe[vI] > isSharpe[bestIdx]) bestIdx = vI;
    const bestOS = osSharpe[bestIdx];
    let rank = 1;
    for (let vI = 0; vI < N; vI++) if (osSharpe[vI] < bestOS) rank++;
    const omega = rank / (N + 1);
    const logit = Math.log(omega / (1 - omega));
    logits.push(logit);
    if (logit <= 0) overfitCount++;
  }
  const pbo = overfitCount / isCombos.length;
  const firstIdx = Math.max(startIdx, 1);
  const wfa = wfaCfg ? runWalkForward(returnsMatrix, variants, (t) => dataset.dates[firstIdx + t], wfaCfg) : null;
  return { N, combos: isCombos.length, S, T, pbo, logits, avgPairwiseCorr, dsr: dsrResult, bestParams, wfa };
}

/* ---------- 小工具 ---------- */
const pct = (x, digits = 1) => (x == null || Number.isNaN(x) ? "—" : `${(x * 100).toFixed(digits)}%`);
const num = (x, digits = 2) => (x == null || Number.isNaN(x) ? "—" : x.toFixed(digits));
const fmtMultiple = (x) => `${x.toFixed(3)}x`;
// 權益曲線縱軸改用「累計報酬率(%)」：權益倍數 m → (m − 1) × 100。線性座標直接畫報酬率；對數座標仍以倍數作圖（對數軸不能含負值），刻度標示成對應的報酬率。
const fmtReturnPct = (pctValue, digits = 1) => `${pctValue >= 0 ? "+" : ""}${pctValue.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
const fmtTickPct = (pctValue) => `${pctValue >= 0 ? "" : "−"}${Math.abs(Math.round(pctValue)).toLocaleString("en-US")}%`;

function downsampleForChart(points, target = 480, keepDates = null) {
  if (points.length <= target) return points;
  const stride = Math.ceil(points.length / target);
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const isLast = i === points.length - 1;
    if (i % stride === 0 || isLast || (keepDates && keepDates.has(points[i].date))) out.push(points[i]);
  }
  return out;
}

function computeDrawdownPct(equitySlice) {
  let peak = equitySlice[0];
  const dd = new Array(equitySlice.length);
  for (let i = 0; i < equitySlice.length; i++) {
    if (equitySlice[i] > peak) peak = equitySlice[i];
    dd[i] = ((equitySlice[i] - peak) / peak) * 100;
  }
  return dd;
}

// 左側設定面板的預設值（點選預設策略時，先重設為此值再套入該策略的參數）
const BASE_DRAFT = {
  name: "",
  maEnabled: true,
  signalAsset: MARKET_META.TW.defaultSignal,
  maPeriod: 60,
  maBias: 20,
  maPriceBasis: "close",
  vixEnabled: true,
  vixLookback: 1000,
  vixMode: "advanced",
  vixHigh: 28,
  vixLow: 1,
  vixExtremeLow: 0.5,
  combineMode: "AND",
  btdOverride: false,
  bullAsset: MARKET_META.TW.defaultBull,
  bearAsset: MARKET_META.TW.defaultBear,
  riskFreeRate: 1.5,
  commissionRate: 0.1425,
  taxRate: 0.1,
  fedUsdEnabled: false, // 升息期且持空方標的時改持美元（僅台股）
  fedUsdCost: 0.3, // 每次換匯成本（單邊，%）
  fedUsdSpread: 0.5, // 美元利息 = 聯邦基金利率 − 利差（%）
  fedUsdWeight: 100, // 防禦段中持美元的比重（%），其餘持空方標的
  fedUsdHikeOnly: false, // true＝僅升息期才換美元；false＝所有防禦段都換
  fedUsdAsset: "FX", // "FX"＝理論美元（USD/TWD＋利息）；"ETF682"＝實際持有 00682U；"ETF865"＝實際持有 00865B（含手續費、證交稅、流動性滑價）
  fedUsdSlip: 1, // 00682U 單邊滑價（%）；預設 1%（流動性差，約等於成交價的 1%）
  fedCpiFilter: false, // 升息期另需美國通膨年增率 ≥ 門檻才啟用美元防禦
  fedCpiMin: 3,
  fedInflSrc: "PCE", // 通膨指標：PCE（預設，Fed 目標所用）｜CPI｜CORE_PCE
  fedGoldFilter: false, // 升息期 00635U 趨勢篩選：前一日收盤在 N 日均線之上才持 00635U，破線改持現金→美元（需「理論美元」模式）
  fedGoldMA: 60, // 篩選用均線天數
  fedUsdWait: 0, // 理論美元模式：防禦段前幾天先持台幣現金（T+2 交割＝2），之後若仍持空方才換美元
  };

/* ============================================================
   主元件
   ============================================================ */
export default function App() {
  // 資料為靜態內建資料（不提供瀏覽器端上傳，資料更新請透過 GitHub Actions 自動抓取 Excel 重新部署）
  const [market, setMarket] = useState("TW");
  const dataset = DATASETS[market];
  const marketMeta = MARKET_META[market];
  const dataMeta = { source: "內建資料（Stock_data_collection.xlsx）", rowCount: dataset.n };

  const maxDate = dataset.dates[dataset.n - 1];
  // 可選擇的最早回測起始日：資料集為了讓 VIX 滾動視窗有暖身資料可能往前延伸，
  // 但錨點標的在真正上市／有行情之前是佔位資料，因此「可選擇」的起始日鎖定在錨點標的有行情的第一天。
  const earliestSelectableDate = marketFloorDate(dataset);
  const [ranges, setRanges] = useState(() =>
    Object.fromEntries(MARKET_KEYS.map((m) => [m, { start: marketFloorDate(DATASETS[m]), end: DATASETS[m].dates[DATASETS[m].n - 1] }]))
  );
  const rangeStart = ranges[market].start;
  const rangeEnd = ranges[market].end;
  const setRangeStart = (v) => setRanges((p) => ({ ...p, [market]: { ...p[market], start: v } }));
  const setRangeEnd = (v) => setRanges((p) => ({ ...p, [market]: { ...p[market], end: v } }));

  // 草稿設定（尚未加入比較）
  const [draft, setDraft] = useState(() => ({ ...BASE_DRAFT }));

  // 各市場各自一份比較清單；其餘程式碼仍以 runs / setRuns 操作「目前市場」的清單
  const [runsByMarket, setRunsByMarket] = useState(() => ({
    TW: PRESETS.map((p) => buildRunFromConfig(INITIAL_DATASET, p.config, p.name, p.color)),
    ...Object.fromEntries(MARKET_KEYS.filter((m) => m !== "TW").map((m) => [m, []])),
  }));
  const runs = runsByMarket[market] || [];
  const setRuns = useCallback(
    (u) => setRunsByMarket((prev) => ({ ...prev, [market]: typeof u === "function" ? u(prev[market] || []) : u })),
    [market]
  );
  const switchMarket = (m) => {
    if (m === market) return;
    const ds = DATASETS[m];
    const meta = MARKET_META[m];
    const pick = (want, list, fallbackIdx) => (list.includes(want) ? want : list[Math.min(fallbackIdx, list.length - 1)]);
    setMarket(m);
    setConfigError(null);
    setPboResult(null);
    setPboError(null);
    setDraft((d) => ({
      ...d,
      bullAsset: pick(meta.defaultBull, ds.assetKeys, 0),
      bearAsset: pick(meta.defaultBear, ds.assetKeys, 1),
      signalAsset: pick(meta.defaultSignal, ds.signalKeys, 0),
      vixLookback: meta.vixLookback,
    }));
  };
  const [runSeq, setRunSeq] = useState(1);
  const [benchOn, setBenchOn] = useState({}); // 對照組勾選狀態：未設定者預設只勾「多方預設標的」與「錨點標的」
  const [alphaHelpOpen, setAlphaHelpOpen] = useState(false); // Alpha 說明區塊預設收合
  const [alphaBench, setAlphaBench] = useState(null); // Alpha 分析的基準（null＝多方預設標的）
  const isBenchOn = (k) => benchOn[k] ?? (k === marketMeta.defaultBull || k === dataset.anchor);
  const [logScale, setLogScale] = useState(false);
  const [zoom, setZoom] = useState(null); // 縮放區間 {s, e}（日期字串），null＝顯示全部
  const [zoomRebase, setZoomRebase] = useState(false); // 縮放後權益曲線以區間起點歸零
  const [hoverEqIdx, setHoverEqIdx] = useState(null); // 權益曲線游標位置（資料點索引）
  const [hoverDdIdx, setHoverDdIdx] = useState(null); // 回撤曲線游標位置
  const [hoverRunKey, setHoverRunKey] = useState(null); // 滑鼠停在哪條策略曲線上（用於浮現換倉標記）
  const [configError, setConfigError] = useState(null);

  // PBO（過擬合機率）設定與結果：可自由新增／移除多個參數維度
  const [pboParams, setPboParams] = useState([
    { key: "maPeriod", min: 20, max: 120, steps: 6 },
    { key: "vixHigh", min: 15, max: 45, steps: 6 },
  ]);
  // 訊號合併方式（AND／OR／HOLD）可作為 PBO 網格的類別型參數；全部不勾選＝沿用左側目前的合併方式
  const [pboModes, setPboModes] = useState({ AND: false, OR: false, HOLD: false, HOLD_BTD: false });
  const [pboBlocks, setPboBlocks] = useState(8);
  const [pboMaxCombos, setPboMaxCombos] = useState(200);
  const [wfaIsYears, setWfaIsYears] = useState(3);
  const [wfaOsMonths, setWfaOsMonths] = useState(6);
  const [wfaMode, setWfaMode] = useState("rolling");
  const [pboResult, setPboResult] = useState(null);
  const [pboError, setPboError] = useState(null);
  const [pboRunning, setPboRunning] = useState(false);

  const rangeIdx = useMemo(() => {
    let startIdx = dataset.dates.findIndex((d) => d >= rangeStart);
    if (startIdx < 0) startIdx = 0;
    let endIdx = dataset.n - 1;
    for (let i = dataset.n - 1; i >= 0; i--) {
      if (dataset.dates[i] <= rangeEnd) {
        endIdx = i;
        break;
      }
    }
    if (endIdx < startIdx) endIdx = startIdx;
    return { startIdx, endIdx };
  }, [dataset, rangeStart, rangeEnd]);

  const handleAddRun = useCallback(() => {
    setConfigError(null);
    if (!draft.maEnabled && !draft.vixEnabled) {
      setConfigError("請至少啟用一種輪動邏輯（均線輪動 或 VIX Roll Yield 輪動）。");
      return;
    }
    if (runs.length >= MAX_RUNS) {
      setConfigError(`最多同時比較 ${MAX_RUNS} 組策略，請先刪除一組再新增。`);
      return;
    }
    if (draft.maEnabled && draft.maPriceBasis === "open" && !dataset.opens[draft.signalAsset]) {
      setConfigError(`訊號標的 ${draft.signalAsset} 沒有開盤價欄位，無法使用「開盤價」均線基準，請改用收盤價或換一個標的。`);
      return;
    }
    const color = RUN_COLORS[runSeq % RUN_COLORS.length];
    const name = draft.name.trim() || `策略 ${runSeq}`;
    const run = buildRunFromConfig(dataset, draft, name, color, rangeIdx.endIdx);
    setRuns((prev) => [...prev, run]);
    setRunSeq((s) => s + 1);
    setDraft((d) => ({ ...d, name: "" }));
  }, [draft, dataset, runs.length, runSeq, rangeIdx, setRuns]);

  const removeRun = (id) => setRuns((prev) => prev.filter((r) => r.id !== id));
  const clearAllRuns = () => { setRuns([]); setConfigError(null); };

  const addPresetRun = useCallback(
    (preset) => {
      setConfigError(null);
      if (market !== "TW") return;
      // 無論比較清單是否已滿，都先把該策略的參數帶入左側設定面板
      setDraft({ ...BASE_DRAFT, ...preset.config, name: "" });
      if (runs.length >= MAX_RUNS) {
        setConfigError(`最多同時比較 ${MAX_RUNS} 組策略，請先刪除一組再新增。`);
        return;
      }
      const run = buildRunFromConfig(dataset, preset.config, preset.name, preset.color, rangeIdx.endIdx);
      setRuns((prev) => [...prev, run]);
    },
    [dataset, runs.length, rangeIdx, market, setRuns]
  );

  const addAllPresets = useCallback(() => {
    setConfigError(null);
    if (market !== "TW") return;
    const room = MAX_RUNS - runs.length;
    if (room <= 0) {
      setConfigError(`最多同時比較 ${MAX_RUNS} 組策略，請先刪除幾組再載入。`);
      return;
    }
    const toAdd = PRESETS.slice(0, room).map((p) => buildRunFromConfig(dataset, p.config, p.name, p.color, rangeIdx.endIdx));
    setRuns((prev) => [...prev, ...toAdd]);
  }, [dataset, runs.length, rangeIdx, market, setRuns]);

  const addPboParam = useCallback(() => {
    const avail = getAvailableParams(draft);
    const usedKeys = new Set(pboParams.map((p) => p.key));
    const next = avail.find((p) => !usedKeys.has(p.key));
    if (!next) return;
    setPboParams((rows) => [...rows, { key: next.key, min: next.defMin, max: next.defMax, steps: 5 }]);
  }, [draft, pboParams]);

  const removePboParam = (idx) => setPboParams((rows) => rows.filter((_, i) => i !== idx));
  const updatePboParam = (idx, patch) => setPboParams((rows) => rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)));

  const handlePboRun = useCallback(() => {
    setPboError(null);
    setPboResult(null);
    if (pboParams.length === 0) {
      setPboError("請至少新增一個參數。");
      return;
    }
    const keys = pboParams.map((p) => p.key);
    if (new Set(keys).size !== keys.length) {
      setPboError("參數不可重複選擇，請調整後再試一次。");
      return;
    }
    const avail = getAvailableParams(draft);
    const paramDefs = [];
    for (const row of pboParams) {
      const meta = avail.find((p) => p.key === row.key);
      if (!meta) {
        setPboError(`「${row.key}」在目前設定下不可用（例如未啟用對應的輪動邏輯），請重新選擇。`);
        return;
      }
      const values = linspace(row.min, row.max, row.steps, meta.isInt);
      paramDefs.push({ key: row.key, label: meta.label, values });
    }
    const modeList = ["AND", "OR", "HOLD", "HOLD_BTD"].filter((m) => pboModes[m]);
    if (modeList.length > 0) {
      if (!(draft.maEnabled && draft.vixEnabled)) {
        setPboError("訊號合併方式只有在「均線」與「VIX」同時啟用時才有意義，請先啟用兩者，或取消勾選合併方式。");
        return;
      }
      paramDefs.push({ key: "combineMode", label: "訊號合併方式", values: modeList });
    }
    const total = paramDefs.reduce((a, p) => a * p.values.length, 1);
    const hardCap = Math.min(2000, Math.max(4, pboMaxCombos));
    if (total > hardCap) {
      setPboError(`組合數過多（目前 ${total} 組，上限 ${hardCap} 組），請減少參數數量或步數，或調高左側的組合數上限（最多 2000）。`);
      return;
    }
    if (total < 4) {
      setPboError(`候選策略數太少（目前 ${total} 組，至少需要 4 組），請增加步數、擴大範圍或新增參數。`);
      return;
    }
    setPboRunning(true);
    setTimeout(() => {
      try {
        const result = runPBOAnalysis(dataset, draft, paramDefs, pboBlocks, rangeIdx, { isYears: wfaIsYears, osMonths: wfaOsMonths, mode: wfaMode });
        setPboResult({
          ...result,
          paramLabels: paramDefs.map((p) => p.label),
          paramLabelMap: Object.fromEntries(paramDefs.map((p) => [p.key, p.label])),
        });
      } catch (err) {
        setPboError(err.message || "PBO 分析失敗，請調整設定後再試一次。");
      } finally {
        setPboRunning(false);
      }
    }, 30);
  }, [draft, pboParams, pboModes, pboBlocks, pboMaxCombos, wfaIsYears, wfaOsMonths, wfaMode, dataset, rangeIdx]);

  /* ---- 依目前日期範圍，切片＋重新正規化每個 run ＋ benchmark ---- */
  const { chartData, drawdownChartData, tableRows, tradeTableRows, tradeDistribution, alphaTableRows, statWindow } = useMemo(() => {
    const { startIdx, endIdx } = rangeIdx;
    const slicedDates = dataset.dates.slice(startIdx, endIdx + 1);
    const rangeStartDate = slicedDates[0];
    const rangeEndDate = slicedDates[slicedDates.length - 1];

    // 縮放且勾選「區間起點歸零」時：回撤曲線、整體績效、交易統計改以縮放區間重算
    let zi0 = 0;
    let zi1 = slicedDates.length - 1;
    if (zoomRebase && zoom && slicedDates.length) {
      const a = slicedDates.findIndex((d) => d >= zoom.s);
      zi0 = a < 0 ? zi1 : a;
      let b = zi1;
      while (b > zi0 && slicedDates[b] > zoom.e) b--;
      zi1 = b;
    }
    const zActive = zi0 > 0 || zi1 < slicedDates.length - 1;
    const wSlice = (arr) => {
      if (!zActive) return arr;
      const w = arr.slice(zi0, zi1 + 1);
      const b0 = w[0];
      return w.map((v) => v / b0);
    };
    const sI = startIdx + zi0; // 統計區間（絕對索引）
    const eI = startIdx + zi1;
    // 最新持倉：以圖上縮放框（時間框）的結束日為準，不論是否勾選「區間起點歸零」
    let holdEI = endIdx;
    if (zoom && slicedDates.length) {
      let b = slicedDates.length - 1;
      while (b > 0 && slicedDates[b] > zoom.e) b--;
      holdEI = startIdx + b;
    }
    const statStartDate = slicedDates[zi0];
    const statEndDate = slicedDates[zi1];
    const ddDates = zActive ? slicedDates.slice(zi0, zi1 + 1) : slicedDates;

    const series = [];
    const ddSeries = [];
    const table = [];
    const markers = {}; // runId -> [{date, value, kind}]，kind: "toDefense"(轉入空方標的) | "toLong"(轉入多方標的)
    const keepDates = new Set();
    const tradeTable = [];
    const distRunsData = [];
    const alphaTable = [];
    const alphaBenchKey = dataset.benchKeys.includes(alphaBench) ? alphaBench : dataset.benchKeys.includes(marketMeta.defaultBull) ? marketMeta.defaultBull : dataset.benchKeys[0];

    for (const run of runs) {
      const sliced = sliceAndNormalize(run.equity, startIdx, endIdx);
      const wSliced = wSlice(sliced);
      const ddData = computeDrawdownPct(wSliced);
      let tradesInRange = 0;
      let prevAsset = null;
      for (let i = sI; i <= eI; i++) {
        const a = run.appliedAsset[i];
        if (a && prevAsset && a !== prevAsset) tradesInRange += 1;
        if (a) prevAsset = a;
      }
      const stats = computeStats(wSliced, tradesInRange, run.config.riskFreeRate);
      // 做多持倉天數佔比：所選區間內（與日報酬同一組交易日），持有多方標的（bullAsset）的天數 / 總交易日數
      let longDays = 0;
      let heldDays = 0;
      for (let i = sI + 1; i <= eI; i++) {
        const a = run.appliedAsset[i];
        if (!a) continue;
        heldDays += 1;
        if (a === run.config.bullAsset) longDays += 1;
      }
      stats.longShare = heldDays > 0 ? longDays / heldDays : null;
      stats.longAsset = run.config.bullAsset;
      // 換倉標記：appliedAsset 在區間內由一檔轉為另一檔的日期（輪動以當日開盤價執行）
      const runMarkers = [];
      let prevA = null;
      for (let i = startIdx; i <= endIdx; i++) {
        const a = run.appliedAsset[i];
        if (!a) continue;
        const bullA = run.config.bullAsset;
        const bearA = run.config.bearAsset;
        if (prevA && a !== prevA && bullA !== bearA && (a === bearA || a === bullA)) {
          const d = slicedDates[i - startIdx];
          runMarkers.push({ date: d, value: sliced[i - startIdx], kind: a === bearA ? "toDefense" : "toLong" });
          keepDates.add(d);
        }
        prevA = a;
      }
      markers[run.id] = runMarkers;
      series.push({ key: run.id, name: run.name, color: run.color, dash: false, data: sliced });
      ddSeries.push({ key: run.id, name: run.name, color: run.color, dash: false, data: ddData });
      table.push({
        id: run.id,
        name: run.name,
        color: run.color,
        isBench: false,
        // 最新持倉：依「目前所選日期區間的結束日」回頭找最後一個有效持倉（不可使用建立 run 時快取的值）
        lastAsset: (() => {
          if (run.weights) {
            // 集成策略：顯示 00631L 的實際持有比例
            for (let i = holdEI; i >= 0; i--) {
              const w = run.weights[i];
              if (w == null) continue;
              const bull = run.config.bullAsset;
              const sleeve = run.usdMask && run.usdMask[i] ? usdEtfName(run.config) : run.config.bearAsset;
              const p = Math.round(w * 100);
              return `${bull} ${p}%／${sleeve} ${100 - p}%`;
            }
            return null;
          }
          for (let i = holdEI; i >= 0; i--) if (run.appliedAsset[i]) return run.usdLabel && run.usdLabel[i] ? run.usdLabel[i] : run.usdMask && run.usdMask[i] ? "USD" : run.appliedAsset[i];
          return null;
        })(),
        ...stats,
      });

      // 交易區間分析：僅計入完整落於所選日期範圍內的持倉區間
      const tradesInWindow = run.tradeList.filter(
        (t) => t.entryDate >= statStartDate && t.exitDate <= statEndDate
      );
      const tstats = computeTradeStats(tradesInWindow);
      tradeTable.push({ id: run.id, name: run.name, color: run.color, ...tstats });
      distRunsData.push({
        id: run.id,
        name: run.name,
        color: run.color,
        values: run.tradeList
          .filter((t) => t.entryDate >= rangeStartDate && t.exitDate <= rangeEndDate && !t.open)
          .map((t) => t.returnPct),
      });

      // Alpha 分析：統計區間內的日報酬（策略 vs 基準）；策略尚未開始持倉、基準尚未上市（佔位資料）的日子排除
      {
        let firstActive = -1;
        for (let i = 0; i < dataset.n; i++) {
          if (run.appliedAsset[i] && run.appliedAsset[i] !== "CASH") { firstActive = i; break; }
        }
        const benchValid = dataset.assetInfo[alphaBenchKey] ? dataset.assetInfo[alphaBenchKey].validFromIdx : 0;
        const from = Math.max(sI + 1, firstActive + 1, benchValid + 1);
        const rS = [];
        const rB = [];
        for (let i = from; i <= eI; i++) {
          rS.push(run.equity[i] / run.equity[i - 1] - 1);
          rB.push(dataset.returns[alphaBenchKey][i]);
        }
        const st = firstActive >= 0 ? computeAlphaStats(rS, rB, (run.config.riskFreeRate ?? 0) / 100) : null;
        alphaTable.push({ id: run.id, name: run.name, color: run.color, bench: alphaBenchKey, ...(st || {}), n: st ? st.n : rS.length, ok: !!st });
      }
    }

    let benchSeq = 0;
    for (const assetKey of dataset.benchKeys) {
      if (!isBenchOn(assetKey)) continue;
      const dashStyle = BENCH_DASHES[benchSeq++ % BENCH_DASHES.length];
      const bh = buyHoldCurve(dataset, assetKey);
      const sliced = sliceAndNormalize(bh, startIdx, endIdx);
      const wBh = wSlice(sliced);
      const ddData = computeDrawdownPct(wBh);
      const stats = computeStats(wBh, 0, 1.5);
      series.push({
        key: `bh_${assetKey}`,
        name: `Buy & Hold ${assetShort(assetKey)}`,
        color: benchColor(assetKey, dataset.benchKeys.indexOf(assetKey)),
        dash: true,
        dashStyle,
        data: sliced,
      });
      ddSeries.push({
        key: `bh_${assetKey}`,
        name: `Buy & Hold ${assetShort(assetKey)}`,
        color: benchColor(assetKey, dataset.benchKeys.indexOf(assetKey)),
        dash: true,
        dashStyle,
        data: ddData,
      });
      table.push({
        id: `bh_${assetKey}`,
        name: `Buy & Hold ${assetShort(assetKey)}`,
        color: benchColor(assetKey, dataset.benchKeys.indexOf(assetKey)),
        isBench: true,
        lastAsset: assetKey,
        ...stats,
      });
    }

    // 組合成 recharts 需要的格式：[{date, seriesKey1: v, seriesKey2: v, ...}]
    const buildPoints = (seriesArr, dates = slicedDates) =>
      dates.map((d, i) => {
        const point = { date: d };
        for (const s of seriesArr) point[s.key] = s.data[i];
        return point;
      });
    const chartPoints = downsampleForChart(buildPoints(series), 4000, keepDates);
    const ddPoints = downsampleForChart(buildPoints(ddSeries, ddDates), 4000);

    return {
      chartData: { points: chartPoints, series, markers },
      drawdownChartData: { points: ddPoints, series: ddSeries },
      tableRows: table,
      tradeTableRows: tradeTable,
      tradeDistribution: buildReturnDistribution(distRunsData),
      alphaTableRows: alphaTable,
      statWindow: zActive ? { s: statStartDate, e: statEndDate, days: zi1 - zi0 } : null,
    };
  }, [runs, benchOn, dataset, rangeIdx, market, zoom, zoomRebase, alphaBench]);

  // 縮放區間在完整資料中的索引（以日期比對，切換回測區間或標的後自動夾回合法範圍）
  const zoomIdx = useMemo(() => {
    const pts = chartData.points;
    if (!zoom || pts.length === 0) return { a: 0, b: Math.max(0, pts.length - 1) };
    let a = pts.findIndex((p) => p.date >= zoom.s);
    if (a < 0) a = pts.length - 1;
    let b = pts.length - 1;
    while (b > a && pts[b].date > zoom.e) b--;
    return { a, b };
  }, [chartData, zoom]);
  const isZoomed = zoom != null && (zoomIdx.a > 0 || zoomIdx.b < chartData.points.length - 1);
  const setZoomByIdx = (a, b) => {
    const pts = chartData.points;
    if (!pts.length) return;
    if (a <= 0 && b >= pts.length - 1) return setZoom(null);
    setZoom({ s: pts[Math.max(0, a)].date, e: pts[Math.min(pts.length - 1, b)].date });
  };
  const zoomLastYears = (yrs) => {
    const pts = chartData.points;
    if (!pts.length) return;
    const last = pts[pts.length - 1].date;
    const d = new Date(last);
    d.setFullYear(d.getFullYear() - yrs);
    const startStr = d.toISOString().slice(0, 10);
    setZoom(startStr <= pts[0].date ? null : { s: startStr, e: last });
  };
  // YTD／MTD：以資料最後一個交易日所在的年／月為準；起點取「上一年底／上月底的最後一個交易日」作為基準日，
  // 這樣區間內第一個交易日的漲跌也會計入（與一般 YTD、MTD 報酬的算法一致）。
  const zoomPeriod = (kind) => {
    const pts = chartData.points;
    if (!pts.length) return;
    const last = pts[pts.length - 1].date;
    const boundary = kind === "YTD" ? `${last.slice(0, 4)}-01-01` : `${last.slice(0, 7)}-01`;
    let a = -1;
    for (let i = pts.length - 1; i >= 0; i--) if (pts[i].date < boundary) { a = i; break; }
    if (a <= 0) return setZoom(null);
    setZoom({ s: pts[a].date, e: last });
  };
  const inZoom = (d) => !isZoomed || (d >= zoom.s && d <= zoom.e);

  // 權益曲線實際繪製的資料：套用縮放；線性座標轉成累計報酬率(%)，對數座標維持倍數
  const equityPlot = useMemo(() => {
    const keys = chartData.series.map((s) => s.key);
    let pts = isZoomed ? chartData.points.filter((p) => inZoom(p.date)) : chartData.points;
    const base = {};
    for (const k of keys) base[k] = zoomRebase && isZoomed && pts.length ? pts[0][k] : 1;
    const norm = (k, v) => (v == null ? v : v / (base[k] || 1));
    const toPct = (m) => (m - 1) * 100;
    const tf = (k, v) => (logScale ? norm(k, v) : v == null ? v : toPct(norm(k, v)));
    const points = pts.map((pt) => {
      const o = { date: pt.date };
      for (const k of keys) o[k] = tf(k, pt[k]);
      return o;
    });
    const markers = {};
    for (const [k, arr] of Object.entries(chartData.markers))
      markers[k] = arr.filter((m) => inZoom(m.date)).map((m) => ({ ...m, value: tf(k, m.value) }));
    return { points, markers };
  }, [chartData, logScale, zoom, zoomRebase, isZoomed]);

  const ddZoomPoints = useMemo(
    () => (isZoomed ? drawdownChartData.points.filter((p) => inZoom(p.date)) : drawdownChartData.points),
    [drawdownChartData, zoom, isZoomed]
  );

  const S = THEME;

  return (
    <div style={{ background: S.bg, color: S.text, minHeight: "100%", fontFamily: FONT_SANS, backgroundImage: "radial-gradient(900px 500px at 0% 0%, rgba(201,128,95,0.07), transparent 60%), radial-gradient(900px 500px at 100% 0%, rgba(52,211,153,0.04), transparent 60%)", backgroundRepeat: "no-repeat" }}>
      <style>{`
        input[type="date"]::-webkit-calendar-picker-indicator { filter: invert(0.6); }
        input[type="number"], input[type="date"], input[type="text"] {
          background: ${S.panelAlt}; border: 1px solid ${S.border}; color: ${S.text};
          border-radius: 4px; padding: 5px 8px; font-size: 13px; width: 100%;
          font-variant-numeric: tabular-nums;
        }
        input[type="number"]:focus, input[type="date"]:focus, input[type="text"]:focus {
          outline: none; border-color: ${S.accent};
        }
        .mono { font-family: ${FONT_MONO}; font-variant-numeric: tabular-nums; }
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-thumb { background: ${S.border}; border-radius: 4px; }
        .lv-link:hover { color: ${S.accent} !important; }
        @media (max-width: 560px) { .lv-hide-sm { display: none; } }
        @media (max-width: 380px) { .lv-hide-xs { display: none; } }
        .chk { accent-color: ${S.accent}; }
        button:focus-visible, input:focus-visible { outline: 2px solid ${S.accent}; outline-offset: 1px; }
      `}</style>

      {/* 品牌 Header（站內統一） */}
      <div style={{ borderBottom: `1px solid ${S.borderSoft}`, padding: "12px 24px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <a href="https://leveragevolatilitylife.github.io/" style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none", color: S.text, minWidth: 0 }}>
          <img
            src="https://leveragevolatilitylife.github.io/avatar.jpg"
            alt=""
            width={34}
            height={34}
            onError={(e) => { e.currentTarget.style.display = "none"; }}
            style={{ borderRadius: "50%", border: `1px solid ${S.accent}`, boxShadow: "0 0 0 3px rgba(201,128,95,0.25)", objectFit: "cover", flex: "0 0 auto" }}
          />
          <span style={{ fontFamily: FONT_MONO, fontSize: 14, fontWeight: 700 }}>Yung's Journey to FIRE｜Investing with Leverage &amp; Volatility</span>
        </a>
        <div style={{ display: "flex", alignItems: "center", gap: 14, fontFamily: FONT_MONO, fontSize: 12 }}>
          <span className="lv-hide-sm" style={{ color: S.textFaint }}>TWSE · DAILY UPDATE</span>
          <a href="https://www.instagram.com/leverage_volatility_life/" target="_blank" rel="noopener noreferrer" className="lv-link" style={{ color: S.textMuted, textDecoration: "none" }}>IG</a>
          <a href="https://www.threads.net/@leverage_volatility_life" target="_blank" rel="noopener noreferrer" className="lv-link" style={{ color: S.textMuted, textDecoration: "none" }}>Threads</a>
          <span className="lv-hide-xs" style={{ color: S.accent }}>@leverage_volatility_life</span>
        </div>
      </div>

      {/* Header */}
      <div style={{ borderBottom: `1px solid ${S.border}`, padding: "18px 24px" }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
          <div>
            <h1 style={{ fontSize: 22, fontWeight: 900, margin: 0, letterSpacing: "-0.01em", color: S.heading }}>
              {marketMeta.label}輪動策略回測平台 <span style={{ fontSize: 12, fontWeight: 500, color: S.textFaint }}>v2</span>
            </h1>
            <p style={{ fontSize: 13, color: S.textMuted, margin: "4px 0 0" }}>
              VIX Roll Yield ／ {draft.signalAsset} 均線乖離率 輪動邏輯・可自由選擇攻擊／防禦標的並排比較
              {market === "TW" ? "・已預載 6 組預設策略（含 Hybrid III）" : ""}
            </p>
            <div style={{ fontSize: 11.5, lineHeight: 1.6, color: S.gold, border: `1px solid ${S.gold}`, borderRadius: 4, padding: "6px 10px", marginTop: 8, maxWidth: 760 }}>
              <b>僅供研究與教育用途，不構成投資建議。</b>所有結果皆為歷史回測，不代表未來績效；槓桿／反向 ETF 風險高，且資料可能有誤或缺漏，投資決策請自行判斷並承擔風險。
            </div>
            {MARKET_KEYS.length > 1 && (
              <div role="tablist" aria-label="市場" style={{ display: "inline-flex", gap: 0, marginTop: 10, border: `1px solid ${S.border}`, borderRadius: 5, overflow: "hidden" }}>
                {MARKET_KEYS.map((m) => (
                  <button
                    key={m}
                    role="tab"
                    aria-selected={m === market}
                    onClick={() => switchMarket(m)}
                    style={{
                      background: m === market ? S.panelAlt : "transparent",
                      color: m === market ? S.text : S.textMuted,
                      border: "none",
                      borderRight: m !== MARKET_KEYS[MARKET_KEYS.length - 1] ? `1px solid ${S.border}` : "none",
                      padding: "6px 16px",
                      fontSize: 12.5,
                      fontWeight: m === market ? 600 : 500,
                      cursor: "pointer",
                    }}
                  >
                    {MARKET_META[m].label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div style={{ textAlign: "right" }}>
            <div className="mono" style={{ fontSize: 12, color: S.textMuted }}>
              {dataMeta.source}
            </div>
            <div className="mono" style={{ fontSize: 12, color: S.textFaint }}>
              {dataset.dates[0]} ～ {dataset.dates[dataset.n - 1]} ・ {dataMeta.rowCount} 個交易日
            </div>
          </div>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 0 }} className="lg-row">
        <div style={{ display: "flex", flexWrap: "wrap" }}>
          {/* 側邊參數面板 */}
          <div style={{ width: 340, maxWidth: "100%", borderRight: `1px solid ${S.border}`, padding: 20 }}>
            {market === "TW" ? (
              <>
            <SectionLabel text="預設策略（每日追蹤儀表板）" />
            <HintText text="對應「台股波動率輪換策略儀表板」每日追蹤的 5 種持倉策略，開啟頁面時已自動載入下方比較清單；可個別刪除。點選策略會把其參數帶入下方設定面板（可直接微調後加入比較），並重新加入比較清單；比較清單已滿時只帶入參數。" />
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8, marginBottom: 8 }}>
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => addPresetRun(p)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    background: S.panelAlt,
                    border: `1px solid ${S.border}`,
                    borderRadius: 4,
                    padding: "7px 10px",
                    fontSize: 12,
                    color: S.text,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <span style={{ width: 9, height: 9, borderRadius: 2, background: p.color, flexShrink: 0 }} />
                  {p.name}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 20 }}>
              <button
                onClick={addAllPresets}
                style={{
                  flex: 1,
                  background: "transparent",
                  border: `1px solid ${S.border}`,
                  color: S.textMuted,
                  borderRadius: 4,
                  padding: "6px 8px",
                  fontSize: 11.5,
                  cursor: "pointer",
                }}
              >
                全部套用
              </button>
              <button
                onClick={clearAllRuns}
                style={{
                  flex: 1,
                  background: "transparent",
                  border: `1px solid ${S.border}`,
                  color: S.textMuted,
                  borderRadius: 4,
                  padding: "6px 8px",
                  fontSize: 11.5,
                  cursor: "pointer",
                }}
              >
                清空比較清單
              </button>
            </div>
              </>
            ) : (
              <HintText text={`${marketMeta.label}沒有預設策略：請在下方自選訊號標的與多方／空方標的後按「加入比較」。此市場資料自 ${dataset.dates[0]} 起；VIX 訊號需先累積「滾動視窗天數」的資料才會產生（目前預設 ${marketMeta.vixLookback} 個交易日）。`} />
            )}

            <SectionLabel text="回測期間" />
            <div style={{ display: "flex", gap: 8, marginBottom: 18 }}>
              <div style={{ flex: 1 }}>
                <FieldLabel text="起" />
                <input type="date" value={rangeStart} min={earliestSelectableDate} max={rangeEnd} onChange={(e) => setRangeStart(e.target.value)} />
              </div>
              <div style={{ flex: 1 }}>
                <FieldLabel text="迄" />
                <input type="date" value={rangeEnd} min={rangeStart} max={maxDate} onChange={(e) => setRangeEnd(e.target.value)} />
              </div>
            </div>

            <SectionLabel text={`① 均線輪動（${draft.signalAsset} SMA + 乖離率）`} />
            <ToggleRow
              checked={draft.maEnabled}
              onChange={(v) => setDraft((d) => ({ ...d, maEnabled: v }))}
              label="啟用均線輪動"
            />
            {draft.maEnabled && (
              <div style={{ marginBottom: 18, paddingLeft: 2 }}>
                <div style={{ marginBottom: 10 }}>
                  <FieldLabel text="訊號標的（以此標的的均線與乖離率判斷多空）" />
                  <select value={draft.signalAsset} onChange={(e) => setDraft((d) => ({ ...d, signalAsset: e.target.value }))} style={selectStyle(S)}>
                    {dataset.signalKeys.map((k) => (
                      <option key={k} value={k}>
                        {k}
                        {dataset.opens[k] ? "" : "（僅收盤價）"}
                      </option>
                    ))}
                  </select>
                </div>
                <TwoCol>
                  <div>
                    <FieldLabel text="均線天數" />
                    <input type="number" value={draft.maPeriod} min={5} max={240} onChange={(e) => setDraft((d) => ({ ...d, maPeriod: Number(e.target.value) }))} />
                  </div>
                  <div>
                    <FieldLabel text="乖離率門檻 (%)" />
                    <input type="number" value={draft.maBias} min={0} max={100} step={1} onChange={(e) => setDraft((d) => ({ ...d, maBias: Number(e.target.value) }))} />
                  </div>
                </TwoCol>
                <div style={{ marginTop: 8 }}>
                  <FieldLabel text="均線計算基準" />
                  <div style={{ display: "flex", gap: 14, marginTop: 4 }}>
                    <RadioLabel
                      checked={draft.maPriceBasis === "close"}
                      onChange={() => setDraft((d) => ({ ...d, maPriceBasis: "close" }))}
                      label="收盤價（MA Rotation）"
                    />
                    <RadioLabel
                      checked={draft.maPriceBasis === "open"}
                      onChange={() => setDraft((d) => ({ ...d, maPriceBasis: "open" }))}
                      label="當日開盤價（MA Rotation II）"
                    />
                  </div>
                </div>
                <div style={{ marginTop: 8 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={!!(draft.ensembleMAs && draft.ensembleMAs.length)}
                      onChange={(e) => setDraft((d) => ({ ...d, ensembleMAs: e.target.checked ? [40, 50, 60, 70, 80] : null, ensembleBand: d.ensembleBand ?? 0.3 }))}
                    />
                    <span>均線集成（Hybrid IV，測試中）：多組均線各出訊號，00631L 權重＝看多比例</span>
                  </label>
                  {draft.ensembleMAs && draft.ensembleMAs.length > 0 && (
                    <TwoCol>
                      <div>
                        <FieldLabel text="集成均線天數（逗號分隔）" />
                        <input
                          type="text"
                          key={draft.ensembleMAs.join(",")}
                          defaultValue={draft.ensembleMAs.join(",")}
                          onBlur={(e) => {
                            const arr = e.target.value.split(/[,，\s]+/).map(Number).filter((v) => Number.isFinite(v) && v >= 5 && v <= 240).map(Math.round);
                            setDraft((d) => ({ ...d, ensembleMAs: arr.length ? arr : d.ensembleMAs }));
                          }}
                        />
                      </div>
                      <div>
                        <FieldLabel text="偏離帶 (權重差，0~1)" />
                        <input type="number" value={draft.ensembleBand ?? 0.3} min={0} max={1} step={0.1} onChange={(e) => setDraft((d) => ({ ...d, ensembleBand: Number(e.target.value) }))} />
                      </div>
                    </TwoCol>
                  )}
                  {draft.ensembleMAs && draft.ensembleMAs.length > 0 && (
                    <HintText text={`目標權重與目前持倉相差 > ${draft.ensembleBand ?? 0.3} 才調整（目標為 0% 或 100% 一律到位）；集成啟用時上方「均線天數」不使用。`} />
                  )}
                </div>
                <HintText
                  text={
                    draft.maPriceBasis === "open"
                      ? `規則：均線＝(當日開盤 + 前${draft.maPeriod - 1}日收盤)/${draft.maPeriod}；當日開盤 > 均線 且 乖離 < ${draft.maBias}% → 多方；其餘 → 空方（可於當日開盤時即取得訊號）`
                      : `規則：收盤 > ${draft.maPeriod}日均線 且 乖離 < ${draft.maBias}% → 多方；其餘 → 空方`
                  }
                />
              </div>
            )}

            <SectionLabel text="② VIX Roll Yield 輪動（VX30:VIX）" />
            <ToggleRow
              checked={draft.vixEnabled}
              onChange={(v) => setDraft((d) => ({ ...d, vixEnabled: v }))}
              label="啟用 VIX 輪動"
            />
            {draft.vixEnabled && (
              <div style={{ marginBottom: 18, paddingLeft: 2 }}>
                <FieldLabel text="滾動視窗（交易日，約 4 年 = 1008）" />
                <input type="number" value={draft.vixLookback} min={60} max={2500} step={10} onChange={(e) => setDraft((d) => ({ ...d, vixLookback: Number(e.target.value) }))} />
                <div style={{ marginTop: 10 }}>
                  <FieldLabel text="門檻模式" />
                  <div style={{ display: "flex", gap: 14, marginTop: 4 }}>
                    <RadioLabel
                      checked={draft.vixMode === "advanced"}
                      onChange={() => setDraft((d) => ({ ...d, vixMode: "advanced" }))}
                      label="進階（三門檻＋慣性區）"
                    />
                    <RadioLabel
                      checked={draft.vixMode === "simple"}
                      onChange={() => setDraft((d) => ({ ...d, vixMode: "simple" }))}
                      label="簡單（單一門檻）"
                    />
                  </div>
                </div>
                <div style={{ marginTop: 10 }}>
                  <FieldLabel text="高分位門檻（%）— 高於此 → 多方" />
                  <input type="number" value={draft.vixHigh} min={0} max={100} step={0.5} onChange={(e) => setDraft((d) => ({ ...d, vixHigh: Number(e.target.value) }))} />
                </div>
                {draft.vixMode === "advanced" && (
                  <>
                    <TwoCol>
                      <div>
                        <FieldLabel text="低分位（慣性起點）%" />
                        <input type="number" value={draft.vixLow} min={0} max={100} step={0.1} onChange={(e) => setDraft((d) => ({ ...d, vixLow: Number(e.target.value) }))} />
                      </div>
                      <div>
                        <FieldLabel text="極低分位（谷底翻多）%" />
                        <input type="number" value={draft.vixExtremeLow} min={0} max={100} step={0.1} onChange={(e) => setDraft((d) => ({ ...d, vixExtremeLow: Number(e.target.value) }))} />
                      </div>
                    </TwoCol>
                    <HintText text={`規則：RollYield > 高分位 → 多方；< 極低分位 → 多方（谷底反轉）；介於極低～低分位 → 沿用前日；其餘 → 空方`} />
                  </>
                )}
                {draft.vixMode === "simple" && <HintText text={`規則：RollYield > 高分位 → 多方；其餘 → 空方`} />}
              </div>
            )}

            {draft.maEnabled && draft.vixEnabled && (
              <>
                <SectionLabel text="訊號合併方式" />
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 8 }}>
                  <RadioLabel checked={draft.combineMode === "AND"} onChange={() => setDraft((d) => ({ ...d, combineMode: "AND" }))} label="AND（同時多方才多）" />
                  <RadioLabel checked={draft.combineMode === "OR"} onChange={() => setDraft((d) => ({ ...d, combineMode: "OR" }))} label="OR（任一多方即多）" />
                  <RadioLabel checked={draft.combineMode === "HOLD"} onChange={() => setDraft((d) => ({ ...d, combineMode: "HOLD" }))} label="訊號一致才切換，分歧則維持前一日訊號（不輪動）" />
                </div>
                {draft.vixMode === "advanced" && (
                  <>
                    <ToggleRow
                      checked={!!draft.btdOverride}
                      onChange={(v) => setDraft((d) => ({ ...d, btdOverride: v }))}
                      label="BTD 特例：VIX 落在極低分位的抄底日，不受均線影響強制當多方"
                    />
                    {draft.btdOverride && (
                      <HintText text="規則：當日 RollYield 低於極低分位（且非高位多方）→ 最終訊號直接為多方，並成為 HOLD 規則的「前一日訊號」；隔日起照所選合併方式。回測驗證僅針對 HOLD 且極低分位 ≤ 0.5%；放寬分位或延長強制天數在歷史上反而變差。" />
                    )}
                  </>
                )}
                {draft.combineMode === "HOLD" && (
                  <HintText text="規則：均線與VIX訊號相同 → 採用該訊號；兩者不同 → 沿用前一日已解析出的最終訊號，當日不換倉（回測起點若一開始就分歧，預設以空方起始）。" />
                )}
                <div style={{ marginBottom: 10 }} />
              </>
            )}

            <SectionLabel text="資產配對" />
            <TwoCol>
              <div>
                <FieldLabel text="多方持有" />
                <select value={draft.bullAsset} onChange={(e) => setDraft((d) => ({ ...d, bullAsset: e.target.value }))} style={selectStyle(S)}>
                  {[...dataset.assetKeys, "CASH"].map((k) => (
                    <option key={k} value={k}>
                      {assetShort(k)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <FieldLabel text="空方持有" />
                <select value={draft.bearAsset} onChange={(e) => setDraft((d) => ({ ...d, bearAsset: e.target.value }))} style={selectStyle(S)}>
                  {[...dataset.assetKeys, "CASH"].map((k) => (
                    <option key={k} value={k}>
                      {assetShort(k)}
                    </option>
                  ))}
                </select>
              </div>
            </TwoCol>
            {(() => {
              const used = [draft.bullAsset, draft.bearAsset, ...(draft.maEnabled ? [draft.signalAsset] : [])].filter((k) => dataset.assetInfo[k]);
              const late = used
                .map((k) => ({ k, d: dataset.assetInfo[k].validFromDate }))
                .filter((x) => x.d > rangeStart)
                .sort((a, b) => (a.d < b.d ? 1 : -1));
              if (late.length === 0) return null;
              return (
                <HintText text={`⚠ ${late.map((x) => `${x.k} 自 ${x.d}`).join("、")} 才有真實行情；更早的價格是佔位資料（報酬 0%）。建議把回測起始日設在 ${late[0].d} 之後，否則早期績效會失真。`} />
              );
            })()}
            <SectionLabel text="交易成本（輪動時以開盤價成交）" />
            <TwoCol>
              <div>
                <FieldLabel text="手續費率（%，買賣各計一次）" />
                <input type="number" value={draft.commissionRate} min={0} max={5} step={0.01} onChange={(e) => setDraft((d) => ({ ...d, commissionRate: Number(e.target.value) }))} />
              </div>
              <div>
                <FieldLabel text="證交稅率（%，僅賣出計）" />
                <input type="number" value={draft.taxRate} min={0} max={5} step={0.01} onChange={(e) => setDraft((d) => ({ ...d, taxRate: Number(e.target.value) }))} />
              </div>
            </TwoCol>
            <HintText text="輪動當天：舊標的以「前收→當日開盤」計隔夜報酬並於開盤扣賣出成本，新標的於開盤買進扣手續費後，計「開盤→當日收盤」報酬；未輪動的日子維持一般收盤對收盤報酬、不產生成本。" />

            {dataset.anchor === "0050" && (
              <>
                <SectionLabel text="FED 週期防禦" />
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, cursor: "pointer", marginBottom: 8 }}>
                  <input className="chk" type="checkbox" checked={!!draft.fedUsdEnabled} onChange={(e) => setDraft((d) => ({ ...d, fedUsdEnabled: e.target.checked }))} />
                  持空方標的（防禦段）時，改持美元
                </label>
                {draft.fedUsdEnabled && (
                  <>
                    <FieldLabel text="美元部位標的" />
                    <select style={{ marginBottom: 8 }} value={draft.fedUsdAsset ?? "FX"} onChange={(e) => setDraft((d) => ({ ...d, fedUsdAsset: e.target.value, ...(USD_ETFS[e.target.value] ? { fedUsdSlip: USD_ETFS[e.target.value].defaultSlip } : {}) }))}>
                      <option value="FX">理論美元（USD/TWD＋利息）</option>
                      <option value="ETF682">00682U 富邦美元指數 ETF</option>
                      <option value="ETF865">00865B 國泰US短期公債 ETF</option>
                      <option value="ETF865X">00865B（上市前用 00682U）</option>
                    </select>
                    <ToggleRow checked={!!draft.fedUsdHikeOnly} onChange={(v) => setDraft((d) => ({ ...d, fedUsdHikeOnly: v }))} label="僅升息期才換美元" />
                    <ToggleRow checked={!!draft.fedCpiFilter} onChange={(v) => setDraft((d) => ({ ...d, fedCpiFilter: v }))} label="升息期須通膨年增率達門檻" />
                    <ToggleRow checked={!!draft.fedGoldFilter} onChange={(v) => setDraft((d) => ({ ...d, fedGoldFilter: v }))} label="00635U 跌破均線→改持美元" />
                    <TwoCol>
                      {draft.fedCpiFilter && (
                        <div>
                          <FieldLabel text="通膨指標" />
                          <select value={draft.fedInflSrc ?? "PCE"} onChange={(e) => setDraft((d) => ({ ...d, fedInflSrc: e.target.value }))}>
                            <option value="PCE">PCE</option>
                            <option value="CPI">CPI</option>
                            <option value="CORE_PCE">核心 PCE</option>
                          </select>
                        </div>
                      )}
                      {draft.fedCpiFilter && (
                        <div>
                          <FieldLabel text="年增率門檻（%）" />
                          <input type="number" value={draft.fedCpiMin ?? 3} min={0} max={10} step={0.5} onChange={(e) => setDraft((d) => ({ ...d, fedCpiMin: Number(e.target.value) }))} />
                        </div>
                      )}
                      {draft.fedGoldFilter && (
                        <div>
                          <FieldLabel text="均線（天）" />
                          <input type="number" value={draft.fedGoldMA ?? 60} min={5} max={250} step={5} onChange={(e) => setDraft((d) => ({ ...d, fedGoldMA: Number(e.target.value) }))} />
                        </div>
                      )}
                      {!draft.fedGoldFilter && (
                        <div>
                          <FieldLabel text="美元比重（%）" />
                          <input type="number" value={draft.fedUsdWeight ?? 100} min={0} max={100} step={10} onChange={(e) => setDraft((d) => ({ ...d, fedUsdWeight: Number(e.target.value) }))} />
                        </div>
                      )}
                      {(draft.fedUsdAsset ?? "FX") === "FX" ? (
                        <div>
                          <FieldLabel text="T+2 現金等待（天）" />
                          <input type="number" value={draft.fedUsdWait ?? 0} min={0} max={5} step={1} onChange={(e) => setDraft((d) => ({ ...d, fedUsdWait: Number(e.target.value) }))} />
                        </div>
                      ) : (
                        <div>
                          <FieldLabel text="單邊滑價（%）" />
                          <input type="number" value={draft.fedUsdSlip ?? 1} min={0} max={5} step={0.05} onChange={(e) => setDraft((d) => ({ ...d, fedUsdSlip: Number(e.target.value) }))} />
                        </div>
                      )}
                      {(draft.fedUsdAsset ?? "FX") === "FX" && (
                        <div>
                          <FieldLabel text="換匯成本（單邊 %）" />
                          <input type="number" value={draft.fedUsdCost} min={0} max={5} step={0.05} onChange={(e) => setDraft((d) => ({ ...d, fedUsdCost: Number(e.target.value) }))} />
                        </div>
                      )}
                      {(draft.fedUsdAsset ?? "FX") === "FX" && (
                        <div>
                          <FieldLabel text="美元利差（%）" />
                          <input type="number" value={draft.fedUsdSpread} min={0} max={5} step={0.1} onChange={(e) => setDraft((d) => ({ ...d, fedUsdSpread: Number(e.target.value) }))} />
                        </div>
                      )}
                    </TwoCol>
                    <HintText text="升息期＝最近一次 FOMC 為升息。美元報酬＝匯率變動＋（聯邦基金利率−利差）；均線篩選啟用時，美元比重不適用。決議表與通膨資料需手動更新（src/data）。僅改變權益曲線，歷史回測不構成投資建議。" />
                  </>
                )}
              </>
            )}
            <div style={{ marginTop: 14, marginBottom: 18 }}>
              <FieldLabel text="無風險利率（年化 %，供 Sharpe/Sortino 使用）" />
              <input type="number" value={draft.riskFreeRate} step={0.1} onChange={(e) => setDraft((d) => ({ ...d, riskFreeRate: Number(e.target.value) }))} />
            </div>

            <SectionLabel text="策略名稱（選填）" />
            <input
              type="text"
              placeholder={`策略 ${runSeq}`}
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              style={{ marginBottom: 12 }}
            />

            {configError && <div style={{ color: S.rose, fontSize: 12, marginBottom: 10 }}>{configError}</div>}

            <button
              onClick={handleAddRun}
              style={{
                width: "100%",
                background: S.accent,
                color: "#1a0f09",
                border: "none",
                borderRadius: 4,
                padding: "9px 12px",
                fontSize: 13,
                fontWeight: 700,
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
              }}
            >
              <Plus size={15} /> 加入比較
            </button>

            {runs.length > 0 && (
              <div style={{ marginTop: 18 }}>
                <SectionLabel text={`已加入策略（${runs.length}/${MAX_RUNS}）`} />
                {runs.map((r) => (
                  <div
                    key={r.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "6px 8px",
                      background: S.panelAlt,
                      border: `1px solid ${S.border}`,
                      borderRadius: 4,
                      marginBottom: 6,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <span style={{ width: 9, height: 9, borderRadius: 2, background: r.color, flexShrink: 0 }} />
                      <span style={{ fontSize: 12.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.name}</span>
                    </div>
                    <button
                      onClick={() => removeRun(r.id)}
                      style={{ background: "transparent", border: "none", color: S.textFaint, cursor: "pointer", padding: 2 }}
                      aria-label={`刪除 ${r.name}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div style={{ marginTop: 18 }}>
              <SectionLabel text="對照組（Buy & Hold）" />
              {dataset.benchKeys.map((k) => (
                <label key={k} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, marginBottom: 6, cursor: "pointer", color: S.textMuted }}>
                  <input className="chk" type="checkbox" checked={isBenchOn(k)} onChange={(e) => setBenchOn((b) => ({ ...b, [k]: e.target.checked }))} />
                  {assetShort(k)}
                </label>
              ))}
            </div>

            <div style={{ marginTop: 22, paddingTop: 16, borderTop: `1px solid ${S.border}` }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
                <FlaskConical size={13} color={S.textMuted} />
                <SectionLabel text="過擬合機率分析 (PBO)" />
              </div>
              <HintText text="以目前左側設定為基礎，自動變動所選參數產生一組候選策略網格，用 Combinatorially Symmetric Cross-Validation（CSCV）估計回測過擬合機率。網格總組合數上限可自行調整（最多 2000），數字越大運算越久。" />
              {pboParams.map((row, idx) => {
                const avail = getAvailableParams(draft);
                const usedElsewhere = new Set(pboParams.filter((_, i) => i !== idx).map((r) => r.key));
                const options = avail.filter((p) => !usedElsewhere.has(p.key) || p.key === row.key);
                return (
                  <div key={idx} style={{ marginTop: 10, padding: 8, background: S.panelAlt, border: `1px solid ${S.border}`, borderRadius: 4 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                      <FieldLabel text={`參數 ${idx + 1}`} />
                      {pboParams.length > 1 && (
                        <button
                          onClick={() => removePboParam(idx)}
                          style={{ background: "transparent", border: "none", color: S.textFaint, cursor: "pointer", padding: 2 }}
                          aria-label="移除參數"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                    <select
                      value={row.key}
                      onChange={(e) => {
                        const meta = avail.find((p) => p.key === e.target.value);
                        updatePboParam(idx, { key: e.target.value, min: meta?.defMin ?? row.min, max: meta?.defMax ?? row.max });
                      }}
                      style={selectStyle(S)}
                    >
                      {options.map((p) => (
                        <option key={p.key} value={p.key}>{p.label}</option>
                      ))}
                    </select>
                    <TwoCol>
                      <div>
                        <FieldLabel text="最小值" />
                        <input type="number" value={row.min} onChange={(e) => updatePboParam(idx, { min: Number(e.target.value) })} />
                      </div>
                      <div>
                        <FieldLabel text="最大值" />
                        <input type="number" value={row.max} onChange={(e) => updatePboParam(idx, { max: Number(e.target.value) })} />
                      </div>
                      <div>
                        <FieldLabel text="步數" />
                        <input type="number" value={row.steps} min={2} max={20} onChange={(e) => updatePboParam(idx, { steps: Number(e.target.value) })} />
                      </div>
                    </TwoCol>
                  </div>
                );
              })}
              {draft.maEnabled && draft.vixEnabled && (
                <div style={{ marginTop: 10, padding: 8, background: S.panelAlt, border: `1px solid ${S.border}`, borderRadius: 4 }}>
                  <FieldLabel text="訊號合併方式（類別型參數，可複選）" />
                  <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 6 }}>
                    {[["AND", "AND"], ["OR", "OR"], ["HOLD", "HOLD"], ["HOLD_BTD", "HOLD＋BTD特例"]].map(([k, lab]) => (
                      <label key={k} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer", color: S.textMuted }}>
                        <input className="chk" type="checkbox" checked={pboModes[k]} onChange={(e) => setPboModes((m) => ({ ...m, [k]: e.target.checked }))} />
                        {lab}
                      </label>
                    ))}
                  </div>
                  <div style={{ fontSize: 11, color: S.textFaint, marginTop: 6, lineHeight: 1.5 }}>
                    勾選的模式會與上方數值參數做交叉組合，一起進入 CSCV／DSR／前向分析；全部不勾選則沿用左側目前的合併方式（{draft.combineMode}）。
                  </div>
                </div>
              )}
              <button
                onClick={addPboParam}
                disabled={pboParams.length >= 6 || pboParams.length >= getAvailableParams(draft).length}
                style={{
                  marginTop: 8,
                  width: "100%",
                  background: "transparent",
                  border: `1px dashed ${S.border}`,
                  color: S.textMuted,
                  borderRadius: 4,
                  padding: "6px 10px",
                  fontSize: 12,
                  cursor: pboParams.length >= 6 ? "default" : "pointer",
                  opacity: pboParams.length >= 6 || pboParams.length >= getAvailableParams(draft).length ? 0.5 : 1,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                }}
              >
                <Plus size={12} /> 新增參數
              </button>
              <div style={{ marginTop: 14, marginBottom: 10 }}>
                <FieldLabel text="區塊數 S（CSCV 切分數，須為偶數）" />
                <select value={pboBlocks} onChange={(e) => setPboBlocks(Number(e.target.value))} style={selectStyle(S)}>
                  <option value={6}>6（C(6,3)=20 組合）</option>
                  <option value={8}>8（C(8,4)=70 組合）</option>
                  <option value={10}>10（C(10,5)=252 組合）</option>
                  <option value={12}>12（C(12,6)=924 組合）</option>
                </select>
              </div>
              <div style={{ marginBottom: 10 }}>
                <FieldLabel text="組合數上限（可自行調整，最多 2000）" />
                <input
                  type="number"
                  value={pboMaxCombos}
                  min={4}
                  max={2000}
                  step={10}
                  onChange={(e) => setPboMaxCombos(Math.min(2000, Math.max(4, Number(e.target.value))))}
                />
              </div>
              <div style={{ marginBottom: 10 }}>
                <FieldLabel text="前向分析 (WFA)：視窗模式" />
                <select value={wfaMode} onChange={(e) => setWfaMode(e.target.value)} style={selectStyle(S)}>
                  <option value="rolling">滾動視窗（樣本內長度固定）</option>
                  <option value="anchored">錨定視窗（樣本內自期初擴張）</option>
                </select>
              </div>
              <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <div style={{ flex: 1 }}>
                  <FieldLabel text="樣本內長度（年）" />
                  <select value={wfaIsYears} onChange={(e) => setWfaIsYears(Number(e.target.value))} style={selectStyle(S)}>
                    {[1, 2, 3, 4, 5].map((y) => <option key={y} value={y}>{y} 年</option>)}
                  </select>
                </div>
                <div style={{ flex: 1 }}>
                  <FieldLabel text="樣本外長度（月）" />
                  <select value={wfaOsMonths} onChange={(e) => setWfaOsMonths(Number(e.target.value))} style={selectStyle(S)}>
                    {[3, 6, 12].map((m) => <option key={m} value={m}>{m} 個月</option>)}
                  </select>
                </div>
              </div>
              {(() => {
                const estModes = draft.maEnabled && draft.vixEnabled ? Math.max(1, ["AND", "OR", "HOLD", "HOLD_BTD"].filter((m) => pboModes[m]).length) : 1;
                const estN = pboParams.reduce((a, p) => a * Math.max(1, Math.round(p.steps)), 1) * estModes;
                const comboMap = { 6: 20, 8: 70, 10: 252, 12: 924 };
                const estSplits = comboMap[pboBlocks] || 70;
                const estSeconds = 2.5 + (estN * estSplits) / 46000;
                const warn = estSeconds > 8;
                return (
                  <div style={{ fontSize: 11, color: warn ? S.rose : S.textFaint, marginBottom: 12, lineHeight: 1.5 }}>
                    預估候選策略數 ≈ {estN} 組（實際值依步數取整與去重而定）・CSCV 切分數 = {estSplits}・
                    預估運算時間 ≈ {estSeconds < 1 ? "< 1" : Math.ceil(estSeconds)} 秒
                    {warn ? "（組合數較大，運算期間畫面會暫時無法互動，請耐心等候）" : ""}
                  </div>
                );
              })()}
              {pboError && <div style={{ color: S.rose, fontSize: 12, marginBottom: 10 }}>{pboError}</div>}
              <button
                onClick={handlePboRun}
                disabled={pboRunning}
                style={{
                  width: "100%",
                  background: pboRunning ? S.panelAlt : S.gold,
                  color: pboRunning ? S.textMuted : "#241a0a",
                  border: pboRunning ? `1px solid ${S.border}` : "none",
                  borderRadius: 4,
                  padding: "9px 12px",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: pboRunning ? "default" : "pointer",
                }}
              >
                {pboRunning ? "運算中…（依網格大小可能需要數秒）" : "執行 PBO 分析"}
              </button>
            </div>
          </div>

          {/* 主內容區 */}
          <div style={{ flex: 1, minWidth: 320, padding: 20 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <TrendingUp size={15} color={S.textMuted} />
                <span style={{ fontSize: 13, fontWeight: 600 }}>權益曲線（累計報酬率，期初 = 0%）</span>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: S.textMuted, cursor: "pointer" }}>
                <input className="chk" type="checkbox" checked={logScale} onChange={(e) => setLogScale(e.target.checked)} />
                對數座標
              </label>
            </div>

            {chartData.series.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 8, fontSize: 11.5 }}>
                <span style={{ color: S.textMuted }}>縮放：</span>
                {[["全部", null], ["MTD", "MTD"], ["YTD", "YTD"], ["近1年", 1], ["近3年", 3], ["近5年", 5]].map(([lb, y]) => (
                  <button key={lb} className="btn" title={lb === "MTD" ? "本月至今（自上月底最後交易日起）" : lb === "YTD" ? "今年至今（自去年底最後交易日起）" : undefined}
                    onClick={() => (y == null ? setZoom(null) : typeof y === "string" ? zoomPeriod(y) : zoomLastYears(y))}
                    style={{ padding: "2px 9px", fontSize: 11.5, cursor: "pointer", background: S.panelAlt, color: S.text, border: `1px solid ${S.border}`, borderRadius: 4 }}>
                    {lb}
                  </button>
                ))}
                <label style={{ display: "flex", alignItems: "center", gap: 5, color: S.textMuted, cursor: "pointer", marginLeft: 6 }}>
                  <input className="chk" type="checkbox" checked={zoomRebase} onChange={(e) => setZoomRebase(e.target.checked)} />
                  區間起點歸零
                </label>
                <span style={{ color: S.textFaint, marginLeft: "auto" }} className="mono">
                  {chartData.points[zoomIdx.a]?.date} ～ {chartData.points[zoomIdx.b]?.date}
                </span>
              </div>
            )}
            <div style={{ background: S.panel, border: `1px solid ${S.border}`, borderRadius: 6, padding: "12px 8px 4px" }}>
              {chartData.series.length === 0 ? (
                <EmptyState S={S} />
              ) : (
                <>
                <ReadoutStrip
                  S={S}
                  point={hoverEqIdx != null ? equityPlot.points[hoverEqIdx] : null}
                  series={chartData.series}
                  fmt={(v) => fmtReturnPct(logScale ? (v - 1) * 100 : v, 1)}
                />
                <ResponsiveContainer width="100%" height={420}>
                  <LineChart
                    data={equityPlot.points}
                    margin={{ top: 6, right: 34, bottom: 0, left: 0 }}
                    onMouseMove={(st) => { if (st && st.activeTooltipIndex != null) setHoverEqIdx(st.activeTooltipIndex); }}
                    onMouseLeave={() => setHoverEqIdx(null)}
                  >
                    <CartesianGrid stroke={S.borderSoft} vertical={false} />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 10, fill: S.textFaint }}
                      minTickGap={40}
                      stroke={S.border}
                    />
                    <YAxis
                      tick={{ fontSize: 10, fill: S.textFaint }}
                      stroke={S.border}
                      scale={logScale ? "log" : "linear"}
                      domain={["auto", "auto"]}
                      tickFormatter={(v) => fmtTickPct(logScale ? (v - 1) * 100 : v)}
                      width={58}
                    />
                    {!logScale && <ReferenceLine y={0} stroke={S.textFaint} strokeDasharray="3 3" />}
                    {/* 數值改顯示在圖上方的固定列，Tooltip 只保留游標垂直線 */}
                    <Tooltip content={() => null} isAnimationActive={false} cursor={{ stroke: S.textFaint, strokeDasharray: "3 3" }} />
                    <Legend wrapperStyle={{ fontSize: 11, color: S.textMuted }} />
                    {chartData.series.map((s) => (
                      <Line
                        key={s.key}
                        type="monotone"
                        dataKey={s.key}
                        name={s.name}
                        stroke={s.color}
                        strokeWidth={s.dash ? 1.7 : 1.8}
                        strokeDasharray={s.dash ? s.dashStyle || "6 4" : undefined}
                        dot={false}
                        isAnimationActive={false}
                      />
                    ))}
                    {/* 透明加粗的感應線：讓滑鼠容易停在策略曲線上，不影響圖例與提示框 */}
                    {chartData.series.filter((s) => equityPlot.markers[s.key]).map((s) => (
                      <Line
                        key={`hover_${s.key}`}
                        type="monotone"
                        dataKey={s.key}
                        stroke="transparent"
                        strokeWidth={14}
                        dot={false}
                        activeDot={false}
                        legendType="none"
                        tooltipType="none"
                        isAnimationActive={false}
                        onMouseEnter={() => setHoverRunKey(s.key)}
                        onMouseLeave={() => setHoverRunKey(null)}
                      />
                    ))}
                    {hoverRunKey &&
                      (equityPlot.markers[hoverRunKey] || []).map((m, i) => (
                        <ReferenceDot
                          key={`${hoverRunKey}_${m.date}_${i}`}
                          x={m.date}
                          y={m.value}
                          ifOverflow="visible"
                          isFront
                          shape={(props) => <SwitchArrow cx={props.cx} cy={props.cy} kind={m.kind} S={S} />}
                        />
                      ))}
                  </LineChart>
                </ResponsiveContainer>
                </>
              )}
              {chartData.series.length > 0 && (
                <ZoomSlider
                  S={S}
                  points={chartData.points}
                  seriesKey={chartData.series[0].key}
                  a={zoomIdx.a}
                  b={zoomIdx.b}
                  onChange={setZoomByIdx}
                />
              )}
              {chartData.points.length > 0 && (() => {
                const pts = chartData.points;
                const first = pts[0].date;
                const last = pts[pts.length - 1].date;
                const curS = pts[zoomIdx.a] ? pts[zoomIdx.a].date : first;
                const curE = pts[zoomIdx.b] ? pts[zoomIdx.b].date : last;
                const apply = (ns, ne) => {
                  if (!ns || !ne) return;
                  ns = ns < first ? first : ns > last ? last : ns;
                  ne = ne > last ? last : ne < first ? first : ne;
                  if (ns > ne) return;
                  if (ns <= first && ne >= last) return setZoom(null);
                  setZoom({ s: ns, e: ne });
                };
                return (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 6px 2px", fontSize: 11.5, color: S.textMuted, flexWrap: "wrap" }}>
                    <span>顯示區間</span>
                    <input type="date" value={curS} min={first} max={curE} onChange={(e) => apply(e.target.value, curE)} style={{ width: 140 }} />
                    <span>～</span>
                    <input type="date" value={curE} min={curS} max={last} onChange={(e) => apply(curS, e.target.value)} style={{ width: 140 }} />
                    {isZoomed && (
                      <button type="button" onClick={() => setZoom(null)} style={{ fontSize: 11, padding: "2px 8px", cursor: "pointer", background: "transparent", color: S.textMuted, border: `1px solid ${S.border}`, borderRadius: 4 }}>
                        還原全期
                      </button>
                    )}
                  </div>
                );
              })()}
              <div style={{ fontSize: 10.5, color: S.textFaint, padding: "4px 6px 8px", lineHeight: 1.6 }}>
                拖曳下方滑桿的兩端把手可調整起訖、拖曳中間選取區可平移、點選滑桿空白處可跳到該位置、雙擊可還原全期；也可點選快捷鈕縮放時間段（回撤曲線同步。未勾選「區間起點歸零」時，回撤與整體績效維持全期視角；勾選後，權益曲線、回撤曲線、整體績效與交易統計都以縮放區間重算）。滑鼠移到策略曲線上時浮現換倉標記：<span style={{ color: S.teal }}>▲ 綠色朝上＝由空方標的輪動至多方標的（如 00635U → 00631L）</span>、<span style={{ color: S.rose }}>▼ 紅色朝下＝由多方標的輪動至空方標的（如 00631L → 00635U）</span>（標記於換倉當日的累計報酬率位置；Buy &amp; Hold 對照組無換倉標記）。
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 22, marginBottom: 10 }}>
              <TrendingDown size={15} color={S.textMuted} />
              <span style={{ fontSize: 13, fontWeight: 600 }}>回撤曲線（相對於歷史高點，%）</span>
            </div>
            <div style={{ background: S.panel, border: `1px solid ${S.border}`, borderRadius: 6, padding: "12px 8px 4px" }}>
              {drawdownChartData.series.length === 0 ? (
                <EmptyState S={S} />
              ) : (
                <>
                <ReadoutStrip
                  S={S}
                  point={hoverDdIdx != null ? ddZoomPoints[hoverDdIdx] : null}
                  series={drawdownChartData.series}
                  fmt={(v) => `${v.toFixed(2)}%`}
                />
                <ResponsiveContainer width="100%" height={260}>
                  <AreaChart
                    data={ddZoomPoints}
                    margin={{ top: 6, right: 34, bottom: 0, left: 0 }}
                    onMouseMove={(st) => { if (st && st.activeTooltipIndex != null) setHoverDdIdx(st.activeTooltipIndex); }}
                    onMouseLeave={() => setHoverDdIdx(null)}
                  >
                    <CartesianGrid stroke={S.borderSoft} vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 10, fill: S.textFaint }} minTickGap={40} stroke={S.border} />
                    <YAxis
                      tick={{ fontSize: 10, fill: S.textFaint }}
                      stroke={S.border}
                      domain={["auto", 0]}
                      tickFormatter={(v) => v.toFixed(0) + "%"}
                      width={44}
                    />
                    <Tooltip content={() => null} isAnimationActive={false} cursor={{ stroke: S.textFaint, strokeDasharray: "3 3" }} />
                    <Legend wrapperStyle={{ fontSize: 11, color: S.textMuted }} />
                    {drawdownChartData.series.map((s) => (
                      <Area
                        key={s.key}
                        type="monotone"
                        dataKey={s.key}
                        name={s.name}
                        stroke={s.color}
                        fill={s.color}
                        fillOpacity={0.14}
                        strokeWidth={s.dash ? 1.4 : 1.5}
                        strokeDasharray={s.dash ? s.dashStyle || "6 4" : undefined}
                        dot={false}
                        isAnimationActive={false}
                      />
                    ))}
                  </AreaChart>
                </ResponsiveContainer>
                </>
              )}
            </div>

            <div style={{ marginTop: 22, marginBottom: 8, fontSize: 13, fontWeight: 600 }}>
              整體績效
              {statWindow && (
                <span className="mono" style={{ marginLeft: 10, fontSize: 11.5, fontWeight: 400, color: S.gold }}>
                  統計區間（縮放）：{statWindow.s} ～ {statWindow.e}（{statWindow.days} 個交易日）
                  {statWindow.days < 252 && " ⚠ 不足 1 年，年化數值（CAGR、波動、Sharpe 等）僅供參考"}
                </span>
              )}
            </div>
            <div style={{ overflowX: "auto", border: `1px solid ${S.border}`, borderRadius: 6 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }} className="mono">
                <thead>
                  <tr style={{ background: S.panelAlt, textAlign: "right" }}>
                    <Th align="left">策略</Th>
                    <Th align="left">最新持倉</Th>
                    <Th>期間報酬</Th>
                    <Th>CAGR</Th>
                    <Th>年化波動</Th>
                    <Th>Sharpe</Th>
                    <Th>Sortino</Th>
                    <Th>最大回撤</Th>
                    <Th>Ulcer Index</Th>
                    <Th>UPI</Th>
                    <Th>Calmar</Th>
                    <Th>日勝率</Th>
                    <Th>換手次數</Th>
                    <Th>交易頻率(天/次)</Th>
                    <Th>做多持倉天數佔比</Th>
                  </tr>
                </thead>
                <tbody>
                  {tableRows.length === 0 && (
                    <tr>
                      <td colSpan={15} style={{ padding: 16, textAlign: "center", color: S.textFaint, fontFamily: FONT_SANS }}>
                        尚未加入任何策略或對照組。
                      </td>
                    </tr>
                  )}
                  {tableRows.map((row) => (
                    <tr key={row.id} style={{ borderTop: `1px solid ${S.borderSoft}` }}>
                      <Td align="left">
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: FONT_SANS }}>
                          <span style={{ width: 8, height: 8, borderRadius: 2, background: row.color, display: "inline-block" }} />
                          {row.name}
                        </span>
                      </Td>
                      <Td align="left">{row.isBench ? assetShort(row.lastAsset) : row.lastAsset ? assetShort(row.lastAsset) : "—"}</Td>
                      <Td colorize value={row.totalReturn} S={S}>
                        {pct(row.totalReturn)}
                      </Td>
                      <Td colorize value={row.cagr} S={S}>
                        {pct(row.cagr)}
                      </Td>
                      <Td>{pct(row.annualVol)}</Td>
                      <Td>{num(row.sharpe)}</Td>
                      <Td>{row.sortino == null ? "—" : num(row.sortino)}</Td>
                      <Td colorize value={row.maxDD} S={S}>
                        {pct(row.maxDD)}
                      </Td>
                      <Td>{num(row.ulcerIndex)}</Td>
                      <Td>{row.upi == null ? "—" : num(row.upi)}</Td>
                      <Td>{row.calmar == null ? "—" : num(row.calmar)}</Td>
                      <Td>{pct(row.winRate)}</Td>
                      <Td>{row.trades}</Td>
                      <Td>{row.tradeFreqDays == null ? "—" : num(row.tradeFreqDays, 1)}</Td>
                      <Td>
                        {row.longShare == null ? "—" : (
                          <span title={`持有 ${assetShort(row.longAsset)} 的交易日 / 總持倉交易日`}>{pct(row.longShare)}</span>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ marginTop: 22, marginBottom: 8, fontSize: 13, fontWeight: 600 }}>交易分析（依每次輪動的持倉區間）</div>
            <div style={{ overflowX: "auto", border: `1px solid ${S.border}`, borderRadius: 6 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }} className="mono">
                <thead>
                  <tr style={{ background: S.panelAlt, textAlign: "right" }}>
                    <Th align="left">策略</Th>
                    <Th>交易筆數</Th>
                    <Th>勝率</Th>
                    <Th>平均獲利</Th>
                    <Th>平均虧損</Th>
                    <Th>賠率(P/L)</Th>
                    <Th>期望值</Th>
                  </tr>
                </thead>
                <tbody>
                  {tradeTableRows.length === 0 && (
                    <tr>
                      <td colSpan={7} style={{ padding: 16, textAlign: "center", color: S.textFaint, fontFamily: FONT_SANS }}>
                        尚未加入任何策略。
                      </td>
                    </tr>
                  )}
                  {tradeTableRows.map((row) => (
                    <tr key={row.id} style={{ borderTop: `1px solid ${S.borderSoft}` }}>
                      <Td align="left">
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: FONT_SANS }}>
                          <span style={{ width: 8, height: 8, borderRadius: 2, background: row.color, display: "inline-block" }} />
                          {row.name}
                        </span>
                      </Td>
                      <Td>{row.tradeCount}</Td>
                      <Td>{pct(row.winRate)}</Td>
                      <Td colorize value={row.avgWin} S={S}>
                        {pct(row.avgWin)}
                      </Td>
                      <Td colorize value={row.avgLoss} S={S}>
                        {pct(row.avgLoss)}
                      </Td>
                      <Td>{row.plRatio == null ? "—" : num(row.plRatio)}</Td>
                      <Td colorize value={row.expectancy} S={S}>
                        {pct(row.expectancy)}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ marginTop: 18, marginBottom: 8, fontSize: 13, fontWeight: 600 }}>各策略報酬分布比較（每次輪動持倉的報酬率%，固定區間）</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ background: S.panel, border: `1px solid ${S.border}`, borderRadius: 6, padding: "10px 8px 4px" }}>
                {!tradeDistribution.hasData ? (
                  <EmptyState S={S} />
                ) : (
                  <ResponsiveContainer width="100%" height={320}>
                    <ComposedChart data={tradeDistribution.points} margin={{ top: 6, right: 12, bottom: 4, left: 0 }}>
                      <CartesianGrid stroke={S.borderSoft} vertical={false} />
                      <XAxis
                        dataKey="bin"
                        tick={{ fontSize: 9, fill: S.textFaint }}
                        stroke={S.border}
                        angle={-40}
                        textAnchor="end"
                        height={46}
                        interval={0}
                      />
                      <YAxis
                        tick={{ fontSize: 9, fill: S.textFaint }}
                        stroke={S.border}
                        width={36}
                        tickFormatter={(v) => `${v}%`}
                      />
                      <Tooltip
                        contentStyle={{ background: S.panelAlt, border: `1px solid ${S.border}`, borderRadius: 4, fontSize: 11 }}
                        labelStyle={{ color: S.textMuted }}
                        formatter={(v, n) => [v == null ? "—" : `${v.toFixed(1)}%`, n]}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      {tradeTableRows.map((row) => (
                        <Bar key={row.id} dataKey={row.id} name={row.name} fill={row.color} fillOpacity={0.55} />
                      ))}
                      {tradeTableRows.map((row) => (
                        <Line
                          key={`${row.id}__kde`}
                          type="monotone"
                          dataKey={`${row.id}__kde`}
                          name={`${row.name}（KDE）`}
                          stroke={row.color}
                          strokeWidth={1.8}
                          dot={false}
                          isAnimationActive={false}
                          connectNulls
                          legendType="none"
                        />
                      ))}
                    </ComposedChart>
                  </ResponsiveContainer>
                )}
                <div style={{ fontSize: 10.5, color: S.textFaint, padding: "6px 2px 10px", lineHeight: 1.6 }}>
                  X 軸為每筆交易報酬率（%），以 5 個百分點為一格的固定區間（依所有策略的報酬範圍自動延伸覆蓋）；長條（Y 軸）為該策略落在此區間的交易筆數占自身全部交易的百分比。疊加曲線為以 Silverman 法則估計頻寬的高斯核密度估計（KDE，已換算成與長條同一單位），僅標示曲線本身、不標出資料點，用以顯示分布形狀的近似走勢。只計入已平倉、完整落於所選日期範圍內的交易，與上方「交易分析」表為同一批交易。
                </div>
              </div>

              <div style={{ overflowX: "auto", border: `1px solid ${S.border}`, borderRadius: 6 }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }} className="mono">
                  <thead>
                    <tr style={{ background: S.panelAlt }}>
                      <Th align="left">指標</Th>
                      {tradeTableRows.map((row) => (
                        <Th key={row.id}>
                          <span
                            title={row.name}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              maxWidth: 140,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            <span style={{ width: 7, height: 7, borderRadius: 2, background: row.color, flexShrink: 0, display: "inline-block" }} />
                            {row.name}
                          </span>
                        </Th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tradeTableRows.length === 0 && (
                      <tr>
                        <td colSpan={1 + tradeTableRows.length} style={{ padding: 16, textAlign: "center", color: S.textFaint, fontFamily: FONT_SANS }}>
                          尚未加入任何策略。
                        </td>
                      </tr>
                    )}
                    {[10, 20, 30, 40, 50, 60, 70, 80, 90].map((p) => {
                      const rowValues = tradeTableRows.map((row) => {
                        const st = tradeDistribution.statsByRun[row.id];
                        const d = st && st.deciles.find((x) => x.p === p);
                        return d ? d.value : null;
                      });
                      return (
                        <tr key={p} style={{ borderTop: `1px solid ${S.borderSoft}` }}>
                          <Td align="left">P{p}</Td>
                          {tradeTableRows.map((row, i) => {
                            const v = rowValues[i];
                            return (
                              <HeatTd key={row.id} value={v} rowValues={rowValues} mode="diverge">
                                {v == null ? "—" : pct(v)}
                              </HeatTd>
                            );
                          })}
                        </tr>
                      );
                    })}
                    {[
                      { label: "Max", get: (st) => (st ? st.max : null) },
                      { label: "Min", get: (st) => (st ? st.min : null) },
                      { label: "平均報酬", get: (st) => (st ? st.mean : null) },
                    ].map(({ label, get }) => {
                      const rowValues = tradeTableRows.map((row) => get(tradeDistribution.statsByRun[row.id]));
                      return (
                        <tr key={label} style={{ borderTop: `1px solid ${S.borderSoft}` }}>
                          <Td align="left">{label}</Td>
                          {tradeTableRows.map((row, i) => {
                            const v = rowValues[i];
                            return (
                              <HeatTd key={row.id} value={v} rowValues={rowValues} mode="diverge">
                                {v == null ? "—" : pct(v)}
                              </HeatTd>
                            );
                          })}
                        </tr>
                      );
                    })}
                    {(() => {
                      const rowValues = tradeTableRows.map((row) => {
                        const st = tradeDistribution.statsByRun[row.id];
                        return st ? st.std : null;
                      });
                      return (
                        <tr style={{ borderTop: `1px solid ${S.borderSoft}` }}>
                          <Td align="left">標準差</Td>
                          {tradeTableRows.map((row, i) => {
                            const v = rowValues[i];
                            return (
                              <HeatTd key={row.id} value={v} rowValues={rowValues} mode="sequential">
                                {v == null ? "—" : pct(v)}
                              </HeatTd>
                            );
                          })}
                        </tr>
                      );
                    })()}
                  </tbody>
                </table>
              </div>
              <div style={{ fontSize: 10, color: S.textFaint, padding: "2px 2px 0" }}>
                色階採儀表板「風險程度」的紅（最不利）→黃→綠（最有利），並依「同一列」數值大小線性對應：該列最小值為紅、最大值為綠。報酬相關列（P10~P90、Max、Min、平均報酬）數值愈高愈偏綠；標準差列數值愈低愈偏綠。只有一個策略或整列數值相同時顯示中間色。
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 22, marginBottom: 10, flexWrap: "wrap" }}>
              <Activity size={15} color={S.textMuted} />
              <span style={{ fontSize: 13, fontWeight: 600 }}>Alpha 分析 — 扣掉市場曝險後，輪動本身多賺多少</span>
              <span style={{ fontSize: 11.5, color: S.textMuted, marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
                基準
                <select
                  style={{ width: 130 }}
                  value={alphaTableRows[0] ? alphaTableRows[0].bench : alphaBench || ""}
                  onChange={(e) => setAlphaBench(e.target.value)}
                >
                  {dataset.benchKeys.map((k) => (
                    <option key={k} value={k}>{assetShort(k)}</option>
                  ))}
                </select>
              </span>
            </div>
            <div style={{ overflowX: "auto", border: `1px solid ${S.border}`, borderRadius: 6 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }} className="mono">
                <thead>
                  <tr style={{ background: S.panelAlt, textAlign: "right" }}>
                    <Th align="left">策略</Th>
                    <Th>Alpha（年化）</Th>
                    <Th>α 的 t 值</Th>
                    <Th>β</Th>
                    <Th>資訊比率</Th>
                    <Th>β⁺（基準漲）</Th>
                    <Th>β⁻（基準跌）</Th>
                    <Th>β⁺−β⁻（t）</Th>
                    <Th>TM α（年化）</Th>
                    <Th>TM γ（t）</Th>
                    <Th>樣本日數</Th>
                  </tr>
                </thead>
                <tbody>
                  {alphaTableRows.length === 0 && (
                    <tr>
                      <td colSpan={11} style={{ padding: 16, textAlign: "center", color: S.textFaint, fontFamily: FONT_SANS }}>
                        尚未加入任何策略。
                      </td>
                    </tr>
                  )}
                  {alphaTableRows.map((row) => (
                    <tr key={row.id} style={{ borderTop: `1px solid ${S.borderSoft}` }}>
                      <Td align="left">
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: FONT_SANS }}>
                          <span style={{ width: 8, height: 8, borderRadius: 2, background: row.color, display: "inline-block" }} />
                          {row.name}
                        </span>
                      </Td>
                      {row.ok ? (
                        <>
                          <Td colorize value={row.alpha} S={S}>{pct(row.alpha)}</Td>
                          <Td colorize value={row.tAlpha} S={S}>
                            <span style={{ fontWeight: Math.abs(row.tAlpha) >= 2 ? 700 : 400 }}>{num(row.tAlpha, 2)}{Math.abs(row.tAlpha) >= 2 ? " ✓" : ""}</span>
                          </Td>
                          <Td>{num(row.beta, 2)}</Td>
                          <Td colorize value={row.ir} S={S}>{row.ir == null ? "—" : num(row.ir, 2)}</Td>
                          <Td>{row.betaUp == null ? "—" : num(row.betaUp, 2)}</Td>
                          <Td>{row.betaDn == null ? "—" : num(row.betaDn, 2)}</Td>
                          <Td>{row.betaDiff == null ? "—" : `${row.betaDiff >= 0 ? "+" : ""}${num(row.betaDiff, 2)}（${row.tDiff == null ? "—" : num(row.tDiff, 2)}）`}</Td>
                          <Td colorize value={row.tmAlpha} S={S}>{row.tmAlpha == null ? "—" : pct(row.tmAlpha)}</Td>
                          <Td>{row.gamma == null ? "—" : `${row.gamma >= 0 ? "+" : ""}${num(row.gamma, 2)}（${num(row.tGamma, 2)}）`}</Td>
                          <Td>{row.n}</Td>
                        </>
                      ) : (
                        <td colSpan={10} style={{ padding: "7px 10px", textAlign: "center", color: S.textFaint, fontFamily: FONT_SANS }}>
                          樣本不足（需至少 60 個共同交易日，基準 {assetShort(row.bench)}，目前 {row.n} 日）
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ background: S.panel, border: `1px solid ${S.border}`, borderRadius: 6, padding: "14px 16px", marginTop: 12 }}>
              <button
                type="button"
                onClick={() => setAlphaHelpOpen((v) => !v)}
                aria-expanded={alphaHelpOpen}
                style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", background: "transparent", border: "none", padding: 0, cursor: "pointer", color: S.text, textAlign: "left" }}
              >
                <span style={{ display: "inline-block", width: 12, fontSize: 10, color: S.textMuted, transform: alphaHelpOpen ? "rotate(90deg)" : "none", transition: "transform .15s" }}>▶</span>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>怎麼讀這張表？（Alpha 分析說明）</span>
                <span style={{ fontSize: 11, color: S.textFaint, marginLeft: "auto" }}>{alphaHelpOpen ? "收合" : "展開"}</span>
              </button>
              {alphaHelpOpen && (<>
              <div style={{ fontSize: 11.5, color: S.textMuted, lineHeight: 1.75, margin: "8px 0 10px" }}>
                這張表要回答一個問題：<b style={{ color: S.text }}>策略賺的錢，有多少是「輪動」本身的功勞，有多少只是因為「跟著市場漲」？</b>
                做法是把策略每天的報酬，拿去和上方「基準」的報酬做迴歸，拆成「跟著基準走的部分」（β）和「基準解釋不了的部分」（α）。報酬都先扣掉無風險利率再比較。
                基準預設是策略的多方標的（如 00631L），所以讀作：「同樣是 00631L，輪動之後多賺了多少？」
              </div>
              {[
                {
                  t: "Alpha（年化）",
                  d: "扣掉「跟著基準漲跌」之後，策略每年額外多賺（或少賺）的百分點。",
                  u: "正值＝輪動比單純持有基準更好；負值＝更差。例：基準一年漲 30%、策略 β=0.5，市場解釋約 15%，策略賺 20% 時，剩下的 5% 才是 α。",
                },
                {
                  t: "α 的 t 值",
                  d: "α 有多可靠：α 除以它的估計誤差（用 Newey-West 處理日報酬的自相關，落後 5 期）。",
                  u: "|t| ≥ 2（表格標 ✓）約等於 95% 把握不是運氣；|t| < 2 時，即使 α 看起來很大也無法排除運氣。樣本越短越難達標。",
                },
                {
                  t: "β",
                  d: "策略跟著基準漲跌的程度。β=1 表示和基準同步，β=0.5 表示基準漲跌 10%，策略大約只動 5%。",
                  u: "輪動策略有一部分時間不持有多方標的，β 通常明顯小於 1，代表用較小的市場風險換取報酬；β 越低，下跌時越不容易被拖累，漲勢時也會少賺。",
                },
                {
                  t: "資訊比率",
                  d: "策略相對基準的「主動報酬」除以「主動風險」：（策略−基準）的年化報酬 ÷ 追蹤誤差。",
                  u: "越高代表每承擔一單位和基準不同的風險，多賺越多。接近 0 表示總報酬和基準差不多，優勢主要是風險較低、而不是報酬較高。它與 α 回答的是不同問題，兩者要一起看。",
                },
                {
                  t: "β⁺（基準漲）／β⁻（基準跌）",
                  d: "把基準上漲的日子與下跌的日子分開，各自估計 β。後面括號的 β⁺−β⁻ 是兩者差距，括號內為它的 t 值。",
                  u: "β⁺ 大於 β⁻ 代表「漲的時候吃得多、跌的時候吃得少」，是 α 來自不對稱曝險的證據。差距小且 |t| < 2 時，表示 α 主要來自整體 β 較低，而不是漲跌時調整得特別準。",
                },
                {
                  t: "TM α（年化）與 TM γ",
                  d: "Treynor-Mazuy 模型：在迴歸中多加一項「基準報酬的平方」，γ 就是它的係數。TM α 是加入這一項後剩下的 α。",
                  u: "γ > 0 代表基準漲跌幅度越大，策略相對越有利（擇時能力或報酬曲線的凸性）；γ < 0 代表相反，槓桿 ETF 本身通常是負值。γ 的估計很不穩定，常被少數極端日決定，|t| < 2 時不宜據此下結論。TM α 與一般 α 差距越大，代表 α 越受這種凸性效果影響。",
                },
                {
                  t: "樣本日數",
                  d: "實際用來迴歸的共同交易日數。策略尚未開始持倉、基準尚未上市的日子都不計入；少於 60 日不計算。",
                  u: "日數越多越可靠。縮放日期範圍時（勾選「區間起點歸零」）會跟著縮短，數字也會變得不穩，要留意 t 值。",
                },
              ].map((it) => (
                <div key={it.t} style={{ borderTop: `1px solid ${S.borderSoft}`, padding: "8px 0", display: "flex", gap: 14, flexWrap: "wrap" }}>
                  <div style={{ flex: "0 0 150px", fontSize: 12, fontWeight: 600, color: S.text }}>{it.t}</div>
                  <div style={{ flex: "1 1 320px", fontSize: 11.5, lineHeight: 1.75, color: S.textMuted }}>
                    <div>{it.d}</div>
                    <div style={{ color: S.textFaint, marginTop: 2 }}>怎麼用：{it.u}</div>
                  </div>
                </div>
              ))}
              <div style={{ borderTop: `1px solid ${S.borderSoft}`, paddingTop: 8, fontSize: 11, lineHeight: 1.75, color: S.textFaint }}>
                <b style={{ color: S.textMuted }}>使用上的提醒：</b>
                ① 基準的選擇很重要：選 00631L 看的是輪動本身；改選 0050 或 2330，會因為槓桿與低無風險利率把 α 墊高，不代表輪動的貢獻。
                ② 這是固定 β 的單因子模型，策略「時多時空」的擇時效果會被算進 α，所以 α 不等於選股能力。
                ③ 歷史樣本短、少數事件（如急殺）貢獻大，而且策略參數是從多組候選中挑出的，α 與 t 值都會偏樂觀；時間穩定性（前後半段是否一致）比單一數字更重要，可用「縮放區間」自行比較。
                ④ 以上皆為歷史回測統計，不代表未來績效，也不構成投資建議。
              </div>
              </>)}
            </div>

            {(pboResult || pboRunning) && (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 22, marginBottom: 10 }}>
                  <FlaskConical size={15} color={S.textMuted} />
                  <span style={{ fontSize: 13, fontWeight: 600 }}>過擬合機率分析結果 (PBO)</span>
                </div>
                {pboRunning && (
                  <div style={{ background: S.panel, border: `1px solid ${S.border}`, borderRadius: 6, padding: 16, fontSize: 12, color: S.textFaint }}>
                    運算中…
                  </div>
                )}
                {pboResult && !pboRunning && (
                  <div style={{ background: S.panel, border: `1px solid ${S.border}`, borderRadius: 6, padding: 16 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 24, marginBottom: 14 }}>
                      <StatBlock S={S} label="PBO（過擬合機率）" value={pct(pboResult.pbo, 1)} big highlight={pboResult.pbo >= 0.5 ? "rose" : pboResult.pbo >= 0.2 ? "gold" : "teal"} />
                      <StatBlock S={S} label="候選策略數 N" value={String(pboResult.N)} />
                      <StatBlock S={S} label="CSCV 組合數" value={String(pboResult.combos)} />
                      <StatBlock S={S} label="區塊數 S" value={String(pboResult.S)} />
                      <StatBlock S={S} label="樣本長度" value={`${pboResult.T} 個交易日`} />
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 24, marginBottom: 14, paddingTop: 14, borderTop: `1px solid ${S.borderSoft}` }}>
                      <StatBlock
                        S={S}
                        label="候選策略平均相關係數"
                        value={pboResult.avgPairwiseCorr == null ? "—" : num(pboResult.avgPairwiseCorr, 3)}
                        highlight={pboResult.avgPairwiseCorr != null && pboResult.avgPairwiseCorr >= 0.85 ? "gold" : null}
                      />
                      <StatBlock
                        S={S}
                        label="DSR（Deflated Sharpe Ratio）"
                        value={pboResult.dsr.dsr == null ? "—" : pct(pboResult.dsr.dsr, 1)}
                        highlight={pboResult.dsr.dsr == null ? null : pboResult.dsr.dsr >= 0.95 ? "teal" : pboResult.dsr.dsr >= 0.5 ? "gold" : "rose"}
                      />
                      <StatBlock S={S} label="搜索後最佳 Sharpe（日）" value={num(pboResult.dsr.srHat, 3)} />
                      <StatBlock S={S} label="純運氣預期最大 Sharpe（日）" value={num(pboResult.dsr.expectedMaxSR, 3)} />
                    </div>
                    <div style={{ fontSize: 12, color: S.textMuted, marginBottom: 14 }}>
                      網格參數：{pboResult.paramLabels.join(" × ")}・最佳參數組合：
                      {Object.entries(pboResult.bestParams)
                        .map(([k, v]) => `${pboResult.paramLabelMap[k] || k}=${v}`)
                        .join("、")}
                      <br />
                      PBO 解讀：越接近 0 代表樣本內表現最佳的參數組合，在樣本外仍傾向表現良好；PBO ≥ 50% 代表樣本內最佳組合在樣本外有一半以上機率落後中位數（過擬合風險高）。
                      <br />
                      候選策略平均相關係數解讀：越接近 1，代表這組網格裡的候選策略大多是彼此高度相似的變體，此時 PBO 的高低較可能只反映候選集合本身的相關結構，未必等於真實過擬合風險的變化，建議搭配 DSR 一起判讀。
                      <br />
                      DSR 解讀：這是「扣掉搜索了 N 組參數所帶來的多重比較效應」後，該組最佳策略的真實 Sharpe 仍優於純運氣水準的機率——DSR ≥ 95% 信心較高；50%~95% 證據尚不足以排除運氣；低於 50% 代表最佳策略的表現很可能只是搜索出來的運氣，即使 PBO 本身數字不高也應提高警覺。
                    </div>
                    <div style={{ fontSize: 11, color: S.textFaint, marginBottom: 6 }}>
                      logit(λ) 分布（每個 CSCV 切分得到一個值；λ ≤ 0 記為一次「過擬合」事件，以紅色標示）
                    </div>
                    <ResponsiveContainer width="100%" height={180}>
                      <BarChart data={histogram(pboResult.logits, 14)} margin={{ top: 6, right: 12, bottom: 0, left: 0 }}>
                        <CartesianGrid stroke={S.borderSoft} vertical={false} />
                        <XAxis dataKey="label" tick={{ fontSize: 9, fill: S.textFaint }} interval={1} stroke={S.border} />
                        <YAxis tick={{ fontSize: 9, fill: S.textFaint }} allowDecimals={false} stroke={S.border} width={28} />
                        <Tooltip
                          contentStyle={{ background: S.panelAlt, border: `1px solid ${S.border}`, borderRadius: 4, fontSize: 11 }}
                          labelStyle={{ color: S.textMuted }}
                        />
                        <Bar dataKey="count">
                          {histogram(pboResult.logits, 14).map((d, i) => (
                            <Cell key={i} fill={d.bin < 0 ? S.rose : S.teal} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                    <WfaPanel S={S} wfa={pboResult.wfa} paramLabelMap={pboResult.paramLabelMap} />
                    <OverfitEvaluation S={S} result={pboResult} />
                  </div>
                )}
              </>
            )}

            <div style={{ marginTop: 16, fontSize: 11, color: S.textFaint, lineHeight: 1.7 }}>
              <div>成交與成本：訊號以當日收盤計算、隔日套用；輪動當天以開盤價成交（舊標的計隔夜、新標的計盤中），依左側設定扣手續費（買賣各一次）與證交稅（僅賣出），其餘日子為收盤對收盤、無成本。未另計滑價（美元 ETF 除外）。</div>
              <div>資料：各 ETF 上市前在原始檔中為回填的佔位資料，回測起始日鎖定在錨點標的真正有行情的第一天，較晚上市的標的會在側欄提示真實起始日。均線可選收盤價或當日開盤價（MA Rotation II）；VIX 分位門檻逐日以滾動視窗重算，不使用未來資料。</div>
              <div>績效指標：CAGR 以 252 日/年換算；Sharpe／Sortino 以日報酬年化並扣無風險利率；UPI = (CAGR − 無風險利率) / Ulcer Index；回撤與 Ulcer Index 皆相對歷史高點。交易分析以「一次輪動買進到下次賣出」為一筆，只計入已平倉且完整落在所選範圍內的交易。</div>
              <div>Alpha 分析：單因子 CAPM（α 年化＝日 α×252，t 值用 Newey-West 5 期）；資訊比率＝（策略−基準）年化報酬 ÷ 追蹤誤差；β⁺／β⁻ 為基準漲／跌日分開估計；TM γ 為凸性係數。</div>
              <div>PBO／WFA／DSR：PBO 以 CSCV 估計參數搜索的過擬合機率，WFA 為前向分析，DSR 扣除搜索 N 組參數的多重比較效應；皆為診斷工具，無法保證未來表現。</div>
            </div>
          </div>
        </div>
      </div>

      {/* 頁尾（站內統一） */}
      <footer style={{ borderTop: `1px solid ${S.borderSoft}`, padding: "20px 24px 28px", textAlign: "center", fontSize: 12, lineHeight: 1.8, color: S.textFaint }}>
        <div style={{ fontFamily: FONT_MONO, marginBottom: 6, display: "flex", justifyContent: "center", gap: 16, flexWrap: "wrap" }}>
          <a className="lv-link" href="https://leveragevolatilitylife.github.io/" style={{ color: S.textMuted, textDecoration: "none" }}>入口</a>
          <a className="lv-link" href="https://leveragevolatilitylife.github.io/TWN-Investment-Notes/" style={{ color: S.textMuted, textDecoration: "none" }}>投資筆記</a>
          <a className="lv-link" href="https://leveragevolatilitylife.github.io/TWN-Stocks-Rotation-Strategy/" style={{ color: S.textMuted, textDecoration: "none" }}>波動率輪換策略儀表板</a>
        </div>
        本網站與所連結頁面之內容僅為個人資料整理與策略追蹤工具，不構成任何投資建議。
      </footer>
    </div>
  );
}

/* ---------- 小型 UI 元件 ---------- */
function SectionLabel({ text }) {
  return (
    <div style={{ fontSize: 11.5, fontWeight: 700, color: THEME.textMuted, marginBottom: 8, marginTop: 4, letterSpacing: "0.01em" }}>
      {text}
    </div>
  );
}
function FieldLabel({ text }) {
  return <div style={{ fontSize: 11, color: THEME.textFaint, marginBottom: 3 }}>{text}</div>;
}
function HintText({ text }) {
  return <div style={{ fontSize: 10.5, color: THEME.textFaint, marginTop: 6, lineHeight: 1.5 }}>{text}</div>;
}
function TwoCol({ children }) {
  const items = [].concat(children).filter(Boolean);
  return <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 4 }}>{items.map((c, i) => <div key={i} style={{ flex: "1 1 calc(50% - 4px)", minWidth: 0 }}>{c}</div>)}</div>;
}
function ToggleRow({ checked, onChange, label }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, marginBottom: 10, cursor: "pointer" }}>
      <input className="chk" type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
/* 縮放滑桿：取代 Recharts Brush（把手太窄、受控模式拖曳時會卡）。
   以 Pointer Events 實作，支援滑鼠／觸控：拖兩端把手＝調整起訖、拖中間＝平移、點空白處＝跳至該位置、雙擊＝還原全期。
   拖曳中先更新本地預覽，再以節流方式通知父層重算，放開時一定送出最終值。 */
function ZoomSlider({ S, points, seriesKey, a, b, onChange }) {
  const n = points.length;
  const trackRef = useRef(null);
  const dragRef = useRef(null);
  const lastCommit = useRef(0);
  const [live, setLive] = useState(null);
  const win = live || { a, b };
  const MIN_LEN = Math.min(5, Math.max(1, n - 1));

  const spark = useMemo(() => {
    if (n < 2) return "";
    const step = Math.max(1, Math.floor(n / 400));
    const ys = [];
    for (let i = 0; i < n; i += step) { const v = points[i][seriesKey]; if (v != null) ys.push([i, v]); }
    if (ys.length < 2) return "";
    let lo = Infinity, hi = -Infinity;
    for (const [, v] of ys) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const span = hi - lo || 1;
    return ys.map(([i, v], k) => `${k ? "L" : "M"}${((i / (n - 1)) * 1000).toFixed(1)},${(36 - ((v - lo) / span) * 32).toFixed(1)}`).join(" ");
  }, [points, seriesKey, n]);

  const idxFromX = (clientX) => {
    const r = trackRef.current.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
    return Math.round(f * (n - 1));
  };
  const commit = (w, force) => {
    const now = performance.now();
    if (force || now - lastCommit.current > 70) { lastCommit.current = now; onChange(w.a, w.b); }
  };
  const begin = (e, mode) => {
    e.preventDefault(); e.stopPropagation();
    trackRef.current.setPointerCapture(e.pointerId);
    const idx = idxFromX(e.clientX);
    dragRef.current = { mode, a0: win.a, b0: win.b, grab: idx - win.a };
    setLive({ a: win.a, b: win.b });
  };
  const move = (e) => {
    const d = dragRef.current;
    if (!d) return;
    const idx = idxFromX(e.clientX);
    let w;
    if (d.mode === "l") w = { a: Math.max(0, Math.min(idx, d.b0 - MIN_LEN)), b: d.b0 };
    else if (d.mode === "r") w = { a: d.a0, b: Math.min(n - 1, Math.max(idx, d.a0 + MIN_LEN)) };
    else {
      const width = d.b0 - d.a0;
      const na = Math.max(0, Math.min(n - 1 - width, idx - d.grab));
      w = { a: na, b: na + width };
    }
    d.last = w;
    setLive(w);
    commit(w, false);
  };
  const end = (e) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    try { trackRef.current.releasePointerCapture(e.pointerId); } catch (_) { /* 已釋放 */ }
    const w = d.last || { a: d.a0, b: d.b0 };
    setLive(null);
    onChange(w.a, w.b);
  };
  const trackDown = (e) => {
    // 點在空白處：把目前選取窗口的中心移到點擊位置，並直接進入平移拖曳
    const idx = idxFromX(e.clientX);
    const width = win.b - win.a;
    const na = Math.max(0, Math.min(n - 1 - width, Math.round(idx - width / 2)));
    e.preventDefault();
    trackRef.current.setPointerCapture(e.pointerId);
    dragRef.current = { mode: "m", a0: na, b0: na + width, grab: Math.round(width / 2), last: { a: na, b: na + width } };
    setLive({ a: na, b: na + width });
    commit({ a: na, b: na + width }, true);
  };
  if (n < 2) return null;
  const left = (win.a / (n - 1)) * 100, right = (win.b / (n - 1)) * 100;
  const full = win.a <= 0 && win.b >= n - 1;
  const handle = (mode, pos) => (
    <div
      onPointerDown={(e) => begin(e, mode)}
      title={mode === "l" ? "拖曳調整起點" : "拖曳調整終點"}
      style={{ position: "absolute", top: 0, bottom: 0, left: `${pos}%`, width: 22, marginLeft: -11, cursor: "ew-resize", display: "flex", alignItems: "center", justifyContent: "center", touchAction: "none", zIndex: 2 }}
    >
      <div style={{ width: 8, height: 30, borderRadius: 3, background: S.gold, boxShadow: "0 0 0 1px rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ width: 2, height: 14, borderLeft: "1px solid rgba(0,0,0,0.45)", borderRight: "1px solid rgba(0,0,0,0.45)", boxSizing: "border-box" }} />
      </div>
    </div>
  );
  return (
    <div style={{ margin: "4px 16px 0 58px" }}>
      <div
        ref={trackRef}
        onPointerDown={trackDown}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={() => { dragRef.current = null; setLive(null); onChange(0, n - 1); }}
        style={{ position: "relative", height: 44, background: S.panelAlt, border: `1px solid ${S.border}`, borderRadius: 4, cursor: "pointer", touchAction: "none", userSelect: "none" }}
      >
        <svg viewBox="0 0 1000 40" preserveAspectRatio="none" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
          <path d={spark} fill="none" stroke={S.textFaint} strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
        </svg>
        <div style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: `${left}%`, background: "rgba(0,0,0,0.38)", pointerEvents: "none" }} />
        <div style={{ position: "absolute", top: 0, bottom: 0, left: `${right}%`, right: 0, background: "rgba(0,0,0,0.38)", pointerEvents: "none" }} />
        <div
          onPointerDown={(e) => begin(e, "m")}
          title="拖曳平移選取區"
          style={{ position: "absolute", top: 0, bottom: 0, left: `${left}%`, width: `${right - left}%`, border: `1px solid ${S.gold}`, boxSizing: "border-box", cursor: full ? "default" : "grab", touchAction: "none", background: "rgba(255,255,255,0.04)" }}
        />
        {handle("l", left)}
        {handle("r", right)}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10.5, color: S.textFaint, marginTop: 3 }}>
        <span>{points[win.a].date}</span>
        <span>{full ? "全期（拖曳把手縮放，雙擊還原）" : `${win.b - win.a + 1} 個交易日（雙擊還原全期）`}</span>
        <span>{points[win.b].date}</span>
      </div>
    </div>
  );
}

function RadioLabel({ checked, onChange, label }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer", color: THEME.textMuted }}>
      <input className="chk" type="radio" checked={checked} onChange={onChange} />
      {label}
    </label>
  );
}
function Th({ children, align = "right" }) {
  return (
    <th style={{ padding: "8px 10px", fontSize: 11, fontWeight: 600, color: THEME.textMuted, textAlign: align, whiteSpace: "nowrap" }}>
      {children}
    </th>
  );
}
function Td({ children, align = "right", colorize = false, value = 0, S = THEME }) {
  let color = S.text;
  if (colorize) color = value > 0 ? S.teal : value < 0 ? S.rose : S.text;
  return (
    <td style={{ padding: "7px 10px", textAlign: align, whiteSpace: "nowrap", color }}>{children}</td>
  );
}
function hexToRgba(hex, alpha) {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
/* 色階表格格子：與儀表板（TWN-Stocks-Rotation-Strategy）「風險程度」同一組紅→黃→綠色階（#FF2400 → #FFE135 → #00FF7F），
   但改依「同一列」數值大小線性對應：該列最小值＝最不利（紅）、最大值＝最有利（綠），其間連續內插；底色調暗以便閱讀白色數字。
   mode="diverge"：報酬類，數值愈高愈有利；mode="sequential"：標準差，數值愈低愈有利。
   rowValues：該列所有策略的數值；只有一個策略、或該列數值全相同時取中間色。 */
const RISK_COLORS = { R: [255, 36, 0], M: [255, 225, 53], G: [0, 255, 127] };
function riskColorAt(f) {
  const { R, M, G } = RISK_COLORS;
  const a = f < 0.5 ? R : M, b = f < 0.5 ? M : G, u = f < 0.5 ? f / 0.5 : (f - 0.5) / 0.5;
  return a.map((v, k) => Math.round(v + (b[k] - v) * u));
}
function HeatTd({ value, rowValues, mode = "diverge", align = "right", children }) {
  let bg = "transparent";
  if (value != null) {
    const vals = (rowValues || []).filter((v) => v != null);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    let f = hi > lo ? (value - lo) / (hi - lo) : 0.5;
    if (mode === "sequential") f = 1 - f;
    const c = riskColorAt(Math.max(0, Math.min(1, f)));
    bg = `rgba(${c[0]}, ${c[1]}, ${c[2]}, 0.34)`;
  }
  return (
    <td style={{ padding: "7px 10px", textAlign: align, whiteSpace: "nowrap", background: bg, color: "#ffffff", textShadow: "0 1px 1px rgba(0,0,0,.5)" }}>
      {children}
    </td>
  );
}
/* 換倉箭頭：固定小尺寸三角形（類似 TradingView 回測標記）：轉入 00631L＝綠色朝上、畫在曲線下方；轉入 00635U＝紅色朝下、畫在曲線上方 */
function SwitchArrow({ cx, cy, kind, S }) {
  if (cx == null || cy == null || Number.isNaN(cx) || Number.isNaN(cy)) return null;
  const w = 4.5; // 半寬
  const h = 8; // 高
  const gap = 3; // 與曲線的間距
  if (kind === "toLong") {
    const tip = cy + gap;
    return <polygon points={`${cx},${tip} ${cx - w},${tip + h} ${cx + w},${tip + h}`} fill={S.teal} stroke={S.bg} strokeWidth={0.8} style={{ pointerEvents: "none" }} />;
  }
  const tip = cy - gap;
  return <polygon points={`${cx},${tip} ${cx - w},${tip - h} ${cx + w},${tip - h}`} fill={S.rose} stroke={S.bg} strokeWidth={0.8} style={{ pointerEvents: "none" }} />;
}
// 滑鼠停在圖上時的數值列：固定顯示在圖表上方，不遮擋曲線
function ReadoutStrip({ S, point, series, fmt }) {
  return (
    <div
      className="mono"
      style={{ display: "flex", flexWrap: "wrap", gap: "2px 14px", alignItems: "center", minHeight: 36, padding: "0 10px 8px", fontSize: 11 }}
    >
      {point ? (
        <>
          <span style={{ color: S.textMuted }}>{point.date}</span>
          {series.map((sr) => (
            <span key={sr.key} style={{ color: sr.color, whiteSpace: "nowrap" }}>
              ● {sr.name}：{point[sr.key] == null ? "—" : fmt(point[sr.key])}
            </span>
          ))}
        </>
      ) : (
        <span style={{ color: S.textFaint }}>將滑鼠移到圖上，可在此查看當日數值（不會遮住曲線）</span>
      )}
    </div>
  );
}

function EmptyState({ S }) {
  return (
    <div style={{ height: 420, display: "flex", alignItems: "center", justifyContent: "center", color: S.textFaint, fontSize: 13 }}>
      設定左側參數後，點擊「加入比較」開始回測
    </div>
  );
}
function WfaPanel({ S, wfa, paramLabelMap }) {
  const thS = { padding: "6px 8px", fontSize: 10.5, fontWeight: 600, color: S.textMuted, textAlign: "right", whiteSpace: "nowrap", borderBottom: `1px solid ${S.border}` };
  const tdS = { padding: "5px 8px", fontSize: 11, textAlign: "right", whiteSpace: "nowrap", borderBottom: `1px solid ${S.borderSoft}`, fontVariantNumeric: "tabular-nums" };
  if (!wfa) return null;
  if (wfa.error) {
    return (
      <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${S.borderSoft}` }}>
        <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>前向分析 (Walk Forward Analysis)</div>
        <div style={{ fontSize: 12, color: S.rose }}>{wfa.error}</div>
      </div>
    );
  }
  const paramText = (p) => Object.entries(p).map(([k, v]) => `${paramLabelMap[k] || k}=${v}`).join("、");
  return (
    <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${S.borderSoft}` }}>
      <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>前向分析 (Walk Forward Analysis)</div>
      <div style={{ fontSize: 11, color: S.textFaint, marginBottom: 12, lineHeight: 1.6 }}>
        {wfa.mode === "anchored" ? "錨定視窗" : "滾動視窗"}・樣本內{wfa.mode === "anchored" ? "自期初起擴張（最短 " : " "}{wfa.isYears} 年{wfa.mode === "anchored" ? "）" : ""}・樣本外 {wfa.osMonths} 個月・共 {wfa.foldCount} 折。
        每折在樣本內從候選網格挑 Sharpe 最高者，再看它在緊接著的樣本外表現；下列績效是把各折樣本外串接而成（約 {wfa.oosDays} 個交易日），Sharpe 已年化、未扣無風險利率。
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 24, marginBottom: 14 }}>
        <StatBlock S={S} label="串接樣本外 Sharpe" value={num(wfa.oosSharpe, 2)} big highlight={wfa.oosSharpe > 0.5 ? "teal" : wfa.oosSharpe > 0 ? "gold" : "rose"} />
        <StatBlock S={S} label="串接樣本外 CAGR" value={pct(wfa.oosCagr, 1)} />
        <StatBlock S={S} label="串接樣本外最大回撤" value={pct(wfa.oosMdd, 1)} />
        <StatBlock S={S} label="平均樣本內 Sharpe" value={num(wfa.meanIS, 2)} />
        <StatBlock S={S} label="WFE（樣本外/樣本內 Sharpe）" value={wfa.wfe == null ? "—" : num(wfa.wfe, 2)} highlight={wfa.wfe == null ? null : wfa.wfe >= 0.5 ? "teal" : wfa.wfe >= 0.25 ? "gold" : "rose"} />
        <StatBlock S={S} label="樣本外正報酬折數" value={pct(wfa.posFolds, 0)} />
        <StatBlock S={S} label="勝過候選中位數折數" value={pct(wfa.beatMedian, 0)} />
        <StatBlock S={S} label="選中參數的平均樣本外名次" value={pct(wfa.meanRankPct, 0)} />
        <StatBlock S={S} label="候選中位數樣本外 Sharpe" value={num(wfa.medianCandSharpe, 2)} />
      </div>
      <div style={{ overflowX: "auto", maxHeight: 260, overflowY: "auto", border: `1px solid ${S.borderSoft}`, borderRadius: 4 }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead style={{ position: "sticky", top: 0, background: S.panel }}>
            <tr>
              <th style={{ ...thS, textAlign: "left" }}>#</th>
              <th style={{ ...thS, textAlign: "left" }}>樣本內期間</th>
              <th style={{ ...thS, textAlign: "left" }}>樣本外期間</th>
              <th style={{ ...thS, textAlign: "left" }}>該折選出的參數</th>
              <th style={thS}>樣本內 Sharpe</th>
              <th style={thS}>樣本外 Sharpe</th>
              <th style={thS}>樣本外報酬</th>
              <th style={thS}>樣本外名次</th>
            </tr>
          </thead>
          <tbody>
            {wfa.folds.map((f, i) => (
              <tr key={i}>
                <td style={{ ...tdS, textAlign: "left", color: S.textFaint }}>{i + 1}</td>
                <td style={{ ...tdS, textAlign: "left", color: S.textMuted }}>{f.isFrom} ~ {f.isTo}</td>
                <td style={{ ...tdS, textAlign: "left", color: S.textMuted }}>{f.osFrom} ~ {f.osTo}</td>
                <td style={{ ...tdS, textAlign: "left" }}>{paramText(f.params)}</td>
                <td style={tdS}>{num(f.isSharpe, 2)}</td>
                <td style={{ ...tdS, color: f.osSharpe > 0 ? S.teal : S.rose }}>{num(f.osSharpe, 2)}</td>
                <td style={{ ...tdS, color: f.osReturn > 0 ? S.teal : S.rose }}>{pct(f.osReturn, 1)}</td>
                <td style={tdS}>{pct(f.rankPct, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 11, color: S.textFaint, marginTop: 8, lineHeight: 1.6 }}>
        名次＝該折選出者的樣本外 Sharpe 勝過多少比例的其他候選（100% 為最佳、50% 為中位數）。WFE 越接近或高於 1，代表樣本內的優勢較能延續到樣本外；明顯偏低（如 &lt; 0.5）代表樣本內表現多半縮水。
      </div>
    </div>
  );
}

function OverfitEvaluation({ S, result }) {
  const ev = evaluateOverfitting(result);
  const toneColor = ev.tone === "teal" ? S.teal : ev.tone === "gold" ? S.gold : S.rose;
  const verdictColor = (v) => (v === "良好" ? S.teal : v === "尚可" ? S.gold : v === "無法計算" ? S.textFaint : S.rose);
  return (
    <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${S.borderSoft}` }}>
      <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 10 }}>過擬合綜合評價</div>
      <div style={{ background: S.panelAlt, border: `1px solid ${S.border}`, borderLeft: `3px solid ${toneColor}`, borderRadius: 4, padding: "10px 14px", marginBottom: 12 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: toneColor }}>{ev.level}</div>
        <div style={{ fontSize: 11, color: S.textFaint, marginTop: 2 }}>
          綜合得分 {ev.total} / {ev.maxTotal}（PBO、DSR、前向分析各 0~2 分；候選策略平均相關係數不計分，僅用來調整對其他指標的信任程度）
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
        {ev.items.map((it) => (
          <div key={it.key} style={{ fontSize: 12, lineHeight: 1.6 }}>
            <span style={{ fontWeight: 600 }}>{it.key}</span>
            <span style={{ color: S.textMuted }}>　{it.valueText}　</span>
            <span style={{ color: verdictColor(it.verdict), fontWeight: 600 }}>{it.verdict}</span>
            <span style={{ color: S.textFaint, fontSize: 10.5 }}>　（{it.rule}）</span>
            <div style={{ color: S.textMuted, fontSize: 11.5 }}>{it.detail}</div>
          </div>
        ))}
      </div>
      {ev.notes.length > 0 && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: S.textMuted, marginBottom: 4 }}>交叉判讀</div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, color: S.textMuted, lineHeight: 1.7 }}>
            {ev.notes.map((n, i) => <li key={i}>{n}</li>)}
          </ul>
        </div>
      )}
      {ev.advice.length > 0 && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: S.textMuted, marginBottom: 4 }}>建議</div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, color: S.textMuted, lineHeight: 1.7 }}>
            {ev.advice.map((n, i) => <li key={i}>{n}</li>)}
          </ul>
        </div>
      )}
      <div style={{ fontSize: 10.5, color: S.textFaint, lineHeight: 1.6 }}>
        此評價是依固定門檻自動產生的規則式摘要，用來幫助快速判讀，並非統計檢定或投資建議；各門檻（20%／50%／95% 等）為常見經驗值。所有指標都建立在同一段歷史資料上，無法取代真正未見過的新資料驗證。
      </div>
    </div>
  );
}

function StatBlock({ S, label, value, big = false, highlight = null }) {
  const color = highlight === "rose" ? S.rose : highlight === "gold" ? S.gold : highlight === "teal" ? S.teal : S.text;
  return (
    <div>
      <div style={{ fontSize: 10.5, color: S.textFaint, marginBottom: 3 }}>{label}</div>
      <div className="mono" style={{ fontSize: big ? 22 : 14, fontWeight: 700, color }}>
        {value}
      </div>
    </div>
  );
}
function selectStyle(S) {
  return {
    background: S.panelAlt,
    border: `1px solid ${S.border}`,
    color: S.text,
    borderRadius: 4,
    padding: "5px 6px",
    fontSize: 12.5,
    width: "100%",
  };
}
