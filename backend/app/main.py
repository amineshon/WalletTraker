from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any
import logging
import asyncio
import httpx
import hashlib
import json
import math
import secrets
import time
import unicodedata
import uuid
from urllib.parse import quote

from mnemonic import Mnemonic
from eth_account import Account
from app.ton_wallet import derive_ton_accounts

# Setup logging
logging.basicConfig(
	level=logging.INFO,
	format='%(asctime)s | %(levelname)s | %(message)s',
	datefmt='%Y-%m-%d %H:%M:%S'
)
logger = logging.getLogger(__name__)

app = FastAPI(title="Mnemonic Deriver API")

# CORS for local dev; adjust as needed
app.add_middleware(	CORSMiddleware,
	allow_origins=["*"],
	allow_credentials=True,
	allow_methods=["*"],
	allow_headers=["*"],
)


class DeriveRequest(BaseModel):
	words: List[str] = Field(..., min_length=12, max_length=24, description="Mnemonic words in order")
	passphrase: Optional[str] = Field(default="", description="Optional BIP39 passphrase")
	account_index: int = 0
	change: int = 0
	address_index: int = 0


class DeriveResponse(BaseModel):
	valid_mnemonic: bool
	address: Optional[str]
	message: Optional[str]

class TonToken(BaseModel):
	symbol: str
	balance: str


class TonAccount(BaseModel):
	label: str
	address: str
	has_transactions: bool = False
	transaction_count: Optional[int] = None
	balance: Optional[str] = None
	tokens: List[TonToken] = Field(default_factory=list)


class DeriveAllResponse(BaseModel):
	valid_mnemonic: bool
	ethereum: Optional[str]
	tron: Optional[str]
	bitcoin: Optional[str]
	bitcoin_accounts: List[TonAccount] = Field(default_factory=list)
	ton_accounts: List[TonAccount] = Field(default_factory=list)
	message: Optional[str]

class CheckTransactionsRequest(BaseModel):
	ethereum_address: Optional[str] = None
	tron_address: Optional[str] = None
	bitcoin_address: Optional[str] = None
	ton_accounts: List[TonAccount] = Field(default_factory=list)
	bitcoin_accounts: List[TonAccount] = Field(default_factory=list)

class TransactionInfo(BaseModel):
	network: str
	has_transactions: bool
	transaction_count: Optional[int] = None
	balance: Optional[str] = None
	tokens: List[TonToken] = Field(default_factory=list)
	recent_transactions: Optional[List[Dict[str, Any]]] = None

class CheckTransactionsResponse(BaseModel):
	ethereum: Optional[TransactionInfo] = None
	tron: Optional[TransactionInfo] = None
	bitcoin: Optional[TransactionInfo] = None
	bnb: Optional[TransactionInfo] = None
	bitcoin_accounts: List[TonAccount] = Field(default_factory=list)
	ton_accounts: List[TonAccount] = Field(default_factory=list)


@app.get("/health")
async def health():
	return {"status": "ok"}


class NetworkLink(BaseModel):
	network: str
	ok: bool
	detail: str


class NetworkStatusResponse(BaseModel):
	ethereum: NetworkLink
	tron: NetworkLink
	bitcoin: NetworkLink
	bnb: NetworkLink
	ton: NetworkLink


async def probe_network(client: httpx.AsyncClient, network: str, url: str, accept) -> NetworkLink:
	try:
		response = await client.get(url)
		response.raise_for_status()
		if accept(response):
			return NetworkLink(network=network, ok=True, detail="Connected")
		return NetworkLink(network=network, ok=False, detail="Reached the service, but the response was not usable")
	except Exception as e:
		logger.warning(f"❌ {network} link: {e}")
		return NetworkLink(network=network, ok=False, detail="Not reachable")


@app.get("/network-status", response_model=NetworkStatusResponse)
async def network_status():
	async def probe_bitcoin(client: httpx.AsyncClient) -> NetworkLink:
		primary = await probe_network(
			client,
			"bitcoin",
			"https://blockstream.info/api/blocks/tip/height",
			lambda response: response.text.strip().isdigit(),
		)
		if primary.ok:
			return primary
		return await probe_network(
			client,
			"bitcoin",
			"https://mempool.space/api/blocks/tip/height",
			lambda response: response.text.strip().isdigit(),
		)

	async def probe_ethereum(client: httpx.AsyncClient) -> NetworkLink:
		blockscout = await probe_network(
			client,
			"ethereum",
			"https://eth.blockscout.com/api/v2/addresses/0x0000000000000000000000000000000000000000",
			lambda response: isinstance(response.json(), dict),
		)
		if blockscout.ok:
			return blockscout
		return await probe_network(
			client,
			"ethereum",
			"https://api.blockcypher.com/v1/eth/main",
			lambda response: isinstance(response.json().get("height"), int),
		)

	async def probe_bnb(client: httpx.AsyncClient) -> NetworkLink:
		for url in ("https://bsc-dataseed.binance.org", "https://bsc-dataseed1.defibit.io"):
			try:
				response = await client.post(url, json={"jsonrpc": "2.0", "id": 1, "method": "eth_blockNumber", "params": []})
				response.raise_for_status()
				if str(response.json().get("result", "")).startswith("0x"):
					return NetworkLink(network="bnb", ok=True, detail="Connected")
			except Exception as e:
				logger.warning(f"❌ bnb link via {url}: {e}")
		return NetworkLink(network="bnb", ok=False, detail="Not reachable")

	async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
		ethereum, tron, bitcoin, bnb, ton = await asyncio.gather(
			probe_ethereum(client),
			probe_network(
				client,
				"tron",
				"https://apilist.tronscanapi.com/api/block?start=0&limit=1",
				lambda response: response.status_code == 200 and bool(response.content),
			),
			probe_bitcoin(client),
			probe_bnb(client),
			probe_network(
				client,
				"ton",
				"https://tonapi.io/v2/blockchain/masterchain-head",
				lambda response: isinstance(response.json(), dict),
			),
		)
	logger.info(
		"🌐 network status | ethereum=%s bnb=%s tron=%s bitcoin=%s ton=%s",
		"up" if ethereum.ok else "down",
		"up" if bnb.ok else "down",
		"up" if tron.ok else "down",
		"up" if bitcoin.ok else "down",
		"up" if ton.ok else "down",
	)
	return NetworkStatusResponse(ethereum=ethereum, tron=tron, bitcoin=bitcoin, bnb=bnb, ton=ton)


def base58_encode(data: bytes) -> str:
	"""Base58 encoding implementation"""
	alphabet = b'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
	n = int.from_bytes(data, 'big')
	encoded = bytearray()
	while n > 0:
		encoded.append(alphabet[n % 58])
		n //= 58
	encoded.reverse()
	# Add leading zeros
	for byte in data:
		if byte == 0:
			encoded.insert(0, alphabet[0])
		else:
			break
	return encoded.decode('ascii')

def derive_tron_address(public_key_bytes: bytes) -> str:
	"""Derive Tron address from public key (uncompressed)"""
	try:
		# Tron uses Keccak-256 hash of uncompressed public key (same as Ethereum)
		# Get last 20 bytes of Keccak-256 hash
		try:
			from eth_utils import keccak
			keccak_hash = keccak(public_key_bytes)
		except ImportError:
			try:
				from Crypto.Hash import keccak as keccak_func
				k = keccak_func.new(digest_bits=256)
				k.update(public_key_bytes)
				keccak_hash = k.digest()
			except ImportError:
				# Use eth_account's Account._hash_message as fallback
				keccak_hash = Account._hash_message(public_key_bytes)
		
		tron_hash = keccak_hash[-20:]  # Last 20 bytes
		
		# Tron address format: base58(0x41 + hash + checksum)
		tron_prefix = b'\x41'
		checksum_input = tron_prefix + tron_hash
		checksum = hashlib.sha256(hashlib.sha256(checksum_input).digest()).digest()[:4]
		tron_addr_bytes = tron_prefix + tron_hash + checksum
		return base58_encode(tron_addr_bytes)
	except Exception as e:
		logger.error(f"Error deriving Tron address: {e}")
		return ""

def derive_bitcoin_address(public_key_bytes: bytes) -> str:
	"""Derive Bitcoin P2PKH address from public key"""
	try:
		# SHA256 + RIPEMD160
		sha256_hash = hashlib.sha256(public_key_bytes).digest()
		
		# Use hashlib for RIPEMD160 if available, otherwise skip
		try:
			ripemd160 = hashlib.new('ripemd160')
			ripemd160.update(sha256_hash)
			hash160 = ripemd160.digest()
		except ValueError:
			# RIPEMD160 not available, return empty
			logger.warning("RIPEMD160 not available, Bitcoin derivation skipped")
			return ""
		
		# Add version byte (0x00 for mainnet)
		versioned_hash = b'\x00' + hash160
		
		# Double SHA256 for checksum
		checksum = hashlib.sha256(hashlib.sha256(versioned_hash).digest()).digest()[:4]
		
		# Base58 encode
		return base58_encode(versioned_hash + checksum)
	except Exception as e:
		logger.error(f"Error deriving Bitcoin address: {e}")
		return ""


_BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def _bech32_polymod(values: List[int]) -> int:
	generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
	checksum = 1
	for value in values:
		top = checksum >> 25
		checksum = ((checksum & 0x1ffffff) << 5) ^ value
		for index in range(5):
			checksum ^= generators[index] if ((top >> index) & 1) else 0
	return checksum


def _bech32_hrp_expand(hrp: str) -> List[int]:
	return [ord(char) >> 5 for char in hrp] + [0] + [ord(char) & 31 for char in hrp]


def _convertbits(data: bytes, frombits: int, tobits: int) -> List[int]:
	acc = 0
	bits = 0
	result: List[int] = []
	maxv = (1 << tobits) - 1
	for value in data:
		acc = (acc << frombits) | value
		bits += frombits
		while bits >= tobits:
			bits -= tobits
			result.append((acc >> bits) & maxv)
	if bits:
		result.append((acc << (tobits - bits)) & maxv)
	return result


def _p2wpkh(pubkey_hash: bytes) -> str:
	data = [0] + _convertbits(pubkey_hash, 8, 5)
	polymod = _bech32_polymod(_bech32_hrp_expand("bc") + data + [0, 0, 0, 0, 0, 0]) ^ 1
	checksum = [(polymod >> 5 * (5 - index)) & 31 for index in range(6)]
	return "bc" + "1" + "".join(_BECH32_CHARSET[value] for value in data + checksum)


def _hash160(data: bytes) -> bytes:
	return hashlib.new("ripemd160", hashlib.sha256(data).digest()).digest()


def _p2sh_p2wpkh(pubkey_hash: bytes) -> str:
	redeem = b"\x00\x14" + pubkey_hash
	payload = b"\x05" + _hash160(redeem)
	checksum = hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4]
	return base58_encode(payload + checksum)


def _compressed_pubkey(account) -> bytes:
	from eth_keys import keys
	private_hex = account.key.hex() if hasattr(account.key, "hex") else str(account.key)
	private_key = keys.PrivateKey(bytes.fromhex(private_hex[2:] if private_hex.startswith("0x") else private_hex))
	return private_key.public_key.to_compressed_bytes()


def _raw_pubkey(account) -> bytes:
	from eth_keys import keys
	private_hex = account.key.hex() if hasattr(account.key, "hex") else str(account.key)
	private_key = keys.PrivateKey(bytes.fromhex(private_hex[2:] if private_hex.startswith("0x") else private_hex))
	raw = private_key.public_key.to_bytes()
	if raw[:1] == b"\x04":
		raw = raw[1:]
	return raw


def trust_wallet_addresses(mnemonic: str, passphrase: str) -> tuple:
	"""Ethereum, Tron, and the three Bitcoin types Trust Wallet derives."""
	Account.enable_unaudited_hdwallet_features()
	extra = passphrase or ""
	ethereum = Account.from_mnemonic(mnemonic, account_path="m/44'/60'/0'/0/0", passphrase=extra)
	tron = ""
	try:
		tron_key = Account.from_mnemonic(mnemonic, account_path="m/44'/195'/0'/0/0", passphrase=extra)
		tron = derive_tron_address(_raw_pubkey(tron_key))
	except Exception as e:
		logger.warning(f"Could not derive Tron address: {e}")
	bitcoin_accounts: List[dict] = []
	for label, path, kind in (
		("BTC Native", "m/84'/0'/0'/0/0", "wpkh"),
		("BTC Nested", "m/49'/0'/0'/0/0", "sh"),
		("BTC Legacy", "m/44'/0'/0'/0/0", "pkh"),
	):
		try:
			account = Account.from_mnemonic(mnemonic, account_path=path, passphrase=extra)
			compressed = _compressed_pubkey(account)
			pubkey_hash = _hash160(compressed)
			if kind == "wpkh":
				address = _p2wpkh(pubkey_hash)
			elif kind == "sh":
				address = _p2sh_p2wpkh(pubkey_hash)
			else:
				address = derive_bitcoin_address(compressed)
		except Exception as e:
			logger.warning(f"Could not derive {label}: {e}")
			continue
		if address:
			bitcoin_accounts.append({"label": label, "address": address})
	native = bitcoin_accounts[0]["address"] if bitcoin_accounts else ""
	return ethereum.address, tron, native, bitcoin_accounts


@app.post("/derive", response_model=DeriveResponse)
async def derive(req: DeriveRequest):
	logger.info(f"📥 دریافت درخواست derive - تعداد کلمات: {len(req.words)}")
	words = [w.strip().lower() for w in req.words if w and w.strip()]
	if len(words) not in (12, 15, 18, 21, 24):
		logger.warning(f"❌ تعداد کلمات نامعتبر: {len(words)}")
		return DeriveResponse(valid_mnemonic=False, address=None, message="Mnemonic must be 12/15/18/21/24 words")

	mnemonic_str = " ".join(words)
	preview = f"{words[0]} {words[1]} ... {words[-1]}" if len(words) >= 2 else words[0] if words else "empty"
	logger.info(f"🔍 بررسی عبارت: {preview} ({len(words)} کلمه)")

	# Validate mnemonic checksum/words using BIP39 English wordlist
	if not Mnemonic("english").check(mnemonic_str):
		logger.warning(f"❌ BIP39 نامعتبر - checksum یا کلمات غلط")
		return DeriveResponse(valid_mnemonic=False, address=None, message="Invalid BIP39 checksum/words")

	logger.info(f"✅ BIP39 معتبر - در حال مشتق‌سازی آدرس...")

	# Derive Ethereum address using BIP44 path via eth-account (pure Python)
	Account.enable_unaudited_hdwallet_features()
	derivation_path = f"m/44'/60'/{req.account_index}'/{req.change}/{req.address_index}"
	try:
		account = Account.from_mnemonic(mnemonic_str, account_path=derivation_path, passphrase=req.passphrase or "")
		logger.info(f"✅ آدرس مشتق شد: {account.address}")
		return DeriveResponse(valid_mnemonic=True, address=account.address, message=None)
	except Exception as e:
		logger.error(f"❌ خطا در مشتق‌سازی: {str(e)}")
		return DeriveResponse(valid_mnemonic=False, address=None, message=f"Derivation error: {str(e)}")

@app.post("/derive-all", response_model=DeriveAllResponse)
async def derive_all(req: DeriveRequest):
	"""Derive addresses for all 3 networks: Ethereum, Tron, Bitcoin"""
	logger.info(f"📥 دریافت درخواست derive-all - تعداد کلمات: {len(req.words)}")
	words = [w.strip().lower() for w in req.words if w and w.strip()]
	if len(words) not in (12, 15, 18, 21, 24):
		logger.warning(f"❌ تعداد کلمات نامعتبر: {len(words)}")
		return DeriveAllResponse(valid_mnemonic=False, ethereum=None, tron=None, bitcoin=None, message="Mnemonic must be 12/15/18/21/24 words")

	mnemonic_str = " ".join(words)
	preview = f"{words[0]} {words[1]} ... {words[-1]}" if len(words) >= 2 else words[0] if words else "empty"
	logger.info(f"🔍 بررسی عبارت: {preview} ({len(words)} کلمه)")

	bip39_ok = Mnemonic("english").check(mnemonic_str)
	ton_accounts = [TonAccount(**row) for row in derive_ton_accounts(words, req.passphrase or "", include_native=True, include_bip39=bip39_ok)]
	if not bip39_ok and not ton_accounts:
		logger.warning("❌ عبارت با BIP39 و TON جور نیست")
		return DeriveAllResponse(valid_mnemonic=False, ethereum=None, tron=None, bitcoin=None, message="Not a valid BIP39 or TON phrase")
	if not bip39_ok:
		logger.info(f"✅ عبارت TON معتبر است · {len(ton_accounts)} آدرس")
		return DeriveAllResponse(valid_mnemonic=True, ethereum=None, tron=None, bitcoin=None, ton_accounts=ton_accounts, message="TON mnemonic")

	try:
		eth_addr, tron_addr, bitcoin_addr, bitcoin_rows = trust_wallet_addresses(mnemonic_str, req.passphrase or "")
		logger.info(f"✅ Ethereum: {eth_addr}")
		if tron_addr:
			logger.info(f"✅ Tron: {tron_addr}")
		for row in bitcoin_rows:
			logger.info(f"✅ {row['label']}: {row['address']}")
		bitcoin_accounts = [TonAccount(**row) for row in bitcoin_rows]
		return DeriveAllResponse(
			valid_mnemonic=True,
			ethereum=eth_addr,
			tron=tron_addr or None,
			bitcoin=bitcoin_addr or None,
			bitcoin_accounts=bitcoin_accounts,
			ton_accounts=ton_accounts,
			message=None,
		)
	except Exception as e:
		logger.error(f"❌ خطا در مشتق‌سازی: {str(e)}")
		if ton_accounts:
			return DeriveAllResponse(valid_mnemonic=True, ethereum=None, tron=None, bitcoin=None, ton_accounts=ton_accounts, message="TON mnemonic")
		return DeriveAllResponse(valid_mnemonic=False, ethereum=None, tron=None, bitcoin=None, message=f"Derivation error: {str(e)}")

def ton_tokens(payload: Any) -> List[TonToken]:
	rows = payload.get("balances") if isinstance(payload, dict) else None
	if not isinstance(rows, list):
		return []
	tokens: List[TonToken] = []
	for row in rows:
		if not isinstance(row, dict):
			continue
		jetton = row.get("jetton") if isinstance(row.get("jetton"), dict) else {}
		symbol = str(jetton.get("symbol") or "").strip()
		if not symbol:
			continue
		decimals = int(jetton.get("decimals") or 9)
		try:
			raw = int(row.get("balance") or 0)
		except (TypeError, ValueError):
			raw = 0
		tokens.append(TonToken(symbol=symbol, balance=str(raw / (10 ** decimals))))
		if len(tokens) == 6:
			break
	return tokens


async def lookup_ton_account(client: httpx.AsyncClient, account: TonAccount) -> TonAccount:
	quoted = quote(account.address, safe="")
	try:
		info_response, tx_response, jetton_response = await asyncio.gather(
			client.get(f"https://tonapi.io/v2/accounts/{quoted}"),
			client.get(f"https://tonapi.io/v2/blockchain/accounts/{quoted}/transactions?limit=100"),
			client.get(f"https://tonapi.io/v2/accounts/{quoted}/jettons"),
		)
		info_response.raise_for_status()
		info = info_response.json()
		transactions = []
		if tx_response.status_code == 200:
			body = tx_response.json()
			if isinstance(body, dict):
				transactions = body.get("transactions") or []
			elif isinstance(body, list):
				transactions = body
		tokens = ton_tokens(jetton_response.json()) if jetton_response.status_code == 200 else []
		balance_nano = int(info.get("balance") or 0)
		status = str(info.get("status") or "")
		last_activity = int(info.get("last_activity") or 0)
		count = len(transactions) if isinstance(transactions, list) else 0
		has_transactions = count > 0 or status in {"active", "uninit", "frozen"} or last_activity > 0
		logger.info(f"✅ TON check: {account.label} {account.address} - {count} txns")
		return account.model_copy(update={
			"has_transactions": has_transactions,
			"transaction_count": count if count else (1 if has_transactions else 0),
			"balance": str(balance_nano / 1_000_000_000),
			"tokens": tokens,
		})
	except Exception as e:
		logger.error(f"❌ Error checking TON {account.label}: {e}")
		return account


def positive_tokens(rows: List[TonToken]) -> List[TonToken]:
	kept: List[TonToken] = []
	for token in rows:
		try:
			amount = float(token.balance)
		except ValueError:
			continue
		if amount <= 0:
			continue
		kept.append(token)
		if len(kept) == 6:
			break
	return kept


def eth_tokens(payload: Any) -> List[TonToken]:
	if not isinstance(payload, list):
		return []
	tokens: List[TonToken] = []
	for row in payload:
		if not isinstance(row, dict):
			continue
		token = row.get("token") if isinstance(row.get("token"), dict) else {}
		if token.get("type") not in (None, "ERC-20"):
			continue
		symbol = str(token.get("symbol") or "").strip()
		if not symbol:
			continue
		decimals = int(token.get("decimals") or 18)
		try:
			raw = int(row.get("value") or 0)
		except (TypeError, ValueError):
			raw = 0
		tokens.append(TonToken(symbol=symbol, balance=str(raw / (10 ** decimals))))
	return positive_tokens(tokens)


def tron_tokens(payload: Any) -> List[TonToken]:
	if not isinstance(payload, list):
		return []
	tokens: List[TonToken] = []
	for row in payload:
		if not isinstance(row, dict):
			continue
		symbol = str(row.get("tokenAbbr") or row.get("tokenName") or row.get("symbol") or "").strip()
		if not symbol:
			continue
		decimals = int(row.get("tokenDecimal") or row.get("decimals") or 0)
		raw = row.get("balance", row.get("amount", 0))
		try:
			if isinstance(raw, str) and "." in raw:
				amount = raw
			else:
				amount = str(int(raw or 0) / (10 ** decimals)) if decimals else str(int(raw or 0))
		except (TypeError, ValueError):
			continue
		tokens.append(TonToken(symbol=symbol, balance=amount))
	return positive_tokens(tokens)


async def read_json(client: httpx.AsyncClient, url: str) -> Any:
	response = await client.get(url)
	response.raise_for_status()
	return response.json()


def ethplorer_tokens(payload: Any) -> List[TonToken]:
	if not isinstance(payload, dict):
		return []
	tokens: List[TonToken] = []
	for row in payload.get("tokens") or []:
		if not isinstance(row, dict):
			continue
		info = row.get("tokenInfo") if isinstance(row.get("tokenInfo"), dict) else {}
		symbol = str(info.get("symbol") or "").strip()
		if not symbol:
			continue
		decimals = int(info.get("decimals") or 18)
		try:
			raw = int(row.get("rawBalance") or 0)
		except (TypeError, ValueError):
			raw = 0
		tokens.append(TonToken(symbol=symbol, balance=str(raw / (10 ** decimals))))
	return positive_tokens(tokens)


async def lookup_ethereum(client: httpx.AsyncClient, address: str) -> Optional[TransactionInfo]:
	base = f"https://eth.blockscout.com/api/v2/addresses/{address}"
	info, counters, token_payload = await asyncio.gather(
		read_json(client, base),
		read_json(client, f"{base}/counters"),
		read_json(client, f"{base}/token-balances"),
		return_exceptions=True,
	)
	info = info if isinstance(info, dict) else None
	counters = counters if isinstance(counters, dict) else None
	tokens = eth_tokens(token_payload) if isinstance(token_payload, list) else None
	tx_count: Optional[int] = None
	token_transfers = 0
	balance: Optional[str] = None
	if counters:
		tx_count = int(counters.get("transactions_count") or 0)
		token_transfers = int(counters.get("token_transfers_count") or 0)
	if info is not None and info.get("coin_balance") is not None:
		balance = str(int(info.get("coin_balance") or 0) / 1e18)
	if tx_count is None or balance is None:
		try:
			fallback = await read_json(client, f"https://api.blockcypher.com/v1/eth/main/addrs/{address}/balance")
			if balance is None:
				balance = str(int(fallback.get("balance") or 0) / 1e18)
			if tx_count is None:
				tx_count = int(fallback.get("n_tx") or 0) + int(fallback.get("unconfirmed_n_tx") or 0)
		except Exception as e:
			logger.warning(f"Ethereum balance fallback failed: {e}")
	if tokens is None:
		try:
			tokens = ethplorer_tokens(await read_json(
				client,
				f"https://api.ethplorer.io/getAddressInfo/{address}?apiKey=freekey",
			))
		except Exception as e:
			logger.warning(f"Ethereum token fallback failed: {e}")
			tokens = []
	if tx_count is None and balance is None:
		logger.error(f"❌ Error checking Ethereum: no usable response for {address}")
		return None
	count = tx_count or token_transfers
	logger.info(f"✅ Ethereum check: {address} - {count} txns")
	return TransactionInfo(
		network="ethereum",
		has_transactions=count > 0,
		transaction_count=count,
		balance=balance or "0",
		tokens=tokens,
	)


async def lookup_tron(client: httpx.AsyncClient, address: str) -> Optional[TransactionInfo]:
	try:
		response = await client.get(f"https://apilist.tronscanapi.com/api/account?address={address}")
		response.raise_for_status()
		data = response.json()
		count = int(data.get("totalTransactionCount") or 0)
		if count == 0:
			count = int(data.get("transactions_in") or 0) + int(data.get("transactions_out") or 0)
		balance = str(int(data.get("balance") or 0) / 1e6)
		tokens = tron_tokens(data.get("trc20token_balances"))
		logger.info(f"✅ Tron check: {address} - {count} txns")
		return TransactionInfo(
			network="tron",
			has_transactions=count > 0 or bool(tokens),
			transaction_count=count,
			balance=balance,
			tokens=tokens,
		)
	except Exception as e:
		logger.error(f"❌ Error checking Tron: {e}")
		return None


def bitcoin_info(data: dict) -> TransactionInfo:
	chain = data.get("chain_stats") or {}
	mempool = data.get("mempool_stats") or {}
	tx_count = int(chain.get("tx_count") or 0) + int(mempool.get("tx_count") or 0)
	sats = int(chain.get("funded_txo_sum") or 0) - int(chain.get("spent_txo_sum") or 0)
	sats += int(mempool.get("funded_txo_sum") or 0) - int(mempool.get("spent_txo_sum") or 0)
	return TransactionInfo(
		network="bitcoin",
		has_transactions=tx_count > 0,
		transaction_count=tx_count,
		balance=str(sats / 1e8),
	)


async def lookup_bitcoin(client: httpx.AsyncClient, address: str) -> Optional[TransactionInfo]:
	urls = [
		f"https://blockstream.info/api/address/{address}",
		f"https://mempool.space/api/address/{address}",
	]

	async def fetch(url: str) -> TransactionInfo:
		response = await client.get(url)
		if response.status_code == 429:
			raise httpx.HTTPStatusError("429", request=response.request, response=response)
		response.raise_for_status()
		return bitcoin_info(response.json())

	pending = {asyncio.create_task(fetch(url)) for url in urls}
	last_error: Optional[Exception] = None
	try:
		while pending:
			done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
			for task in done:
				try:
					info = task.result()
					logger.info(f"✅ Bitcoin check: {address} - {info.transaction_count} txns")
					return info
				except Exception as e:
					last_error = e
	finally:
		for task in pending:
			task.cancel()
		if pending:
			await asyncio.gather(*pending, return_exceptions=True)
	logger.error(f"❌ Error checking Bitcoin: {last_error}")
	return None


BSC_RPCS = (
	"https://bsc-dataseed.binance.org",
	"https://bsc-dataseed1.defibit.io",
	"https://bsc-dataseed1.ninicoin.io",
)
BSC_TOKENS = (
	("USDT", "0x55d398326f99059fF775485246999027B3197955", 18),
	("USDC", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", 18),
	("BTCB", "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c", 18),
	("ETH", "0x2170Ed0880ac9A755fd29B2688956BD959F933F8", 18),
)


def bnb_from_results(rows: List[dict]) -> TransactionInfo:
	by_id = {row.get("id"): row for row in rows if isinstance(row, dict)}
	balance_hex = str((by_id.get(0) or {}).get("result") or "")
	nonce_hex = str((by_id.get(1) or {}).get("result") or "")
	if not balance_hex.startswith("0x") or not nonce_hex.startswith("0x"):
		raise ValueError((by_id.get(0) or {}).get("error") or (by_id.get(1) or {}).get("error") or "empty rpc result")
	balance = int(balance_hex, 16)
	outgoing = int(nonce_hex, 16)
	tokens: List[TonToken] = []
	for index, (symbol, _, decimals) in enumerate(BSC_TOKENS, start=2):
		raw = str((by_id.get(index) or {}).get("result") or "")
		if not raw.startswith("0x") or raw in ("0x", "0x0"):
			continue
		try:
			amount = int(raw, 16) / (10 ** decimals)
		except ValueError:
			continue
		if amount > 0:
			tokens.append(TonToken(symbol=symbol, balance=str(amount)))
	return TransactionInfo(
		network="bnb",
		has_transactions=outgoing > 0 or bool(tokens),
		transaction_count=outgoing,
		balance=str(balance / 1e18),
		tokens=tokens[:6],
	)


async def lookup_bnb(client: httpx.AsyncClient, address: str) -> Optional[TransactionInfo]:
	call_data = "0x70a08231" + address.lower().removeprefix("0x").zfill(64)
	batch: List[dict] = [
		{"jsonrpc": "2.0", "id": 0, "method": "eth_getBalance", "params": [address, "latest"]},
		{"jsonrpc": "2.0", "id": 1, "method": "eth_getTransactionCount", "params": [address, "latest"]},
	]
	batch.extend(
		{"jsonrpc": "2.0", "id": index, "method": "eth_call", "params": [{"to": token, "data": call_data}, "latest"]}
		for index, (_, token, _) in enumerate(BSC_TOKENS, start=2)
	)
	last_error: Optional[Exception] = None
	for url in BSC_RPCS:
		try:
			response = await client.post(url, json=batch)
			response.raise_for_status()
			payload = response.json()
			if isinstance(payload, dict):
				raise ValueError(payload.get("error") or "rpc batch was rejected")
			info = bnb_from_results(payload)
			logger.info(f"✅ BNB Chain check: {address} - {info.transaction_count} outgoing")
			return info
		except Exception as e:
			last_error = e
			logger.warning(f"BNB lookup via {url} failed: {e}")
	logger.error(f"❌ Error checking BNB Chain: {last_error}")
	return None


async def lookup_bitcoin_account(client: httpx.AsyncClient, account: TonAccount) -> TonAccount:
	info = await lookup_bitcoin(client, account.address)
	if not info:
		return account
	return account.model_copy(update={
		"has_transactions": info.has_transactions,
		"transaction_count": info.transaction_count,
		"balance": info.balance,
	})


@app.post("/check-transactions", response_model=CheckTransactionsResponse)
async def check_transactions(req: CheckTransactionsRequest):
	"""Check balances and transaction history on Ethereum, BNB Chain, Tron, Bitcoin, and TON."""
	result = CheckTransactionsResponse()

	async def empty():
		return None

	async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
		bitcoin_jobs = [lookup_bitcoin_account(client, account) for account in req.bitcoin_accounts]
		if not bitcoin_jobs and req.bitcoin_address:
			bitcoin_jobs = [lookup_bitcoin(client, req.bitcoin_address)]
		ton_jobs = [lookup_ton_account(client, account) for account in req.ton_accounts]
		gathered = await asyncio.gather(
			lookup_ethereum(client, req.ethereum_address) if req.ethereum_address else empty(),
			lookup_tron(client, req.tron_address) if req.tron_address else empty(),
			lookup_bnb(client, req.ethereum_address) if req.ethereum_address else empty(),
			*bitcoin_jobs,
			*ton_jobs,
		)
		result.ethereum = gathered[0]
		result.tron = gathered[1]
		result.bnb = gathered[2]
		bitcoin_done = list(gathered[3:3 + len(bitcoin_jobs)])
		ton_done = list(gathered[3 + len(bitcoin_jobs):])
		if req.bitcoin_accounts:
			checked_btc = [account for account in bitcoin_done if isinstance(account, TonAccount)]
			checked_btc.sort(key=lambda account: (not account.has_transactions, not account_balance_is_positive(account.model_dump())))
			result.bitcoin_accounts = checked_btc
			if checked_btc:
				native = next((account for account in checked_btc if account.label == "BTC Native"), checked_btc[0])
				result.bitcoin = TransactionInfo(
					network="bitcoin",
					has_transactions=native.has_transactions,
					transaction_count=native.transaction_count,
					balance=native.balance,
				)
		elif bitcoin_done and isinstance(bitcoin_done[0], TransactionInfo):
			result.bitcoin = bitcoin_done[0]
		if ton_done:
			def ton_rank(account: TonAccount) -> tuple:
				try:
					positive = float(account.balance or 0) > 0
				except ValueError:
					positive = False
				return (not account.has_transactions, not positive)

			checked_ton = [account for account in ton_done if isinstance(account, TonAccount)]
			checked_ton.sort(key=ton_rank)
			result.ton_accounts = checked_ton

	return result


class SearchStartRequest(BaseModel):
	words: List[str]
	locks: List[bool]
	passphrase: str = ""
	on_chain: bool = True
	random_order: bool = False


def perm_count(n: int) -> int:
	result = 1
	for i in range(2, n + 1):
		result *= i
	return result


def _factorials(n: int) -> List[int]:
	facts = [1]
	for i in range(1, n + 1):
		facts.append(facts[-1] * i)
	return facts


def _unrank(pool: List[str], rank: int, facts: List[int]) -> List[str]:
	items = list(pool)
	order: List[str] = []
	for size in range(len(items), 0, -1):
		choice, rank = divmod(rank, facts[size - 1])
		order.append(items.pop(choice))
	return order


def random_word_orders(source: List[str]):
	"""Every permutation exactly once, in a random sequence."""
	pool = list(source)
	count = len(pool)
	total = perm_count(count)
	if total <= 1:
		yield pool
		return
	multiplier = 1
	while multiplier <= total // 3 or math.gcd(multiplier, total) != 1:
		multiplier = secrets.randbelow(total - 1) + 1
	start = secrets.randbelow(total)
	facts = _factorials(count)
	for step in range(total):
		yield _unrank(pool, (multiplier * step + start) % total, facts)


def word_permutations(source: List[str]):
	pool = list(source)
	counters = [0] * len(pool)
	yield pool
	index = 1
	while index < len(pool):
		if counters[index] < index:
			if index % 2 == 0:
				pool[0], pool[index] = pool[index], pool[0]
			else:
				pool[counters[index]], pool[index] = pool[index], pool[counters[index]]
			yield pool
			counters[index] += 1
			index = 1
		else:
			counters[index] = 0
			index += 1


def merge_ton_accounts(primary: List[dict], extra: List[dict]) -> List[dict]:
	seen = {row.get("address") for row in primary}
	return primary + [row for row in extra if row.get("address") not in seen]


def account_balance_is_positive(account: dict) -> bool:
	try:
		return float(account.get("balance") or 0) > 0
	except (TypeError, ValueError):
		return False


def account_has_transactions(account: dict) -> bool:
	return account.get("has_transactions") is True


def balance_is_positive(info: Optional[TransactionInfo]) -> bool:
	if not info or not info.balance:
		return False
	try:
		return float(info.balance) > 0
	except ValueError:
		return False


def public_network(info: Optional[TransactionInfo]) -> Optional[dict]:
	if not info:
		return None
	payload = info.model_dump()
	payload.pop("recent_transactions", None)
	return payload


class SearchJob:
	def __init__(self, job_id: str, total: int):
		self.id = job_id
		self.total = total
		self.tried = 0
		self.found = 0
		self.current = ""
		self.running = True
		self.stopped = False
		self.status_text = "Searching unlocked positions…"
		self.recent: List[dict] = []
		self.funded: List[dict] = []
		self.active: List[dict] = []
		self.clients: set[WebSocket] = set()
		self.task: Optional[asyncio.Task] = None

	def snapshot(self) -> dict:
		return {
			"type": "snapshot",
			"running": self.running,
			"tried": self.tried,
			"total": self.total,
			"found": self.found,
			"current": self.current,
			"status_text": self.status_text,
			"recent": self.recent,
			"funded": self.funded,
			"active": self.active,
		}

	async def send(self, payload: dict) -> None:
		raw = json.dumps(payload)
		dead = []
		for client in list(self.clients):
			try:
				await client.send_text(raw)
			except Exception:
				dead.append(client)
		for client in dead:
			self.clients.discard(client)


jobs: Dict[str, SearchJob] = {}
chain_slots = asyncio.Semaphore(4)
_WORD_INDEX = {word: index for index, word in enumerate(Mnemonic("english").wordlist)}


def bip39_checksum_ok(words: List[str]) -> bool:
	"""Same accept/reject result as BIP39, without scanning the wordlist for every word."""
	count = len(words)
	if count not in (12, 15, 18, 21, 24):
		return False
	checksum_bits = count // 3
	packed = 0
	try:
		for word in words:
			packed = (packed << 11) | _WORD_INDEX[unicodedata.normalize("NFKD", word)]
	except KeyError:
		return False
	checksum = packed & ((1 << checksum_bits) - 1)
	entropy = (packed >> checksum_bits).to_bytes((count * 11 - checksum_bits) // 8, "big")
	expected = hashlib.sha256(entropy).digest()[0] >> (8 - checksum_bits)
	return checksum == expected


def derive_quiet(words: List[str], passphrase: str) -> Optional[DeriveAllResponse]:
	if not bip39_checksum_ok(words):
		return None
	try:
		ethereum, tron, bitcoin, bitcoin_rows = trust_wallet_addresses(" ".join(words), passphrase)
	except Exception as e:
		logger.error(f"❌ خطا در مشتق‌سازی: {e}")
		return None
	return DeriveAllResponse(
		valid_mnemonic=True,
		ethereum=ethereum,
		tron=tron or None,
		bitcoin=bitcoin or None,
		bitcoin_accounts=[TonAccount(**row) for row in bitcoin_rows],
		ton_accounts=[TonAccount(**row) for row in derive_ton_accounts(words, passphrase, include_native=False, include_bip39=True)],
		message=None,
	)


async def watch_chain(job: SearchJob, item: dict) -> None:
	if job.stopped:
		return
	async with chain_slots:
		if job.stopped:
			return
		checked = await check_transactions(CheckTransactionsRequest(
			ethereum_address=item.get("ethereum"),
			tron_address=item.get("tron"),
			bitcoin_address=item.get("bitcoin"),
			bitcoin_accounts=[TonAccount(**row) for row in item.get("bitcoin_accounts") or []],
			ton_accounts=[TonAccount(**row) for row in item.get("ton_accounts") or []],
		))
	item["networks"] = {
		"ethereum": public_network(checked.ethereum),
		"bnb": public_network(checked.bnb),
		"tron": public_network(checked.tron),
		"bitcoin": public_network(checked.bitcoin),
	}
	item["bitcoin_accounts"] = [account.model_dump() for account in checked.bitcoin_accounts] or item.get("bitcoin_accounts") or []
	item["ton_accounts"] = [account.model_dump() for account in checked.ton_accounts]
	for recent in job.recent:
		if recent.get("seq") == item.get("seq"):
			recent["networks"] = item["networks"]
			recent["bitcoin_accounts"] = item["bitcoin_accounts"]
			recent["ton_accounts"] = item["ton_accounts"]
	funded = (
		balance_is_positive(checked.ethereum)
		or balance_is_positive(checked.bnb)
		or balance_is_positive(checked.tron)
		or balance_is_positive(checked.bitcoin)
		or any(account_balance_is_positive(account) for account in item["bitcoin_accounts"])
		or any(account_balance_is_positive(account) for account in item["ton_accounts"])
	)
	active = (
		bool(checked.ethereum and checked.ethereum.has_transactions)
		or bool(checked.bnb and checked.bnb.has_transactions)
		or bool(checked.tron and checked.tron.has_transactions)
		or bool(checked.bitcoin and checked.bitcoin.has_transactions)
		or any(account_has_transactions(account) for account in item["bitcoin_accounts"])
		or any(account_has_transactions(account) for account in item["ton_accounts"])
	)
	if funded:
		job.funded = [item] + [row for row in job.funded if row.get("seq") != item.get("seq")]
		await job.send({"type": "funded", "result": item})
		logger.info(f"💰 funded wallet seq={item.get('seq')} eth={item.get('ethereum')}")
	if active:
		job.active = [item] + [row for row in job.active if row.get("seq") != item.get("seq")]
		await job.send({"type": "active", "result": item})
		logger.info(f"↪ activity seq={item.get('seq')}")


async def run_search(job: SearchJob, fixed: List[Optional[str]], pool: List[str], passphrase: str, on_chain: bool, random_order: bool = False) -> None:
	last_push = 0.0
	entered: List[str] = []
	cursor = 0
	for value in fixed:
		if value is None:
			entered.append(pool[cursor])
			cursor += 1
		else:
			entered.append(value)
	entered_key = tuple(entered)
	native_rows = derive_ton_accounts(entered, passphrase, include_native=True, include_bip39=False)
	try:
		if native_rows and not Mnemonic("english").check(" ".join(entered)):
			job.found += 1
			item = {
				"seq": job.found,
				"order": list(entered),
				"address": "",
				"ethereum": "",
				"tron": "",
				"bitcoin": "",
				"bitcoin_accounts": [],
				"ton_accounts": native_rows,
			}
			job.recent = [item] + job.recent[:99]
			job.status_text = f"Running · 0 of {job.total:,} · {job.found} valid"
			await job.send({"type": "valid", "result": item})
			if on_chain:
				asyncio.create_task(watch_chain(job, item))
		orders = random_word_orders(pool) if random_order else word_permutations(pool)
		for perm in orders:
			if job.stopped:
				break
			order = list(fixed)
			cursor = 0
			for index, value in enumerate(order):
				if value is None:
					order[index] = perm[cursor]
					cursor += 1
			job.tried += 1
			derived = derive_quiet(order, passphrase)
			if derived and derived.valid_mnemonic:
				job.found += 1
				ton_accounts = [account.model_dump() for account in derived.ton_accounts]
				if tuple(order) == entered_key:
					ton_accounts = merge_ton_accounts(ton_accounts, native_rows)
				item = {
					"seq": job.found,
					"order": order,
					"address": derived.ethereum or "",
					"ethereum": derived.ethereum or "",
					"tron": derived.tron or "",
					"bitcoin": derived.bitcoin or "",
					"bitcoin_accounts": [account.model_dump() for account in derived.bitcoin_accounts],
					"ton_accounts": ton_accounts,
				}
				job.recent = [item] + job.recent[:99]
				job.status_text = f"Running · {job.tried:,} of {job.total:,} · {job.found} valid"
				await job.send({"type": "valid", "result": item})
				await job.send(job.progress_payload())
				if on_chain and (item["ethereum"] or item["tron"] or item["bitcoin"] or item["ton_accounts"]):
					asyncio.create_task(watch_chain(job, item))
			now = time.monotonic()
			if now - last_push >= 0.25:
				last_push = now
				job.current = " ".join(order)
				job.status_text = f"Running · {job.tried:,} of {job.total:,} · {job.found} valid"
				await job.send(job.progress_payload())
				if job.tried % 5000 == 0:
					logger.info(job.status_text)
				await asyncio.sleep(0)
		job.running = False
		if job.stopped:
			job.status_text = f"Stopped after {job.tried:,} checks. {job.found} valid result{'s' if job.found != 1 else ''}."
		elif job.found == 0:
			job.status_text = "No valid order in this search."
		else:
			job.status_text = f"Finished. {job.found} valid result{'s' if job.found != 1 else ''} from {job.tried:,} checks."
		logger.info(job.status_text)
		await job.send({"type": "done", "running": False, "status_text": job.status_text, "tried": job.tried, "total": job.total, "found": job.found})
	except Exception as e:
		job.running = False
		job.status_text = f"Search stopped: {e}"
		logger.error(job.status_text)
		await job.send({"type": "done", "running": False, "status_text": job.status_text, "tried": job.tried, "total": job.total, "found": job.found})


SearchJob.progress_payload = lambda self: {
	"type": "progress",
	"running": self.running,
	"tried": self.tried,
	"total": self.total,
	"found": self.found,
	"current": self.current,
	"status_text": self.status_text,
}


@app.post("/search/start")
async def search_start(req: SearchStartRequest):
	words = [word.strip().lower() for word in req.words]
	locks = list(req.locks)
	if len(locks) < len(words):
		locks.extend([False] * (len(words) - len(locks)))
	locks = locks[:len(words)]
	if any(not word for word in words):
		return {"error": "Fill every slot before searching."}
	fixed: List[Optional[str]] = [words[i] if locks[i] else None for i in range(len(words))]
	pool = [words[i] for i in range(len(words)) if not locks[i]]
	total = perm_count(len(pool))
	job_id = uuid.uuid4().hex
	job = SearchJob(job_id, total)
	jobs[job_id] = job
	job.task = asyncio.create_task(run_search(job, fixed, pool, req.passphrase or "", req.on_chain, req.random_order))
	logger.info(f"▶ search {job_id} started · {total:,} orders · random={req.random_order}")
	return {"job_id": job_id, "total": total}


@app.post("/search/{job_id}/stop")
async def search_stop(job_id: str):
	job = jobs.get(job_id)
	if not job:
		return {"ok": False}
	job.stopped = True
	logger.info(f"⏹ search {job_id} stop requested at {job.tried:,}")
	return {"ok": True}


@app.websocket("/ws/search/{job_id}")
async def search_socket(websocket: WebSocket, job_id: str):
	await websocket.accept()
	job = jobs.get(job_id)
	if not job:
		await websocket.send_json({"type": "done", "running": False, "status_text": "Search is not running."})
		await websocket.close()
		return
	job.clients.add(websocket)
	await websocket.send_json(job.snapshot())
	try:
		while True:
			await websocket.receive_text()
	except WebSocketDisconnect:
		job.clients.discard(websocket)
