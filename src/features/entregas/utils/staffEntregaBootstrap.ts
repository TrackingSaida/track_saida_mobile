import { Alert } from "react-native";
import { ensureStaffMotoboyOperacional } from "../api";
import { useAuthStore } from "../../../store/authStore";
import { useMotoboyPrefsStore } from "../../../store/motoboyPrefsStore";
import { formatApiError } from "../../../utils/formatApiError";
import { getEntregaActorMotoboyId, isStaffEntregaRole } from "../../../utils/role";
import type { NavigationProp, ParamListBase } from "@react-navigation/native";

export const MSG_SEM_MOTOBOY_OPERACIONAL =
  "Não há entregador operacional configurado para sua base. Peça ao administrador para habilitar a entrega pela operação.";

function extractApiCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const ax = error as {
    response?: { data?: { code?: string; detail?: string | { code?: string } } };
  };
  const data = ax.response?.data;
  if (data?.code) return String(data.code);
  const detail = data?.detail;
  if (detail && typeof detail === "object" && detail.code) return String(detail.code);
  return undefined;
}

export type StaffEntregaBootstrapResult =
  | { ok: true }
  | { ok: false; title: string; message: string };

export async function bootstrapStaffEntregaOperacional(): Promise<StaffEntregaBootstrapResult> {
  const user = useAuthStore.getState().currentUser;
  if (!isStaffEntregaRole(user?.role as number | undefined)) {
    return { ok: true };
  }
  // Só considera pronto com motoboy_operacional_id explícito (nunca motoboy_id residual).
  if (getEntregaActorMotoboyId(user) != null) {
    return { ok: true };
  }

  try {
    const data = await ensureStaffMotoboyOperacional();
    const operacionalId = Number(data.motoboy_id ?? data.motoboy_operacional_id ?? 0);
    if (operacionalId <= 0) {
      return {
        ok: false,
        title: "Entrega indisponível",
        message: MSG_SEM_MOTOBOY_OPERACIONAL,
      };
    }
    const current = useAuthStore.getState().currentUser;
    if (current) {
      useAuthStore.getState().patchCurrentUser({
        motoboy_operacional_id: operacionalId,
      });
    }
    await useMotoboyPrefsStore.getState().loadForCurrentUser();
    return { ok: true };
  } catch (error: unknown) {
    const code = extractApiCode(error);
    if (code === "SEM_MOTOBOY_OPERACIONAL") {
      return {
        ok: false,
        title: "Entrega indisponível",
        message: MSG_SEM_MOTOBOY_OPERACIONAL,
      };
    }
    return {
      ok: false,
      title: "Não foi possível iniciar",
      message: formatApiError(
        error,
        "Não foi possível preparar o entregador operacional. Tente novamente."
      ),
    };
  }
}

export async function openStaffEntregaScan(navigation: NavigationProp<ParamListBase>): Promise<boolean> {
  const result = await bootstrapStaffEntregaOperacional();
  if (!result.ok) {
    Alert.alert(result.title, result.message);
    return false;
  }
  navigation.navigate("Scan");
  return true;
}

export async function openStaffEntregasList(navigation: NavigationProp<ParamListBase>): Promise<boolean> {
  const result = await bootstrapStaffEntregaOperacional();
  if (!result.ok) {
    Alert.alert(result.title, result.message);
    return false;
  }
  navigation.navigate("EntregasList", { initialTab: "pendente" });
  return true;
}
