import { GoogleGenAI } from '@google/genai';
import { Client } from '@gradio/client';

// Hugging Face Spaces versi Fast/Lightning (4-8 steps)
const HF_SPACES = [
  'akhaliq/Qwen-Image-Edit-2511-Lightning',
  'LPX55/Qwen-Image-Edit-2511-Turbo-Lightning'
];

// Fallback model Gemini (jika GEMINI_API_KEY memiliki billing aktif)
const GEMINI_IMAGE_MODELS = [
  'gemini-3-pro-image-preview',
  'gemini-3.1-flash-image-preview',
  'gemini-2.5-flash-image'
];

const CONNECT_TIMEOUT_MS = 7000;
const SPACE_TIMEOUT_MS = 22000;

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
      const err = new Error(`Timeout setelah ${Math.round(ms / 1000)} detik pada ${label}`);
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

function extractImageUrlFromGradioData(data) {
  if (!data) return null;
  const stack = Array.isArray(data) ? [...data] : [data];
  while (stack.length) {
    const item = stack.shift();
    if (!item) continue;
    if (typeof item === 'string' && (item.startsWith('http') || item.startsWith('data:image/'))) {
      return item;
    }
    if (typeof item === 'object') {
      if (typeof item.url === 'string') return item.url;
      if (item.image && typeof item.image.url === 'string') return item.image.url;
      if (Array.isArray(item)) stack.push(...item);
      else Object.values(item).forEach((v) => {
        if (v && typeof v === 'object') stack.push(v);
      });
    }
  }
  return null;
}

async function editWithHuggingFaceSpace(hfToken, { base64Data, mimeType, instruction }) {
  const imageBuffer = Buffer.from(base64Data, 'base64');
  const inputBlob = new Blob([imageBuffer], { type: mimeType || 'image/jpeg' });
  let lastError = null;

  for (const spaceId of HF_SPACES) {
    try {
      const client = await withTimeout(
        Client.connect(spaceId, { token: hfToken }),
        CONNECT_TIMEOUT_MS,
        spaceId
      );

      const apiInfo = await client.view_api();
      const named = apiInfo?.named_endpoints || {};
      const endpointNames = Object.keys(named);
      const targetEndpoint =
        endpointNames.find((k) => k.includes('infer') || k.includes('predict') || k.includes('edit')) ||
        endpointNames[0] ||
        '/infer';

      const endpointSpec = named[targetEndpoint];
      let payload = [inputBlob, instruction];

      // Bangun payload sesuai skema endpoint (hindari key kosong '')
      if (endpointSpec?.parameters?.length) {
        const hasValidNames = endpointSpec.parameters.every(
          (p) => typeof p.parameter_name === 'string' && p.parameter_name.trim().length > 0
        );
        const mappedObj = {};
        const mappedArr = [];

        for (const param of endpointSpec.parameters) {
          const pName = (param.parameter_name || '').trim();
          const comp = String(param.component || '').toLowerCase();
          const lower = `${pName} ${param.label || ''}`.toLowerCase();
          let val;

          if (comp === 'gallery') {
            val = [{ image: inputBlob, caption: null }];
          } else if (comp === 'image') {
            val = inputBlob;
          } else if (comp === 'textbox' || comp === 'textarea') {
            val = lower.includes('prompt') || lower.includes('instruction') || !param.parameter_has_default
              ? instruction
              : param.parameter_default;
          } else if (comp === 'checkbox') {
            if (lower.includes('randomize')) val = true;
            else if (lower.includes('rewrite') || lower.includes('enhance')) val = true;
            else val = param.parameter_has_default ? Boolean(param.parameter_default) : false;
          } else if (comp === 'slider' || comp === 'number') {
            if (lower.includes('guidance') || lower.includes('cfg')) val = 4.0;
            else if (lower.includes('step')) val = 8;
            else if (lower.includes('seed')) val = Math.floor(Math.random() * 1000000);
            else val = param.parameter_has_default ? Number(param.parameter_default) : 1;
          } else if (comp === 'state') {
            val = param.parameter_has_default ? param.parameter_default : null;
          } else if (lower.includes('prompt') || lower.includes('instruction')) {
            val = instruction;
          } else if (param.parameter_has_default) {
            val = param.parameter_default;
          } else {
            val = null;
          }

          mappedArr.push(val);
          if (pName) {
            mappedObj[pName] = val;
          }
        }

        payload = hasValidNames && Object.keys(mappedObj).length > 0 ? mappedObj : mappedArr;
      }

      const result = await withTimeout(
        client.predict(targetEndpoint, payload),
        SPACE_TIMEOUT_MS,
        spaceId
      );

      const imageUrl = extractImageUrlFromGradioData(result?.data);
      if (!imageUrl) {
        throw new Error(`Space ${spaceId} tidak mengembalikan URL gambar.`);
      }

      let outBase64 = '';
      let outMime = 'image/png';
      if (imageUrl.startsWith('data:image/')) {
        const match = imageUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
        if (match) {
          outMime = match[1];
          outBase64 = match[2];
        }
      } else {
        const imgRes = await fetch(imageUrl, {
          headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {}
        });
        if (!imgRes.ok) {
          throw new Error(`Gagal mengunduh hasil gambar dari ${spaceId} (${imgRes.status}).`);
        }
        outMime = imgRes.headers.get('content-type') || 'image/png';
        const arrBuf = await imgRes.arrayBuffer();
        outBase64 = Buffer.from(arrBuf).toString('base64');
      }

      return {
        imageBase64: outBase64,
        mimeType: outMime,
        caption: `Diedit gratis menggunakan ${spaceId} (Hugging Face Space).`,
        modelUsed: `${spaceId} (HF Space)`
      };
    } catch (err) {
      lastError = err;
      const msg = err?.message || (typeof err === 'object' ? JSON.stringify(err) : String(err));
      console.warn(`HF Space ${spaceId} gagal:`, msg);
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
    const result = hfToken
      ? await editWithHuggingFaceSpace(hfToken, {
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
    const rawMsg =
      err?.message ||
      (typeof err === 'object' && err !== null ? JSON.stringify(err) : String(err || ''));
    const lower = rawMsg.toLowerCase();

    if (lower.includes('zerogpu') || lower.includes('gpu quota') || lower.includes('exceeded') || lower.includes('240s')) {
      return res.status(429).json({
        error: 'Kuota gratis ZeroGPU Hugging Face Space sedang habis atau antrean penuh.',
        detail: 'Tunggu beberapa menit lalu coba lagi, karena Space gratis memiliki batas pemakaian harian.'
      });
    }

    return res.status(500).json({
      error: 'Gagal memproses edit foto AI.',
      detail: rawMsg || 'Terjadi kesalahan pada server.'
    });
  }
}
