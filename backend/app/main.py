from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import List, Optional
import logging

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
	words: List[str] = Field(..., min_items=12, max_items=24, description="Mnemonic words in order")
	passphrase: Optional[str] = Field(default="", description="Optional BIP39 passphrase")
	account_index: int = 0
	change: int = 0
	address_index: int = 0


class DeriveResponse(BaseModel):
	valid_mnemonic: bool
	address: Optional[str]
	message: Optional[str]


@app.get("/health")
async def health():
	return {"status": "ok"}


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
