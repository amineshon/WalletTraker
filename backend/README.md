# Mnemonic Deriver API (FastAPI)

## Quickstart

```powershell
# Create venv (Windows PowerShell)
python -m venv .venv
. .venv\Scripts\Activate.ps1

# Install deps (pure-Python stack)
pip install fastapi uvicorn pydantic python-multipart mnemonic eth-account eth-keys httpx

# Run server
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

## API

### `GET /health`
Returns: `{ status: "ok" }`

### `POST /derive`
Derives Ethereum address from mnemonic.

Request body:
```json
{
  "words": ["word1", "word2", "..."],
  "passphrase": "",
  "account_index": 0,
  "change": 0,
  "address_index": 0
}
```

Response:
```json
{
  "valid_mnemonic": true,
  "address": "0x...",
  "message": null
}
```

### `POST /derive-all`
Derives addresses for all 3 networks (Ethereum, Tron, Bitcoin).

Request body: Same as `/derive`

Response:
```json
{
  "valid_mnemonic": true,
  "ethereum": "0x...",
  "tron": "T...",
  "bitcoin": "1...",
  "message": null
}
```

### `POST /check-transactions`
Checks transaction history for addresses on all 3 networks.

Request body:
```json
{
  "ethereum_address": "0x...",
  "tron_address": "T...",
  "bitcoin_address": "1..."
}
```

Response:
```json
{
  "ethereum": {
    "network": "ethereum",
    "has_transactions": true,
    "transaction_count": 10,
    "balance": "1.5",
    "recent_transactions": [...]
  },
  "tron": { ... },
  "bitcoin": { ... }
}
```
