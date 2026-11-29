import type { ModelDefinition, ProtocolName } from "@/lib/models/types";
import {
  IMAGE_SIZE_OPTIONS,
  GIF_SIZE_OPTIONS,
  RESPONSE_FORMAT_OPTIONS,
} from "@/lib/models/options";

export const MODELS: Record<string, ModelDefinition> = {
  "gpt-image-2": {
    id: "gpt-image-2",
    displayName: "Image2",
    vendor: "动物通道",
    protocol: "openai-images",
    capabilities: {
      sizes: [...IMAGE_SIZE_OPTIONS],
      responseFormats: [...RESPONSE_FORMAT_OPTIONS],
      resolutions: ["1K", "2K", "4K"],
      qualities: ["low", "medium", "high"],
      supportsReferenceImage: true,
      maxReferenceImages: 16,
      supportsNegativePrompt: false,
      supportsSeed: false,
      maxN: 4,
      outputFormats: ["png", "jpeg", "webp"],
      backgrounds: ["auto", "opaque"],
      supportsOutputCompression: true,
    },
    defaults: {
      size: "auto",
      quality: "high",
      responseFormat: "b64_json",
      outputFormat: "png",
      background: "auto",
    },
    costAxis: "resolution",
    costTable: {
      "1K": 2,
      "2K": 8,
      "4K": 20,
    },
    tagline: "指令精准，适合海报、字体与排版类画面。",
  },
  "nano-banana-2-512": {
    id: "nano-banana-2-512",
    selectorId: "nano-banana",
    // 网关上的 Gemini 3.1 Flash Image；id 保持不变，历史作品与定价行继续可用。
    upstreamModel: "gemini-3.1-flash-image",
    displayName: "Nano Banana 2",
    vendor: "Google",
    protocol: "gemini-image",
    capabilities: {
      sizes: [...IMAGE_SIZE_OPTIONS],
      responseFormats: [...RESPONSE_FORMAT_OPTIONS],
      resolutions: ["1K", "2K", "4K"],
      qualities: ["auto"],
      supportsReferenceImage: true,
      maxReferenceImages: 8,
      supportsNegativePrompt: false,
      supportsSeed: false,
      maxN: 1,
      outputFormats: ["png"],
      backgrounds: ["auto"],
      supportsOutputCompression: false,
    },
    defaults: {
      size: "1024x1024",
      quality: "auto",
      responseFormat: "b64_json",
      outputFormat: "png",
      background: "auto",
    },
    costAxis: "resolution",
    // 线上以 ModelPricing 为准；兜底比 Image 2.6 各档贵 1 积分。
    costTable: {
      "1K": 9,
      "2K": 11,
      "4K": 17,
    },
    tagline: "风格自然，长于氛围、人物与材质。",
  },
};

// Nano Banana Pro：网关上的 Gemini 3 Pro Image，参数与 Nano Banana 2 相同。
MODELS["nano-banana-pro"] = {
  ...MODELS["nano-banana-2-512"],
  id: "nano-banana-pro",
  selectorId: "nano-banana-pro",
  upstreamModel: "gemini-3-pro-image",
  displayName: "Nano Banana Pro",
  capabilities: {
    ...MODELS["nano-banana-2-512"].capabilities,
    maxReferenceImages: 14,
  },
  costTable: { "1K": 9, "2K": 11, "4K": 17 },
  tagline: "细节与文字更强，适合复杂构图和高清成品。",
};

for (const [id, displayName] of [
  ["gpt-image-2.5-flare", "Image 2.5 Flare"],
  ["gpt-image-2.5-sunburst", "Image 2.5 Sunburst"],
  ["gpt-image-2.6", "Image 2.6"],
  ["gpt-image-2.6-flare", "Image 2.6 Flare"],
  ["gpt-image-2.6-sunburst", "Image 2.6 Sunburst"],
] as const) {
  const base = MODELS["gpt-image-2"];
  const { image2Modes: _modes, ...capabilities } = base.capabilities;
  const { image2Mode: _mode, ...defaults } = base.defaults;
  MODELS[id] = {
    ...base,
    id,
    displayName,
    capabilities: {
      ...capabilities,
      qualities: ["low", "medium", "high", "xhigh", "max"],
      maxN: 1,
      outputFormats: id.startsWith("gpt-image-2.6") ? ["png", "gif"] : ["png"],
      ...(id.startsWith("gpt-image-2.6")
        ? { gifSizes: [...GIF_SIZE_OPTIONS] }
        : {}),
      backgrounds: ["auto"],
      supportsOutputCompression: false,
    },
    defaults: { ...defaults, quality: "high" },
    costTable: { ...base.costTable },
  };
}

export function getModel(id: string): ModelDefinition | null {
  return MODELS[id] ?? null;
}

/**
 * Retired models stay resolvable so existing generations still render, but they
 * are no longer offered in catalogs or pickers.
 */
const RETIRED_MODEL_IDS = new Set(["gpt-image-2.6"]);

export function listModels(): ModelDefinition[] {
  return Object.values(MODELS).filter(
    (model) => !RETIRED_MODEL_IDS.has(model.id),
  );
}

export function modelsByProtocol(protocol: ProtocolName): ModelDefinition[] {
  return listModels().filter((model) => model.protocol === protocol);
}
