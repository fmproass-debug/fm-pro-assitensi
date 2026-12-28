# Fm Pro Assitensi (Shopee & TikTok AI Studio)

Web app siap upload ke GitHub dan deploy ke Vercel untuk kebutuhan seller Shopee & TikTok Shop:
- **AI Listing Generator**: Judul SEO, deskripsi produk **plain ASCII**, validasi varian maks **20 karakter**, 3 hook video TikTok, dan kata kunci SEO.
- **Kalkulator ROAS**: Hitung ROAS aktual, ACoS, BEP, batas CPA, dan simulasi laba per 100 order.
- **AI Edit Foto Produk**: Upload foto produk mentah, pilih preset studio/lifestyle atau ketik instruksi bebas (seperti ChatGPT Image Editor) untuk menghasilkan foto produk tajam, detail, pencahayaan studio realistis, dan mendukung edit lanjutan (multi-turn).

## Struktur Folder
```
├── api/
│   ├── generate.js     # Vercel Serverless Function (AI Listing - Gemini API)
│   └── edit-image.js   # Vercel Serverless Function (AI Edit Foto Produk - Gemini Image API)
├── index.html          # Antarmuka web dark mode (3 Tab)
├── package.json        # Dependensi @google/genai
├── vercel.json         # Konfigurasi timeout serverless function (60 detik)
└── .gitignore          # Lindungi .env dan node_modules
```

## Cara Pemasangan & Deploy ke GitHub + Vercel
1. Buat repository baru di GitHub (atau update repository yang sudah ada).
2. Upload seluruh isi folder ini ke repository tersebut (pastikan folder `api/` ikut ter-upload).
3. Login ke [Vercel](https://vercel.com) -> **Add New Project** -> pilih repository GitHub Anda.
4. Masuk ke **Settings > Environment Variables**, pastikan sudah ada:
   - **Key:** `GEMINI_API_KEY`
   - **Value:** API key Anda dari [Google AI Studio](https://aistudio.google.com/apikey)
5. Klik **Deploy** (atau **Redeploy** jika update project lama).

## Menjalankan di Lokal (Opsional)
```bash
npm install
npx vercel dev
```
Lalu buat file `.env.local` berisi:
```env
GEMINI_API_KEY=isi_api_key_anda_disini
```

## Catatan Keamanan
- Jangan pernah menuliskan API key di dalam `index.html`.
- `api/generate.js` dan `api/edit-image.js` hanya membaca `process.env.GEMINI_API_KEY` di sisi server Vercel.
