import * as Updates from "expo-updates";

export type ForceOtaResult = {
  status: "updated" | "up_to_date";
};

/**
 * Busca e baixa OTA (expo-updates). A UI deve chamar Updates.reloadAsync() após sucesso "updated".
 */
export async function forceOtaUpdate(): Promise<ForceOtaResult> {
  if (__DEV__) {
    throw new Error(
      "Atualização OTA indisponível no modo desenvolvimento. Use o app instalado (homol/produção)."
    );
  }
  if (!Updates.isEnabled) {
    throw new Error(
      "Atualização OTA indisponível neste ambiente. Confira se o app foi instalado pela loja ou build interno."
    );
  }

  let check: Updates.UpdateCheckResult;
  try {
    check = await Updates.checkForUpdateAsync();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      msg.trim()
        ? `Não foi possível verificar atualizações. ${msg}`
        : "Não foi possível verificar atualizações. Verifique a conexão e tente de novo."
    );
  }

  if (!check.isAvailable) {
    return { status: "up_to_date" };
  }

  try {
    await Updates.fetchUpdateAsync();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      msg.trim()
        ? `Não foi possível baixar a atualização. ${msg}`
        : "Não foi possível baixar a atualização. Verifique a conexão e tente de novo."
    );
  }

  return { status: "updated" };
}

export type OtaSupportMeta = {
  channel: string | null;
  updateId: string | null;
  createdAt: string | null;
  runtimeVersion: string | null;
};

export function otaSupportMeta(): OtaSupportMeta {
  if (!Updates.isEnabled) {
    return {
      channel: null,
      updateId: null,
      createdAt: null,
      runtimeVersion: null,
    };
  }
  const createdAtRaw = Updates.createdAt;
  let createdAt: string | null = null;
  if (createdAtRaw instanceof Date && !Number.isNaN(createdAtRaw.getTime())) {
    createdAt = createdAtRaw.toISOString();
  }
  return {
    channel: Updates.channel ?? null,
    updateId: Updates.updateId ?? null,
    createdAt,
    runtimeVersion: Updates.runtimeVersion ?? null,
  };
}
