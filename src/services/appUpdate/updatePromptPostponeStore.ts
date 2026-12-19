import * as SecureStore from "expo-secure-store";

const POSTPONED_USER_KEY = "update_prompt_postponed_user";

export async function loadPostponedUserKey(): Promise<string | null> {
  try {
    const value = await SecureStore.getItemAsync(POSTPONED_USER_KEY);
    const key = (value || "").trim();
    return key || null;
  } catch {
    return null;
  }
}

export async function savePostponedUserKey(userKey: string | null): Promise<void> {
  try {
    if (!userKey) {
      await SecureStore.deleteItemAsync(POSTPONED_USER_KEY);
      return;
    }
    await SecureStore.setItemAsync(POSTPONED_USER_KEY, userKey);
  } catch {
    /* o aviso continua valendo na memória desta abertura */
  }
}
