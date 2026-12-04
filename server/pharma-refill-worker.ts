/**
 * Compatibilidade: o worker de reposição agora vive em
 * services/refill-reminders.ts (que também envia a mensagem automática).
 */
export {
  processRefillReminders,
  ensureRefillReminders,
  sendDueRefillReminders,
  startRefillReminderWorker as startPharmaRefillWorker,
  stopRefillReminderWorker as stopPharmaRefillWorker,
} from "./services/refill-reminders";
