# بازیاب ترتیب کلمات کیف‌پول (BIP39)

این پروژه شامل یک فرانت‌اند Next.js و بک‌اند FastAPI است که به شما کمک می‌کند ترتیب صحیح ۱۲ کلمه‌ی بازیابی را بیابید. شما می‌توانید برخی جایگاه‌ها را قفل کنید تا تعداد حالات کمتر شود. برای حفظ امنیت، این ابزار را فقط به‌صورت محلی و آفلاین اجرا کنید.

## راه‌اندازی سریع

### پیش‌نیازها
- Node.js 18+
- Python 3.10+

### بک‌اند (FastAPI)
```powershell
cd backend
python -m venv .venv
. .venv\Scripts\Activate.ps1
pip install fastapi uvicorn bip-utils pydantic python-multipart
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

### فرانت‌اند (Next.js)
در ترمینال دیگر:
```powershell
cd frontend
npm install
$env:NEXT_PUBLIC_BACKEND_URL="http://localhost:8000"
npm run dev
```

سپس مرورگر را باز کنید: `http://localhost:3000`

## نکات امنیتی مهم
- هرگز ۱۲ کلمه را در سیستمی که به آن اعتماد ندارید وارد نکنید.
- این ابزار فقط برای اجرا به‌صورت محلی است. از انتشار عمومی یا دپلوی آنلاین خودداری کنید.
- اگر Passphrase (کلمه عبور BIP39) دارید، آن را نیز وارد کنید؛ در غیر این‌صورت خالی بگذارید.
- جستجوی خودکار تنها تا ۵۰٬۰۰۰ حالت را امتحان می‌کند. برای حالات بیشتر، با قفل کردن جایگاه‌ها تعداد را کاهش دهید.

## API
بک‌اند روی `http://localhost:8000` در دسترس است.
- `GET /health`
- `POST /derive` با بدنه:
```json
{
  "words": ["...12 words..."],
  "passphrase": "",
  "account_index": 0,
  "change": 0,
  "address_index": 0
}
```
خروجی:
```json
{
  "valid_mnemonic": true,
  "address": "0x...",
  "message": null
}
```
