import * as FileSystem from "expo-file-system/legacy";
import { normalizePictureSize } from "./photoFlowUtils";

const CACHE_DIR = `${FileSystem.documentDirectory}delivery_photo_drafts/`;
const CACHE_PATH = `${CACHE_DIR}comprovante_picture_size.json`;

type CachePayload = {
  pictureSize: string;
  updatedAt: number;
};

let memoryCache: string | null | undefined;

async function ensureCacheDir(): Promise<void> {
  const info = await FileSystem.getInfoAsync(CACHE_DIR);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(CACHE_DIR, { intermediates: true });
  }
}

/** Lê o pictureSize gravado neste aparelho (memória → disco). */
export async function loadCachedPictureSize(): Promise<string | null> {
  if (memoryCache !== undefined) return memoryCache;
  try {
    const info = await FileSystem.getInfoAsync(CACHE_PATH);
    if (!info.exists) {
      memoryCache = null;
      return null;
    }
    const raw = await FileSystem.readAsStringAsync(CACHE_PATH);
    const parsed = JSON.parse(raw) as Partial<CachePayload>;
    const normalized = normalizePictureSize(parsed?.pictureSize);
    memoryCache = normalized;
    return normalized;
  } catch {
    memoryCache = null;
    return null;
  }
}

/** Grava a escolha válida para a próxima abertura já nascer nesse tamanho. */
export async function saveCachedPictureSize(pictureSize: string): Promise<void> {
  const normalized = normalizePictureSize(pictureSize);
  if (!normalized) return;
  memoryCache = normalized;
  try {
    await ensureCacheDir();
    const payload: CachePayload = { pictureSize: normalized, updatedAt: Date.now() };
    await FileSystem.writeAsStringAsync(CACHE_PATH, JSON.stringify(payload));
  } catch (e) {
    console.warn("[comprovantePictureSizeCache] falha ao gravar", e);
  }
}
