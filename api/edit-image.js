import { GoogleGenAI } from '@google/genai';
import { InferenceClient } from '@huggingface/inference';

// Model open-source di Hugging Face Inference Providers
const HF_QWEN_MODELS = [
  'Qwen/Qwen-Image-Edit',
  'Qwen/Qwen-Image-Edit-2509',
  'black-forest-labs/FLUX.1-Kontext-dev'
];

// Fallback model Gemini (jika GEMINI_API_KEY memiliki billing aktif)
const GEMINI_IMAGE_MODELS = [
  'gemini-3-pro-image-preview',
  'gemini-3.1-flash-image-preview',
  'gemini-2.5-flash-image'
];

const PER_MODEL_TIMEOUT_MS = 45000;

const PRESET_PROMPTS = {
  'studio-clean':
    'Place the product on a clean, seamless pure-white / soft light-gray commercial studio backdrop. Use professional softbox studio lighting, crisp highlights, and a realistic soft contact shadow directly beneath the product. Keep the product 100% sharp and centered for e-commerce marketplace thumbnail.',
  'lifestyle-meja':
    'Place the product naturally on a warm, textured natural wooden table with soft morning window sunlight casting gentle shadows, subtle warm bokeh background, and minimal tasteful lifestyle props that do not cover the product.',
  'luxury-dark':
    'Place the product on a sleek dark matte slate / black marble surface with dramatic commercial rim lighting, subtle specular reflections, and a luxurious high-end editorial studio atmosphere.',
  'pastel-aesthetic':
    'Place the product on a clean minimalist geometric podium with soft pastel cream/blush tones, diffused studio daylight, gentle shadows, and modern aesthetic e-commerce styling.',
  'outdoor-natural':
    'Place the product on a natural stone surface outdoors with fresh soft-focus greenery bokeh, natural golden-hour daylight, crisp textures, and organic shadows.',
  custom: ''
};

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
    msg.includes('not found') ||
    msg.includes('not supported') ||
    msg.includes('loading')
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

function buildEditInstruction({ prompt, preset, preserveProduct }) {
  const presetGuide = PRESET_PROMPTS[preset] || '';
  const preserveGuide = preserveProduct
    ? 'Keep the main product from the input image completely intact: preserve its exact shape, proportions, colors, packaging texture, brand logo, and all printed text/labels sharply without distorting them. Integrate realistic contact shadows and studio lighting.'
    : 'Use the input image as the main reference while applying the requested creative edit.';

  return [
    'Commercial product photography, photorealistic, ultra detailed, sharp focus.',
    preserveGuide,
    presetGuide,
    prompt ? prompt.trim() : ''
  ]
    .filter(Boolean)
    .join(' ');
}

async function editWithHuggingFaceQwen(hfToken, { base64Data, mimeType, instruction }) {
  const client = new InferenceClient(hfToken);
  const imageBuffer = Buffer.from(base64Data, 'base64');
  const inputBlob = new Blob([imageBuffer], { type: mimeType || 'image/jpeg' });

  let lastError = null;
  for (const model of HF_QWEN_MODELS) {
    try {
      const resultBlob = await withTimeout(
        client.imageToImage({
          model,
          inputs: inputBlob,
          parameters: {
            prompt: instruction,
            num_inference_steps: 28,
            guidance_scale: 4.5
          }
        }),
        PER_MODEL_TIMEOUT_MS,
        model
      );

      const arrayBuffer = await resultBlob.arrayBuffer();
      const outBase64 = Buffer.from(arrayBuffer).toString('base64');
      return {
        imageBase64: outBase64,
        mimeType: resultBlob.type || 'image/png',
        caption: 'Diedit menggunakan Qwen-Image-Edit (Hugging Face).',
        modelUsed: model
      };
    } catch (err) {
      lastError = err;
      console.warn(`HF model ${model} gagal:`, err?.message);
      if (!isRetryableError(err)) {
        throw err;
      }
    }
  }
  throw lastError;
}

async function editWithGemini(apiKey, { base64Data, mimeType, instruction, aspectRatio }) {
  const ai = new GoogleGenAI({ apiKey });
  let lastError = null;

  for (const model of GEMINI_IMAGE_MODELS) {
    try {
      const config = {
        responseModalities: ['TEXT', 'IMAGE'],
        temperature: 0.4
      };

      if (aspectRatio && aspectRatio !== 'auto') {
        config.imageConfig = { aspectRatio };
      }

      const response = await withTimeout(
        ai.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                { text: instruction },
                {
                  inlineData: {
                    mimeType,
                    data: base64Data
                  }
                }
              ]
            }
          ],
          config
        }),
        25000,
        model
      );

      const candidate = response?.candidates?.[0];
      const parts = candidate?.content?.parts || [];
      let outputImage = null;
      let outputText = '';

      for (const part of parts) {
        if (part.text) outputText += part.text + '\n';
        if (part.inlineData?.data) {
          outputImage = {
            data: part.inlineData.data,
            mimeType: part.inlineData.mimeType || 'image/png'
          };
        }
      }

      if (!outputImage) {
        const err = new Error(`Model ${model} tidak mengembalikan gambar.`);
        err.code = 500;
        throw err;
      }

      return {
        imageBase64: outputImage.data,
        mimeType: outputImage.mimeType,
        caption: outputText.trim(),
        modelUsed: model
      };
    } catch (err) {
      lastError = err;
      console.warn(`Gemini model ${model} gagal:`, err?.message);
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

  const hfToken = process.env.HF_TOKEN;
  const geminiKey = process.env.GEMINI_API_KEY;

  if (!hfToken && !geminiKey) {
    return res.status(500).json({
      error: 'HF_TOKEN atau GEMINI_API_KEY belum diatur di Vercel Environment Variables.'
    });
  }

  const {
    imageBase64 = '',
    mimeType = 'image/jpeg',
    prompt = '',
    preset = 'studio-clean',
    aspectRatio = 'auto',
    preserveProduct = true
  } = req.body || {};

  if (!imageBase64 || typeof imageBase64 !== 'string') {
    return res.status(400).json({ error: 'Foto produk wajib diunggah terlebih dahulu.' });
  }

  if (!prompt.trim() && (!preset || preset === 'custom')) {
    return res.status(400).json({ error: 'Pilih preset gaya foto atau tulis instruksi edit.' });
  }

  const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  const instruction = buildEditInstruction({ prompt, preset, preserveProduct });

  try {
    // Prioritaskan Qwen-Image-Edit (Hugging Face) jika HF_TOKEN tersedia
    const result = hfToken
      ? await editWithHuggingFaceQwen(hfToken, {
          base64Data: cleanBase64,
          mimeType,
          instruction
        })
      : await editWithGemini(geminiKey, {
          base64Data: cleanBase64,
          mimeType,
          instruction,
          aspectRatio
        });

    return res.status(200).json({
      model_used: result.modelUsed,
      image_base64: result.imageBase64,
      mime_type: result.mimeType,
      caption: result.caption
    });
  } catch (err) {
    console.error('Image Edit error:', err);
    const rawMsg = String(err?.message || '');
    const status = err?.status || err?.code || 500;

    if (status === 401 || status === 403 || rawMsg.includes('401') || rawMsg.includes('403')) {
      return res.status(401).json({
        error: 'Token Hugging Face (HF_TOKEN) tidak valid atau belum punya izin Inference Providers.',
        detail: 'Pastikan saat membuat token di Hugging Face, centang izin "Make calls to Inference Providers".'
      });
    }

    if (status === 429 || rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED')) {
      const isZeroLimit = rawMsg.includes('limit: 0');
      return res.status(429).json({
        error: isZeroLimit
          ? 'Kuota edit gambar Gemini masih 0 (Free Tier).'
          : 'Batas permintaan (rate limit) API tercapai.',
        detail: isZeroLimit
          ? 'Tambahkan HF_TOKEN di Vercel Environment Variables untuk memakai Qwen-Image-Edit gratis dari Hugging Face.'
          : 'Tunggu beberapa saat lalu coba generate ulang.'
      });
    }

    return res.status(500).json({
      error: 'Gagal memproses edit foto AI.',
      detail: err?.message || 'Terjadi kesalahan pada server.'
    });
  }
}
