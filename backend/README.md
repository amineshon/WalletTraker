# Mnemonic Deriver API (FastAPI)

## Quickstart

```powershell
# Create venv (Windows PowerShell)
python -m venv .venv
. .venv\Scripts\Activate.ps1

# Install deps (pure-Python stack)
pip install fastapi uvicorn pydantic python-multipart mnemonic eth-account

# Run server
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

## API
- `GET /health` → `{ status: "ok" }`
- `POST /derive` → body:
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
