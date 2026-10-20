from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any
import logging
import asyncio
import httpx
import hashlib

from mnemonic import Mnemonic
from eth_account import Account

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

class DeriveAllResponse(BaseModel):
	valid_mnemonic: bool
	ethereum: Optional[str]
	tron: Optional[str]
	bitcoin: Optional[str]
	message: Optional[str]

class CheckTransactionsRequest(BaseModel):
	ethereum_address: Optional[str] = None
	tron_address: Optional[str] = None
	bitcoin_address: Optional[str] = None

class TransactionInfo(BaseModel):
	network: str
	has_transactions: bool
	transaction_count: Optional[int] = None
	balance: Optional[str] = None
	recent_transactions: Optional[List[Dict[str, Any]]] = None

class CheckTransactionsResponse(BaseModel):
	ethereum: Optional[TransactionInfo] = None
	tron: Optional[TransactionInfo] = None
	bitcoin: Optional[TransactionInfo] = None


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
	etherscan_key = "YourApiKeyToken"

	async def probe_ethereum(client: httpx.AsyncClient) -> NetworkLink:
		url = f"https://api.etherscan.io/v2/api?chainid=1&module=proxy&action=eth_blockNumber&apikey={etherscan_key}"
		try:
			response = await client.get(url)
			response.raise_for_status()
			data = response.json()
			if str(data.get("result", "")).startswith("0x"):
				return NetworkLink(network="ethereum", ok=True, detail="Connected")
			message = str(data.get("result") or data.get("message") or "Unexpected response")
			return NetworkLink(network="ethereum", ok=True, detail=f"Reached Etherscan. {message}")
		except Exception as e:
			logger.warning(f"❌ ethereum link: {e}")
			return NetworkLink(network="ethereum", ok=False, detail="Not reachable")

	async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
		ethereum, tron, bitcoin = await asyncio.gather(
			probe_ethereum(client),
			probe_network(
				client,
				"tron",
				"https://apilist.tronscanapi.com/api/block?start=0&limit=1",
				lambda response: response.status_code == 200 and bool(response.content),
			),
			probe_network(
				client,
				"bitcoin",
				"https://blockstream.info/api/blocks/tip/height",
				lambda response: response.text.strip().isdigit(),
			),
		)
	logger.info(
		"🌐 network status | ethereum=%s tron=%s bitcoin=%s",
		"up" if ethereum.ok else "down",
		"up" if tron.ok else "down",
		"up" if bitcoin.ok else "down",
	)
	return NetworkStatusResponse(ethereum=ethereum, tron=tron, bitcoin=bitcoin)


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

	if not Mnemonic("english").check(mnemonic_str):
		logger.warning(f"❌ BIP39 نامعتبر")
		return DeriveAllResponse(valid_mnemonic=False, ethereum=None, tron=None, bitcoin=None, message="Invalid BIP39 checksum/words")

	Account.enable_unaudited_hdwallet_features()
	derivation_path = f"m/44'/60'/{req.account_index}'/{req.change}/{req.address_index}"
	
	try:
		# Derive Ethereum
		account = Account.from_mnemonic(mnemonic_str, account_path=derivation_path, passphrase=req.passphrase or "")
		eth_addr = account.address
		logger.info(f"✅ Ethereum: {eth_addr}")
		
		# Get public key for Tron and Bitcoin derivation
		try:
			from eth_keys import keys
			# Get private key bytes
			private_key_hex = account.key.hex() if hasattr(account.key, 'hex') else str(account.key)
			if private_key_hex.startswith('0x'):
				private_key_hex = private_key_hex[2:]
			private_key_bytes = bytes.fromhex(private_key_hex)
			private_key_obj = keys.PrivateKey(private_key_bytes)
			
			# Get uncompressed public key for Tron (same as Ethereum)
			public_key_uncompressed = private_key_obj.public_key.to_bytes(compressed=False)
			# Remove 0x04 prefix if present
			if public_key_uncompressed[0] == 0x04:
				public_key_uncompressed = public_key_uncompressed[1:]
			
			# Get compressed public key for Bitcoin
			public_key_compressed = private_key_obj.public_key.to_bytes(compressed=True)
			
			# Derive Tron (uses uncompressed public key like Ethereum)
			tron_addr = derive_tron_address(public_key_uncompressed)
			if tron_addr:
				logger.info(f"✅ Tron: {tron_addr}")
			
			# Derive Bitcoin (uses compressed public key)
			bitcoin_addr = derive_bitcoin_address(public_key_compressed)
			if bitcoin_addr:
				logger.info(f"✅ Bitcoin: {bitcoin_addr}")
		except Exception as e:
			logger.warning(f"Could not derive Tron/Bitcoin addresses: {e}")
			tron_addr = ""
			bitcoin_addr = ""
		
		return DeriveAllResponse(valid_mnemonic=True, ethereum=eth_addr, tron=tron_addr if tron_addr else None, bitcoin=bitcoin_addr if bitcoin_addr else None, message=None)
	except Exception as e:
		logger.error(f"❌ خطا در مشتق‌سازی: {str(e)}")
		return DeriveAllResponse(valid_mnemonic=False, ethereum=None, tron=None, bitcoin=None, message=f"Derivation error: {str(e)}")

@app.post("/check-transactions", response_model=CheckTransactionsResponse)
async def check_transactions(req: CheckTransactionsRequest):
	"""Check transactions for addresses on all 3 networks"""
	result = CheckTransactionsResponse()
	
	async with httpx.AsyncClient(timeout=10.0) as client:
		# Check Ethereum
		if req.ethereum_address:
			try:
				etherscan_api_key = "YourApiKeyToken"  # Can be from env var
				response = await client.get(
					f"https://api.etherscan.io/api?module=account&action=txlist&address={req.ethereum_address}&startblock=0&endblock=99999999&page=1&offset=10&sort=desc&apikey={etherscan_api_key}"
				)
				data = response.json()
				tx_count = 0
				transactions = []
				if data.get("status") == "1" and data.get("result"):
					tx_count = len(data["result"])
					transactions = data["result"][:10]
				
				# Get balance
				balance_response = await client.get(
					f"https://api.etherscan.io/api?module=account&action=balance&address={req.ethereum_address}&tag=latest&apikey={etherscan_api_key}"
				)
				balance_data = balance_response.json()
				balance = "0"
				if balance_data.get("status") == "1":
					balance = str(int(balance_data.get("result", 0)) / 1e18)
				
				result.ethereum = TransactionInfo(
					network="ethereum",
					has_transactions=tx_count > 0,
					transaction_count=tx_count,
					balance=balance,
					recent_transactions=transactions
				)
				logger.info(f"✅ Ethereum check: {req.ethereum_address} - {tx_count} txns")
			except Exception as e:
				logger.error(f"❌ Error checking Ethereum: {e}")
		
		# Check Tron
		if req.tron_address:
			try:
				response = await client.get(f"https://apilist.tronscanapi.com/api/account?address={req.tron_address}")
				data = response.json()
				tx_count = data.get("trc20token_balances", [])
				has_txns = data.get("totalTransactionCount", 0) > 0
				balance = str(data.get("balance", 0) / 1e6) if data.get("balance") else "0"
				
				# Get recent transactions
				tx_response = await client.get(f"https://apilist.tronscanapi.com/api/transaction?address={req.tron_address}&limit=10")
				tx_data = tx_response.json()
				transactions = tx_data.get("data", [])[:10] if tx_data.get("data") else []
				
				result.tron = TransactionInfo(
					network="tron",
					has_transactions=has_txns,
					transaction_count=data.get("totalTransactionCount", 0),
					balance=balance,
					recent_transactions=transactions
				)
				logger.info(f"✅ Tron check: {req.tron_address} - {result.tron.transaction_count} txns")
			except Exception as e:
				logger.error(f"❌ Error checking Tron: {e}")
		
		# Check Bitcoin
		if req.bitcoin_address:
			try:
				response = await client.get(f"https://blockstream.info/api/address/{req.bitcoin_address}")
				data = response.json()
				tx_count = data.get("chain_stats", {}).get("tx_count", 0) + data.get("mempool_stats", {}).get("tx_count", 0)
				balance = str(data.get("chain_stats", {}).get("funded_txo_sum", 0) / 1e8)
				has_txns = tx_count > 0
				
				# Get recent transactions
				tx_response = await client.get(f"https://blockstream.info/api/address/{req.bitcoin_address}/txs")
				transactions = tx_response.json()[:10] if isinstance(tx_response.json(), list) else []
				
				result.bitcoin = TransactionInfo(
					network="bitcoin",
					has_transactions=has_txns,
					transaction_count=tx_count,
					balance=balance,
					recent_transactions=transactions
				)
				logger.info(f"✅ Bitcoin check: {req.bitcoin_address} - {tx_count} txns")
			except Exception as e:
				logger.error(f"❌ Error checking Bitcoin: {e}")
	
	return result
