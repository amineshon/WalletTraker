"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Mnemonic, randomBytes } from "ethers";

type DeriveResult = {
  valid: boolean;
  address?: string;
  ethereum?: string;
  tron?: string;
  bitcoin?: string;
  bitcoinAccounts?: TonAccount[];
  tonAccounts?: TonAccount[];
  message?: string;
};

type NetworkLink = {
  network: string;
  ok: boolean;
  detail: string;
};

type NetworkStatus = {
  ethereum: NetworkLink;
  tron: NetworkLink;
  bitcoin: NetworkLink;
  bnb: NetworkLink;
  ton: NetworkLink;
};

type TonAccount = {
  label: string;
  address: string;
  has_transactions?: boolean;
  transaction_count?: number;
  balance?: string;
  tokens?: { symbol: string; balance: string }[];
};

type NetworkTransactionInfo = {
  network: string;
  has_transactions: boolean;
  transaction_count?: number;
  balance?: string;
  tokens?: { symbol: string; balance: string }[];
  recent_transactions?: any[];
};

type ValidResult = {
  seq: number;
  order: string[];
  address: string;
  ethereum?: string;
  tron?: string;
  bitcoin?: string;
  bitcoin_accounts?: TonAccount[];
  networks?: {
    ethereum?: NetworkTransactionInfo;
    bnb?: NetworkTransactionInfo;
    tron?: NetworkTransactionInfo;
    bitcoin?: NetworkTransactionInfo;
  };
  ton_accounts?: TonAccount[];
};

const RECENT_LIMIT = 100;

function resultKey(result: Pick<ValidResult, "order" | "ethereum" | "tron" | "bitcoin" | "ton_accounts">): string {
  const ton = (result.ton_accounts || []).map(account => account.address).join(",");
  return `${result.order.join(" ")}|${result.ethereum || ""}|${result.tron || ""}|${result.bitcoin || ""}|${ton}`;
}

function isFunded(result: ValidResult): boolean {
  return hasPositiveBalance(result.networks?.ethereum)
    || hasPositiveBalance(result.networks?.bnb)
    || hasPositiveBalance(result.networks?.tron)
    || hasPositiveBalance(result.networks?.bitcoin)
    || (result.bitcoin_accounts || []).some(account => hasPositiveBalance(account))
    || (result.ton_accounts || []).some(account => hasPositiveBalance(account));
}

function activityLines(result: ValidResult): string[] {
  const lines: string[] = [];
  const networks: [string, NetworkTransactionInfo | undefined, string, number][] = [
    ["Ethereum", result.networks?.ethereum, "ETH", 4],
    ["BNB Chain", result.networks?.bnb, "BNB", 4],
    ["Tron", result.networks?.tron, "TRX", 4]
  ];
  for (const [name, info, unit, digits] of networks) {
    if (info?.has_transactions || hasPositiveBalance(info)) {
      lines.push(`${name} ${formatAmount(info?.balance, digits)} ${unit} · ${info?.transaction_count || 0} tx`);
    }
  }
  const bitcoinAccounts = result.bitcoin_accounts || [];
  if (bitcoinAccounts.length === 0 && (result.networks?.bitcoin?.has_transactions || hasPositiveBalance(result.networks?.bitcoin))) {
    lines.push(`Bitcoin ${formatAmount(result.networks?.bitcoin?.balance, 6)} BTC · ${result.networks?.bitcoin?.transaction_count || 0} tx`);
  }
  for (const account of bitcoinAccounts) {
    if (account.has_transactions || hasPositiveBalance(account)) {
      lines.push(`${account.label} ${formatAmount(account.balance, 6)} BTC · ${account.transaction_count || 0} tx`);
    }
  }
  for (const account of result.ton_accounts || []) {
    if (account.has_transactions || hasPositiveBalance(account)) {
      lines.push(`${account.label} ${formatAmount(account.balance, 4)} TON · ${account.transaction_count || 0} tx`);
    }
  }
  return lines;
}

function hasActivity(result: ValidResult): boolean {
  return result.networks?.ethereum?.has_transactions === true
    || result.networks?.bnb?.has_transactions === true
    || result.networks?.tron?.has_transactions === true
    || result.networks?.bitcoin?.has_transactions === true
    || (result.bitcoin_accounts || []).some(account => account.has_transactions === true)
    || (result.ton_accounts || []).some(account => account.has_transactions === true);
}

const WORD_COUNTS = [12, 15, 18, 21, 24];

function permCount(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

function sanitizeWords(ws: string[]): string[] {
  return ws.map(w => w.trim().toLowerCase()).filter(w => w.length > 0);
}

function hasPositiveBalance(info?: { balance?: string }): boolean {
  if (!info?.balance) return false;
  const value = parseFloat(info.balance);
  return Number.isFinite(value) && value > 0;
}

function getRandomSubset(source: string[], count: number): string[] {
  const pool = [...source];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

function formatAmount(value: string | undefined, digits: number): string {
  const parsed = parseFloat(value || "0");
  if (!Number.isFinite(parsed)) return (0).toFixed(digits);
  return parsed.toFixed(digits);
}

const COMMON_WORDS_PRESET: string[] = [
  "abandon", "ability", "able", "about", "above", "absent", "absorb", "abstract",
  "absurd", "abuse", "access", "accident", "account", "accuse", "achieve", "acid",
  "acoustic", "acquire", "across", "act", "action", "actor", "actress", "actual"
];

async function tryDerive(words: string[], passphrase: string): Promise<DeriveResult> {
  const all = sanitizeWords(words);
  if (!WORD_COUNTS.includes(all.length)) {
    return { valid: false, message: "Word count must be 12/15/18/21/24" };
  }

  const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:8085";

  try {
    const response = await fetch(`${backendUrl}/derive-all`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        words: all,
        passphrase: passphrase || "",
        account_index: 0,
        change: 0,
        address_index: 0
      })
    });

    const data = await response.json();
    if (data.valid_mnemonic) {
      return {
        valid: true,
        address: data.ethereum || "",
        ethereum: data.ethereum || "",
        tron: data.tron || "",
        bitcoin: data.bitcoin || "",
        bitcoinAccounts: data.bitcoin_accounts || [],
        tonAccounts: data.ton_accounts || [],
        message: data.message || undefined
      };
    }
    return { valid: false, message: data.message || "Invalid" };
  } catch (e: any) {
    return { valid: false, message: e?.message || "Error connecting to backend" };
  }
}

async function checkTransactions(ethereum?: string, tron?: string, bitcoin?: string, tonAccounts?: TonAccount[], bitcoinAccounts?: TonAccount[]): Promise<{
  ethereum?: NetworkTransactionInfo;
  bnb?: NetworkTransactionInfo;
  tron?: NetworkTransactionInfo;
  bitcoin?: NetworkTransactionInfo;
  bitcoin_accounts?: TonAccount[];
  ton_accounts?: TonAccount[];
}> {
  const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:8085";

  try {
    const response = await fetch(`${backendUrl}/check-transactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ethereum_address: ethereum || null,
        tron_address: tron || null,
        bitcoin_address: bitcoin || null,
        bitcoin_accounts: (bitcoinAccounts || []).map(account => ({ label: account.label, address: account.address })),
        ton_accounts: (tonAccounts || []).map(account => ({ label: account.label, address: account.address }))
      })
    });
    return await response.json();
  } catch {
    return {};
  }
}

function withCheckedNetworks(result: ValidResult, txData: Awaited<ReturnType<typeof checkTransactions>>): ValidResult {
  const checkedTon = new Map((txData.ton_accounts || []).map(account => [account.address, account]));
  const checkedBitcoin = new Map((txData.bitcoin_accounts || []).map(account => [account.address, account]));
  return {
    ...result,
    networks: {
      ethereum: txData.ethereum,
      bnb: txData.bnb,
      tron: txData.tron,
      bitcoin: txData.bitcoin
    },
    bitcoin_accounts: (result.bitcoin_accounts || []).map(account => checkedBitcoin.get(account.address) || account),
    ton_accounts: (result.ton_accounts || []).map(account => checkedTon.get(account.address) || account)
  };
}

export default function Page() {
  const [wordCount, setWordCount] = useState<number>(12);
  const [words, setWords] = useState<string[]>(Array(12).fill(""));
  const [locks, setLocks] = useState<boolean[]>(Array(12).fill(false));
  const [passphrase, setPassphrase] = useState<string>("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [address, setAddress] = useState<string>("");
  const [status, setStatus] = useState<string>("Ready to check an order or search the unlocked slots.");
  const [busy, setBusy] = useState<boolean>(false);
  const [searching, setSearching] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>("");
  const [validResults, setValidResults] = useState<ValidResult[]>([]);
  const [fundedResults, setFundedResults] = useState<ValidResult[]>([]);
  const [activeResults, setActiveResults] = useState<ValidResult[]>([]);
  const [stopFlag, setStopFlag] = useState<boolean>(false);
  const [onChainEnabled, setOnChainEnabled] = useState<boolean>(true);
  const [randomOrder, setRandomOrder] = useState<boolean>(false);
  const [filterType, setFilterType] = useState<"all" | "withTx" | "withoutTx">("all");
  const [activeTab, setActiveTab] = useState<"balance" | "activity" | "latest">("balance");
  const [progress, setProgress] = useState<{ tried: number; total: number; found: number; current: string }>({ tried: 0, total: 0, found: 0, current: "" });
  const stopRef = useRef(false);
  const jobRef = useRef<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [balanceRefreshing, setBalanceRefreshing] = useState(false);
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus | null>(null);
  const [networkChecking, setNetworkChecking] = useState(false);

  const refreshNetworkStatus = async () => {
    const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:8085";
    setNetworkChecking(true);
    try {
      const response = await fetch(`${backendUrl}/network-status`);
      if (!response.ok) throw new Error("status failed");
      setNetworkStatus(await response.json());
    } catch {
      setNetworkStatus({
        ethereum: { network: "ethereum", ok: false, detail: "Backend unreachable" },
        tron: { network: "tron", ok: false, detail: "Backend unreachable" },
        bitcoin: { network: "bitcoin", ok: false, detail: "Backend unreachable" },
        bnb: { network: "bnb", ok: false, detail: "Backend unreachable" },
        ton: { network: "ton", ok: false, detail: "Backend unreachable" }
      });
    } finally {
      setNetworkChecking(false);
    }
  };

  useEffect(() => {
    void refreshNetworkStatus();
    const timer = window.setInterval(() => void refreshNetworkStatus(), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const filledCount = useMemo(() => words.filter(w => w.trim()).length, [words]);
  const lockedCount = useMemo(() => locks.filter(Boolean).length, [locks]);
  const movableCount = useMemo(() => words.filter((_, i) => !locks[i]).length, [words, locks]);
  const permutationCount = useMemo(() => permCount(movableCount), [movableCount]);
  const fillRatio = wordCount === 0 ? 0 : Math.round((filledCount / wordCount) * 100);

  const filteredResults = useMemo(() => {
    if (filterType === "withTx") {
      return validResults.filter(r => {
        return hasActivity(r);
      });
    }
    if (filterType === "withoutTx") {
      return validResults.filter(r => {
        return !hasActivity(r);
      });
    }
    return validResults;
  }, [validResults, filterType]);

  const handleChangeWord = (idx: number, val: string) => {
    setWords(prev => prev.map((w, i) => (i === idx ? val : w)));
  };

  const toggleLock = (idx: number) => {
    setLocks(prev => prev.map((v, i) => (i === idx ? !v : v)));
  };

  const changeWordCount = (n: number) => {
    setWordCount(n);
    setWords(prev => {
      const next = [...prev];
      if (next.length < n) return next.concat(Array(n - next.length).fill(""));
      return next.slice(0, n);
    });
    setLocks(prev => {
      const next = [...prev];
      if (next.length < n) return next.concat(Array(n - next.length).fill(false));
      return next.slice(0, n);
    });
    setAddress("");
    setStatus("Ready to check an order or search the unlocked slots.");
  };

  const clearAll = () => {
    setWords(Array(wordCount).fill(""));
    setLocks(Array(wordCount).fill(false));
    setAddress("");
    setStatus("Board cleared.");
    setPasteText("");
    setValidResults([]);
    setFundedResults([]);
    setActiveResults([]);
    setProgress({ tried: 0, total: 0, found: 0, current: "" });
  };

  const lockFilled = () => {
    setLocks(words.map(w => !!w.trim()));
    setStatus("Filled positions are locked. Empty slots stay searchable.");
  };

  const focusWord = (index: number) => {
    document.getElementById(`word-${index}`)?.focus();
  };

  const loadPhrase = (tokens: string[], fromIndex = 0) => {
    if (WORD_COUNTS.includes(tokens.length) && fromIndex === 0) {
      void inspectPhrase(tokens);
      return;
    }
    if (tokens.length === 0) return;
    setWords(prev => {
      const next = [...prev];
      tokens.forEach((token, offset) => {
        const index = fromIndex + offset;
        if (index < next.length) next[index] = token;
      });
      return next;
    });
    setStatus(`${Math.min(tokens.length, wordCount - fromIndex)} word${tokens.length === 1 ? "" : "s"} placed.`);
  };

  const applyPaste = () => {
    const tokens = sanitizeWords(pasteText.split(/\s+/));
    if (tokens.length === 0) {
      setStatus("Paste a phrase first.");
      return;
    }
    if (!WORD_COUNTS.includes(tokens.length)) {
      setStatus("Word count must be 12, 15, 18, 21, or 24.");
      return;
    }
    void inspectPhrase(tokens);
  };

  const applyRandomWords = () => {
    try {
      const entropyBytes = (wordCount / 3) * 4;
      const mnemonic = Mnemonic.fromEntropy(randomBytes(entropyBytes));
      const generated = mnemonic.phrase.split(" ");
      setWords(generated);
      setLocks(Array(wordCount).fill(false));
      setStatus("A valid random phrase is on the board. Lock the positions you want to keep.");
    } catch {
      setStatus("Could not generate words.");
    }
  };

  const applyCommonWords = () => {
    if (COMMON_WORDS_PRESET.length < wordCount) {
      setStatus("Not enough common words in the preset.");
      return;
    }
    const subset = getRandomSubset(COMMON_WORDS_PRESET, wordCount);
    setWords(subset);
    setLocks(Array(wordCount).fill(false));
    setStatus(`${wordCount} common words applied. This preset is not a valid checksum by itself.`);
  };

  function rememberChecked(result: ValidResult) {
    setValidResults([result]);
    setFundedResults(isFunded(result) ? [result] : []);
    setActiveResults(hasActivity(result) ? [result] : []);
    if (isFunded(result)) setActiveTab("balance");
    else if (hasActivity(result)) setActiveTab("activity");
    else setActiveTab("latest");
  }

  async function inspectPhrase(tokens: string[], phrasePass = passphrase) {
    const cleaned = sanitizeWords(tokens);
    if (!WORD_COUNTS.includes(cleaned.length)) {
      setStatus("Word count must be 12, 15, 18, 21, or 24.");
      return;
    }
    setWordCount(cleaned.length);
    setWords(cleaned);
    setLocks(Array(cleaned.length).fill(false));
    setPasteText(cleaned.join(" "));
    setBusy(true);
    setStatus("Checking this phrase on Ethereum, BNB Chain, Tron, Bitcoin, and TON…");
    setAddress("");
    try {
      const resp = await tryDerive(cleaned, phrasePass);
      if (!resp.valid) {
        setStatus(resp.message || "This order is not valid.");
        return;
      }
      setAddress(resp.address || "");
      const txData = await checkTransactions(resp.ethereum, resp.tron, resp.bitcoin, resp.tonAccounts, resp.bitcoinAccounts);
      const result = withCheckedNetworks({
        seq: 1,
        order: cleaned,
        address: resp.address || "",
        ethereum: resp.ethereum,
        tron: resp.tron,
        bitcoin: resp.bitcoin,
        bitcoin_accounts: resp.bitcoinAccounts || [],
        ton_accounts: resp.tonAccounts || []
      }, txData);
      rememberChecked(result);
      const lines = activityLines(result);
      if (lines.length && isFunded(result)) setStatus(`${lines.join(" · ")}. Open With balance.`);
      else if (lines.length) setStatus(`${lines.join(" · ")}. A zero balance stays in With transaction.`);
      else if (resp.message === "TON mnemonic") setStatus("Valid TON phrase. No balance or transaction on v3, v4, or v5.");
      else setStatus("Valid phrase. No balance or transaction on Ethereum, BNB Chain, Tron, Bitcoin, or TON.");
      window.setTimeout(() => document.getElementById("results")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    } finally {
      setBusy(false);
    }
  }

  async function checkCurrentOrder() {
    const board = sanitizeWords(words);
    const pasted = sanitizeWords(pasteText.split(/\s+/));
    const tokens = board.length === wordCount && board.length > 0 ? board : pasted;
    await inspectPhrase(tokens);
  }

  function* permutations(arr: string[]): Generator<string[]> {
    const a = [...arr];
    const c = new Array(a.length).fill(0);
    yield a.slice();
    let i = 1;
    while (i < a.length) {
      if (c[i] < i) {
        if (i % 2 === 0) {
          [a[0], a[i]] = [a[i], a[0]];
        } else {
          [a[c[i]], a[i]] = [a[i], a[c[i]]];
        }
        yield a.slice();
        c[i]++;
        i = 1;
      } else {
        c[i] = 0;
        i++;
      }
    }
  }

  function getMovableWords(): { fixed: (string | null)[]; pool: string[] } {
    const fixed = locks.map((locked, i) => (locked ? words[i] : null));
    const pool: string[] = [];
    words.forEach((w, i) => {
      if (!locks[i]) pool.push(w);
    });
    return { fixed, pool };
  }

  function openSearchSocket(jobId: string) {
    const previous = wsRef.current;
    if (previous && previous.readyState < WebSocket.CLOSING) previous.close();
    const httpUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:8085";
    const ws = new WebSocket(`${httpUrl.replace(/^http/, "ws")}/ws/search/${jobId}`);
    wsRef.current = ws;
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === "snapshot") {
        setProgress({ tried: msg.tried || 0, total: msg.total || 0, found: msg.found || 0, current: msg.current || "" });
        setStatus(msg.status_text || "Searching…");
        setSearching(Boolean(msg.running));
        setBusy(Boolean(msg.running));
        if (Array.isArray(msg.recent)) setValidResults(msg.recent);
        if (Array.isArray(msg.funded)) setFundedResults(msg.funded);
        if (Array.isArray(msg.active)) setActiveResults(msg.active);
      } else if (msg.type === "progress") {
        setProgress({ tried: msg.tried || 0, total: msg.total || 0, found: msg.found || 0, current: msg.current || "" });
        setStatus(msg.status_text || "Searching…");
        setSearching(Boolean(msg.running));
      } else if (msg.type === "valid" && msg.result) {
        setValidResults(prev => [msg.result, ...prev.filter((row: ValidResult) => row.seq !== msg.result.seq)].slice(0, RECENT_LIMIT));
      } else if (msg.type === "funded" && msg.result) {
        setActiveTab("balance");
        setFundedResults(prev => [msg.result, ...prev.filter((row: ValidResult) => row.seq !== msg.result.seq)]);
        setValidResults(prev => prev.map(row => row.seq === msg.result.seq ? msg.result : row));
      } else if (msg.type === "active" && msg.result) {
        if (!isFunded(msg.result)) setActiveTab("activity");
        setActiveResults(prev => [msg.result, ...prev.filter((row: ValidResult) => row.seq !== msg.result.seq)]);
        setValidResults(prev => prev.map(row => row.seq === msg.result.seq ? msg.result : row));
      } else if (msg.type === "done") {
        setProgress(prev => ({
          tried: msg.tried ?? prev.tried,
          total: msg.total ?? prev.total,
          found: msg.found ?? prev.found,
          current: ""
        }));
        setStatus(msg.status_text || "Search finished.");
        setSearching(false);
        setBusy(false);
        jobRef.current = null;
      }
    };
    ws.onclose = () => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      if (!stopRef.current && jobRef.current === jobId) {
        window.setTimeout(() => {
          if (!stopRef.current && jobRef.current === jobId) openSearchSocket(jobId);
        }, 1000);
      }
    };
  }

  async function tryPermutations() {
    setBusy(true);
    setSearching(true);
    setStatus("Searching unlocked positions…");
    setAddress("");
    setValidResults([]);
    setFundedResults([]);
    setActiveResults([]);
    stopRef.current = false;
    setStopFlag(false);

    const { pool } = getMovableWords();
    if (words.some(word => !word.trim()) || pool.some(word => !word.trim())) {
      setBusy(false);
      setSearching(false);
      setStatus("Fill every slot before searching.");
      return;
    }

    const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:8085";
    try {
      const response = await fetch(`${backendUrl}/search/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          words: words.map(word => word.trim().toLowerCase()),
          locks,
          passphrase,
          on_chain: onChainEnabled,
          random_order: randomOrder
        })
      });
      const data = await response.json();
      if (!data.job_id) {
        setBusy(false);
        setSearching(false);
        setStatus(data.error || "Could not start the search.");
        return;
      }
      jobRef.current = data.job_id;
      setProgress({ tried: 0, total: data.total || 0, found: 0, current: "" });
      openSearchSocket(data.job_id);
    } catch (e: any) {
      setBusy(false);
      setSearching(false);
      setStatus(e?.message || "Could not reach the backend.");
    }
  }

  async function refreshBalances() {
    if (fundedResults.length === 0 || balanceRefreshing) return;
    setBalanceRefreshing(true);
    try {
      const refreshed = await Promise.all(fundedResults.map(async (result) => {
        const txData = await checkTransactions(result.ethereum, result.tron, result.bitcoin, result.ton_accounts, result.bitcoin_accounts);
        return withCheckedNetworks(result, txData);
      }));
      setFundedResults(refreshed);
    } finally {
      setBalanceRefreshing(false);
    }
  }

  async function refreshActivity() {
    if (activeResults.length === 0 || balanceRefreshing) return;
    setBalanceRefreshing(true);
    try {
      const refreshed = await Promise.all(activeResults.map(async (result) => {
        const txData = await checkTransactions(result.ethereum, result.tron, result.bitcoin, result.ton_accounts, result.bitcoin_accounts);
        return withCheckedNetworks(result, txData);
      }));
      setActiveResults(refreshed);
    } finally {
      setBalanceRefreshing(false);
    }
  }

  const pastedWordCount = sanitizeWords(pasteText.split(/\s+/)).length;
  const canRun = !busy && (filledCount >= wordCount || WORD_COUNTS.includes(pastedWordCount));
  const progressValue = progress.total > 0 ? Math.min(100, (progress.tried / progress.total) * 100) : 0;
  const hugeSearch = permutationCount > 50000;

  return (
    <div className="min-h-screen">
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        <header className="mb-8 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-amber-300/30 bg-amber-300/10 px-3 py-1 text-xs font-medium tracking-wide text-amber-100">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-300" />
              Offline tool · keep this on your own machine
            </div>
            <h1 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">Seed order finder</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-zinc-400">
              Enter the words you have, lock the positions you trust, then check that order or search the rest.
            </p>
          </div>
          <ol className="grid grid-cols-3 gap-2 text-xs text-zinc-400 sm:min-w-[320px]">
            {["Enter words", "Lock known spots", "Check or search"].map((step, index) => (
              <li key={step} className="rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-3">
                <div className="mb-1 font-mono text-[11px] text-amber-200/80">0{index + 1}</div>
                <div className="text-zinc-200">{step}</div>
              </li>
            ))}
          </ol>
        </header>

        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(300px,0.9fr)]">
          <section className="rounded-3xl border border-white/10 bg-zinc-900/70 p-4 shadow-2xl shadow-black/30 sm:p-5">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-medium text-white">Phrase board</h2>
                <p className="text-xs text-zinc-500">Enter moves to the next word. Paste a full phrase into any slot.</p>
              </div>
              <div className="flex flex-wrap gap-1 rounded-2xl bg-black/30 p-1">
                {WORD_COUNTS.map(n => (
                  <button
                    key={n}
                    type="button"
                    disabled={busy}
                    onClick={() => changeWordCount(n)}
                    className={`min-w-11 rounded-xl px-3 py-1.5 text-sm font-medium transition ${
                      wordCount === n
                        ? "bg-white text-zinc-950"
                        : "text-zinc-400 hover:bg-white/5 hover:text-white"
                    } disabled:cursor-not-allowed disabled:opacity-40`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div className="mb-4 flex flex-col gap-2 rounded-2xl border border-white/10 bg-black/30 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap gap-2">
                {([
                  ["ethereum", "Ethereum"],
                  ["bnb", "BNB Chain"],
                  ["tron", "Tron"],
                  ["bitcoin", "Bitcoin"],
                  ["ton", "TON"]
                ] as const).map(([key, label]) => {
                  const link = networkStatus?.[key];
                  const online = link?.ok === true;
                  return (
                    <span
                      key={key}
                      title={link?.detail || "Checking"}
                      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs ${
                        !link
                          ? "border-white/10 text-zinc-400"
                          : online
                            ? "border-emerald-300/40 bg-emerald-300/10 text-emerald-100"
                            : "border-rose-300/40 bg-rose-300/10 text-rose-100"
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${!link ? "bg-zinc-500" : online ? "bg-emerald-300" : "bg-rose-300"} ${networkChecking ? "animate-pulse" : ""}`} />
                      {label}
                      <span className="text-[11px] opacity-80">{!link ? "Checking" : online ? "Connected" : "Down"}</span>
                    </span>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => void refreshNetworkStatus()}
                disabled={networkChecking}
                className="rounded-xl border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/5 disabled:opacity-50"
              >
                {networkChecking ? "Checking…" : "Recheck"}
              </button>
            </div>

            <div className="mb-4">
              <div className="mb-1.5 flex items-center justify-between text-xs text-zinc-500">
                <span>{filledCount} of {wordCount} filled</span>
                <span>{lockedCount} locked</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                <div className="h-full rounded-full bg-amber-300 transition-all" style={{ width: `${fillRatio}%` }} />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {words.map((word, i) => {
                const locked = locks[i];
                const filled = word.trim().length > 0;
                return (
                  <div
                    key={i}
                    className={`flex items-center gap-2 rounded-2xl border px-2.5 py-2 transition ${
                      locked
                        ? "border-amber-300/50 bg-amber-300/10"
                        : filled
                          ? "border-white/15 bg-black/30"
                          : "border-dashed border-white/15 bg-black/20"
                    }`}
                  >
                    <span className="w-7 shrink-0 text-center font-mono text-[11px] text-zinc-500">{String(i + 1).padStart(2, "0")}</span>
                    <input
                      id={`word-${i}`}
                      value={word}
                      disabled={busy}
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="word"
                      dir="ltr"
                      className="word-input"
                      onChange={e => handleChangeWord(i, e.target.value)}
                      onKeyDown={e => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          focusWord(Math.min(i + 1, words.length - 1));
                        }
                      }}
                      onPaste={e => {
                        const text = e.clipboardData.getData("text");
                        const tokens = sanitizeWords(text.split(/\s+/));
                        if (tokens.length > 1) {
                          e.preventDefault();
                          loadPhrase(tokens, WORD_COUNTS.includes(tokens.length) ? 0 : i);
                        }
                      }}
                    />
                    <button
                      type="button"
                      aria-pressed={locked}
                      aria-label={locked ? `Unlock word ${i + 1}` : `Lock word ${i + 1}`}
                      disabled={busy}
                      onClick={() => toggleLock(i)}
                      className={`grid h-8 w-8 shrink-0 place-items-center rounded-xl border text-xs transition ${
                        locked
                          ? "border-amber-200/40 bg-amber-200 text-zinc-950"
                          : "border-white/10 bg-white/5 text-zinc-400 hover:text-white"
                      } disabled:opacity-40`}
                    >
                      {locked ? <LockIcon /> : <UnlockIcon />}
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={lockFilled} disabled={busy} className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-40">
                Lock filled
              </button>
              <button type="button" onClick={clearAll} disabled={busy} className="rounded-xl border border-white/10 px-3 py-2 text-xs font-medium text-zinc-400 hover:border-rose-400/40 hover:text-rose-200 disabled:opacity-40">
                Clear board
              </button>
            </div>
          </section>

          <aside className="flex flex-col gap-4">
            <section className="rounded-3xl border border-white/10 bg-zinc-900/70 p-4 shadow-2xl shadow-black/20">
              <h2 className="text-sm font-medium text-white">Quick load</h2>
              <p className="mb-3 mt-1 text-xs text-zinc-500">Paste a full 12 to 24 word phrase and it is checked immediately.</p>
              <textarea
                value={pasteText}
                onChange={e => setPasteText(e.target.value)}
                onPaste={e => {
                  const tokens = sanitizeWords(e.clipboardData.getData("text").split(/\s+/));
                  if (WORD_COUNTS.includes(tokens.length)) {
                    e.preventDefault();
                    void inspectPhrase(tokens);
                  }
                }}
                dir="ltr"
                rows={4}
                placeholder="word word word …"
                className="w-full resize-none rounded-2xl border border-white/10 bg-black/40 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-amber-300/50"
              />
              <div className="mt-3 grid grid-cols-3 gap-2">
                <button type="button" onClick={applyPaste} disabled={busy} className="rounded-xl bg-white px-3 py-2 text-xs font-semibold text-zinc-950 hover:bg-zinc-200 disabled:opacity-40">
                  Check phrase
                </button>
                <button type="button" onClick={applyRandomWords} disabled={busy} className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-40">
                  Random
                </button>
                <button type="button" onClick={applyCommonWords} disabled={busy} className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-40">
                  Common
                </button>
              </div>
            </section>

            <section className="rounded-3xl border border-white/10 bg-zinc-900/70 p-4">
              <label htmlFor="passphrase" className="text-sm font-medium text-white">Passphrase</label>
              <p className="mb-3 mt-1 text-xs text-zinc-500">Leave empty when the wallet has no extra BIP39 passphrase.</p>
              <div className="flex gap-2">
                <input
                  id="passphrase"
                  type={showPassphrase ? "text" : "password"}
                  value={passphrase}
                  onChange={e => setPassphrase(e.target.value)}
                  dir="ltr"
                  autoComplete="off"
                  placeholder="Optional"
                  className="min-w-0 flex-1 rounded-2xl border border-white/10 bg-black/40 px-3 py-2 text-sm outline-none focus:border-amber-300/50"
                />
                <button
                  type="button"
                  onClick={() => setShowPassphrase(v => !v)}
                  className="rounded-2xl border border-white/10 px-3 text-xs text-zinc-300 hover:bg-white/5"
                >
                  {showPassphrase ? "Hide" : "Show"}
                </button>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={onChainEnabled}
                onClick={() => setOnChainEnabled(v => !v)}
                className="mt-4 flex w-full items-center justify-between rounded-2xl border border-white/10 bg-black/30 px-3 py-3 text-left"
              >
                <span>
                  <span className="block text-sm text-zinc-100">Check balances</span>
                  <span className="block text-xs text-zinc-500">Looks up ETH, BNB, TRX, BTC, and TON after a valid order.</span>
                </span>
                <span className={`relative h-6 w-11 rounded-full transition ${onChainEnabled ? "bg-emerald-400" : "bg-zinc-700"}`}>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-zinc-950 transition ${onChainEnabled ? "left-5" : "left-0.5"}`} />
                </span>
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={randomOrder}
                onClick={() => setRandomOrder(v => !v)}
                className="mt-2 flex w-full items-center justify-between rounded-2xl border border-white/10 bg-black/30 px-3 py-3 text-left"
              >
                <span>
                  <span className="block text-sm text-zinc-100">Random order</span>
                  <span className="block text-xs text-zinc-500">Tries every possible order once, in a random sequence, until the end.</span>
                </span>
                <span className={`relative h-6 w-11 rounded-full transition ${randomOrder ? "bg-sky-400" : "bg-zinc-700"}`}>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-zinc-950 transition ${randomOrder ? "left-5" : "left-0.5"}`} />
                </span>
              </button>

              <div className="mt-4 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!canRun}
                  onClick={checkCurrentOrder}
                  className="rounded-2xl bg-amber-300 px-3 py-3 text-sm font-semibold text-zinc-950 hover:bg-amber-200 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  Check order
                </button>
                <button
                  type="button"
                  disabled={!canRun}
                  onClick={tryPermutations}
                  className="rounded-2xl bg-white px-3 py-3 text-sm font-semibold text-zinc-950 hover:bg-zinc-200 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  Search orders
                </button>
              </div>
              {searching && (
                <button
                  type="button"
                  onClick={() => {
                    stopRef.current = true;
                    setStopFlag(true);
                    const jobId = jobRef.current;
                    const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:8085";
                    if (jobId) void fetch(`${backendUrl}/search/${jobId}/stop`, { method: "POST" });
                  }}
                  className="mt-2 w-full rounded-2xl border border-rose-400/40 bg-rose-400/10 px-3 py-2.5 text-sm font-medium text-rose-100"
                >
                  {stopFlag ? "Stopping…" : "Stop search"}
                </button>
              )}
              {!canRun && !busy && (
                <p className="mt-3 text-xs text-zinc-500">Fill all {wordCount} words to enable checking.</p>
              )}
            </section>

            <section className="grid grid-cols-3 gap-2">
              <Stat label="Filled" value={`${filledCount}/${wordCount}`} />
              <Stat label="Locked" value={String(lockedCount)} />
              <Stat label="Orders" value={filledCount === wordCount ? permutationCount.toLocaleString() : "—"} warn={filledCount === wordCount && hugeSearch} />
            </section>
            {filledCount === wordCount && hugeSearch && (
              <p className="rounded-2xl border border-amber-300/20 bg-amber-300/10 px-3 py-2 text-xs leading-5 text-amber-100">
                {permutationCount.toLocaleString()} orders is a large search. Lock every position you already know.
              </p>
            )}
          </aside>
        </div>

        <section id="results" className="mt-5 rounded-3xl border border-white/10 bg-zinc-900/50 p-4 sm:p-5" aria-live="polite">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-medium text-white">
                Status
                {searching && <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 px-2 py-0.5 text-[11px] font-medium text-emerald-200"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />Live</span>}
              </h2>
              <p className="mt-1 text-sm text-zinc-300">{status}</p>
            </div>
            {(progress.found > 0 || fundedResults.length > 0 || activeResults.length > 0) && (
              <div className="text-xs text-zinc-500">{progress.found.toLocaleString()} found · {fundedResults.length} with balance · {activeResults.length} with transaction</div>
            )}
          </div>

          {(busy || progress.tried > 0) && progress.total > 0 && (
            <div className="mt-4">
              <div className="mb-1 flex justify-between font-mono text-[11px] text-zinc-500">
                <span>{progress.tried.toLocaleString()} checked · {progress.found.toLocaleString()} valid</span>
                <span>{progress.total.toLocaleString()}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                <div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${Math.max(progressValue, searching ? 1 : 0)}%` }} />
              </div>
              {searching && progress.current && (
                <p dir="ltr" className="mt-2 break-all font-mono text-[11px] leading-5 text-zinc-400">{progress.current}</p>
              )}
            </div>
          )}

          {address && (
            <div className="mt-4 rounded-2xl border border-emerald-400/30 bg-emerald-400/10 p-3">
              <div className="mb-1 text-xs text-emerald-100/80">Current Ethereum address</div>
              <div className="flex items-start justify-between gap-3">
                <code dir="ltr" className="break-all font-mono text-sm text-white">{address}</code>
                <CopyButton value={address} />
              </div>
            </div>
          )}

          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("balance")}
              className={`rounded-2xl px-4 py-2.5 text-sm font-semibold ${
                activeTab === "balance"
                  ? "bg-emerald-300 text-zinc-950"
                  : "border border-emerald-300/30 bg-emerald-300/10 text-emerald-100"
              }`}
            >
              With balance · {fundedResults.length}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("activity")}
              className={`rounded-2xl px-4 py-2.5 text-sm font-semibold ${
                activeTab === "activity"
                  ? "bg-sky-300 text-zinc-950"
                  : "border border-sky-300/30 bg-sky-300/10 text-sky-100"
              }`}
            >
              With transaction · {activeResults.length}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("latest")}
              className={`rounded-2xl px-4 py-2.5 text-sm font-medium ${
                activeTab === "latest"
                  ? "bg-white text-zinc-950"
                  : "border border-white/10 text-zinc-300"
              }`}
            >
              Latest · {validResults.length}
            </button>
          </div>

          {activeTab === "balance" && (
            <div className="mt-4">
              <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-zinc-500">Wallets with a balance stay in this tab for the whole search.</p>
                <button
                  type="button"
                  onClick={() => void refreshBalances()}
                  disabled={balanceRefreshing || fundedResults.length === 0}
                  className="rounded-xl bg-emerald-300 px-3 py-2 text-xs font-semibold text-zinc-950 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  {balanceRefreshing ? "Checking…" : "Refresh balances"}
                </button>
              </div>
              {fundedResults.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-emerald-300/30 px-4 py-10 text-center text-sm text-zinc-400">
                  No funded wallet yet. When one is found, it stays here.
                </p>
              ) : (
                <div className="grid gap-3 lg:grid-cols-2">
                  {fundedResults.map(result => (
                    <ResultCard key={`funded-${result.seq}-${resultKey(result)}`} result={result} funded />
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === "activity" && (
            <div className="mt-4">
              <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-zinc-500">Wallets that have ever had a transaction stay here, even when the balance is zero.</p>
                <button
                  type="button"
                  onClick={() => void refreshActivity()}
                  disabled={balanceRefreshing || activeResults.length === 0}
                  className="rounded-xl bg-sky-300 px-3 py-2 text-xs font-semibold text-zinc-950 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  {balanceRefreshing ? "Checking…" : "Refresh transactions"}
                </button>
              </div>
              {activeResults.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-sky-300/30 px-4 py-10 text-center text-sm text-zinc-400">
                  No wallet with a transaction yet. When one is found, it stays here.
                </p>
              ) : (
                <div className="grid gap-3 lg:grid-cols-2">
                  {activeResults.map(result => (
                    <ResultCard key={`active-${result.seq}-${resultKey(result)}`} result={result} funded={isFunded(result)} active />
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === "latest" && (validResults.length > 0 || progress.found > 0) && (
            <div className="mt-4">
              <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="text-sm font-medium text-white">Latest orders · {filteredResults.length}</h3>
                  <p className="mt-1 text-xs text-zinc-500">Only the latest {RECENT_LIMIT} stay here and keep updating.</p>
                </div>
                <div className="flex gap-1 overflow-x-auto rounded-2xl bg-black/30 p-1">
                  {([
                    ["all", "All"],
                    ["withTx", "Activity"],
                    ["withoutTx", "Quiet"]
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setFilterType(key)}
                      className={`whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-medium ${
                        filterType === key ? "bg-white text-zinc-950" : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredResults.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-white/10 px-4 py-8 text-center text-sm text-zinc-500">
                  Nothing in this filter yet.
                </p>
              ) : (
                <div className="grid gap-3 lg:grid-cols-2">
                  {filteredResults.map(result => (
                    <ResultCard key={`recent-${result.seq}`} result={result} funded={isFunded(result)} />
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function ResultCard({ result, funded, active = false }: { result: ValidResult; funded: boolean; active?: boolean }) {
  const tone = funded
    ? "border-emerald-400/40 bg-emerald-400/10"
    : active
      ? "border-sky-400/40 bg-sky-400/10"
      : "border-white/10 bg-black/30";
  return (
    <article className={`rounded-3xl border p-4 ${tone}`}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="text-xs font-medium text-zinc-400">Result {result.seq}</div>
        <CopyButton value={result.order.join(" ")} label="Copy words" />
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5" dir="ltr">
        {result.order.map((w, i) => (
          <span key={`${w}-${i}`} className="rounded-lg bg-white/5 px-2 py-1 font-mono text-[11px] text-zinc-200">
            {i + 1}. {w}
          </span>
        ))}
      </div>
      <div className="flex flex-col gap-2">
        <NetworkLine name="Ethereum" address={result.ethereum} info={result.networks?.ethereum} unit="ETH" digits={4} />
        <NetworkLine name="BNB Chain" address={result.ethereum} info={result.networks?.bnb} unit="BNB" digits={4} />
        <NetworkLine name="Tron" address={result.tron} info={result.networks?.tron} unit="TRX" digits={4} />
        {(result.bitcoin_accounts || []).length > 0 ? (
          <ChainAccounts accounts={result.bitcoin_accounts || []} unit="BTC" digits={6} />
        ) : (
          <NetworkLine name="Bitcoin" address={result.bitcoin} info={result.networks?.bitcoin} unit="BTC" digits={6} />
        )}
        <TonAccounts accounts={result.ton_accounts || []} />
      </div>
    </article>
  );
}

function Stat({ label, value, warn = false }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className={`rounded-2xl border px-3 py-3 ${warn ? "border-amber-300/30 bg-amber-300/10" : "border-white/10 bg-zinc-900/70"}`}>
      <div className={`truncate font-mono text-sm font-semibold ${warn ? "text-amber-100" : "text-white"}`}>{value}</div>
      <div className="mt-1 text-[11px] uppercase tracking-wide text-zinc-500">{label}</div>
    </div>
  );
}

function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          window.setTimeout(() => setDone(false), 1200);
        } catch {
          setDone(false);
        }
      }}
      className="shrink-0 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/10"
    >
      {done ? "Copied" : label}
    </button>
  );
}

function TonAccounts({ accounts }: { accounts: TonAccount[] }) {
  return <ChainAccounts accounts={accounts} unit="TON" digits={4} />;
}

function ChainAccounts({ accounts, unit, digits }: { accounts: TonAccount[]; unit: string; digits: number }) {
  const hot = accounts.filter(account => account.has_transactions || hasPositiveBalance(account));
  const quiet = accounts.filter(account => !hot.includes(account));
  const shown = hot.length > 0 ? hot : accounts;
  return (
    <>
      {shown.map(account => (
        <div key={account.address}>
          <NetworkLine name={account.label} address={account.address} info={account.balance != null || account.has_transactions ? account : undefined} unit={unit} digits={digits} />
        </div>
      ))}
      {hot.length > 0 && quiet.length > 0 && (
        <p className="px-1 text-[11px] text-zinc-500">
          Also checked {quiet.map(account => account.label).join(" and ")}: no transactions.
        </p>
      )}
    </>
  );
}

function NetworkLine({
  name,
  address,
  info,
  unit,
  digits
}: {
  name: string;
  address?: string;
  info?: { has_transactions?: boolean; transaction_count?: number; balance?: string; tokens?: { symbol: string; balance: string }[] };
  unit: string;
  digits: number;
}) {
  if (!address) return null;
  const active = info?.has_transactions === true || hasPositiveBalance(info);
  return (
    <div className="rounded-2xl border border-white/10 bg-black/25 p-3">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-zinc-300">{name}</span>
        {info ? (
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${active ? "bg-emerald-300/20 text-emerald-100" : "bg-white/5 text-zinc-500"}`}>
            {formatAmount(info.balance, digits)} {unit} · {info.transaction_count || 0} tx
          </span>
        ) : (
          <span className="text-[10px] text-zinc-600">lookup pending</span>
        )}
      </div>
      <div className="flex items-start justify-between gap-2">
        <code dir="ltr" className="break-all font-mono text-[11px] text-zinc-400">{address}</code>
        <CopyButton value={address} />
      </div>
      {info?.tokens && info.tokens.length > 0 && (
        <p className="mt-2 text-[11px] text-zinc-400">
          Tokens: {info.tokens.map(token => `${token.symbol} ${formatAmount(token.balance, 4)}`).join(" · ")}
        </p>
      )}
    </div>
  );
}

function LockIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" strokeWidth="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

function UnlockIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" strokeWidth="2" />
      <path d="M8 11V8a4 4 0 0 1 7.5-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
