import { GoogleGenAI } from '@google/genai';

// Urutan model native image editing Gemini (prioritas kualitas detail & ketajaman)
const IMAGE_MODEL_CANDIDATES = [
  'gemini-3-pro-image-preview',
  'gemini-3.1-flash-image-preview',
  'gemini-2.5-flash-image'
];

const PER_MODEL_TIMEOUT_MS = 25000;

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
    msg.includes('not supported')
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
    ? 'CRITICAL PRODUCT PRESERVATION: Keep the main product from the input image completely intact—preserve its exact shape, proportions, colors, packaging texture, brand logo, and all printed text/labels sharply and legibly without distorting or inventing text. Integrate the product seamlessly with realistic contact shadows, ambient occlusion, and matching light reflections.'
    : 'Use the input image as the core subject reference while applying the requested creative transformation.';

  return [
    'You are an expert commercial product photographer and high-end photo retoucher.',
    'Produce a highly detailed, photorealistic, sharp, 8k-quality commercial product photograph.',
    preserveGuide,
    presetGuide ? `STYLE DIRECTION: ${presetGuide}` : '',
    prompt ? `USER EDIT INSTRUCTION: ${prompt.trim()}` : '',
    'Avoid artificial CGI look, avoid messy artifacts, and ensure natural studio-grade color grading.'
  ]
    .filter(Boolean)
    .join('\n\n');
}

async function editImageWithFallback(ai, { base64Data, mimeType, instruction, aspectRatio }) {
  let lastError = null;

  for (const model of IMAGE_MODEL_CANDIDATES) {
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
        PER_MODEL_TIMEOUT_MS,
        model
      );

      const candidate = response?.candidates?.[0];
      const parts = candidate?.content?.parts || [];
      let outputImage = null;
      let outputText = '';

      for (const part of parts) {
        if (part.text) {
          outputText += part.text + '\n';
        }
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
      console.warn(`Image model ${model} gagal (${err?.status || err?.code || 'err'}):`, err?.message);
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

  try {
    const ai = new GoogleGenAI({ apiKey });
    const instruction = buildEditInstruction({ prompt, preset, preserveProduct });
    const result = await editImageWithFallback(ai, {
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
    console.error('Gemini Image Edit error:', err);
    return res.status(500).json({
      error: 'Gagal memproses edit foto AI.',
      detail: err?.message || 'Terjadi kesalahan pada server.'
    });
  }
}
