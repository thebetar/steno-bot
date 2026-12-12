// Known whisper.cpp ggml models (from huggingface.co/ggerganov/whisper.cpp),
// with their published SHA-256 so downloads can be verified.

export const MODEL_BASE_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

export interface ModelInfo {
  sha256: string;
  size: number;
}

export const KNOWN_MODELS: Record<string, ModelInfo> = {
  "large-v3-turbo-q5_0": { sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2", size: 574041195 },
  "large-v3-turbo-q8_0": { sha256: "317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1", size: 874188075 },
  "large-v3-turbo": { sha256: "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69", size: 1624555275 },
  "medium-q5_0": { sha256: "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f", size: 539212467 },
  "small-q5_1": { sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb", size: 190085487 },
  "small": { sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b", size: 487601967 },
  "base-q5_1": { sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898", size: 59707625 },
};

export function modelFileName(name: string): string {
  return `ggml-${name}.bin`;
}

export function modelUrl(name: string): string {
  return `${MODEL_BASE_URL}/${modelFileName(name)}`;
}
