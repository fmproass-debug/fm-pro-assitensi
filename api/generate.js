import { GoogleGenAI } from '@google/genai';

// Urutan dari yang paling cepat & stabil agar tidak timeout di Vercel
const MODEL_CANDIDATES = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
  'gemini-4-hydrogen'
];

const PER_MODEL_TIMEOUT_MS = 8500;

function sanitizePlainAscii(input = '') {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2022\u2023\u25E6\u2043\u2219\u25CF\u25AA\u25B8]/g, '-')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\u00D7/g, 'x')
    .replace(/[~±°•►▸★☆✓✔✕✖]/g, '')
    .replace(/[^\x0A\x0D\x20-\x7E]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isRetryableError(err) {
  const status = err?.status || err?.code || 0;
  const msg = String(err?.message || '').toLowerCase();
  return (
    status === 503 ||
    status === 429 ||
    status === 500 ||
    status === 404 ||
    msg.includes('503') ||
    msg.includes('404') ||
    msg.includes('timeout') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('resource exhausted') ||
    msg.includes('unavailable') ||
    msg.includes('not found')
  );
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Timeout setelah ${Math.round(ms / 1000)} detik pada model ${label}`);
      err.code = 503;
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

async function generateWithFallback(ai, userPrompt, systemPrompt) {
  let lastError = null;
  for (const model of MODEL_CANDIDATES) {
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model,
          contents: userPrompt,
          config: {
            systemInstruction: systemPrompt,
            responseMimeType: 'application/json',
            temperature: 0.35
          }
        }),
        PER_MODEL_TIMEOUT_MS,
        model
      );
      return { response, modelUsed: model };
    } catch (err) {
      lastError = err;
      console.warn(`Model ${model} gagal (${err?.status || err?.code || 'err'}):`, err?.message);
      if (!isRetryableError(err)) {
        throw err;
      }
    }
  }
  throw lastError;
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Gunakan POST.' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: 'GEMINI_API_KEY belum diatur di Vercel Environment Variables.'
    });
  }

  const {
    prefixToko = '',
    namaProduk = '',
    kategori = '',
    varian = '',
    berat = '',
    keunggulan = '',
    platform = 'Shopee & TikTok'
  } = req.body || {};

  if (!namaProduk.trim()) {
    return res.status(400).json({ error: 'Nama produk wajib diisi.' });
  }

  const varianList = varian
    .split(/[\n,]+/)
    .map((v) => sanitizePlainAscii(v))
    .filter(Boolean);

  const systemPrompt = `Kamu adalah spesialis copywriting dan SEO e-commerce Indonesia untuk Shopee dan TikTok Shop.

ATURAN WAJIB:
1. Untuk Shopee (judul_shopee, deskripsi_shopee, varian_shopee):
   - Gunakan HANYA karakter plain ASCII standar (huruf A-Z, a-z, angka 0-9, spasi, titik, koma, titik dua, tanda kurung, dan tanda strip biasa "-").
   - DILARANG keras menggunakan emoji, simbol bullet, tilde (~), plus-minus (±), em-dash (—), en-dash (–), tanda kali (×), atau karakter khusus lainnya.
   - Format deskripsi Shopee rapi menggunakan baris baru dan tanda strip "-" untuk poin-poin.
2. Struktur judul_shopee:
   - [Prefix Toko jika ada] + [Nama Produk] + [Rasa/Varian Utama] + [Berat/Isi] + [Kata Kunci Pencarian Populer].
   - Target panjang 65 sampai 110 karakter (maksimal 120 karakter).
3. Validasi varian_shopee:
   - Setiap nama varian WAJIB maksimal 20 karakter (termasuk spasi).
   - Jika ada varian input yang melebihi 20 karakter, ringkas dengan jelas agar tetap bermakna dan <= 20 karakter.
4. Untuk TikTok Shop (judul_tiktok, hook_tiktok):
   - judul_tiktok singkat, menarik, fokus ke daya tarik produk dan kata kunci pencarian (maks 100 karakter, plain ASCII juga agar seragam).
   - hook_tiktok berisi array tepat 3 kalimat pembuka (3 detik pertama) yang natural untuk video keranjang kuning.
5. Jangan pernah mengarang izin edar (BPOM/Halal), berat, isi pack, rasa, atau klaim medis yang tidak diberikan oleh user.
6. Balas HANYA dalam JSON valid tanpa markdown code fence dengan skema tepat berikut:
{
  "judul_shopee": "string",
  "deskripsi_shopee": "string",
  "varian_shopee": [
    { "asli": "string", "rekomendasi": "string (maks 20 karakter)" }
  ],
  "judul_tiktok": "string",
  "hook_tiktok": ["string", "string", "string"],
  "keyword_seo": ["string", "string", "string", "string", "string", "string"]
}`;

  const userPrompt = [
    `Prefix / Nama Toko: ${prefixToko || '-'}`,
    `Nama Produk: ${namaProduk}`,
    `Kategori: ${kategori || '-'}`,
    `Daftar Varian Input: ${varianList.length ? varianList.join(', ') : '-'}`,
    `Berat / Isi Pack: ${berat || '-'}`,
    `Keunggulan / Selling Point: ${keunggulan || '-'}`,
    `Fokus Platform: ${platform}`
  ].join('\n');

  try {
    const ai = new GoogleGenAI({ apiKey });
    const { response, modelUsed } = await generateWithFallback(ai, userPrompt, systemPrompt);

    const rawText = (response.text || '').trim();
    const cleanedJson = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const parsed = JSON.parse(cleanedJson);

    const safeVarian = Array.isArray(parsed.varian_shopee)
      ? parsed.varian_shopee.map((item) => {
          const asli = sanitizePlainAscii(item?.asli || '');
          const rekRaw = sanitizePlainAscii(item?.rekomendasi || asli);
          return {
            asli,
            rekomendasi: rekRaw,
            panjang: rekRaw.length,
            valid: rekRaw.length > 0 && rekRaw.length <= 20
          };
        })
      : [];

    return res.status(200).json({
      model_used: modelUsed,
      judul_shopee: sanitizePlainAscii(parsed.judul_shopee || ''),
      deskripsi_shopee: sanitizePlainAscii(parsed.deskripsi_shopee || ''),
      varian_shopee: safeVarian,
      judul_tiktok: sanitizePlainAscii(parsed.judul_tiktok || ''),
      hook_tiktok: Array.isArray(parsed.hook_tiktok)
        ? parsed.hook_tiktok.slice(0, 3).map((h) => sanitizePlainAscii(String(h)))
        : [],
      keyword_seo: Array.isArray(parsed.keyword_seo)
        ? parsed.keyword_seo.slice(0, 10).map((k) => sanitizePlainAscii(String(k)))
        : []
    });
  } catch (err) {
    console.error('Gemini API error:', err);
    return res.status(500).json({
      error: 'Gagal menghasilkan listing AI.',
      detail: err?.message || 'Terjadi kesalahan pada server.'
    });
  }
}
