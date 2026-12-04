import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import {
  FluxoRemocaoLeitura,
  mensagemErroRemocao,
  removerLeituraPorCodigo,
  RemoverLeituraResult,
} from "../leiturasRemocaoApi";
import { classifyCodigoParaOperacao } from "../parseCodigoQr";

type Ctx = {
  fluxo: FluxoRemocaoLeitura;
  baseId?: number;
  base?: string;
  dataOperacao?: string;
  motoboyId?: number;
};

type Options = {
  onRemovido: (result: RemoverLeituraResult) => void;
  playOk?: () => void;
  playErr?: () => void;
};

export function useModoRemoverLeitura(ctx: Ctx, options: Options) {
  const [modoRemover, setModoRemover] = useState(false);
  const [busy, setBusy] = useState(false);
  const [faixa, setFaixa] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const removidOsRef = useRef<Set<string>>(new Set());
  const lastScanRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    if (!modoRemover) {
      setFaixa(null);
      removidOsRef.current.clear();
    }
  }, [modoRemover]);

  const entrarModoRemover = useCallback(() => setModoRemover(true), []);
  const sairModoRemover = useCallback(() => setModoRemover(false), []);

  const limparFaixa = useCallback(() => setFaixa(null), []);

  const processarCodigoRemocao = useCallback(
    async (rawCodigo: string, origem: "camera" | "manual" = "camera") => {
      const raw = String(rawCodigo || "").trim();
      if (!raw || busy) return;

      const classified = classifyCodigoParaOperacao(raw);
      if (!classified.ok || !classified.codigo) {
        const motivo = !classified.ok ? classified.motivo : "Código inválido.";
        setFaixa({ tipo: "erro", texto: motivo });
        optionsRef.current.playErr?.();
        if (origem === "manual") {
          Alert.alert("Código não reconhecido", motivo);
        }
        return;
      }
      const codigo = classified.codigo;

      const now = Date.now();
      if (
        origem === "camera" &&
        lastScanRef.current.code === codigo &&
        now - lastScanRef.current.at < 1800
      ) {
        return;
      }
      lastScanRef.current = { code: codigo, at: now };

      const key = codigo.toUpperCase();
      if (removidOsRef.current.has(key)) {
        // Re-bip após sucesso: reforço positivo, não erro de registro.
        setFaixa({ tipo: "ok", texto: "Leitura já removida nesta sessão." });
        optionsRef.current.playOk?.();
        return;
      }

      const run = async () => {
        setBusy(true);
        try {
          const c = ctxRef.current;
          const result = await removerLeituraPorCodigo({
            codigo,
            fluxo: c.fluxo,
            baseId: c.baseId,
            base: c.base,
            dataOperacao: c.dataOperacao,
            motoboyId: c.motoboyId,
          });
          removidOsRef.current.add(key);
          const codigoOk = result.codigo || codigo;
          setFaixa({
            tipo: "ok",
            texto: `Leitura removida com sucesso · ${codigoOk}`,
          });
          optionsRef.current.playOk?.();
          optionsRef.current.onRemovido(result);
        } catch (error: unknown) {
          const msg = mensagemErroRemocao(error, "Este código não está na leitura.");
          setFaixa({ tipo: "erro", texto: msg });
          optionsRef.current.playErr?.();
        } finally {
          setBusy(false);
        }
      };

      if (origem === "manual") {
        Alert.alert("Remover leitura", `Remover o código ${codigo}?`, [
          { text: "Cancelar", style: "cancel" },
          { text: "Remover", style: "destructive", onPress: () => void run() },
        ]);
        return;
      }
      await run();
    },
    [busy]
  );

  return {
    modoRemover,
    busy,
    faixa,
    entrarModoRemover,
    sairModoRemover,
    limparFaixa,
    processarCodigoRemocao,
  };
}
