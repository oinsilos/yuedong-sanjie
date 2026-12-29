/**
 * JSON KV 封装（AsyncStorage）。
 * 领域层与状态层统一经过这里读写；组件禁止直接 import AsyncStorage。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export async function readJson<T>(
  key: string,
  fallback: T,
  validate?: (raw: unknown) => T,
): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return validate ? validate(parsed) : (parsed as T);
  } catch {
    return fallback;
  }
}

export async function writeJson(key: string, value: unknown): Promise<void> {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 持久化失败静默：内存态仍可用，下一次写入会重试
  }
}

export async function removeJson(key: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(key);
  } catch {
    // 静默
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}