"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { trpc } from "@/lib/trpc";
import { ReminderModal } from "@/components/ReminderModal";
import type { GroupedReminders } from "@/components/ReminderModal";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

/**
 * Hook para gerenciar lembretes no login
 * Busca lembretes pendentes e controla exibicao do modal
 */
export function useRemindersOnLogin() {
  const [showModal, setShowModal] = useState(false);
  const [reminders, setReminders] = useState<GroupedReminders[]>([]);
  const [hasChecked, setHasChecked] = useState(false);
  const runningRef = useRef(false);

  const getPendingQuery = trpc.reminders.getPending.useQuery(
    { limit: 15 },
    {
      enabled: false,
      refetchInterval: false,
    }
  );

  // [REFILL-AUTO] Busca tratamentos vencendo e envia o aviso no WhatsApp.
  // Roda uma vez por carregamento/sessão; o servidor garante idempotência.
  const processRefillMutation = trpc.reminders.processRefillReminders.useMutation();

  const checkReminders = useCallback(async () => {
    if (hasChecked || runningRef.current) return;
    runningRef.current = true;

    try {
      const result = await getPendingQuery.refetch();
      if (result.data && result.data.length > 0) {
        setReminders(result.data);
        setShowModal(true);
      }
    } catch (error) {
      console.error("[Reminders] Erro ao buscar lembretes:", error);
    }

    try {
      const refill = await processRefillMutation.mutateAsync({ maxSends: 10 });
      if (refill?.sent > 0) {
        toast.success(
          `💊 ${refill.sent} aviso${refill.sent > 1 ? "s" : ""} de reposição enviado${refill.sent > 1 ? "s" : ""} automaticamente.`
        );
      } else if (refill?.failed > 0) {
        toast.error(
          `Não foi possível enviar ${refill.failed} aviso${refill.failed > 1 ? "s" : ""} de reposição.`
        );
      }
    } catch (error) {
      console.error("[Reminders] Erro ao processar avisos de reposição:", error);
    } finally {
      runningRef.current = false;
      setHasChecked(true);
    }
  }, [getPendingQuery, hasChecked, processRefillMutation]);

  const handleAllDismissed = useCallback(() => {
    setShowModal(false);
    setReminders([]);
  }, []);

  const closeModal = useCallback(() => {
    setShowModal(false);
  }, []);

  // Reset ao deslogar: permite que o processamento de reposição rode de novo
  // no próximo login (o servidor garante a idempotência).
  const resetReminders = useCallback(() => {
    runningRef.current = false;
    setHasChecked(false);
    setShowModal(false);
    setReminders([]);
  }, []);

  return {
    showModal,
    reminders,
    onClose: closeModal,
    onAllDismissed: handleAllDismissed,
    checkReminders,
    resetReminders,
  };
}

/**
 * Componente que envolve a aplicacao e verifica lembretes no login
 * Deve ser colocado dentro do AuthProvider
 */
export function ReminderLoginProvider({ children }: { children: React.ReactNode }) {
  const {
    showModal,
    reminders,
    onClose,
    onAllDismissed,
    checkReminders,
    resetReminders,
  } = useRemindersOnLogin();
  const { isAuthenticated, isLoading } = useAuth();

  useEffect(() => {
    if (isAuthenticated && !isLoading) {
      checkReminders();
    }
  }, [isAuthenticated, isLoading, checkReminders]);

  useEffect(() => {
    if (!isAuthenticated) {
      resetReminders();
    }
  }, [isAuthenticated, resetReminders]);

  return (
    <>
      {children}
      {showModal && (
        <ReminderModal
          open={showModal}
          onOpenChange={onClose}
          reminders={reminders}
          onAllDismissed={onAllDismissed}
        />
      )}
    </>
  );
}

/**
 * Hook simples para usar em qualquer componente
 */
export function useReminders() {
  const utils = trpc.useUtils();

  const dismiss = trpc.reminders.dismiss.useMutation({
    onSuccess: () => {
      utils.reminders.getPending.invalidate();
      utils.reminders.stats.invalidate();
    },
  });

  const snooze = trpc.reminders.snooze.useMutation({
    onSuccess: () => {
      utils.reminders.getPending.invalidate();
      utils.reminders.stats.invalidate();
    },
  });

  const stats = trpc.reminders.stats.useQuery(undefined, {
    refetchInterval: 60000,
  });

  return {
    dismiss: dismiss.mutate,
    snooze: snooze.mutate,
    isDismissing: dismiss.isPending,
    isSnoozing: snooze.isPending,
    stats: stats.data,
  };
}
