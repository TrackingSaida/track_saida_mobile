import axios from "axios";
import { API_BASE_URL } from "../../config/api";

export type ParceriaGreeting = {
  titulo: string;
  mensagem: string;
  botao: string;
};

export type AniversarioGreeting = {
  titulo: string;
  mensagem: string;
  botao: string;
};

export type AuthMeParceria = {
  id?: number;
  role?: number | string;
  must_change_password?: boolean;
  aniversario?: AniversarioGreeting | null;
  parceria?: ParceriaGreeting | null;
};

export async function fetchAuthMeParceria(token: string): Promise<AuthMeParceria | null> {
  try {
    const { data } = await axios.get<AuthMeParceria>(`${API_BASE_URL}/auth/me`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      timeout: 10000,
    });
    return data ?? null;
  } catch {
    return null;
  }
}
