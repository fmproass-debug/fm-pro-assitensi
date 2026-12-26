# Fm Pro Assitensi (Shopee & TikTok)

Kerangka web app siap upload ke GitHub dan deploy ke Vercel untuk menghasilkan:
- Judul SEO Shopee & TikTok Shop
- Deskripsi produk Shopee **plain ASCII** (bebas emoji & simbol khusus)
- Validasi & peringkasan varian otomatis (maksimal **20 karakter**)
- 3 ide hook video 3 detik pertama untuk keranjang kuning TikTok
- Rekomendasi kata kunci SEO

## Struktur Folder
```
├── api/
│   └── generate.js   # Vercel Serverless Function (Gemini API)
├── index.html        # Antarmuka web dark mode
├── package.json      # Dependensi @google/genai
├── vercel.json       # Konfigurasi timeout serverless function
└── .gitignore        # Lindungi .env dan node_modules
```

## Cara Deploy ke GitHub & Vercel
1. Buat repository baru di GitHub.
2. Upload seluruh file proyek ini ke repository tersebut (jangan hapus folder `api/`).
3. Login ke Vercel -> **Add New Project** -> pilih repository GitHub Anda.
4. Masuk ke **Settings > Environment Variables**, tambahkan:
   - **Key:** `GEMINI_API_KEY`
   - **Value:** API key Anda dari [Google AI Studio](https://aistudio.google.com/apikey)
5. Klik **Deploy**. Web app langsung aktif tanpa perlu server tambahan.

## Catatan Keamanan
- Jangan pernah menuliskan API key di dalam `index.html`.
- `api/generate.js` hanya membaca `process.env.GEMINI_API_KEY` di sisi server Vercel.
