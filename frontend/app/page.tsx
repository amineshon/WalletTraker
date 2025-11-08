"use client";

import { useMemo, useState } from "react";
import { Mnemonic, randomBytes } from "ethers";
import {Button, Card, CardBody, Input, Tooltip, Chip, Progress, Textarea, Switch} from "@nextui-org/react";

type DeriveResult = {
  valid: boolean;
  address?: string;
  ethereum?: string;
  tron?: string;
  bitcoin?: string;
  message?: string;
};

type NetworkTransactionInfo = {
  network: string;
  has_transactions: boolean;
  transaction_count?: number;
  balance?: string;
  recent_transactions?: any[];
};

function permCount(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

function sanitizeWords(ws: string[]): string[] {
  return ws.map(w => w.trim().toLowerCase()).filter(w => w.length > 0);
}

function getRandomSubset(source: string[], count: number): string[] {
  const pool = [...source];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

const COMMON_WORDS_PRESET: string[] = [
  "abandon",
  "ability",
  "able",
  "about",
  "above",
  "absent",
  "absorb",
  "abstract",
  "absurd",
  "abuse",
  "access",
  "accident",
  "account",
  "accuse",
  "achieve",
  "acid",
  "acoustic",
  "acquire",
  "across",
  "act",
  "action",
  "actor",
  "actress",
  "actual"
];

async function tryDerive(words: string[], passphrase: string): Promise<DeriveResult> {
  const all = sanitizeWords(words);
  if (![12, 15, 18, 21, 24].includes(all.length)) {
    return { valid: false, message: "Word count must be 12/15/18/21/24" };
  }

  const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:8081";
  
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
        bitcoin: data.bitcoin || ""
      };
    } else {
      return { valid: false, message: data.message || "Invalid" };
    }
  } catch (e: any) {
    return { valid: false, message: e?.message || "Error connecting to backend" };
  }
}

async function checkTransactions(ethereum?: string, tron?: string, bitcoin?: string): Promise<{
  ethereum?: NetworkTransactionInfo;
  tron?: NetworkTransactionInfo;
  bitcoin?: NetworkTransactionInfo;
}> {
  const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:8081";
  
  try {
    const response = await fetch(`${backendUrl}/check-transactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ethereum_address: ethereum || null,
        tron_address: tron || null,
        bitcoin_address: bitcoin || null
      })
    });
    return await response.json();
  } catch (e: any) {
    return {};
  }
}

export default function Page() {
  const [wordCount, setWordCount] = useState<number>(12);
  const [words, setWords] = useState<string[]>(Array(12).fill(""));
  const [locks, setLocks] = useState<boolean[]>(Array(12).fill(false));
  const [passphrase, setPassphrase] = useState<string>("");
  const [address, setAddress] = useState<string>("");
  const [status, setStatus] = useState<string>("Ready");
  const [busy, setBusy] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>("");
  const [validResults, setValidResults] = useState<{ 
    order: string[]; 
    address: string; 
    ethereum?: string;
    tron?: string;
    bitcoin?: string;
    networks?: {
      ethereum?: NetworkTransactionInfo;
      tron?: NetworkTransactionInfo;
      bitcoin?: NetworkTransactionInfo;
    };
  }[]>([]);
  const [stopFlag, setStopFlag] = useState<boolean>(false);
  const [onChainEnabled, setOnChainEnabled] = useState<boolean>(true);
  const [filterType, setFilterType] = useState<"all" | "withTx" | "withoutTx">("all");
  
  async function fetchTransactions(address: string): Promise<any[]> {
    try {
      const etherscanApiKey = process.env.NEXT_PUBLIC_ETHERSCAN_API_KEY || "YourApiKeyToken";
      const response = await fetch(
        `https://api.etherscan.io/api?module=account&action=txlist&address=${address}&startblock=0&endblock=99999999&page=1&offset=10&sort=desc&apikey=${etherscanApiKey}`
      );
      const data = await response.json();
      if (data.status === "1" && data.result) {
        return data.result.slice(0, 10); // Last 10 transactions
      }
      return [];
    } catch (_e) {
      return [];
    }
  }

  const filledCount = useMemo(() => words.filter(w => w.trim()).length, [words]);
  const lockedCount = useMemo(() => locks.filter(Boolean).length, [locks]);
  const permutationCount = useMemo(() => permCount(words.filter((w,i) => !locks[i]).length), [words, locks]);
  
  const filteredResults = useMemo(() => {
    if (filterType === "all") return validResults;
    if (filterType === "withTx") {
      return validResults.filter(r => {
        // Check if any network has transactions (explicitly true)
        const ethHasTx = r.networks?.ethereum?.has_transactions === true;
        const tronHasTx = r.networks?.tron?.has_transactions === true;
        const btcHasTx = r.networks?.bitcoin?.has_transactions === true;
        return ethHasTx || tronHasTx || btcHasTx;
      });
    }
    return validResults.filter(r => {
      // Check if no network has transactions
      const ethHasTx = r.networks?.ethereum?.has_transactions === true;
      const tronHasTx = r.networks?.tron?.has_transactions === true;
      const btcHasTx = r.networks?.bitcoin?.has_transactions === true;
      return !ethHasTx && !tronHasTx && !btcHasTx;
    });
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
    setStatus("Ready");
  };

  const clearAll = () => {
    setWords(Array(wordCount).fill(""));
    setLocks(Array(wordCount).fill(false));
    setAddress("");
    setStatus("Ready");
    setPasteText("");
    setValidResults([]);
  };

  const lockFilled = () => {
    setLocks(words.map(w => !!w.trim()));
  };

  const applyPaste = () => {
    const tokens = sanitizeWords(pasteText.split(/\s+/));
    if (tokens.length === 12 || tokens.length === 15 || tokens.length === 18 || tokens.length === 21 || tokens.length === 24) {
      changeWordCount(tokens.length);
      setWords(tokens);
      setStatus(`✅ ${tokens.length} words applied`);
    } else if (tokens.length > 0) {
      setStatus("❌ Word count must be 12/15/18/21/24");
    }
  };

  const applyRandomWords = () => {
    try {
      const count = wordCount;
      if (![12, 15, 18, 21, 24].includes(count)) {
        setStatus("❌ Word count must be 12/15/18/21/24");
        return;
      }
      const entropyBytes = (count / 3) * 4; // 16,20,24,28,32 bytes
      const entropy = randomBytes(entropyBytes);
      const mnemonic = Mnemonic.fromEntropy(entropy);
      const words = mnemonic.phrase.split(" ");
      setWords(words);
      setLocks(Array(count).fill(false));
      setStatus(`✨ ${words.length} valid random words generated`);
    } catch (_e) {
      setStatus("❌ Error generating words");
    }
  };

  const applyCommonWords = () => {
    const count = wordCount;
    if (COMMON_WORDS_PRESET.length < count) {
      setStatus("❌ Not enough common words in preset");
      return;
    }
    const subset = getRandomSubset(COMMON_WORDS_PRESET, count);
    setWords(subset);
    setLocks(Array(count).fill(false));
    setStatus(`⭐ ${count} common words applied`);
  };

  async function checkCurrentOrder() {
    setBusy(true);
    setStatus("⏳ Checking...");
    setAddress("");
    try {
      const resp = await tryDerive(words, passphrase);
      if (resp.valid) {
        setAddress(resp.address || "");
        setStatus("✅ Valid order");
      } else {
        setStatus(`❌ ${resp.message || "Invalid"}`);
      }
    } finally {
      setBusy(false);
    }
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

  async function tryPermutations(limit: number | null = null) {
    setBusy(true);
    setStatus("🔄 Searching...");
    setAddress("");
    setValidResults([]);
    setStopFlag(false);

    const { fixed, pool } = getMovableWords();
    const missingSlots = fixed.filter(v => v === null).length;
    if (pool.some(w => !w.trim())) {
      setBusy(false);
      setStatus("❌ Please fill all words first");
      return;
    }

    const total = permCount(missingSlots);
    let tried = 0;
    for (const perm of permutations(pool)) {
      if (stopFlag) break;
      const order: string[] = fixed.map(v => (v === null ? "" : v));
      let p = 0;
      for (let i = 0; i < order.length; i++) {
        if (!order[i]) {
          order[i] = perm[p++];
        }
      }
      tried++;
      const resp = await tryDerive(order, passphrase);
      if (resp.valid) {
        const ethAddr = resp.ethereum || "";
        const tronAddr = resp.tron || "";
        const bitcoinAddr = resp.bitcoin || "";
        setValidResults(prev => {
          const next = [...prev, { 
            order, 
            address: ethAddr,
            ethereum: ethAddr,
            tron: tronAddr,
            bitcoin: bitcoinAddr
          }];
          setStatus(`(${next.length}) valid so far; attempts: ${tried.toLocaleString()}`);
          return next;
        });
        if (onChainEnabled && (ethAddr || tronAddr || bitcoinAddr)) {
          (async () => {
            try {
              const txData = await checkTransactions(ethAddr, tronAddr, bitcoinAddr);
              setValidResults(prev => prev.map(r => 
                r.ethereum === ethAddr && r.tron === tronAddr && r.bitcoin === bitcoinAddr
                  ? { ...r, networks: txData }
                  : r
              ));
            } catch (_e) {}
          })();
        }
      }
      if (tried % 1000 === 0) {
        setStatus(`🔄 ${tried.toLocaleString()}${total ? ` of ${total.toLocaleString()}` : ""}`);
        await new Promise(r => setTimeout(r, 0));
      }
    }

    if (validResults.length === 0 && !stopFlag) {
      setStatus("❌ No valid order found");
    } else if (stopFlag) {
      setStatus(`Search stopped. ${validResults.length} valid results found.`);
    } else {
      setStatus(`${validResults.length} valid results found.`);
    }
    setBusy(false);
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="mx-auto max-w-7xl p-6">
        {/* Header */}
        <div className="mb-8 text-center">
          <h1 className="text-4xl font-bold app-gradient bg-clip-text text-transparent mb-2">
            🔐 BIP39 Seed Phrase Recovery
          </h1>
          <p className="text-gray-600">
            Find the correct order of your 12/15/18/21/24 BIP39 words
          </p>
          <Chip color="danger" variant="flat" className="mt-3">
            ⚠️ Use offline/local only
          </Chip>
        </div>

        {/* Main Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          {/* Words Grid - Takes 2 columns on large screens */}
          <Card className="lg:col-span-2 glass-card" shadow="none" isBlurred>
            <CardBody className="p-6 gap-5">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-3">
                  <span className="text-sm font-semibold text-gray-700">Word Count:</span>
                  <div className="flex gap-1">
                    {[12,15,18,21,24].map(n => (
                      <Button key={n} size="sm" variant={wordCount===n?"solid":"flat"} color={wordCount===n?"primary":"default"} onPress={() => changeWordCount(n)} className="min-w-12">
                        {n}
                      </Button>
                    ))}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Tooltip content="Lock all filled words">
                    <Button size="sm" variant="flat" onPress={lockFilled} className="text-xs">
                      🔒 Lock All
                    </Button>
                  </Tooltip>
                  <Tooltip content="Clear all">
                    <Button size="sm" variant="flat" color="danger" onPress={clearAll} className="text-xs">
                      🗑️ Clear
                    </Button>
                  </Tooltip>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                {words.map((w, i) => (
                  <div key={i} className="flex items-center gap-2 bg-white p-2 rounded-lg border border-gray-200">
                    <span className="w-6 text-center text-xs font-bold text-gray-700">#{i+1}</span>
                    <Input
                      value={w}
                      onChange={e => handleChangeWord(i, e.target.value)}
                      placeholder={`...`}
                      dir="ltr"
                      size="sm"
                      classNames={{input: "text-sm", inputWrapper: "h-8 bg-transparent"}}
                      className="flex-1"
                    />
                    <Tooltip content={locks[i] ? "Locked" : "Unlocked"}>
                      <Button size="sm" variant="flat" onPress={() => toggleLock(i)} className="w-8 h-8 min-w-8">
                        {locks[i] ? "🔒" : "🔓"}
                      </Button>
                    </Tooltip>
                  </div>
                ))}
              </div>
            </CardBody>
          </Card>

          {/* Sidebar - Controls and Status */}
          <div className="lg:col-span-2 flex flex-col gap-6">
            {/* Quick Actions */}
            <Card className="glass-card" shadow="none" isBlurred>
              <CardBody className="p-5 gap-4">
                <h3 className="text-lg font-semibold mb-2 flex items-center gap-2">
                  ⚡ Quick Input
                </h3>
                <Textarea
                  placeholder="Paste words separated by spaces..."
                  value={pasteText}
                  onChange={e => setPasteText(e.target.value)}
                  dir="ltr"
                  minRows={3}
                  classNames={{input: "text-sm"}}
                />
                <div className="flex gap-2">
                  <Button color="primary" size="sm" onPress={applyPaste} className="flex-1">
                    ✓ Apply
                  </Button>
                  <Tooltip content="Generate random valid seed">
                    <Button variant="flat" size="sm" onPress={applyRandomWords} className="text-xs">
                      🎲 Generate
                    </Button>
                  </Tooltip>
                  <Tooltip content="Use a preset of common words">
                    <Button variant="flat" size="sm" onPress={applyCommonWords} className="text-xs">
                      ⭐ Common
                    </Button>
                  </Tooltip>
                </div>
              </CardBody>
            </Card>

            {/* Controls */}
            <Card className="glass-card" shadow="none" isBlurred>
              <CardBody className="p-5 gap-4">
                <h3 className="text-lg font-semibold mb-2 flex items-center gap-2">
                  🎯 Actions
                </h3>
                <Input
                  type="password"
                  label="Passphrase (optional)"
                  placeholder="empty"
                  value={passphrase}
                  onChange={e => setPassphrase(e.target.value)}
                  size="sm"
                  dir="ltr"
                />
                <div className="flex gap-2">
                  <Button color="primary" isDisabled={busy || filledCount < wordCount} onPress={checkCurrentOrder} className="flex-1">
                    ✓ Check
                  </Button>
                  <Button color="secondary" isDisabled={busy || filledCount < wordCount} onPress={() => tryPermutations(null)} className="flex-1">
                    🔍 Search
                  </Button>
                  {busy && (
                    <Button color="danger" variant="flat" onPress={() => setStopFlag(true)}>
                      ⏹ Stop
                    </Button>
                  )}
                </div>
              </CardBody>
            </Card>

            {/* Stats */}
            <Card className="glass-card" shadow="none" isBlurred>
              <CardBody className="p-5 gap-3">
                <h3 className="text-lg font-semibold mb-2 flex items-center gap-2">
                  📊 Stats
                </h3>
                <div className="grid grid-cols-3 gap-2 text-sm">
                  <div className="text-center p-2 bg-gray-100 rounded border border-gray-300">
                    <div className="font-bold text-black">{filledCount}/{wordCount}</div>
                    <div className="text-xs text-gray-600">Filled</div>
                  </div>
                  <div className="text-center p-2 bg-gray-100 rounded border border-gray-300">
                    <div className="font-bold text-black">{lockedCount}</div>
                    <div className="text-xs text-gray-600">Locked</div>
                  </div>
                  <div className="text-center p-2 bg-gray-100 rounded border border-gray-300">
                    <div className="font-bold text-black">{permutationCount.toLocaleString()}</div>
                    <div className="text-xs text-gray-600">Combos</div>
                  </div>
                </div>
              </CardBody>
            </Card>

          {/* Status moved to full-width bottom */}
          </div>
        </div>

        {/* Full-width Status Section */}
        <section className="mt-6">
          <Card className="glass-card" shadow="none" isBlurred>
            <CardBody className="p-5 gap-3">
              <h3 className="text-lg font-semibold mb-2 flex items-center gap-2">📈 Status</h3>
              <div className="text-sm font-medium">{status}</div>
              {busy && <Progress size="sm" isIndeterminate aria-label="Searching" />}
              {address && (
                <div className="mt-3 p-3 bg-gray-100 rounded-lg border border-gray-300">
                  <div className="text-xs text-gray-700 mb-1">Ethereum Address:</div>
                  <code dir="ltr" className="text-sm font-mono break-all text-black block">{address}</code>
                </div>
              )}
              {validResults.length > 0 && (
                <div className="mt-4">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-sm font-semibold">Valid Results ({filteredResults.length})</h4>
                    <div className="flex gap-2">
                      <Button 
                        size="sm" 
                        variant="flat" 
                        className={filterType === "all" ? "bg-black text-white font-semibold" : "bg-gray-100 text-gray-700"} 
                        onPress={() => setFilterType("all")}
                      >
                        All
                      </Button>
                      <Button 
                        size="sm" 
                        variant="flat" 
                        className={filterType === "withTx" ? "bg-black text-white font-semibold" : "bg-gray-100 text-gray-700"} 
                        onPress={() => setFilterType("withTx")}
                      >
                        With Txns
                      </Button>
                      <Button 
                        size="sm" 
                        variant="flat" 
                        className={filterType === "withoutTx" ? "bg-black text-white font-semibold" : "bg-gray-100 text-gray-700"} 
                        onPress={() => setFilterType("withoutTx")}
                      >
                        No Txns
                      </Button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {filteredResults.map((r, idx) => {
                      const ethHasTx = r.networks?.ethereum?.has_transactions === true;
                      const tronHasTx = r.networks?.tron?.has_transactions === true;
                      const btcHasTx = r.networks?.bitcoin?.has_transactions === true;
                      const hasAnyTx = ethHasTx || tronHasTx || btcHasTx;
                      const originalIndex = validResults.findIndex(vr => 
                        vr.ethereum === r.ethereum && vr.tron === r.tron && vr.bitcoin === r.bitcoin && vr.order.join("") === r.order.join("")
                      );
                      return (
                        <Card key={`${r.ethereum}-${originalIndex}`} className={hasAnyTx ? "bg-black border-2 border-white" : "glass-card"} shadow="none">
                          <CardBody className={`p-3 flex flex-col gap-2 ${hasAnyTx ? "text-white" : ""}`}>
                            <div className={`text-xs opacity-80 ${hasAnyTx ? "text-white" : ""}`}>Result #{originalIndex + 1}</div>
                            
                            {/* Ethereum */}
                            {r.ethereum && (
                              <div className="mt-2">
                                <div className={`text-xs font-semibold mb-1 ${hasAnyTx ? "text-white" : ""}`}>Ethereum:</div>
                                <code dir="ltr" className={`text-xs font-mono break-all ${hasAnyTx ? "text-white" : ""}`}>{r.ethereum}</code>
                                {r.networks?.ethereum && (
                                  <div className="grid grid-cols-2 gap-1 text-xs mt-1">
                                    <div className={`p-1 rounded border ${hasAnyTx ? "bg-gray-900 border-gray-700" : "bg-gray-100 border-gray-300"}`}>
                                      <div className={`opacity-80 ${hasAnyTx ? "text-gray-300" : "text-gray-600"}`}>Balance</div>
                                      <div className={`font-mono text-[10px] ${hasAnyTx ? "text-white" : "text-black"}`}>{parseFloat(r.networks.ethereum.balance || "0").toFixed(4)} ETH</div>
                                    </div>
                                    <div className={`p-1 rounded border ${hasAnyTx ? "bg-gray-900 border-gray-700" : "bg-gray-100 border-gray-300"}`}>
                                      <div className={`opacity-80 ${hasAnyTx ? "text-gray-300" : "text-gray-600"}`}>Txns</div>
                                      <div className={`font-mono text-[10px] ${hasAnyTx ? "text-white" : "text-black"}`}>{r.networks.ethereum.transaction_count || 0}</div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                            
                            {/* Tron */}
                            {r.tron && (
                              <div className="mt-2">
                                <div className={`text-xs font-semibold mb-1 ${hasAnyTx ? "text-white" : ""}`}>Tron:</div>
                                <code dir="ltr" className={`text-xs font-mono break-all ${hasAnyTx ? "text-white" : ""}`}>{r.tron}</code>
                                {r.networks?.tron && (
                                  <div className="grid grid-cols-2 gap-1 text-xs mt-1">
                                    <div className={`p-1 rounded border ${hasAnyTx ? "bg-gray-900 border-gray-700" : "bg-gray-100 border-gray-300"}`}>
                                      <div className={`opacity-80 ${hasAnyTx ? "text-gray-300" : "text-gray-600"}`}>Balance</div>
                                      <div className={`font-mono text-[10px] ${hasAnyTx ? "text-white" : "text-black"}`}>{parseFloat(r.networks.tron.balance || "0").toFixed(4)} TRX</div>
                                    </div>
                                    <div className={`p-1 rounded border ${hasAnyTx ? "bg-gray-900 border-gray-700" : "bg-gray-100 border-gray-300"}`}>
                                      <div className={`opacity-80 ${hasAnyTx ? "text-gray-300" : "text-gray-600"}`}>Txns</div>
                                      <div className={`font-mono text-[10px] ${hasAnyTx ? "text-white" : "text-black"}`}>{r.networks.tron.transaction_count || 0}</div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                            
                            {/* Bitcoin */}
                            {r.bitcoin && (
                              <div className="mt-2">
                                <div className={`text-xs font-semibold mb-1 ${hasAnyTx ? "text-white" : ""}`}>Bitcoin:</div>
                                <code dir="ltr" className={`text-xs font-mono break-all ${hasAnyTx ? "text-white" : ""}`}>{r.bitcoin}</code>
                                {r.networks?.bitcoin && (
                                  <div className="grid grid-cols-2 gap-1 text-xs mt-1">
                                    <div className={`p-1 rounded border ${hasAnyTx ? "bg-gray-900 border-gray-700" : "bg-gray-100 border-gray-300"}`}>
                                      <div className={`opacity-80 ${hasAnyTx ? "text-gray-300" : "text-gray-600"}`}>Balance</div>
                                      <div className={`font-mono text-[10px] ${hasAnyTx ? "text-white" : "text-black"}`}>{parseFloat(r.networks.bitcoin.balance || "0").toFixed(6)} BTC</div>
                                    </div>
                                    <div className={`p-1 rounded border ${hasAnyTx ? "bg-gray-900 border-gray-700" : "bg-gray-100 border-gray-300"}`}>
                                      <div className={`opacity-80 ${hasAnyTx ? "text-gray-300" : "text-gray-600"}`}>Txns</div>
                                      <div className={`font-mono text-[10px] ${hasAnyTx ? "text-white" : "text-black"}`}>{r.networks.bitcoin.transaction_count || 0}</div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                            
                            <div className={`text-xs mt-2 font-semibold ${hasAnyTx ? "text-white" : ""}`}>Words:</div>
                            <div className="flex flex-wrap gap-1" dir="ltr">
                              {r.order.map((w, i) => (
                                <Chip key={i} size="sm" variant="flat" className={`text-[11px] ${hasAnyTx ? "bg-gray-800 text-white border-gray-700" : ""}`} dir="ltr">{i + 1}:{w}</Chip>
                              ))}
                            </div>
                          </CardBody>
                        </Card>
                      );
                    })}
                  </div>
                </div>
              )}
            </CardBody>
          </Card>
        </section>
      </main>
    </div>
  );
}
